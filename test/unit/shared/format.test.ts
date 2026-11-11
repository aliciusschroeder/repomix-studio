// Number formatting (src/shared/format.ts), with the boundaries where a unit or the precision changes.
import { describe, expect, it } from 'vitest';
import {
  formatBytes,
  formatCompact,
  formatCount,
  formatDelta,
  formatDuration,
  formatPercent,
  formatTokens,
  plural,
} from '../../../src/shared/format';

describe('formatCount', () => {
  it('groups thousands and rounds', () => {
    expect(formatCount(0)).toBe('0');
    expect(formatCount(999)).toBe('999');
    expect(formatCount(1284)).toBe('1,284');
    expect(formatCount(1_234_567.6)).toBe('1,234,568');
  });
});

describe('formatCompact', () => {
  it('keeps numbers below 1000 as they are', () => {
    expect(formatCompact(0)).toBe('0');
    expect(formatCompact(842)).toBe('842');
    expect(formatCompact(999)).toBe('999');
    expect(formatCompact(999.4)).toBe('999');
  });
  it('switches to k at 1000 with three significant digits', () => {
    expect(formatCompact(1000)).toBe('1k');
    expect(formatCompact(1234)).toBe('1.23k');
    expect(formatCompact(1500)).toBe('1.5k');
    expect(formatCompact(9994)).toBe('9.99k');
    expect(formatCompact(9995)).toBe('10k');
    expect(formatCompact(12_345)).toBe('12.3k');
    expect(formatCompact(99_949)).toBe('99.9k');
    expect(formatCompact(99_950)).toBe('100k');
    expect(formatCompact(123_456)).toBe('123k');
  });
  it('rounds up into the next unit instead of showing 1000k', () => {
    expect(formatCompact(999_499)).toBe('999k');
    expect(formatCompact(999_500)).toBe('1M');
    expect(formatCompact(999_950)).toBe('1M');
    expect(formatCompact(1e6)).toBe('1M');
    expect(formatCompact(1_234_567)).toBe('1.23M');
    expect(formatCompact(999_500_000)).toBe('1B');
    expect(formatCompact(2.5e9)).toBe('2.5B');
  });
  it('handles negative numbers', () => {
    expect(formatCompact(-842)).toBe('-842');
    expect(formatCompact(-1500)).toBe('-1.5k');
    expect(formatCompact(-1e6)).toBe('-1M');
  });
});

describe('formatTokens and formatDelta', () => {
  it('formatTokens picks compact or full', () => {
    expect(formatTokens(182_412)).toBe('182k');
    expect(formatTokens(182_412, 'full')).toBe('182,412');
  });
  it('formatDelta signs with a real minus and renders zero plainly', () => {
    expect(formatDelta(0)).toBe('0');
    expect(formatDelta(1500)).toBe('+1.5k');
    expect(formatDelta(-1500)).toBe('−1.5k');
    expect(formatDelta(-999)).toBe('−999');
    expect(formatDelta(12_345, 'full')).toBe('+12,345');
    expect(formatDelta(-12_345, 'full')).toBe('−12,345');
  });
});

describe('formatBytes', () => {
  it('uses bytes below 1 KB', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(1023)).toBe('1023 B');
  });
  it('uses binary units with three significant digits', () => {
    expect(formatBytes(1024)).toBe('1 KB');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(10 * 1024)).toBe('10 KB');
    expect(formatBytes(150 * 1024)).toBe('150 KB');
    expect(formatBytes(1024 * 1024)).toBe('1 MB');
    expect(formatBytes(50 * 1024 * 1024)).toBe('50 MB');
    expect(formatBytes(1024 ** 3)).toBe('1 GB');
    expect(formatBytes(1024 ** 4)).toBe('1 TB');
    expect(formatBytes(1024 ** 5)).toBe('1024 TB');
  });
});

describe('formatPercent', () => {
  it('handles zero, negative and non-finite input', () => {
    expect(formatPercent(0)).toBe('0%');
    expect(formatPercent(-0.5)).toBe('0%');
    expect(formatPercent(Number.NaN)).toBe('0%');
    expect(formatPercent(Number.POSITIVE_INFINITY)).toBe('0%');
  });
  it('shows small shares as <1% and never rounds a partial share up to 100%', () => {
    expect(formatPercent(0.0001)).toBe('<1%');
    expect(formatPercent(0.0099)).toBe('<1%');
    expect(formatPercent(0.01)).toBe('1%');
    expect(formatPercent(0.1234)).toBe('12%');
    expect(formatPercent(0.995)).toBe('99%');
    expect(formatPercent(0.9999)).toBe('99%');
    expect(formatPercent(1)).toBe('100%');
    expect(formatPercent(1.5)).toBe('150%');
  });
});

describe('formatDuration', () => {
  it('uses ms below one second, seconds below one minute', () => {
    expect(formatDuration(0)).toBe('0 ms');
    expect(formatDuration(999)).toBe('999 ms');
    expect(formatDuration(1000)).toBe('1 s');
    expect(formatDuration(1500)).toBe('1.5 s');
    expect(formatDuration(59_940)).toBe('59.9 s');
  });
  it('uses minutes and seconds from one minute', () => {
    expect(formatDuration(60_000)).toBe('1 min 0 s');
    expect(formatDuration(61_000)).toBe('1 min 1 s');
    expect(formatDuration(125_000)).toBe('2 min 5 s');
  });
  it('never shows 60 seconds', () => {
    expect(formatDuration(119_600)).toBe('2 min 0 s');
    expect(formatDuration(59_960)).toBe('1 min 0 s');
    expect(formatDuration(59_940)).toBe('59.9 s');
  });
});

describe('plural', () => {
  it('picks the form by count and groups the number', () => {
    expect(plural(1, 'file', 'files')).toBe('1 file');
    expect(plural(0, 'file', 'files')).toBe('0 files');
    expect(plural(1234, 'file', 'files')).toBe('1,234 files');
  });
});
