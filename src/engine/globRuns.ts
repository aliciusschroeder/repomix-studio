// Runs Repomix's real `searchFiles` over the cached file system (DESIGN §4.3).
//
// Every scope question is answered by asking Repomix itself, with one ignore source switched on at a time and the
// cache frozen, so the answer cannot drift from what `repomix` would pack.
import path from 'node:path';
import type { FileSearchDeps, Globby, GlobbyOptions, MergedConfig, RepomixApi } from './repomixAdapter';
import type { FsView, SnapFs } from './snapFs';
import { yieldToLoop } from './util';

const CONTROL_SEGMENT = /(^|\/)\.(git|repomix)?ignore(\/|$)/;
const hasControlSegment = (p: string): boolean => CONTROL_SEGMENT.test(p);

const readable = async () => ({ hasAllPermission: true, details: { read: true } });

/** Repomix skips custom ignore patterns that start with `!` (but not the extglob `!(…)`). */
export const isSkippedIgnorePattern = (pattern: string): boolean => pattern.startsWith('!') && pattern[1] !== '(';

const toDeps = (view: FsView, globby: Globby): FileSearchDeps => ({
  stat: view.promises.stat,
  readdir: view.promises.readdir as (p: string) => Promise<string[]>,
  readFile: view.promises.readFile as (p: string, encoding: string) => Promise<string>,
  realpath: view.promises.realpath,
  globby,
  checkDirectoryPermissions: readable,
});

export interface FrozenResult {
  /** Root-relative POSIX paths of every entry (files, folders, symlinks) the run returned. */
  paths: string[];
  /** Absolute folders the run would have needed to read. */
  frontier: Set<string>;
}

/** Which ignore sources one run switches on. Everything not listed is off. */
export interface RunSpec {
  include?: string[];
  customPatterns?: string[];
  useDefaultPatterns?: boolean;
  /** `.git/info/exclude` only: the ignore-file part of `useGitignore` is always stripped from frozen runs. */
  useGitExclude?: boolean;
  /** Output file path (and split parts) as Repomix would ignore them. */
  output?: { filePath: string; splitOutput?: number };
}

export class GlobRunner {
  constructor(
    private readonly rx: RepomixApi,
    private readonly snap: SnapFs,
  ) {}

  /** Config for one frozen run: the merged config with every ignore source off except the ones in `spec`. */
  private runConfig(merged: MergedConfig, spec: RunSpec): MergedConfig {
    return {
      ...merged,
      include: spec.include ?? [],
      ignore: {
        useGitignore: spec.useGitExclude ?? false,
        useDotIgnore: false,
        useDefaultPatterns: spec.useDefaultPatterns ?? false,
        customPatterns: spec.customPatterns ?? [],
      },
      output: {
        ...merged.output,
        filePath: spec.output?.filePath ?? '',
        splitOutput: spec.output?.splitOutput,
        includeEmptyDirectories: false,
      },
    };
  }

  /**
   * Runs `searchFiles` synchronously over the frozen cache. The wrapper strips ignore files (they are evaluated
   * separately, see ignoreFiles.ts) and asks for folders too, so a pruned folder shows up as excluded.
   *
   * Repomix sorts its result with `localeCompare`, which costs far more than the search itself on a large tree,
   * and the engine treats results as sets. So the wrapper keeps globby's result and hands Repomix only the paths
   * its deferred control-file filter could remove (those with a `.gitignore` / `.ignore` / `.repomixignore`
   * segment); whatever that filter removed is then removed from the kept result.
   */
  async frozen(merged: MergedConfig, spec: RunSpec): Promise<FrozenResult> {
    const frontier = new Set<string>();
    const view = this.snap.frozen(frontier);
    const globbySync = this.rx.globbySync;
    let found: string[] = [];
    let handed: string[] = [];
    const globby: Globby = async (patterns, options) => {
      // `unique: false`: globby de-duplicates the union of its tasks itself, fast-glob's own pass is redundant.
      found = globbySync(patterns, {
        ...options,
        gitignore: false,
        ignoreFiles: [],
        onlyFiles: false,
        unique: false,
        fs: view,
      });
      handed = found.filter(hasControlSegment);
      return handed;
    };
    const result = await this.rx.searchFiles(
      this.snap.root,
      this.runConfig(merged, spec),
      undefined,
      false,
      toDeps(view, globby),
    );
    const kept = new Set(result.filePaths);
    const removed = new Set(handed.filter((p) => !kept.has(p)));
    // The run itself never awaits real I/O; yielding here keeps consecutive runs from forming one long stall.
    await yieldToLoop();
    return { paths: removed.size === 0 ? found : found.filter((p) => !removed.has(p)), frontier };
  }

  /** The ignore globs Repomix hands to globby for a config (defaults, output file, custom lines, git exclude). */
  async ignoreList(merged: MergedConfig): Promise<string[]> {
    let captured: string[] = [];
    const view = this.snap.frozen(new Set());
    const globby: Globby = async (_patterns, options) => {
      captured = (options.ignore as string[] | undefined) ?? [];
      return [];
    };
    const config: MergedConfig = { ...merged, output: { ...merged.output, includeEmptyDirectories: false } };
    await this.rx.searchFiles(this.snap.root, config, undefined, false, toDeps(view, globby));
    return captured;
  }

  /**
   * Live scan: lets Repomix search with the bulk sources only, so exactly the folders they do not prune are read.
   * globby's own per-result `.gitignore` filter is the slow part of a search and its result is not needed here,
   * so the wrapper hands fast-glob the same prune globs globby derives from the ignore files and skips the filter.
   */
  async scan(merged: MergedConfig): Promise<void> {
    const { rx, snap } = this;
    const view = snap.live;
    const globby: Globby = async (patterns, options: GlobbyOptions) => {
      const ignore = (options.ignore as string[] | undefined) ?? [];
      const searchPatterns = [
        ...((options.ignoreFiles as string[] | undefined) ?? []),
        ...(options.gitignore ? ['**/.gitignore'] : []),
      ];
      let prune: string[] = [];
      if (searchPatterns.length > 0) {
        const searchOptions = {
          ...options,
          fs: view,
          ignore: rx.convertIgnorePatternsForIgnoreFileSearch(ignore, searchPatterns),
        };
        const found = await rx.getIgnorePatternsAndPredicate(searchPatterns, searchOptions, options.gitignore === true);
        prune = rx.convertPatternsForFastGlob(found.rules, found.matcher, path.resolve(snap.root));
      }
      await rx.globby(patterns, {
        ...options,
        gitignore: false,
        ignoreFiles: [],
        ignore: [...ignore, ...prune],
        onlyFiles: false,
        fs: view,
      });
      // Only the listings the walk cached matter; an empty result also spares Repomix sorting it.
      return [];
    };
    const config: MergedConfig = {
      ...merged,
      include: [],
      ignore: { ...merged.ignore, customPatterns: [] },
      output: { ...merged.output, includeEmptyDirectories: false },
    };
    await rx.searchFiles(snap.root, config, undefined, false, toDeps(view, globby));
  }
}
