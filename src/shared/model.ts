// Data model shared by the extension host, the engine process and the webview UI.
// This file must stay free of Node, DOM and VS Code APIs.

/** Version of the `repomix` package bundled with the extension. Checked against the real package in tests. */
export const BUNDLED_REPOMIX_VERSION = '1.19.0';

// ───────────────────────────── Repomix config (file schema, repomix 1.19) ─────────────────────────────

export type OutputStyle = 'xml' | 'markdown' | 'json' | 'plain';
export type FilePathStyle = 'target-relative' | 'cwd-relative';
export const TOKEN_ENCODINGS = ['o200k_base', 'cl100k_base', 'p50k_base', 'p50k_edit', 'r50k_base'] as const;
export type TokenEncoding = (typeof TOKEN_ENCODINGS)[number];

export interface OutputPattern {
  pattern: string;
  compress?: boolean;
  directoryStructureOnly?: boolean;
}

export interface FileProcessor {
  pattern: string;
  command: string;
  timeout?: number;
  onError?: 'fail' | 'skip';
}

/** A Repomix config object as found in `repomix.config.*`. Unknown keys are preserved when editing. */
export interface RepomixConfig {
  $schema?: string;
  input?: {
    maxFileSize?: number;
    processors?: FileProcessor[];
  };
  output?: {
    filePath?: string;
    style?: OutputStyle;
    filePathStyle?: FilePathStyle;
    parsableStyle?: boolean;
    headerText?: string;
    instructionFilePath?: string;
    fileSummary?: boolean;
    directoryStructure?: boolean;
    files?: boolean;
    removeComments?: boolean;
    removeEmptyLines?: boolean;
    compress?: boolean;
    patterns?: OutputPattern[];
    topFilesLength?: number;
    showLineNumbers?: boolean;
    truncateBase64?: boolean;
    copyToClipboard?: boolean;
    includeEmptyDirectories?: boolean;
    includeFullDirectoryStructure?: boolean;
    splitOutput?: number;
    tokenCountTree?: boolean | number | string;
    tokenBudget?: number;
    git?: {
      sortByChanges?: boolean;
      sortByChangesMaxCommits?: number;
      includeDiffs?: boolean;
      includeLogs?: boolean;
      includeLogsCount?: number;
    };
  };
  include?: string[];
  ignore?: {
    useGitignore?: boolean;
    useDotIgnore?: boolean;
    useDefaultPatterns?: boolean;
    customPatterns?: string[];
  };
  security?: {
    enableSecurityCheck?: boolean;
  };
  tokenCount?: {
    encoding?: string;
  };
}

/** Default output file name per style. Repomix switches to these when `output.filePath` is not set. */
export const OUTPUT_FILE_BY_STYLE: Record<OutputStyle, string> = {
  xml: 'repomix-output.xml',
  markdown: 'repomix-output.md',
  plain: 'repomix-output.txt',
  json: 'repomix-output.json',
};

/** Repomix's defaults (repomixConfigDefaultSchema). Keys without a default are absent. */
export const REPOMIX_DEFAULTS = {
  input: { maxFileSize: 50 * 1024 * 1024 },
  output: {
    filePath: 'repomix-output.xml',
    style: 'xml' as OutputStyle,
    filePathStyle: 'target-relative' as FilePathStyle,
    parsableStyle: false,
    fileSummary: true,
    directoryStructure: true,
    files: true,
    removeComments: false,
    removeEmptyLines: false,
    compress: false,
    topFilesLength: 5,
    showLineNumbers: false,
    truncateBase64: false,
    copyToClipboard: false,
    includeFullDirectoryStructure: false,
    tokenCountTree: false as boolean | number | string,
    git: {
      sortByChanges: true,
      sortByChangesMaxCommits: 100,
      includeDiffs: false,
      includeLogs: false,
      includeLogsCount: 50,
    },
  },
  include: [] as string[],
  ignore: {
    useGitignore: true,
    useDotIgnore: true,
    useDefaultPatterns: true,
    customPatterns: [] as string[],
  },
  security: { enableSecurityCheck: true },
  tokenCount: { encoding: 'o200k_base' },
} as const satisfies RepomixConfig;

/** Config file names Repomix looks for, highest priority first. */
export const CONFIG_FILE_NAMES = [
  'repomix.config.ts',
  'repomix.config.mts',
  'repomix.config.cts',
  'repomix.config.js',
  'repomix.config.mjs',
  'repomix.config.cjs',
  'repomix.config.json5',
  'repomix.config.jsonc',
  'repomix.config.json',
] as const;

export const REPOMIX_SCHEMA_URL = 'https://repomix.com/schemas/latest/schema.json';

// ───────────────────────────── Scope rules ─────────────────────────────

/** `include` = config.include, `ignore` = config.ignore.customPatterns, `level` = config.output.patterns. */
export type RuleList = 'include' | 'ignore' | 'level';

/** How much of a file is packed. Maps to `output.patterns[].compress` / `.directoryStructureOnly`. */
export type FileLevel = 'full' | 'compress' | 'treeOnly';
export const LEVEL_FULL = 0;
export const LEVEL_COMPRESS = 1;
export const LEVEL_TREE_ONLY = 2;

export interface PatternHint {
  severity: 'info' | 'warning' | 'error';
  /** Stable identifier, e.g. `root-only`, `negation-unsupported`, `matches-nothing`. */
  code: string;
  message: string;
  /** One-click fix offered next to the hint. */
  fix?: { label: string; pattern?: string; action?: 'moveToRepomixignore' | 'remove' | 'split' };
}

/** One line of the include list, the custom ignore list or the detail-level list. */
export interface Rule {
  /** Stable for the lifetime of the session, also across edits of the pattern text. */
  id: string;
  list: RuleList;
  pattern: string;
  /** Switched-off rules are kept in the panel but are not part of the Repomix config. */
  enabled: boolean;
  /** Only for `list === 'level'`. */
  level?: FileLevel;
  hints: PatternHint[];
}

/** Ignore sources that are not individual config lines. */
export type SourceId = 'defaults' | 'gitignore' | 'dotignore' | 'repomixignore' | 'gitExclude' | 'outputFile';
export const SOURCE_IDS: readonly SourceId[] = [
  'gitignore',
  'dotignore',
  'repomixignore',
  'defaults',
  'gitExclude',
  'outputFile',
];

export interface IgnoreFileInfo {
  /** Root-relative POSIX path; starts with `../` for `.gitignore` files above the root. */
  path: string;
  rules: number;
}

export interface SourceInfo {
  id: SourceId;
  /** Whether the source currently takes part in the scope. */
  enabled: boolean;
  /** Config key that switches the source, if any (`.repomixignore` and the output file have none). */
  configPath?: string;
  files: IgnoreFileInfo[];
  ruleCount: number;
}

// ───────────────────────────── Per-entry scope data ─────────────────────────────

export const KIND_FILE = 0;
export const KIND_DIR = 1;
export const KIND_SYMLINK = 2;
export const KIND_OTHER = 3;

/** Reason bits per entry. An entry is in scope when no bit of EXCLUDE_MASK is set. */
export const R_INCLUDE_MISS = 1 << 0;
export const R_CUSTOM = 1 << 1;
export const R_DEFAULT = 1 << 2;
export const R_GITIGNORE = 1 << 3;
export const R_DOTIGNORE = 1 << 4;
export const R_REPOMIXIGNORE = 1 << 5;
export const R_GIT_EXCLUDE = 1 << 6;
export const R_OUTPUT_FILE = 1 << 7;
export const R_SYMLINK = 1 << 8;
/** Directory whose contents were not read because it is ignored as a whole. */
export const R_UNSCANNED = 1 << 9;
/** Not a regular file (socket, device, …). */
export const R_SPECIAL = 1 << 10;

export const EXCLUDE_MASK =
  R_INCLUDE_MISS |
  R_CUSTOM |
  R_DEFAULT |
  R_GITIGNORE |
  R_DOTIGNORE |
  R_REPOMIXIGNORE |
  R_GIT_EXCLUDE |
  R_OUTPUT_FILE |
  R_SYMLINK |
  R_SPECIAL;

/** Bits that come from ignore rules (as opposed to "no include pattern matches"). */
export const IGNORE_MASK =
  R_CUSTOM | R_DEFAULT | R_GITIGNORE | R_DOTIGNORE | R_REPOMIXIGNORE | R_GIT_EXCLUDE | R_OUTPUT_FILE;

/** Token state per entry. */
export const T_NONE = 0; // directory, symlink, or not counted
export const T_PENDING = 1;
export const T_EXACT = 2;
export const T_ESTIMATE = 3;
/** Repomix lists these files in the directory tree but packs no content for them. */
export const T_SKIP_BINARY = 4;
export const T_SKIP_SIZE = 5;
export const T_SKIP_ENCODING = 6;
export const T_ERROR = 7;

export const isSkippedState = (state: number): boolean =>
  state === T_SKIP_BINARY || state === T_SKIP_SIZE || state === T_SKIP_ENCODING;

/** Every file and folder the scan knows about, sorted by path. Index = entry id everywhere else. */
export interface UniverseData {
  rev: number;
  /** Absolute path of the root folder. */
  root: string;
  /** Root-relative POSIX paths. */
  paths: string[];
  kinds: Uint8Array;
  /** File sizes in bytes (0 for non-files, -1 while unknown). */
  sizes: Float64Array;
  /** True when the scan stopped at the `scan.maxFiles` limit. */
  truncated: boolean;
}

/** Bitset over universe entries (bit i of byte i>>3). */
export type Bits = Uint8Array;

export interface RuleSets {
  /** Entries the pattern matches on its own. */
  match: Bits;
  /** Files whose in/out state flips when this rule is toggled. */
  effect: Bits;
  /**
   * Root-relative folders the evaluation could not look into because they were never read (pruned by the scan).
   * Matches inside them are unknown until a rescan; absent when there are none.
   */
  frontier?: string[];
}

export interface ScopeData {
  universeRev: number;
  rev: number;
  /** Reason bits per entry (see R_*). */
  flags: Uint16Array;
  /** LEVEL_* per entry. */
  levels: Uint8Array;
  rules: Record<string, RuleSets>;
  sources: Partial<Record<SourceId, RuleSets>>;
}

export interface TokenData {
  universeRev: number;
  rev: number;
  /** Token count per entry under the current processing options. */
  tokens: Uint32Array;
  /** T_* per entry. */
  states: Uint8Array;
}

// ───────────────────────────── Panel state ─────────────────────────────

export interface RootCandidate {
  /** Absolute folder path. */
  path: string;
  /** Short label, e.g. `my-repo` or `my-repo/packages/api`. */
  label: string;
  /** Name of the config file in that folder, if any. */
  configFile?: string;
}

export interface WorkspaceInfo {
  hasFolder: boolean;
  trusted: boolean;
  root?: RootCandidate;
  /** Other folders the panel can switch to: workspace folders and folders that contain a Repomix config. */
  candidates: RootCandidate[];
}

export type ConfigFormat = 'json' | 'jsonc' | 'json5' | 'script';

export interface ConfigSource {
  /** `file`: editable config file. `readonly`: config that cannot be edited in place. `none`: no config found. */
  kind: 'none' | 'file' | 'readonly';
  scope: 'project' | 'global' | 'none';
  path?: string;
  fileName?: string;
  format?: ConfigFormat;
  readonlyReason?: 'script' | 'json5' | 'global' | 'untrusted' | 'invalid';
  /** Load or parse error. The panel then shows defaults plus any session changes. */
  error?: string;
  /** Other config files in the folder that Repomix ignores because a higher-priority one exists. */
  shadowed?: string[];
}

export interface ConfigIssue {
  /** Dotted config path, or '' for file-level problems. */
  path: string;
  message: string;
  severity: 'error' | 'warning';
}

export interface PendingChanges {
  /**
   * `auto`: changes are written as they happen. `manual`: staged until saved.
   * `session`: changes cannot be written to a file and only apply to runs from the panel.
   */
  mode: 'auto' | 'manual' | 'session';
  /** Number of staged or session-only changes. */
  count: number;
}

export interface EngineStatus {
  phase: 'off' | 'starting' | 'scanning' | 'ready' | 'error';
  error?: string;
  repomixVersion?: string;
  /** Token counting progress for files in scope. Absent when idle. */
  counting?: { done: number; total: number };
  /** Result of comparing the instant preview with Repomix's own file search. */
  verify: 'off' | 'pending' | 'ok' | 'mismatch';
  verifyDetail?: { missing: string[]; extra: string[] };
  /** Set when the scan stopped at the file limit. */
  limitHit?: number;
}

export type PackMode = 'file' | 'clipboard' | 'both';

export interface PackResultSummary {
  at: number;
  durationMs: number;
  mode: PackMode;
  /** Absolute paths of the written files; empty for clipboard-only runs. */
  outputFiles: string[];
  /** Short display label of the output, e.g. `repomix-output.xml`. */
  outputLabel: string;
  totalFiles: number;
  totalTokens: number;
  totalCharacters: number;
  topFiles: { path: string; tokens: number }[];
  /** Files Repomix's security check removed from the output. */
  suspicious: { path: string; messages: string[] }[];
  skipped: { path: string; reason: string }[];
  gitDiffTokens: number;
  gitLogTokens: number;
  overBudget?: { budget: number; total: number };
  copied: boolean;
  /** True once the config or the files changed after this pack. */
  stale: boolean;
}

export interface PackState {
  running: boolean;
  mode?: PackMode;
  /** Human-readable stage while running, e.g. `Processing files`. */
  stage?: string;
  last?: PackResultSummary;
  error?: string;
}

export type TransformId = 'compress' | 'removeComments' | 'removeEmptyLines' | 'truncateBase64' | 'showLineNumbers';
export const TRANSFORM_IDS: readonly TransformId[] = [
  'compress',
  'removeComments',
  'removeEmptyLines',
  'truncateBase64',
  'showLineNumbers',
];

export interface TransformMeasure {
  id: TransformId;
  state: 'unknown' | 'measuring' | 'done' | 'error';
  /** Tokens of the files in scope with the option off / on, all other options as configured. */
  offTokens: number;
  onTokens: number;
  /** Number of files whose token count differs. */
  files: number;
  /** Most affected files, largest change first. */
  top: { path: string; off: number; on: number }[];
  progress?: { done: number; total: number };
  error?: string;
}

export type TransformReport = Partial<Record<TransformId, TransformMeasure>>;

export interface BudgetInfo {
  /** 0 = no budget. */
  limit: number;
  source: 'config' | 'setting' | 'none';
  /** Fraction (0..1) at which the meter turns to its warning colour. */
  warnAt: number;
}

/** Extension settings the UI needs. */
export interface UiPrefs {
  writeMode: 'auto' | 'manual';
  numberFormat: 'compact' | 'full';
  showAdvanced: boolean;
  animations: boolean;
  openFileOnClick: boolean;
  excludeTarget: 'customPatterns' | 'repomixignore';
  measure: 'auto' | 'onDemand';
  /** What the Pack button produces (`repomixStudio.pack.defaultMode`). */
  packMode: PackMode;
  /** Hint codes never shown (`repomixStudio.scope.hiddenHints`). */
  hiddenHints: string[];
}

export interface HistoryState {
  canUndo: boolean;
  canRedo: boolean;
  /** Short description of the change that Undo / Redo would revert / re-apply. */
  undoLabel?: string;
  redoLabel?: string;
}

/** Everything the UI needs besides the large per-entry arrays. Sent as a whole on every change. */
export interface StudioState {
  rev: number;
  workspace: WorkspaceInfo;
  source: ConfigSource;
  /** Effective config: file content plus staged or session-only changes. */
  config: RepomixConfig;
  issues: ConfigIssue[];
  pending: PendingChanges;
  rules: Rule[];
  sources: SourceInfo[];
  history: HistoryState;
  engine: EngineStatus;
  pack: PackState;
  transforms: TransformReport;
  budget: BudgetInfo;
  prefs: UiPrefs;
}

// ───────────────────────────── Explain ("why is this in or out?") ─────────────────────────────

export interface ReasonDetail {
  /** One of the R_* bits, or 0 for an informational line (e.g. which include pattern matched). */
  flag: number;
  /** Rule line responsible, for include / custom ignore / level rules. */
  ruleId?: string;
  pattern?: string;
  /** Ignore file that declares the rule (root-relative), with 1-based line. */
  file?: string;
  line?: number;
  /** Ancestor folder that the rule matched, when the entry itself was not matched directly. */
  via?: string;
}

/** A change the user can apply from the explain popover. Built by the host, executed by id. */
export interface ScopeAction {
  id: string;
  label: string;
  /** Consequence in plain words, e.g. "Also brings back 118 other files". */
  detail?: string;
  /** The single action that is applied directly when the user ticks or unticks a row. */
  primary?: boolean;
}

export interface ExplainResult {
  path: string;
  isDir: boolean;
  included: boolean;
  /** T_* state for files. */
  tokenState: number;
  reasons: ReasonDetail[];
  /** Include patterns that match the entry (informational). */
  includedBy: string[];
  actions: ScopeAction[];
}
