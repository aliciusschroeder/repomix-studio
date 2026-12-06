// Token counts (DESIGN §4.4): decides what needs counting after each scope, keeps the cache, and feeds the worker
// thread batch by batch so the main thread only ever does bookkeeping.
import { Worker } from 'node:worker_threads';
import { bitGet } from '../shared/bits';
import type { EngineOptions, ProcessedResult, TransformVariant } from '../shared/engineProtocol';
import type { TokenData, TransformId, TransformMeasure } from '../shared/model';
import {
  KIND_FILE,
  LEVEL_TREE_ONLY,
  T_ERROR,
  T_ESTIMATE,
  T_EXACT,
  T_NONE,
  T_PENDING,
  T_SKIP_BINARY,
  T_SKIP_ENCODING,
  T_SKIP_SIZE,
  TRANSFORM_IDS,
} from '../shared/model';
import type { MergedConfig, RepomixApi } from './repomixAdapter';
import type { Evaluation } from './scope';
import { cacheKey, TokenCache } from './tokenCache';
import type { Universe } from './universe';
import { errorMessage, forEachChunked } from './util';
import type { CountFile, CountResult, ProcessedReply, WorkerReply, WorkerRequest } from './workerProtocol';

/** Out-of-scope files above this size are estimated even with `countExcluded: 'exact'`. */
const EXACT_LIMIT = 1024 * 1024;
const EMIT_INTERVAL_MS = 250;
const TOP_FILES = 50;

const estimateTokens = (size: number): number => Math.ceil(Math.max(0, size) / 3.7);

export interface MetricsEvents {
  tokens(data: TokenData): void;
  counting(progress: { done: number; total: number } | undefined): void;
  transform(measure: TransformMeasure): void;
  log(level: 'debug' | 'info' | 'warn' | 'error', message: string): void;
}

export interface MetricsSetup {
  rx: RepomixApi;
  workerUrl: URL;
  cacheFile?: string;
  events: MetricsEvents;
}

/** Inputs of one counting round: a universe, an evaluation, and how to get levels with `output.compress` flipped. */
export interface MetricsScope {
  universe: Universe;
  ev: Evaluation;
  levelsWithCompress(compress: boolean): Promise<Uint8Array>;
}

type Variant = 'current' | TransformId;

interface Job {
  gen: number;
  index: number;
  level: number;
  variant: Variant;
  key: string;
}

interface MeasureState {
  id: TransformId;
  auto: boolean;
  gen: number;
  files: number[];
  variantLevels: Uint8Array;
  /** Signatures per level of the variant config. */
  sigs: string[];
}

/** A worker request before it gets its id (Omit distributed over the union). */
type WorkerCall = WorkerRequest extends infer R ? (R extends WorkerRequest ? Omit<R, 'id'> : never) : never;

const OPTION_KEYS = ['compress', 'removeComments', 'removeEmptyLines', 'showLineNumbers', 'truncateBase64'] as const;

const variantConfig = (merged: MergedConfig, variant: Variant): MergedConfig =>
  variant === 'current' ? merged : { ...merged, output: { ...merged.output, [variant]: !merged.output[variant] } };

/** Processing signature: level, the five processing flags and the encoding. */
const signature = (config: MergedConfig, level: number): string =>
  `${level}${OPTION_KEYS.map((k) => (config.output[k] ? 1 : 0)).join('')}:${config.tokenCount.encoding}`;

/** States worth persisting: they depend only on the file's content and the signature. */
const cacheable = (state: number): boolean => state === T_EXACT || state === T_SKIP_BINARY || state === T_SKIP_ENCODING;

export class Metrics {
  private readonly rx: RepomixApi;
  private readonly events: MetricsEvents;
  private readonly workerUrl: URL;
  private worker: Worker | undefined;
  private nextId = 1;
  private readonly calls = new Map<number, { resolve(v: unknown): void; reject(e: Error): void }>();
  readonly cache: TokenCache;

  private options: EngineOptions = { maxFiles: 0, countExcluded: 'exact', verify: false, autoMeasureMaxFiles: 0 };
  private scope: MetricsScope | undefined;
  private gen = 0;
  private tokens = new Uint32Array(0);
  private states = new Uint8Array(0);
  /** By priority: files in scope, requested measurements, files out of scope, automatic measurements. */
  private readonly queues: Job[][] = [[], [], [], []];
  private busy = false;
  private pendingInScope = 0;
  private inScopeTotal = 0;
  private lastEmit = 0;
  private emitTimer: NodeJS.Timeout | undefined;
  private readonly measures = new Map<TransformId, MeasureState>();
  /** Transforms the host asked to measure; they are measured again after every scope change. */
  private readonly requested = new Set<TransformId>();
  private autoMeasured = false;
  /** True while a new round is being set up; its arrays are incomplete until then. */
  private updating = false;
  private binaryOf: { universe: Universe; flags: Uint8Array } | undefined;
  private disposed = false;
  /** Number of files handed to the worker for counting (tests use it to prove cache reuse). */
  filesCounted = 0;

  constructor(setup: MetricsSetup) {
    this.rx = setup.rx;
    this.events = setup.events;
    this.workerUrl = setup.workerUrl;
    this.cache = new TokenCache(setup.cacheFile, undefined, undefined, (m) => this.events.log('warn', m));
  }

  async init(options: EngineOptions): Promise<void> {
    this.options = { ...options };
    await this.cache.load();
  }

  setOptions(options: EngineOptions): void {
    const changed =
      options.countExcluded !== this.options.countExcluded ||
      options.autoMeasureMaxFiles !== this.options.autoMeasureMaxFiles;
    this.options = { ...options };
    if (changed && this.scope) void this.update(this.scope);
  }

  // ───────────── worker ─────────────

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    const worker = new Worker(this.workerUrl, {
      workerData: { repomixEntry: this.rx.entryPath },
      stdout: true,
      stderr: true,
    });
    // Anything the worker prints becomes a log event; the engine's own stdout must stay clean.
    worker.stdout.on('data', (chunk: Buffer) => this.events.log('debug', `worker: ${chunk.toString().trimEnd()}`));
    worker.stderr.on('data', (chunk: Buffer) => this.events.log('warn', `worker: ${chunk.toString().trimEnd()}`));
    worker.on('message', (reply: WorkerReply) => {
      const call = this.calls.get(reply.id);
      if (!call) return;
      this.calls.delete(reply.id);
      if (reply.ok) call.resolve(reply.result);
      else call.reject(new Error(reply.error));
    });
    const fail = (error: Error) => {
      if (this.worker !== worker) return;
      this.worker = undefined;
      for (const call of this.calls.values()) call.reject(error);
      this.calls.clear();
      if (!this.disposed) this.events.log('error', `Metrics worker stopped: ${error.message}`);
    };
    worker.on('error', fail);
    worker.on('exit', (code) => fail(new Error(`exit code ${code}`)));
    this.worker = worker;
    return worker;
  }

  private call<T>(request: WorkerCall): Promise<T> {
    const worker = this.ensureWorker();
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.calls.set(id, { resolve: resolve as (v: unknown) => void, reject });
      worker.postMessage({ ...request, id } as WorkerRequest);
    });
  }

  /** Repomix's plain `searchFiles` on disk, run in the worker (its `.gitignore` filter would stall this thread). */
  search(root: string, config: MergedConfig): Promise<string[]> {
    return this.call<string[]>({ type: 'search', root, config });
  }

  // ───────────── scheduling ─────────────

  /** Starts a counting round for a new scope. Work for signatures no longer needed is dropped. */
  async update(scope: MetricsScope): Promise<void> {
    this.scope = scope;
    const gen = ++this.gen;
    const { universe: u, ev } = scope;
    const n = u.paths.length;
    for (const q of this.queues) q.length = 0;
    this.measures.clear();
    this.autoMeasured = false;
    this.tokens = new Uint32Array(n);
    this.states = new Uint8Array(n);
    this.pendingInScope = 0;
    this.inScopeTotal = 0;
    this.updating = true;
    const sigs = this.signatures(ev.merged);
    await forEachChunked(n, (i) => {
      if (gen !== this.gen || u.kinds[i] !== KIND_FILE) return;
      const inScope = bitGet(ev.inScope, i);
      if (inScope) this.inScopeTotal++;
      const level = ev.levels[i] as number;
      const key = this.keyOf(i, sigs[level] as string);
      const local = this.resolveLocal(i, level, key, inScope);
      if (local) {
        this.tokens[i] = local.tokens;
        this.states[i] = local.state;
        return;
      }
      this.states[i] = T_PENDING;
      if (inScope) this.pendingInScope++;
      this.queues[inScope ? 0 : 2]?.push({ gen, index: i, level, variant: 'current', key });
    });
    if (gen !== this.gen) return;
    this.updating = false;
    for (const id of this.requested) await this.startMeasure(id, false);
    this.emit(true);
    void this.pump();
  }

  /** Signature per level for one config (there are only three levels). */
  private signatures(config: MergedConfig): string[] {
    return [0, 1, 2].map((level) => signature(config, level));
  }

  private keyOf(index: number, sig: string): string {
    const u = this.scope?.universe as Universe;
    return cacheKey(u.paths[index] as string, u.sizes[index] as number, u.mtimes[index] as number, sig);
  }

  /** Binary-by-extension per entry, worked out once per universe. */
  private isBinary(index: number): boolean {
    const u = this.scope?.universe as Universe;
    if (this.binaryOf?.universe !== u) this.binaryOf = { universe: u, flags: new Uint8Array(u.paths.length) };
    const flags = this.binaryOf.flags;
    if (!flags[index]) flags[index] = this.rx.isBinaryPath(u.paths[index] as string) ? 1 : 2;
    return flags[index] === 1;
  }

  /** Answers without reading the file when possible: tree-only, binary by name, too large, cached, estimated. */
  private resolveLocal(
    index: number,
    level: number,
    key: string,
    inScope: boolean,
  ): { tokens: number; state: number } | undefined {
    if (level === LEVEL_TREE_ONLY) return { tokens: 0, state: T_EXACT };
    const u = this.scope?.universe as Universe;
    const size = u.sizes[index] as number;
    // Same order as Repomix's readRawFile: binary extension first, then the size limit.
    if (this.isBinary(index)) return { tokens: 0, state: T_SKIP_BINARY };
    if (size > (this.scope?.ev.merged.input.maxFileSize ?? Number.POSITIVE_INFINITY))
      return { tokens: 0, state: T_SKIP_SIZE };
    const hit = this.cache.get(key);
    if (hit) return hit;
    if (!inScope && (this.options.countExcluded === 'estimate' || size > EXACT_LIMIT)) {
      return { tokens: estimateTokens(size), state: T_ESTIMATE };
    }
    return undefined;
  }

  private takeBatch(): Job[] | undefined {
    for (const queue of this.queues) {
      while (queue.length > 0 && (queue[0] as Job).gen !== this.gen) queue.shift();
      if (queue.length === 0) continue;
      const first = queue[0] as Job;
      const config = variantConfig((this.scope as MetricsScope).ev.merged, first.variant);
      const heavy = config.output.compress || config.output.removeComments;
      const maxFiles = heavy ? 1000 : 200;
      const maxBytes = (heavy ? 32 : 8) * 1024 * 1024;
      const u = (this.scope as MetricsScope).universe;
      const batch: Job[] = [];
      let bytes = 0;
      while (queue.length > 0 && batch.length < maxFiles && bytes < maxBytes) {
        const job = queue[0] as Job;
        if (job.variant !== first.variant || job.gen !== this.gen) break;
        queue.shift();
        if (this.cache.get(job.key)) {
          this.apply(job, this.cache.get(job.key) as { tokens: number; state: number });
          continue;
        }
        batch.push(job);
        bytes += Math.max(0, u.sizes[job.index] as number);
      }
      if (batch.length > 0) return batch;
      return this.takeBatch();
    }
    return undefined;
  }

  private async pump(): Promise<void> {
    if (this.busy || this.disposed || !this.scope) return;
    const batch = this.takeBatch();
    if (!batch) {
      this.onIdle();
      return;
    }
    this.busy = true;
    const scope = this.scope;
    const config = variantConfig(scope.ev.merged, (batch[0] as Job).variant);
    const files: CountFile[] = batch.map((job) => ({
      path: scope.universe.paths[job.index] as string,
      level: job.level,
    }));
    this.filesCounted += files.length;
    let results: CountResult[] = [];
    let failure: string | undefined;
    try {
      results = await this.call<CountResult[]>({ type: 'count', root: scope.universe.root, config, files });
    } catch (error) {
      failure = errorMessage(error);
      this.events.log('warn', `Token counting failed for ${files.length} files: ${failure}`);
    }
    this.busy = false;
    const byPath = new Map(results.map((r) => [r.path, r]));
    for (const job of batch) {
      const r = byPath.get(scope.universe.paths[job.index] as string);
      const value = r ? { tokens: r.tokens, state: r.state } : { tokens: 0, state: T_ERROR };
      if (r && cacheable(r.state)) this.cache.set(job.key, value);
      this.apply(job, value);
    }
    this.checkMeasures();
    this.emit(false);
    setImmediate(() => void this.pump());
  }

  private apply(job: Job, value: { tokens: number; state: number }): void {
    if (job.gen !== this.gen || job.variant !== 'current') return;
    if (this.states[job.index] === T_PENDING && bitGet((this.scope as MetricsScope).ev.inScope, job.index)) {
      this.pendingInScope--;
    }
    this.tokens[job.index] = value.tokens;
    this.states[job.index] = value.state;
  }

  private onIdle(): void {
    this.emit(true);
    const ev = this.scope?.ev;
    const limit = this.options.autoMeasureMaxFiles;
    if (!ev || this.autoMeasured || limit <= 0 || this.inScopeTotal === 0 || this.inScopeTotal > limit) return;
    this.autoMeasured = true;
    void (async () => {
      for (const id of TRANSFORM_IDS) if (!this.measures.has(id)) await this.startMeasure(id, true);
      void this.pump();
    })();
  }

  private emit(force: boolean): void {
    const scope = this.scope;
    if (!scope || this.updating) return;
    const now = Date.now();
    if (!force && now - this.lastEmit < EMIT_INTERVAL_MS) {
      this.emitTimer ??= setTimeout(
        () => {
          this.emitTimer = undefined;
          this.emit(true);
        },
        EMIT_INTERVAL_MS - (now - this.lastEmit),
      );
      return;
    }
    if (this.emitTimer) clearTimeout(this.emitTimer);
    this.emitTimer = undefined;
    this.lastEmit = now;
    this.events.tokens({
      universeRev: scope.universe.rev,
      rev: scope.ev.rev,
      tokens: this.tokens,
      states: this.states,
    });
    this.events.counting(
      this.pendingInScope > 0 ? { done: this.inScopeTotal - this.pendingInScope, total: this.inScopeTotal } : undefined,
    );
  }

  /** Current token count and state of one entry. */
  tokenOf(index: number): { tokens: number; state: number } {
    return { tokens: this.tokens[index] ?? 0, state: this.states[index] ?? T_NONE };
  }

  // ───────────── measurements ─────────────

  /** Measures one or all transforms for the files in scope. */
  async measure(transform: TransformId | 'all'): Promise<void> {
    const ids = transform === 'all' ? TRANSFORM_IDS : [transform];
    for (const id of ids) {
      this.requested.add(id);
      await this.startMeasure(id, false);
    }
    void this.pump();
  }

  private async startMeasure(id: TransformId, auto: boolean): Promise<void> {
    const scope = this.scope;
    if (!scope) return;
    const { universe: u, ev } = scope;
    const gen = this.gen;
    const variantLevels = id === 'compress' ? await scope.levelsWithCompress(!ev.merged.output.compress) : ev.levels;
    if (gen !== this.gen) return;
    const sigs = this.signatures(variantConfig(ev.merged, id));
    const files: number[] = [];
    for (let i = 0; i < u.paths.length; i++) {
      if (!bitGet(ev.inScope, i)) continue;
      files.push(i);
      const level = variantLevels[i] as number;
      const key = this.keyOf(i, sigs[level] as string);
      if (this.resolveLocal(i, level, key, true)) continue;
      this.queues[auto ? 3 : 1]?.push({ gen, index: i, level, variant: id, key });
    }
    const state: MeasureState = { id, auto, gen, files, variantLevels, sigs };
    this.measures.set(id, state);
    this.events.transform(this.measureReport(state, 'measuring'));
    this.checkMeasures();
  }

  private variantValue(m: MeasureState, index: number): { tokens: number; state: number } | undefined {
    const level = m.variantLevels[index] as number;
    return this.resolveLocal(index, level, this.keyOf(index, m.sigs[level] as string), true);
  }

  private measureReport(m: MeasureState, state: TransformMeasure['state']): TransformMeasure {
    const isOn = Boolean((this.scope as MetricsScope).ev.merged.output[m.id]);
    let done = 0;
    let current = 0;
    let variant = 0;
    let changed = 0;
    const diffs: { path: string; off: number; on: number }[] = [];
    for (const i of m.files) {
      const v = this.variantValue(m, i);
      const c = this.states[i] === T_PENDING ? undefined : { tokens: this.tokens[i] as number };
      if (!v || !c) continue;
      done++;
      current += c.tokens;
      variant += v.tokens;
      if (c.tokens !== v.tokens) {
        changed++;
        const off = isOn ? v.tokens : c.tokens;
        const on = isOn ? c.tokens : v.tokens;
        diffs.push({ path: (this.scope as MetricsScope).universe.paths[i] as string, off, on });
      }
    }
    diffs.sort((a, b) => Math.abs(b.on - b.off) - Math.abs(a.on - a.off));
    return {
      id: m.id,
      state,
      offTokens: isOn ? variant : current,
      onTokens: isOn ? current : variant,
      files: changed,
      top: diffs.slice(0, TOP_FILES),
      progress: { done, total: m.files.length },
    };
  }

  private checkMeasures(): void {
    for (const m of Array.from(this.measures.values())) {
      if (m.gen !== this.gen) continue;
      const report = this.measureReport(m, 'measuring');
      if (report.progress && report.progress.done === report.progress.total) {
        this.measures.delete(m.id);
        if (!m.auto) this.requested.delete(m.id);
        this.events.transform({ ...report, state: 'done', progress: undefined });
      }
    }
  }

  // ───────────── single file preview ─────────────

  async processed(path: string, variant: TransformVariant): Promise<ProcessedResult> {
    const scope = this.scope;
    if (!scope) return { skipped: 'not-ready' };
    const index = scope.universe.index.get(path);
    if (index === undefined || scope.universe.kinds[index] !== KIND_FILE) return { skipped: 'not-found' };
    const v: Variant = variant === 'current' ? 'current' : variant.toggle;
    const config = variantConfig(scope.ev.merged, v);
    let level = scope.ev.levels[index] as number;
    if (v === 'compress') level = (await scope.levelsWithCompress(config.output.compress))[index] as number;
    const reply = await this.call<ProcessedReply>({
      type: 'processed',
      root: scope.universe.root,
      config,
      file: { path, level },
    });
    return reply;
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    if (this.emitTimer) clearTimeout(this.emitTimer);
    this.cache.dispose();
    await this.cache.flush();
    const worker = this.worker;
    this.worker = undefined;
    for (const call of this.calls.values()) call.reject(new Error('disposed'));
    this.calls.clear();
    await worker?.terminate();
  }
}
