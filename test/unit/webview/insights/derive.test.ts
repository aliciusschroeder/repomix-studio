import { describe, expect, it } from 'vitest';
import {
  R_CUSTOM,
  R_DEFAULT,
  R_UNSCANNED,
  type RepomixConfig,
  type Rule,
  T_ERROR,
  T_SKIP_BINARY,
  T_SKIP_SIZE,
  type TransformReport,
} from '../../../../src/shared/model';
import type { WebToHost } from '../../../../src/shared/protocol';
import {
  applySuggestion,
  byExtension,
  computeSuggestions,
  F_DATA,
  F_GEN,
  F_LOCK,
  F_MAP,
  F_MIN,
  F_SNAP,
  rankFiles,
  rankFolders,
  rulesMatchingNothing,
  type Suggestion,
  skippedFiles,
  traitsOf,
  unscannedFolders,
} from '../../../../src/webview/state/insights';
import { derived, type FileSpec, makeRepo, makeStore, ruleSets } from './helpers';

const BASE: FileSpec[] = [
  { path: 'README.md', tokens: 2_000 },
  { path: 'src/a.ts', tokens: 40_000 },
  { path: 'src/b.ts', tokens: 30_000 },
  { path: 'src/c.tsx', tokens: 20_000 },
  { path: 'Makefile', tokens: 500 },
];

function suggest(extra: FileSpec[], opts: { config?: RepomixConfig; transforms?: TransformReport } = {}) {
  const repo = makeRepo([...BASE, ...extra]);
  const { structure, weights } = derived(repo);
  return computeSuggestions({
    universe: repo.universe,
    structure,
    weights,
    config: opts.config ?? {},
    transforms: opts.transforms ?? {},
  });
}
const byId = (list: Suggestion[], id: string) => list.find((s) => s.id === id);
const patternsOf = (s: Suggestion | undefined): string[] => {
  const a = s?.actions[0];
  return a && a.kind !== 'set' ? a.patterns : [];
};

describe('name traits', () => {
  it('recognises the suggestion families precisely', () => {
    expect(traitsOf('pnpm-lock.yaml') & F_LOCK).toBeTruthy();
    expect(traitsOf('pnpm-lock.yaml') & F_DATA).toBe(0);
    expect(traitsOf('web/app.min.js') & F_MIN).toBeTruthy();
    expect(traitsOf('web/admin.js') & F_MIN).toBe(0);
    expect(traitsOf('dist/app.js.map') & F_MAP).toBeTruthy();
    expect(traitsOf('docs/site.map') & F_MAP).toBe(0);
    expect(traitsOf('a/__snapshots__/x.txt') & F_SNAP).toBeTruthy();
    expect(traitsOf('a/x.snap') & F_SNAP).toBeTruthy();
    expect(traitsOf('api/x.pb.go') & F_GEN).toBeTruthy();
    expect(traitsOf('api/x_pb2.py') & F_GEN).toBeTruthy();
    expect(traitsOf('api/types.generated.ts') & F_GEN).toBeTruthy();
    expect(traitsOf('src/generator.ts') & F_GEN).toBe(0);
    expect(traitsOf('data/seed.csv') & F_DATA).toBeTruthy();
  });
});

describe('weights and rankings', () => {
  const repo = makeRepo([
    ...BASE,
    { path: 'packages/api/src/x.ts', tokens: 9_000 },
    { path: 'packages/api/src/y.ts', tokens: 1_000 },
    { path: 'src/out.ts', tokens: 99_000, flags: R_CUSTOM },
  ]);
  const { structure, weights } = derived(repo);

  it('sums only files in scope', () => {
    expect(weights.total).toBe(92_500 + 10_000);
    expect(weights.tokens[repo.index('src')]).toBe(90_000);
    expect(weights.files[repo.index('src')]).toBe(3);
  });

  it('ranks files heaviest first', () => {
    const ranked = [...rankFiles(repo.universe, weights)].map((i) => repo.universe.paths[i]);
    expect(ranked.slice(0, 3)).toEqual(['src/a.ts', 'src/b.ts', 'src/c.tsx']);
    expect(ranked).not.toContain('src/out.ts');
  });

  it('ranks folders and drops a folder whose tokens all sit in one subfolder', () => {
    const ranked = [...rankFolders(repo.universe, structure, weights)].map((i) => repo.universe.paths[i]);
    expect(ranked).toEqual(['src', 'packages/api/src']);
  });

  it('aggregates tokens and files by extension', () => {
    const types = byExtension(repo.universe, structure, weights);
    expect(types.map((t) => [t.ext, t.files, t.tokens])).toEqual([
      ['ts', 4, 80_000],
      ['tsx', 1, 20_000],
      ['md', 1, 2_000],
      ['', 1, 500],
    ]);
    expect(types[0]?.share).toBeCloseTo(80_000 / 102_500);
  });
});

describe('notes', () => {
  it('lists skipped files by reason, only in scope', () => {
    const repo = makeRepo([
      { path: 'a.png', state: T_SKIP_BINARY },
      { path: 'b.png', state: T_SKIP_BINARY, flags: R_DEFAULT },
      { path: 'big.sql', state: T_SKIP_SIZE },
      { path: 'broken.ts', state: T_ERROR },
      { path: 'ok.ts', tokens: 5 },
    ]);
    const s = skippedFiles(repo.universe, repo.scope, repo.tokens);
    expect(s.binary.map((i) => repo.universe.paths[i])).toEqual(['a.png']);
    expect(s.size.map((i) => repo.universe.paths[i])).toEqual(['big.sql']);
    expect(s.encoding).toEqual([]);
    expect(s.error.map((i) => repo.universe.paths[i])).toEqual(['broken.ts']);
  });

  it('finds unscanned folders and rules that match nothing', () => {
    const repo = makeRepo([{ path: 'src/a.ts', tokens: 5 }]);
    const n = repo.n;
    const universe = {
      ...repo.universe,
      paths: [...repo.universe.paths, 'zz_node_modules'],
      kinds: Uint8Array.from([...repo.universe.kinds, 1]),
    };
    const scope = { ...repo.scope, flags: Uint16Array.from([...repo.scope.flags, R_DEFAULT | R_UNSCANNED]) };
    expect(unscannedFolders(universe, scope)).toEqual([n]);
    const rule = (id: string, enabled = true): Rule => ({ id, list: 'ignore', pattern: id, enabled, hints: [] });
    scope.rules = { hit: ruleSets(n + 1, [1]), miss: ruleSets(n + 1, []), off: ruleSets(n + 1, []) };
    const found = rulesMatchingNothing([rule('hit'), rule('miss'), rule('off', false), rule('unknown')], scope);
    expect(found.map((r) => r.id)).toEqual(['miss']);
  });
});

describe('suggestions', () => {
  it('suggests lockfiles in scope, one pattern per name', () => {
    const s = byId(
      suggest([
        { path: 'yarn.lock', tokens: 5_000 },
        { path: 'web/yarn.lock', tokens: 3_000 },
      ]),
      'lockfiles',
    );
    expect(s?.tokens).toBe(8_000);
    expect(s?.files).toBe(2);
    expect(s?.actions).toEqual([{ kind: 'ignore', label: 'Ignore', patterns: ['**/yarn.lock'] }]);
  });

  it('does not suggest lockfiles that are out of scope or too light', () => {
    expect(byId(suggest([{ path: 'yarn.lock', tokens: 5_000, flags: R_DEFAULT }]), 'lockfiles')).toBeUndefined();
    expect(byId(suggest([{ path: 'yarn.lock', tokens: 300 }]), 'lockfiles')).toBeUndefined();
  });

  it('suggests minified files and source maps with exact patterns', () => {
    const list = suggest([
      { path: 'public/app.min.js', tokens: 6_000 },
      { path: 'public/app.min.css', tokens: 2_000 },
      { path: 'public/app.js.map', tokens: 9_000 },
      { path: 'public/admin.js', tokens: 9_000 },
    ]);
    const minified = byId(list, 'minified');
    expect(minified?.tokens).toBe(8_000);
    expect(new Set(patternsOf(minified))).toEqual(new Set(['**/*.min.js', '**/*.min.css']));
    expect(byId(list, 'sourcemaps')?.actions[0]).toEqual({
      kind: 'ignore',
      label: 'Ignore',
      patterns: ['**/*.js.map'],
    });
    expect(byId(suggest([{ path: 'public/admin.js', tokens: 9_000 }]), 'minified')).toBeUndefined();
  });

  it('suggests snapshots by extension and by folder', () => {
    const s = byId(
      suggest([
        { path: 'test/__snapshots__/a.txt', tokens: 3_000 },
        { path: 'test/b.snap', tokens: 3_000 },
      ]),
      'snapshots',
    );
    expect(new Set(patternsOf(s))).toEqual(new Set(['**/__snapshots__/**', '**/*.snap']));
  });

  it('suggests SVG only above 2% of the scope', () => {
    // BASE weighs 92,500 tokens.
    const heavy = byId(suggest([{ path: 'img/a.svg', tokens: 3_000 }]), 'svg');
    expect(heavy?.actions.map((a) => a.label)).toEqual(['Ignore', 'Tree only']);
    expect(heavy?.actions[1]).toEqual({ kind: 'level', label: 'Tree only', level: 'treeOnly', patterns: ['**/*.svg'] });
    expect(byId(suggest([{ path: 'img/a.svg', tokens: 1_500 }]), 'svg')).toBeUndefined();
  });

  it('suggests single data files that are among the heaviest', () => {
    const list = suggest([{ path: 'data/seed (1).json', tokens: 25_000 }]);
    const s = byId(list, 'data:data/seed (1).json');
    expect(s?.tokens).toBe(25_000);
    expect(s?.actions).toEqual([
      { kind: 'ignore', label: 'Ignore', patterns: ['data/seed \\(1\\).json'] },
      { kind: 'level', label: 'Tree only', level: 'treeOnly', patterns: ['data/seed \\(1\\).json'] },
    ]);
    // Not among the heaviest: ten bigger files.
    const big = Array.from({ length: 10 }, (_, k) => ({ path: `src/big${k}.ts`, tokens: 50_000 }));
    expect(suggest([...big, { path: 'data/x.json', tokens: 6_000 }]).some((x) => x.id.startsWith('data:'))).toBe(false);
  });

  it('suggests generated code', () => {
    const s = byId(
      suggest([
        { path: 'api/a.pb.go', tokens: 2_000 },
        { path: 'py/a_pb2.py', tokens: 2_000 },
        { path: 'src/schema.generated.ts', tokens: 2_000 },
      ]),
      'generated',
    );
    expect(s?.tokens).toBe(6_000);
    expect(new Set(patternsOf(s))).toEqual(new Set(['**/*.pb.go', '**/*_pb2.py', '**/*.generated.*']));
  });

  it('suggests shortening base64 only with a measured saving and the option off', () => {
    const measured: TransformReport = {
      truncateBase64: {
        id: 'truncateBase64',
        state: 'done',
        offTokens: 92_500,
        onTokens: 80_000,
        files: 3,
        top: [{ path: 'src/a.ts', off: 40_000, on: 30_000 }],
      },
    };
    const s = byId(suggest([], { transforms: measured }), 'base64');
    expect(s?.tokens).toBe(12_500);
    expect(s?.actions).toEqual([{ kind: 'set', label: 'Shorten base64', path: 'output.truncateBase64', value: true }]);
    expect(
      byId(suggest([], { transforms: measured, config: { output: { truncateBase64: true } } }), 'base64'),
    ).toBeUndefined();
    const unknown: TransformReport = {
      truncateBase64: {
        ...(measured.truncateBase64 as NonNullable<TransformReport['truncateBase64']>),
        state: 'unknown',
      },
    };
    expect(byId(suggest([], { transforms: unknown }), 'base64')).toBeUndefined();
  });

  it('sorts by saving and suggests nothing for a clean scope', () => {
    expect(suggest([])).toEqual([]);
    const list = suggest([
      { path: 'yarn.lock', tokens: 5_000 },
      { path: 'a.min.js', tokens: 9_000 },
    ]);
    expect(list.map((s) => s.id)).toEqual(['minified', 'lockfiles']);
  });

  it('posts the messages each action stands for', () => {
    const { store, sent } = makeStore();
    applySuggestion(store, { kind: 'ignore', label: 'Ignore', patterns: ['**/a', '**/b'] });
    applySuggestion(store, { kind: 'level', label: 'Tree only', level: 'treeOnly', patterns: ['**/*.svg'] });
    applySuggestion(store, { kind: 'set', label: 'Shorten base64', path: 'output.truncateBase64', value: true });
    expect(sent).toEqual<WebToHost[]>([
      { type: 'rule.add', list: 'ignore', pattern: '**/a' },
      { type: 'rule.add', list: 'ignore', pattern: '**/b' },
      { type: 'rule.add', list: 'level', pattern: '**/*.svg', level: 'treeOnly' },
      { type: 'set', path: 'output.truncateBase64', value: true },
    ]);
  });
});
