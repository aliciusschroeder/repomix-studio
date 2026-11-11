// Numbers the UI shows, computed from the per-entry arrays. Everything here runs over typed arrays in one
// pass and allocates per call, never per entry, so a 40k-entry universe stays cheap to recompute.
import {
  EXCLUDE_MASK,
  KIND_DIR,
  KIND_FILE,
  type ScopeData,
  T_ERROR,
  T_ESTIMATE,
  T_EXACT,
  T_PENDING,
  T_SKIP_BINARY,
  T_SKIP_ENCODING,
  T_SKIP_SIZE,
  type TokenData,
  type UniverseData,
} from '../../shared/model';

/** Number of colours in the weight palette (`--vscode-charts-*`). */
export const PALETTE_SIZE = 6;
const PALETTE = ['blue', 'green', 'yellow', 'orange', 'purple', 'red'] as const;

/** CSS colour for a palette slot; -1 is the neutral colour for loose root files. */
export const paletteColor = (colorIndex: number): string =>
  colorIndex < 0 ? 'var(--vscode-charts-foreground)' : `var(--vscode-charts-${PALETTE[colorIndex % PALETTE_SIZE]})`;

export interface TopSlot {
  /** Universe index of the top-level folder, or -1 for the group of loose root files. */
  index: number;
  /** Display name: the folder name, or `Root files`. */
  name: string;
  /** Root-relative path to reveal (`''` for root files). */
  path: string;
  /** Palette position by alphabetical order of non-empty top-level folders; -1 for root files and empty folders. */
  colorIndex: number;
}

/** Maps every entry to the top-level slot it belongs to. Built once per universe. */
export interface EntryIndex {
  universeRev: number;
  /** Slot per entry; -1 for entries outside any slot (top-level symlinks and specials). */
  slotOf: Int32Array;
  slots: TopSlot[];
}

export const ROOT_FILES_NAME = 'Root files';

export function buildIndex(universe: UniverseData): EntryIndex {
  const { paths, kinds } = universe;
  const n = paths.length;
  const slotOf = new Int32Array(n).fill(-1);
  const slots: TopSlot[] = [];
  let rootSlot = -1;
  let current = -1;
  let folders = 0;
  for (let i = 0; i < n; i++) {
    const path = paths[i] as string;
    if (path.indexOf('/') === -1) {
      const kind = kinds[i];
      if (kind === KIND_DIR) {
        current = slots.length;
        // Folders the scan listed but never read (ignored as a whole) have nothing to weigh, so they take no
        // colour; that keeps the palette for folders that can actually appear in the strip.
        const next = paths[i + 1];
        const hasChildren =
          next !== undefined &&
          next.length > path.length &&
          next.startsWith(path) &&
          next.charCodeAt(path.length) === 47;
        slots.push({ index: i, name: path, path, colorIndex: hasChildren ? folders++ % PALETTE_SIZE : -1 });
        slotOf[i] = current;
      } else {
        current = -1;
        if (kind === KIND_FILE) {
          if (rootSlot === -1) {
            rootSlot = slots.length;
            slots.push({ index: -1, name: ROOT_FILES_NAME, path: '', colorIndex: -1 });
          }
          slotOf[i] = rootSlot;
        }
      }
    } else if (current !== -1) {
      // The universe lists a folder directly before its subtree, so the last top-level folder owns this entry.
      slotOf[i] = current;
    }
  }
  return { universeRev: universe.rev, slotOf, slots };
}

/** True when the scope and token arrays belong to the given universe. */
export const scopeMatches = (universe: UniverseData | undefined, scope: ScopeData | undefined): scope is ScopeData =>
  !!universe && !!scope && scope.universeRev === universe.rev && scope.flags.length === universe.paths.length;

export const tokensMatch = (universe: UniverseData | undefined, tokens: TokenData | undefined): tokens is TokenData =>
  !!universe && !!tokens && tokens.universeRev === universe.rev && tokens.tokens.length === universe.paths.length;

export interface Totals {
  /** False until a universe and a matching scope are known. */
  ready: boolean;
  /** Files in scope. */
  files: number;
  /** Tokens of the files in scope (exact counts plus estimates). */
  tokens: number;
  /** Bytes of the files in scope. */
  bytes: number;
  /** Files in scope still waiting for a count (all of them while no token data exists). */
  pending: number;
  /** Files in scope whose count is an estimate. */
  estimated: number;
  /** Files in scope whose content Repomix skips (binary, too large, undecodable). */
  skipped: number;
  skippedBinary: number;
  skippedSize: number;
  skippedEncoding: number;
  /** Files in scope that could not be counted. */
  errors: number;
  /** True while the total is not final: pending counts or estimates are included. */
  approximate: boolean;
  /** Files out of scope and their tokens (where counted). */
  outFiles: number;
  outTokens: number;
}

export const EMPTY_TOTALS: Totals = {
  ready: false,
  files: 0,
  tokens: 0,
  bytes: 0,
  pending: 0,
  estimated: 0,
  skipped: 0,
  skippedBinary: 0,
  skippedSize: 0,
  skippedEncoding: 0,
  errors: 0,
  approximate: false,
  outFiles: 0,
  outTokens: 0,
};

export function computeTotals(
  universe: UniverseData | undefined,
  scope: ScopeData | undefined,
  tokens: TokenData | undefined,
): Totals {
  if (!universe || !scopeMatches(universe, scope)) return EMPTY_TOTALS;
  const { kinds, sizes } = universe;
  const { flags } = scope;
  const hasTokens = tokensMatch(universe, tokens);
  const counts = hasTokens ? tokens.tokens : undefined;
  const states = hasTokens ? tokens.states : undefined;
  const t: Totals = { ...EMPTY_TOTALS, ready: true };
  const n = kinds.length;
  for (let i = 0; i < n; i++) {
    if (kinds[i] !== KIND_FILE) continue;
    const inScope = ((flags[i] as number) & EXCLUDE_MASK) === 0;
    const state = states ? (states[i] as number) : T_PENDING;
    const count = counts ? (counts[i] as number) : 0;
    if (!inScope) {
      t.outFiles++;
      if (state === T_EXACT || state === T_ESTIMATE) t.outTokens += count;
      continue;
    }
    t.files++;
    const size = sizes[i] as number;
    if (size > 0) t.bytes += size;
    switch (state) {
      case T_EXACT:
        t.tokens += count;
        break;
      case T_ESTIMATE:
        t.tokens += count;
        t.estimated++;
        break;
      case T_SKIP_BINARY:
        t.skipped++;
        t.skippedBinary++;
        break;
      case T_SKIP_SIZE:
        t.skipped++;
        t.skippedSize++;
        break;
      case T_SKIP_ENCODING:
        t.skipped++;
        t.skippedEncoding++;
        break;
      case T_ERROR:
        t.errors++;
        break;
      default:
        t.pending++;
    }
  }
  t.approximate = t.pending > 0 || t.estimated > 0;
  return t;
}

export interface Weight {
  slot: number;
  name: string;
  path: string;
  colorIndex: number;
  tokens: number;
  files: number;
  /** Share of the tokens in scope (0..1). */
  share: number;
}

/** Tokens in scope per top-level entry, heaviest first. Slots without tokens are left out. */
export function computeWeights(
  index: EntryIndex | undefined,
  universe: UniverseData | undefined,
  scope: ScopeData | undefined,
  tokens: TokenData | undefined,
): Weight[] {
  if (!index || !universe || index.universeRev !== universe.rev || !scopeMatches(universe, scope)) return [];
  if (!tokensMatch(universe, tokens)) return [];
  const { kinds } = universe;
  const { flags } = scope;
  const { tokens: counts, states } = tokens;
  const slotCount = index.slots.length;
  const sums = new Float64Array(slotCount);
  const files = new Uint32Array(slotCount);
  const slotOf = index.slotOf;
  let total = 0;
  const n = kinds.length;
  for (let i = 0; i < n; i++) {
    if (kinds[i] !== KIND_FILE || ((flags[i] as number) & EXCLUDE_MASK) !== 0) continue;
    const slot = slotOf[i] as number;
    if (slot < 0) continue;
    const state = states[i];
    if (state !== T_EXACT && state !== T_ESTIMATE) continue;
    const count = counts[i] as number;
    sums[slot] = (sums[slot] as number) + count;
    files[slot] = (files[slot] as number) + 1;
    total += count;
  }
  const out: Weight[] = [];
  for (let s = 0; s < slotCount; s++) {
    const sum = sums[s] as number;
    if (sum <= 0) continue;
    const slot = index.slots[s] as TopSlot;
    out.push({
      slot: s,
      name: slot.name,
      path: slot.path,
      colorIndex: slot.colorIndex,
      tokens: sum,
      files: files[s] as number,
      share: total > 0 ? sum / total : 0,
    });
  }
  out.sort((a, b) => b.tokens - a.tokens || a.name.localeCompare(b.name));
  return out;
}

export interface StripSegment {
  key: string;
  name: string;
  path?: string;
  colorIndex: number;
  /** True for the merged remainder. */
  other: boolean;
  tokens: number;
  files: number;
  share: number;
  /** Number of top-level entries merged into this segment. */
  members: number;
}

/**
 * Segments for the weight strip: the heaviest entries that are at least `minShare` of the total, up to `max`;
 * everything else merges into one remainder so the strip never shows slivers.
 */
export function stripSegments(weights: readonly Weight[], max = 7, minShare = 0.02): StripSegment[] {
  const out: StripSegment[] = [];
  const single = (w: Weight): StripSegment => ({
    key: `s${w.slot}`,
    name: w.name,
    path: w.path,
    colorIndex: w.colorIndex,
    other: false,
    tokens: w.tokens,
    files: w.files,
    share: w.share,
    members: 1,
  });
  let rest: StripSegment | undefined;
  let lastRest: Weight | undefined;
  for (const w of weights) {
    if (out.length < max && w.share >= minShare) {
      out.push(single(w));
      continue;
    }
    lastRest = w;
    rest ??= {
      key: 'other',
      name: 'Other',
      colorIndex: -2,
      other: true,
      tokens: 0,
      files: 0,
      share: 0,
      members: 0,
    };
    rest.tokens += w.tokens;
    rest.files += w.files;
    rest.share += w.share;
    rest.members++;
  }
  // A remainder of one entry is just that entry.
  if (rest) out.push(rest.members === 1 && lastRest ? single(lastRest) : rest);
  return out;
}

export interface TopFile {
  index: number;
  path: string;
  tokens: number;
}

/** The `n` files in scope with the most tokens, heaviest first. Keeps a small sorted buffer, O(entries * n). */
export function topFiles(
  universe: UniverseData | undefined,
  scope: ScopeData | undefined,
  tokens: TokenData | undefined,
  n: number,
): TopFile[] {
  if (!universe || n <= 0 || !scopeMatches(universe, scope) || !tokensMatch(universe, tokens)) return [];
  const { kinds } = universe;
  const { flags } = scope;
  const { tokens: counts, states } = tokens;
  const idx = new Int32Array(n).fill(-1);
  const val = new Float64Array(n).fill(-1);
  let filled = 0;
  const len = kinds.length;
  for (let i = 0; i < len; i++) {
    if (kinds[i] !== KIND_FILE || ((flags[i] as number) & EXCLUDE_MASK) !== 0) continue;
    const state = states[i];
    if (state !== T_EXACT && state !== T_ESTIMATE) continue;
    const count = counts[i] as number;
    if (filled === n && count <= (val[n - 1] as number)) continue;
    let pos = filled < n ? filled++ : n - 1;
    while (pos > 0 && (val[pos - 1] as number) < count) {
      val[pos] = val[pos - 1] as number;
      idx[pos] = idx[pos - 1] as number;
      pos--;
    }
    val[pos] = count;
    idx[pos] = i;
  }
  const out: TopFile[] = [];
  for (let k = 0; k < filled; k++) {
    const i = idx[k] as number;
    out.push({ index: i, path: universe.paths[i] as string, tokens: val[k] as number });
  }
  return out;
}

/** Universe order: code-unit order with `/` before every other character, so a folder precedes its subtree. */
export function comparePaths(a: string, b: string): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const ca = a.charCodeAt(i);
    const cb = b.charCodeAt(i);
    if (ca !== cb) {
      if (ca === 47) return -1;
      if (cb === 47) return 1;
      return ca - cb;
    }
  }
  return a.length - b.length;
}

/** Index of a path in the universe, or -1. */
export function indexOfPath(universe: UniverseData | undefined, path: string): number {
  if (!universe) return -1;
  const { paths } = universe;
  let lo = 0;
  let hi = paths.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const c = comparePaths(paths[mid] as string, path);
    if (c === 0) return mid;
    if (c < 0) lo = mid + 1;
    else hi = mid - 1;
  }
  // Fall back to a scan in case the producer sorted slightly differently.
  return paths.indexOf(path);
}

/** Budget usage for the caption and the strip. */
export interface BudgetUse {
  limit: number;
  /** tokens / limit. */
  ratio: number;
  over: number;
  level: 'ok' | 'warn' | 'over';
}

export function budgetUse(tokens: number, limit: number, warnAt: number): BudgetUse | undefined {
  if (!(limit > 0)) return undefined;
  const ratio = tokens / limit;
  return {
    limit,
    ratio,
    over: Math.max(0, tokens - limit),
    level: tokens > limit ? 'over' : ratio >= warnAt ? 'warn' : 'ok',
  };
}
