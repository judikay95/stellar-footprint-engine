import type { FootprintEntry } from "../footprintParser";
import { optimizeFootprint } from "../optimizer";

const entry = (xdr: string): FootprintEntry => ({ xdr, type: "ContractData" });

// Use realistic-looking base64 strings so the canonical comparison is exercised.
const A = entry("AAAAAAAAAAA=");
const B = entry("AAAAAAAAAAB=");
const C = entry("AAAAAAAAAAC=");

// Same payload as B but with slightly different (but equivalent) padding
const B_EQUIV = entry("AAAAAAAAAAB");

describe("optimizeFootprint", () => {
  it("removes readOnly entries that are also in readWrite", () => {
    const result = optimizeFootprint([A, B], [B, C]);
    expect(result.readOnly).toEqual([A]);
    expect(result.readWrite).toEqual([B, C]);
    expect(result.stats).toMatchObject({
      originalReadOnlyCount: 2,
      optimizedReadOnlyCount: 1,
      removedCount: 1,
    });
  });

  it("sets optimized: true when entries are removed", () => {
    const result = optimizeFootprint([A, B], [B]);
    expect(result.optimized).toBe(true);
    expect(result.stats).toMatchObject({
      originalReadOnlyCount: 2,
      optimizedReadOnlyCount: 1,
      removedCount: 1,
    });
  });

  it("sets optimized: false when no entries are removed", () => {
    const result = optimizeFootprint([A], [B]);
    expect(result.optimized).toBe(false);
    expect(result.readOnly).toEqual([A]);
    expect(result.readWrite).toEqual([B]);
    expect(result.stats).toMatchObject({
      originalReadOnlyCount: 1,
      optimizedReadOnlyCount: 1,
      removedCount: 0,
    });
  });

  it("returns empty outputs for empty inputs", () => {
    const result = optimizeFootprint([], []);
    expect(result.readOnly).toEqual([]);
    expect(result.readWrite).toEqual([]);
    expect(result.optimized).toBe(false);
    expect(result.stats).toMatchObject({
      originalReadOnlyCount: 0,
      optimizedReadOnlyCount: 0,
      removedCount: 0,
    });
  });

  it("preserves rawFootprint with original entries", () => {
    const result = optimizeFootprint([A, B], [B]);
    expect(result.rawFootprint.readOnly).toEqual([A, B]);
    expect(result.rawFootprint.readWrite).toEqual([B]);
  });

  it("removes multiple overlapping entries while retaining distinct ones", () => {
    const result = optimizeFootprint([A, B, C], [A, C]);
    expect(result.readOnly).toEqual([B]);
    expect(result.readWrite).toEqual([A, C]);
    expect(result.optimized).toBe(true);
    expect(result.stats).toMatchObject({
      originalReadOnlyCount: 3,
      optimizedReadOnlyCount: 1,
      removedCount: 2,
    });
  });

  it("collapses duplicate keys inside readOnly and readWrite", () => {
    const result = optimizeFootprint([A, A, B], [B, B, C]);
    expect(result.readOnly).toEqual([A]);
    expect(result.readWrite).toEqual([B, C]);
    expect(result.optimized).toBe(true);
    expect(result.stats).toMatchObject({
      originalReadOnlyCount: 3,
      optimizedReadOnlyCount: 1,
      prunedCount: 1,
      deduplicatedReadOnlyCount: 1,
      deduplicatedReadWriteCount: 1,
      removedCount: 3,
    });
  });

  it("marks footprints with only intra-array duplicates as optimized", () => {
    const result = optimizeFootprint([A, A], [B]);
    expect(result.readOnly).toEqual([A]);
    expect(result.readWrite).toEqual([B]);
    expect(result.optimized).toBe(true);
    expect(result.stats).toMatchObject({
      optimizedReadOnlyCount: 1,
      prunedCount: 0,
      deduplicatedReadOnlyCount: 1,
      deduplicatedReadWriteCount: 0,
      removedCount: 1,
    });
  });

  it("computes byte savings from decoded XDR sizes of removed entries", () => {
    const result = optimizeFootprint([A, B, B_EQUIV], [B, C, C]);
    const bytes = (xdr: string): number => Buffer.from(xdr, "base64").length;
    expect(result.stats.estimatedByteFeeSavings).toBe(
      // B pruned from readOnly (covered by readWrite) plus one duplicate B in
      // readOnly and one duplicate C in readWrite.
      bytes(B.xdr) + bytes(B_EQUIV.xdr) + bytes(C.xdr),
    );
    expect(result.stats.prunedCount).toBe(1);
    expect(result.stats.removedCount).toBe(3);
    expect(result.readOnly).toEqual([A]);
    expect(result.readWrite).toEqual([B, C]);
  });
});
