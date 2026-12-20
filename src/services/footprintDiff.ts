import * as StellarSdk from "@stellar/stellar-sdk";

import { parseFootprintEntries } from "./footprintParser";

/**
 * A footprint input for comparison
 */
export interface FootprintInput {
  readOnly: string[];
  readWrite: string[];
}

/** Access mode of a ledger key inside a footprint. */
export type FootprintAccessMode = "readOnly" | "readWrite";

/** A ledger key whose access mode changed between the two footprints. */
export interface FootprintDiffModifiedEntry {
  xdr: string;
  from: FootprintAccessMode;
  to: FootprintAccessMode;
}

/**
 * Result of comparing two footprints
 */
export interface FootprintDiffResult {
  /** Entries added in the 'after' footprint */
  added: {
    readOnly: string[];
    readWrite: string[];
  };
  /** Entries removed in the 'after' footprint (present in 'before' but not in 'after') */
  removed: {
    readOnly: string[];
    readWrite: string[];
  };
  /** Entries unchanged between before and after */
  unchanged: {
    readOnly: string[];
    readWrite: string[];
  };
  /** Keys that switched access mode (read-only to read-write or back). */
  modified: FootprintDiffModifiedEntry[];
}

/**
 * Canonicalise a base64 ledger key so equal wire bytes compare equal
 * regardless of padding or whitespace differences.
 */
function canonicalBase64(xdr: string): string {
  return Buffer.from(xdr, "base64").toString("base64");
}

/** Keys of one footprint, deduplicated, order preserving, canonical. */
interface FootprintSides {
  readOnly: string[];
  readWrite: string[];
  /** Canonical key to access mode; readWrite wins when a key repeats there. */
  modes: Map<string, FootprintAccessMode>;
}

function footprintSides(input: FootprintInput): FootprintSides {
  const readOnly: string[] = [];
  const readWrite: string[] = [];
  const modes = new Map<string, FootprintAccessMode>();

  const collect = (
    rawKeys: string[] | undefined,
    mode: FootprintAccessMode,
  ) => {
    for (const raw of rawKeys ?? []) {
      const key = canonicalBase64(raw);
      if (modes.has(key)) continue;
      modes.set(key, mode);
      (mode === "readOnly" ? readOnly : readWrite).push(key);
    }
  };

  collect(input?.readOnly, "readOnly");
  collect(input?.readWrite, "readWrite");
  // A key present in both arrays is tracked as readWrite, matching how the
  // protocol treats a writable entry (it implies read access).
  for (const raw of input?.readWrite ?? []) {
    modes.set(canonicalBase64(raw), "readWrite");
  }

  return { readOnly, readWrite, modes };
}

/**
 * Compare two footprint objects and return added, removed, unchanged, and
 * access-modified ledger keys.
 *
 * Inputs are canonicalised (padding/whitespace differences collapse to the
 * same key) and deduplicated, so consumers never receive duplicate diff
 * entries or spurious add/remove pairs for the same wire bytes.
 *
 * @param before - The before footprint (XDR strings)
 * @param after - The after footprint (XDR strings)
 * @returns Object containing added, removed, unchanged, and modified XDR strings
 */
export function footprintDiff(
  before: FootprintInput,
  after: FootprintInput,
): FootprintDiffResult {
  const beforeSides = footprintSides(before ?? ({} as FootprintInput));
  const afterSides = footprintSides(after ?? ({} as FootprintInput));

  const inBoth = (key: string): boolean =>
    beforeSides.modes.has(key) && afterSides.modes.has(key);

  const addedReadOnly = afterSides.readOnly.filter(
    (key) => !beforeSides.modes.has(key),
  );
  const addedReadWrite = afterSides.readWrite.filter(
    (key) => !beforeSides.modes.has(key),
  );

  const removedReadOnly = beforeSides.readOnly.filter(
    (key) => !afterSides.modes.has(key),
  );
  const removedReadWrite = beforeSides.readWrite.filter(
    (key) => !afterSides.modes.has(key),
  );

  const unchangedReadOnly = beforeSides.readOnly.filter(
    (key) => inBoth(key) && afterSides.modes.get(key) === "readOnly",
  );
  const unchangedReadWrite = beforeSides.readWrite.filter(
    (key) => inBoth(key) && afterSides.modes.get(key) === "readWrite",
  );

  const modified: FootprintDiffModifiedEntry[] = [];
  for (const [key, from] of beforeSides.modes) {
    const to = afterSides.modes.get(key);
    if (to && to !== from) modified.push({ xdr: key, from, to });
  }

  return {
    added: { readOnly: addedReadOnly, readWrite: addedReadWrite },
    removed: { readOnly: removedReadOnly, readWrite: removedReadWrite },
    unchanged: {
      readOnly: unchangedReadOnly,
      readWrite: unchangedReadWrite,
    },
    modified,
  };
}

/** Render access changes as modifications without altering the JSON diff. */
export function formatDiffAsMarkdown(diff: FootprintDiffResult): string {
  const modifiedKeys = new Set(diff.modified.map((entry) => entry.xdr));
  const sorted = (keys: string[]): string[] =>
    [...new Set(keys)].sort((a, b) =>
      Buffer.compare(Buffer.from(a, "base64"), Buffer.from(b, "base64")),
    );
  const label: Record<FootprintAccessMode, string> = {
    readOnly: "RO",
    readWrite: "RW",
  };
  const row = (change: string, key: string, mode: string): string => {
    const entry = parseFootprintEntries([key])[0];
    const id =
      entry.type === "ContractData" && entry.contractId
        ? StellarSdk.StrKey.encodeContract(Buffer.from(entry.contractId, "hex"))
        : (entry.accountId ?? entry.contractId ?? "—");
    return `| ${change} | ${entry.type} | ${id} | ${mode} |`;
  };

  // Access-mode transitions are reported once, as modified rows, instead of
  // surfacing as an unrelated removal plus addition.
  const modifiedRows = diff.modified
    .slice()
    .sort((a, b) =>
      Buffer.compare(
        Buffer.from(a.xdr, "base64"),
        Buffer.from(b.xdr, "base64"),
      ),
    )
    .map((entry) =>
      row("modified", entry.xdr, `${label[entry.from]} → ${label[entry.to]}`),
    );

  const rows: string[] = [];
  for (const [mode, modeLabel] of [
    ["readOnly", "RO"],
    ["readWrite", "RW"],
  ] as const) {
    for (const key of sorted(diff.added[mode])) {
      if (!modifiedKeys.has(key)) rows.push(row("+", key, modeLabel));
    }
  }
  for (const [mode, modeLabel] of [
    ["readOnly", "RO"],
    ["readWrite", "RW"],
  ] as const) {
    for (const key of sorted(diff.removed[mode])) {
      if (!modifiedKeys.has(key)) rows.push(row("-", key, modeLabel));
    }
  }
  rows.push(...modifiedRows);
  return [
    "| Change Type | Entry Type | Contract ID / Account | Access Mode |",
    "| --- | --- | --- | --- |",
    ...rows,
    ...(rows.length === 0 ? ["", "No footprint changes."] : []),
    "",
  ].join("\n");
}
