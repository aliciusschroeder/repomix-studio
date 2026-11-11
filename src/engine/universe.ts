// The universe U: every entry of every cached directory, in an order where a folder is followed by its whole
// subtree (DESIGN §4.3, "Scan").
import fs from 'node:fs';
import path from 'node:path';
import { bitSet, bitsNew } from '../shared/bits';
import type { Bits, UniverseData } from '../shared/model';
import { KIND_DIR, KIND_FILE, KIND_SYMLINK } from '../shared/model';
import type { GlobRunner } from './globRuns';
import type { MergedConfig, RepomixApi } from './repomixAdapter';
import type { SnapFs } from './snapFs';
import { yieldToLoop } from './util';

const CONTROL_FILES = new Set(['.gitignore', '.ignore', '.repomixignore']);
const STAT_CONCURRENCY = 64;

export interface Universe {
  rev: number;
  root: string;
  paths: string[];
  kinds: Uint8Array;
  sizes: Float64Array;
  mtimes: Float64Array;
  truncated: boolean;
  /** Path → index. */
  index: Map<string, number>;
  /** Index of the parent folder, -1 for top-level entries. */
  parent: Int32Array;
  /** For folders: one past the last index of the subtree. For other entries: index + 1. */
  end: Int32Array;
  /** Folders that were listed but never read. */
  unscanned: Bits;
  files: Bits;
}

export const toUniverseData = (u: Universe): UniverseData => ({
  rev: u.rev,
  root: u.root,
  paths: u.paths,
  kinds: u.kinds,
  sizes: u.sizes,
  truncated: u.truncated,
});

/** Inputs that decide which folders a scan reads. A change in any of them needs a new scan. */
export const bulkKey = (merged: MergedConfig): string =>
  JSON.stringify([
    merged.ignore.useGitignore,
    merged.ignore.useDotIgnore,
    merged.ignore.useDefaultPatterns,
    path.resolve(merged.cwd, merged.output.filePath || '.'),
    merged.output.splitOutput ?? null,
  ]);

/**
 * Reads the folders Repomix would read for the bulk sources, then the small texts frozen runs need and the
 * size and modification time of every file.
 */
export async function scan(rx: RepomixApi, snap: SnapFs, runner: GlobRunner, merged: MergedConfig): Promise<void> {
  await runner.scan(merged);
  const root = snap.root;
  const texts: string[] = [path.join(root, '.git', 'info', 'exclude')];
  // A `.git` file marks a worktree; Repomix reads it to decide how to ignore `.git`.
  if (snap.listing(root)?.byName.get('.git')?.kind === KIND_FILE) texts.push(path.join(root, '.git'));
  const gitRoot = rx.findGitRootSync(root, snap.live);
  if (gitRoot && path.resolve(gitRoot) !== root) {
    for (let dir = root; ; dir = path.dirname(dir)) {
      texts.push(path.join(dir, '.gitignore'));
      if (dir === path.resolve(gitRoot) || path.dirname(dir) === dir) break;
    }
  }
  const files: string[] = [];
  const links: string[] = [];
  walk(snap, root, (abs, kind, name) => {
    if (kind === KIND_FILE) {
      if (CONTROL_FILES.has(name)) texts.push(abs);
      if (!snap.fileStats.has(abs)) files.push(abs);
    } else if (kind === KIND_SYMLINK) {
      links.push(abs);
    }
  });
  await snap.prefetchTexts(texts);
  await mapLimit(links, STAT_CONCURRENCY, (abs) => snap.prefetchLinkTarget(abs));
  await mapLimit(files, STAT_CONCURRENCY, async (abs) => {
    try {
      const s = await fs.promises.stat(abs);
      snap.fileStats.set(abs, { size: s.size, mtimeMs: s.mtimeMs });
    } catch {
      // Vanished since it was listed; the size stays unknown until the next scan.
    }
  });
}

/** Depth-first walk over cached listings, children in code-unit order of their names. */
function walk(
  snap: SnapFs,
  dir: string,
  visit: (abs: string, kind: number, name: string, rel: string, depth: number) => void,
  rel = '',
  depth = 0,
) {
  const listing = snap.listing(dir);
  if (!listing) return;
  const sorted = [...listing.list].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const ent of sorted) {
    const abs = path.join(dir, ent.name);
    const childRel = rel ? `${rel}/${ent.name}` : ent.name;
    visit(abs, ent.kind, ent.name, childRel, depth);
    if (ent.kind === KIND_DIR) walk(snap, abs, visit, childRel, depth + 1);
  }
}

async function mapLimit<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) await fn(items[next++] as T);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

/**
 * Builds U from the cache. Sorting children by name and walking depth-first gives the order the model asks for
 * (paths compared with `/` before every other character): `a`, `a/x`, `a-b`.
 */
export async function buildUniverse(snap: SnapFs, rev: number): Promise<Universe> {
  const root = snap.root;
  const paths: string[] = [];
  const absPaths: string[] = [];
  const kinds: number[] = [];
  const parents: number[] = [];
  const stack: number[] = [];
  walk(snap, root, (abs, kind, _name, rel, depth) => {
    paths.push(rel);
    absPaths.push(abs);
    kinds.push(kind);
    stack.length = depth;
    parents.push(depth === 0 ? -1 : (stack[depth - 1] as number));
    stack[depth] = paths.length - 1;
  });
  await yieldToLoop();
  const n = paths.length;
  const u: Universe = {
    rev,
    root,
    paths,
    kinds: Uint8Array.from(kinds),
    sizes: new Float64Array(n),
    mtimes: new Float64Array(n),
    truncated: snap.limitExceeded,
    index: new Map(),
    parent: Int32Array.from(parents),
    end: new Int32Array(n),
    unscanned: bitsNew(n),
    files: bitsNew(n),
  };
  for (let i = 0; i < n; i++) {
    const p = paths[i] as string;
    u.index.set(p, i);
    u.end[i] = i + 1;
    const kind = u.kinds[i];
    if (kind === KIND_FILE) {
      bitSet(u.files, i);
      const stat = snap.fileStats.get(absPaths[i] as string);
      u.sizes[i] = stat ? stat.size : -1;
      u.mtimes[i] = stat ? stat.mtimeMs : 0;
    } else if (kind === KIND_DIR && !snap.listing(absPaths[i] as string)) {
      bitSet(u.unscanned, i);
    }
  }
  // Subtree ends: every entry extends the end of all its ancestors.
  for (let i = n - 1; i >= 0; i--) {
    const parent = u.parent[i] as number;
    if (parent >= 0 && (u.end[i] as number) > (u.end[parent] as number)) u.end[parent] = u.end[i] as number;
  }
  return u;
}
