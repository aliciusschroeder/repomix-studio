import { describe, expect, it } from 'vitest';
import { KIND_DIR, KIND_FILE, T_EXACT } from '../../../src/shared/model';
import {
  budgetUse,
  buildIndex,
  comparePaths,
  computeTotals,
  computeWeights,
  indexOfPath,
  paletteColor,
  ROOT_FILES_NAME,
  stripSegments,
  topFiles,
  type Weight,
} from '../../../src/webview/state/derive';
import { build, ROWS } from './fixtures';

describe('computeTotals', () => {
  it('counts files and tokens in scope, with pending, estimated and skipped files', () => {
    const { universe, scope, tokens } = build();
    const t = computeTotals(universe, scope, tokens);
    expect(t.ready).toBe(true);
    // In scope: README, docs/a, docs/big, src/a, src/b, src/img, src/lib/c, tests/x (src/lib/out misses include).
    expect(t.files).toBe(8);
    expect(t.tokens).toBe(100 + 200 + 50 + 1000 + 600 + 150);
    expect(t.pending).toBe(1);
    expect(t.estimated).toBe(1);
    expect(t.skipped).toBe(1);
    expect(t.skippedBinary).toBe(1);
    expect(t.approximate).toBe(true);
    expect(t.outFiles).toBe(1);
    expect(t.outTokens).toBe(900);
    expect(t.bytes).toBe(400 + 800 + 4_000_000 + 3000 + 2000 + 9000 + 1000 + 500);
  });

  it('is exact once nothing is pending or estimated', () => {
    const rows = ROWS.map((r) =>
      r.state !== undefined && r.kind === KIND_FILE && r.state !== 4 ? { ...r, state: T_EXACT } : r,
    );
    const { universe, scope, tokens } = build(rows);
    expect(computeTotals(universe, scope, tokens).approximate).toBe(false);
  });

  it('treats every file as pending while no token data matches the universe', () => {
    const { universe, scope } = build();
    const t = computeTotals(universe, scope, undefined);
    expect(t.tokens).toBe(0);
    expect(t.pending).toBe(8);
    const { tokens } = build(ROWS, 2);
    expect(computeTotals(universe, scope, tokens).pending).toBe(8);
  });

  it('is not ready without a scope for the current universe', () => {
    const { universe } = build();
    const { scope } = build(ROWS, 9);
    expect(computeTotals(universe, scope, undefined).ready).toBe(false);
    expect(computeTotals(undefined, undefined, undefined).ready).toBe(false);
  });
});

describe('buildIndex and computeWeights', () => {
  it('maps entries to top-level slots and colours non-empty folders alphabetically', () => {
    const { universe } = build();
    const index = buildIndex(universe);
    const names = index.slots.map((s) => s.name);
    expect(names).toEqual([ROOT_FILES_NAME, 'docs', 'node_modules', 'src', 'tests']);
    const color = Object.fromEntries(index.slots.map((s) => [s.name, s.colorIndex]));
    // node_modules was never read (no entries below it), so it takes no colour and src keeps the next one.
    expect(color).toEqual({ [ROOT_FILES_NAME]: -1, docs: 0, node_modules: -1, src: 1, tests: 2 });
    expect(index.slotOf[indexOfPath(universe, 'src/lib/c.ts')]).toBe(names.indexOf('src'));
    expect(index.slotOf[indexOfPath(universe, 'latest')]).toBe(-1);
  });

  it('sums tokens in scope per top-level entry, heaviest first', () => {
    const { universe, scope, tokens } = build();
    const weights = computeWeights(buildIndex(universe), universe, scope, tokens);
    expect(weights.map((w) => [w.name, w.tokens, w.files])).toEqual([
      ['src', 1600, 2],
      ['docs', 250, 2],
      ['tests', 150, 1],
      [ROOT_FILES_NAME, 100, 1],
    ]);
    const total = weights.reduce((n, w) => n + w.share, 0);
    expect(total).toBeCloseTo(1);
  });

  it('returns nothing for an index of another universe', () => {
    const { universe, scope, tokens } = build();
    const other = buildIndex(build(ROWS, 5).universe);
    expect(computeWeights(other, universe, scope, tokens)).toEqual([]);
  });

  it('palette colours come from theme variables only', () => {
    expect(paletteColor(0)).toBe('var(--vscode-charts-blue)');
    expect(paletteColor(7)).toBe('var(--vscode-charts-green)');
    expect(paletteColor(-1)).toBe('var(--vscode-charts-foreground)');
  });
});

describe('stripSegments', () => {
  const w = (slot: number, tokens: number, total: number): Weight => ({
    slot,
    name: `f${slot}`,
    path: `f${slot}`,
    colorIndex: slot % 6,
    tokens,
    files: 1,
    share: tokens / total,
  });

  it('merges small entries into one remainder', () => {
    const weights = [w(0, 500, 1000), w(1, 300, 1000), w(2, 150, 1000), w(3, 30, 1000), w(4, 15, 1000), w(5, 5, 1000)];
    const segs = stripSegments(weights, 7, 0.02);
    expect(segs.map((s) => s.key)).toEqual(['s0', 's1', 's2', 's3', 'other']);
    const other = segs.at(-1);
    expect(other?.members).toBe(2);
    expect(other?.tokens).toBe(20);
  });

  it('keeps a single leftover as itself', () => {
    const segs = stripSegments([w(0, 990, 1000), w(1, 10, 1000)], 7, 0.02);
    expect(segs.map((s) => [s.key, s.other])).toEqual([
      ['s0', false],
      ['s1', false],
    ]);
  });
});

describe('topFiles', () => {
  it('lists the heaviest counted files in scope', () => {
    const { universe, scope, tokens } = build();
    expect(topFiles(universe, scope, tokens, 3).map((f) => [f.path, f.tokens])).toEqual([
      ['src/a.ts', 1000],
      ['src/b.ts', 600],
      ['docs/a.md', 200],
    ]);
    expect(topFiles(universe, scope, tokens, 0)).toEqual([]);
  });

  it('handles fewer files than requested', () => {
    const { universe, scope, tokens } = build();
    expect(topFiles(universe, scope, tokens, 50)).toHaveLength(6);
  });
});

describe('paths and budget', () => {
  it('orders a folder before its subtree', () => {
    const paths = ['a-b', 'a/b', 'a', 'a.txt'].sort(comparePaths);
    expect(paths).toEqual(['a', 'a/b', 'a-b', 'a.txt']);
  });

  it('finds paths by binary search', () => {
    const { universe } = build();
    for (let i = 0; i < universe.paths.length; i++) expect(indexOfPath(universe, universe.paths[i] as string)).toBe(i);
    expect(indexOfPath(universe, 'missing')).toBe(-1);
  });

  it('reports budget levels', () => {
    expect(budgetUse(100, 0, 0.8)).toBeUndefined();
    expect(budgetUse(50, 100, 0.8)?.level).toBe('ok');
    expect(budgetUse(85, 100, 0.8)?.level).toBe('warn');
    expect(budgetUse(120, 100, 0.8)).toMatchObject({ level: 'over', over: 20, ratio: 1.2 });
  });

  it('keeps kinds of the fixture straight', () => {
    expect(ROWS.filter((r) => r.kind === KIND_DIR)).toHaveLength(5);
  });
});
