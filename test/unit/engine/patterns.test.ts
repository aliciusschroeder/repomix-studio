// The pattern builders in src/shared/patterns.ts select exactly the intended path when fed back through the
// engine (and through Repomix itself), next to decoys that a sloppy escape would also match.
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { R_REPOMIXIGNORE } from '../../../src/shared/model';
import {
  ignorePatternFor,
  includeNeedsEscaping,
  includePatternFor,
  levelPatternFor,
  repomixignoreLineFor,
} from '../../../src/shared/patterns';
import {
  evaluate,
  inScopeFiles,
  isPortableName,
  pipeline,
  portableTree,
  realFiles,
  repomix,
  setPaths,
  tempDir,
  writeTree,
} from './helpers';

// Names with `*`, `?`, `\` or a trailing space cannot exist on Windows; those cases run on POSIX only.
const TREE = portableTree({
  'app/(site)/[id]/page.tsx': 'a',
  'app/(site)/[id]/other.tsx': 'b',
  'app/(site)/i/page.tsx': 'c',
  'app/site/[id]/page.tsx': 'd',
  'space dir/my file.ts': 'e',
  'space dir/my  file.ts': 'f',
  'space dirx/my file.ts': 'g',
  'weird{brace}.ts': 'h',
  'weirdbrace.ts': 'i',
  'pick{a,b}.ts': 'j',
  'picka.ts': 'k',
  'star*name.ts': 'l',
  'starXname.ts': 'm',
  '!bang.ts': 'n',
  'bang.ts': 'o',
  'q?mark.ts': 'p',
  'qxmark.ts': 'q',
  '[abc].ts': 'r',
  'a.ts': 's',
  '#hash.ts': 't',
  'trailing ': 'u',
  trailing: 'v',
  'back\\slash.ts': 'w',
  'backslash.ts': 'x',
  'plus+(x).ts': 'y',
  'plusx.ts': 'z',
});

/** Paths under test: [path, isDir]. */
const ALL_TARGETS: [string, boolean][] = [
  ['app/(site)/[id]/page.tsx', false],
  ['app/(site)/[id]', true],
  ['app/(site)', true],
  ['space dir/my file.ts', false],
  ['space dir', true],
  ['weird{brace}.ts', false],
  ['pick{a,b}.ts', false],
  ['star*name.ts', false],
  ['!bang.ts', false],
  ['q?mark.ts', false],
  ['[abc].ts', false],
  ['#hash.ts', false],
  ['trailing ', false],
  ['back\\slash.ts', false],
  ['plus+(x).ts', false],
];
const TARGETS = ALL_TARGETS.filter(([target]) => isPortableName(target));

let root: string;
beforeAll(() => {
  root = tempDir('rs-patterns');
  writeTree(root, TREE);
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

const ALL_OFF = { useGitignore: false, useDotIgnore: false, useDefaultPatterns: false };

/** The entry and, for folders, everything below it. */
const selection = (paths: string[], target: string, isDir: boolean) =>
  paths.filter((p) => p === target || (isDir && p.startsWith(`${target}/`))).sort();

describe('ignorePatternFor', () => {
  it.each(TARGETS)('%s', async (target, isDir) => {
    const pattern = ignorePatternFor(target, isDir);
    const config = { ignore: { ...ALL_OFF, customPatterns: [pattern] } };
    const p = await pipeline(root, config);
    const ev = await evaluate(p, config);
    expect(setPaths(p.universe, ev.ruleSets.x0?.match ?? new Uint8Array()), pattern).toEqual(
      selection(p.universe.paths, target, isDir),
    );
    const files = Object.keys(TREE).sort();
    const expected = files.filter((f) => !selection(files, target, isDir).includes(f));
    expect(inScopeFiles(p.universe, ev.flags)).toEqual(expected);
    expect(await realFiles(await repomix(), root, config)).toEqual(expected);
  });
});

// Detail-level patterns reuse the ignore escapes but are matched with minimatch (Repomix's `resolveFileLevel`
// and the engine's level matcher), not globby, so they get their own round trip.
describe('levelPatternFor', () => {
  const levelRun = async (target: string, isDir: boolean) => {
    const pattern = levelPatternFor(target, isDir);
    const config = { ignore: ALL_OFF, output: { patterns: [{ pattern, compress: true }] } };
    const p = await pipeline(root, config);
    const ev = await evaluate(p, config);
    const files = Object.keys(TREE).sort();
    const engine = setPaths(p.universe, ev.ruleSets.l0?.match ?? new Uint8Array()).filter((f) => files.includes(f));
    const rx = await repomix();
    const real = files.filter((f) => rx.resolveFileLevel(f, config.output) === 'compress');
    return { pattern, files, engine, real };
  };

  // Repomix turns every `\` in a file path into `/` before matching a level, so no pattern reaches a file whose
  // name contains a backslash (possible on POSIX only); see the last test.
  it.each(TARGETS.filter(([t]) => !t.includes('\\')))('%s', async (target, isDir) => {
    const { pattern, files, engine, real } = await levelRun(target, isDir);
    const expected = selection(files, target, isDir);
    expect(expected.length).toBeGreaterThan(0);
    expect(engine, pattern).toEqual(expected);
    expect(real, pattern).toEqual(expected);
  });

  it.runIf(isPortableName('back\\slash.ts'))(
    'backslash names: the builder pattern does not match, in Repomix and in the engine alike',
    async () => {
      const { engine, real } = await levelRun('back\\slash.ts', false);
      expect(real).toEqual([]);
      expect(engine).toEqual(real);
    },
  );
});

describe('includePatternFor', () => {
  it.each(TARGETS)('%s', async (target, isDir) => {
    if (includeNeedsEscaping(target)) {
      // Repomix cannot express these as include patterns; the host must not offer them.
      expect(/[*?{}\\]/.test(target) || target.startsWith('!')).toBe(true);
      return;
    }
    const pattern = includePatternFor(target, isDir);
    const config = { include: [pattern], ignore: ALL_OFF };
    const p = await pipeline(root, config);
    const ev = await evaluate(p, config);
    const files = Object.keys(TREE).sort();
    const expected = selection(files, target, isDir);
    expect(expected.length).toBeGreaterThan(0);
    expect(inScopeFiles(p.universe, ev.flags), pattern).toEqual(expected);
    expect(await realFiles(await repomix(), root, config)).toEqual(expected);
  });
});

// A backslash in a file name (possible on Linux only) defeats the anchored .repomixignore line the builder
// writes: Repomix itself does not apply `/back\\slash.ts`. The engine agrees with Repomix; see the last test.
const IGNORE_FILE_TARGETS = TARGETS.filter(([t]) => !t.includes('\\'));

describe('repomixignoreLineFor', () => {
  it.each(IGNORE_FILE_TARGETS)('%s', async (target, isDir) => {
    const line = repomixignoreLineFor(target, isDir);
    fs.writeFileSync(path.join(root, '.repomixignore'), `${line}\n`);
    try {
      const config = { ignore: ALL_OFF };
      const p = await pipeline(root, config);
      const ev = await evaluate(p, config);
      const flagged = p.universe.paths.filter((_, i) => ((ev.flags[i] as number) & R_REPOMIXIGNORE) !== 0).sort();
      expect(flagged, line).toEqual(selection(p.universe.paths, target, isDir));
      expect(inScopeFiles(p.universe, ev.flags)).toEqual(await realFiles(await repomix(), root, config));
    } finally {
      fs.rmSync(path.join(root, '.repomixignore'));
    }
  });

  it.each(IGNORE_FILE_TARGETS.filter(([t, isDir]) => !isDir && !t.includes('/')))(
    'negated line re-includes %s',
    async (target) => {
      fs.writeFileSync(path.join(root, '.gitignore'), '*\n');
      fs.writeFileSync(path.join(root, '.repomixignore'), `${repomixignoreLineFor(target, false, true)}\n`);
      try {
        const config = { ignore: { useDefaultPatterns: false } };
        const p = await pipeline(root, config);
        const ev = await evaluate(p, config);
        expect(inScopeFiles(p.universe, ev.flags)).toEqual([target]);
        expect(await realFiles(await repomix(), root, config)).toEqual([target]);
      } finally {
        fs.rmSync(path.join(root, '.gitignore'));
        fs.rmSync(path.join(root, '.repomixignore'));
      }
    },
  );

  it.runIf(isPortableName('back\\slash.ts'))(
    'backslash names: the builder line does not match, in Repomix and in the engine alike',
    async () => {
      const target = 'back\\slash.ts';
      fs.writeFileSync(path.join(root, '.repomixignore'), `${repomixignoreLineFor(target, false)}\n`);
      try {
        const config = { ignore: ALL_OFF };
        const p = await pipeline(root, config);
        const ev = await evaluate(p, config);
        const real = await realFiles(await repomix(), root, config);
        expect(real).toContain(target);
        expect(inScopeFiles(p.universe, ev.flags)).toEqual(real);
      } finally {
        fs.rmSync(path.join(root, '.repomixignore'));
      }
    },
  );
});
