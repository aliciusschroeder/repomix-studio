// Contract between the extension host and the engine child process (dist/engine.mjs).
// Transport: Node IPC with `serialization: 'advanced'`, so typed arrays arrive as typed arrays.
import type {
  ConfigIssue,
  FileLevel,
  ReasonDetail,
  RepomixConfig,
  RuleList,
  RuleSets,
  ScopeData,
  SourceInfo,
  TokenData,
  TransformId,
  TransformMeasure,
  UniverseData,
} from './model';

export interface EngineOptions {
  /** Stop scanning after this many entries. */
  maxFiles: number;
  /** How to count files that are outside the scope. */
  countExcluded: 'exact' | 'estimate';
  /** Compare the instant evaluation with Repomix's own `searchFiles` after each change. */
  verify: boolean;
  /** Measure transform savings automatically when at most this many files are in scope (0 = never). */
  autoMeasureMaxFiles: number;
}

export interface InitParams {
  /** Absolute path of the folder that is packed. It is also the `cwd` Repomix resolves the config against. */
  root: string;
  /** File used to persist token counts between sessions. */
  cacheFile?: string;
  options: EngineOptions;
}

export interface InitResult {
  repomixVersion: string;
  nodeVersion: string;
}

export interface EngineRule {
  id: string;
  list: RuleList;
  pattern: string;
  enabled: boolean;
  level?: FileLevel;
}

export interface ConfigureParams {
  /** Monotonic number chosen by the host; echoed in `scope` events so stale results can be dropped. */
  rev: number;
  /** Effective Repomix config. Its include / customPatterns / output.patterns hold the enabled rules only. */
  config: RepomixConfig;
  /** All rule lines including switched-off ones, in display order per list. */
  rules: EngineRule[];
}

export interface ConfigureResult {
  /** Problems Repomix reports when merging the config. With errors the previous scope stays in place. */
  issues: ConfigIssue[];
}

export interface PreviewParams {
  list: RuleList;
  pattern: string;
  /** Evaluate as if this existing rule were replaced by `pattern` (editing in place). */
  replaceId?: string;
  /** Level of a detail-level rule; defaults to the replaced rule's level, else `compress`. */
  level?: FileLevel;
}

export interface PreviewResult {
  universeRev: number;
  sets?: RuleSets;
  error?: string;
}

export interface ExplainParams {
  path: string;
}

/** Engine part of an explanation. The host adds the actions. */
export interface ExplainRaw {
  path: string;
  found: boolean;
  isDir: boolean;
  flags: number;
  tokenState: number;
  tokens: number;
  reasons: ReasonDetail[];
  includedBy: string[];
  /** For each ignore-rule reason: how many other entries in scope terms depend on the same rule. */
  siblings: Record<string, number>;
}

/** Which processing options to apply for a preview. `current` = exactly as configured. */
export type TransformVariant = 'current' | { toggle: TransformId };

export interface ProcessedParams {
  path: string;
  variant: TransformVariant;
}

export interface ProcessedResult {
  /** Content after Repomix's processing, or undefined when Repomix would not pack the file's content. */
  content?: string;
  /** Why there is no content: `binary-extension`, `size-limit`, `tree-only`, … */
  skipped?: string;
  tokens?: number;
}

export interface EngineMethods {
  init: (params: InitParams) => InitResult;
  /** Execute a TS/JS config with Repomix's loader and return the plain object. Trusted workspaces only. */
  loadScriptConfig: (params: { file: string }) => { config?: RepomixConfig; error?: string };
  configure: (params: ConfigureParams) => ConfigureResult;
  /** Forget cached directory listings for these absolute paths (or everything) and evaluate again. */
  rescan: (params: { paths?: string[] }) => void;
  preview: (params: PreviewParams) => PreviewResult;
  explain: (params: ExplainParams) => ExplainRaw;
  processed: (params: ProcessedParams) => ProcessedResult;
  measure: (params: { transform: TransformId | 'all' }) => void;
  setOptions: (params: Partial<EngineOptions>) => void;
}

export type EngineMethod = keyof EngineMethods;

export interface EngineRequest<M extends EngineMethod = EngineMethod> {
  id: number;
  method: M;
  params: Parameters<EngineMethods[M]>[0];
}

export type EngineResponse = { id: number; ok: true; result: unknown } | { id: number; ok: false; error: string };

export interface EngineStatusEvent {
  phase: 'scanning' | 'ready' | 'error';
  error?: string;
  counting?: { done: number; total: number };
  verify?: 'off' | 'pending' | 'ok' | 'mismatch';
  verifyDetail?: { missing: string[]; extra: string[] };
  limitHit?: number;
}

export type EngineEvent =
  | { event: 'universe'; data: UniverseData }
  | { event: 'scope'; data: ScopeData; configRev: number; sources: SourceInfo[] }
  | { event: 'tokens'; data: TokenData }
  | { event: 'status'; data: EngineStatusEvent }
  | { event: 'transform'; data: TransformMeasure }
  | { event: 'log'; level: 'debug' | 'info' | 'warn' | 'error'; message: string };

export type EngineMessage = EngineResponse | EngineEvent;

// ───────────────────────────── Pack runner (separate short-lived process) ─────────────────────────────

export interface PackRequest {
  type: 'pack';
  /** Folder to pack; also Repomix's cwd. */
  root: string;
  /** Effective config, already including any session changes. */
  config: RepomixConfig;
  /** Write the output here instead of `output.filePath` (clipboard-only runs use a temp file). */
  outputPathOverride?: string;
  enableFileProcessors: boolean;
}

export interface PackRunResult {
  durationMs: number;
  /** Absolute paths of the files that were written. */
  outputFiles: string[];
  totalFiles: number;
  totalTokens: number;
  totalCharacters: number;
  topFiles: { path: string; tokens: number }[];
  suspicious: { path: string; messages: string[] }[];
  skipped: { path: string; reason: string }[];
  gitDiffTokens: number;
  gitLogTokens: number;
  /** Whether the config asked for the output to be copied (the host does the copying). */
  wantsClipboard: boolean;
}

export type PackRunnerMessage =
  | { type: 'progress'; message: string }
  | { type: 'done'; result: PackRunResult }
  | { type: 'error'; message: string; issues?: ConfigIssue[] };
