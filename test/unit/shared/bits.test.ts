// Bitsets over universe entries (src/shared/bits.ts).
import { describe, expect, it } from 'vitest';
import {
  bitClear,
  bitGet,
  bitSet,
  bitsAnd,
  bitsAndNot,
  bitsAny,
  bitsCount,
  bitsEqual,
  bitsForEach,
  bitsNew,
  bitsOr,
} from '../../../src/shared/bits';

const of = (size: number, indices: number[]) => {
  const b = bitsNew(size);
  for (const i of indices) bitSet(b, i);
  return b;
};
const list = (b: Uint8Array) => {
  const out: number[] = [];
  bitsForEach(b, (i) => out.push(i));
  return out;
};

describe('bits', () => {
  it('allocates one byte per eight entries, rounded up', () => {
    expect(bitsNew(0).length).toBe(0);
    expect(bitsNew(1).length).toBe(1);
    expect(bitsNew(8).length).toBe(1);
    expect(bitsNew(9).length).toBe(2);
  });

  it('sets, reads and clears single bits across byte boundaries', () => {
    const b = bitsNew(20);
    for (const i of [0, 7, 8, 15, 19]) bitSet(b, i);
    expect([0, 7, 8, 15, 19].every((i) => bitGet(b, i))).toBe(true);
    expect([1, 6, 9, 16, 18].some((i) => bitGet(b, i))).toBe(false);
    bitSet(b, 7);
    expect(bitsCount(b)).toBe(5);
    bitClear(b, 7);
    bitClear(b, 3);
    expect(bitGet(b, 7)).toBe(false);
    expect(bitsCount(b)).toBe(4);
  });

  it('reads outside the array as unset', () => {
    expect(bitGet(bitsNew(8), 100)).toBe(false);
  });

  it('counts, detects and iterates set bits in ascending order', () => {
    const b = of(100, [99, 3, 64, 0, 31, 32]);
    expect(bitsCount(b)).toBe(6);
    expect(bitsAny(b)).toBe(true);
    expect(bitsAny(bitsNew(100))).toBe(false);
    expect(list(b)).toEqual([0, 3, 31, 32, 64, 99]);
    const full = new Uint8Array(4).fill(255);
    expect(bitsCount(full)).toBe(32);
    expect(list(full)).toEqual(Array.from({ length: 32 }, (_, i) => i));
  });

  it('combines sets without changing the inputs', () => {
    const a = of(16, [1, 2, 9]);
    const b = of(16, [2, 9, 12]);
    expect(list(bitsOr(a, b))).toEqual([1, 2, 9, 12]);
    expect(list(bitsAnd(a, b))).toEqual([2, 9]);
    expect(list(bitsAndNot(a, b))).toEqual([1]);
    expect(list(a)).toEqual([1, 2, 9]);
    expect(list(b)).toEqual([2, 9, 12]);
  });

  it('compares by content and length', () => {
    expect(bitsEqual(of(16, [1, 9]), of(16, [9, 1]))).toBe(true);
    expect(bitsEqual(of(16, [1]), of(16, [2]))).toBe(false);
    expect(bitsEqual(of(8, [1]), of(16, [1]))).toBe(false);
  });
});
