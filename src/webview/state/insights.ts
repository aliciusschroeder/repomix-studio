// Derived numbers for the Insights column and the map. Everything runs over the typed arrays: per-universe
// tables are built once (one string pass), per-scope results are typed arrays or short lists, so a
// 40k-entry universe recomputes without allocating per entry.
import { computed, type ReadonlySignal } from '@preact/signals';
import { bitsAny } from '../../shared/bits';
import { formatCount } from '../../shared/format';
import {
  EXCLUDE_MASK,
  type FileLevel,
  KIND_DIR,
  KIND_FILE,
  R_UNSCANNED,
  type RepomixConfig,
  type Rule,
  type ScopeData,
  T_ERROR,
  T_ESTIMATE,
  T_EXACT,
  T_SKIP_BINARY,
  T_SKIP_ENCODING,
  T_SKIP_SIZE,
  type TokenData,
  type TransformReport,
  type UniverseData,
} from '../../shared/model';
import { extensionOf, ignorePatternFor, levelPatternFor, nameAnywherePattern } from '../../shared/patterns';
import { scopeMatches, tokensMatch } from './derive';
import type { Store } from './store';

// ── Per-universe structure ────────────────────────────────────────────────────────────────

/** Name traits used by the suggestions, one bit each. */
export const F_LOCK = 1;
export const F_MIN = 2;
export const F_MAP = 4;
export const F_SNAP = 8;
export const F_SVG = 16;
export const F_DATA = 32;
export const F_GEN = 64;

export const LOCKFILES: ReadonlySet<string> = new Set([
  'package-lock.json',
  'npm-shrinkwrap.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'bun.lock',
  'bun.lockb',
  'deno.lock',
  'Cargo.lock',
  'Gemfile.lock',
  'composer.lock',
  'poetry.lock',
  'Pipfile.lock',
  'uv.lock',
  'pdm.lock',
  'go.sum',
  'go.work.sum',
  'flake.lock',
  'mix.lock',
  'pubspec.lock',
  'Podfile.lock',
  'Package.resolved',
  'packages.lock.json',
  'gradle.lockfile',
  'conan.lock',
  'stack.yaml.lock',
  'cabal.project.freeze',
]);

const DATA_EXTENSIONS: ReadonlySet<string> = new Set(['json', 'csv', 'tsv', 'ndjson', 'jsonl', 'xml', 'yaml', 'yml']);
const SOURCE_MAP = /\.(?:js|mjs|cjs|css|ts)\.map$/;
const MINIFIED = /\.min\.(?:js|css)$/;
const GENERATED = /\.generated\.[^/]+$|\.pb\.go$|_pb2\.py$/;

export interface Structure {
  universeRev: number;
  /** Parent folder per entry, -1 at the top level. */
  parent: Int32Array;
  /** One past the last entry of the subtree (files: i + 1). */
  end: Int32Array;
  /** Extension id per file (-1 for other kinds); names in `extNames`, '' = no extension. */
  extId: Int32Array;
  extNames: string[];
  /** F_* bits per file. */
  traits: Uint8Array;
  /** Root-relative path to index. */
  pathIndex: Map<string, number>;
}

export function traitsOf(path: string): number {
  const name = path.slice(path.lastIndexOf('/') + 1);
  let t = 0;
  if (LOCKFILES.has(name)) t |= F_LOCK;
  if (MINIFIED.test(name)) t |= F_MIN;
  if (SOURCE_MAP.test(name)) t |= F_MAP;
  if (name.endsWith('.snap') || path.startsWith('__snapshots__/') || path.includes('/__snapshots__/')) t |= F_SNAP;
  const ext = extensionOf(name);
  if (ext === 'svg') t |= F_SVG;
  if (DATA_EXTENSIONS.has(ext) && !(t & F_LOCK)) t |= F_DATA;
  if (GENERATED.test(name)) t |= F_GEN;
  return t;
}

export function buildStructure(universe: UniverseData): Structure {
  const { paths, kinds } = universe;
  const n = paths.length;
  const parent = new Int32Array(n).fill(-1);
  const end = new Int32Array(n);
  const extId = new Int32Array(n).fill(-1);
  const traits = new Uint8Array(n);
  const extNames: string[] = [];
  const extMap = new Map<string, number>();
  const pathIndex = new Map<string, number>();
  // Stack of open folders; a folder is closed when an entry outside its subtree comes up.
  const stack: number[] = [];
  for (let i = 0; i < n; i++) {
    const path = paths[i] as string;
    pathIndex.set(path, i);
    while (stack.length > 0) {
      const top = stack[stack.length - 1] as number;
      const tp = paths[top] as string;
      if (path.length > tp.length && path.charCodeAt(tp.length) === 47 && path.startsWith(tp)) break;
      end[top] = i;
      stack.pop();
    }
    parent[i] = stack.length > 0 ? (stack[stack.length - 1] as number) : -1;
    end[i] = i + 1;
    if (kinds[i] === KIND_DIR) stack.push(i);
    else if (kinds[i] === KIND_FILE) {
      const ext = extensionOf(path);
      let id = extMap.get(ext);
      if (id === undefined) {
        id = extNames.length;
        extNames.push(ext);
        extMap.set(ext, id);
      }
      extId[i] = id;
      traits[i] = traitsOf(path);
    }
  }
  for (const top of stack) end[top] = n;
  return { universeRev: universe.rev, parent, end, extId, extNames, traits, pathIndex };
}

// ── Per-scope weights ─────────────────────────────────────────────────────────────────────

export interface EntryWeights {
  /** Tokens per entry: a counted file in scope has its count, a folder the sum of its subtree. */
  tokens: Float64Array;
  /** Files in scope per entry (1 for a file in scope, subtree count for folders). */
  files: Uint32Array;
  /** Tokens of the files in scope. */
  total: number;
}

const counted = (state: number) => state === T_EXACT || state === T_ESTIMATE;
export const inScope = (scope: ScopeData, i: number): boolean => ((scope.flags[i] as number) & EXCLUDE_MASK) === 0;

export function entryWeights(
  universe: UniverseData | undefined,
  structure: Structure | undefined,
  scope: ScopeData | undefined,
  tokens: TokenData | undefined,
): EntryWeights | undefined {
  if (!universe || !structure || structure.universeRev !== universe.rev || !scopeMatches(universe, scope)) {
    return undefined;
  }
  const n = universe.paths.length;
  const w = new Float64Array(n);
  const f = new Uint32Array(n);
  const hasTokens = tokensMatch(universe, tokens);
  const { kinds } = universe;
  const { parent } = structure;
  let total = 0;
  // Children come after their folder, so one backward pass sums every subtree.
  for (let i = n - 1; i >= 0; i--) {
    if (kinds[i] === KIND_FILE && inScope(scope, i)) {
      f[i] = 1;
      if (hasTokens && counted(tokens.states[i] as number)) {
        w[i] = tokens.tokens[i] as number;
        total += w[i] as number;
      }
    }
    const p = parent[i] as number;
    if (p >= 0) {
      w[p] = (w[p] as number) + (w[i] as number);
      f[p] = (f[p] as number) + (f[i] as number);
    }
  }
  return { tokens: w, files: f, total };
}

/** Indices of the files in scope with counted tokens, heaviest first (ties by universe order). */
export function rankFiles(universe: UniverseData, weights: EntryWeights): Int32Array {
  const { kinds } = universe;
  const { tokens, files } = weights;
  let count = 0;
  for (let i = 0; i < kinds.length; i++) if (kinds[i] === KIND_FILE && files[i] && (tokens[i] as number) > 0) count++;
  const out = new Int32Array(count);
  let k = 0;
  for (let i = 0; i < kinds.length; i++)
    if (kinds[i] === KIND_FILE && files[i] && (tokens[i] as number) > 0) out[k++] = i;
  out.sort((a, b) => (tokens[b] as number) - (tokens[a] as number) || a - b);
  return out;
}

/**
 * Folders with tokens in scope, heaviest first. A folder whose tokens all sit in one subfolder is left out in
 * favour of that subfolder, so chains like `packages/api` → `packages/api/src` show once, at the place that
 * says the most.
 */
export function rankFolders(universe: UniverseData, structure: Structure, weights: EntryWeights): Int32Array {
  const { kinds } = universe;
  const { tokens } = weights;
  const { parent } = structure;
  const n = kinds.length;
  const redundant = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    if (kinds[i] !== KIND_DIR) continue;
    const p = parent[i] as number;
    if (p >= 0 && (tokens[i] as number) > 0 && tokens[i] === tokens[p]) redundant[p] = 1;
  }
  let count = 0;
  for (let i = 0; i < n; i++) if (kinds[i] === KIND_DIR && !redundant[i] && (tokens[i] as number) > 0) count++;
  const out = new Int32Array(count);
  let k = 0;
  for (let i = 0; i < n; i++) if (kinds[i] === KIND_DIR && !redundant[i] && (tokens[i] as number) > 0) out[k++] = i;
  out.sort((a, b) => (tokens[b] as number) - (tokens[a] as number) || a - b);
  return out;
}

// ── Types ─────────────────────────────────────────────────────────────────────────────────

export interface TypeWeight {
  /** Extension without the dot; '' for files without one. */
  ext: string;
  files: number;
  tokens: number;
  share: number;
}

export function byExtension(universe: UniverseData, structure: Structure, weights: EntryWeights): TypeWeight[] {
  const { kinds } = universe;
  const { extId, extNames } = structure;
  const sums = new Float64Array(extNames.length);
  const files = new Uint32Array(extNames.length);
  for (let i = 0; i < kinds.length; i++) {
    if (kinds[i] !== KIND_FILE || !weights.files[i]) continue;
    const id = extId[i] as number;
    sums[id] = (sums[id] as number) + (weights.tokens[i] as number);
    files[id] = (files[id] as number) + 1;
  }
  const out: TypeWeight[] = [];
  for (let id = 0; id < extNames.length; id++) {
    if (!files[id]) continue;
    const tokens = sums[id] as number;
    out.push({
      ext: extNames[id] as string,
      files: files[id] as number,
      tokens,
      share: weights.total > 0 ? tokens / weights.total : 0,
    });
  }
  out.sort((a, b) => b.tokens - a.tokens || b.files - a.files || a.ext.localeCompare(b.ext));
  return out;
}

// ── Notes ─────────────────────────────────────────────────────────────────────────────────

export interface Skipped {
  binary: number[];
  size: number[];
  encoding: number[];
  error: number[];
}

/** Files in scope whose content Repomix leaves out, by reason, plus files that could not be counted. */
export function skippedFiles(universe: UniverseData, scope: ScopeData, tokens: TokenData | undefined): Skipped {
  const out: Skipped = { binary: [], size: [], encoding: [], error: [] };
  if (!tokensMatch(universe, tokens)) return out;
  const { kinds } = universe;
  for (let i = 0; i < kinds.length; i++) {
    if (kinds[i] !== KIND_FILE || !inScope(scope, i)) continue;
    switch (tokens.states[i]) {
      case T_SKIP_BINARY:
        out.binary.push(i);
        break;
      case T_SKIP_SIZE:
        out.size.push(i);
        break;
      case T_SKIP_ENCODING:
        out.encoding.push(i);
        break;
      case T_ERROR:
        out.error.push(i);
        break;
      default:
        break;
    }
  }
  return out;
}

/** Folders the scan listed but never read. Only the outermost ones: nothing inside them is known. */
export function unscannedFolders(universe: UniverseData, scope: ScopeData): number[] {
  const out: number[] = [];
  const { kinds } = universe;
  for (let i = 0; i < kinds.length; i++) {
    if (kinds[i] === KIND_DIR && ((scope.flags[i] as number) & R_UNSCANNED) !== 0) out.push(i);
  }
  return out;
}

/** Switched-on rules whose pattern matches no entry. */
export function rulesMatchingNothing(rules: readonly Rule[], scope: ScopeData): Rule[] {
  return rules.filter((r) => {
    if (!r.enabled) return false;
    const sets = scope.rules[r.id];
    return !!sets && !bitsAny(sets.match);
  });
}

// ── Suggestions ───────────────────────────────────────────────────────────────────────────

export type SuggestionAction =
  | { kind: 'ignore'; label: 'Ignore'; patterns: string[] }
  | { kind: 'level'; label: 'Tree only' | 'Compress'; level: FileLevel; patterns: string[] }
  | { kind: 'set'; label: string; path: string; value: unknown };

export interface Suggestion {
  /** Stable per kind (and per file for data files), used to remember dismissals. */
  id: string;
  title: string;
  /** One sentence on what was found. */
  detail: string;
  /** Tokens the first action would save. */
  tokens: number;
  files: number;
  /** A few example paths (for the tooltip). */
  examples: string[];
  actions: SuggestionAction[];
}

export interface SuggestionInput {
  universe: UniverseData;
  structure: Structure;
  weights: EntryWeights;
  config: RepomixConfig;
  transforms: TransformReport;
  /** How many of the heaviest files count as "among the heaviest" for data files. */
  heaviest?: number;
}

/** Below this a suggestion is noise: at least 1,000 tokens and half a percent of the scope. */
export const minSaving = (total: number): number => Math.max(1000, total * 0.005);

const EXAMPLES = 3;

interface Group {
  tokens: number;
  files: number;
  examples: string[];
  /** Distinct patterns that cover the group's files. */
  patterns: Set<string>;
}

const newGroup = (): Group => ({ tokens: 0, files: 0, examples: [], patterns: new Set() });

const addTo = (g: Group, path: string, tokens: number, pattern: string) => {
  g.tokens += tokens;
  g.files++;
  if (g.examples.length < EXAMPLES) g.examples.push(path);
  g.patterns.add(pattern);
};

const fileWord = (n: number) => (n === 1 ? 'file' : 'files');

/**
 * Finds obvious weight in the scope. Every suggestion carries the number of tokens its first action saves;
 * nothing is suggested below `minSaving`. Sorted by that number, heaviest first.
 */
export function computeSuggestions(input: SuggestionInput): Suggestion[] {
  const { universe, structure, weights, config, transforms } = input;
  const { kinds, paths } = universe;
  const { traits } = structure;
  const total = weights.total;
  if (total <= 0) return [];
  const min = minSaving(total);
  const lock = newGroup();
  const minified = newGroup();
  const maps = newGroup();
  const snaps = newGroup();
  const svg = newGroup();
  const generated = newGroup();
  for (let i = 0; i < kinds.length; i++) {
    const t = traits[i] as number;
    if (!t || kinds[i] !== KIND_FILE || !weights.files[i]) continue;
    const tokens = weights.tokens[i] as number;
    const path = paths[i] as string;
    const name = path.slice(path.lastIndexOf('/') + 1);
    if (t & F_LOCK) addTo(lock, path, tokens, nameAnywherePattern(name));
    if (t & F_MIN) addTo(minified, path, tokens, name.endsWith('.css') ? '**/*.min.css' : '**/*.min.js');
    if (t & F_MAP) addTo(maps, path, tokens, `**/*.${(/\.(\w+)\.map$/.exec(name) as RegExpExecArray)[1]}.map`);
    if (t & F_SNAP) addTo(snaps, path, tokens, name.endsWith('.snap') ? '**/*.snap' : '**/__snapshots__/**');
    if (t & F_SVG) addTo(svg, path, tokens, '**/*.svg');
    if (t & F_GEN) {
      const pattern = name.endsWith('.pb.go')
        ? '**/*.pb.go'
        : name.endsWith('_pb2.py')
          ? '**/*_pb2.py'
          : '**/*.generated.*';
      addTo(generated, path, tokens, pattern);
    }
  }

  const out: Suggestion[] = [];
  const push = (id: string, title: string, detail: string, g: Group, actions: SuggestionAction[]) => {
    if (g.tokens < min) return;
    out.push({ id, title, detail, tokens: g.tokens, files: g.files, examples: g.examples, actions });
  };
  const ignore = (g: Group): SuggestionAction => ({ kind: 'ignore', label: 'Ignore', patterns: [...g.patterns] });
  const treeOnly = (g: Group): SuggestionAction => ({
    kind: 'level',
    label: 'Tree only',
    level: 'treeOnly',
    patterns: [...g.patterns],
  });

  push(
    'lockfiles',
    'Lockfiles',
    `${formatCount(lock.files)} ${lock.files === 1 ? 'lockfile is' : 'lockfiles are'} in scope. They are long and rarely help a model.`,
    lock,
    [ignore(lock)],
  );
  push(
    'minified',
    'Minified files',
    `${formatCount(minified.files)} minified ${fileWord(minified.files)}, usually a build copy of code that is already in scope.`,
    minified,
    [ignore(minified)],
  );
  push(
    'sourcemaps',
    'Source maps',
    `${formatCount(maps.files)} source ${maps.files === 1 ? 'map' : 'maps'}: generated, and unreadable as text.`,
    maps,
    [ignore(maps)],
  );
  push(
    'snapshots',
    'Test snapshots',
    `${formatCount(snaps.files)} snapshot ${fileWord(snaps.files)} with recorded test output.`,
    snaps,
    [ignore(snaps)],
  );
  if (svg.tokens > total * 0.02) {
    push(
      'svg',
      'SVG images',
      `${formatCount(svg.files)} SVG ${fileWord(svg.files)}, mostly path data. Tree only keeps them listed.`,
      svg,
      [ignore(svg), treeOnly(svg)],
    );
  }
  push(
    'generated',
    'Generated code',
    `${formatCount(generated.files)} generated ${fileWord(generated.files)}. The source they come from is usually enough.`,
    generated,
    [ignore(generated), treeOnly(generated)],
  );

  // Single data files that are among the heaviest files in scope.
  const heaviest = rankFiles(universe, weights).subarray(0, input.heaviest ?? 10);
  for (const i of heaviest) {
    if (!((traits[i] as number) & F_DATA)) continue;
    const path = paths[i] as string;
    const name = path.slice(path.lastIndexOf('/') + 1);
    const g = newGroup();
    g.tokens = weights.tokens[i] as number;
    g.files = 1;
    g.examples.push(path);
    push(
      `data:${path}`,
      name,
      `A data file and one of the ${formatCount(heaviest.length)} heaviest files in scope.`,
      g,
      [
        { kind: 'ignore', label: 'Ignore', patterns: [ignorePatternFor(path, false)] },
        { kind: 'level', label: 'Tree only', level: 'treeOnly', patterns: [levelPatternFor(path, false)] },
      ],
    );
  }

  // Long base64: only with a measurement that shows the saving.
  const b64 = transforms.truncateBase64;
  if (config.output?.truncateBase64 !== true && b64?.state === 'done' && b64.offTokens > b64.onTokens) {
    const g = newGroup();
    g.tokens = b64.offTokens - b64.onTokens;
    g.files = b64.files;
    for (const f of b64.top.slice(0, EXAMPLES)) g.examples.push(f.path);
    push(
      'base64',
      'Long base64 strings',
      `${formatCount(b64.files)} ${fileWord(b64.files)} contain long base64 strings or data URIs.`,
      g,
      [{ kind: 'set', label: 'Shorten base64', path: 'output.truncateBase64', value: true }],
    );
  }

  out.sort((a, b) => b.tokens - a.tokens || a.id.localeCompare(b.id));
  return out;
}

/** Posts what a suggestion action stands for. */
export function applySuggestion(store: Store, action: SuggestionAction): void {
  if (action.kind === 'set') {
    store.set(action.path, action.value);
    return;
  }
  for (const pattern of action.patterns) {
    if (action.kind === 'ignore') store.post({ type: 'rule.add', list: 'ignore', pattern });
    else store.post({ type: 'rule.add', list: 'level', pattern, level: action.level });
  }
}

// ── Store-bound signals ───────────────────────────────────────────────────────────────────

export interface Insights {
  structure: ReadonlySignal<Structure | undefined>;
  weights: ReadonlySignal<EntryWeights | undefined>;
  rankedFiles: ReadonlySignal<Int32Array>;
  rankedFolders: ReadonlySignal<Int32Array>;
  types: ReadonlySignal<TypeWeight[]>;
  skipped: ReadonlySignal<Skipped | undefined>;
  unscanned: ReadonlySignal<number[]>;
  unmatched: ReadonlySignal<Rule[]>;
  suggestions: ReadonlySignal<Suggestion[]>;
}

const cache = new WeakMap<Store, Insights>();
const EMPTY = new Int32Array(0);

export function getInsights(store: Store): Insights {
  const known = cache.get(store);
  if (known) return known;
  const structure = computed(() => {
    const u = store.universe.value;
    return u ? buildStructure(u) : undefined;
  });
  const weights = computed(() =>
    entryWeights(store.universe.value, structure.value, store.scope.value, store.tokens.value),
  );
  const rankedFiles = computed(() => {
    const u = store.universe.value;
    const w = weights.value;
    return u && w ? rankFiles(u, w) : EMPTY;
  });
  const rankedFolders = computed(() => {
    const u = store.universe.value;
    const s = structure.value;
    const w = weights.value;
    return u && s && w ? rankFolders(u, s, w) : EMPTY;
  });
  const types = computed(() => {
    const u = store.universe.value;
    const s = structure.value;
    const w = weights.value;
    return u && s && w ? byExtension(u, s, w) : [];
  });
  const skipped = computed(() => {
    const u = store.universe.value;
    const sc = store.scope.value;
    return u && scopeMatches(u, sc) ? skippedFiles(u, sc, store.tokens.value) : undefined;
  });
  const unscanned = computed(() => {
    const u = store.universe.value;
    const sc = store.scope.value;
    return u && scopeMatches(u, sc) ? unscannedFolders(u, sc) : [];
  });
  const unmatched = computed(() => {
    const u = store.universe.value;
    const sc = store.scope.value;
    const rules = store.state.value?.rules ?? [];
    return u && scopeMatches(u, sc) ? rulesMatchingNothing(rules, sc) : [];
  });
  const suggestions = computed(() => {
    const u = store.universe.value;
    const s = structure.value;
    const w = weights.value;
    const state = store.state.value;
    if (!u || !s || !w || !state) return [];
    return computeSuggestions({
      universe: u,
      structure: s,
      weights: w,
      config: store.config.value,
      transforms: state.transforms,
    });
  });
  const insights: Insights = {
    structure,
    weights,
    rankedFiles,
    rankedFolders,
    types,
    skipped,
    unscanned,
    unmatched,
    suggestions,
  };
  cache.set(store, insights);
  return insights;
}
