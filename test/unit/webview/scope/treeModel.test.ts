import { describe, expect, it } from 'vitest';
import { bitSet, bitsNew } from '../../../../src/shared/bits';
import { KIND_DIR, KIND_FILE, R_CUSTOM, R_DEFAULT, R_UNSCANNED, T_EXACT } from '../../../../src/shared/model';
import {
  allFolders,
  buildStructure,
  changedEntries,
  computeAggregates,
  flatten,
  ROW_CLOSED,
  ROW_LEAF,
  ROW_OPEN,
  TRI_ALL,
  TRI_NONE,
  TRI_SOME,
} from '../../../../src/webview/state/treeModel';
import { build, ROWS } from '../fixtures';

const setup = (rows = ROWS) => {
  const { universe, scope, tokens } = build(rows);
  const s = buildStructure(universe);
  const agg = computeAggregates(s, universe, scope, tokens);
  if (!agg) throw new Error('no aggregates');
  const at = (p: string) => universe.paths.indexOf(p);
  const expanded = new Uint8Array(s.n);
  const names = (opts: Partial<Parameters<typeof flatten>[2]> = {}) => {
    const f = flatten(agg, scope, { expanded, ...opts });
    return [...f.rows.subarray(0, f.length)].map((i) => universe.paths[i]);
  };
  return { universe, scope, tokens, s, agg, at, expanded, names };
};

describe('tree structure', () => {
  it('finds parents, depth, subtree ends and children in name order (folders first)', () => {
    const { s, at } = setup();
    expect(s.parent[at('src/lib/c.ts')]).toBe(at('src/lib'));
    expect(s.parent[at('src')]).toBe(-1);
    expect(s.depth[at('src/lib/c.ts')]).toBe(2);
    expect(s.end[at('src')]).toBe(at('tests'));
    const root = [...s.children.subarray(s.childStart[s.n], s.childStart[s.n + 1])].map((i) => s.paths[i]);
    expect(root).toEqual(['docs', 'node_modules', 'src', 'tests', 'latest', 'README.md']);
    const src = [...s.children.subarray(s.childStart[at('src')], s.childStart[at('src') + 1])].map((i) => s.paths[i]);
    expect(src).toEqual(['src/lib', 'src/a.ts', 'src/b.ts', 'src/img.png']);
  });
});

describe('aggregates', () => {
  it('sums files and tokens in scope per folder and derives the tri-state', () => {
    const { agg, at, s } = setup();
    const src = at('src');
    expect(agg.allFiles[src]).toBe(5);
    expect(agg.inFiles[src]).toBe(4);
    expect(agg.inTokens[src]).toBe(1600);
    expect(agg.allTokens[src]).toBe(2500);
    expect(agg.tri[src]).toBe(TRI_SOME);
    expect(agg.tri[at('docs')]).toBe(TRI_ALL);
    expect(agg.tri[at('node_modules')]).toBe(TRI_NONE);
    expect(agg.tri[at('src/lib/out.ts')]).toBe(TRI_NONE);
    expect(agg.pending[src]).not.toBe(0);
    expect(agg.inFiles[s.n]).toBe(8);
    expect(agg.maxChildIn[src]).toBe(1000);
  });

  it('reports entries whose state changed between two passes', () => {
    const { universe, scope, tokens, s, agg, at } = setup();
    const flags = scope.flags.slice();
    const a = at('src/a.ts');
    flags[a] = flags[a]! | R_CUSTOM;
    const next = computeAggregates(s, universe, { ...scope, rev: 2, flags }, tokens);
    const mask = changedEntries(agg, next!);
    expect(mask?.[at('src/a.ts')]).toBe(1);
    expect(mask?.[at('docs')]).toBe(0);
  });
});

describe('flatten', () => {
  it('shows top-level entries and opens expanded folders', () => {
    const { names, expanded, at } = setup();
    expect(names()).toEqual(['docs', 'node_modules', 'src', 'tests', 'latest', 'README.md']);
    expanded[at('src')] = 1;
    expect(names()).toEqual([
      'docs',
      'node_modules',
      'src',
      'src/lib',
      'src/a.ts',
      'src/b.ts',
      'src/img.png',
      'tests',
      'latest',
      'README.md',
    ]);
  });

  it('marks rows that open, are open, or are leaves; unscanned folders are leaves', () => {
    const { agg, scope, s, at } = setup();
    const expanded = new Uint8Array(s.n);
    expanded[at('src')] = 1;
    const f = flatten(agg, scope, { expanded });
    const rowOf = (p: string) => [...f.rows.subarray(0, f.length)].indexOf(at(p));
    expect(f.open[rowOf('src')]).toBe(ROW_OPEN);
    expect(f.open[rowOf('docs')]).toBe(ROW_CLOSED);
    expect(f.open[rowOf('node_modules')]).toBe(ROW_LEAF);
    expect(f.pos[rowOf('src')]).toBe(3);
    expect(f.size[rowOf('src')]).toBe(6);
  });

  it('filters by name and keeps ancestors visible, opening them', () => {
    const { names } = setup();
    expect(names({ filter: 'c.ts' })).toEqual(['src', 'src/lib', 'src/lib/c.ts']);
    expect(names({ filter: 'lib/OUT' })).toEqual(['src', 'src/lib', 'src/lib/out.ts']);
  });

  it('a matching folder does not open everything below it', () => {
    const { names } = setup();
    expect(names({ filter: 'lib' })).toEqual(['src', 'src/lib']);
  });

  it('narrows to in-scope, out-of-scope and changed entries', () => {
    const { names, at } = setup();
    expect(names({ view: 'out' })).toEqual(['node_modules', 'src', 'src/lib', 'src/lib/out.ts', 'latest']);
    expect(names({ view: 'in', filter: 'b.ts' })).toEqual(['src', 'src/b.ts']);
    expect(names({ view: 'changed', changed: (i) => i === at('docs/a.md') })).toEqual(['docs', 'docs/a.md']);
  });

  it('narrows to the entries a rule matches', () => {
    const { names, at, universe } = setup();
    const focus = bitsNew(universe.paths.length);
    bitSet(focus, at('tests/x.test.ts'));
    expect(names({ focus })).toEqual(['tests', 'tests/x.test.ts']);
  });

  it('respects a folder the user closed while narrowed', () => {
    const { names, at, s } = setup();
    const collapsed = new Uint8Array(s.n);
    collapsed[at('src')] = 1;
    expect(names({ filter: 'c.ts', collapsed })).toEqual(['src']);
  });

  it('sorts by tokens', () => {
    const { names, expanded, at } = setup();
    expanded[at('src')] = 1;
    const out = names({ sort: 'tokens' });
    expect(out.slice(0, 5)).toEqual(['src', 'src/a.ts', 'src/b.ts', 'src/lib', 'src/img.png']);
  });
});

describe('scale', () => {
  it('handles 40,000 entries within a frame budget', () => {
    const rows: { path: string; kind: number; size: number; tokens: number; state: number; flags?: number }[] = [];
    for (let a = 0; a < 40; a++) {
      rows.push({ path: `pkg${String(a).padStart(2, '0')}`, kind: KIND_DIR, size: 0, tokens: 0, state: 0 });
      for (let b = 0; b < 25; b++) {
        const dir = `pkg${String(a).padStart(2, '0')}/d${String(b).padStart(2, '0')}`;
        rows.push({ path: dir, kind: KIND_DIR, size: 0, tokens: 0, state: 0, flags: b === 3 ? R_DEFAULT : 0 });
        for (let c = 0; c < 39; c++)
          rows.push({
            path: `${dir}/f${String(c).padStart(2, '0')}.ts`,
            kind: KIND_FILE,
            size: 1000,
            tokens: 100 + c,
            state: T_EXACT,
            flags: b === 3 ? R_DEFAULT : c % 7 === 0 ? R_CUSTOM : 0,
          });
      }
    }
    rows.push({ path: 'zz', kind: KIND_DIR, size: 0, tokens: 0, state: 0, flags: R_UNSCANNED | R_DEFAULT });
    expect(rows.length).toBeGreaterThan(40_000);
    const { universe, scope, tokens } = build(rows);
    const s = buildStructure(universe);
    // Best of three after a warm-up, so a busy machine does not decide the result.
    const time = (fn: () => void) => {
      fn();
      let best = Number.POSITIVE_INFINITY;
      for (let k = 0; k < 3; k++) {
        const start = performance.now();
        fn();
        best = Math.min(best, performance.now() - start);
      }
      return best;
    };
    let agg = computeAggregates(s, universe, scope, tokens);
    const aggMs = time(() => {
      agg = computeAggregates(s, universe, scope, tokens);
    });
    const expanded = allFolders(s);
    let f = flatten(agg!, scope, { expanded });
    const nameMs = time(() => {
      f = flatten(agg!, scope, { expanded });
    });
    const tokensMs = time(() => flatten(agg!, scope, { expanded, sort: 'tokens' }));
    const filterMs = time(() => flatten(agg!, scope, { expanded, filter: 'f1' }));
    const collapsedMs = time(() => flatten(agg!, scope, { expanded: new Uint8Array(s.n) }));
    expect(f.length).toBe(rows.length);
    // Generous bounds: the suite runs in parallel workers. Typical numbers are a fraction of these.
    expect(aggMs).toBeLessThan(25);
    expect(nameMs).toBeLessThan(16);
    expect(tokensMs).toBeLessThan(16);
    expect(filterMs).toBeLessThan(16);
    expect(collapsedMs).toBeLessThan(8);
    console.log(
      `40k: aggregate ${aggMs.toFixed(1)} ms, flatten ${nameMs.toFixed(1)} / ${tokensMs.toFixed(1)} / ${filterMs.toFixed(1)} / ${collapsedMs.toFixed(1)} ms`,
    );
  });
});
