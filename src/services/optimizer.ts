import type { FootprintEntry } from "./footprintParser";
import { logger } from "../utils/logger";

/**
 * Result of footprint optimization
 */
export interface FootprintStats {
  originalReadOnlyCount: number;
  optimizedReadOnlyCount: number;
  /** Total entries dropped from the optimized footprint (pruned or duplicates). */
  removedCount: number;
  /** Number of readOnly keys pruned because they were covered by readWrite. */
  prunedCount: number;
  /** Decoded XDR byte savings across every removed entry. */
  estimatedByteFeeSavings: number;
  /** Number of duplicate readWrite keys collapsed into a single entry. */
  deduplicatedReadWriteCount: number;
  /** Number of duplicate readOnly keys collapsed into a single entry. */
  deduplicatedReadOnlyCount: number;
}

export interface OptimizationResult {
  readOnly: FootprintEntry[];
  readWrite: FootprintEntry[];
  optimized: boolean;
  rawFootprint: {
    readOnly: FootprintEntry[];
    readWrite: FootprintEntry[];
  };
  stats: FootprintStats;
}

/**
 * Canonicalise a footprint entry key to a stable base64 string for set
 * membership checks. Re-encoding through Buffer normalises padding so two
 * strings carrying the same wire bytes compare equal.
 */
function toCanonicalBase64(xdr: string): string {
  return Buffer.from(xdr, "base64").toString("base64");
}

/** Decoded byte length of a base64 ledger key. */
function decodedByteLength(xdr: string): number {
  return Buffer.from(xdr, "base64").length;
}

interface Deduplicated {
  kept: FootprintEntry[];
  duplicates: number;
  duplicateBytes: number;
}

/** Collapse duplicate canonical keys, keeping the first occurrence. */
function deduplicate(entries: FootprintEntry[]): Deduplicated {
  const seen = new Set<string>();
  const kept: FootprintEntry[] = [];
  let duplicates = 0;
  let duplicateBytes = 0;
  for (const entry of entries) {
    const key = toCanonicalBase64(entry.xdr);
    if (seen.has(key)) {
      duplicates += 1;
      duplicateBytes += decodedByteLength(entry.xdr);
      continue;
    }
    seen.add(key);
    kept.push(entry);
  }
  return { kept, duplicates, duplicateBytes };
}

/**
 * Optimize footprint by removing read-only entries that are already in
 * read-write and collapsing duplicate keys inside each array. Entries in
 * readWrite imply read access, so redundant readOnly entries can be removed,
 * and duplicate keys inside a LedgerFootprint are protocol-invalid, so only
 * unique keys are emitted.
 *
 * Byte savings are computed from the decoded XDR size of every removed entry
 * instead of a fixed per-entry constant.
 *
 * @param readOnly  - Array of read-only footprint entries
 * @param readWrite - Array of read-write footprint entries
 * @returns Optimized footprint with redundant entries removed and full stats
 */
export function optimizeFootprint(
  readOnly: FootprintEntry[],
  readWrite: FootprintEntry[],
): OptimizationResult {
  // Duplicate keys inside readWrite itself are protocol-invalid; keep one.
  const deduplicatedReadWrite = deduplicate(readWrite);
  // Duplicate keys inside readOnly itself are likewise collapsed.
  const deduplicatedReadOnly = deduplicate(readOnly);

  // Canonical set of all base64 keys that appear in readWrite.
  const readWriteKeys = new Set(
    deduplicatedReadWrite.kept.map((e) => toCanonicalBase64(e.xdr)),
  );

  // Filter out readOnly entries whose canonical key is covered by readWrite.
  const pruned: FootprintEntry[] = [];
  const optimizedReadOnly = deduplicatedReadOnly.kept.filter((entry) => {
    if (readWriteKeys.has(toCanonicalBase64(entry.xdr))) {
      pruned.push(entry);
      return false;
    }
    return true;
  });

  const prunedCount = pruned.length;
  const removedCount =
    prunedCount +
    deduplicatedReadOnly.duplicates +
    deduplicatedReadWrite.duplicates;
  const optimized = removedCount > 0;
  const estimatedByteFeeSavings =
    pruned.reduce((sum, entry) => sum + decodedByteLength(entry.xdr), 0) +
    deduplicatedReadOnly.duplicateBytes +
    deduplicatedReadWrite.duplicateBytes;

  const stats: FootprintStats = {
    originalReadOnlyCount: readOnly.length,
    optimizedReadOnlyCount: optimizedReadOnly.length,
    removedCount,
    prunedCount,
    estimatedByteFeeSavings,
    deduplicatedReadWriteCount: deduplicatedReadWrite.duplicates,
    deduplicatedReadOnlyCount: deduplicatedReadOnly.duplicates,
  };

  if (optimized) {
    logger.info(
      {
        originalReadOnlyCount: stats.originalReadOnlyCount,
        optimizedReadOnlyCount: stats.optimizedReadOnlyCount,
        prunedCount: stats.prunedCount,
        deduplicatedReadOnlyCount: stats.deduplicatedReadOnlyCount,
        deduplicatedReadWriteCount: stats.deduplicatedReadWriteCount,
        removedCount: stats.removedCount,
        estimatedByteFeeSavings: stats.estimatedByteFeeSavings,
      },
      "footprint optimizer: pruned redundant readOnly keys and collapsed duplicate ledger keys",
    );
  }

  return {
    readOnly: optimizedReadOnly,
    readWrite: deduplicatedReadWrite.kept,
    optimized,
    rawFootprint: {
      readOnly,
      readWrite,
    },
    stats,
  };
}
