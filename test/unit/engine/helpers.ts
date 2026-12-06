// Shared helpers for the engine tests: fixture trees in temp folders and direct access to the scope pipeline.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { GlobRunner } from '../../../src/engine/globRuns';
import { loadRepomix, type MergedConfig, type RepomixApi } from '../../../src/engine/repomixAdapter';
import { type Evaluation, Scope } from '../../../src/engine/scope';
import { SnapFs } from '../../../src/engine/snapFs';
import { buildUniverse, scan, type Universe } from '../../../src/engine/universe';
import { bitGet } from '../../../src/shared/bits';
import type { EngineEvent, EngineRule } from '../../../src/shared/engineProtocol';
import type { RepomixConfig } from '../../../src/shared/model';
import { EXCLUDE_MASK, KIND_FILE, T_PENDING } from '../../../src/shared/model';

export const REPO = path.resolve(__dirname, '../../..');

export const repomix = (): Promise<RepomixApi> => loadRepomix();

/** A fresh empty folder under the OS temp folder. */
export const tempDir = (prefix: string): string => {
  fs.mkdirSync(os.tmpdir(), { recursive: true });
  return fs.mkdtempSync(path.join(os.tmpdir(), `${prefix}-`));
};

/** Tree spec: file path → content; `{ link }` makes a symlink (target relative to the link's folder); `{ dir }` an empty folder. */
export type TreeSpec = Record<string, string | Buffer | { link: string } | { dir: true }>;

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i;

/** Whether Windows can hold one path segment as a file or folder name. */
const isWindowsSegment = (seg: string): boolean =>
  !/[<>:"|?*\\]|[ .]$/.test(seg) &&
  !WINDOWS_RESERVED.test(seg) &&
  !Array.from(seg).some((ch) => (ch.codePointAt(0) as number) < 0x20);

/**
 * Whether the platform's file system can hold this relative path. Windows rejects `<>:"|?*` and control
 * characters in names, treats `\` as a separator, drops a trailing space or dot, and reserves device names such
 * as `CON`, `NUL` or `COM1` (with any extension, so `nul.ts` too). POSIX holds everything but `/` and NUL.
 */
export const isPortableName = (rel: string): boolean =>
  process.platform !== 'win32' || rel.split('/').every(isWindowsSegment);

/** The entries of `spec` the platform can create (see `isPortableName`). */
export const portableTree = <T extends TreeSpec>(spec: T): T =>
  Object.fromEntries(Object.entries(spec).filter(([rel]) => isPortableName(rel))) as T;

export function writeTree(root: string, spec: TreeSpec): void {
  for (const [rel, value] of Object.entries(spec)) {
    const abs = path.join(root, rel);
    if (typeof value === 'object' && 'dir' in value) {
      fs.mkdirSync(abs, { recursive: true });
      continue;
    }
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    if (typeof value === 'object' && 'link' in value) fs.symlinkSync(value.link, abs);
    else fs.writeFileSync(abs, value);
  }
}

export interface Pipeline {
  rx: RepomixApi;
  snap: SnapFs;
  universe: Universe;
  scope: Scope;
  merged: MergedConfig;
}

/** Runs scan → universe → scope for one root and config, the way the session does. */
export async function pipeline(root: string, config: RepomixConfig, rev = 1): Promise<Pipeline> {
  const rx = await repomix();
  const merged = rx.mergeConfigs(root, config, {});
  const snap = new SnapFs(root);
  const runner = new GlobRunner(rx, snap);
  await scan(rx, snap, runner, merged);
  const universe = await buildUniverse(snap, rev);
  const scope = new Scope(rx, snap, runner, universe, merged);
  await scope.prepare();
  return { rx, snap, universe, scope, merged };
}

/** Rules for every line of a config, all enabled, with ids `i0`, `x0`, `l0`. */
export function rulesOf(config: RepomixConfig): EngineRule[] {
  return [
    ...(config.include ?? []).map((pattern, k) => ({ id: `i${k}`, list: 'include' as const, pattern, enabled: true })),
    ...(config.ignore?.customPatterns ?? []).map((pattern, k) => ({
      id: `x${k}`,
      list: 'ignore' as const,
      pattern,
      enabled: true,
    })),
    ...(config.output?.patterns ?? []).map((p, k) => ({
      id: `l${k}`,
      list: 'level' as const,
      pattern: p.pattern,
      enabled: true,
      level: p.directoryStructureOnly ? ('treeOnly' as const) : p.compress ? ('compress' as const) : ('full' as const),
    })),
  ];
}

export async function evaluate(p: Pipeline, config: RepomixConfig, rules = rulesOf(config)): Promise<Evaluation> {
  const merged = p.rx.mergeConfigs(p.universe.root, config, {});
  return p.scope.evaluate(1, 1, merged, rules);
}

/** Files the composed scope marks in scope, sorted. */
export function inScopeFiles(u: Universe, flags: Uint16Array): string[] {
  const out: string[] = [];
  for (let i = 0; i < u.paths.length; i++) {
    if (u.kinds[i] === KIND_FILE && ((flags[i] as number) & EXCLUDE_MASK) === 0) out.push(u.paths[i] as string);
  }
  return out.sort();
}

export function setPaths(u: Universe, bits: Uint8Array): string[] {
  const out: string[] = [];
  for (let i = 0; i < u.paths.length; i++) if (bitGet(bits, i)) out.push(u.paths[i] as string);
  return out.sort();
}

/** What Repomix itself packs: its plain `searchFiles` on the real disk. */
export async function realFiles(rx: RepomixApi, root: string, config: RepomixConfig): Promise<string[]> {
  const merged = rx.mergeConfigs(root, config, {});
  const result = await rx.searchFiles(root, merged);
  return [...result.filePaths].sort();
}

/** Small deterministic PRNG (mulberry32) for the randomized tests. */
export function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Bundles the metrics worker into a temp folder, the way esbuild.mjs bundles it into dist/. Each test file gets
 * its own copy, so parallel test files never race on dist/.
 */
export async function buildWorker(): Promise<URL> {
  const esbuild = await import('esbuild');
  const outdir = tempDir('rs-worker');
  await esbuild.build({
    entryPoints: { metricsWorker: path.join(REPO, 'src/engine/metricsWorker.ts') },
    outdir,
    outExtension: { '.js': '.mjs' },
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    external: ['repomix'],
    logLevel: 'silent',
  });
  return pathToFileURL(path.join(outdir, 'metricsWorker.mjs'));
}

/** Collects engine events and lets a test wait for one that satisfies a predicate. */
export class EventLog {
  readonly events: EngineEvent[] = [];
  private waiters: { test: (e: EngineEvent) => boolean; resolve: (e: EngineEvent) => void }[] = [];

  readonly push = (event: EngineEvent): void => {
    this.events.push(event);
    this.waiters = this.waiters.filter((w) => {
      if (!w.test(event)) return true;
      w.resolve(event);
      return false;
    });
  };

  /** Resolves with the first event (already seen or future) that passes `test`. */
  waitFor<E extends EngineEvent>(test: (e: EngineEvent) => e is E, timeoutMs?: number): Promise<E>;
  waitFor(test: (e: EngineEvent) => boolean, timeoutMs?: number): Promise<EngineEvent>;
  waitFor(test: (e: EngineEvent) => boolean, timeoutMs = 60_000): Promise<EngineEvent> {
    const seen = this.events.find(test);
    if (seen) return Promise.resolve(seen);
    return this.next(test, timeoutMs);
  }

  /** Waits for a future event only. */
  next(test: (e: EngineEvent) => boolean, timeoutMs = 60_000): Promise<EngineEvent> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out waiting for an engine event')), timeoutMs);
      this.waiters.push({
        test,
        resolve: (e) => {
          clearTimeout(timer);
          resolve(e);
        },
      });
    });
  }
}

type TokensEvent = Extract<EngineEvent, { event: 'tokens' }>;

/** The first `tokens` event for scope `rev` with no pending file. */
export const finalTokens = (log: EventLog, rev: number): Promise<TokensEvent> =>
  log.waitFor(
    (e): e is TokensEvent => e.event === 'tokens' && e.data.rev === rev && !e.data.states.includes(T_PENDING),
  ) as Promise<TokensEvent>;
