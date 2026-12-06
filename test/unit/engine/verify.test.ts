// Verification: the disk changes behind the engine's back (no rescan); verification notices, rescans once and
// ends at `ok`. A difference that survives the rescan is reported with samples.
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Scope } from '../../../src/engine/scope';
import { Session } from '../../../src/engine/session';
import type { EngineEvent } from '../../../src/shared/engineProtocol';
import { R_GITIGNORE, R_UNSCANNED } from '../../../src/shared/model';
import { buildWorker, EventLog, tempDir, writeTree } from './helpers';

let workerUrl: URL;
let root: string;

beforeAll(async () => {
  workerUrl = await buildWorker();
  root = tempDir('rs-verify');
  writeTree(root, {
    '.gitignore': 'build/\n',
    'src/a.ts': 'a',
    'src/b.ts': 'b',
    'docs/guide.md': '# guide',
    'build/out.js': 'x',
  });
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

const OPTIONS = { maxFiles: 100_000, countExcluded: 'estimate' as const, verify: true, autoMeasureMaxFiles: 0 };
const verifyIs = (state: string) => (e: EngineEvent) => e.event === 'status' && e.data.verify === state;

describe('verify', () => {
  it('notices a stale cache, rescans and ends at ok', { timeout: 60_000 }, async () => {
    const log = new EventLog();
    const session = new Session(log.push, { workerUrl, verifyDelayMs: 50 });
    try {
      await session.init({ root, options: OPTIONS });
      await session.configure({ rev: 1, config: {}, rules: [] });
      await log.waitFor(verifyIs('ok'));

      // Behind the engine's back: a new file, a deleted file, and a .gitignore that now hides docs/.
      fs.writeFileSync(path.join(root, 'src/new.ts'), 'new');
      fs.rmSync(path.join(root, 'src/b.ts'));
      fs.writeFileSync(path.join(root, '.gitignore'), 'build/\ndocs/\n');
      const mark = log.events.length;
      await session.configure({ rev: 2, config: {}, rules: [] });
      const scope2 = log.events.find((e, i) => i >= mark && e.event === 'scope');
      expect(scope2).toBeDefined();

      await log.next(verifyIs('ok'));
      const after = log.events.slice(mark);
      expect(after.some((e) => e.event === 'log' && /Verification found \d+ difference/.test(e.message))).toBe(true);
      expect(after.some(verifyIs('mismatch'))).toBe(false);
      const universe = after.filter((e) => e.event === 'universe').at(-1);
      if (universe?.event !== 'universe') throw new Error('no rescan');
      expect(universe.data.paths).toContain('src/new.ts');
      expect(universe.data.paths).not.toContain('src/b.ts');
      // docs/ is now pruned by the scan, so the folder is what gets explained.
      expect(universe.data.paths).not.toContain('docs/guide.md');
      expect(session.explain({ path: 'docs' }).reasons).toEqual([
        { flag: R_GITIGNORE, file: '.gitignore', line: 2, pattern: 'docs/' },
        { flag: R_UNSCANNED },
      ]);
    } finally {
      await session.dispose();
    }
  });

  it('reports a difference that survives the rescan', { timeout: 60_000 }, async () => {
    const log = new EventLog();
    const session = new Session(log.push, { workerUrl, verifyDelayMs: 50 });
    // Simulates an engine bug: the composed scope drops one file Repomix packs.
    // oxlint-disable-next-line typescript/unbound-method -- called with apply(this) below
    const original = Scope.prototype.evaluate;
    Scope.prototype.evaluate = async function (this: Scope, ...args) {
      const ev = await original.apply(this, args);
      const i = this.universe.index.get('src/a.ts') as number;
      ev.inScope[i >> 3] = (ev.inScope[i >> 3] as number) & ~(1 << (i & 7));
      return ev;
    };
    try {
      await session.init({ root, options: OPTIONS });
      await session.configure({ rev: 1, config: {}, rules: [] });
      const status = await log.waitFor(verifyIs('mismatch'));
      expect(status.event === 'status' && status.data.verifyDetail).toEqual({ missing: ['src/a.ts'], extra: [] });
      expect(log.events.filter((e) => e.event === 'universe').length).toBe(2);
    } finally {
      Scope.prototype.evaluate = original;
      await session.dispose();
    }
  });
});
