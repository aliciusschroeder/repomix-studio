// Explain names the right rule / ignore file and line; preview never touches the disk and predicts what adding
// or replacing a rule really does.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Evaluation } from '../../../src/engine/scope';
import { bitGet } from '../../../src/shared/bits';
import type { EngineRule, ExplainRaw, PreviewParams } from '../../../src/shared/engineProtocol';
import type { RepomixConfig } from '../../../src/shared/model';
import {
  KIND_FILE,
  R_CUSTOM,
  R_DEFAULT,
  R_GIT_EXCLUDE,
  R_GITIGNORE,
  R_INCLUDE_MISS,
  R_OUTPUT_FILE,
  R_REPOMIXIGNORE,
  R_SYMLINK,
  R_UNSCANNED,
} from '../../../src/shared/model';
import { makeFixture, removeFixture } from './fixture';
import { type Pipeline, pipeline, rulesOf, setPaths } from './helpers';

let fixture: { outer: string; proj: string };
let proj: Pipeline;
let outer: Pipeline;

beforeAll(async () => {
  fixture = makeFixture();
  proj = await pipeline(fixture.proj, {});
  outer = await pipeline(fixture.outer, {});
});
afterAll(() => removeFixture(fixture.outer));

let rev = 0;
const evaluate = (p: Pipeline, config: RepomixConfig, rules: EngineRule[] = rulesOf(config)) =>
  p.scope.evaluate(++rev, rev, p.rx.mergeConfigs(p.universe.root, config, {}), rules);

const explain = (p: Pipeline, ev: Evaluation, path: string): ExplainRaw => p.scope.explain(ev, path, 0, 0);
const reason = (x: ExplainRaw, flag: number) => x.reasons.find((r) => r.flag === flag);

describe('explain', () => {
  it('names the ignore file and line, including rules in nested and parent files', async () => {
    const ev = await evaluate(proj, {});
    expect(reason(explain(proj, ev, 'src/util/x.gen.ts'), R_GITIGNORE)).toEqual({
      flag: R_GITIGNORE,
      file: 'src/util/.gitignore',
      line: 1,
      pattern: '*.gen.ts',
    });
    expect(reason(explain(proj, ev, 'error.log'), R_GITIGNORE)).toEqual({
      flag: R_GITIGNORE,
      file: '../.gitignore',
      line: 1,
      pattern: '*.log',
    });
    expect(reason(explain(proj, ev, 'generated/out.ts'), R_GITIGNORE)).toMatchObject({
      file: '../.gitignore',
      line: 4,
      via: 'generated',
    });
    // .repomixignore re-includes a/ and then ignores its contents: the deciding rule is line 2.
    expect(reason(explain(proj, ev, 'a/c.ts'), R_REPOMIXIGNORE)).toEqual({
      flag: R_REPOMIXIGNORE,
      file: '.repomixignore',
      line: 2,
      pattern: '/a/*',
    });
    expect(reason(explain(proj, ev, 'a/d/e.ts'), R_REPOMIXIGNORE)).toMatchObject({ line: 2, via: 'a/d' });
    expect(explain(proj, ev, 'a/b/file').reasons).toEqual([]);
    expect(reason(explain(proj, ev, 'src/secret-key.ts'), R_REPOMIXIGNORE)).toMatchObject({
      file: 'src/.repomixignore',
      line: 1,
    });
  });

  it('names default patterns, the output file, symlinks and unread folders', async () => {
    const ev = await evaluate(proj, {});
    const debug = explain(proj, ev, 'debug.log');
    expect(reason(debug, R_DEFAULT)).toEqual({ flag: R_DEFAULT, pattern: '**/*.log' });
    // `!debug.log` in .repomixignore wins over the parent `*.log`.
    expect(reason(debug, R_GITIGNORE)).toBeUndefined();
    expect(reason(explain(proj, ev, 'dist'), R_DEFAULT)).toEqual({ flag: R_DEFAULT, pattern: 'dist/**' });
    const nodeModules = explain(proj, ev, 'node_modules');
    expect(nodeModules.isDir).toBe(true);
    expect(reason(nodeModules, R_DEFAULT)?.pattern).toBe('**/node_modules/**');
    expect(reason(nodeModules, R_GITIGNORE)).toMatchObject({ file: '.gitignore', line: 2, pattern: 'node_modules' });
    expect(reason(nodeModules, R_UNSCANNED)).toBeDefined();
    expect(reason(explain(proj, ev, 'repomix-output.xml'), R_OUTPUT_FILE)).toEqual({
      flag: R_OUTPUT_FILE,
      pattern: 'repomix-output.xml',
    });
    expect(reason(explain(proj, ev, 'link-to-file.ts'), R_SYMLINK)).toBeDefined();
    expect(explain(proj, ev, 'no/such/file').found).toBe(false);
  });

  it('names .git/info/exclude lines', async () => {
    const ev = await evaluate(outer, {});
    expect(reason(explain(outer, ev, 'secret.txt'), R_GIT_EXCLUDE)).toEqual({
      flag: R_GIT_EXCLUDE,
      file: '.git/info/exclude',
      line: 2,
      pattern: 'secret.txt',
    });
    // `/local-only/` prunes the folder, so the scan never reads it: the folder is explained, not its files.
    expect(reason(explain(outer, ev, 'local-only'), R_GIT_EXCLUDE)).toEqual({
      flag: R_GIT_EXCLUDE,
      file: '.git/info/exclude',
      line: 3,
      pattern: '/local-only/',
    });
    expect(reason(explain(outer, ev, 'proj/excluded-by-git.ts'), R_GIT_EXCLUDE)?.line).toBe(6);
  });

  it('names custom and include lines, counts siblings and reports includedBy', async () => {
    const config: RepomixConfig = {
      include: ['docs/**', 'src/**', '**/*.md'],
      ignore: { customPatterns: ['docs', '**/b.ts'] },
    };
    const ev = await evaluate(proj, config);
    const ref = explain(proj, ev, 'docs/api/ref.md');
    expect(reason(ref, R_CUSTOM)).toEqual({ flag: R_CUSTOM, ruleId: 'x0', pattern: 'docs', via: 'docs' });
    expect(ref.siblings).toEqual({ x0: 1 });
    expect(ref.includedBy).toEqual(['docs/**', '**/*.md']);
    expect(reason(explain(proj, ev, 'src/b.ts'), R_CUSTOM)).toEqual({
      flag: R_CUSTOM,
      ruleId: 'x1',
      pattern: '**/b.ts',
    });
    expect(reason(explain(proj, ev, 'tests/a.test.ts'), R_INCLUDE_MISS)).toEqual({ flag: R_INCLUDE_MISS });
    const index = explain(proj, ev, 'src/index.ts');
    expect(index.flags).toBe(0);
    expect(index.reasons).toEqual([{ flag: 0, ruleId: 'i1', pattern: 'src/**' }]);
  });
});

describe('preview', () => {
  const BASE: RepomixConfig = {
    include: ['src/**', 'docs/**', 'app/**', '**/*.md'],
    ignore: { customPatterns: ['docs/api/**', '**/*.tsx'] },
    output: { patterns: [{ pattern: 'src/**', compress: true }] },
  };

  const flipped = (a: Evaluation, b: Evaluation): string[] => {
    const u = proj.universe;
    const out: string[] = [];
    for (let i = 0; i < u.paths.length; i++) {
      if (u.kinds[i] === KIND_FILE && bitGet(a.inScope, i) !== bitGet(b.inScope, i)) out.push(u.paths[i] as string);
    }
    return out.sort();
  };
  const levelChanged = (a: Evaluation, b: Evaluation): string[] =>
    proj.universe.paths.filter((_, i) => a.levels[i] !== b.levels[i]).sort();

  /** Applies a preview for real: adds the rule, or replaces the rule `replaceId`. */
  function applied(config: RepomixConfig, params: PreviewParams): RepomixConfig {
    const list =
      params.list === 'include'
        ? [...(config.include ?? [])]
        : params.list === 'ignore'
          ? [...(config.ignore?.customPatterns ?? [])]
          : [];
    const rules = rulesOf(config);
    const replaced = rules.find((r) => r.id === params.replaceId);
    if (params.list === 'level') {
      const patterns = [...(config.output?.patterns ?? [])];
      const next = { pattern: params.pattern, compress: true };
      if (replaced)
        patterns[Number(replaced.id.slice(1))] = { ...patterns[Number(replaced.id.slice(1))], pattern: params.pattern };
      else patterns.push(next);
      return { ...config, output: { ...config.output, patterns } };
    }
    if (replaced) list[Number(replaced.id.slice(1))] = params.pattern;
    else list.push(params.pattern);
    return params.list === 'include'
      ? { ...config, include: list }
      : { ...config, ignore: { ...config.ignore, customPatterns: list } };
  }

  it.each<[string, PreviewParams]>([
    ['add ignore', { list: 'ignore', pattern: 'src/util/**' }],
    ['add ignore that overlaps', { list: 'ignore', pattern: '**/*.md' }],
    ['replace ignore', { list: 'ignore', pattern: 'docs/guide.md', replaceId: 'x0' }],
    ['replace ignore with itself', { list: 'ignore', pattern: '**/*.tsx', replaceId: 'x1' }],
    ['add include', { list: 'include', pattern: 'tests/**' }],
    ['add include negation', { list: 'include', pattern: '!src/util/**' }],
    ['replace include', { list: 'include', pattern: 'packages/**', replaceId: 'i1' }],
    ['add level', { list: 'level', pattern: '**/*.md' }],
    ['replace level', { list: 'level', pattern: 'src/util/**', replaceId: 'l0' }],
  ])('%s: predicts the real change without touching the disk', async (_name, params) => {
    const before = await evaluate(proj, BASE);
    const reads = proj.snap.diskReads;
    const result = await proj.scope.preview(before, params);
    expect(proj.snap.diskReads).toBe(reads);
    expect(result.universeRev).toBe(proj.universe.rev);
    const after = await evaluate(proj, applied(BASE, params));
    const announced = setPaths(proj.universe, result.sets?.effect ?? new Uint8Array());
    if (params.list === 'level') expect(levelChanged(before, after)).toEqual(announced);
    else expect(flipped(before, after)).toEqual(announced);
    expect(result.sets?.match).toBeInstanceOf(Uint8Array);
  });

  it('reports matches inside folders it cannot see as frontier', async () => {
    const ev = await evaluate(proj, BASE);
    const result = await proj.scope.preview(ev, { list: 'ignore', pattern: 'node_modules/pkg/**' });
    expect(result.sets?.frontier).toEqual(['node_modules']);
    const everywhere = await proj.scope.preview(ev, { list: 'ignore', pattern: '**/*.js' });
    expect(everywhere.sets?.frontier).toEqual(expect.arrayContaining(['node_modules', 'dist', 'build']));
    const scanned = await proj.scope.preview(ev, { list: 'ignore', pattern: 'src/**' });
    expect(scanned.sets?.frontier).toBeUndefined();
  });
});
