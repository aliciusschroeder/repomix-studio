// Bitsets over universe entries: bit i lives in byte i >> 3.
import type { Bits } from './model';

export const bitsNew = (size: number): Bits => new Uint8Array((size + 7) >> 3);

export const bitGet = (bits: Bits, i: number): boolean => ((bits[i >> 3] ?? 0) & (1 << (i & 7))) !== 0;

export const bitSet = (bits: Bits, i: number): void => {
  bits[i >> 3] = (bits[i >> 3] ?? 0) | (1 << (i & 7));
};

export const bitClear = (bits: Bits, i: number): void => {
  bits[i >> 3] = (bits[i >> 3] ?? 0) & ~(1 << (i & 7));
};

const POP = new Uint8Array(256);
for (let i = 1; i < 256; i++) POP[i] = (i & 1) + (POP[i >> 1] ?? 0);

export const bitsCount = (bits: Bits): number => {
  let n = 0;
  for (let i = 0; i < bits.length; i++) n += POP[bits[i] ?? 0] ?? 0;
  return n;
};

export const bitsAny = (bits: Bits): boolean => {
  for (let i = 0; i < bits.length; i++) if (bits[i]) return true;
  return false;
};

/** Calls `fn` with the index of every set bit, in ascending order. */
export const bitsForEach = (bits: Bits, fn: (index: number) => void): void => {
  for (let byte = 0; byte < bits.length; byte++) {
    let value = bits[byte] ?? 0;
    while (value) {
      const low = value & -value;
      fn((byte << 3) + (31 - Math.clz32(low)));
      value ^= low;
    }
  }
};

export const bitsOr = (a: Bits, b: Bits): Bits => {
  const out = new Uint8Array(a.length);
  for (let i = 0; i < a.length; i++) out[i] = (a[i] ?? 0) | (b[i] ?? 0);
  return out;
};

export const bitsAnd = (a: Bits, b: Bits): Bits => {
  const out = new Uint8Array(a.length);
  for (let i = 0; i < a.length; i++) out[i] = (a[i] ?? 0) & (b[i] ?? 0);
  return out;
};

export const bitsAndNot = (a: Bits, b: Bits): Bits => {
  const out = new Uint8Array(a.length);
  for (let i = 0; i < a.length; i++) out[i] = (a[i] ?? 0) & ~(b[i] ?? 0);
  return out;
};

export const bitsEqual = (a: Bits, b: Bits): boolean => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
};
