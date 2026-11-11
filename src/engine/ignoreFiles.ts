// Ignore files (`.gitignore`, `.ignore`, `.repomixignore`) evaluated with globby's own matcher (DESIGN §4.3).
//
// globby combines every ignore file into one `ignore` matcher (last match wins, negations work) and filters each
// search result with it. Testing every universe entry with that same matcher gives the set of entries the ignore
// files exclude, and the rule the matcher reports maps back to a file and line.
import path from 'node:path';
import { bitGet, bitSet, bitsForEach, bitsNew } from '../shared/bits';
import type { Bits, IgnoreFileInfo } from '../shared/model';
import { KIND_DIR } from '../shared/model';
import type { IgnoreResult, RepomixApi } from './repomixAdapter';
import type { FsView, SnapFs } from './snapFs';
import type { Universe } from './universe';
import { forEachChunked, toRel } from './util';

export type IgnoreFileSource = 'gitignore' | 'dotignore' | 'repomixignore';

const SOURCE_BY_NAME: Record<string, IgnoreFileSource> = {
  '.gitignore': 'gitignore',
  '.ignore': 'dotignore',
  '.repomixignore': 'repomixignore',
};

export interface IgnoreLine {
  /** Root-relative POSIX path of the ignore file (`../.gitignore` above the root), when it could be attributed. */
  file?: string;
  /** 1-based line number in that file. */
  line?: number;
  pattern: string;
  source?: IgnoreFileSource;
}

/** Entries the ignore files exclude, for one set of ignore files read. */
export interface IgnoreFileSet {
  /** Entries excluded, by the kind of file that holds the deciding rule. */
  bySource: Record<IgnoreFileSource, Bits>;
  /** Union of `bySource`. */
  any: Bits;
  /** Index into `lines` of the deciding rule per entry, -1 when unknown or not excluded. */
  ruleOf: Int32Array;
}

export interface IgnoreFileOptions {
  useGitignore: boolean;
  useDotIgnore: boolean;
}

// The same line normalization globby applies before handing lines to `ignore` (BOM, trailing whitespace unless
// escaped, blank lines and comments dropped). It is needed only to number the lines.
const normalizeLine = (raw: string): string => {
  const line = raw.replace(/^﻿/u, '');
  let end = line.length;
  while (end > 0 && /\s/u.test(line[end - 1] as string)) end--;
  if (end === line.length) return line;
  let backslashes = 0;
  for (let i = end - 1; i >= 0 && line[i] === '\\'; i--) backslashes++;
  return backslashes % 2 === 1 ? `${line.slice(0, end)} ` : line.slice(0, end);
};

const ruleLines = (content: string): { line: number; pattern: string }[] => {
  const out: { line: number; pattern: string }[] = [];
  content.split(/\r?\n/).forEach((raw, i) => {
    const pattern = normalizeLine(raw);
    if (pattern && !pattern.startsWith('#')) out.push({ line: i + 1, pattern });
  });
  return out;
};

/**
 * Pairs globby's flat rule list with the files it read. The rules are whole files concatenated in read order;
 * globby may read some files twice (a second, unpruned search), so files that do not line up are skipped.
 */
function attribute(
  root: string,
  rules: { pattern: string; directory: string }[],
  reads: { raw: string; content: string }[],
): IgnoreLine[] {
  const lines: IgnoreLine[] = rules.map((r) => ({ pattern: r.pattern }));
  let next = 0;
  for (const read of reads) {
    const parsed = ruleLines(read.content);
    if (parsed.length === 0) continue;
    if (next + parsed.length > rules.length) continue;
    const directory = path.dirname(read.raw);
    const fits = parsed.every((p, k) => {
      const rule = rules[next + k];
      return rule !== undefined && rule.pattern === p.pattern && rule.directory === directory;
    });
    if (!fits) continue;
    const file = toRel(root, path.resolve(read.raw));
    const source = SOURCE_BY_NAME[path.basename(read.raw)];
    parsed.forEach((p, k) => {
      lines[next + k] = { file, line: p.line, pattern: p.pattern, source };
    });
    next += parsed.length;
  }
  return lines;
}

/**
 * The ignore files of one universe, evaluated with globby's own matcher and prune globs.
 *
 * Which ignore files globby reads depends on the config: its ignore globs (custom lines, defaults, output, git
 * exclude) also apply to the search for ignore files, so files below a folder they hide are not read. Outside
 * such folders the matcher's answer does not depend on those files (their rules are anchored below them), but the
 * prune globs globby derives can (a negation anywhere changes which rules may prune). So the matcher runs once
 * over all entries with every ignore file read, and the prune part is redone for a config only when one of the
 * ignore files lies below a folder the config hides.
 */
export class IgnoreFiles {
  readonly lines: IgnoreLine[];
  readonly files: Record<IgnoreFileSource, IgnoreFileInfo[]>;
  /** Folders the search for ignore files could not look into. */
  readonly frontier = new Set<string>();
  /** Every ignore file read, as the universe index of its folder (-1 for the root and folders above it). */
  private readonly fileFolders: number[] = [];
  private readonly searchPatterns: string[];
  private readonly matcherSet: IgnoreFileSet;
  private readonly sets = new Map<string, IgnoreFileSet>();
  private attribution: ((index: number) => number) | undefined;
  private result!: IgnoreResult;
  /** Entries the ignore files exclude when every ignore file is read. */
  base!: IgnoreFileSet;

  private constructor(
    private readonly rx: RepomixApi,
    private readonly snap: SnapFs,
    private readonly u: Universe,
    private readonly options: IgnoreFileOptions,
  ) {
    this.searchPatterns = [
      ...(options.useDotIgnore ? ['**/.ignore'] : []),
      '**/.repomixignore',
      ...(options.useGitignore ? ['**/.gitignore'] : []),
    ];
    const n = u.paths.length;
    this.matcherSet = {
      bySource: { gitignore: bitsNew(n), dotignore: bitsNew(n), repomixignore: bitsNew(n) },
      any: bitsNew(n),
      ruleOf: new Int32Array(n).fill(-1),
    };
    this.lines = [];
    this.files = { gitignore: [], dotignore: [], repomixignore: [] };
  }

  /** Reads the ignore files (from the cache) and tests every entry of U with globby's matcher. */
  static async evaluate(rx: RepomixApi, snap: SnapFs, u: Universe, options: IgnoreFileOptions): Promise<IgnoreFiles> {
    const self = new IgnoreFiles(rx, snap, u, options);
    await self.load();
    return self;
  }

  private search(ignore: string[], fs: FsView): IgnoreResult {
    return this.rx.getIgnorePatternsAndPredicateSync(
      this.searchPatterns,
      { cwd: this.snap.root, fs, ignore, followSymbolicLinks: false },
      this.options.useGitignore,
    );
  }

  private async load(): Promise<void> {
    const { snap, u } = this;
    const frozen = snap.frozen(this.frontier);
    const reads: { raw: string; content: string }[] = [];
    // Records which ignore files globby reads, in order, to number their lines.
    const recording: FsView = {
      ...frozen,
      readFileSync: (p, encoding) => {
        const content = frozen.readFileSync(p, encoding);
        reads.push({ raw: p, content });
        return content;
      },
    };
    const result = this.search([], recording);
    this.result = result;
    this.lines.push(...attribute(snap.root, result.rules, reads));
    // `ignore` reports the decisive rule by the text it was given; with duplicate texts the last one decides.
    const indexOfPattern = new Map<string, number>();
    for (const [i, p] of result.patterns.entries()) indexOfPattern.set(p, i);

    const set = this.matcherSet;
    const matcher = result.matcher;
    await forEachChunked(u.paths.length, (i) => {
      const abs = path.join(snap.root, u.paths[i] as string);
      let hit = matcher(abs);
      // globby tests folders a second time with a trailing separator, which is what `dir/` rules match.
      if (!hit.ignored && u.kinds[i] === KIND_DIR) hit = matcher(abs + path.sep);
      if (!hit.ignored) return;
      const ruleIndex = hit.rule ? (indexOfPattern.get(hit.rule.pattern) ?? -1) : -1;
      this.mark(set, i, ruleIndex);
    });
    this.base = this.withPrune(prunedEntries(this.rx, snap, u, result, this.frontier));

    const counts = new Map<string, number>();
    for (const line of this.lines) if (line.file) counts.set(line.file, (counts.get(line.file) ?? 0) + 1);
    for (const read of reads) {
      const file = toRel(snap.root, path.resolve(read.raw));
      const source = SOURCE_BY_NAME[path.basename(read.raw)];
      if (!source || this.files[source].some((f) => f.path === file)) continue;
      this.files[source].push({ path: file, rules: counts.get(file) ?? 0 });
      this.fileFolders.push(u.index.get(path.posix.dirname(file)) ?? -1);
    }
  }

  private mark(set: IgnoreFileSet, index: number, ruleIndex: number): void {
    bitSet(set.any, index);
    set.ruleOf[index] = ruleIndex;
    const source = (ruleIndex >= 0 ? this.lines[ruleIndex]?.source : undefined) ?? 'gitignore';
    bitSet(set.bySource[source], index);
  }

  /** The matcher's set plus the entries only the prune globs exclude. */
  private withPrune(pruned: Bits | undefined): IgnoreFileSet {
    const m = this.matcherSet;
    if (!pruned) return m;
    let set: IgnoreFileSet | undefined;
    bitsForEach(pruned, (i) => {
      if (bitGet(m.any, i)) return;
      set ??= {
        bySource: {
          gitignore: new Uint8Array(m.bySource.gitignore),
          dotignore: new Uint8Array(m.bySource.dotignore),
          repomixignore: new Uint8Array(m.bySource.repomixignore),
        },
        any: new Uint8Array(m.any),
        ruleOf: new Int32Array(m.ruleOf),
      };
      this.attribution ??= attributePrunes(this.rx, this.snap.root, this.u, this.result);
      this.mark(set, i, this.attribution(i));
    });
    return set ?? m;
  }

  /** True when an ignore file lies below a folder in `hidden`, so globby may not read it for that config. */
  mayBeHidden(hidden: Bits): boolean {
    return this.fileFolders.some((folder) => {
      for (let a = folder; a >= 0; a = this.u.parent[a] as number) if (bitGet(hidden, a)) return true;
      return false;
    });
  }

  /**
   * The set for a config whose ignore globs, converted the way globby converts them for its ignore-file search,
   * are `searchIgnore`.
   */
  forSearchIgnore(searchIgnore: string[]): IgnoreFileSet {
    const key = JSON.stringify(searchIgnore);
    let set = this.sets.get(key);
    if (!set) {
      const frontier = new Set<string>();
      const result = this.search(searchIgnore, this.snap.frozen(frontier));
      set = this.withPrune(prunedEntries(this.rx, this.snap, this.u, result, frontier));
      this.sets.set(key, set);
    }
    return set;
  }

  /** Converts a config's ignore globs as globby does before it searches for ignore files. */
  searchIgnoreOf(ignore: string[]): string[] {
    return this.rx.convertIgnorePatternsForIgnoreFileSearch(ignore, this.searchPatterns);
  }
}

/**
 * Entries fast-glob skips because of the prune globs globby derives from the ignore files. They are meant to be
 * a safe subset of what the matcher ignores, but globby rebases rules without escaping the folder path, so below
 * a folder such as `[id]` the matcher misses rules that the (escaped) prune globs still apply. Repomix's real
 * result is the union of both, so the union is what counts here.
 */
function prunedEntries(
  rx: RepomixApi,
  snap: SnapFs,
  u: Universe,
  result: IgnoreResult,
  frontier: Set<string>,
): Bits | undefined {
  const prune = rx.convertPatternsForFastGlob(result.rules, result.matcher, snap.root);
  if (prune.length === 0) return undefined;
  const kept = rx.globbySync(['**/*'], {
    cwd: snap.root,
    dot: true,
    followSymbolicLinks: false,
    onlyFiles: false,
    expandDirectories: false,
    ignore: prune,
    fs: snap.frozen(frontier),
  });
  const keptIndexes = new Set<number>();
  for (const p of kept) {
    const i = u.index.get(p);
    if (i !== undefined) keptIndexes.add(i);
  }
  const out = bitsNew(u.paths.length);
  for (let i = 0; i < u.paths.length; i++) if (!keptIndexes.has(i)) bitSet(out, i);
  return out;
}

/** For entries only the prune globs exclude: the last rule whose own prune glob covers the entry or an ancestor. */
function attributePrunes(rx: RepomixApi, root: string, u: Universe, result: IgnoreResult): (index: number) => number {
  const perRule = result.rules.map((rule) => {
    const globs = rule.pattern.startsWith('!') ? [] : rx.convertPatternsForFastGlob([rule], result.matcher, root);
    return globs.length > 0 ? rx.picomatch(globs, { dot: true }) : undefined;
  });
  return (index) => {
    for (let r = perRule.length - 1; r >= 0; r--) {
      const test = perRule[r];
      if (!test) continue;
      for (let a = index; a >= 0; a = u.parent[a] as number) if (test(u.paths[a] as string)) return r;
    }
    return -1;
  };
}

export const IGNORE_FILE_SOURCES: readonly IgnoreFileSource[] = ['gitignore', 'dotignore', 'repomixignore'];
