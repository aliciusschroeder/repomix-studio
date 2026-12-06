// Repomix loading, universe order and entry kinds, and the frozen cache.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SnapFs } from '../../../src/engine/snapFs';
import { DEFAULT_IGNORE_PATTERNS } from '../../../src/shared/defaultIgnore';
import {
  BUNDLED_REPOMIX_VERSION,
  KIND_DIR,
  KIND_FILE,
  KIND_OTHER,
  KIND_SYMLINK,
  R_SPECIAL,
} from '../../../src/shared/model';
import { evaluate, pipeline, repomix, tempDir, writeTree } from './helpers';

let root: string;
let fifo = false;

beforeAll(() => {
  root = tempDir('rs-universe');
  writeTree(root, {
    'a/x.ts': '1',
    'a/y/z.ts': '2',
    'a-b.ts': '3',
    'a.b': '4',
    'a b/c.ts': '5',
    'A.ts': '6',
    '_x.ts': '7',
    'link.ts': { link: 'a/x.ts' },
  });
  try {
    const pipe = path.join(root, 'pipe');
    execFileSync('mkfifo', [pipe]);
    // On Windows, Git for Windows' MSYS mkfifo exits 0 but writes a `pipe.lnk` shortcut, not a FIFO.
    fifo = fs.lstatSync(pipe).isFIFO();
  } catch {
    // No mkfifo (or no FIFO support) on this platform; the special-file check is skipped.
  }
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

describe('repomix adapter', () => {
  it('loads the pinned package and every internal the engine relies on', async () => {
    const rx = await repomix();
    expect(rx.version).toBe(BUNDLED_REPOMIX_VERSION);
    expect([...rx.defaultIgnoreList]).toEqual([...DEFAULT_IGNORE_PATTERNS]);
    for (const [name, value] of Object.entries(rx)) {
      if (name === 'version' || name === 'entryPath' || name === 'defaultIgnoreList') continue;
      expect(typeof value, name).toBe('function');
    }
    expect(rx.resolveFileLevel('a.ts', { patterns: [{ pattern: '*.ts', directoryStructureOnly: true }] })).toBe(
      'directory-only',
    );
    expect(rx.expandIgnorePattern('**/x')).toEqual(['**/x/**']);
  });
});

describe('universe', () => {
  it('orders folders directly before their subtree, comparing `/` before every other character', async () => {
    const p = await pipeline(root, {});
    const paths = p.universe.paths;
    const key = (s: string) => s.replace(/\//g, '\u0000');
    expect(paths).toEqual([...paths].sort((x, y) => (key(x) < key(y) ? -1 : key(x) > key(y) ? 1 : 0)));
    expect(paths.slice(paths.indexOf('a'), paths.indexOf('a') + 5)).toEqual(['a', 'a/x.ts', 'a/y', 'a/y/z.ts', 'a b']);
    const a = paths.indexOf('a');
    expect(p.universe.end[a]).toBe(a + 4);
  });

  it('records kinds, sizes and special files', async () => {
    const p = await pipeline(root, {});
    const kind = (rel: string) => p.universe.kinds[p.universe.paths.indexOf(rel)];
    expect(kind('a')).toBe(KIND_DIR);
    expect(kind('a/x.ts')).toBe(KIND_FILE);
    expect(kind('link.ts')).toBe(KIND_SYMLINK);
    expect(p.universe.sizes[p.universe.paths.indexOf('a/x.ts')]).toBe(1);
    if (fifo) {
      expect(kind('pipe')).toBe(KIND_OTHER);
      const ev = await evaluate(p, {});
      expect((ev.flags[p.universe.paths.indexOf('pipe')] as number) & R_SPECIAL).toBe(R_SPECIAL);
    }
  });
});

describe('SnapFs', () => {
  it('answers frozen lookups from the cache and records unread folders', async () => {
    const snap = new SnapFs(root);
    snap.live.readdirSync(root);
    const reads = snap.diskReads;
    const frontier = new Set<string>();
    const frozen = snap.frozen(frontier);
    expect(frozen.readdirSync(path.join(root, 'a'))).toEqual([]);
    expect(frozen.statSync(path.join(root, 'a-b.ts')).isFile()).toBe(true);
    expect(() => frozen.statSync(path.join(root, 'nope.ts'))).toThrow(/ENOENT/);
    expect(() => frozen.statSync(path.join(root, '**', 'x.ts'))).toThrow(/ENOENT/);
    expect([...frontier]).toEqual([path.join(root, 'a')]);
    expect(snap.diskReads).toBe(reads);
  });

  it('drops listings on invalidate and stops at the entry limit', async () => {
    const snap = new SnapFs(root, 3);
    await snap.live.promises.readdir(root);
    expect(snap.listing(root)).toBeDefined();
    expect(await snap.live.promises.readdir(path.join(root, 'a'))).toEqual([]);
    expect(snap.limitExceeded).toBe(true);
    snap.invalidate([path.join(root, 'a-b.ts')]);
    expect(snap.listing(root)).toBeUndefined();
    expect(snap.limitExceeded).toBe(false);
  });
});
