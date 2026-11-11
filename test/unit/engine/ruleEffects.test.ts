// Rule effects: toggling any rule in a second configure changes exactly the files its `effect` set announced,
// for enabled and switched-off rules of the include, ignore and detail-level lists.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Evaluation } from '../../../src/engine/scope';
import { bitGet } from '../../../src/shared/bits';
import type { EngineRule } from '../../../src/shared/engineProtocol';
import type { FileLevel, RepomixConfig } from '../../../src/shared/model';
import { KIND_FILE } from '../../../src/shared/model';
import { makeFixture, removeFixture } from './fixture';
import { type Pipeline, pipeline, setPaths } from './helpers';

const rule = (
  id: string,
  list: EngineRule['list'],
  pattern: string,
  enabled: boolean,
  level?: FileLevel,
): EngineRule => ({
  id,
  list,
  pattern,
  enabled,
  ...(level ? { level } : {}),
});

/** Display order per list with switched-off rules interleaved, as the host sends them. */
const IGNORE_AND_LEVEL: EngineRule[] = [
  rule('x0', 'ignore', 'docs', true),
  rule('x1', 'ignore', '**/*.ts', false),
  rule('x2', 'ignore', '**/*.log', true),
  rule('x3', 'ignore', 'src/util/', true),
  rule('x4', 'ignore', 'space dir', false),
  rule('x5', 'ignore', '**/.gitignore', true),
  rule('x6', 'ignore', 'tests/**', true),
  rule('x7', 'ignore', '!src/b.ts', false),
  rule('x8', 'ignore', '**/page.tsx', true),
  rule('x9', 'ignore', 'docs', true),
  rule('x10', 'ignore', '**/docs', false),
  rule('x11', 'ignore', 'src/index.ts', true),
  rule('l0', 'level', 'src/**', true, 'compress'),
  rule('l1', 'level', 'app/**', false, 'treeOnly'),
  rule('l2', 'level', '**/*.md', true, 'treeOnly'),
  rule('l3', 'level', 'src/util/**', false, 'full'),
  rule('l4', 'level', '**/*.ts', true, 'full'),
];

const INCLUDE: EngineRule[] = [
  rule('i0', 'include', 'src/**', true),
  rule('i1', 'include', 'tests/**', false),
  rule('i2', 'include', '!src/b.ts', true),
  rule('i3', 'include', 'app/**', true),
  rule('i4', 'include', '!**/*.md', false),
  rule('i5', 'include', '**/*.md', true),
  rule('i6', 'include', 'packages/**', false),
  rule('i7', 'include', '!app/(site)/**', true),
  rule('i8', 'include', 'a/**', true),
];

function configOf(rules: EngineRule[], compress = false): RepomixConfig {
  const enabled = (list: string) => rules.filter((r) => r.list === list && r.enabled);
  return {
    include: enabled('include').map((r) => r.pattern),
    ignore: { customPatterns: enabled('ignore').map((r) => r.pattern) },
    output: {
      compress,
      patterns: enabled('level').map((r) =>
        r.level === 'treeOnly'
          ? { pattern: r.pattern, directoryStructureOnly: true }
          : r.level === 'compress'
            ? { pattern: r.pattern, compress: true }
            : { pattern: r.pattern },
      ),
    },
  };
}

let fixture: { outer: string; proj: string };
let p: Pipeline;

beforeAll(async () => {
  fixture = makeFixture();
  p = await pipeline(fixture.proj, {});
});
afterAll(() => removeFixture(fixture.outer));

let rev = 0;
const run = (rules: EngineRule[], compress = false): Promise<Evaluation> =>
  p.scope.evaluate(++rev, rev, p.rx.mergeConfigs(fixture.proj, configOf(rules, compress), {}), rules);

const flipped = (a: Evaluation, b: Evaluation): string[] => {
  const out: string[] = [];
  for (let i = 0; i < p.universe.paths.length; i++) {
    if (p.universe.kinds[i] !== KIND_FILE) continue;
    if (bitGet(a.inScope, i) !== bitGet(b.inScope, i)) out.push(p.universe.paths[i] as string);
  }
  return out.sort();
};

const levelChanged = (a: Evaluation, b: Evaluation): string[] => {
  const out: string[] = [];
  for (let i = 0; i < p.universe.paths.length; i++)
    if (a.levels[i] !== b.levels[i]) out.push(p.universe.paths[i] as string);
  return out.sort();
};

const toggle = (rules: EngineRule[], id: string): EngineRule[] =>
  rules.map((r) => (r.id === id ? { ...r, enabled: !r.enabled } : r));

describe.each([
  ['ignore and level rules, no include list', IGNORE_AND_LEVEL, false],
  ['ignore and level rules with output.compress', IGNORE_AND_LEVEL, true],
  ['include rules with ignore and level rules', [...INCLUDE, ...IGNORE_AND_LEVEL], false],
] as const)('%s', (_name, rules, compress) => {
  it.each(rules.map((r) => [`${r.list} ${r.enabled ? 'on' : 'off'} ${r.pattern}`, r.id]))(
    'toggling %s changes exactly its effect set',
    async (_label, id) => {
      const before = await run([...rules], compress);
      const after = await run(toggle([...rules], id), compress);
      const sets = before.ruleSets[id];
      expect(sets).toBeDefined();
      const announced = setPaths(p.universe, sets?.effect ?? new Uint8Array());
      const r = rules.find((x) => x.id === id) as EngineRule;
      if (r.list === 'level') expect(levelChanged(before, after)).toEqual(announced);
      else {
        expect(flipped(before, after)).toEqual(announced);
        // Toggling back restores the announced set from the other side.
        expect(setPaths(p.universe, after.ruleSets[id]?.effect ?? new Uint8Array())).toEqual(announced);
      }
    },
  );
});

describe('rule match sets', () => {
  it('reports what a line matches on its own', async () => {
    const ev = await run([...INCLUDE, ...IGNORE_AND_LEVEL]);
    const match = (id: string) => setPaths(p.universe, ev.ruleSets[id]?.match ?? new Uint8Array());
    expect(match('x0')).toEqual(['docs', 'docs/api', 'docs/api/ref.md', 'docs/guide.md']);
    expect(match('i2')).toEqual(['src/b.ts']);
    expect(match('x7')).toEqual([]);
    expect(match('l2')).toContain('packages/docs/readme.md');
    // The switched-off `**/*.ts` matches files in folders the scan pruned only as far as it could see.
    expect(match('x1')).toContain('src/ignored-dir/z.ts');
  });
});
