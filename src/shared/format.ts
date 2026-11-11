// Number formatting shared by the UI and the status bar.

const GROUP = new Intl.NumberFormat('en-US');

/** 1284 -> "1,284" */
export const formatCount = (n: number): string => GROUP.format(Math.round(n));

const trimZeros = (s: string): string => (s.includes('.') ? s.replace(/\.?0+$/, '') : s);

/** Three significant digits: 842, 1.23k, 12.3k, 123k, 1.23M. */
export const formatCompact = (n: number): string => {
  const abs = Math.abs(n);
  if (abs < 1000) return String(Math.round(n));
  const units: [number, string][] = [
    [1e9, 'B'],
    [1e6, 'M'],
    [1e3, 'k'],
  ];
  for (const [size, suffix] of units) {
    if (abs >= size * 0.9995) {
      const value = n / size;
      const digits = Math.abs(value) >= 99.95 ? 0 : Math.abs(value) >= 9.995 ? 1 : 2;
      return `${trimZeros(value.toFixed(digits))}${suffix}`;
    }
  }
  return String(Math.round(n));
};

export const formatTokens = (n: number, mode: 'compact' | 'full' = 'compact'): string =>
  mode === 'full' ? formatCount(n) : formatCompact(n);

/** Signed variant for deltas. Uses a real minus sign. Zero renders as "0". */
export const formatDelta = (n: number, mode: 'compact' | 'full' = 'compact'): string => {
  if (n === 0) return '0';
  return `${n > 0 ? '+' : '−'}${formatTokens(Math.abs(n), mode)}`;
};

export const formatBytes = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${trimZeros(value.toFixed(value >= 100 ? 0 : value >= 10 ? 1 : 2))} ${units[unit]}`;
};

/** 0.1234 -> "12%", small non-zero shares render as "<1%". */
export const formatPercent = (fraction: number): string => {
  if (!Number.isFinite(fraction) || fraction <= 0) return '0%';
  const pct = fraction * 100;
  if (pct < 1) return '<1%';
  return `${pct >= 99.5 && pct < 100 ? 99 : Math.round(pct)}%`;
};

export const formatDuration = (ms: number): string => {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const s = ms / 1000;
  if (s < 59.95) return `${trimZeros(s.toFixed(1))} s`;
  // Round once, then split, so 119.6 s reads "2 min 0 s" and never "1 min 60 s".
  const total = Math.round(s);
  return `${Math.floor(total / 60)} min ${total % 60} s`;
};

export const plural = (n: number, one: string, many: string): string => `${formatCount(n)} ${n === 1 ? one : many}`;
