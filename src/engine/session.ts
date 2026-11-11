// One engine session for one root folder: owns the cache, the current universe and scope, token counting and
// verification, and answers the methods of engineProtocol.ts.
import { bitGet } from '../shared/bits';
import type {
  ConfigureParams,
  ConfigureResult,
  EngineEvent,
  EngineOptions,
  EngineStatusEvent,
  ExplainParams,
  ExplainRaw,
  InitParams,
  InitResult,
  PreviewParams,
  PreviewResult,
  ProcessedParams,
  ProcessedResult,
} from '../shared/engineProtocol';
import type { RepomixConfig, TransformId } from '../shared/model';
import { KIND_FILE } from '../shared/model';
import { configIssues } from './configIssues';
import { GlobRunner } from './globRuns';
import { Metrics } from './metrics';
import { loadRepomix, type MergedConfig, type RepomixApi } from './repomixAdapter';
import { type Evaluation, Scope } from './scope';
import { SnapFs } from './snapFs';
import { buildUniverse, bulkKey, scan, toUniverseData, type Universe } from './universe';
import { errorMessage } from './util';

const VERIFY_DELAY_MS = 1000;
const VERIFY_SAMPLES = 20;

export interface SessionDeps {
  /** Location of the bundled worker (dist/metricsWorker.mjs). */
  workerUrl: URL;
  /** Repomix entry to load instead of resolving it (tests). */
  repomixEntry?: string;
  /** Delay between the last configure and verification. */
  verifyDelayMs?: number;
  /** Resolves when everything emitted so far has left the process (see main.ts). */
  drain?: () => Promise<void>;
}

type Status = EngineStatusEvent & { verify: NonNullable<EngineStatusEvent['verify']> };

interface Pending {
  params: ConfigureParams;
  merged: MergedConfig;
}

export class Session {
  private rx!: RepomixApi;
  private snap!: SnapFs;
  private runner!: GlobRunner;
  private metrics!: Metrics;
  private options!: EngineOptions;
  private root = '';

  private universe: Universe | undefined;
  private scope: Scope | undefined;
  private scopeKey: string | undefined;
  private needScan = true;
  private ev: Evaluation | undefined;
  private last: Pending | undefined;
  private pending: Pending | undefined;
  private chain: Promise<unknown> = Promise.resolve();
  private universeRev = 0;
  private scopeRev = 0;
  private status: Status = { phase: 'ready', verify: 'off' };
  private verifyTimer: NodeJS.Timeout | undefined;
  private verifying = false;
  private verifyAgain = false;

  constructor(
    private readonly emit: (event: EngineEvent) => void,
    private readonly deps: SessionDeps,
  ) {}

  private log(level: 'debug' | 'info' | 'warn' | 'error', message: string): void {
    this.emit({ event: 'log', level, message });
  }

  private setStatus(patch: Partial<Status>): void {
    this.status = { ...this.status, ...patch };
    for (const key of Object.keys(this.status) as (keyof Status)[])
      if (this.status[key] === undefined) delete this.status[key];
    this.emit({ event: 'status', data: { ...this.status } });
  }

  /** Runs `fn` after everything queued before it; scans and evaluations never overlap. */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn);
    this.chain = run.catch(() => undefined);
    return run;
  }

  async init(params: InitParams): Promise<InitResult> {
    this.rx = await loadRepomix(this.deps.repomixEntry);
    this.root = params.root;
    this.options = { ...params.options };
    this.snap = new SnapFs(params.root, this.options.maxFiles);
    this.runner = new GlobRunner(this.rx, this.snap);
    this.metrics = new Metrics({
      rx: this.rx,
      workerUrl: this.deps.workerUrl,
      cacheFile: params.cacheFile,
      events: {
        tokens: (data) => this.emit({ event: 'tokens', data }),
        counting: (counting) => this.setStatus({ counting }),
        transform: (data) => this.emit({ event: 'transform', data }),
        log: (level, message) => this.log(level, message),
      },
    });
    await this.metrics.init(this.options);
    this.setStatus({ phase: 'ready', verify: this.options.verify ? 'pending' : 'off' });
    return { repomixVersion: this.rx.version, nodeVersion: process.version };
  }

  async loadScriptConfig(params: { file: string }): Promise<{ config?: RepomixConfig; error?: string }> {
    try {
      const config = await this.rx.loadFileConfig(this.root, params.file);
      // Functions and other non-JSON values cannot cross the IPC boundary or be shown; drop them.
      return { config: JSON.parse(JSON.stringify(config)) as RepomixConfig };
    } catch (error) {
      return { error: errorMessage(error) };
    }
  }

  async configure(params: ConfigureParams): Promise<ConfigureResult> {
    let merged: MergedConfig;
    try {
      merged = this.rx.mergeConfigs(this.root, params.config, {});
    } catch (error) {
      return { issues: configIssues(error) };
    }
    this.pending = { params, merged };
    await this.serial(() => this.flush(true));
    return { issues: [] };
  }

  async rescan(params: { paths?: string[] }): Promise<void> {
    this.snap.invalidate(params.paths);
    this.needScan = true;
    if (!this.last) return;
    this.pending ??= this.last;
    await this.serial(() => this.flush(true));
  }

  /** Evaluates the latest pending config; calls that were overtaken by a newer configure find nothing to do. */
  private async flush(verifyAfter: boolean): Promise<void> {
    const next = this.pending;
    if (!next) return;
    this.pending = undefined;
    try {
      const key = bulkKey(next.merged);
      if (this.needScan || !this.scope || key !== this.scopeKey) await this.rebuild(next.merged);
      const scope = this.scope as Scope;
      const ev = await scope.evaluate(++this.scopeRev, next.params.rev, next.merged, next.params.rules);
      this.ev = ev;
      this.last = next;
      if (ev.frontier.size > 0) this.log('debug', `Evaluation needed ${ev.frontier.size} unread folder(s)`);
      this.emit({
        event: 'scope',
        data: {
          universeRev: scope.universe.rev,
          rev: ev.rev,
          flags: ev.flags,
          levels: ev.levels,
          rules: ev.ruleSets,
          sources: ev.sources,
        },
        configRev: next.params.rev,
        sources: ev.sourceInfo,
      });
      this.setStatus({ phase: 'ready', error: undefined });
      void this.metrics.update({
        universe: scope.universe,
        ev,
        levelsWithCompress: (compress) => scope.levelsFor(ev.merged.output.patterns ?? [], compress),
      });
      if (verifyAfter) this.scheduleVerify();
    } catch (error) {
      this.setStatus({ phase: 'error', error: errorMessage(error) });
      throw error;
    }
  }

  /** Scans with the bulk inputs of `merged` and builds a new universe and scope. */
  private async rebuild(merged: MergedConfig): Promise<void> {
    this.setStatus({ phase: 'scanning' });
    const started = performance.now();
    await scan(this.rx, this.snap, this.runner, merged);
    const universe = await buildUniverse(this.snap, ++this.universeRev);
    this.universe = universe;
    this.emit({ event: 'universe', data: toUniverseData(universe) });
    await this.deps.drain?.();
    const scope = new Scope(this.rx, this.snap, this.runner, universe, merged);
    await scope.prepare();
    this.scope = scope;
    this.scopeKey = bulkKey(merged);
    this.needScan = false;
    this.setStatus({ limitHit: universe.truncated ? this.options.maxFiles : undefined });
    this.log('info', `Scanned ${universe.paths.length} entries in ${Math.round(performance.now() - started)} ms`);
  }

  async preview(params: PreviewParams): Promise<PreviewResult> {
    const { scope, ev } = this;
    if (!scope || !ev) return { universeRev: this.universe?.rev ?? 0, error: 'No scope has been evaluated yet.' };
    try {
      return await scope.preview(ev, params);
    } catch (error) {
      return { universeRev: scope.universe.rev, error: errorMessage(error) };
    }
  }

  explain(params: ExplainParams): ExplainRaw {
    const { scope, ev } = this;
    if (!scope || !ev) {
      return {
        path: params.path,
        found: false,
        isDir: false,
        flags: 0,
        tokenState: 0,
        tokens: 0,
        reasons: [],
        includedBy: [],
        siblings: {},
      };
    }
    const index = scope.universe.index.get(params.path);
    const token = index === undefined ? { tokens: 0, state: 0 } : this.metrics.tokenOf(index);
    return scope.explain(ev, params.path, token.state, token.tokens);
  }

  processed(params: ProcessedParams): Promise<ProcessedResult> {
    return this.metrics.processed(params.path, params.variant);
  }

  measure(params: { transform: TransformId | 'all' }): void {
    void this.metrics.measure(params.transform);
  }

  setOptions(params: Partial<EngineOptions>): void {
    const before = this.options;
    this.options = { ...before, ...params };
    this.snap.maxFiles = this.options.maxFiles;
    this.metrics.setOptions(this.options);
    if (params.verify !== undefined && params.verify !== before.verify) {
      if (this.options.verify) this.scheduleVerify();
      else {
        if (this.verifyTimer) clearTimeout(this.verifyTimer);
        this.setStatus({ verify: 'off', verifyDetail: undefined });
      }
    }
    if (this.options.maxFiles > before.maxFiles && this.universe?.truncated) void this.rescan({});
  }

  // ───────────── verification ─────────────

  private scheduleVerify(): void {
    if (!this.options.verify) return;
    this.setStatus({ verify: 'pending', verifyDetail: undefined });
    if (this.verifyTimer) clearTimeout(this.verifyTimer);
    this.verifyTimer = setTimeout(() => {
      this.verifyTimer = undefined;
      void this.verify();
    }, this.deps.verifyDelayMs ?? VERIFY_DELAY_MS);
  }

  /** Files Repomix packs that the scope misses, and files the scope shows that Repomix does not pack. */
  private async difference(ev: Evaluation): Promise<{ missing: string[]; extra: string[] } | undefined> {
    const real = new Set(await this.metrics.search(this.root, ev.merged));
    const u = (this.scope as Scope).universe;
    const ours = new Set<string>();
    for (let i = 0; i < u.paths.length; i++) {
      if (u.kinds[i] === KIND_FILE && bitGet(ev.inScope, i)) ours.add(u.paths[i] as string);
    }
    const missing = [...real].filter((p) => !ours.has(p));
    const extra = [...ours].filter((p) => !real.has(p));
    if (missing.length === 0 && extra.length === 0) return undefined;
    return { missing: missing.slice(0, VERIFY_SAMPLES), extra: extra.slice(0, VERIFY_SAMPLES) };
  }

  /**
   * Compares the scope with Repomix's own search on disk. A difference is usually a stale cache, so it rescans
   * once; a difference that survives the rescan is reported. Results for a scope that was replaced meanwhile are
   * dropped (the newer scope schedules its own verification).
   */
  private async verify(): Promise<void> {
    if (this.verifying) {
      this.verifyAgain = true;
      return;
    }
    this.verifying = true;
    try {
      let ev = this.ev;
      if (!ev) return;
      let diff = await this.difference(ev);
      if (this.ev !== ev) return;
      if (diff) {
        this.log('info', `Verification found ${diff.missing.length + diff.extra.length} difference(s); rescanning`);
        await this.serial(async () => {
          this.snap.invalidate();
          this.needScan = true;
          this.pending ??= this.last;
          await this.flush(false);
        });
        ev = this.ev;
        if (!ev) return;
        diff = await this.difference(ev);
        if (this.ev !== ev) return;
      }
      if (diff) this.log('warn', `Scope differs from Repomix: ${JSON.stringify(diff)}`);
      this.setStatus(diff ? { verify: 'mismatch', verifyDetail: diff } : { verify: 'ok', verifyDetail: undefined });
    } catch (error) {
      this.log('warn', `Verification failed: ${errorMessage(error)}`);
    } finally {
      this.verifying = false;
      if (this.verifyAgain) {
        this.verifyAgain = false;
        void this.verify();
      }
    }
  }

  /** Number of files handed to the worker for counting so far (diagnostics; tests use it to prove cache reuse). */
  get filesCounted(): number {
    return this.metrics.filesCounted;
  }

  async dispose(): Promise<void> {
    if (this.verifyTimer) clearTimeout(this.verifyTimer);
    await this.metrics?.dispose();
  }

  /** Writes the token cache synchronously (process exit). */
  flushCacheSync(): void {
    this.metrics?.cache.flushSync();
  }
}
