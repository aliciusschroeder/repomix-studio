import * as path from 'node:path';
import * as vscode from 'vscode';
import { settingAt } from '../shared/catalog';
import { cloneConfig } from '../shared/configOps';
import type { ExplainRaw, ProcessedResult, TransformVariant } from '../shared/engineProtocol';
import { formatCount } from '../shared/format';
import type {
  ExplainResult,
  FileLevel,
  PackMode,
  RootCandidate,
  SourceId,
  StudioState,
  TransformId,
} from '../shared/model';
import { withoutHidden } from '../shared/patterns';
import type { HostToWeb, OpenTarget, Toast, WebToHost } from '../shared/protocol';
import { type ConfigSnapshot, ConfigStore } from './configStore';
import { readOptional, showFile } from './editors';
import type { EngineLike } from './engineClient';
import { EngineSession } from './engineSession';
import {
  DismissalCounter,
  dismissalKey,
  OFFER_AFTER_DISMISSALS,
  sanitizeDismissals,
  undismissed,
} from './hintDismissals';
import type { Translate } from './l10n';
import type { PackService } from './packService';
import { ignoreFilePath, relativeInside, resolveInside } from './paths';
import type { PreviewProvider } from './preview';
import { pickBudget, pickRootFolder, pickScopeAction } from './prompts';
import { applyIgnoreFileEdits, type IgnoreFileEdit } from './repomixignore';
import { candidateContaining } from './rootModel';
import type { Roots } from './roots';
import {
  applyRuleOp,
  deriveRules,
  emptyMemory,
  findRule,
  type RuleMemory,
  ruleHint,
  type RuleOp,
  reconcile,
  sanitizeMemory,
  toEngineRules,
} from './rules';
import {
  type ActionPlan,
  buildScopeActions,
  isIncluded,
  levelEdits,
  planScopeAction,
  primaryAction,
  ROOT_IGNORE_FILE,
  type ScopeContext,
  type StudioEdit,
  sourceConfigKey,
} from './scopeActions';
import type { Settings } from './settings';
import type { StudioSettings } from './settingsModel';
import { budgetOf, historyStateOf } from './stateModel';
import type { StatusBar } from './statusBar';
import type { ViewClient, ViewHub, ViewSink } from './views';
import { RootWatcher } from './watch';
import { toWirePreview } from './wire';

const t: Translate = vscode.l10n.t;
const HISTORY_LIMIT = 50;

/** Where a change came from. Changes that did not come from the panel's own controls get a toast with Undo. */
export type Origin = 'panel' | 'tick' | 'explorer' | 'context';

interface Snapshot {
  config: ConfigSnapshot;
  memory: RuleMemory;
  /** Root-relative ignore files touched by the change, with their text (undefined = file absent). */
  ignoreFiles: Record<string, string | undefined>;
}

interface HistoryEntry {
  label: string;
  before: Snapshot;
  after: Snapshot;
}

export interface StudioDeps {
  context: vscode.ExtensionContext;
  log: vscode.LogOutputChannel;
  settings: Settings;
  roots: Roots;
  hub: ViewHub;
  pack: PackService;
  preview: PreviewProvider;
  statusBar: StatusBar;
  createEngine: () => EngineLike;
}

/** Workspace state key of the hints dismissed on single rules of a root. */
const dismissedKey = (root: string) => `repomixStudio.dismissedHints:${root}`;

const sameSnapshot = (a: Snapshot, b: Snapshot): boolean => JSON.stringify(a) === JSON.stringify(b);

const cloneMemory = (memory: RuleMemory): RuleMemory => JSON.parse(JSON.stringify(memory)) as RuleMemory;

export class Studio implements ViewSink, vscode.Disposable {
  private store: ConfigStore | undefined;
  private memory: RuleMemory = emptyMemory();
  /** Switched-off rules per root when they are not remembered in workspace state. */
  private readonly memoryByRoot = new Map<string, RuleMemory>();
  /** `dismissalKey`s of hints dismissed on single rules of the current root. */
  private dismissed = new Set<string>();
  private readonly dismissals = new DismissalCounter();
  private watcher: RootWatcher | undefined;
  private watchingFiles = false;

  private readonly session: EngineSession;
  private stateRev = 0;
  private undoStack: HistoryEntry[] = [];
  private redoStack: HistoryEntry[] = [];
  private nextToastId = 1;
  private readonly toastEntries = new Map<number, HistoryEntry>();
  private queue: Promise<unknown> = Promise.resolve();
  private stateScheduled = false;
  private pendingReveal: HostToWeb | undefined;
  private trustOverride: boolean | undefined;
  private readonly contextKeys = new Map<string, boolean>();
  private readonly disposables: vscode.Disposable[] = [];

  constructor(private readonly deps: StudioDeps) {
    this.session = new EngineSession(deps.createEngine, {
      log: deps.log,
      settings: deps.settings,
      storageDir: deps.context.globalStorageUri.fsPath,
      broadcast: (message) => deps.hub.broadcast(message),
      anyVisible: () => deps.hub.anyVisible,
      configuration: () =>
        this.store ? { config: this.store.effective, rules: toEngineRules(this.memory) } : undefined,
      afterInit: () => this.reloadScriptConfig(),
      changed: () => this.pushState(),
      tokensChanged: () => this.updateStatusBar(),
    });
    this.disposables.push(
      deps.roots.onDidChangeRoot((root) => void this.enqueue(() => this.switchRoot(root))),
      deps.roots.onDidChangeCandidates(() => this.pushState()),
      deps.settings.onDidChange((values) => this.settingsChanged(values)),
      deps.pack.onDidChange(() => this.pushState()),
      vscode.workspace.onDidGrantWorkspaceTrust(() => void this.trustChanged()),
      vscode.workspace.onDidChangeWorkspaceFolders(() => void deps.roots.refresh()),
    );
  }

  // ───────────────────────────── Lifecycle ─────────────────────────────

  /** Finds the root and reads its config. Starts the engine only when `scan.onStartup` asks for it. */
  async activate(): Promise<void> {
    await this.deps.roots.refresh();
    await this.idle();
    if (!this.store) await this.enqueue(() => this.switchRoot(this.deps.roots.current));
  }

  isTrusted(): boolean {
    return this.trustOverride ?? vscode.workspace.isTrusted;
  }

  /** Test seam: pretend the workspace is (not) trusted; `undefined` goes back to VS Code's answer. */
  async setTrustOverride(value: boolean | undefined): Promise<void> {
    this.trustOverride = value;
    await this.trustChanged();
  }

  private async trustChanged(): Promise<void> {
    await this.enqueue(async () => {
      if (this.store) await this.store.load();
      this.afterConfigChange();
    });
  }

  /** Test seam: replace the engine (e.g. with a fake) and restart it when it is needed. */
  replaceEngine(createEngine: () => EngineLike): void {
    this.session.replaceEngine(createEngine, this.engineWanted());
  }

  /** Script configs need the engine; once it runs, the config is read again. */
  private async reloadScriptConfig(): Promise<void> {
    const store = this.store;
    if (store?.source.format !== 'script') return;
    await store.load();
    this.memory = reconcile(this.memory, store.effective);
  }

  private engineWanted(): boolean {
    return !!this.store && (this.deps.hub.anyVisible || this.deps.settings.values.scanOnStartup);
  }

  private async switchRoot(root: RootCandidate | undefined): Promise<void> {
    this.watcher?.dispose();
    this.watcher = undefined;
    this.session.setRoot(root?.path);
    this.undoStack = [];
    this.redoStack = [];
    this.toastEntries.clear();
    this.deps.pack.reset();
    if (!root) {
      this.store = undefined;
      this.memory = emptyMemory();
      this.dismissed = new Set();
    } else {
      const store = new ConfigStore({
        root: root.path,
        settings: () => this.deps.settings.values,
        state: this.deps.context.workspaceState,
        log: this.deps.log,
        isTrusted: () => this.isTrusted(),
        loadScript: (file) => this.session.loadScriptConfig(file),
        t,
      });
      this.store = store;
      await store.load();
      this.memory = reconcile(this.loadMemory(root.path), store.effective);
      this.dismissed = new Set(sanitizeDismissals(this.deps.context.workspaceState.get(dismissedKey(root.path))));
      this.watchRoot(root.path);
      this.deps.log.info(`Root: ${root.path}`);
    }
    this.updateContextKeys();
    for (const client of this.deps.hub.readyClients) this.sendInit(client);
    if (this.engineWanted()) this.session.start();
    this.pushState();
  }

  private watchRoot(root: string): void {
    this.watcher?.dispose();
    this.watchingFiles = this.deps.settings.values.watchFiles;
    this.watcher = new RootWatcher(root, this.watchingFiles, {
      files: (paths) => this.filesChanged(paths),
      configFile: () => void this.configFileChanged(),
    });
  }

  dispose(): void {
    this.watcher?.dispose();
    this.session.dispose();
    for (const d of this.disposables) d.dispose();
  }

  // ───────────────────────────── Engine ─────────────────────────────

  async restartEngine(): Promise<void> {
    this.session.restart();
  }

  async rescan(): Promise<void> {
    if (!this.store) return;
    if (this.session.ready) this.session.rescan();
    else this.session.start();
  }

  private filesChanged(paths: string[] | undefined): void {
    const outputs = new Set(this.deps.pack.state.last?.outputFiles ?? []);
    const relevant = paths?.filter((p) => !outputs.has(p));
    if (relevant?.length === 0) return;
    this.deps.pack.markStale();
    this.session.rescan(relevant);
  }

  private async configFileChanged(): Promise<void> {
    await this.enqueue(async () => {
      const store = this.store;
      if (!store || !(await store.changedOnDisk())) return;
      const hadManual = store.staged?.mode === 'manual';
      await store.load();
      this.deps.log.info('Config file changed on disk; reloaded');
      // Snapshots no longer describe the file, so Undo would overwrite someone else's edit.
      this.undoStack = [];
      this.redoStack = [];
      this.toastEntries.clear();
      if (hadManual && !store.staged) {
        this.toast(t('The config file changed on disk, so the unsaved changes were discarded.'), 'warning');
      }
      this.afterConfigChange();
    });
  }

  /** Serializes changes so two quick clicks never edit the same text at the same time. */
  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queue.then(work, work);
    this.queue = next.catch(() => undefined);
    return next;
  }

  /** Waits for every queued change (used by tests). */
  async idle(): Promise<void> {
    await this.queue;
  }

  // ───────────────────────────── State ─────────────────────────────

  private loadMemory(root: string): RuleMemory {
    if (!this.deps.settings.values.rememberDisabledPatterns) return this.memoryByRoot.get(root) ?? emptyMemory();
    return sanitizeMemory(this.deps.context.workspaceState.get(`repomixStudio.rules:${root}`));
  }

  private persistMemory(): void {
    const root = this.store?.root;
    if (!root) return;
    if (this.deps.settings.values.rememberDisabledPatterns) {
      void this.deps.context.workspaceState.update(`repomixStudio.rules:${root}`, this.memory);
    } else {
      this.memoryByRoot.set(root, this.memory);
    }
  }

  // ───────────────────────────── Hints ─────────────────────────────

  /** Hides one hint on one rule; after a few dismissals of the same kind, offers to hide that kind everywhere. */
  private dismissHint(id: string, code: string): void {
    const store = this.store;
    const found = store && ruleHint(this.memory, store.effective, id, code);
    if (!store || !found) return;
    this.dismissed.add(dismissalKey(found.list, found.pattern, code));
    void this.deps.context.workspaceState.update(dismissedKey(store.root), [...this.dismissed]);
    this.pushState();
    if (this.dismissals.record(store.root, code)) void this.offerToHideHints(code, found.hint.message);
  }

  private async offerToHideHints(code: string, message: string): Promise<void> {
    const hide = t('Hide Everywhere');
    const choice = await vscode.window.showInformationMessage(
      t(
        'You dismissed the hint "{0}" {1} times. Hide this kind of hint for every rule and project?',
        message,
        OFFER_AFTER_DISMISSALS,
      ),
      hide,
      t('Keep Showing'),
    );
    if (choice === hide) await this.hideHintKind(code);
  }

  /** Adds a hint code to `repomixStudio.scope.hiddenHints`, where that setting is currently defined. */
  async hideHintKind(code: string): Promise<void> {
    const config = vscode.workspace.getConfiguration('repomixStudio');
    const inspected = config.inspect<unknown>('scope.hiddenHints');
    const inWorkspace = Array.isArray(inspected?.workspaceValue);
    const current = inWorkspace ? inspected?.workspaceValue : inspected?.globalValue;
    const codes = Array.isArray(current) ? current.filter((c): c is string => typeof c === 'string') : [];
    if (codes.includes(code)) return;
    await config.update(
      'scope.hiddenHints',
      [...codes, code],
      inWorkspace ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global,
    );
    this.toast(t('This kind of hint is hidden now. The setting Hidden Hints brings it back.'), 'info');
  }

  /** Brings back every hint dismissed on a single rule of the current root. */
  async showDismissedHints(): Promise<void> {
    const root = this.store?.root;
    const count = this.dismissed.size;
    if (!root || count === 0) {
      void vscode.window.showInformationMessage(t('No hints are dismissed in this folder.'));
      return;
    }
    this.dismissed = new Set();
    await this.deps.context.workspaceState.update(dismissedKey(root), undefined);
    this.pushState();
    void vscode.window.showInformationMessage(
      count === 1 ? t('1 dismissed hint is shown again.') : t('{0} dismissed hints are shown again.', count),
    );
  }

  buildState(): StudioState {
    const settings = this.deps.settings.values;
    const store = this.store;
    const config = store?.effective ?? {};
    const hasFolder = (vscode.workspace.workspaceFolders?.length ?? 0) > 0 || !!this.deps.roots.current;
    return {
      rev: ++this.stateRev,
      workspace: {
        hasFolder,
        trusted: this.isTrusted(),
        ...(this.deps.roots.current ? { root: this.deps.roots.current } : {}),
        candidates: this.deps.roots.candidates,
      },
      source: store?.source ?? { kind: 'none', scope: 'none' },
      config,
      issues: this.session.issues,
      pending: store?.pending ?? { mode: settings.writeMode, count: 0 },
      rules: deriveRules(this.memory, config, (hints, list, pattern) =>
        withoutHidden(undismissed(hints, list, pattern, this.dismissed), settings.hiddenHints),
      ),
      sources: this.session.sources,
      history: historyStateOf(this.undoStack, this.redoStack),
      engine: this.session.status,
      pack: this.deps.pack.state,
      transforms: this.session.transforms,
      budget: budgetOf(config, settings),
      prefs: this.deps.settings.prefs,
    };
  }

  /** Coalesces state pushes of one tick into one `state` message. */
  pushState(): void {
    if (this.stateScheduled) return;
    this.stateScheduled = true;
    queueMicrotask(() => {
      this.stateScheduled = false;
      const state = this.buildState();
      this.deps.hub.broadcast({ type: 'state', state });
      this.updateContextKeys();
      this.updateStatusBar();
    });
  }

  private updateStatusBar(): void {
    const settings = this.deps.settings.values;
    this.deps.statusBar.update({
      enabled: settings.statusBarEnabled,
      ...(this.store ? { root: this.store.root } : {}),
      ...(this.session.totals() ? { totals: this.session.totals() } : {}),
      budget: budgetOf(this.store?.effective ?? {}, settings),
      pack: this.deps.pack.state,
      numberFormat: settings.numberFormat,
    });
  }

  private setContextKey(key: string, value: boolean): void {
    if (this.contextKeys.get(key) === value) return;
    this.contextKeys.set(key, value);
    void vscode.commands.executeCommand('setContext', key, value);
  }

  private updateContextKeys(): void {
    const source = this.store?.source;
    this.setContextKey('repomixStudio.active', !!this.store);
    this.setContextKey('repomixStudio.packing', this.deps.pack.state.running);
    this.setContextKey('repomixStudio.hasConfigFile', source?.scope === 'project' && !!source.path);
    this.setContextKey('repomixStudio.hasOutput', (this.deps.pack.state.last?.outputFiles.length ?? 0) > 0);
  }

  private settingsChanged(values: StudioSettings): void {
    this.session.setOptions();
    if (this.store && values.watchFiles !== this.watchingFiles) this.watchRoot(this.store.root);
    if (values.scanOnStartup) this.session.start();
    this.pushState();
  }

  /** After the effective config changed: rules, state, engine, previews and the last pack result follow. */
  private afterConfigChange(): void {
    if (this.store) this.memory = reconcile(this.memory, this.store.effective);
    this.persistMemory();
    this.pushState();
    void this.session.configure();
    this.deps.pack.markStale();
    this.deps.preview.refresh();
  }

  // ───────────────────────────── Views ─────────────────────────────

  clientReady(client: ViewClient): void {
    this.sendInit(client);
    if (client.kind === 'editor' && this.pendingReveal) {
      client.post(this.pendingReveal);
      this.pendingReveal = undefined;
    }
  }

  private sendInit(client: ViewClient): void {
    client.post({ type: 'init', view: client.kind, state: this.buildState(), ...this.session.initPayload() });
  }

  visibilityChanged(): void {
    if (this.store) this.session.visibilityChanged();
  }

  message(message: WebToHost, client: ViewClient): void {
    void this.handleMessage(message, client);
  }

  /** Handles one validated message. Errors end up in the log and as an error toast in that view. */
  async handleMessage(message: WebToHost, client: ViewClient): Promise<void> {
    try {
      await this.dispatch(message, client);
    } catch (error) {
      const text = (error as Error).message;
      this.deps.log.error(`Handling ${message.type} failed: ${text}`);
      client.post({ type: 'toast', toast: { id: this.nextToastId++, message: text, kind: 'error' } });
    }
  }

  private async dispatch(m: WebToHost, client: ViewClient): Promise<void> {
    switch (m.type) {
      case 'ready':
        this.clientReady(client);
        return;
      case 'set': {
        const label = t('Change {0}', settingAt(m.path)?.label ?? m.path);
        await this.runEdits(label, [{ kind: 'config', ops: [{ op: 'set', path: m.path, value: m.value }] }], 'panel');
        return;
      }
      case 'rule.add':
        await this.ruleEdit({ op: 'add', list: m.list, pattern: m.pattern, level: m.level, index: m.index }, 'panel');
        return;
      case 'rule.update':
        await this.ruleEdit({ op: 'update', id: m.id, pattern: m.pattern, level: m.level }, 'panel');
        return;
      case 'rule.toggle':
        await this.ruleEdit({ op: 'toggle', id: m.id, enabled: m.enabled }, 'panel');
        return;
      case 'rule.remove':
        await this.ruleEdit({ op: 'remove', id: m.id }, 'panel');
        return;
      case 'rule.move':
        await this.ruleEdit({ op: 'move', id: m.id, toIndex: m.toIndex }, 'panel');
        return;
      case 'rule.fix':
        await this.ruleEdit({ op: 'fix', id: m.id, hintCode: m.hintCode }, 'panel');
        return;
      case 'hint.dismiss':
        this.dismissHint(m.id, m.hintCode);
        return;
      case 'source.toggle':
        await this.toggleSource(m.id, m.enabled);
        return;
      case 'tree.toggle':
        await this.treeToggle(m.reqId, this.checkPath(m.path), m.include, client);
        return;
      case 'level.set':
        await this.setLevel(this.checkPath(m.path), m.isDir, m.level, 'panel');
        return;
      case 'explain': {
        const raw = await this.explainRaw(this.checkPath(m.path));
        client.post({ type: 'explain', reqId: m.reqId, result: this.explainResult(raw) });
        return;
      }
      case 'action':
        await this.runAction(this.checkPath(m.path), m.actionId);
        return;
      case 'preview':
        await this.preview(m.reqId, m.list, m.pattern, m.replaceId, client);
        return;
      case 'open':
        await this.open(m.target);
        return;
      case 'diff':
        await this.openDiff(this.checkPath(m.path), m.transform);
        return;
      case 'measure':
        await this.session.request('measure', { transform: m.transform });
        return;
      case 'pack':
        await this.pack(m.mode, m.runner);
        return;
      case 'pack.cancel':
        this.cancelPack();
        return;
      case 'pack.copyLast':
        await this.copyOutput();
        return;
      case 'config':
        await this.configAction(m.action);
        return;
      case 'budget.set':
        await this.setBudget(m.limit);
        return;
      case 'copy':
        await vscode.env.clipboard.writeText(m.text);
        return;
      case 'toast.undo':
        await this.undoToast(m.id);
        return;
    }
  }

  /** A root-relative path from a webview, checked to stay inside the root. */
  checkPath(relative: string): string {
    const root = this.store?.root;
    if (!root) throw new Error(t('Open a folder first.'));
    const absolute = resolveInside(root, relative);
    if (absolute === undefined) throw new Error(t('{0} is outside the Repomix root folder.', relative));
    return relativeInside(root, absolute) ?? '';
  }

  /** Sends a message to every view; reveals in the Scope Editor wait until it is ready. */
  reveal(message: Extract<HostToWeb, { type: 'reveal' }>, openEditor: boolean): void {
    if (openEditor) {
      const ready = this.deps.hub.readyClients.some((c) => c.kind === 'editor');
      this.deps.hub.openScopeEditor();
      if (!ready) {
        this.pendingReveal = message;
        return;
      }
    }
    this.deps.hub.broadcast(message);
  }

  toast(message: string, kind: Toast['kind'], entry?: HistoryEntry): void {
    const id = this.nextToastId++;
    if (entry) this.toastEntries.set(id, entry);
    this.deps.hub.broadcast({ type: 'toast', toast: { id, message, kind, ...(entry ? { undo: true } : {}) } });
    // Changes from the Explorer happen while the panel may be closed; the status bar still confirms them.
    if (!this.deps.hub.anyVisible) vscode.window.setStatusBarMessage(`$(check) ${message}`, 4000);
  }

  private async undoToast(id: number): Promise<void> {
    const entry = this.toastEntries.get(id);
    this.toastEntries.delete(id);
    if (!entry) return;
    if (this.undoStack[this.undoStack.length - 1] !== entry) {
      this.toast(t('Newer changes were made since. Use Undo to step back through them.'), 'info');
      return;
    }
    await this.undo();
  }

  // ───────────────────────────── Changes ─────────────────────────────

  private async snapshot(files: Iterable<string>): Promise<Snapshot> {
    const store = this.store as ConfigStore;
    const ignoreFiles: Record<string, string | undefined> = {};
    for (const file of files) {
      const absolute = resolveInside(store.root, file);
      if (absolute) ignoreFiles[file] = await readOptional(vscode.Uri.file(absolute));
    }
    return { config: store.snapshot(), memory: cloneMemory(this.memory), ignoreFiles };
  }

  private async restoreSnapshot(snapshot: Snapshot): Promise<void> {
    const store = this.store as ConfigStore;
    await store.restore(snapshot.config);
    this.memory = cloneMemory(snapshot.memory);
    for (const [file, text] of Object.entries(snapshot.ignoreFiles)) {
      const absolute = resolveInside(store.root, file);
      if (!absolute) continue;
      const uri = vscode.Uri.file(absolute);
      if ((await readOptional(uri)) === text) continue;
      if (text === undefined) await vscode.workspace.fs.delete(uri);
      else await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(text));
      this.session.rescan([absolute]);
    }
  }

  private async editIgnoreFile(file: string, edits: readonly IgnoreFileEdit[]): Promise<void> {
    const store = this.store as ConfigStore;
    const absolute = resolveInside(store.root, file);
    if (!absolute) throw new Error(t('{0} is outside the Repomix root folder.', file));
    const uri = vscode.Uri.file(absolute);
    const before = (await readOptional(uri)) ?? '';
    const after = applyIgnoreFileEdits(before, edits);
    if (after === before) return;
    await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(after));
    this.session.rescan([absolute]);
  }

  /**
   * Applies edits as one undoable change. Returns true when something changed. A dismissed create-file question
   * rolls everything back.
   */
  async runEdits(label: string, edits: readonly StudioEdit[], origin: Origin): Promise<boolean> {
    return this.enqueue(async () => {
      const store = this.store;
      if (!store) throw new Error(t('Open a folder first.'));
      const files = new Set<string>([ROOT_IGNORE_FILE]);
      for (const edit of edits) if (edit.kind === 'ignoreFile') files.add(edit.file);
      const before = await this.snapshot(files);
      for (const edit of edits) {
        if (!(await this.applyEdit(store, edit))) {
          await this.restoreSnapshot(before);
          this.afterConfigChange();
          return false;
        }
      }
      const after = await this.snapshot(files);
      if (sameSnapshot(before, after)) {
        this.pushState();
        return false;
      }
      const entry: HistoryEntry = { label, before, after };
      this.undoStack.push(entry);
      if (this.undoStack.length > HISTORY_LIMIT) this.undoStack.shift();
      this.redoStack = [];
      this.afterConfigChange();
      if (origin !== 'panel' && label) this.toast(label, 'success', entry);
      return true;
    });
  }

  /** Returns false when the user cancelled. */
  private async applyEdit(store: ConfigStore, edit: StudioEdit): Promise<boolean> {
    switch (edit.kind) {
      case 'open':
        await this.openRelative(edit.file, { line: edit.line });
        return true;
      case 'ignoreFile':
        await this.editIgnoreFile(edit.file, edit.edits);
        return true;
      case 'config':
        return (await store.apply(edit.ops)) !== 'cancelled';
      case 'rule': {
        this.memory = reconcile(this.memory, store.effective);
        const result = applyRuleOp(this.memory, store.effective, edit.op, t);
        if (!result.label) return true;
        if ((await store.apply(result.configOps)) === 'cancelled') return false;
        this.memory = result.memory;
        if (result.ignoreFile.length > 0) await this.editIgnoreFile(ROOT_IGNORE_FILE, result.ignoreFile);
        return true;
      }
    }
  }

  /** A change made by a function rather than edits (save, discard, create file), recorded for Undo. */
  private async runChange(label: string, change: (store: ConfigStore) => Promise<boolean>): Promise<boolean> {
    return this.enqueue(async () => {
      const store = this.store;
      if (!store) return false;
      const before = await this.snapshot([ROOT_IGNORE_FILE]);
      if (!(await change(store))) return false;
      const after = await this.snapshot([ROOT_IGNORE_FILE]);
      if (!sameSnapshot(before, after)) {
        this.undoStack.push({ label, before, after });
        if (this.undoStack.length > HISTORY_LIMIT) this.undoStack.shift();
        this.redoStack = [];
      }
      this.afterConfigChange();
      return true;
    });
  }

  async ruleEdit(op: RuleOp, origin: Origin): Promise<boolean> {
    const preview = this.store
      ? applyRuleOp(reconcile(this.memory, this.store.effective), this.store.effective, op, t)
      : undefined;
    if (!preview?.label) return false;
    return this.runEdits(preview.label, [{ kind: 'rule', op }], origin);
  }

  async undo(): Promise<void> {
    await this.enqueue(async () => {
      const entry = this.undoStack.pop();
      if (!entry || !this.store) return;
      await this.restoreSnapshot(entry.before);
      this.redoStack.push(entry);
      this.afterConfigChange();
    });
  }

  async redo(): Promise<void> {
    await this.enqueue(async () => {
      const entry = this.redoStack.pop();
      if (!entry || !this.store) return;
      await this.restoreSnapshot(entry.after);
      this.undoStack.push(entry);
      this.afterConfigChange();
    });
  }

  private async toggleSource(id: SourceId, enabled: boolean): Promise<void> {
    const key = sourceConfigKey(id);
    if (!key) {
      this.deps.log.warn(`Source ${id} has no config key and cannot be switched`);
      return;
    }
    const names: Partial<Record<SourceId, string>> = {
      gitignore: t('.gitignore rules'),
      dotignore: t('.ignore rules'),
      defaults: t('default patterns'),
    };
    const name = names[id] ?? id;
    const label = enabled ? t('Switch on {0}', name) : t('Switch off {0}', name);
    await this.runEdits(label, [{ kind: 'config', ops: [{ op: 'set', path: key, value: enabled }] }], 'panel');
  }

  private async configAction(action: Extract<WebToHost, { type: 'config' }>['action']): Promise<void> {
    switch (action) {
      case 'create':
        await this.createConfigFile();
        return;
      case 'save':
        await this.runChange(t('Save changes'), (store) => store.save());
        return;
      case 'discard':
        await this.runChange(t('Discard changes'), (store) => store.discard());
        return;
      case 'undo':
        await this.undo();
        return;
      case 'redo':
        await this.redo();
        return;
      case 'selectRoot':
        await this.pickRoot();
        return;
      case 'refresh':
        await this.rescan();
        return;
      case 'manageTrust':
        await vscode.commands.executeCommand('workbench.trust.manage');
        return;
      case 'copyAsJson':
        await vscode.env.clipboard.writeText(`${JSON.stringify(this.store?.effective ?? {}, null, 2)}\n`);
        this.toast(t('Copied the config as JSON.'), 'success');
        return;
      case 'restartEngine':
        await this.restartEngine();
        return;
    }
  }

  async createConfigFile(): Promise<void> {
    const store = this.store;
    if (!store) {
      void vscode.window.showInformationMessage(t('Open a folder to create a Repomix config file.'));
      return;
    }
    if (store.source.scope === 'project') {
      await this.openConfigFile();
      return;
    }
    const created = await this.runChange(t('Create config file'), (s) => s.createFile());
    if (created && store.fileUri) await vscode.window.showTextDocument(store.fileUri, { preview: true });
  }

  async openConfigFile(): Promise<void> {
    const source = this.store?.source;
    if (!source?.path) {
      void vscode.window.showInformationMessage(t('This folder has no Repomix config file. Create one first.'));
      return;
    }
    await vscode.window.showTextDocument(vscode.Uri.file(source.path), { preview: false });
  }

  // ───────────────────────────── Budget ─────────────────────────────

  async setBudget(limit: number | 'prompt'): Promise<void> {
    const value = limit === 'prompt' ? await pickBudget(this.store?.effective.output?.tokenBudget) : limit;
    if (value === undefined) return;
    const rounded = Math.round(value);
    await this.runEdits(
      rounded > 0 ? t('Set token budget to {0}', formatCount(rounded)) : t('Remove token budget'),
      [{ kind: 'config', ops: [{ op: 'set', path: 'output.tokenBudget', value: rounded > 0 ? rounded : undefined }] }],
      'panel',
    );
  }

  // ───────────────────────────── Roots ─────────────────────────────

  async pickRoot(): Promise<void> {
    const folder = await pickRootFolder(this.deps.roots.candidates, this.deps.roots.current?.path);
    if (folder) await this.deps.roots.select(folder);
  }

  async useFolderAsRoot(uri: vscode.Uri): Promise<void> {
    await this.deps.roots.select(uri.fsPath);
  }

  /** Root-relative paths for Explorer resources; offers to switch the root for a resource outside it. */
  private async relativePaths(uris: readonly vscode.Uri[]): Promise<string[] | undefined> {
    const root = this.store?.root;
    if (!root) {
      void vscode.window.showInformationMessage(t('Open a folder to use Repomix Studio.'));
      return undefined;
    }
    const out: string[] = [];
    for (const uri of uris) {
      const relative = uri.scheme === 'file' ? relativeInside(root, uri.fsPath) : undefined;
      if (relative === undefined || relative === '') {
        await this.offerRootSwitch(uri);
        return undefined;
      }
      out.push(relative);
    }
    return out;
  }

  private async offerRootSwitch(uri: vscode.Uri): Promise<void> {
    const target =
      candidateContaining(this.deps.roots.candidates, uri.fsPath)?.path ??
      vscode.workspace.getWorkspaceFolder(uri)?.uri.fsPath;
    const name = path.basename(uri.fsPath);
    const rootLabel = this.deps.roots.current?.label ?? '';
    if (!target || target === this.store?.root) {
      void vscode.window.showInformationMessage(t('{0} is not inside the Repomix root {1}.', name, rootLabel));
      return;
    }
    const switchRoot = t('Switch root to {0}', path.basename(target));
    // Not awaited: the Explorer command finishes while the message waits for an answer.
    void vscode.window
      .showInformationMessage(t('{0} is outside the Repomix root {1}.', name, rootLabel), switchRoot)
      .then((choice) => (choice === switchRoot ? this.deps.roots.select(target) : undefined));
  }

  // ───────────────────────────── Scope actions ─────────────────────────────

  private scopeContext(): ScopeContext {
    const store = this.store as ConfigStore;
    this.memory = reconcile(this.memory, store.effective);
    return { rules: this.memory, excludeTarget: this.deps.settings.values.excludeTarget, t };
  }

  private async explainRaw(relative: string): Promise<ExplainRaw> {
    await this.session.whenScope();
    return this.session.request('explain', { path: relative });
  }

  private explainResult(raw: ExplainRaw): ExplainResult {
    return {
      path: raw.path,
      isDir: raw.isDir,
      included: isIncluded(raw),
      tokenState: raw.tokenState,
      reasons: raw.reasons,
      includedBy: raw.includedBy,
      actions: buildScopeActions(raw, this.scopeContext()),
    };
  }

  private async treeToggle(reqId: number, relative: string, include: boolean, client: ViewClient): Promise<void> {
    const raw = await this.explainRaw(relative);
    const primary = isIncluded(raw) !== include ? primaryAction(raw, this.scopeContext()) : undefined;
    if (primary) {
      await this.runEdits(primary.plan.label, primary.plan.edits, 'tick');
      return;
    }
    client.post({ type: 'explain', reqId, result: this.explainResult(raw) });
  }

  private async runAction(relative: string, actionId: string): Promise<void> {
    const raw = await this.explainRaw(relative);
    const plan = planScopeAction(raw, actionId, this.scopeContext());
    if (!plan) throw new Error(t('That action no longer applies. The scope changed in the meantime.'));
    await this.runEdits(plan.label, plan.edits, 'tick');
  }

  /**
   * Includes or excludes paths (Explorer and context menu). Each path gets its primary action; a single path
   * without one gets a choice. All changes form one undoable step.
   */
  async changeScope(relatives: readonly string[], include: boolean, origin: Origin): Promise<void> {
    const plans: ActionPlan[] = [];
    for (const relative of relatives) {
      const raw = await this.explainOrAssume(relative, include);
      if (!raw.found || isIncluded(raw) === include) continue;
      const primary = primaryAction(raw, this.scopeContext());
      if (primary) {
        plans.push(primary.plan);
        continue;
      }
      if (relatives.length === 1) {
        const plan = await this.chooseAction(raw);
        if (!plan) return;
        plans.push(plan);
      }
    }
    if (plans.length === 0) {
      vscode.window.setStatusBarMessage(include ? t('Already in scope') : t('Already out of scope'), 3000);
      return;
    }
    const label =
      plans.length === 1
        ? (plans[0] as ActionPlan).label
        : include
          ? t('Include {0} items', plans.length)
          : t('Exclude {0} items', plans.length);
    await this.runEdits(
      label,
      plans.flatMap((p) => p.edits),
      origin,
    );
  }

  /**
   * The engine's explanation, or, when only excluding and the engine is unavailable, an assumed "in scope" entry
   * so the configured exclude target still works.
   */
  private async explainOrAssume(relative: string, include: boolean): Promise<ExplainRaw> {
    try {
      return await this.explainRaw(relative);
    } catch (error) {
      if (include) throw error;
      const absolute = resolveInside((this.store as ConfigStore).root, relative) as string;
      const stat = await vscode.workspace.fs.stat(vscode.Uri.file(absolute));
      this.deps.log.warn(`Excluding ${relative} without the engine: ${(error as Error).message}`);
      return {
        path: relative,
        found: true,
        isDir: (stat.type & vscode.FileType.Directory) !== 0,
        flags: 0,
        tokenState: 0,
        tokens: 0,
        reasons: [],
        includedBy: [],
        siblings: {},
      };
    }
  }

  private async chooseAction(raw: ExplainRaw): Promise<ActionPlan | undefined> {
    const ctx = this.scopeContext();
    const id = await pickScopeAction(raw.path, buildScopeActions(raw, ctx));
    return id ? planScopeAction(raw, id, ctx) : undefined;
  }

  async explorerScope(uris: readonly vscode.Uri[], include: boolean): Promise<void> {
    const relatives = await this.relativePaths(uris);
    if (relatives) await this.changeScope(relatives, include, 'explorer');
  }

  async revealInScope(uri: vscode.Uri): Promise<void> {
    const relatives = await this.relativePaths([uri]);
    const relative = relatives?.[0];
    if (relative !== undefined) this.reveal({ type: 'reveal', path: relative }, true);
  }

  /** Sets the detail level of one path through a detail-level rule placed first (first match wins). */
  async setLevel(relative: string, isDir: boolean, level: FileLevel, origin: Origin): Promise<void> {
    const store = this.store;
    if (!store) return;
    const memory = reconcile(this.memory, store.effective);
    const edits = levelEdits(memory, relative, isDir, level, this.session.levelAt(relative));
    if (edits.length === 0) {
      vscode.window.setStatusBarMessage(t('{0} already has this detail level', relative), 3000);
      return;
    }
    const names: Record<FileLevel, string> = {
      full: t('full content'),
      compress: t('compressed'),
      treeOnly: t('listed in tree only'),
    };
    await this.runEdits(t('{0}: {1}', relative, names[level]), edits, origin);
  }

  ruleById(id: string) {
    return findRule(this.memory, id)?.entry;
  }

  // ───────────────────────────── Preview, diff, open ─────────────────────────────

  private async preview(
    reqId: number,
    list: Extract<WebToHost, { type: 'preview' }>['list'],
    pattern: string,
    replaceId: string | undefined,
    client: ViewClient,
  ): Promise<void> {
    if (!this.session.ready) {
      client.post({
        type: 'preview',
        data: { reqId, universeRev: this.session.universeRev, error: t('The scope engine is not running.') },
      });
      return;
    }
    const result = await this.session.request('preview', { list, pattern, ...(replaceId ? { replaceId } : {}) });
    client.post({ type: 'preview', data: toWirePreview(reqId, result) });
  }

  /** Content for preview documents (`preview.ts`). */
  async processed(relative: string, variant: TransformVariant): Promise<ProcessedResult> {
    this.checkPath(relative);
    return this.session.request('processed', { path: relative, variant });
  }

  async openDiff(relative: string, transform: TransformId | 'current'): Promise<void> {
    const root = this.store?.root;
    if (!root) return;
    await this.deps.preview.openDiff(root, relative, transform);
  }

  async openRelative(relative: string, options: { toSide?: boolean; line?: number } = {}): Promise<void> {
    const root = this.store?.root;
    if (!root) return;
    const absolute = resolveInside(root, relative);
    if (!absolute) throw new Error(t('{0} is outside the Repomix root folder.', relative));
    await showFile(vscode.Uri.file(absolute), options);
  }

  private async openIgnoreFile(relative: string, line?: number): Promise<void> {
    const root = this.store?.root;
    if (!root) return;
    const reported = this.session.sources.flatMap((s) => s.files.map((f) => f.path));
    const absolute = ignoreFilePath(root, relative, reported);
    if (!absolute) throw new Error(t('{0} is outside the Repomix root folder.', relative));
    const uri = vscode.Uri.file(absolute);
    // `.repomixignore` can be opened before it exists (the Sources list offers Open or Create).
    if (relative.endsWith('.repomixignore') && (await readOptional(uri)) === undefined) {
      await vscode.workspace.fs.writeFile(uri, new Uint8Array());
    }
    await showFile(uri, { line });
  }

  private async open(target: OpenTarget): Promise<void> {
    switch (target.what) {
      case 'file':
        await this.openRelative(this.checkPath(target.path), { toSide: target.toSide });
        return;
      case 'configFile':
        await this.openConfigFile();
        return;
      case 'ignoreFile':
        await this.openIgnoreFile(target.path, target.line);
        return;
      case 'output':
        await this.deps.pack.openOutput();
        return;
      case 'scopeEditor': {
        const reveal: Extract<HostToWeb, { type: 'reveal' }> = {
          type: 'reveal',
          ...(target.revealPath !== undefined ? { path: this.checkPath(target.revealPath) } : {}),
          ...(target.ruleId ? { ruleId: target.ruleId } : {}),
          ...(target.insight ? { section: target.insight } : {}),
        };
        if (reveal.path !== undefined || reveal.ruleId || reveal.section) this.reveal(reveal, true);
        else this.deps.hub.openScopeEditor();
        return;
      }
      case 'extensionSettings':
        await vscode.commands.executeCommand(
          'workbench.action.openSettings',
          target.query ? `repomixStudio.${target.query}` : `@ext:${this.deps.context.extension.id}`,
        );
        return;
      case 'docs':
        await vscode.env.openExternal(
          vscode.Uri.parse(`https://repomix.com/guide${target.anchor ? `/${target.anchor.replace(/^\//, '')}` : ''}`),
        );
        return;
      case 'log':
        this.deps.log.show(true);
        return;
      case 'explorer': {
        const relative = this.checkPath(target.path);
        const absolute = resolveInside((this.store as ConfigStore).root, relative) as string;
        await vscode.commands.executeCommand('revealInExplorer', vscode.Uri.file(absolute));
        return;
      }
      case 'walkthrough':
        await vscode.commands.executeCommand(
          'workbench.action.openWalkthrough',
          `${this.deps.context.extension.id}#repomixStudio.gettingStarted`,
          false,
        );
        return;
    }
  }

  // ───────────────────────────── Packing ─────────────────────────────

  /** Packs with the given mode, or with `repomixStudio.pack.defaultMode` when none is given. */
  pack(mode?: PackMode, runner?: 'builtin' | 'terminal'): Promise<void> {
    return this.deps.pack.pack(mode ?? this.deps.settings.values.packDefaultMode, runner);
  }

  cancelPack(): void {
    this.deps.pack.cancel();
  }

  openOutput(): Promise<void> {
    return this.deps.pack.openOutput();
  }

  copyOutput(): Promise<void> {
    return this.deps.pack.copyOutput();
  }

  /** The config the pack runner gets, plus what the pack service needs to know about it. */
  packContext() {
    const store = this.store;
    if (!store) return undefined;
    return {
      root: store.root,
      config: cloneConfig(store.effective),
      source: store.source,
      pending: store.pending,
      budget: budgetOf(store.effective, this.deps.settings.values),
    };
  }

  get root(): string | undefined {
    return this.store?.root;
  }
}
