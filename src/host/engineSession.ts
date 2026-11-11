// The engine as the controller sees it: one process for the active root, its status, and the latest universe,
// scope and token arrays (raw for the host, converted once for the webviews).
import { createHash } from 'node:crypto';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { EngineEvent, EngineMethod, EngineRule } from '../shared/engineProtocol';
import {
  type ConfigIssue,
  type EngineStatus,
  type FileLevel,
  LEVEL_COMPRESS,
  LEVEL_TREE_ONLY,
  type RepomixConfig,
  type ScopeData,
  type SourceInfo,
  type TokenData,
  type TransformReport,
  type UniverseData,
} from '../shared/model';
import type { HostToWeb, WireScope, WireTokens, WireUniverse } from '../shared/protocol';
import type { Disposable, Logger } from './emitter';
import type { EngineLike, EngineParams, EngineResult } from './engineClient';
import type { Translate } from './l10n';
import type { Settings } from './settings';
import { mergeStatus, type ScopeTotals, scopeTotals } from './stateModel';
import { toWireScope, toWireTokens, toWireUniverse } from './wire';

const t: Translate = vscode.l10n.t;
const SCOPE_WAIT_MS = 30_000;

export interface EngineSessionDeps {
  log: Logger;
  settings: Settings;
  /** Global storage folder; the token cache goes below it. */
  storageDir: string;
  broadcast: (message: HostToWeb) => void;
  /** Whether a webview is on screen; without one the engine stops after a while. */
  anyVisible: () => boolean;
  /** What `configure` sends: the effective config and every rule line. */
  configuration: () => { config: RepomixConfig; rules: EngineRule[] } | undefined;
  /** Runs after `init` and before the first `configure`, e.g. to load a script config. */
  afterInit: () => Promise<void>;
  /** Status, sources, issues or transforms changed. */
  changed: () => void;
  /** Token counts changed (the status bar follows). */
  tokensChanged: () => void;
}

interface Waiter {
  resolve: () => void;
  reject: (error: Error) => void;
}

export class EngineSession implements Disposable {
  private engine: EngineLike;
  private subscriptions: Disposable[] = [];
  private root: string | undefined;
  private initialized = false;
  private initWaiters: Waiter[] = [];
  private scopeWaiters: Waiter[] = [];
  private configRev = 0;

  status: EngineStatus = { phase: 'off', verify: 'off' };
  sources: SourceInfo[] = [];
  issues: ConfigIssue[] = [];
  transforms: TransformReport = {};
  private universe: UniverseData | undefined;
  private scope: ScopeData | undefined;
  private tokens: TokenData | undefined;
  private wire: { universe?: WireUniverse; scope?: WireScope; tokens?: WireTokens } = {};
  private pathIndex: { rev: number; map: Map<string, number> } | undefined;

  constructor(
    createEngine: () => EngineLike,
    private readonly deps: EngineSessionDeps,
  ) {
    this.engine = createEngine();
    this.subscribe();
  }

  get ready(): boolean {
    return this.initialized;
  }

  get running(): boolean {
    return this.engine.running;
  }

  private subscribe(): void {
    this.subscriptions = [
      this.engine.onStarted(() => void this.initialize()),
      this.engine.onStopped((info) => {
        this.initialized = false;
        if (info.error) {
          this.status = { phase: 'error', error: info.error, verify: 'off' };
          this.rejectWaiters(new Error(info.error));
        } else if (info.restarting) {
          this.status = { ...this.status, phase: 'starting' };
        } else {
          const { counting: _, ...rest } = this.status;
          this.status = { ...rest, phase: 'off', verify: 'off' };
          this.rejectWaiters(new Error(t('The scope engine stopped.')));
        }
        this.deps.changed();
      }),
      this.engine.onEvent((event) => this.handleEvent(event)),
    ];
  }

  /** Points the session at another root (or none): the engine stops and every array is dropped. */
  setRoot(root: string | undefined): void {
    this.engine.stop();
    this.clear(t('The root folder changed.'));
    this.root = root;
    this.status = { phase: 'off', verify: 'off' };
  }

  private clear(reason: string): void {
    this.initialized = false;
    this.universe = undefined;
    this.scope = undefined;
    this.tokens = undefined;
    this.wire = {};
    this.pathIndex = undefined;
    this.sources = [];
    this.issues = [];
    this.transforms = {};
    this.rejectWaiters(new Error(reason));
  }

  /** Test seam: swap the engine implementation and start it again when it was running or is wanted. */
  replaceEngine(createEngine: () => EngineLike, start: boolean): void {
    for (const s of this.subscriptions) s.dispose();
    this.engine.dispose();
    this.clear(t('The scope engine was replaced.'));
    this.engine = createEngine();
    this.subscribe();
    this.status = { phase: 'off', verify: 'off' };
    if (start) this.start();
    this.deps.changed();
  }

  start(): void {
    if (!this.root || this.engine.running) return;
    this.status = { phase: 'starting', verify: 'off' };
    this.deps.changed();
    this.engine.start();
    // Started for the status bar, an Explorer command or a preview: it still stops when nobody looks.
    if (!this.deps.anyVisible()) this.engine.scheduleIdleStop();
  }

  restart(): void {
    this.engine.stop();
    this.clear(t('The scope engine was restarted.'));
    this.status = { phase: 'off', verify: 'off' };
    this.start();
    this.deps.changed();
  }

  /** A webview was shown or hidden. */
  visibilityChanged(): void {
    if (this.deps.anyVisible()) {
      this.engine.cancelIdle();
      if (this.status.phase !== 'error') this.start();
    } else {
      this.engine.scheduleIdleStop();
    }
  }

  private cacheFile(root: string): string {
    const hash = createHash('sha1').update(root).digest('hex').slice(0, 16);
    return path.join(this.deps.storageDir, 'token-cache', `${hash}.json`);
  }

  private async initialize(): Promise<void> {
    const root = this.root;
    if (!root) return;
    try {
      const cacheFile = this.cacheFile(root);
      await vscode.workspace.fs.createDirectory(vscode.Uri.file(path.dirname(cacheFile)));
      const result = await this.engine.request('init', { root, cacheFile, options: this.deps.settings.engineOptions });
      if (this.root !== root) return;
      this.initialized = true;
      this.status = {
        phase: 'scanning',
        verify: this.deps.settings.values.verifyWithRepomix ? 'pending' : 'off',
        repomixVersion: result.repomixVersion,
      };
      this.deps.log.info(`Engine ready: Repomix ${result.repomixVersion}, Node ${result.nodeVersion}`);
      for (const waiter of this.initWaiters.splice(0)) waiter.resolve();
      await this.deps.afterInit();
      this.deps.changed();
      await this.configure();
    } catch (error) {
      const message = (error as Error).message;
      this.deps.log.error(`Engine init failed: ${message}`);
      this.status = { phase: 'error', error: message, verify: 'off' };
      this.rejectWaiters(error as Error);
      this.deps.changed();
    }
  }

  private rejectWaiters(error: Error): void {
    for (const waiter of this.initWaiters.splice(0)) waiter.reject(error);
    for (const waiter of this.scopeWaiters.splice(0)) waiter.reject(error);
  }

  /** Resolves once the engine answered `init`, starting it when needed. */
  whenInitialized(): Promise<void> {
    if (this.initialized) return Promise.resolve();
    if (!this.root) return Promise.reject(new Error(t('Open a folder first.')));
    if (this.status.phase === 'error' && !this.engine.running) {
      return Promise.reject(new Error(this.status.error ?? t('The scope engine is not running.')));
    }
    const promise = new Promise<void>((resolve, reject) => this.initWaiters.push({ resolve, reject }));
    this.start();
    return promise;
  }

  /** Resolves once a scope for the current universe is known (needed for explain and tree actions). */
  async whenScope(): Promise<void> {
    await this.whenInitialized();
    if (this.scope && this.universe && this.scope.universeRev === this.universe.rev) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        new Promise<void>((resolve, reject) => this.scopeWaiters.push({ resolve, reject })),
        new Promise<void>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error(t('The scan is taking too long. Try again in a moment.'))),
            SCOPE_WAIT_MS,
          );
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** Waits for `init`, then sends the request. */
  async request<M extends EngineMethod>(method: M, params: EngineParams<M>): Promise<EngineResult<M>> {
    await this.whenInitialized();
    return this.engine.request(method, params);
  }

  /** Script configs are only loaded once the engine runs; activation never starts it just for that. */
  async loadScriptConfig(file: string): Promise<{ config?: RepomixConfig; error?: string }> {
    if (!this.initialized) return {};
    return this.engine.request('loadScriptConfig', { file });
  }

  async configure(): Promise<void> {
    const configuration = this.deps.configuration();
    if (!this.initialized || !configuration) return;
    const rev = ++this.configRev;
    try {
      const result = await this.engine.request('configure', { rev, ...configuration });
      if (rev !== this.configRev) return;
      this.issues = result.issues;
      this.deps.changed();
    } catch (error) {
      this.deps.log.warn(`configure failed: ${(error as Error).message}`);
    }
  }

  setOptions(): void {
    if (!this.initialized) return;
    this.engine.request('setOptions', this.deps.settings.engineOptions).catch(() => undefined);
  }

  /** Forgets cached listings for these absolute paths (all when undefined). Does nothing before `init`. */
  rescan(paths?: string[]): void {
    if (!this.initialized) return;
    this.engine
      .request('rescan', paths ? { paths } : {})
      .catch((error: Error) => this.deps.log.warn(`rescan failed: ${error.message}`));
  }

  private handleEvent(event: EngineEvent): void {
    switch (event.event) {
      case 'universe':
        this.universe = event.data;
        this.pathIndex = undefined;
        this.wire.universe = toWireUniverse(event.data);
        this.deps.broadcast({ type: 'universe', data: this.wire.universe });
        break;
      case 'scope':
        // A newer configure is on its way; its scope replaces this one.
        if (event.configRev < this.configRev) return;
        this.scope = event.data;
        this.sources = event.sources;
        this.wire.scope = toWireScope(event.data);
        this.deps.broadcast({ type: 'scope', data: this.wire.scope });
        if (this.universe && event.data.universeRev === this.universe.rev) {
          for (const waiter of this.scopeWaiters.splice(0)) waiter.resolve();
        }
        this.deps.changed();
        break;
      case 'tokens':
        this.tokens = event.data;
        this.wire.tokens = toWireTokens(event.data);
        this.deps.broadcast({ type: 'tokens', data: this.wire.tokens });
        this.deps.tokensChanged();
        break;
      case 'status':
        this.status = mergeStatus(this.status, event.data);
        this.deps.changed();
        break;
      case 'transform':
        this.transforms = { ...this.transforms, [event.data.id]: event.data };
        this.deps.changed();
        break;
      case 'log':
        break;
    }
  }

  /** The arrays for an `init` message; scope and tokens only when they belong to the current universe. */
  initPayload(): { universe?: WireUniverse; scope?: WireScope; tokens?: WireTokens } {
    const rev = this.universe?.rev;
    return {
      ...(this.wire.universe ? { universe: this.wire.universe } : {}),
      ...(this.wire.scope && this.scope?.universeRev === rev ? { scope: this.wire.scope } : {}),
      ...(this.wire.tokens && this.tokens?.universeRev === rev ? { tokens: this.wire.tokens } : {}),
    };
  }

  totals(): ScopeTotals | undefined {
    return scopeTotals(this.universe, this.scope, this.tokens);
  }

  /** The detail level the current scope gives a path, if the path is known. */
  levelAt(relative: string): FileLevel | undefined {
    const { universe, scope } = this;
    if (!universe || !scope || scope.universeRev !== universe.rev) return undefined;
    if (this.pathIndex?.rev !== universe.rev) {
      this.pathIndex = { rev: universe.rev, map: new Map(universe.paths.map((p, i) => [p, i])) };
    }
    const index = this.pathIndex.map.get(relative);
    if (index === undefined) return undefined;
    const level = scope.levels[index];
    return level === LEVEL_TREE_ONLY ? 'treeOnly' : level === LEVEL_COMPRESS ? 'compress' : 'full';
  }

  get universeRev(): number {
    return this.universe?.rev ?? 0;
  }

  dispose(): void {
    for (const s of this.subscriptions) s.dispose();
    this.engine.dispose();
    this.rejectWaiters(new Error(t('Repomix Studio is shutting down.')));
  }
}
