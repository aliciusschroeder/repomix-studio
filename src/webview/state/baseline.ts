// Baseline of the scope: what the header and the Changes insight compare the current scope against.
// Until the user picks one, the baseline is the scope Repomix's default config would give (no include or ignore
// patterns, every ignore source on). Because a config is saved as it is edited, comparing against the scope at the
// time the editor opened would show nothing; the defaults always show what the config changes.
// "Set baseline" swaps in a snapshot of the current scope, kept in memory and keyed by path, so it survives rescans
// that renumber the universe. "Compare with defaults" goes back.
import { computed, effect, type ReadonlySignal, signal } from '@preact/signals';
import { bitGet } from '../../shared/bits';
import {
  EXCLUDE_MASK,
  KIND_DIR,
  KIND_FILE,
  REPOMIX_DEFAULTS,
  type ScopeData,
  type SourceId,
  T_ESTIMATE,
  T_EXACT,
  type UniverseData,
} from '../../shared/model';
import { scopeMatches, tokensMatch } from './derive';
import type { Store } from './store';

export interface BaselineDelta {
  /** Files that entered / left the scope since the baseline. */
  added: number;
  removed: number;
  /** Net change in tokens of the files in scope. */
  tokens: number;
}

export interface BaselineFile {
  path: string;
  /** Universe index, or -1 when the file no longer exists. */
  index: number;
  /** Tokens now (added files) or at the baseline / now when still known (removed files); -1 when unknown. */
  tokens: number;
}

/** `defaults`: the scope of Repomix's default config. `snapshot`: a scope the user set as the baseline. */
export type BaselineKind = 'defaults' | 'snapshot';

export interface BaselineChanges {
  kind: BaselineKind;
  /** Files in scope now that were not at the baseline, heaviest first. */
  added: BaselineFile[];
  /** Files in scope at the baseline that are not now, heaviest first. */
  removed: BaselineFile[];
  /** Net change in tokens of the files in scope. */
  tokens: number;
  /** When a snapshot baseline was taken (ms since epoch); absent for the defaults. */
  at?: number;
}

export interface Baseline {
  /** Undefined while the scope is not known yet or nothing changed. */
  readonly delta: ReadonlySignal<BaselineDelta | undefined>;
  /** Whether the entry's in/out state differs from the baseline (folders: any file below it). */
  changed(index: number): boolean;
  /** Makes the current scope the new baseline. */
  reset(): void;
  /** Compares against Repomix's defaults again. */
  useDefaults(): void;
  /** Which baseline is in use. */
  readonly kind: ReadonlySignal<BaselineKind>;
  /** The files behind `delta`; undefined while there is no complete scope. */
  readonly changes: ReadonlySignal<BaselineChanges | undefined>;
  /** True once the scope is complete, so there is something to compare. */
  readonly ready: ReadonlySignal<boolean>;
}

interface Captured {
  /** Path of every file in scope, with its token count at capture time (0 when not counted yet). */
  files: Map<string, number>;
  universeRev: number;
  scopeRev: number;
  at: number;
}

const counted = (state: number) => state === T_EXACT || state === T_ESTIMATE;

/**
 * Ignore sources that take part in Repomix's default config. The output file is left out: the defaults ignore
 * their own output path, not the configured one.
 */
const DEFAULT_SOURCES: readonly SourceId[] = ['gitignore', 'dotignore', 'repomixignore', 'defaults', 'gitExclude'];

/**
 * One byte per entry: 1 for files Repomix's default config would pack. The scope carries what each ignore source
 * matches whether or not it is switched on, so this needs no extra evaluation.
 */
export function defaultScopeOf(universe: UniverseData, scope: ScopeData): Uint8Array {
  const { kinds, paths } = universe;
  const sets = DEFAULT_SOURCES.map((id) => scope.sources[id]?.match).filter((b) => b !== undefined);
  const outputPath = REPOMIX_DEFAULTS.output.filePath;
  const out = new Uint8Array(kinds.length);
  for (let i = 0; i < kinds.length; i++) {
    if (kinds[i] !== KIND_FILE || paths[i] === outputPath) continue;
    if (sets.some((b) => bitGet(b, i))) continue;
    out[i] = 1;
  }
  return out;
}

const baselines = new WeakMap<Store, Baseline>();

export function getBaseline(store: Store): Baseline {
  const known = baselines.get(store);
  if (known) return known;

  const captured = signal<Captured | undefined>(undefined);
  /**
   * Tokens of a snapshot baseline. Token counts arrive after the scope, so while the config and the universe are
   * still the ones the snapshot was taken from, this follows the running total; it freezes at the first change.
   */
  const baseTokens = signal(0);

  const pathIndex = computed(() => {
    const u = store.universe.value;
    if (!u) return undefined;
    const map = new Map<string, number>();
    for (let i = 0; i < u.paths.length; i++) map.set(u.paths[i] as string, i);
    return map;
  });

  const defaultScope = computed(() => {
    const u = store.universe.value;
    const s = store.scope.value;
    return u && scopeMatches(u, s) ? defaultScopeOf(u, s) : undefined;
  });

  const capture = (): boolean => {
    const u = store.universe.peek();
    const s = store.scope.peek();
    if (!u || !scopeMatches(u, s)) return false;
    const t = store.tokens.peek();
    const hasTokens = tokensMatch(u, t);
    const files = new Map<string, number>();
    for (let i = 0; i < u.kinds.length; i++) {
      if (u.kinds[i] !== KIND_FILE || ((s.flags[i] as number) & EXCLUDE_MASK) !== 0) continue;
      files.set(u.paths[i] as string, hasTokens && counted(t.states[i] as number) ? (t.tokens[i] as number) : 0);
    }
    captured.value = { files, universeRev: u.rev, scopeRev: s.rev, at: Date.now() };
    baseTokens.value = store.totals.peek().tokens;
    return true;
  };

  // Keeps a snapshot's token total in step with counting that finishes after the capture.
  effect(() => {
    const cap = captured.value;
    if (!cap) return;
    const u = store.universe.value;
    const s = store.scope.value;
    const totals = store.totals.value;
    if (u && s && u.rev === cap.universeRev && s.rev === cap.scopeRev && totals.ready) {
      baseTokens.value = totals.tokens;
      // Remember per-file counts too, for files that later disappear from the universe.
      const t = store.tokens.value;
      if (tokensMatch(u, t)) {
        for (let i = 0; i < u.kinds.length; i++) {
          if (u.kinds[i] !== KIND_FILE || !counted(t.states[i] as number)) continue;
          const path = u.paths[i] as string;
          if (cap.files.has(path)) cap.files.set(path, t.tokens[i] as number);
        }
      }
    }
  });

  const byTokens = (a: BaselineFile, b: BaselineFile) => b.tokens - a.tokens || (a.path < b.path ? -1 : 1);

  const changes = computed<BaselineChanges | undefined>(() => {
    const cap = captured.value;
    const u = store.universe.value;
    const s = store.scope.value;
    if (!u || !scopeMatches(u, s)) return undefined;
    const t = store.tokens.value;
    const hasTokens = tokensMatch(u, t);
    const tokenAt = (i: number) => (hasTokens && counted(t.states[i] as number) ? (t.tokens[i] as number) : -1);
    const inScope = (i: number) => u.kinds[i] === KIND_FILE && ((s.flags[i] as number) & EXCLUDE_MASK) === 0;
    const added: BaselineFile[] = [];
    const removed: BaselineFile[] = [];
    const { kinds, paths } = u;
    const total = store.totals.value.tokens;

    if (!cap) {
      const base = defaultScope.value;
      if (!base) return undefined;
      let before = 0;
      for (let i = 0; i < kinds.length; i++) {
        if (kinds[i] !== KIND_FILE) continue;
        const now = inScope(i);
        const was = base[i] === 1;
        if (was) before += Math.max(0, tokenAt(i));
        if (now && !was) added.push({ path: paths[i] as string, index: i, tokens: tokenAt(i) });
        else if (was && !now) removed.push({ path: paths[i] as string, index: i, tokens: tokenAt(i) });
      }
      added.sort(byTokens);
      removed.sort(byTokens);
      return { kind: 'defaults', added, removed, tokens: total - before };
    }

    const index = pathIndex.value;
    if (!index) return undefined;
    for (let i = 0; i < kinds.length; i++) {
      if (!inScope(i)) continue;
      const path = paths[i] as string;
      if (!cap.files.has(path)) added.push({ path, index: i, tokens: tokenAt(i) });
    }
    for (const [path, before] of cap.files) {
      const i = index.get(path) ?? -1;
      if (i >= 0 && inScope(i)) continue;
      const now = i >= 0 ? tokenAt(i) : -1;
      removed.push({ path, index: i, tokens: now >= 0 ? now : before > 0 ? before : -1 });
    }
    added.sort(byTokens);
    removed.sort(byTokens);
    return { kind: 'snapshot', added, removed, tokens: total - baseTokens.value, at: cap.at };
  });

  /** One bit per entry: files whose state differs, and every folder above them. */
  const changedBits = computed(() => {
    const c = changes.value;
    const u = store.universe.value;
    if (!c || !u) return undefined;
    const bits = new Uint8Array(u.paths.length);
    const { kinds } = u;
    const index = pathIndex.value;
    const mark = (path: string, i: number) => {
      if (i >= 0) bits[i] = 1;
      // Folders above the file: walk up the path; universe paths of folders are their own index keys.
      let at = path.lastIndexOf('/');
      while (at > 0) {
        const dir = index?.get(path.slice(0, at)) ?? -1;
        if (dir < 0 || kinds[dir] !== KIND_DIR || bits[dir]) break;
        bits[dir] = 1;
        at = path.lastIndexOf('/', at - 1);
      }
    };
    for (const f of c.added) mark(f.path, f.index);
    for (const f of c.removed) mark(f.path, f.index);
    return bits;
  });

  const delta = computed<BaselineDelta | undefined>(() => {
    const c = changes.value;
    if (!c) return undefined;
    if (c.added.length === 0 && c.removed.length === 0 && c.tokens === 0) return undefined;
    return { added: c.added.length, removed: c.removed.length, tokens: c.tokens };
  });

  const kind = computed<BaselineKind>(() => (captured.value ? 'snapshot' : 'defaults'));
  const ready = computed(() => changes.value !== undefined);

  const baseline: Baseline = {
    delta,
    changes,
    kind,
    ready,
    changed(index) {
      return changedBits.value?.[index] === 1;
    },
    reset() {
      capture();
    },
    useDefaults() {
      captured.value = undefined;
    },
  };
  baselines.set(store, baseline);
  return baseline;
}
