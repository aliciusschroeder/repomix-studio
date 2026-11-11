// A mock extension host for the harness. It keeps a mock Studio state, applies the messages the UI sends and
// answers like the real host would: `state` after every change, recomputed `scope` and `tokens` arrays.
import { bitGet, bitSet, bitsNew } from '../../shared/bits';
import { cloneConfig, deleteAt, setAt } from '../../shared/configOps';
import { DEFAULT_IGNORE_PATTERNS } from '../../shared/defaultIgnore';
import { formatCount, plural } from '../../shared/format';
import {
  EXCLUDE_MASK,
  type ExplainResult,
  type FileLevel,
  IGNORE_MASK,
  KIND_DIR,
  KIND_FILE,
  KIND_SYMLINK,
  LEVEL_COMPRESS,
  LEVEL_FULL,
  LEVEL_TREE_ONLY,
  type PackMode,
  R_CUSTOM,
  R_DEFAULT,
  R_DOTIGNORE,
  R_GIT_EXCLUDE,
  R_GITIGNORE,
  R_INCLUDE_MISS,
  R_OUTPUT_FILE,
  R_REPOMIXIGNORE,
  R_SPECIAL,
  R_SYMLINK,
  R_UNSCANNED,
  REPOMIX_DEFAULTS,
  type ReasonDetail,
  type RepomixConfig,
  type Rule,
  type RuleList,
  type ScopeAction,
  type SourceId,
  type SourceInfo,
  type StudioState,
  T_ESTIMATE,
  T_EXACT,
  T_PENDING,
  T_SKIP_BINARY,
  T_SKIP_ENCODING,
  T_SKIP_SIZE,
  TRANSFORM_IDS,
  type TransformId,
  type TransformMeasure,
} from '../../shared/model';
import {
  extensionOf,
  extensionPattern,
  ignorePatternFor,
  includePatternFor,
  levelPatternFor,
  lintPattern,
  nameAnywherePattern,
  repomixignoreLineFor,
  splitPatternList,
} from '../../shared/patterns';
import type { HostToWeb, Toast, WebToHost, WireScope, WireSets, WireTokens, WireUniverse } from '../../shared/protocol';
import {
  DOTIGNORE_LINES,
  GITIGNORE_LINES,
  globMatches,
  LANG_CODE,
  LANG_CSS,
  LANG_DATA,
  LANG_JSON,
  LANG_SVG,
  type MockRepo,
  REPOMIXIGNORE_LINES,
} from './mockRepo';

const CHARS_PER_TOKEN = [3.7, 4.3, 2.8, 3.6, 3.1, 2.6, 4.0];
const MIB = 1024 * 1024;

interface MockRule {
  id: string;
  list: RuleList;
  pattern: string;
  enabled: boolean;
  level?: FileLevel;
}

export interface ScopeArrays {
  flags: Uint16Array;
  levels: Uint8Array;
  rules: Record<string, { match: Uint8Array; effect: Uint8Array }>;
  sources: Partial<Record<SourceId, { match: Uint8Array; effect: Uint8Array }>>;
}

const buf = (a: ArrayBufferView): ArrayBuffer =>
  (a.buffer as ArrayBuffer).slice(a.byteOffset, a.byteOffset + a.byteLength);
const wireSets = (s: { match: Uint8Array; effect: Uint8Array }): WireSets => ({
  match: buf(s.match),
  effect: buf(s.effect),
});

export interface Snapshot {
  config: RepomixConfig;
  rules: MockRule[];
  label: string;
  /** Simulated `.repomixignore` edits of the snapshot scenario. */
  rxi?: Uint8Array;
  reinc?: Uint8Array;
}

/** A capture of the real engine and host (`harness/snapshots/*.json`); typed arrays as base64. */
export interface CapturedSnapshot {
  state: StudioState;
  universe: { rev: number; root: string; paths: string[]; kinds: string; sizes: string; truncated: boolean };
  scope: {
    universeRev: number;
    rev: number;
    flags: string;
    levels: string;
    rules: Record<string, { match: string; effect: string; frontier?: string[] }>;
    sources: Partial<Record<SourceId, { match: string; effect: string }>>;
  };
  tokens: { universeRev: number; rev: number; tokens: string; states: string };
}

/** Scope state of a loaded capture: the arrays as the engine sent them, plus what the mock changes on top. */
interface SnapState {
  origFlags: Uint16Array;
  /** Tokens per file at full detail (derived from the captured counts and levels). */
  fullTokens: Float64Array;
  states: Uint8Array;
  /** Match set per rule id; captured for the original rules, glob-matched for rules added in the harness. */
  match: Map<string, Uint8Array>;
  frontier: Map<string, string[]>;
  indexOf: Map<string, number>;
  /** Entries a simulated `.repomixignore` line excludes / re-includes. */
  rxi: Uint8Array;
  reinc: Uint8Array;
}

const fromBase64 = (text: string): Uint8Array => {
  const raw = atob(text);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
};

const typed = <T>(Ctor: { new (buffer: ArrayBuffer): T }, text: string): T => {
  const bytes = fromBase64(text);
  return new Ctor(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
};

const LEVEL_FACTOR = [1, 0.3, 0];
const levelNumber = (level: FileLevel | undefined) =>
  level === 'treeOnly' ? LEVEL_TREE_ONLY : level === 'compress' ? LEVEL_COMPRESS : LEVEL_FULL;

export class MockHost {
  state: StudioState;
  repo: MockRepo | undefined;
  rules: MockRule[] = [];
  scopeArrays: ScopeArrays | undefined;
  tokenArrays: { tokens: Uint32Array; states: Uint8Array } | undefined;
  universeRev = 1;
  scopeRev = 1;
  tokensRev = 1;
  /** Files still to count in the `counting` scenario (share of in-scope files left pending). */
  pendingShare = 0;
  savedConfig: RepomixConfig;
  latency = 25;
  /** Set when the scenario serves a capture of the real engine instead of the generated repository. */
  snap: SnapState | undefined;
  private nextRule = 1;
  private nextToast = 1;
  private undo: Snapshot[] = [];
  private redo: Snapshot[] = [];
  private packTimer: ReturnType<typeof setTimeout> | undefined;
  private send: (message: HostToWeb) => void;
  log: WebToHost[] = [];

  constructor(state: StudioState, repo: MockRepo | undefined, send: (message: HostToWeb) => void) {
    this.state = state;
    this.repo = repo;
    this.send = send;
    this.savedConfig = cloneConfig(state.config);
    this.rulesFromConfig(state.config);
    this.refreshDerived();
    this.recompute();
  }

  // ── Rules ─────────────────────────────────────────────────────────────────────────────

  private rulesFromConfig(config: RepomixConfig) {
    const out: MockRule[] = [];
    for (const p of config.include ?? [])
      out.push({ id: `r${this.nextRule++}`, list: 'include', pattern: p, enabled: true });
    for (const p of config.ignore?.customPatterns ?? [])
      out.push({ id: `r${this.nextRule++}`, list: 'ignore', pattern: p, enabled: true });
    for (const p of config.output?.patterns ?? [])
      out.push({
        id: `r${this.nextRule++}`,
        list: 'level',
        pattern: p.pattern,
        enabled: true,
        level: p.directoryStructureOnly ? 'treeOnly' : p.compress ? 'compress' : 'full',
      });
    this.rules = out;
  }

  private configFromRules() {
    const config = this.state.config as Record<string, unknown>;
    const of = (list: RuleList) => this.rules.filter((r) => r.list === list && r.enabled);
    const inc = of('include').map((r) => r.pattern);
    const ign = of('ignore').map((r) => r.pattern);
    const lvl = of('level').map((r) => ({
      pattern: r.pattern,
      ...(r.level === 'compress' ? { compress: true } : {}),
      ...(r.level === 'treeOnly' ? { directoryStructureOnly: true } : {}),
    }));
    if (inc.length) setAt(config, 'include', inc);
    else deleteAt(config, 'include');
    if (ign.length) setAt(config, 'ignore.customPatterns', ign);
    else deleteAt(config, 'ignore.customPatterns');
    if (lvl.length) setAt(config, 'output.patterns', lvl);
    else deleteAt(config, 'output.patterns');
  }

  private studioRules(): Rule[] {
    const useDefaultPatterns = this.state.config.ignore?.useDefaultPatterns !== false;
    return this.rules.map((r) => {
      const others = this.rules.filter((o) => o.list === r.list && o.id !== r.id).map((o) => o.pattern);
      return {
        id: r.id,
        list: r.list,
        pattern: r.pattern,
        enabled: r.enabled,
        ...(r.level ? { level: r.level } : {}),
        hints: lintPattern(r.list, r.pattern, { others, useDefaultPatterns }),
      };
    });
  }

  // ── Derived state ─────────────────────────────────────────────────────────────────────

  private refreshDerived() {
    const c = this.state.config;
    this.state.rules = this.studioRules();
    const budgetFromConfig = c.output?.tokenBudget;
    if (budgetFromConfig) this.state.budget = { ...this.state.budget, limit: budgetFromConfig, source: 'config' };
    else if (this.state.budget.source === 'config')
      this.state.budget = { ...this.state.budget, limit: 0, source: 'none' };
    if (this.snap) {
      this.state.sources = this.state.sources.map((src) => ({
        ...src,
        enabled:
          src.id === 'gitignore' || src.id === 'gitExclude'
            ? c.ignore?.useGitignore !== false
            : src.id === 'dotignore'
              ? c.ignore?.useDotIgnore !== false
              : src.id === 'defaults'
                ? c.ignore?.useDefaultPatterns !== false
                : src.enabled,
      }));
    }
    const sources: SourceInfo[] = [
      {
        id: 'gitignore',
        enabled: c.ignore?.useGitignore !== false,
        configPath: 'ignore.useGitignore',
        files: [
          { path: '.gitignore', rules: GITIGNORE_LINES.length },
          { path: 'packages/web/.gitignore', rules: 2 },
        ],
        ruleCount: GITIGNORE_LINES.length + 2,
      },
      {
        id: 'dotignore',
        enabled: c.ignore?.useDotIgnore !== false,
        configPath: 'ignore.useDotIgnore',
        files: [{ path: '.ignore', rules: DOTIGNORE_LINES.length }],
        ruleCount: DOTIGNORE_LINES.length,
      },
      {
        id: 'repomixignore',
        enabled: true,
        files: [{ path: '.repomixignore', rules: REPOMIXIGNORE_LINES.length }],
        ruleCount: REPOMIXIGNORE_LINES.length,
      },
      {
        id: 'defaults',
        enabled: c.ignore?.useDefaultPatterns !== false,
        configPath: 'ignore.useDefaultPatterns',
        files: [],
        ruleCount: 86,
      },
      { id: 'gitExclude', enabled: c.ignore?.useGitignore !== false, files: [], ruleCount: 0 },
      { id: 'outputFile', enabled: true, files: [], ruleCount: 1 },
    ];
    if (!this.snap) this.state.sources = sources;
    this.state.history = {
      canUndo: this.undo.length > 0,
      canRedo: this.redo.length > 0,
      undoLabel: this.undo.at(-1)?.label,
      redoLabel: this.redo.at(-1)?.label,
    };
  }

  // ── Scope ─────────────────────────────────────────────────────────────────────────────

  private outputPath(): string {
    const c = this.state.config;
    if (c.output?.filePath) return c.output.filePath;
    const style = c.output?.style ?? 'xml';
    return {
      xml: 'repomix-output.xml',
      markdown: 'repomix-output.md',
      json: 'repomix-output.json',
      plain: 'repomix-output.txt',
    }[style];
  }

  computeScope(rules: readonly MockRule[] = this.rules): ScopeArrays | undefined {
    const repo = this.repo;
    if (!repo) return undefined;
    const c = this.state.config;
    const n = repo.paths.length;
    const flags = new Uint16Array(n);
    const levels = new Uint8Array(n);
    const useGit = c.ignore?.useGitignore !== false;
    const useDot = c.ignore?.useDotIgnore !== false;
    const useDefaults = c.ignore?.useDefaultPatterns !== false;
    const outPath = this.outputPath();
    const custom = rules.filter((r) => r.list === 'ignore' && r.enabled && !r.pattern.startsWith('!'));
    const include = rules.filter((r) => r.list === 'include' && r.enabled);
    const posInc = include.filter((r) => !r.pattern.startsWith('!'));
    const negInc = include.filter((r) => r.pattern.startsWith('!'));
    const level = rules.filter((r) => r.list === 'level' && r.enabled);
    const globalLevel = c.output?.compress ? LEVEL_COMPRESS : LEVEL_FULL;

    for (let i = 0; i < n; i++) {
      const path = repo.paths[i] as string;
      const kind = repo.kinds[i] as number;
      let f = 0;
      if (kind === KIND_SYMLINK) f |= R_SYMLINK;
      if (repo.unscanned[i]) f |= R_UNSCANNED;
      if (useDefaults && repo.defaultHit[i]) f |= R_DEFAULT;
      if (useGit && repo.gitHit[i]) f |= R_GITIGNORE;
      if (useDot && repo.dotHit[i]) f |= R_DOTIGNORE;
      if (repo.repoHit[i]) f |= R_REPOMIXIGNORE;
      if (path === outPath) f |= R_OUTPUT_FILE;
      for (const r of custom) {
        if (globMatches(r.pattern, path)) {
          f |= R_CUSTOM;
          break;
        }
      }
      const p = repo.parent[i] as number;
      if (p >= 0) f |= (flags[p] as number) & IGNORE_MASK;
      if (kind === KIND_FILE && posInc.length > 0) {
        const hit =
          posInc.some((r) => globMatches(r.pattern, path)) &&
          !negInc.some((r) => globMatches(r.pattern.slice(1), path));
        if (!hit) f |= R_INCLUDE_MISS;
      }
      flags[i] = f;
      if (kind === KIND_FILE) {
        let lv = globalLevel;
        for (const r of level) {
          if (globMatches(r.pattern, path)) {
            lv = r.level === 'treeOnly' ? LEVEL_TREE_ONLY : r.level === 'compress' ? LEVEL_COMPRESS : LEVEL_FULL;
            break;
          }
        }
        levels[i] = lv;
      }
    }

    // Rule sets: what each rule matches, and which files flip when it is toggled.
    const ruleSets: ScopeArrays['rules'] = {};
    for (const r of rules) {
      const match = bitsNew(n);
      const effect = bitsNew(n);
      const pattern = r.list === 'include' && r.pattern.startsWith('!') ? r.pattern.slice(1) : r.pattern;
      for (let i = 0; i < n; i++) {
        const path = repo.paths[i] as string;
        const kind = repo.kinds[i] as number;
        if (r.list !== 'ignore' && kind !== KIND_FILE) continue;
        let hit = globMatches(pattern, path);
        if (!hit && r.list === 'ignore') {
          const p = repo.parent[i] as number;
          hit = p >= 0 && ((match[p >> 3] ?? 0) & (1 << (p & 7))) !== 0;
        }
        if (!hit) continue;
        bitSet(match, i);
        if (kind !== KIND_FILE) continue;
        const f = flags[i] as number;
        if (r.list === 'ignore') {
          if (r.enabled ? (f & IGNORE_MASK) === R_CUSTOM && !(f & R_INCLUDE_MISS) : (f & EXCLUDE_MASK) === 0)
            bitSet(effect, i);
        } else if (r.list === 'include') {
          if ((f & IGNORE_MASK) === 0) {
            const others = include.filter((o) => o.id !== r.id);
            const withRule = r.enabled ? (f & R_INCLUDE_MISS) === 0 : true;
            const pos = others.filter((o) => !o.pattern.startsWith('!'));
            const without = pos.length === 0 || pos.some((o) => globMatches(o.pattern, path));
            if (withRule !== without) bitSet(effect, i);
          }
        } else if ((f & EXCLUDE_MASK) === 0) {
          bitSet(effect, i);
        }
      }
      ruleSets[r.id] = { match, effect };
    }

    const sources: ScopeArrays['sources'] = {};
    const sourceBits: [SourceId, number][] = [
      ['defaults', R_DEFAULT],
      ['gitignore', R_GITIGNORE],
      ['dotignore', R_DOTIGNORE],
      ['repomixignore', R_REPOMIXIGNORE],
      ['outputFile', R_OUTPUT_FILE],
    ];
    for (const [id, bit] of sourceBits) {
      const match = bitsNew(n);
      const effect = bitsNew(n);
      for (let i = 0; i < n; i++) {
        const f = flags[i] as number;
        if (!(f & bit)) continue;
        bitSet(match, i);
        if (repo.kinds[i] === KIND_FILE && (f & EXCLUDE_MASK) === bit) bitSet(effect, i);
      }
      sources[id] = { match, effect };
    }
    return { flags, levels, rules: ruleSets, sources };
  }

  /** Tokens for one file under the given processing options. */
  fileTokens(i: number, level: number, opts: RepomixConfig['output'] = {}): number {
    const repo = this.repo as MockRepo;
    if (level === LEVEL_TREE_ONLY) return 0;
    const lang = repo.lang[i] as number;
    let t = ((repo.sizes[i] as number) / (CHARS_PER_TOKEN[lang] ?? 4)) * (0.85 + 0.3 * (repo.jitter[i] as number));
    const code = lang === LANG_CODE;
    if (level === LEVEL_COMPRESS && code) t *= 0.3;
    if (opts.removeComments && (code || lang === LANG_CSS)) t *= code ? 0.83 : 0.92;
    if (opts.removeEmptyLines && (code || lang === LANG_CSS)) t *= 0.93;
    if (opts.truncateBase64 && (lang === LANG_SVG || (lang === LANG_JSON && (repo.jitter[i] as number) > 0.8)))
      t *= lang === LANG_SVG ? 0.25 : 0.6;
    if (opts.showLineNumbers && level !== LEVEL_COMPRESS && lang !== LANG_DATA) t *= 1.12;
    return Math.max(1, Math.round(t));
  }

  computeTokens(scope: ScopeArrays): { tokens: Uint32Array; states: Uint8Array } {
    const repo = this.repo as MockRepo;
    const n = repo.paths.length;
    const tokens = new Uint32Array(n);
    const states = new Uint8Array(n);
    const max = this.state.config.input?.maxFileSize ?? REPOMIX_DEFAULTS.input.maxFileSize;
    const opts = this.state.config.output ?? {};
    for (let i = 0; i < n; i++) {
      if (repo.kinds[i] !== KIND_FILE) continue;
      const inScope = ((scope.flags[i] as number) & EXCLUDE_MASK) === 0;
      const size = repo.sizes[i] as number;
      if (repo.special[i] === 1) states[i] = T_SKIP_BINARY;
      else if (repo.special[i] === 2) states[i] = T_SKIP_ENCODING;
      else if (size > max) states[i] = T_SKIP_SIZE;
      else if (!inScope && size > MIB) {
        states[i] = T_ESTIMATE;
        tokens[i] = Math.ceil(size / 3.7);
      } else {
        if (inScope && this.pendingShare > 0) {
          if ((repo.jitter[i] as number) < this.pendingShare) {
            states[i] = T_PENDING;
            continue;
          }
        }
        states[i] = T_EXACT;
        tokens[i] = this.fileTokens(i, scope.levels[i] as number, opts);
      }
    }
    return { tokens, states };
  }

  recompute() {
    if (this.snap) {
      this.recomputeSnapshot();
      this.scopeRev++;
      this.tokensRev++;
      return;
    }
    if (!this.repo) {
      this.scopeArrays = undefined;
      this.tokenArrays = undefined;
      return;
    }
    this.scopeArrays = this.computeScope();
    this.tokenArrays = this.computeTokens(this.scopeArrays as ScopeArrays);
    this.scopeRev++;
    this.tokensRev++;
  }

  inScopeTotals(): { files: number; tokens: number } {
    const s = this.scopeArrays;
    const t = this.tokenArrays;
    if (!s || !t || !this.repo) return { files: 0, tokens: 0 };
    let files = 0;
    let tokens = 0;
    for (let i = 0; i < this.repo.paths.length; i++) {
      if (this.repo.kinds[i] !== KIND_FILE || ((s.flags[i] as number) & EXCLUDE_MASK) !== 0) continue;
      files++;
      tokens += t.tokens[i] as number;
    }
    return { files, tokens };
  }

  measure(id: TransformId): TransformMeasure {
    const repo = this.repo;
    const s = this.scopeArrays;
    if (!repo || !s) return { id, state: 'unknown', offTokens: 0, onTokens: 0, files: 0, top: [] };
    const base = this.state.config.output ?? {};
    const off = { ...base, [id]: false };
    const on = { ...base, [id]: true };
    let offTokens = 0;
    let onTokens = 0;
    let files = 0;
    const top: { path: string; off: number; on: number }[] = [];
    for (let i = 0; i < repo.paths.length; i++) {
      if (repo.kinds[i] !== KIND_FILE || ((s.flags[i] as number) & EXCLUDE_MASK) !== 0 || repo.special[i]) continue;
      const lvlOff =
        id === 'compress' ? (s.levels[i] === LEVEL_TREE_ONLY ? LEVEL_TREE_ONLY : LEVEL_FULL) : (s.levels[i] as number);
      const lvlOn =
        id === 'compress'
          ? s.levels[i] === LEVEL_TREE_ONLY
            ? LEVEL_TREE_ONLY
            : LEVEL_COMPRESS
          : (s.levels[i] as number);
      const a = this.fileTokens(i, lvlOff, off);
      const b = this.fileTokens(i, lvlOn, on);
      offTokens += a;
      onTokens += b;
      if (a !== b) {
        files++;
        if (top.length < 50) top.push({ path: repo.paths[i] as string, off: a, on: b });
      }
    }
    top.sort((x, y) => Math.abs(y.off - y.on) - Math.abs(x.off - x.on));
    return { id, state: 'done', offTokens, onTokens, files, top };
  }

  measureAll(state: 'done' | 'unknown' = 'done') {
    const t: StudioState['transforms'] = {};
    for (const id of TRANSFORM_IDS)
      t[id] = state === 'done' ? this.measure(id) : { id, state, offTokens: 0, onTokens: 0, files: 0, top: [] };
    this.state.transforms = t;
  }

  // ── Wire ──────────────────────────────────────────────────────────────────────────────

  wireUniverse(): WireUniverse | undefined {
    const repo = this.repo;
    if (!repo) return undefined;
    return {
      rev: this.universeRev,
      root: repo.root,
      paths: repo.paths,
      kinds: buf(repo.kinds),
      sizes: buf(repo.sizes),
      truncated: !!this.state.engine.limitHit,
    };
  }

  wireScope(): WireScope | undefined {
    const s = this.scopeArrays;
    if (!s) return undefined;
    const rules: Record<string, WireSets> = {};
    for (const [id, sets] of Object.entries(s.rules)) {
      const frontier = this.snap?.frontier.get(id);
      // The real host drops `frontier` on the wire today; the capture keeps it so the UI can be checked.
      rules[id] = frontier ? ({ ...wireSets(sets), frontier } as WireSets) : wireSets(sets);
    }
    const sources: WireScope['sources'] = {};
    for (const [id, sets] of Object.entries(s.sources)) if (sets) sources[id as SourceId] = wireSets(sets);
    return {
      universeRev: this.universeRev,
      rev: this.scopeRev,
      flags: buf(s.flags),
      levels: buf(s.levels),
      rules,
      sources,
    };
  }

  wireTokens(): WireTokens | undefined {
    const t = this.tokenArrays;
    if (!t) return undefined;
    return { universeRev: this.universeRev, rev: this.tokensRev, tokens: buf(t.tokens), states: buf(t.states) };
  }

  // ── Messages ──────────────────────────────────────────────────────────────────────────

  private post(message: HostToWeb, delay = this.latency) {
    setTimeout(() => this.send(message), delay);
  }

  private postState() {
    this.state.rev++;
    this.refreshDerived();
    this.post({ type: 'state', state: cloneConfig(this.state) });
  }

  private postArrays() {
    const scope = this.wireScope();
    const tokens = this.wireTokens();
    if (scope) this.post({ type: 'scope', data: scope });
    if (tokens) this.post({ type: 'tokens', data: tokens }, this.latency * 3);
  }

  toast(message: string, kind: Toast['kind'] = 'info', extra: Partial<Toast> = {}) {
    this.post({ type: 'toast', toast: { id: this.nextToast++, message, kind, ...extra } });
  }

  private snapshot(label: string) {
    this.undo.push({ config: cloneConfig(this.state.config), rules: cloneConfig(this.rules), label, ...this.extras() });
    if (this.undo.length > 50) this.undo.shift();
    this.redo = [];
  }

  private restore(from: Snapshot[], to: Snapshot[]) {
    const snap = from.pop();
    if (!snap) return;
    to.push({
      config: cloneConfig(this.state.config),
      rules: cloneConfig(this.rules),
      label: snap.label,
      ...this.extras(),
    });
    this.state.config = snap.config;
    this.rules = snap.rules;
    if (this.snap && snap.rxi && snap.reinc) {
      this.snap.rxi = snap.rxi;
      this.snap.reinc = snap.reinc;
    }
    this.changed();
  }

  /** Book-keeping after any config change: pending count, stale pack, arrays. */
  private changed(countsAsEdit = true) {
    const { pending } = this.state;
    if (countsAsEdit && pending.mode !== 'auto') pending.count++;
    if (this.state.pack.last) this.state.pack.last.stale = true;
    const before = this.inScopeTotals();
    this.recompute();
    if (!this.snap && this.state.prefs.measure === 'auto' && Object.keys(this.state.transforms).length > 0)
      this.measureAll();
    this.postState();
    this.postArrays();
    return before;
  }

  receive(message: WebToHost) {
    this.log.push(message);
    switch (message.type) {
      case 'ready':
        this.post(
          {
            type: 'init',
            view: message.view,
            state: cloneConfig(this.state),
            universe: this.wireUniverse(),
            scope: this.wireScope(),
            tokens: this.wireTokens(),
          },
          5,
        );
        break;
      case 'set': {
        this.snapshot(`Change ${message.path}`);
        const config = this.state.config as Record<string, unknown>;
        if (message.value === undefined) deleteAt(config, message.path);
        else setAt(config, message.path, cloneConfig(message.value));
        if (['include', 'ignore.customPatterns', 'output.patterns'].includes(message.path))
          this.rulesFromConfig(this.state.config);
        if (message.path === 'output.tokenBudget') {
          const limit = typeof message.value === 'number' ? message.value : 0;
          this.state.budget = { ...this.state.budget, limit, source: limit ? 'config' : 'none' };
        }
        this.changed();
        break;
      }
      case 'rule.add': {
        this.snapshot(`Add ${message.pattern}`);
        this.addRule(
          message.list,
          message.pattern,
          message.list === 'level' ? (message.level ?? 'compress') : undefined,
          message.index,
        );
        this.configFromRules();
        this.changed();
        break;
      }
      case 'rule.update':
      case 'rule.toggle':
      case 'rule.remove':
      case 'rule.move':
      case 'rule.fix': {
        const rule = this.rules.find((r) => r.id === message.id);
        if (!rule) break;
        this.snapshot(`${message.type.slice(5)} ${rule.pattern}`);
        if (message.type === 'rule.update') {
          if (message.pattern !== undefined) {
            rule.pattern = message.pattern;
            this.snap?.match.set(rule.id, this.snapMatch(rule.list, rule.pattern));
          }
          if (message.level) rule.level = message.level;
        } else if (message.type === 'rule.toggle') rule.enabled = message.enabled;
        else if (message.type === 'rule.remove') this.rules = this.rules.filter((r) => r !== rule);
        else if (message.type === 'rule.move') {
          this.rules = this.rules.filter((r) => r !== rule);
          const same = this.rules.filter((r) => r.list === rule.list);
          const anchor = same[message.toIndex];
          const at = anchor ? this.rules.indexOf(anchor) : this.rules.length;
          this.rules.splice(at, 0, rule);
        } else {
          const hint = this.studioRules()
            .find((r) => r.id === rule.id)
            ?.hints.find((h) => h.code === message.hintCode);
          if (hint?.fix?.pattern) {
            rule.pattern = hint.fix.pattern;
            this.snap?.match.set(rule.id, this.snapMatch(rule.list, rule.pattern));
          } else if (hint?.fix?.action === 'remove' || hint?.fix?.action === 'moveToRepomixignore')
            this.rules = this.rules.filter((r) => r !== rule);
          else if (hint?.fix?.action === 'split') {
            const at = this.rules.indexOf(rule);
            const parts = splitPatternList(rule.pattern).map((pattern) =>
              this.makeRule(rule.list, pattern, rule.level),
            );
            this.rules.splice(at, 1, ...parts);
          }
        }
        this.configFromRules();
        this.changed();
        break;
      }
      case 'source.toggle': {
        const info = this.state.sources.find((s) => s.id === message.id);
        if (info?.configPath) {
          this.snapshot(`Switch ${message.id}`);
          setAt(this.state.config as Record<string, unknown>, info.configPath, message.enabled);
          this.changed();
        } else {
          this.toast(`${message.id} cannot be switched off from here.`);
        }
        break;
      }
      case 'config':
        this.config(message.action);
        break;
      case 'pack':
        this.pack(message.mode, message.runner);
        break;
      case 'pack.cancel':
        clearTimeout(this.packTimer);
        this.state.pack = { ...this.state.pack, running: false, stage: undefined };
        this.postState();
        this.toast('Pack cancelled.');
        break;
      case 'pack.copyLast':
        this.toast('Copied the packed output.', 'success');
        break;
      case 'budget.set': {
        const limit = message.limit === 'prompt' ? 128_000 : message.limit;
        this.state.budget = { ...this.state.budget, limit, source: limit ? 'setting' : 'none' };
        this.postState();
        break;
      }
      case 'measure': {
        const ids = message.transform === 'all' ? TRANSFORM_IDS : [message.transform];
        for (const id of ids)
          this.state.transforms[id] = {
            id,
            state: 'measuring',
            offTokens: 0,
            onTokens: 0,
            files: 0,
            top: [],
            progress: { done: 0, total: this.inScopeTotals().files },
          };
        this.postState();
        setTimeout(() => {
          for (const id of ids) this.state.transforms[id] = this.measure(id);
          this.postState();
        }, 700);
        break;
      }
      case 'explain':
        this.post({ type: 'explain', reqId: message.reqId, result: this.explain(message.path) });
        break;
      case 'tree.toggle': {
        const result = this.explain(message.path);
        const primary = result.actions.find((a) => a.primary);
        if (!primary || message.include === result.included) {
          this.post({ type: 'explain', reqId: message.reqId, result });
          break;
        }
        this.runAction(message.path, primary.id, message.include ? 'Included' : 'Excluded');
        break;
      }
      case 'preview': {
        this.post({
          type: 'preview',
          data: this.preview(message.reqId, message.list, message.pattern, message.replaceId),
        });
        break;
      }
      case 'level.set': {
        this.snapshot(`Level ${message.path}`);
        const pattern = levelPatternFor(message.path, message.isDir);
        const existing = this.rules.find((r) => r.list === 'level' && r.pattern === pattern);
        if (existing) {
          existing.level = message.level;
          existing.enabled = true;
        } else this.addRule('level', pattern, message.level, 0);
        this.configFromRules();
        this.changed();
        this.toast(`${message.path}: ${message.level === 'treeOnly' ? 'tree only' : message.level}`, 'success', {
          undo: true,
        });
        break;
      }
      case 'toast.undo':
        this.restore(this.undo, this.redo);
        break;
      case 'open':
        this.toast(describeOpen(message.target));
        break;
      case 'copy':
        this.toast('Copied.', 'success');
        break;
      case 'diff':
        this.toast(`Would open a diff of ${message.path}.`);
        break;
      case 'action':
        this.runAction(message.path, message.actionId);
        break;
    }
  }

  private config(action: string) {
    const s = this.state;
    switch (action) {
      case 'save':
        this.savedConfig = cloneConfig(s.config);
        s.pending = { ...s.pending, count: 0 };
        this.postState();
        this.toast(`Saved ${s.source.fileName ?? 'the config'}.`, 'success');
        break;
      case 'discard':
        s.config = cloneConfig(this.savedConfig);
        this.rulesFromConfig(s.config);
        s.pending = { ...s.pending, count: 0 };
        this.changed(false);
        break;
      case 'create':
        s.source = {
          kind: 'file',
          scope: 'project',
          path: `${this.repo?.root ?? ''}/repomix.config.json`,
          fileName: 'repomix.config.json',
          format: 'json',
        };
        s.pending = { mode: s.prefs.writeMode, count: 0 };
        this.savedConfig = cloneConfig(s.config);
        this.postState();
        this.toast('Created repomix.config.json.', 'success');
        break;
      case 'undo':
        this.restore(this.undo, this.redo);
        break;
      case 'redo':
        this.restore(this.redo, this.undo);
        break;
      case 'manageTrust':
        s.workspace = { ...s.workspace, trusted: true };
        this.postState();
        break;
      case 'restartEngine':
        s.engine = { ...s.engine, phase: 'ready', error: undefined };
        this.postState();
        break;
      case 'refresh':
        s.engine = { ...s.engine, verify: 'ok', verifyDetail: undefined };
        this.postState();
        break;
      case 'copyAsJson':
        this.toast('Copied the effective config as JSON.', 'success');
        break;
      case 'selectRoot':
        this.toast('Would show a quick pick of folders.');
        break;
    }
  }

  private pack(mode: PackMode, runner?: 'builtin' | 'terminal') {
    if (runner === 'terminal') {
      this.toast('Would run npx --yes repomix in a terminal.');
      return;
    }
    const stages = [
      'Searching for files',
      'Collecting files',
      'Running the secret scan',
      'Processing files',
      'Counting tokens',
      'Writing output',
    ];
    let k = 0;
    this.state.pack = { ...this.state.pack, running: true, mode, stage: stages[0], error: undefined };
    this.postState();
    const step = () => {
      k++;
      if (k < stages.length) {
        this.state.pack = { ...this.state.pack, stage: stages[k] };
        this.postState();
        this.packTimer = setTimeout(step, 450);
        return;
      }
      this.state.pack = { running: false, last: this.packResult(mode) };
      this.postState();
    };
    this.packTimer = setTimeout(step, 450);
  }

  packResult(mode: PackMode): NonNullable<StudioState['pack']['last']> {
    const totals = this.inScopeTotals();
    const label = this.outputPath();
    const total = Math.round(totals.tokens * 1.035 + 2400);
    const budget = this.state.budget.limit;
    return {
      at: Date.now(),
      durationMs: 2840,
      mode,
      outputFiles: mode === 'clipboard' ? [] : [`${this.repo?.root ?? ''}/${label}`],
      outputLabel: label,
      totalFiles: totals.files,
      totalTokens: total,
      totalCharacters: total * 4,
      topFiles: [],
      suspicious: [],
      skipped: [],
      gitDiffTokens: 0,
      gitLogTokens: 0,
      ...(budget > 0 && total > budget ? { overBudget: { budget, total } } : {}),
      copied: mode !== 'file',
      stale: false,
    };
  }

  // ── Rules shared by both modes ────────────────────────────────────────────────────────

  private extras(): Pick<Snapshot, 'rxi' | 'reinc'> {
    return this.snap ? { rxi: this.snap.rxi.slice(), reinc: this.snap.reinc.slice() } : {};
  }

  private makeRule(list: RuleList, pattern: string, level?: FileLevel): MockRule {
    const rule: MockRule = {
      id: `r${this.nextRule++}`,
      list,
      pattern,
      enabled: true,
      ...(list === 'level' ? { level: level ?? 'compress' } : {}),
    };
    this.snap?.match.set(rule.id, this.snapMatch(list, pattern));
    return rule;
  }

  private addRule(list: RuleList, pattern: string, level?: FileLevel, index?: number): MockRule {
    const rule = this.makeRule(list, pattern, level);
    const same = this.rules.filter((r) => r.list === list);
    const anchor = index === undefined ? undefined : same[index];
    if (anchor) this.rules.splice(this.rules.indexOf(anchor), 0, rule);
    else this.rules.push(rule);
    return rule;
  }

  private indexOf(path: string): number {
    if (this.snap) return this.snap.indexOf.get(path) ?? -1;
    return this.repo ? this.repo.paths.indexOf(path) : -1;
  }

  // ── Captured snapshot ("real" scenario) ───────────────────────────────────────────────

  /** Serves a capture of the real engine. The arrays are used as they are; toggles flip what the sets say. */
  loadSnapshot(capture: CapturedSnapshot): void {
    const u = capture.universe;
    const kinds = fromBase64(u.kinds);
    const sizes = typed(Float64Array, u.sizes);
    const n = u.paths.length;
    const flags = typed(Uint16Array, capture.scope.flags);
    const levels = fromBase64(capture.scope.levels);
    const tokens = typed(Uint32Array, capture.tokens.tokens);
    const states = fromBase64(capture.tokens.states);
    const parent = new Int32Array(n).fill(-1);
    const stack: number[] = [];
    for (let i = 0; i < n; i++) {
      const p = u.paths[i] as string;
      while (stack.length && !p.startsWith(`${u.paths[stack[stack.length - 1] as number]}/`)) stack.pop();
      parent[i] = stack.length ? (stack[stack.length - 1] as number) : -1;
      if (kinds[i] === KIND_DIR) stack.push(i);
    }
    const unscanned = new Uint8Array(n);
    for (let i = 0; i < n; i++) if ((flags[i] as number) & R_UNSCANNED) unscanned[i] = 1;
    const zeros = new Uint8Array(n);
    this.repo = {
      root: u.root,
      paths: u.paths,
      kinds,
      sizes,
      parent,
      defaultHit: zeros,
      gitHit: zeros,
      dotHit: zeros,
      repoHit: zeros,
      unscanned,
      special: zeros,
      lang: zeros,
      jitter: new Float32Array(n),
    };
    const fullTokens = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const lv = levels[i] as number;
      const t = tokens[i] as number;
      fullTokens[i] = lv === LEVEL_FULL ? t : lv === LEVEL_COMPRESS ? t / 0.3 : Math.ceil((sizes[i] as number) / 3.7);
    }
    const match = new Map<string, Uint8Array>();
    const frontier = new Map<string, string[]>();
    for (const [id, sets] of Object.entries(capture.scope.rules)) {
      match.set(id, fromBase64(sets.match));
      if (sets.frontier?.length) frontier.set(id, sets.frontier);
    }
    const indexOf = new Map<string, number>();
    for (let i = 0; i < n; i++) indexOf.set(u.paths[i] as string, i);
    this.snap = {
      origFlags: flags,
      fullTokens,
      states,
      match,
      frontier,
      indexOf,
      rxi: new Uint8Array(n),
      reinc: new Uint8Array(n),
    };
    this.state = capture.state;
    this.savedConfig = cloneConfig(this.state.config);
    this.nextRule = 1;
    this.rulesFromConfig(this.state.config);
    this.refreshDerived();
    this.recompute();
  }

  /** Match set for a pattern typed in the harness (the capture only has sets for its own rules). */
  private snapMatch(list: RuleList, pattern: string): Uint8Array {
    const repo = this.repo as MockRepo;
    const n = repo.paths.length;
    const bits = bitsNew(n);
    const glob = list === 'include' && pattern.startsWith('!') ? pattern.slice(1) : pattern;
    if (list === 'ignore' && pattern.startsWith('!')) return bits;
    for (let i = 0; i < n; i++) {
      const kind = repo.kinds[i];
      if (list !== 'ignore' && kind !== KIND_FILE) continue;
      const p = repo.parent[i] as number;
      if (globMatches(glob, repo.paths[i] as string) || (list === 'ignore' && p >= 0 && bitGet(bits, p)))
        bitSet(bits, i);
    }
    return bits;
  }

  /** Includes per file for a set of include rules (Repomix: any positive match, minus later negations). */
  private includeOf(rules: readonly MockRule[], n: number): Uint8Array | undefined {
    const snap = this.snap as SnapState;
    const pos = rules.filter((r) => !r.pattern.startsWith('!'));
    if (pos.length === 0) return undefined;
    const neg = rules.filter((r) => r.pattern.startsWith('!'));
    const out = new Uint8Array(n);
    for (const r of pos) {
      const m = snap.match.get(r.id);
      if (m) for (let i = 0; i < n; i++) if (bitGet(m, i)) out[i] = 1;
    }
    for (const r of neg) {
      const m = snap.match.get(r.id);
      if (m) for (let i = 0; i < n; i++) if (bitGet(m, i)) out[i] = 0;
    }
    return out;
  }

  private levelsOf(rules: readonly MockRule[], kinds: Uint8Array, n: number): Uint8Array {
    const snap = this.snap as SnapState;
    const global = this.state.config.output?.compress ? LEVEL_COMPRESS : LEVEL_FULL;
    const out = new Uint8Array(n);
    const sets = rules.map((r) => ({ m: snap.match.get(r.id), lv: levelNumber(r.level) }));
    for (let i = 0; i < n; i++) {
      if (kinds[i] !== KIND_FILE) continue;
      let lv = global;
      for (const { m, lv: l } of sets)
        if (m && bitGet(m, i)) {
          lv = l;
          break;
        }
      out[i] = lv;
    }
    return out;
  }

  private recomputeSnapshot() {
    const snap = this.snap as SnapState;
    const repo = this.repo as MockRepo;
    const { kinds } = repo;
    const n = kinds.length;
    const c = this.state.config;
    const flags = new Uint16Array(snap.origFlags);
    let clear = R_CUSTOM | R_INCLUDE_MISS;
    if (c.ignore?.useDefaultPatterns === false) clear |= R_DEFAULT;
    if (c.ignore?.useGitignore === false) clear |= R_GITIGNORE | R_GIT_EXCLUDE;
    if (c.ignore?.useDotIgnore === false) clear |= R_DOTIGNORE;
    for (let i = 0; i < n; i++) {
      let f = (flags[i] as number) & ~clear;
      if (snap.reinc[i]) f &= ~(R_GITIGNORE | R_DOTIGNORE);
      if (snap.rxi[i]) f |= R_REPOMIXIGNORE;
      flags[i] = f;
    }
    const enabled = (list: RuleList) => this.rules.filter((r) => r.list === list && r.enabled);
    const ignores = enabled('ignore').filter((r) => !r.pattern.startsWith('!'));
    const customCount = new Uint8Array(n);
    for (const r of ignores) {
      const m = snap.match.get(r.id);
      if (!m) continue;
      for (let i = 0; i < n; i++)
        if (bitGet(m, i)) {
          flags[i] = (flags[i] as number) | R_CUSTOM;
          customCount[i] = (customCount[i] as number) + 1;
        }
    }
    const includes = enabled('include');
    const inc = this.includeOf(includes, n);
    if (inc)
      for (let i = 0; i < n; i++) {
        const own = kinds[i] === KIND_FILE ? !inc[i] : ((snap.origFlags[i] as number) & R_INCLUDE_MISS) !== 0;
        if (own) flags[i] = (flags[i] as number) | R_INCLUDE_MISS;
      }
    const levelRules = enabled('level');
    const levels = this.levelsOf(levelRules, kinds, n);
    const tokens = new Uint32Array(n);
    for (let i = 0; i < n; i++)
      if (kinds[i] === KIND_FILE)
        tokens[i] = Math.round((snap.fullTokens[i] as number) * (LEVEL_FACTOR[levels[i] as number] ?? 1));

    const inScope = (i: number) => ((flags[i] as number) & EXCLUDE_MASK) === 0;
    const rules: ScopeArrays['rules'] = {};
    for (const r of this.rules) {
      const match = snap.match.get(r.id) ?? bitsNew(n);
      const effect = bitsNew(n);
      if (r.list === 'ignore' && !r.pattern.startsWith('!')) {
        for (let i = 0; i < n; i++) {
          if (kinds[i] !== KIND_FILE || !bitGet(match, i)) continue;
          const f = flags[i] as number;
          const only = r.enabled
            ? customCount[i] === 1 && (f & IGNORE_MASK) === R_CUSTOM && !(f & R_INCLUDE_MISS)
            : inScope(i);
          if (only) bitSet(effect, i);
        }
      } else if (r.list === 'include') {
        const others = includes.filter((o) => o.id !== r.id);
        const withRule = this.includeOf(
          [...others, r].sort((a, b) => this.rules.indexOf(a) - this.rules.indexOf(b)),
          n,
        );
        const without = this.includeOf(others, n);
        for (let i = 0; i < n; i++) {
          if (kinds[i] !== KIND_FILE || ((flags[i] as number) & IGNORE_MASK) !== 0) continue;
          const a = withRule ? withRule[i] === 1 : true;
          const b = without ? without[i] === 1 : true;
          if (a !== b) bitSet(effect, i);
        }
      } else if (r.list === 'level') {
        const others = levelRules.filter((o) => o.id !== r.id);
        const withRule = this.levelsOf(
          [...others, { ...r, enabled: true }].sort((a, b) => this.rules.indexOf(a) - this.rules.indexOf(b)),
          kinds,
          n,
        );
        const without = this.levelsOf(others, kinds, n);
        for (let i = 0; i < n; i++) if (withRule[i] !== without[i] && inScope(i)) bitSet(effect, i);
      }
      rules[r.id] = { match, effect };
    }
    const sources: ScopeArrays['sources'] = {};
    const sourceBits: [SourceId, number][] = [
      ['defaults', R_DEFAULT],
      ['gitignore', R_GITIGNORE],
      ['dotignore', R_DOTIGNORE],
      ['repomixignore', R_REPOMIXIGNORE],
      ['gitExclude', R_GIT_EXCLUDE],
      ['outputFile', R_OUTPUT_FILE],
    ];
    for (const [id, bit] of sourceBits) {
      const match = bitsNew(n);
      const effect = bitsNew(n);
      for (let i = 0; i < n; i++) {
        const f = flags[i] as number;
        if (!(f & bit)) continue;
        bitSet(match, i);
        if (kinds[i] === KIND_FILE && (f & EXCLUDE_MASK) === bit) bitSet(effect, i);
      }
      sources[id] = { match, effect };
    }
    this.scopeArrays = { flags, levels, rules, sources };
    this.tokenArrays = { tokens, states: snap.states };
  }

  // ── Preview, explain, actions ─────────────────────────────────────────────────────────

  private preview(reqId: number, list: RuleList, pattern: string, replaceId?: string) {
    const universeRev = this.universeRev;
    const scope = this.scopeArrays;
    const repo = this.repo;
    if (!scope || !repo) return { reqId, universeRev, error: 'The scan has not finished yet.' };
    if (!this.snap) {
      const rule: MockRule = { id: '__preview', list, pattern, enabled: true };
      const rules = [...this.rules.filter((r) => r.id !== replaceId), rule];
      const sets = this.computeScope(rules)?.rules.__preview;
      return { reqId, universeRev, sets: sets ? wireSets(sets) : undefined };
    }
    const n = repo.paths.length;
    const match = this.snapMatch(list, pattern);
    const effect = bitsNew(n);
    const flags = scope.flags;
    const hasInclude = this.rules.some(
      (r) => r.list === 'include' && r.enabled && r.id !== replaceId && !r.pattern.startsWith('!'),
    );
    for (let i = 0; i < n; i++) {
      if (repo.kinds[i] !== KIND_FILE) continue;
      const f = flags[i] as number;
      const m = bitGet(match, i);
      if (list === 'ignore') {
        if (m && (f & EXCLUDE_MASK) === 0) bitSet(effect, i);
      } else if (list === 'include') {
        if (!hasInclude) {
          if (!m && (f & EXCLUDE_MASK) === 0) bitSet(effect, i);
        } else if (m && (f & EXCLUDE_MASK) === R_INCLUDE_MISS) bitSet(effect, i);
      } else if (m && (f & EXCLUDE_MASK) === 0) bitSet(effect, i);
    }
    return { reqId, universeRev, sets: wireSets({ match, effect }) };
  }

  /** The ignore file that most likely holds a rule for `path` (nearest folder first). */
  private ignoreFileFor(id: SourceId, path: string): string | undefined {
    const files = this.state.sources.find((s) => s.id === id)?.files ?? [];
    let best: string | undefined;
    for (const f of files) {
      const folder = f.path.includes('/') ? f.path.slice(0, f.path.lastIndexOf('/') + 1) : '';
      if (folder.startsWith('../') || !path.startsWith(folder)) continue;
      if (!best || folder.length > best.lastIndexOf('/') + 1) best = f.path;
    }
    return (
      best ?? files[0]?.path ?? (id === 'gitignore' ? '.gitignore' : id === 'dotignore' ? '.ignore' : '.repomixignore')
    );
  }

  explain(path: string): ExplainResult {
    const repo = this.repo;
    const i = this.indexOf(path);
    const scope = this.scopeArrays;
    const f = i >= 0 && scope ? (scope.flags[i] as number) : 0;
    const isDir = i >= 0 && repo?.kinds[i] === KIND_DIR;
    const reasons: ReasonDetail[] = [];
    const includedBy: string[] = [];
    if (i >= 0 && scope) {
      for (const r of this.rules) {
        if (!r.enabled) continue;
        const m = scope.rules[r.id]?.match;
        if (!m || !bitGet(m, i)) continue;
        if (r.list === 'ignore' && f & R_CUSTOM) {
          let via: string | undefined;
          for (let p = repo?.parent[i] ?? -1; p >= 0; p = repo?.parent[p] ?? -1)
            if (bitGet(m, p) && globMatches(r.pattern, repo?.paths[p] as string)) via = repo?.paths[p];
          reasons.push({ flag: R_CUSTOM, ruleId: r.id, pattern: r.pattern, ...(via ? { via } : {}) });
        }
        if (r.list === 'include' && !r.pattern.startsWith('!')) includedBy.push(r.pattern);
      }
    }
    if (f & R_DEFAULT) {
      let pattern: string | undefined;
      let via: string | undefined;
      const parts = path.split('/');
      for (let k = parts.length; k > 0 && !pattern; k--) {
        const candidate = parts.slice(0, k).join('/');
        pattern = DEFAULT_IGNORE_PATTERNS.find((p) => globMatches(p, candidate));
        if (pattern && k < parts.length) via = candidate;
      }
      reasons.push({ flag: R_DEFAULT, ...(pattern ? { pattern } : {}), ...(via ? { via } : {}) });
    }
    const fileBits: [number, SourceId][] = [
      [R_GITIGNORE, 'gitignore'],
      [R_DOTIGNORE, 'dotignore'],
      [R_REPOMIXIGNORE, 'repomixignore'],
    ];
    for (const [bit, id] of fileBits) if (f & bit) reasons.push({ flag: bit, file: this.ignoreFileFor(id, path) });
    if (f & R_GIT_EXCLUDE) reasons.push({ flag: R_GIT_EXCLUDE, file: '.git/info/exclude' });
    for (const bit of [R_INCLUDE_MISS, R_SYMLINK, R_SPECIAL, R_OUTPUT_FILE]) if (f & bit) reasons.push({ flag: bit });
    const included = i >= 0 && (f & EXCLUDE_MASK) === 0;
    return {
      path,
      isDir,
      included,
      tokenState: i >= 0 ? (this.tokenArrays?.states[i] ?? 0) : 0,
      reasons,
      includedBy,
      actions: i >= 0 ? this.buildActions(path, isDir, f, reasons, includedBy) : [],
    };
  }

  /** A compact copy of the host's scope actions (src/host/scopeActions.ts), enough for the harness. */
  private buildActions(path: string, isDir: boolean, flags: number, reasons: ReasonDetail[], includedBy: string[]) {
    const out: (ScopeAction & { narrow?: boolean })[] = [];
    const ruleOf = (list: RuleList, pattern: string, enabled?: boolean) =>
      this.rules.find(
        (r) => r.list === list && r.pattern === pattern && (enabled === undefined || r.enabled === enabled),
      );
    if ((flags & EXCLUDE_MASK) === 0) {
      const own = includePatternFor(path, isDir);
      const incRule = ruleOf('include', own, true);
      if (incRule && includedBy.every((p) => p === own))
        out.push({ id: `include.remove:${incRule.id}`, label: 'Remove include pattern', detail: own });
      const custom = { id: 'exclude.custom', label: 'Add ignore pattern', detail: ignorePatternFor(path, isDir) };
      const rxi = {
        id: 'exclude.repomixignore',
        label: 'Add to .repomixignore',
        detail: repomixignoreLineFor(path, isDir),
      };
      out.push(...(this.state.prefs.excludeTarget === 'repomixignore' ? [rxi, custom] : [custom, rxi]));
      const ext = isDir ? '' : extensionOf(path);
      if (ext)
        out.push({ id: 'exclude.extension', label: `Ignore every *.${ext} file`, detail: extensionPattern(ext) });
      out.push({
        id: 'exclude.name',
        label: 'Ignore this name in every folder',
        detail: nameAnywherePattern(path.slice(path.lastIndexOf('/') + 1)),
      });
      out.push({ id: 'level.treeOnly', label: 'List in tree only', detail: levelPatternFor(path, isDir) });
      out.push({ id: 'level.compress', label: 'Compress', detail: levelPatternFor(path, isDir) });
      if (out[0]) out[0].primary = true;
      return out.map(({ narrow: _n, ...a }) => a);
    }
    const blockers = reasons.filter((r) => r.flag & EXCLUDE_MASK);
    const seen = new Set<string>();
    const push = (a: ScopeAction & { narrow?: boolean }) => {
      if (seen.has(a.id)) return;
      seen.add(a.id);
      out.push(a);
    };
    for (const r of blockers) {
      switch (r.flag) {
        case R_CUSTOM: {
          const rule = this.rules.find((x) => x.id === r.ruleId);
          if (!rule) break;
          if (!r.via && rule.pattern === ignorePatternFor(path, isDir))
            push({
              id: `custom.remove:${rule.id}`,
              label: 'Remove ignore pattern',
              detail: rule.pattern,
              narrow: true,
            });
          else {
            const effect = this.scopeArrays?.rules[rule.id]?.effect;
            let others = 0;
            if (effect) for (let k = 0; k < effect.length * 8; k++) if (bitGet(effect, k)) others++;
            const i = this.indexOf(path);
            if (effect && i >= 0 && bitGet(effect, i)) others--;
            push({
              id: `custom.off:${rule.id}`,
              label: `Switch off "${rule.pattern}"`,
              ...(others > 0 ? { detail: `Also brings back ${plural(others, 'other file', 'other files')}` } : {}),
            });
          }
          break;
        }
        case R_INCLUDE_MISS:
          push({
            id: 'include.add',
            label: 'Add include pattern',
            detail: includePatternFor(path, isDir),
            narrow: true,
          });
          break;
        case R_GITIGNORE:
        case R_DOTIGNORE:
          push({
            id: 'reinclude',
            label: 'Re-include in .repomixignore',
            detail: repomixignoreLineFor(path, isDir, true),
            narrow: true,
          });
          push(
            r.flag === R_GITIGNORE
              ? { id: 'source.off:gitignore', label: 'Switch off .gitignore rules' }
              : { id: 'source.off:dotignore', label: 'Switch off .ignore rules' },
          );
          break;
        case R_GIT_EXCLUDE:
          push({ id: 'source.off:gitignore', label: 'Switch off .gitignore rules' });
          push({ id: 'open:.git/info/exclude', label: 'Open .git/info/exclude' });
          break;
        case R_REPOMIXIGNORE:
          push({ id: `open:${r.file ?? '.repomixignore'}`, label: 'Open .repomixignore' });
          break;
        case R_DEFAULT:
          push({ id: 'source.off:defaults', label: 'Switch off default patterns' });
          push({
            id: 'defaults.customize',
            label: 'Customize default patterns',
            detail: `Switches them off and copies the other ${DEFAULT_IGNORE_PATTERNS.length - 1} into the ignore list`,
          });
          break;
      }
    }
    const keys = new Set(blockers.map((b) => `${b.flag}|${b.ruleId ?? ''}|${b.file ?? ''}`));
    if (keys.size === 1) {
      const narrow = out.find((a) => a.narrow);
      if (narrow) narrow.primary = true;
    }
    return out.map(({ narrow: _n, ...a }) => a);
  }

  /** Marks an entry and its subtree (or, with `up`, its ancestors) in a mask. */
  private markEntry(mask: Uint8Array, path: string, up: boolean) {
    const repo = this.repo as MockRepo;
    const i = this.indexOf(path);
    if (i < 0) return;
    mask[i] = 1;
    if (up) for (let p = repo.parent[i] as number; p >= 0; p = repo.parent[p] as number) mask[p] = 1;
    for (let k = i + 1; k < repo.paths.length && (repo.paths[k] as string).startsWith(`${path}/`); k++) mask[k] = 1;
  }

  /** Applies one scope action, like the host's `action` message: one undoable change and a toast. */
  runAction(path: string, actionId: string, verb?: string) {
    const [kind, arg] = actionId.split(/:(.*)/s) as [string, string | undefined];
    const i = this.indexOf(path);
    const isDir = i >= 0 && this.repo?.kinds[i] === KIND_DIR;
    if (kind === 'open') {
      this.toast(`Would open ${arg ?? 'the file'}.`);
      return;
    }
    const before = this.inScopeTotals();
    this.snapshot(`${verb ?? 'Change'} ${path}`);
    let message = `${verb ?? 'Changed'} ${path}`;
    switch (kind) {
      case 'exclude.custom':
        this.addRule('ignore', ignorePatternFor(path, isDir));
        message = `Excluded ${path}`;
        break;
      case 'exclude.repomixignore':
        if (this.snap) this.markEntry(this.snap.rxi, path, false);
        else if (this.repo && i >= 0) this.repo.repoHit[i] = 1;
        message = `Added ${repomixignoreLineFor(path, isDir)} to .repomixignore`;
        break;
      case 'exclude.extension':
        this.addRule('ignore', extensionPattern(extensionOf(path)));
        message = `Ignoring every *.${extensionOf(path)} file`;
        break;
      case 'exclude.name':
        this.addRule('ignore', nameAnywherePattern(path.slice(path.lastIndexOf('/') + 1)));
        break;
      case 'level.treeOnly':
      case 'level.compress':
        this.addRule('level', levelPatternFor(path, isDir), kind === 'level.treeOnly' ? 'treeOnly' : 'compress', 0);
        message = `${path}: ${kind === 'level.treeOnly' ? 'tree only' : 'compressed'}`;
        break;
      case 'include.remove':
      case 'custom.remove':
        this.rules = this.rules.filter((r) => r.id !== arg);
        message = kind === 'include.remove' ? `Excluded ${path}` : `Included ${path}`;
        break;
      case 'custom.off': {
        const rule = this.rules.find((r) => r.id === arg);
        if (rule) rule.enabled = false;
        message = `Switched off "${rule?.pattern ?? ''}"`;
        break;
      }
      case 'include.add': {
        const pattern = includePatternFor(path, isDir);
        const off = this.rules.find((r) => r.list === 'include' && r.pattern === pattern && !r.enabled);
        if (off) off.enabled = true;
        else this.addRule('include', pattern);
        message = `Included ${path}`;
        break;
      }
      case 'reinclude':
        if (this.snap) this.markEntry(this.snap.reinc, path, true);
        else if (this.repo && i >= 0) {
          this.repo.gitHit[i] = 0;
          this.repo.dotHit[i] = 0;
        }
        message = `Re-included ${path} in .repomixignore`;
        break;
      case 'source.off': {
        const key =
          arg === 'defaults'
            ? 'ignore.useDefaultPatterns'
            : arg === 'dotignore'
              ? 'ignore.useDotIgnore'
              : 'ignore.useGitignore';
        setAt(this.state.config as Record<string, unknown>, key, false);
        message = `Switched off ${arg === 'defaults' ? 'default patterns' : arg === 'dotignore' ? '.ignore rules' : '.gitignore rules'}`;
        break;
      }
      case 'defaults.customize': {
        setAt(this.state.config as Record<string, unknown>, 'ignore.useDefaultPatterns', false);
        for (const p of DEFAULT_IGNORE_PATTERNS) if (!p.startsWith('.git/')) this.addRule('ignore', p);
        message = 'Copied the default patterns into the ignore list';
        break;
      }
      default:
        this.toast(`Unknown action ${actionId}.`, 'warning');
        return;
    }
    this.configFromRules();
    this.changed();
    const after = this.inScopeTotals();
    this.toast(message, 'success', {
      undo: true,
      delta: { files: after.files - before.files, tokens: after.tokens - before.tokens },
    });
  }
}

function describeOpen(target: Extract<WebToHost, { type: 'open' }>['target']): string {
  switch (target.what) {
    case 'scopeEditor':
      return target.revealPath
        ? `Would open the scope editor at ${target.revealPath}.`
        : target.insight
          ? `Would open the scope editor on ${target.insight}.`
          : 'Would open the scope editor.';
    case 'file':
      return `Would open ${target.path}.`;
    case 'extensionSettings':
      return `Would open settings for ${target.query ?? 'Repomix Studio'}.`;
    default:
      return `Would open ${target.what}.`;
  }
}

export const summaryOf = (h: MockHost) => {
  const t = h.inScopeTotals();
  return `${plural(t.files, 'file', 'files')}, ${formatCount(t.tokens)} tokens`;
};
