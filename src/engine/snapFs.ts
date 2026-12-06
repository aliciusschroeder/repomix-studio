// Read-through cache of the file system that Repomix's file search runs over (DESIGN §4.2).
//
// globby and fast-glob accept an `fs` option and Repomix's `searchFiles` accepts injectable `deps`, so the very
// same search code can run against cached directory listings. A *frozen* view never touches the disk inside the
// root: uncached directories read as empty and are recorded in a frontier set, which is what lets a pattern
// edit be evaluated synchronously and without I/O.
import fs from 'node:fs';
import path from 'node:path';
import { KIND_DIR, KIND_FILE, KIND_OTHER, KIND_SYMLINK } from '../shared/model';
import type { StatLike } from './repomixAdapter';
import { isInside } from './util';

/** Directory entry and stats object in one: the seven `isXxx()` methods are all globby and fast-glob call. */
export class Ent implements StatLike {
  constructor(
    readonly name: string,
    readonly kind: number,
  ) {}
  isFile(): boolean {
    return this.kind === KIND_FILE;
  }
  isDirectory(): boolean {
    return this.kind === KIND_DIR;
  }
  isSymbolicLink(): boolean {
    return this.kind === KIND_SYMLINK;
  }
  isBlockDevice(): boolean {
    return false;
  }
  isCharacterDevice(): boolean {
    return false;
  }
  isFIFO(): boolean {
    return false;
  }
  isSocket(): boolean {
    return false;
  }
}

export interface Listing {
  list: Ent[];
  byName: Map<string, Ent>;
}

export interface FileStat {
  size: number;
  mtimeMs: number;
}

type Callback<T> = (error: NodeJS.ErrnoException | null, value?: T) => void;
type ReaddirOptions = { withFileTypes?: boolean } | undefined;

/** The fs shape globby, fast-glob and Repomix's `searchFiles` deps use. */
export interface FsView {
  readdir(p: string, options: ReaddirOptions | Callback<unknown>, callback?: Callback<unknown>): void;
  stat(p: string, callback: Callback<StatLike>): void;
  lstat(p: string, callback: Callback<StatLike>): void;
  readdirSync(p: string, options?: ReaddirOptions): Ent[] | string[];
  statSync(p: string): StatLike;
  lstatSync(p: string): StatLike;
  readFileSync(p: string, encoding?: string): string;
  promises: {
    stat: (p: string) => Promise<StatLike>;
    lstat: (p: string) => Promise<StatLike>;
    readFile: (p: string, encoding?: string) => Promise<string>;
    readdir: (p: string, options?: ReaddirOptions) => Promise<Ent[] | string[]>;
    realpath: (p: string) => Promise<string>;
  };
}

const kindOf = (d: fs.Dirent | fs.Stats): number =>
  d.isSymbolicLink() ? KIND_SYMLINK : d.isDirectory() ? KIND_DIR : d.isFile() ? KIND_FILE : KIND_OTHER;

const enoent = (p: string): NodeJS.ErrnoException =>
  Object.assign(new Error(`ENOENT: no such file or directory, '${p}'`), { code: 'ENOENT', errno: -2, path: p });

const isMissing = (error: unknown): boolean => {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code === 'ENOENT' || code === 'ENOTDIR' || code === 'EISDIR';
};

const EMPTY: Listing = { list: [], byName: new Map() };

/** Answers `fn` through a Node-style callback on a later turn, so cached hits never build up one long stall. */
const later = <T>(fn: () => T, callback: Callback<T>): void => {
  setImmediate(() => {
    let value: T;
    try {
      value = fn();
    } catch (error) {
      callback(error as NodeJS.ErrnoException);
      return;
    }
    callback(null, value);
  });
};

export class SnapFs {
  readonly root: string;
  /** Stop reading new directories once the cache holds more entries than this. */
  maxFiles: number;
  limitExceeded = false;
  /** Number of real file system calls, for tests and diagnostics. */
  diskReads = 0;
  /** Sizes and modification times of files, filled by the scan. Keyed by absolute path. */
  readonly fileStats = new Map<string, FileStat>();

  private readonly dirs = new Map<string, Listing>();
  private readonly pending = new Map<string, Promise<Listing>>();
  private readonly texts = new Map<string, string | null>();
  /** Stats the cache cannot derive from a listing: paths outside the root and symlink targets. */
  private readonly realStats = new Map<string, StatLike | NodeJS.ErrnoException>();
  private entryCount = 0;
  private readonly rootEnt = new Ent('', KIND_DIR);

  readonly live: FsView;

  constructor(root: string, maxFiles = Number.POSITIVE_INFINITY) {
    this.root = path.resolve(root);
    this.maxFiles = maxFiles;
    this.live = this.createView(undefined);
  }

  /** A view that never reads inside the root; directories it could not look into are added to `frontier`. */
  frozen(frontier: Set<string>): FsView {
    return this.createView(frontier);
  }

  private readonly resolved = new Map<string, string>();

  /** `path.resolve` with a memo: fast-glob and globby hand over the same paths again and again. */
  private resolve(p: string): string {
    let abs = this.resolved.get(p);
    if (abs === undefined) {
      if (this.resolved.size > 200_000) this.resolved.clear();
      abs = path.resolve(p);
      this.resolved.set(p, abs);
    }
    return abs;
  }

  /** Cached listing of an absolute directory path. */
  listing(abs: string): Listing | undefined {
    return this.dirs.get(abs);
  }

  /** Cached text of a file, or undefined when it was never read (null when it does not exist). */
  cachedText(abs: string): string | null | undefined {
    return this.texts.get(abs);
  }

  /** Reads small text files (ignore files) into the cache so frozen runs can see them. */
  async prefetchTexts(paths: string[]): Promise<void> {
    await Promise.all(paths.map((p) => this.readTextAsync(path.resolve(p)).catch(() => undefined)));
  }

  /** Follows a symlink once with the real fs and caches the answer for frozen runs. */
  async prefetchLinkTarget(abs: string): Promise<void> {
    if (this.realStats.has(abs)) return;
    this.diskReads++;
    try {
      this.realStats.set(abs, await fs.promises.stat(abs));
    } catch (error) {
      this.realStats.set(abs, error as NodeJS.ErrnoException);
    }
  }

  /** Drops cached listings, texts and stats for the given absolute paths (and their parents), or everything. */
  invalidate(paths?: string[]): void {
    if (!paths) {
      this.dirs.clear();
      this.texts.clear();
      this.realStats.clear();
      this.fileStats.clear();
      this.entryCount = 0;
      this.limitExceeded = false;
      return;
    }
    for (const raw of paths) {
      const abs = path.resolve(raw);
      const prefix = abs + path.sep;
      const drop = (key: string) => key === abs || key.startsWith(prefix);
      for (const key of Array.from(this.dirs.keys())) if (drop(key)) this.dropListing(key);
      this.dropListing(path.dirname(abs));
      for (const map of [this.texts, this.realStats, this.fileStats] as Map<string, unknown>[]) {
        for (const key of Array.from(map.keys())) if (drop(key)) map.delete(key);
      }
    }
    this.limitExceeded = false;
  }

  private dropListing(abs: string): void {
    const hit = this.dirs.get(abs);
    if (!hit) return;
    this.entryCount -= hit.list.length;
    this.dirs.delete(abs);
  }

  private store(abs: string, dirents: fs.Dirent[]): Listing {
    const list = dirents.map((d) => new Ent(d.name, kindOf(d)));
    const listing: Listing = { list, byName: new Map(list.map((e) => [e.name, e])) };
    this.dirs.set(abs, listing);
    this.entryCount += list.length;
    return listing;
  }

  private overLimit(): boolean {
    if (this.entryCount <= this.maxFiles) return false;
    this.limitExceeded = true;
    return true;
  }

  private listSync(abs: string, frontier: Set<string> | undefined): Listing {
    const hit = this.dirs.get(abs);
    if (hit) return hit;
    if (isInside(this.root, abs)) {
      if (frontier) {
        frontier.add(abs);
        return EMPTY;
      }
      if (this.overLimit()) return EMPTY;
      this.diskReads++;
      return this.store(abs, fs.readdirSync(abs, { withFileTypes: true }));
    }
    this.diskReads++;
    return {
      list: fs.readdirSync(abs, { withFileTypes: true }).map((d) => new Ent(d.name, kindOf(d))),
      byName: new Map(),
    };
  }

  private listAsync(abs: string): Promise<Listing> {
    const hit = this.dirs.get(abs);
    if (hit) return new Promise((resolve) => setImmediate(() => resolve(hit)));
    if (!isInside(this.root, abs)) {
      this.diskReads++;
      return fs.promises
        .readdir(abs, { withFileTypes: true })
        .then((ds) => ({ list: ds.map((d) => new Ent(d.name, kindOf(d))), byName: new Map() }));
    }
    let pending = this.pending.get(abs);
    if (!pending) {
      if (this.overLimit()) return Promise.resolve(EMPTY);
      this.diskReads++;
      pending = fs.promises.readdir(abs, { withFileTypes: true }).then(
        (ds) => {
          this.pending.delete(abs);
          return this.store(abs, ds);
        },
        (error: unknown) => {
          this.pending.delete(abs);
          throw error;
        },
      );
      this.pending.set(abs, pending);
    }
    return pending;
  }

  /**
   * Answers a stat from the parent listing when it is cached. Returns undefined when the real fs has to answer
   * (outside the root, symlink targets, uncached parents).
   */
  private statFromCache(abs: string, follow: boolean, frontier: Set<string> | undefined): StatLike | undefined {
    if (abs === this.root) return this.rootEnt;
    if (!isInside(this.root, abs)) {
      const real = this.realStats.get(abs);
      if (real instanceof Error) throw real;
      return real;
    }
    const parentDir = path.dirname(abs);
    const parent = this.dirs.get(parentDir);
    if (!parent) {
      if (frontier) {
        this.recordFrontier(parentDir, frontier);
        throw enoent(abs);
      }
      return undefined;
    }
    const ent = parent.byName.get(path.basename(abs));
    if (!ent) throw enoent(abs);
    if (!follow || ent.kind !== KIND_SYMLINK) return ent;
    const target = this.realStats.get(abs);
    if (target instanceof Error) throw target;
    return target;
  }

  /**
   * Records the unread folder a frozen lookup below `dir` ran into. Lookups of paths that cannot exist (globby
   * stats every pattern as a path, e.g. `<root>/**\/*.json`) are not frontier hits: the walk up stops at the first
   * cached listing, and only a folder that listing shows as an existing directory counts.
   */
  private recordFrontier(dir: string, frontier: Set<string>): void {
    for (let child = dir, parent = path.dirname(dir); isInside(this.root, parent) && child !== parent; ) {
      const listing = this.dirs.get(parent);
      if (listing) {
        if (listing.byName.get(path.basename(child))?.kind === KIND_DIR) frontier.add(child);
        return;
      }
      child = parent;
      parent = path.dirname(parent);
    }
  }

  /** Real stats are cached outside the root and for symlink targets; inside the root listings are the truth. */
  private cacheRealStat(abs: string, value: StatLike | NodeJS.ErrnoException): void {
    const parent = this.dirs.get(path.dirname(abs));
    const isLink = parent?.byName.get(path.basename(abs))?.kind === KIND_SYMLINK;
    if (!isInside(this.root, abs) || isLink) this.realStats.set(abs, value);
  }

  private statSync(p: string, follow: boolean, frontier: Set<string> | undefined): StatLike {
    const abs = this.resolve(p);
    const cached = this.statFromCache(abs, follow, frontier);
    if (cached) return cached;
    this.diskReads++;
    try {
      const value = follow ? fs.statSync(abs) : fs.lstatSync(abs);
      this.cacheRealStat(abs, value);
      return value;
    } catch (error) {
      this.cacheRealStat(abs, error as NodeJS.ErrnoException);
      throw error;
    }
  }

  private async statAsync(p: string, follow: boolean): Promise<StatLike> {
    const abs = this.resolve(p);
    const cached = this.statFromCache(abs, follow, undefined);
    if (cached) return cached;
    this.diskReads++;
    try {
      const value = await (follow ? fs.promises.stat(abs) : fs.promises.lstat(abs));
      this.cacheRealStat(abs, value);
      return value;
    } catch (error) {
      this.cacheRealStat(abs, error as NodeJS.ErrnoException);
      throw error;
    }
  }

  private readTextSync(abs: string, frontier: Set<string> | undefined): string {
    const hit = this.texts.get(abs);
    if (hit !== undefined) {
      if (hit === null) throw enoent(abs);
      return hit;
    }
    if (frontier && isInside(this.root, abs)) {
      this.recordFrontier(path.dirname(abs), frontier);
      throw enoent(abs);
    }
    this.diskReads++;
    try {
      const text = fs.readFileSync(abs, 'utf8');
      this.texts.set(abs, text);
      return text;
    } catch (error) {
      if (isMissing(error)) this.texts.set(abs, null);
      throw error;
    }
  }

  private async readTextAsync(abs: string): Promise<string> {
    const hit = this.texts.get(abs);
    if (hit !== undefined) {
      if (hit === null) throw enoent(abs);
      return hit;
    }
    this.diskReads++;
    try {
      const text = await fs.promises.readFile(abs, 'utf8');
      this.texts.set(abs, text);
      return text;
    } catch (error) {
      if (isMissing(error)) this.texts.set(abs, null);
      throw error;
    }
  }

  private createView(frontier: Set<string> | undefined): FsView {
    const shape = (listing: Listing, options: ReaddirOptions) =>
      options?.withFileTypes ? listing.list : listing.list.map((e) => e.name);
    const view: FsView = {
      readdir: (p, options, callback) => {
        const cb = (typeof options === 'function' ? options : callback) as Callback<unknown>;
        const opts = typeof options === 'function' ? undefined : options;
        const abs = this.resolve(p);
        if (frontier) {
          later(() => shape(this.listSync(abs, frontier), opts), cb);
          return;
        }
        this.listAsync(abs).then(
          (listing) => cb(null, shape(listing, opts)),
          (error: NodeJS.ErrnoException) => cb(error),
        );
      },
      stat: (p, callback) => {
        if (frontier) later(() => this.statSync(p, true, frontier), callback);
        else this.statAsync(p, true).then((s) => callback(null, s), callback);
      },
      lstat: (p, callback) => {
        if (frontier) later(() => this.statSync(p, false, frontier), callback);
        else this.statAsync(p, false).then((s) => callback(null, s), callback);
      },
      readdirSync: (p, options) => shape(this.listSync(this.resolve(p), frontier), options),
      statSync: (p) => this.statSync(p, true, frontier),
      lstatSync: (p) => this.statSync(p, false, frontier),
      readFileSync: (p) => this.readTextSync(this.resolve(p), frontier),
      promises: {
        stat: async (p) => (frontier ? this.statSync(p, true, frontier) : this.statAsync(p, true)),
        lstat: async (p) => (frontier ? this.statSync(p, false, frontier) : this.statAsync(p, false)),
        readFile: async (p) =>
          frontier ? this.readTextSync(this.resolve(p), frontier) : this.readTextAsync(this.resolve(p)),
        readdir: async (p, options) => {
          const abs = this.resolve(p);
          return shape(frontier ? this.listSync(abs, frontier) : await this.listAsync(abs), options);
        },
        realpath: (p) => fs.promises.realpath(p),
      },
    };
    return view;
  }
}
