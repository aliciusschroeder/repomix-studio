// The files tree of the Scope Editor, computed over the universe arrays.
//
// Three layers, each recomputed only when its inputs change:
//   structure  (per universe)       parent, depth, subtree end, children in display order, lower-case names
//   aggregates (per scope / tokens)  files and tokens in scope per folder, tri-state, pending flags
//   flatten    (per UI change)       the visible rows for the expanded folders, filter, view, rule focus and sort
//
// Everything is typed arrays and index arithmetic; nothing allocates per entry in the aggregate and flatten
// passes, so a 40,000-entry universe stays well under a frame.
import { bitGet } from '../../shared/bits';
import {
  type Bits,
  EXCLUDE_MASK,
  KIND_DIR,
  KIND_FILE,
  R_UNSCANNED,
  type ScopeData,
  T_ESTIMATE,
  T_EXACT,
  T_PENDING,
  type TokenData,
  type UniverseData,
} from '../../shared/model';
import { scopeMatches, tokensMatch } from './derive';

// ── Structure ────────────────────────────────────────────────────────────────────────────

export interface TreeStructure {
  universeRev: number;
  /** Number of entries; slot `n` in the per-folder arrays stands for the root folder. */
  n: number;
  /** Parent entry, -1 for top-level entries. */
  parent: Int32Array;
  depth: Uint16Array;
  /** Exclusive end of the entry's subtree (the universe lists a folder directly before its subtree). */
  end: Int32Array;
  /** Children of entry i (or of the root at i = n) are `children[childStart[i] .. childStart[i + 1]]`. */
  childStart: Int32Array;
  /** Children in name order: folders first, then files, case-insensitive. */
  children: Int32Array;
  /** Position of each entry among its siblings in name order (a tie-breaker for other orders). */
  nameRank: Int32Array;
  /** Lower-case base names, for the filter and type-ahead. */
  lowerNames: string[];
  /** Offset of the base name in each path. */
  nameStart: Int32Array;
  kinds: Uint8Array;
  paths: readonly string[];
  maxDepth: number;
  /** Lower-case paths, built on first use (filters that contain a `/`). */
  lowerPaths?: string[];
}

const SLASH = 47;

/** True when `path` lies inside folder `dir`. */
const isInside = (path: string, dir: string) =>
  path.length > dir.length && path.charCodeAt(dir.length) === SLASH && path.startsWith(dir);

export function buildStructure(universe: UniverseData): TreeStructure {
  const { paths, kinds } = universe;
  const n = paths.length;
  const parent = new Int32Array(n);
  const depth = new Uint16Array(n);
  const end = new Int32Array(n);
  const nameStart = new Int32Array(n);
  // oxlint-disable-next-line unicorn/no-new-array -- pre-sized on purpose, filled by index below
  const lowerNames: string[] = new Array(n);
  const stack = new Int32Array(Math.max(1, n));
  let top = 0;
  let maxDepth = 0;
  const counts = new Int32Array(n + 2);
  for (let i = 0; i < n; i++) {
    const p = paths[i] as string;
    while (top > 0) {
      const d = stack[top - 1] as number;
      if (isInside(p, paths[d] as string)) break;
      end[d] = i;
      top--;
    }
    const par = top > 0 ? (stack[top - 1] as number) : -1;
    parent[i] = par;
    depth[i] = top;
    if (top > maxDepth) maxDepth = top;
    const slash = p.lastIndexOf('/');
    nameStart[i] = slash + 1;
    lowerNames[i] = p.slice(slash + 1).toLowerCase();
    counts[(par < 0 ? n : par) + 1] = (counts[(par < 0 ? n : par) + 1] as number) + 1;
    if (kinds[i] === KIND_DIR) stack[top++] = i;
    else end[i] = i + 1;
  }
  while (top > 0) end[stack[--top] as number] = n;

  const childStart = new Int32Array(n + 2);
  for (let i = 1; i < n + 2; i++) childStart[i] = (childStart[i - 1] as number) + (counts[i] as number);
  const fill = childStart.slice(0, n + 1);
  const children = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    const par = parent[i] as number;
    const slot = par < 0 ? n : par;
    children[fill[slot] as number] = i;
    fill[slot] = (fill[slot] as number) + 1;
  }
  const byName = (a: number, b: number) => {
    const da = kinds[a] === KIND_DIR ? 0 : 1;
    const db = kinds[b] === KIND_DIR ? 0 : 1;
    if (da !== db) return da - db;
    const la = lowerNames[a] as string;
    const lb = lowerNames[b] as string;
    if (la !== lb) return la < lb ? -1 : 1;
    return a - b;
  };
  for (let slot = 0; slot <= n; slot++) {
    const s = childStart[slot] as number;
    const e = childStart[slot + 1] as number;
    if (e - s > 1) children.subarray(s, e).sort(byName);
  }
  const nameRank = new Int32Array(n);
  for (let slot = 0; slot <= n; slot++) {
    const s = childStart[slot] as number;
    const e = childStart[slot + 1] as number;
    for (let k = s; k < e; k++) nameRank[children[k] as number] = k - s;
  }
  return {
    universeRev: universe.rev,
    n,
    parent,
    depth,
    end,
    childStart,
    children,
    nameRank,
    lowerNames,
    nameStart,
    kinds,
    paths,
    maxDepth,
  };
}

export const childCount = (s: TreeStructure, i: number): number =>
  (s.childStart[i + 1] as number) - (s.childStart[i] as number);

/** Ancestors of entry i, outermost first. */
export function ancestorsOf(s: TreeStructure, i: number): number[] {
  const out: number[] = [];
  for (let p = s.parent[i] as number; p >= 0; p = s.parent[p] as number) out.push(p);
  return out.reverse();
}

export const nameOf = (s: TreeStructure, i: number): string => (s.paths[i] as string).slice(s.nameStart[i]);

/** Folder part of a path (without the trailing slash), '' for top-level entries. */
export const folderOf = (s: TreeStructure, i: number): string => {
  const start = s.nameStart[i] as number;
  return start > 0 ? (s.paths[i] as string).slice(0, start - 1) : '';
};

// ── Aggregates ───────────────────────────────────────────────────────────────────────────

export const TRI_NONE = 0;
export const TRI_SOME = 1;
export const TRI_ALL = 2;

/** Bits of `TreeAggregates.pending`. */
export const AGG_PENDING = 1;
export const AGG_ESTIMATE = 2;

export interface TreeAggregates {
  structure: TreeStructure;
  scopeRev: number;
  tokensRev: number;
  /** Per entry, plus the root at slot n. Files count themselves. */
  inFiles: Uint32Array;
  allFiles: Uint32Array;
  inTokens: Float64Array;
  allTokens: Float64Array;
  /** Largest `inTokens` among the children of a folder (slot n: the root). */
  maxChildIn: Float64Array;
  /** TRI_* per entry. */
  tri: Uint8Array;
  /** AGG_* bits for files in scope in the subtree. */
  pending: Uint8Array;
  /** Children ordered by tokens, built per folder on demand. */
  tokenOrder: Map<number, Int32Array>;
}

/**
 * One reverse pass: every entry is complete before its parent is visited, because a folder precedes its
 * subtree in the universe. Returns undefined while scope data for this universe is missing.
 */
export function computeAggregates(
  structure: TreeStructure,
  universe: UniverseData,
  scope: ScopeData | undefined,
  tokens: TokenData | undefined,
): TreeAggregates | undefined {
  if (!scopeMatches(universe, scope) || structure.universeRev !== universe.rev) return undefined;
  const { n, parent, kinds } = structure;
  const flags = scope.flags;
  const hasTokens = tokensMatch(universe, tokens);
  const counts = hasTokens ? tokens.tokens : undefined;
  const states = hasTokens ? tokens.states : undefined;
  const inFiles = new Uint32Array(n + 1);
  const allFiles = new Uint32Array(n + 1);
  const inTokens = new Float64Array(n + 1);
  const allTokens = new Float64Array(n + 1);
  const maxChildIn = new Float64Array(n + 1);
  const tri = new Uint8Array(n + 1);
  const pending = new Uint8Array(n + 1);
  for (let i = n - 1; i >= 0; i--) {
    const kind = kinds[i];
    const excluded = ((flags[i] as number) & EXCLUDE_MASK) !== 0;
    if (kind === KIND_FILE) {
      const state = states ? (states[i] as number) : T_PENDING;
      const count = counts && (state === T_EXACT || state === T_ESTIMATE) ? (counts[i] as number) : 0;
      allFiles[i] = 1;
      allTokens[i] = count;
      if (!excluded) {
        inFiles[i] = 1;
        inTokens[i] = count;
        if (state === T_PENDING) pending[i] = AGG_PENDING;
        else if (state === T_ESTIMATE) pending[i] = AGG_ESTIMATE;
        tri[i] = TRI_ALL;
      }
    } else if (kind === KIND_DIR) {
      const all = allFiles[i] as number;
      const inside = inFiles[i] as number;
      // A folder without files is "in" only when it is truly empty and not excluded itself; one that holds
      // nothing but links or unread folders contributes nothing, so it reads as out.
      tri[i] =
        all === 0
          ? excluded || (structure.end[i] as number) > i + 1
            ? TRI_NONE
            : TRI_ALL
          : inside === 0
            ? TRI_NONE
            : inside === all
              ? TRI_ALL
              : TRI_SOME;
    }
    const par = parent[i] as number;
    const slot = par < 0 ? n : par;
    inFiles[slot] = (inFiles[slot] as number) + (inFiles[i] as number);
    allFiles[slot] = (allFiles[slot] as number) + (allFiles[i] as number);
    inTokens[slot] = (inTokens[slot] as number) + (inTokens[i] as number);
    allTokens[slot] = (allTokens[slot] as number) + (allTokens[i] as number);
    pending[slot] = (pending[slot] as number) | (pending[i] as number);
    if ((inTokens[i] as number) > (maxChildIn[slot] as number)) maxChildIn[slot] = inTokens[i] as number;
  }
  const rootIn = inFiles[n] as number;
  const rootAll = allFiles[n] as number;
  tri[n] = rootAll === 0 || rootIn === rootAll ? TRI_ALL : rootIn === 0 ? TRI_NONE : TRI_SOME;
  return {
    structure,
    scopeRev: scope.rev,
    tokensRev: hasTokens ? tokens.rev : -1,
    inFiles,
    allFiles,
    inTokens,
    allTokens,
    maxChildIn,
    tri,
    pending,
    tokenOrder: new Map(),
  };
}

/** Children of a folder (slot n = root) in the requested order. */
export function orderedChildren(agg: TreeAggregates, slot: number, sort: TreeSort): Int32Array {
  const s = agg.structure;
  const list = s.children.subarray(s.childStart[slot] as number, s.childStart[slot + 1] as number);
  if (sort === 'name' || list.length < 2) return list;
  let cached = agg.tokenOrder.get(slot);
  if (!cached) {
    const { inTokens, allTokens } = agg;
    const rank = s.nameRank;
    cached = list.slice();
    // Ties keep name order, so files without counts stay where they were.
    cached.sort(
      (a, b) =>
        (inTokens[b] as number) - (inTokens[a] as number) ||
        (allTokens[b] as number) - (allTokens[a] as number) ||
        (rank[a] as number) - (rank[b] as number),
    );
    agg.tokenOrder.set(slot, cached);
  }
  return cached;
}

// ── Flatten ──────────────────────────────────────────────────────────────────────────────

export type TreeView = 'all' | 'in' | 'out' | 'changed';
export type TreeSort = 'name' | 'tokens';

export interface FlattenOptions {
  /** 1 for folders the user expanded. */
  expanded: Uint8Array;
  /** 1 for folders the user collapsed while the tree is narrowed (they would open automatically otherwise). */
  collapsed?: Uint8Array;
  filter?: string;
  view?: TreeView;
  /** For the `changed` view. */
  changed?: (index: number) => boolean;
  /** Only entries in this set (a rule's `match`). */
  focus?: Bits;
  sort?: TreeSort;
}

export interface FlatRows {
  /** Entry index per visible row. */
  rows: Int32Array;
  length: number;
  /** 1-based position among the visible siblings and their number (aria-posinset / aria-setsize). */
  pos: Int32Array;
  size: Int32Array;
  /** Per row: 1 when the row can be expanded, 2 when it is expanded. */
  open: Uint8Array;
  /** True when a filter, view or rule focus narrows the tree. */
  narrowed: boolean;
  /** Entries that satisfy the narrowing on their own (not just as ancestors). */
  matches: number;
}

export const ROW_LEAF = 0;
export const ROW_CLOSED = 1;
export const ROW_OPEN = 2;

function lowerPaths(s: TreeStructure): string[] {
  if (!s.lowerPaths) s.lowerPaths = s.paths.map((p) => p.toLowerCase());
  return s.lowerPaths;
}

export function flatten(agg: TreeAggregates, scope: ScopeData, opts: FlattenOptions): FlatRows {
  const s = agg.structure;
  const { n, parent, kinds } = s;
  const flags = scope.flags;
  const sort = opts.sort ?? 'name';
  const view = opts.view ?? 'all';
  const query = (opts.filter ?? '').trim().toLowerCase();
  const focus = opts.focus;
  const narrowed = query !== '' || view !== 'all' || !!focus;
  const expanded = opts.expanded;
  const collapsed = opts.collapsed;

  // Narrowing: which entries stay visible, and which folders open by themselves to show a match.
  let keep: Uint8Array | undefined;
  let openBelow: Uint8Array | undefined;
  let keptChildren: Int32Array | undefined;
  let matches = 0;
  if (narrowed) {
    keep = new Uint8Array(n + 1);
    openBelow = new Uint8Array(n + 1);
    keptChildren = new Int32Array(n + 1);
    const textOk = query ? new Uint8Array(n) : undefined;
    const names = query.includes('/') ? lowerPaths(s) : s.lowerNames;
    const changed = opts.changed;
    const direct = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      let nameHit = true;
      if (textOk) {
        nameHit = (names[i] as string).includes(query);
        const par = parent[i] as number;
        textOk[i] = nameHit || (par >= 0 && textOk[par] === 1) ? 1 : 0;
        if (!textOk[i]) continue;
      }
      if (focus && !bitGet(focus, i)) continue;
      const kind = kinds[i];
      const f = flags[i] as number;
      let viewOk: boolean;
      switch (view) {
        case 'in':
          viewOk = kind === KIND_FILE && (f & EXCLUDE_MASK) === 0;
          break;
        case 'out':
          viewOk = (f & EXCLUDE_MASK) !== 0 && (kind !== KIND_DIR || (f & R_UNSCANNED) !== 0 || parentIn(i));
          break;
        case 'changed':
          viewOk = kind === KIND_FILE && !!changed && changed(i);
          break;
        default:
          viewOk = true;
      }
      if (!viewOk) continue;
      keep[i] = 1;
      if (nameHit) {
        direct[i] = 1;
        matches++;
      }
    }
    // Propagate upwards: a kept entry keeps its ancestors; a direct match opens the folders above it.
    for (let i = n - 1; i >= 0; i--) {
      if (!keep[i]) continue;
      const par = parent[i] as number;
      const slot = par < 0 ? n : par;
      keep[slot] = 1;
      keptChildren[slot] = (keptChildren[slot] as number) + 1;
      if (direct[i] || openBelow[i]) openBelow[slot] = 1;
    }
  }

  function parentIn(i: number): boolean {
    // In the out-of-scope view, a folder is listed on its own only where the exclusion starts.
    const par = parent[i] as number;
    return par < 0 || ((flags[par] as number) & EXCLUDE_MASK) === 0;
  }

  const isOpen = (i: number): boolean => {
    if (kinds[i] !== KIND_DIR) return false;
    if (narrowed) {
      if (!(keptChildren as Int32Array)[i]) return false;
      if (expanded[i]) return true;
      return (openBelow as Uint8Array)[i] === 1 && !collapsed?.[i];
    }
    return expanded[i] === 1 && childCount(s, i) > 0;
  };
  const canOpen = (i: number): boolean =>
    kinds[i] === KIND_DIR && (narrowed ? (keptChildren as Int32Array)[i] !== 0 : childCount(s, i) > 0);

  const rows = new Int32Array(n);
  const pos = new Int32Array(n);
  const size = new Int32Array(n);
  const open = new Uint8Array(n);
  let length = 0;

  // Iterative depth-first walk; one frame per open folder: its child list and a cursor.
  const depthCap = s.maxDepth + 2;
  // oxlint-disable-next-line unicorn/no-new-array -- pre-sized on purpose, filled by index below
  const lists: Int32Array[] = new Array(depthCap);
  const cursor = new Int32Array(depthCap);
  const seen = new Int32Array(depthCap);
  const total = new Int32Array(depthCap);
  let sp = 0;
  const push = (slot: number) => {
    lists[sp] = orderedChildren(agg, slot, sort);
    cursor[sp] = 0;
    seen[sp] = 0;
    total[sp] = narrowed ? ((keptChildren as Int32Array)[slot] as number) : (lists[sp] as Int32Array).length;
    sp++;
  };
  if (!narrowed || (keep as Uint8Array)[n]) push(n);
  while (sp > 0) {
    const frame = sp - 1;
    const list = lists[frame] as Int32Array;
    const c = cursor[frame] as number;
    if (c >= list.length) {
      sp--;
      continue;
    }
    cursor[frame] = c + 1;
    const i = list[c] as number;
    if (narrowed && !(keep as Uint8Array)[i]) continue;
    seen[frame] = (seen[frame] as number) + 1;
    rows[length] = i;
    pos[length] = seen[frame] as number;
    size[length] = total[frame] as number;
    const opened = isOpen(i);
    open[length] = opened ? ROW_OPEN : canOpen(i) ? ROW_CLOSED : ROW_LEAF;
    length++;
    if (opened) push(i);
  }
  return { rows, length, pos, size, open, narrowed, matches };
}

/** A mask with every folder that has children set, for "Expand all". */
export function allFolders(s: TreeStructure): Uint8Array {
  const mask = new Uint8Array(s.n);
  for (let i = 0; i < s.n; i++) if (s.kinds[i] === KIND_DIR && childCount(s, i) > 0) mask[i] = 1;
  return mask;
}

/** Converts remembered folder paths to a mask over this universe. */
export function maskOf(s: TreeStructure, paths: Iterable<string>, indexOf: (path: string) => number): Uint8Array {
  const mask = new Uint8Array(s.n);
  for (const p of paths) {
    const i = indexOf(p);
    if (i >= 0) mask[i] = 1;
  }
  return mask;
}

/** Entries whose tri-state differs between two aggregate passes over the same universe. */
export function changedEntries(before: TreeAggregates | undefined, after: TreeAggregates): Uint8Array | undefined {
  if (!before || before.structure !== after.structure) return undefined;
  const { n } = after.structure;
  let mask: Uint8Array | undefined;
  for (let i = 0; i < n; i++) {
    if (before.tri[i] !== after.tri[i]) {
      mask ??= new Uint8Array(n);
      mask[i] = 1;
    }
  }
  return mask;
}
