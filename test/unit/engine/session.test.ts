// Session behaviour: serialized configures, rescans of single paths, the file limit, estimated counts.
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Session } from '../../../src/engine/session';
import type { EngineEvent, EngineOptions } from '../../../src/shared/engineProtocol';
import { R_UNSCANNED, T_ESTIMATE, T_EXACT } from '../../../src/shared/model';
import { buildWorker, EventLog, finalTokens, tempDir, writeTree } from './helpers';

let workerUrl: URL;
let root: string;

beforeAll(async () => {
  workerUrl = await buildWorker();
  root = tempDir('rs-session');
  const tree: Record<string, string> = {};
  for (let i = 0; i < 40; i++) tree[`src/m${i}/f${i}.ts`] = `export const v${i} = ${i};\n`;
  tree['docs/guide.md'] = '# guide\n';
  writeTree(root, tree);
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

const OPTIONS: EngineOptions = { maxFiles: 100_000, countExcluded: 'exact', verify: false, autoMeasureMaxFiles: 0 };

async function open(options: Partial<EngineOptions> = {}) {
  const log = new EventLog();
  const session = new Session(log.push, { workerUrl });
  await session.init({ root, options: { ...OPTIONS, ...options } });
  return { session, log };
}

const scopes = (events: EngineEvent[]) =>
  events.filter((e): e is Extract<EngineEvent, { event: 'scope' }> => e.event === 'scope');

describe('session', () => {
  it('answers preview and explain before the first configure', async () => {
    const { session } = await open();
    try {
      expect((await session.preview({ list: 'ignore', pattern: 'src' })).error).toBeDefined();
      expect(session.explain({ path: 'src' }).found).toBe(false);
    } finally {
      await session.dispose();
    }
  });

  it('serializes configures: every call gets a result, only the latest needs a full evaluation', async () => {
    const { session, log } = await open();
    try {
      const calls = [1, 2, 3, 4, 5, 6].map((rev) =>
        session.configure({ rev, config: { ignore: { customPatterns: [`src/m${rev}/**`] } }, rules: [] }),
      );
      calls.push(session.configure({ rev: 7, config: { output: { style: 'nope' as 'xml' } }, rules: [] }));
      const results = await Promise.all(calls);
      expect(results.slice(0, 6)).toEqual(Array(6).fill({ issues: [] }));
      expect(results[6]?.issues[0]?.path).toBe('output.style');
      const revs = scopes(log.events).map((e) => e.configRev);
      expect(revs.at(-1)).toBe(6);
      expect(revs.length).toBeLessThan(6);
      await finalTokens(log, scopes(log.events).at(-1)?.data.rev ?? -1);
    } finally {
      await session.dispose();
    }
  });

  it('rescans single paths and picks up new files', async () => {
    const { session, log } = await open();
    try {
      await session.configure({ rev: 1, config: {}, rules: [] });
      fs.writeFileSync(path.join(root, 'src/m1/added.ts'), 'export const added = 1;\n');
      await session.rescan({ paths: [path.join(root, 'src/m1/added.ts')] });
      const universes = log.events.filter((e) => e.event === 'universe');
      expect(universes.length).toBe(2);
      const last = universes.at(-1);
      expect(last?.event === 'universe' && last.data.paths).toContain('src/m1/added.ts');
      expect(scopes(log.events).at(-1)?.configRev).toBe(1);
    } finally {
      fs.rmSync(path.join(root, 'src/m1/added.ts'), { force: true });
      await session.dispose();
    }
  });

  it('stops reading at the file limit and reports it', async () => {
    const { session, log } = await open({ maxFiles: 20 });
    try {
      await session.configure({ rev: 1, config: {}, rules: [] });
      const universe = log.events.find((e) => e.event === 'universe');
      if (universe?.event !== 'universe') throw new Error('no universe');
      expect(universe.data.truncated).toBe(true);
      const scope = scopes(log.events)[0];
      const unread = universe.data.paths.filter((_, i) => ((scope?.data.flags[i] ?? 0) & R_UNSCANNED) !== 0);
      expect(unread.length).toBeGreaterThan(0);
      expect(log.events.some((e) => e.event === 'status' && e.data.limitHit === 20)).toBe(true);
    } finally {
      await session.dispose();
    }
  });

  it('estimates files out of scope with countExcluded: estimate', async () => {
    const { session, log } = await open({ countExcluded: 'estimate' });
    try {
      await session.configure({ rev: 1, config: { include: ['docs/**'] }, rules: [] });
      const universe = log.events.find((e) => e.event === 'universe');
      if (universe?.event !== 'universe') throw new Error('no universe');
      const tokens = await finalTokens(log, scopes(log.events)[0]?.data.rev ?? -1);
      const at = (p: string) => universe.data.paths.indexOf(p);
      expect(tokens.data.states[at('docs/guide.md')]).toBe(T_EXACT);
      expect(tokens.data.states[at('src/m3/f3.ts')]).toBe(T_ESTIMATE);
      expect(tokens.data.tokens[at('src/m3/f3.ts')]).toBe(
        Math.ceil((universe.data.sizes[at('src/m3/f3.ts')] ?? 0) / 3.7),
      );
      expect(session.filesCounted).toBe(1);
    } finally {
      await session.dispose();
    }
  });

  it('measures every transform automatically when few files are in scope', async () => {
    const { session, log } = await open({ autoMeasureMaxFiles: 100 });
    try {
      await session.configure({ rev: 1, config: {}, rules: [] });
      const done = new Set<string>();
      await log.waitFor((e) => {
        if (e.event === 'transform' && e.data.state === 'done') done.add(e.data.id);
        return done.size === 5;
      });
      const lineNumbers = log.events.find(
        (e) => e.event === 'transform' && e.data.id === 'showLineNumbers' && e.data.state === 'done',
      );
      expect(lineNumbers?.event === 'transform' && lineNumbers.data.onTokens).toBeGreaterThan(0);
    } finally {
      await session.dispose();
    }
  });
});
