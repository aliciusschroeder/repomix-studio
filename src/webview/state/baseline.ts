// Baseline of the scope: the set of files that were in scope when the Scope Editor first had a complete scope
// (or when the user chose "Set baseline"). The header shows the change against it and the Changes insight
// lists the files. It lives in memory, keyed by path, so it survives rescans that renumber the universe.
import { computed, effect, type ReadonlySignal, signal } from '@preact/signals';
import { EXCLUDE_MASK, KIND_DIR, KIND_FILE, T_ESTIMATE, T_EXACT } from '../../shared/model';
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

export interface BaselineChanges {
  /** Files in scope now that were not at the baseline, heaviest first. */
  added: BaselineFile[];
  /** Files in scope at the baseline that are not now, heaviest first. */
  removed: BaselineFile[];
  /** Net change in tokens of the files in scope. */
  tokens: number;
  /** When the baseline was taken (ms since epoch). */
  at: number;
}

export interface Baseline {
  /** Undefined while there is no baseline yet or nothing changed. */
  readonly delta: ReadonlySignal<BaselineDelta | undefined>;
  /** Whether the entry's in/out state differs from the baseline (folders: any file below it). */
  changed(index: number): boolean;
  /** Makes the current scope the new baseline. */
  reset(): void;
  /** The files behind `delta`; undefined while there is no baseline or no complete scope. */
  readonly changes: ReadonlySignal<BaselineChanges | undefined>;
  /** True once a baseline was taken. */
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

const baselines = new WeakMap<Store, Baseline>();

export function getBaseline(store: Store): Baseline {
  const known = baselines.get(store);
  if (known) return known;

  const captured = signal<Captured | undefined>(undefined);
  /**
   * Tokens of the baseline scope. Token counts arrive after the scope, so while the config and the universe are
   * still the ones the baseline was taken from, this follows the running total; it freezes at the first change.
   */
  const baseTokens = signal(0);

  const pathIndex = computed(() => {
    const u = store.universe.value;
    if (!u) return undefined;
    const map = new Map<string, number>();
    for (let i = 0; i < u.paths.length; i++) map.set(u.paths[i] as string, i);
    return map;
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

  // Takes the first baseline as soon as the scope is complete, and keeps the baseline's token total in step
  // with counting that finishes after the capture.
  effect(() => {
    const u = store.universe.value;
    const s = store.scope.value;
    const totals = store.totals.value;
    const cap = captured.value;
    if (!cap) {
      if (u && scopeMatches(u, s)) capture();
      return;
    }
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

  const changes = computed<BaselineChanges | undefined>(() => {
    const cap = captured.value;
    const u = store.universe.value;
    const s = store.scope.value;
    const index = pathIndex.value;
    if (!cap || !u || !index || !scopeMatches(u, s)) return undefined;
    const t = store.tokens.value;
    const hasTokens = tokensMatch(u, t);
    const tokenAt = (i: number) => (hasTokens && counted(t.states[i] as number) ? (t.tokens[i] as number) : -1);
    const added: BaselineFile[] = [];
    const { kinds, paths } = u;
    for (let i = 0; i < kinds.length; i++) {
      if (kinds[i] !== KIND_FILE || ((s.flags[i] as number) & EXCLUDE_MASK) !== 0) continue;
      const path = paths[i] as string;
      if (!cap.files.has(path)) added.push({ path, index: i, tokens: tokenAt(i) });
    }
    const removed: BaselineFile[] = [];
    for (const [path, before] of cap.files) {
      const i = index.get(path) ?? -1;
      if (i >= 0 && kinds[i] === KIND_FILE && ((s.flags[i] as number) & EXCLUDE_MASK) === 0) continue;
      const now = i >= 0 ? tokenAt(i) : -1;
      removed.push({ path, index: i, tokens: now >= 0 ? now : before > 0 ? before : -1 });
    }
    const byTokens = (a: BaselineFile, b: BaselineFile) => b.tokens - a.tokens || (a.path < b.path ? -1 : 1);
    added.sort(byTokens);
    removed.sort(byTokens);
    return { added, removed, tokens: store.totals.value.tokens - baseTokens.value, at: cap.at };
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

  const ready = computed(() => captured.value !== undefined);

  const baseline: Baseline = {
    delta,
    changes,
    ready,
    changed(index) {
      return changedBits.value?.[index] === 1;
    },
    reset() {
      if (!capture()) captured.value = undefined;
    },
  };
  baselines.set(store, baseline);
  return baseline;
}
