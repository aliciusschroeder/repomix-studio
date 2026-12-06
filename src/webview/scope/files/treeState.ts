// State of the files column: the tree model signals and the user's choices (expanded folders, filter, view,
// sort), persisted in `ui.editor` so they survive the tab being hidden.
import { computed, type ReadonlySignal, type Signal, signal } from '@preact/signals';
import type { Bits, ScopeData } from '../../../shared/model';
import { getBaseline } from '../../state/baseline';
import { indexOfPath, scopeMatches } from '../../state/derive';
import type { Store } from '../../state/store';
import {
  allFolders,
  buildStructure,
  computeAggregates,
  type FlatRows,
  flatten,
  type TreeAggregates,
  type TreeSort,
  type TreeStructure,
  type TreeView,
} from '../../state/treeModel';
import { focusedRule } from '../contracts';

export type FilesMode = 'tree' | 'map';

export interface TreeState {
  structure: ReadonlySignal<TreeStructure | undefined>;
  aggregates: ReadonlySignal<TreeAggregates | undefined>;
  flat: ReadonlySignal<FlatRows | undefined>;
  /** Folders opened by the user, by path (kept across universes). */
  expanded: Signal<ReadonlySet<string>>;
  /** Folders the user closed while the tree is narrowed (they would open by themselves otherwise). */
  collapsed: Signal<ReadonlySet<string>>;
  filter: Signal<string>;
  view: Signal<TreeView>;
  sort: Signal<TreeSort>;
  mode: Signal<FilesMode>;
  zoom: Signal<string>;
  /** Path of the active (focused) row. */
  active: Signal<string | undefined>;
  /** Asks the list to scroll to a path. */
  scrollTo: Signal<{ path: string; seq: number; align: 'nearest' | 'center' } | undefined>;
  /** Entries whose state changed with the last scope update, for the one-time pulse. */
  pulse: Signal<{ mask: Uint8Array; seq: number } | undefined>;
  focusSet: ReadonlySignal<Bits | undefined>;
  persist(): void;
  setExpanded(path: string, open: boolean): void;
  expandAll(): void;
  collapseAll(): void;
  /** Opens the folders above `path` and asks the list to scroll there. */
  reveal(path: string, align?: 'nearest' | 'center'): number;
}

const states = new WeakMap<Store, TreeState>();

function samePaths(a: readonly string[], b: readonly string[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
/** Remembering every folder after Expand all would bloat the persisted state. */
const PERSIST_LIMIT = 2000;

const str = (v: unknown, fallback: string) => (typeof v === 'string' ? v : fallback);
const VIEWS: readonly TreeView[] = ['all', 'in', 'out', 'changed'];

export function setEditorUi(store: Store, patch: Record<string, unknown>): void {
  store.setUi({ editor: { ...store.ui.peek().editor, ...patch } });
}

export function getTreeState(store: Store): TreeState {
  const existing = states.get(store);
  if (existing) return existing;
  const saved = store.ui.peek().editor;
  const expanded = signal<ReadonlySet<string>>(
    new Set(Array.isArray(saved.expanded) ? saved.expanded.filter((p): p is string => typeof p === 'string') : []),
  );
  const collapsed = signal<ReadonlySet<string>>(new Set());
  const filter = signal(str(saved.filter, ''));
  const savedView = str(saved.view, 'all') as TreeView;
  const view = signal<TreeView>(VIEWS.includes(savedView) ? savedView : 'all');
  const sort = signal<TreeSort>(saved.sort === 'tokens' ? 'tokens' : 'name');
  const mode = signal<FilesMode>(saved.mode === 'map' ? 'map' : 'tree');
  const zoom = signal(str(saved.zoom, ''));
  const active = signal<string | undefined>(typeof saved.active === 'string' ? saved.active : undefined);
  const scrollTo = signal<TreeState['scrollTo']['value']>(undefined);
  const pulse = signal<TreeState['pulse']['value']>(undefined);
  let seq = 0;

  // A rescan usually lists the same paths again. Until the matching scope arrives, the tree keeps showing the
  // last complete state instead of flashing "Evaluating".
  let lastStructure: TreeStructure | undefined;
  let lastAggregates: TreeAggregates | undefined;
  let lastScope: ScopeData | undefined;
  const structure = computed(() => {
    const u = store.universe.value;
    if (!u) return undefined;
    const prev = lastStructure;
    if (prev && samePaths(prev.paths, u.paths)) {
      lastStructure = prev.universeRev === u.rev ? prev : { ...prev, universeRev: u.rev };
      return lastStructure;
    }
    lastStructure = buildStructure(u);
    return lastStructure;
  });
  const aggregates = computed(() => {
    const s = structure.value;
    const u = store.universe.value;
    if (!s || !u) return undefined;
    const scope = store.scope.value;
    const next = computeAggregates(s, u, scope, store.tokens.value);
    if (next) {
      lastAggregates = next;
      lastScope = scope;
      return next;
    }
    return lastAggregates && lastAggregates.structure.n === s.n ? lastAggregates : undefined;
  });
  const focusSet = computed(() => {
    const id = focusedRule.value;
    return id ? store.scope.value?.rules[id]?.match : undefined;
  });
  const masks = computed(() => {
    const s = structure.value;
    const u = store.universe.value;
    if (!s || !u) return undefined;
    const toMask = (set: ReadonlySet<string>) => {
      const mask = new Uint8Array(s.n);
      for (const p of set) {
        const i = indexOfPath(u, p);
        if (i >= 0) mask[i] = 1;
      }
      return mask;
    };
    return { expanded: toMask(expanded.value), collapsed: toMask(collapsed.value) };
  });
  const baseline = getBaseline(store);
  const flat = computed(() => {
    const agg = aggregates.value;
    const m = masks.value;
    const scope = store.scope.value;
    const current = scopeMatches(store.universe.value, scope) ? scope : agg === lastAggregates ? lastScope : undefined;
    if (!agg || !m || !current) return undefined;
    const v = view.value;
    // The changed view depends on the baseline, which signals through its delta.
    // oxlint-disable-next-line typescript/no-meaningless-void-operator -- reading the signal subscribes to it
    if (v === 'changed') void baseline.delta.value;
    return flatten(agg, current, {
      expanded: m.expanded,
      collapsed: m.collapsed,
      filter: filter.value,
      view: v,
      changed: (i) => baseline.changed(i),
      focus: focusSet.value,
      sort: sort.value,
    });
  });

  const persist = () => {
    const list = [...expanded.peek()];
    setEditorUi(store, {
      expanded: list.length > PERSIST_LIMIT ? list.slice(0, PERSIST_LIMIT) : list,
      filter: filter.peek(),
      view: view.peek(),
      sort: sort.peek(),
      mode: mode.peek(),
      zoom: zoom.peek(),
      active: active.peek(),
    });
  };

  const state: TreeState = {
    structure,
    aggregates,
    flat,
    expanded,
    collapsed,
    filter,
    view,
    sort,
    mode,
    zoom,
    active,
    scrollTo,
    pulse,
    focusSet,
    persist,
    setExpanded(path, open) {
      const narrowed = !!flat.peek()?.narrowed;
      const next = new Set(expanded.peek());
      const closed = new Set(collapsed.peek());
      if (open) {
        next.add(path);
        closed.delete(path);
      } else {
        next.delete(path);
        if (narrowed) closed.add(path);
      }
      expanded.value = next;
      collapsed.value = closed;
      persist();
    },
    expandAll() {
      const s = structure.peek();
      if (!s) return;
      const mask = allFolders(s);
      const next = new Set<string>();
      for (let i = 0; i < s.n; i++) if (mask[i]) next.add(s.paths[i] as string);
      expanded.value = next;
      collapsed.value = new Set();
      persist();
    },
    collapseAll() {
      expanded.value = new Set();
      const s = structure.peek();
      if (flat.peek()?.narrowed && s) {
        const all = allFolders(s);
        const closed = new Set<string>();
        for (let i = 0; i < s.n; i++) if (all[i]) closed.add(s.paths[i] as string);
        collapsed.value = closed;
      } else collapsed.value = new Set();
      persist();
    },
    reveal(path, align = 'center') {
      const u = store.universe.peek();
      const s = structure.peek();
      if (!u || !s) return -1;
      // A path inside a folder the scan never read is shown at its nearest known ancestor.
      let target = path;
      let i = indexOfPath(u, target);
      while (i < 0 && target.includes('/')) {
        target = target.slice(0, target.lastIndexOf('/'));
        i = indexOfPath(u, target);
      }
      if (i < 0) return -1;
      const next = new Set(expanded.peek());
      const closed = new Set(collapsed.peek());
      for (let p = s.parent[i] as number; p >= 0; p = s.parent[p] as number) {
        next.add(s.paths[p] as string);
        closed.delete(s.paths[p] as string);
      }
      expanded.value = next;
      collapsed.value = closed;
      // A filter or view that hides the target would make the reveal look broken.
      const f = flat.peek();
      if (f) {
        let visible = false;
        for (let k = 0; k < f.length; k++)
          if (f.rows[k] === i) {
            visible = true;
            break;
          }
        if (!visible) {
          filter.value = '';
          view.value = 'all';
          focusedRule.value = undefined;
        }
      }
      active.value = target;
      scrollTo.value = { path: target, seq: ++seq, align };
      persist();
      return i;
    },
  };
  states.set(store, state);
  return state;
}
