import { describe, expect, it } from 'vitest';
import { KIND_DIR, KIND_FILE, T_EXACT, type UniverseData } from '../../../../src/shared/model';
import {
  CELL_FILE,
  CELL_GROUP,
  CELL_REST,
  type Cell,
  LABEL_H,
  layoutMap,
  MAX_CELLS,
  squarify,
} from '../../../../src/webview/scope/map/layout';
import { comparePaths } from '../../../../src/webview/state/derive';
import { buildStructure, entryWeights } from '../../../../src/webview/state/insights';
import { derived, makeRepo } from './helpers';

const EPS = 1e-6;

function rng(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const overlap = (a: number[], b: number[]) =>
  Math.min(a[0]! + a[2]!, b[0]! + b[2]!) - Math.max(a[0]!, b[0]!) > EPS &&
  Math.min(a[1]! + a[3]!, b[1]! + b[3]!) - Math.max(a[1]!, b[1]!) > EPS;

describe('squarify', () => {
  for (const [w, h] of [
    [900, 600],
    [300, 800],
    [100, 100],
  ] as const) {
    it(`tiles a ${w}x${h} rect with areas proportional to the values`, () => {
      const r = rng(w + h);
      const values = Array.from({ length: 200 }, () => 1 + r() ** 3 * 1000).sort((a, b) => b - a);
      const sum = values.reduce((a, b) => a + b, 0);
      const out = squarify(values, { x: 10, y: 20, w, h });
      const rects: number[][] = [];
      let area = 0;
      for (let i = 0; i < values.length; i++) {
        const rect = [out[i * 4]!, out[i * 4 + 1]!, out[i * 4 + 2]!, out[i * 4 + 3]!];
        rects.push(rect);
        const a = rect[2]! * rect[3]!;
        area += a;
        expect(a / (w * h)).toBeCloseTo(values[i]! / sum, 6);
        expect(rect[0]!).toBeGreaterThanOrEqual(10 - EPS);
        expect(rect[1]!).toBeGreaterThanOrEqual(20 - EPS);
        expect(rect[0]! + rect[2]!).toBeLessThanOrEqual(10 + w + 1e-3);
        expect(rect[1]! + rect[3]!).toBeLessThanOrEqual(20 + h + 1e-3);
      }
      expect(area).toBeCloseTo(w * h, 3);
      for (let i = 0; i < rects.length; i++)
        for (let j = i + 1; j < rects.length; j++) expect(overlap(rects[i]!, rects[j]!)).toBe(false);
    });
  }

  it('keeps aspect ratios reasonable for equal values', () => {
    const out = squarify(
      Array.from({ length: 16 }, () => 1),
      { x: 0, y: 0, w: 400, h: 400 },
    );
    for (let i = 0; i < 16; i++) {
      const ratio = Math.max(out[i * 4 + 2]! / out[i * 4 + 3]!, out[i * 4 + 3]! / out[i * 4 + 2]!);
      expect(ratio).toBeLessThan(2.01);
    }
  });

  it('returns nothing for an empty rect or no weight', () => {
    expect([...squarify([], { x: 0, y: 0, w: 10, h: 10 })]).toEqual([]);
    expect([...squarify([1, 2], { x: 0, y: 0, w: 0, h: 10 })]).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
  });
});

/** A universe of `files` files spread over nested folders, built directly as typed arrays. */
function bigUniverse(files: number): UniverseData {
  const r = rng(42);
  const paths = new Set<string>();
  for (let k = 0; k < files; k++) {
    const depth = 1 + Math.floor(r() * 4);
    const parts: string[] = [];
    for (let d = 0; d < depth; d++) parts.push(`d${Math.floor(r() * (d === 0 ? 12 : 8))}`);
    const path = `${parts.join('/')}/f${k}.ts`;
    paths.add(path);
    for (let d = 1; d <= depth; d++) paths.add(parts.slice(0, d).join('/'));
  }
  const sorted = [...paths].sort(comparePaths);
  return {
    rev: 1,
    root: '/r',
    paths: sorted,
    kinds: Uint8Array.from(sorted.map((p) => (/\/f\d+\.ts$/.test(p) ? KIND_FILE : KIND_DIR))),
    sizes: new Float64Array(sorted.length),
    truncated: false,
  };
}

describe('layoutMap', () => {
  const repo = makeRepo([
    { path: 'src/a.ts', tokens: 5000 },
    { path: 'src/b.ts', tokens: 3000 },
    { path: 'src/lib/c.ts', tokens: 2000 },
    { path: 'docs/x.md', tokens: 4000 },
    { path: 'README.md', tokens: 1000 },
    ...Array.from({ length: 40 }, (_, k) => ({ path: `src/tiny/t${k}.ts`, tokens: 1 })),
  ]);
  const { structure, weights } = derived(repo);

  it('groups by folder and keeps children inside their group, below its label', () => {
    const cells = layoutMap({ universe: repo.universe, structure, weights, zoom: -1, width: 600, height: 400 });
    const src = cells.find((c) => c.kind === CELL_GROUP && repo.universe.paths[c.index] === 'src') as Cell;
    expect(src).toBeDefined();
    const inside = cells.filter(
      (c) => c.depth === 1 && c.index >= 0 && (repo.universe.paths[c.index] as string).startsWith('src/'),
    );
    expect(inside.length).toBeGreaterThan(0);
    for (const c of inside) {
      expect(c.x).toBeGreaterThanOrEqual(src.x - EPS);
      expect(c.y).toBeGreaterThanOrEqual(src.y + LABEL_H - EPS);
      expect(c.x + c.w).toBeLessThanOrEqual(src.x + src.w + EPS);
      expect(c.y + c.h).toBeLessThanOrEqual(src.y + src.h + EPS);
    }
    // Top-level areas are proportional to tokens.
    const top = cells.filter((c) => c.depth === 0);
    const total = top.reduce((a, c) => a + c.tokens, 0);
    for (const c of top) expect((c.w * c.h) / (600 * 400)).toBeCloseTo(c.tokens / total, 6);
  });

  it('merges files too small to draw into one cell per folder', () => {
    const many = makeRepo([
      { path: 'lib/big.ts', tokens: 100_000 },
      ...Array.from({ length: 40 }, (_, k) => ({ path: `lib/s${k}.ts`, tokens: 1 })),
    ]);
    const d = derived(many);
    const cells = layoutMap({ ...d, universe: many.universe, zoom: many.index('lib'), width: 600, height: 400 });
    const rest = cells.filter((c) => c.kind === CELL_REST);
    expect(rest).toHaveLength(1);
    expect(rest[0]?.files).toBe(40);
    expect(rest[0]?.tokens).toBe(40);
    expect(cells.filter((c) => c.kind === CELL_FILE)).toHaveLength(1);
  });

  it('lays out only the zoomed folder', () => {
    const zoom = repo.index('src');
    const cells = layoutMap({ universe: repo.universe, structure, weights, zoom, width: 300, height: 300 });
    const paths = cells.filter((c) => c.kind === CELL_FILE).map((c) => repo.universe.paths[c.index]);
    expect(paths).toContain('src/a.ts');
    expect(paths).not.toContain('docs/x.md');
    const area = cells.filter((c) => c.depth === 0).reduce((a, c) => a + c.w * c.h, 0);
    expect(area).toBeCloseTo(300 * 300, 3);
  });

  it('stays fast and bounded with 40,000 files', () => {
    const universe = bigUniverse(40_000);
    const n = universe.paths.length;
    const r = rng(7);
    const tokens = new Uint32Array(n);
    const states = new Uint8Array(n);
    for (let i = 0; i < n; i++)
      if (universe.kinds[i] === KIND_FILE) {
        tokens[i] = 1 + Math.floor(r() ** 4 * 20_000);
        states[i] = T_EXACT;
      }
    const scope = {
      universeRev: 1,
      rev: 1,
      flags: new Uint16Array(n),
      levels: new Uint8Array(n),
      rules: {},
      sources: {},
    };
    const t0 = performance.now();
    const structure = buildStructure(universe);
    const weights = entryWeights(universe, structure, scope, { universeRev: 1, rev: 1, tokens, states });
    if (!weights) throw new Error('no weights');
    const t1 = performance.now();
    const cells = layoutMap({ universe, structure, weights, zoom: -1, width: 900, height: 600 });
    const t2 = performance.now();
    expect(cells.length).toBeLessThanOrEqual(MAX_CELLS);
    expect(cells.length).toBeGreaterThan(100);
    expect(t1 - t0).toBeLessThan(400);
    expect(t2 - t1).toBeLessThan(150);
    for (const c of cells) {
      expect(c.x).toBeGreaterThanOrEqual(-EPS);
      expect(c.y).toBeGreaterThanOrEqual(-EPS);
      expect(c.x + c.w).toBeLessThanOrEqual(900 + 1e-3);
      expect(c.y + c.h).toBeLessThanOrEqual(600 + 1e-3);
    }
    // Siblings never overlap.
    const byParent = new Map<string, Cell[]>();
    for (const c of cells) {
      const key = `${c.depth}`;
      byParent.set(key, [...(byParent.get(key) ?? []), c]);
    }
    const level0 = byParent.get('0') ?? [];
    for (let i = 0; i < level0.length; i++)
      for (let j = i + 1; j < level0.length; j++) {
        const a = level0[i]!;
        const b = level0[j]!;
        expect(overlap([a.x, a.y, a.w, a.h], [b.x, b.y, b.w, b.h])).toBe(false);
      }
  });
});
