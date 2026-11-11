// The webview's single source of truth: what the host sent, what the user is doing, and derived numbers.
import { batch, computed, type ReadonlySignal, type Signal, signal } from '@preact/signals';
import { cloneConfig, deleteAt, getAt, setAt } from '../../shared/configOps';
import type {
  ExplainResult,
  FileLevel,
  RepomixConfig,
  RuleList,
  RuleSets,
  ScopeData,
  StudioState,
  TokenData,
  UniverseData,
} from '../../shared/model';
import type {
  HostToWeb,
  Toast,
  ViewKind,
  WebToHost,
  WireScope,
  WireSets,
  WireTokens,
  WireUniverse,
} from '../../shared/protocol';
import {
  buildIndex,
  computeTotals,
  computeWeights,
  type EntryIndex,
  type StripSegment,
  stripSegments,
  type Totals,
  type Weight,
} from './derive';

/** The part of `acquireVsCodeApi()` the UI uses. The harness and the tests provide their own. */
export interface HostApi {
  postMessage(message: unknown): void;
  getState(): unknown;
  setState(state: unknown): void;
}

/** UI-only state, persisted with `vscode.setState` so it survives the view being hidden. */
export interface UiState {
  /** Open sidebar sections. */
  open: string[];
  /** Sections whose advanced settings were unfolded with `Show n more`. */
  more: string[];
  filterOpen: boolean;
  filter: string;
  changedOnly: boolean;
  /** Free space for the scope editor (sort, expanded folders, baseline...). */
  editor: Record<string, unknown>;
}

export const DEFAULT_UI: UiState = {
  open: ['scope'],
  more: [],
  filterOpen: false,
  filter: '',
  changedOnly: false,
  editor: {},
};

/** A `reveal` request from the host; `seq` changes on every request so repeated reveals are noticed. */
export interface RevealRequest {
  seq: number;
  path?: string;
  ruleId?: string;
  section?: string;
  explain?: boolean;
}

export interface PreviewResult {
  universeRev: number;
  sets?: RuleSets;
  error?: string;
}

// ── Wire wrapping ──────────────────────────────────────────────────────────────────────────

type Buf = ArrayBuffer | ArrayBufferView;
type ViewCtor<T> = { new (buffer: ArrayBuffer, byteOffset?: number, length?: number): T; BYTES_PER_ELEMENT: number };

/** Wraps a transferred buffer without copying; copies only when a view is misaligned for the element size. */
function wrap<T>(Ctor: ViewCtor<T>, data: Buf): T {
  if (ArrayBuffer.isView(data)) {
    const size = Ctor.BYTES_PER_ELEMENT;
    if (data.byteOffset % size === 0 && data.buffer instanceof ArrayBuffer) {
      return new Ctor(data.buffer, data.byteOffset, data.byteLength / size);
    }
    const copy = new Uint8Array(data.byteLength);
    copy.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
    return new Ctor(copy.buffer);
  }
  return new Ctor(data as ArrayBuffer);
}

export const wrapSets = (w: WireSets): RuleSets => {
  // `frontier` is not part of WireSets yet; keep it when a sender includes it (the harness capture does).
  const frontier = (w as WireSets & { frontier?: unknown }).frontier;
  return {
    match: wrap(Uint8Array, w.match),
    effect: wrap(Uint8Array, w.effect),
    ...(Array.isArray(frontier) ? { frontier: frontier.filter((f): f is string => typeof f === 'string') } : {}),
  };
};

export const wrapUniverse = (w: WireUniverse): UniverseData => ({
  rev: w.rev,
  root: w.root,
  paths: w.paths,
  kinds: wrap(Uint8Array, w.kinds),
  sizes: wrap(Float64Array, w.sizes),
  truncated: w.truncated,
});

export const wrapScope = (w: WireScope): ScopeData => {
  const rules: Record<string, RuleSets> = {};
  for (const [id, sets] of Object.entries(w.rules)) rules[id] = wrapSets(sets);
  const sources: ScopeData['sources'] = {};
  for (const [id, sets] of Object.entries(w.sources))
    if (sets) sources[id as keyof ScopeData['sources']] = wrapSets(sets);
  return {
    universeRev: w.universeRev,
    rev: w.rev,
    flags: wrap(Uint16Array, w.flags),
    levels: wrap(Uint8Array, w.levels),
    rules,
    sources,
  };
};

export const wrapTokens = (w: WireTokens): TokenData => ({
  universeRev: w.universeRev,
  rev: w.rev,
  tokens: wrap(Uint32Array, w.tokens),
  states: wrap(Uint8Array, w.states),
});

// ── Store ──────────────────────────────────────────────────────────────────────────────────

export interface Store {
  readonly view: ViewKind;
  readonly state: Signal<StudioState | undefined>;
  readonly universe: Signal<UniverseData | undefined>;
  readonly scope: Signal<ScopeData | undefined>;
  readonly tokens: Signal<TokenData | undefined>;
  readonly toasts: Signal<Toast[]>;
  readonly ui: Signal<UiState>;
  readonly reveal: Signal<RevealRequest | undefined>;
  /**
   * An explanation answering a `tree.toggle` whose promise had already resolved (a `state` or `scope` from
   * another change arrived first). The scope views show it like any other explanation.
   */
  readonly lateExplain: Signal<ExplainResult | undefined>;
  /** Config with not-yet-confirmed edits applied, so controls respond before the host answers. */
  readonly config: ReadonlySignal<RepomixConfig>;
  /** True when motion is allowed (`prefs.animations` and no reduced-motion preference). */
  readonly animate: ReadonlySignal<boolean>;
  readonly index: ReadonlySignal<EntryIndex | undefined>;
  readonly totals: ReadonlySignal<Totals>;
  readonly weights: ReadonlySignal<Weight[]>;
  readonly segments: ReadonlySignal<StripSegment[]>;

  post(message: WebToHost): void;
  /** Posts `set` and shows the new value at once. `undefined` resets the key to Repomix's default. */
  set(path: string, value: unknown): void;
  handle(message: HostToWeb): void;
  setUi(patch: Partial<UiState>): void;
  toggleSection(id: string, open?: boolean): void;
  explain(path: string): Promise<ExplainResult>;
  /** Latest-wins: an older pending preview resolves with `undefined` once a newer one is requested. */
  preview(list: RuleList, pattern: string, replaceId?: string): Promise<PreviewResult | undefined>;
  /** Resolves with an explanation when the host needs a choice, or `undefined` when it applied the change. */
  treeToggle(path: string, isDir: boolean, include: boolean): Promise<ExplainResult | undefined>;
  setLevel(path: string, isDir: boolean, level: FileLevel): void;
  dismissToast(id: number): void;
  undoToast(id: number): void;
  /** Listens for host messages on `target` and posts `ready`. Returns a disposer. */
  connect(target?: Window): () => void;
}

export interface StoreOptions {
  /** Milliseconds a toast stays (0 keeps toasts until dismissed). */
  toastMs?: number;
  /** Reduced motion as reported by the environment. */
  reducedMotion?: () => boolean;
}

const readUi = (raw: unknown): UiState => {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_UI };
  const r = raw as Partial<UiState>;
  return {
    open: Array.isArray(r.open) ? r.open.filter((x) => typeof x === 'string') : DEFAULT_UI.open,
    more: Array.isArray(r.more) ? r.more.filter((x) => typeof x === 'string') : [],
    filterOpen: r.filterOpen === true,
    filter: typeof r.filter === 'string' ? r.filter : '',
    changedOnly: r.changedOnly === true,
    editor: r.editor && typeof r.editor === 'object' ? r.editor : {},
  };
};

export function createStore(view: ViewKind, api: HostApi, options: StoreOptions = {}): Store {
  const toastMs = options.toastMs ?? 6000;
  const reducedMotion =
    options.reducedMotion ??
    (() => typeof document !== 'undefined' && document.body.classList.contains('vscode-reduce-motion'));

  const state = signal<StudioState | undefined>(undefined);
  const universe = signal<UniverseData | undefined>(undefined);
  const scope = signal<ScopeData | undefined>(undefined);
  const tokens = signal<TokenData | undefined>(undefined);
  const toasts = signal<Toast[]>([]);
  const ui = signal<UiState>(readUi(api.getState()));
  const reveal = signal<RevealRequest | undefined>(undefined);
  const lateExplain = signal<ExplainResult | undefined>(undefined);
  /** Recent `tree.toggle` request ids, to recognise an explanation that arrives after the toggle resolved. */
  const toggleIds = new Set<number>();
  /** Edits sent with `set` that the host has not confirmed with a new `state` yet. */
  const overlay = signal<ReadonlyMap<string, unknown>>(new Map());

  const config = computed<RepomixConfig>(() => {
    const base = state.value?.config ?? {};
    const edits = overlay.value;
    if (edits.size === 0) return base;
    const next = cloneConfig(base) as Record<string, unknown>;
    for (const [path, value] of edits) {
      if (value === undefined) deleteAt(next, path);
      else setAt(next, path, cloneConfig(value));
    }
    return next as RepomixConfig;
  });

  const animate = computed(() => (state.value?.prefs.animations ?? true) && !reducedMotion());
  // Each derived signal reads only the arrays it needs, so a `state` message never recomputes them.
  const index = computed(() => (universe.value ? buildIndex(universe.value) : undefined));
  const totals = computed(() => computeTotals(universe.value, scope.value, tokens.value));
  const weights = computed(() => computeWeights(index.value, universe.value, scope.value, tokens.value));
  const segments = computed(() => stripSegments(weights.value));

  let nextReq = 1;
  let revealSeq = 0;
  const explains = new Map<number, (r: ExplainResult) => void>();
  const toggles = new Map<number, (r: ExplainResult | undefined) => void>();
  let latestPreview = 0;
  const previews = new Map<number, (r: PreviewResult | undefined) => void>();
  const toastTimers = new Map<number, ReturnType<typeof setTimeout>>();

  const post = (message: WebToHost) => api.postMessage(message);

  const persist = (next: UiState) => {
    ui.value = next;
    api.setState(next);
  };

  const dismissToast = (id: number) => {
    const timer = toastTimers.get(id);
    if (timer) clearTimeout(timer);
    toastTimers.delete(id);
    toasts.value = toasts.value.filter((t) => t.id !== id);
  };

  const addToast = (toast: Toast) => {
    toasts.value = [...toasts.value.filter((t) => t.id !== toast.id), toast].slice(-3);
    if (toastMs > 0) {
      const ms = toast.undo ? toastMs * 1.5 : toastMs;
      toastTimers.set(
        toast.id,
        setTimeout(() => dismissToast(toast.id), ms),
      );
    }
  };

  const resolveToggles = () => {
    // The host applied the change (it answers with `explain` only when it needs a choice).
    for (const resolve of toggles.values()) resolve(undefined);
    toggles.clear();
  };

  const handle = (message: HostToWeb) => {
    switch (message.type) {
      case 'init':
        batch(() => {
          state.value = message.state;
          overlay.value = new Map();
          universe.value = message.universe ? wrapUniverse(message.universe) : undefined;
          scope.value = message.scope ? wrapScope(message.scope) : undefined;
          tokens.value = message.tokens ? wrapTokens(message.tokens) : undefined;
        });
        break;
      case 'state':
        batch(() => {
          state.value = message.state;
          if (overlay.value.size > 0) overlay.value = new Map();
        });
        resolveToggles();
        break;
      case 'universe':
        universe.value = wrapUniverse(message.data);
        break;
      case 'scope':
        scope.value = wrapScope(message.data);
        resolveToggles();
        break;
      case 'tokens':
        tokens.value = wrapTokens(message.data);
        break;
      case 'explain': {
        const fromToggle = toggles.get(message.reqId);
        if (fromToggle) {
          toggles.delete(message.reqId);
          fromToggle(message.result);
        }
        const resolve = explains.get(message.reqId);
        if (resolve) {
          explains.delete(message.reqId);
          resolve(message.result);
        }
        if (!fromToggle && !resolve && toggleIds.has(message.reqId)) lateExplain.value = message.result;
        toggleIds.delete(message.reqId);
        break;
      }
      case 'preview': {
        const { reqId, universeRev, sets, error } = message.data;
        const resolve = previews.get(reqId);
        if (resolve) {
          previews.delete(reqId);
          resolve({ universeRev, sets: sets ? wrapSets(sets) : undefined, error });
        }
        break;
      }
      case 'toast':
        addToast(message.toast);
        break;
      case 'reveal': {
        const { type: _type, ...rest } = message;
        reveal.value = { seq: ++revealSeq, ...rest };
        if (rest.section) {
          const open = ui.value.open;
          if (!open.includes(rest.section)) persist({ ...ui.value, open: [...open, rest.section] });
        }
        break;
      }
    }
  };

  const store: Store = {
    view,
    state,
    universe,
    scope,
    tokens,
    toasts,
    ui,
    reveal,
    lateExplain,
    config,
    animate,
    index,
    totals,
    weights,
    segments,
    post,
    set(path, value) {
      const current = getAt(state.value?.config, path);
      const next = new Map(overlay.value);
      if (value === current) next.delete(path);
      else next.set(path, value);
      overlay.value = next;
      post({ type: 'set', path, value });
    },
    handle,
    setUi(patch) {
      persist({ ...ui.value, ...patch });
    },
    toggleSection(id, open) {
      const isOpen = ui.value.open.includes(id);
      const want = open ?? !isOpen;
      if (want === isOpen) return;
      persist({ ...ui.value, open: want ? [...ui.value.open, id] : ui.value.open.filter((x) => x !== id) });
    },
    explain(path) {
      const reqId = nextReq++;
      return new Promise((resolve) => {
        explains.set(reqId, resolve);
        post({ type: 'explain', reqId, path });
      });
    },
    preview(list, pattern, replaceId) {
      const reqId = nextReq++;
      for (const [id, resolve] of previews) if (id < reqId) resolve(undefined);
      previews.clear();
      latestPreview = reqId;
      return new Promise((resolve) => {
        previews.set(latestPreview, resolve);
        post({ type: 'preview', reqId, list, pattern, ...(replaceId ? { replaceId } : {}) });
      });
    },
    treeToggle(path, isDir, include) {
      const reqId = nextReq++;
      toggleIds.add(reqId);
      if (toggleIds.size > 50) toggleIds.delete(toggleIds.values().next().value as number);
      return new Promise((resolve) => {
        toggles.set(reqId, resolve);
        post({ type: 'tree.toggle', reqId, path, isDir, include });
      });
    },
    setLevel(path, isDir, level) {
      post({ type: 'level.set', path, isDir, level });
    },
    dismissToast,
    undoToast(id) {
      post({ type: 'toast.undo', id });
      dismissToast(id);
    },
    connect(target = window) {
      const listener = (event: MessageEvent) => {
        const data = event.data as HostToWeb | undefined;
        if (data && typeof data === 'object' && typeof data.type === 'string') handle(data);
      };
      target.addEventListener('message', listener);
      post({ type: 'ready', view });
      return () => target.removeEventListener('message', listener);
    },
  };
  return store;
}
