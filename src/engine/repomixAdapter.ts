// Loads the bundled Repomix package and the internals the engine needs, exactly as published.
//
// esbuild keeps only `repomix` external, so every library Repomix depends on (globby, fast-glob, ignore,
// minimatch, picomatch) must be resolved from Repomix's own location. Importing them by bare name would bundle a
// second copy, and a second copy may disagree with the one Repomix runs.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { OutputPattern } from '../shared/model';

/** The parts of Repomix's merged config the engine reads. Everything else is passed through untouched. */
export interface MergedConfig {
  cwd: string;
  input: { maxFileSize: number; [key: string]: unknown };
  output: {
    filePath: string;
    style: string;
    compress: boolean;
    removeComments: boolean;
    removeEmptyLines: boolean;
    showLineNumbers: boolean;
    truncateBase64: boolean;
    copyToClipboard: boolean;
    splitOutput?: number;
    includeEmptyDirectories?: boolean;
    patterns?: OutputPattern[];
    [key: string]: unknown;
  };
  include: string[];
  ignore: { useGitignore: boolean; useDotIgnore: boolean; useDefaultPatterns: boolean; customPatterns: string[] };
  security: { enableSecurityCheck: boolean };
  tokenCount: { encoding: string };
  [key: string]: unknown;
}

/** Stats / dirent shape that globby, fast-glob and Repomix call methods on. */
export interface StatLike {
  isFile(): boolean;
  isDirectory(): boolean;
  isSymbolicLink(): boolean;
  isBlockDevice(): boolean;
  isCharacterDevice(): boolean;
  isFIFO(): boolean;
  isSocket(): boolean;
}

export type GlobbyOptions = Record<string, unknown> & { cwd?: string; ignore?: string[] };
export type Globby = (patterns: string[], options: GlobbyOptions) => Promise<string[]>;
export type GlobbySync = (patterns: string[], options: GlobbyOptions) => string[];

/** Dependencies `searchFiles` accepts as its fifth argument. */
export interface FileSearchDeps {
  stat: (p: string) => Promise<StatLike>;
  readdir: (p: string) => Promise<string[]>;
  readFile: (p: string, encoding: string) => Promise<string>;
  realpath: (p: string) => Promise<string>;
  globby: Globby;
  checkDirectoryPermissions: (dir: string) => Promise<{ hasAllPermission: boolean; details: { read: boolean } }>;
}

export interface IgnoreMatchResult {
  ignored: boolean;
  unignored: boolean;
  /** The rule that decided, for ignored paths only. `pattern` is the text added to the matcher. */
  rule?: { pattern: string };
}

export interface IgnoreRuleSource {
  pattern: string;
  /** Absolute directory of the ignore file that declared the line. */
  directory: string;
}

export interface IgnoreResult {
  /** Rebased patterns as added to the matcher, aligned with `rules`. */
  patterns: string[];
  rules: IgnoreRuleSource[];
  matcher: (fileOrDirectory: string) => IgnoreMatchResult;
}

export interface PackResultLike {
  totalFiles: number;
  totalCharacters: number;
  totalTokens: number;
  fileTokenCounts: Record<string, number>;
  gitDiffTokenCount: number;
  gitLogTokenCount: number;
  outputFiles?: string[];
  suspiciousFilesResults: { filePath: string; messages: string[] }[];
  skippedFiles: { path: string; reason: string }[];
}

export type RepomixLevel = 'full' | 'compress' | 'directory-only';

export interface MinimatchLike {
  /** With `partial`, true when the pattern could match something below `path`. */
  match(path: string, partial?: boolean): boolean;
}

export interface RepomixApi {
  version: string;
  /** Absolute path of `lib/index.js`. */
  entryPath: string;
  mergeConfigs(cwd: string, fileConfig: object, cliConfig: object): MergedConfig;
  loadFileConfig(rootDir: string, configPath: string | null): Promise<Record<string, unknown>>;
  searchFiles(
    rootDir: string,
    config: MergedConfig,
    explicitFiles?: string[],
    confineToBaseDir?: boolean,
    deps?: FileSearchDeps,
  ): Promise<{ filePaths: string[]; emptyDirPaths: string[] }>;
  collectFiles(
    filePaths: string[],
    rootDir: string,
    config: MergedConfig,
    progress?: () => void,
  ): Promise<{ rawFiles: { path: string; content: string }[]; skippedFiles: { path: string; reason: string }[] }>;
  processFiles(
    rawFiles: { path: string; content: string; level?: RepomixLevel }[],
    config: MergedConfig,
    progress: () => void,
  ): Promise<{ path: string; content: string }[]>;
  TokenCounter: new (encoding: string) => {
    init(): Promise<void>;
    countTokens(content: string, path?: string): number;
    free(): void;
  };
  pack(rootDirs: string[], config: MergedConfig, progress?: (message: string) => void): Promise<PackResultLike>;
  defaultIgnoreList: string[];
  setLogLevel(level: number): void;
  resolveFileLevel(filePath: string, output: { patterns?: OutputPattern[]; compress?: boolean }): RepomixLevel;
  /** Turns one ignore pattern into the globs Repomix hands to globby. */
  expandIgnorePattern(pattern: string): string[];
  /** Repomix's own `.git/info/exclude` line conversion. */
  gitExcludePatternToGlob(pattern: string): string;
  globby: Globby;
  globbySync: GlobbySync;
  getIgnorePatternsAndPredicate(
    patterns: string[],
    options: GlobbyOptions,
    includeParentIgnoreFiles: boolean,
  ): Promise<IgnoreResult>;
  getIgnorePatternsAndPredicateSync(
    patterns: string[],
    options: GlobbyOptions,
    includeParentIgnoreFiles: boolean,
  ): IgnoreResult;
  findGitRootSync(cwd: string, fs?: unknown): string | undefined;
  /** globby's translation of ignore-file rules into prune globs for fast-glob. */
  convertPatternsForFastGlob(rules: IgnoreRuleSource[], matcher: IgnoreResult['matcher'], cwd: string): string[];
  convertIgnorePatternsForIgnoreFileSearch(ignorePatterns: string[], searchPatterns: string[]): string[];
  newMinimatch(pattern: string): MinimatchLike;
  picomatch(pattern: string | string[], options: object): (path: string) => boolean;
  isBinaryPath(filePath: string): boolean;
}

/** Repomix's `logger` level that prints nothing. */
const SILENT = -1;

// Loaded modules have no static types here: these are runtime imports of plain JavaScript files.
// oxlint-disable-next-line typescript/no-explicit-any -- module namespaces of untyped JS files
type AnyModule = any;

const importFile = (file: string): Promise<AnyModule> => import(pathToFileURL(file).href);

/** Absolute path of Repomix's `lib/index.js`, resolved from wherever this module runs. */
export function resolveRepomixEntry(): string {
  const resolve = (import.meta as { resolve?: (specifier: string) => string }).resolve;
  if (typeof resolve === 'function') {
    try {
      return fileURLToPath(resolve('repomix'));
    } catch {
      // Some test runners do not implement import.meta.resolve; fall back to CommonJS resolution below.
    }
  }
  return createRequire(import.meta.url).resolve('repomix');
}

let loaded: Promise<RepomixApi> | undefined;

/** Loads Repomix once per process (or thread) and silences its logger. */
export function loadRepomix(entryPath?: string): Promise<RepomixApi> {
  if (!loaded || entryPath) loaded = load(entryPath ?? resolveRepomixEntry());
  return loaded;
}

async function load(entryPath: string): Promise<RepomixApi> {
  const lib = path.dirname(entryPath);
  const requireFromRepomix = createRequire(entryPath);
  const globbyEntry = requireFromRepomix.resolve('globby');
  const globbyDir = path.dirname(globbyEntry);
  const requireFromGlobby = createRequire(globbyEntry);

  const [index, fileSearch, levelResolve, globby, globbyIgnore, globbyUtils, minimatch, picomatch, binaryPath] =
    await Promise.all([
      importFile(entryPath),
      importFile(path.join(lib, 'core/file/fileSearch.js')),
      importFile(path.join(lib, 'core/file/fileLevelResolve.js')),
      importFile(globbyEntry),
      importFile(path.join(globbyDir, 'ignore.js')),
      importFile(path.join(globbyDir, 'utilities.js')),
      importFile(requireFromRepomix.resolve('minimatch')),
      importFile(requireFromGlobby.resolve('picomatch')),
      importFile(requireFromRepomix.resolve('is-binary-path')),
    ]);
  const pkg = JSON.parse(readFileSync(path.join(lib, '..', 'package.json'), 'utf8')) as { version: string };
  index.setLogLevel(SILENT);

  const Minimatch = minimatch.Minimatch;
  const picomatchFn = picomatch.default ?? picomatch;
  return {
    version: pkg.version,
    entryPath,
    mergeConfigs: index.mergeConfigs,
    loadFileConfig: index.loadFileConfig,
    searchFiles: index.searchFiles,
    collectFiles: index.collectFiles,
    processFiles: index.processFiles,
    TokenCounter: index.TokenCounter,
    pack: index.pack,
    defaultIgnoreList: index.defaultIgnoreList,
    setLogLevel: index.setLogLevel,
    resolveFileLevel: levelResolve.resolveFileLevel,
    expandIgnorePattern: fileSearch.expandIgnorePattern,
    gitExcludePatternToGlob: fileSearch.gitExcludePatternToGlob,
    globby: globby.globby,
    globbySync: globby.globbySync,
    getIgnorePatternsAndPredicate: globbyIgnore.getIgnorePatternsAndPredicate,
    getIgnorePatternsAndPredicateSync: globbyIgnore.getIgnorePatternsAndPredicateSync,
    findGitRootSync: globbyUtils.findGitRootSync,
    convertPatternsForFastGlob: globbyUtils.convertPatternsForFastGlob,
    convertIgnorePatternsForIgnoreFileSearch: globbyUtils.convertIgnorePatternsForIgnoreFileSearch,
    newMinimatch: (pattern: string) => new Minimatch(pattern, { dot: true }),
    picomatch: picomatchFn,
    isBinaryPath: binaryPath.default ?? binaryPath,
  };
}
