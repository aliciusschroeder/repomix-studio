// The active root folder and its candidates, persisted per workspace (DESIGN §5.1).
import * as vscode from 'vscode';
import type { RootCandidate } from '../shared/model';
import { buildCandidates, type FolderInfo } from './rootModel';

const ROOT_KEY = 'repomixStudio.root';
const EXTRA_KEY = 'repomixStudio.extraRoots';
const CONFIG_GLOB = '**/repomix.config.{ts,mts,cts,js,mjs,cjs,json5,jsonc,json}';
const MAX_CONFIG_FILES = 200;

export class Roots implements vscode.Disposable {
  private list: RootCandidate[] = [];
  private active: RootCandidate | undefined;
  private readonly changed = new vscode.EventEmitter<RootCandidate | undefined>();
  /** Fires when the active root changes (not when only the candidate list changes). */
  readonly onDidChangeRoot = this.changed.event;
  private readonly listChanged = new vscode.EventEmitter<void>();
  readonly onDidChangeCandidates = this.listChanged.event;

  constructor(private readonly state: vscode.Memento) {}

  get candidates(): RootCandidate[] {
    return this.list;
  }

  get current(): RootCandidate | undefined {
    return this.active;
  }

  private static folders(): FolderInfo[] {
    return (vscode.workspace.workspaceFolders ?? [])
      .filter((f) => f.uri.scheme === 'file')
      .map((f) => ({ name: f.name, path: f.uri.fsPath }));
  }

  /** Searches for config files and recomputes the candidates; keeps the active root when it is still valid. */
  async refresh(): Promise<void> {
    const folders = Roots.folders();
    let configFiles: string[] = [];
    if (folders.length > 0) {
      const found = await vscode.workspace.findFiles(CONFIG_GLOB, '**/node_modules/**', MAX_CONFIG_FILES);
      configFiles = found.filter((uri) => uri.scheme === 'file').map((uri) => uri.fsPath);
    }
    const extra = this.state.get<string[]>(EXTRA_KEY, []);
    this.list = buildCandidates(folders, configFiles, extra);
    this.listChanged.fire();
    const stored = this.state.get<string>(ROOT_KEY);
    const wanted =
      this.list.find((c) => c.path === (this.active?.path ?? stored)) ?? this.list.find((c) => c.path === stored);
    this.setActive(wanted ?? this.list[0]);
  }

  /** Makes `folder` the root. Folders that are not candidates yet are remembered as hand-picked ones. */
  async select(folder: string): Promise<void> {
    if (!this.list.some((c) => c.path === folder)) {
      const extra = this.state.get<string[]>(EXTRA_KEY, []);
      await this.state.update(EXTRA_KEY, [...extra.filter((p) => p !== folder), folder]);
      await this.refresh();
    }
    await this.state.update(ROOT_KEY, folder);
    this.setActive(this.list.find((c) => c.path === folder));
  }

  private setActive(next: RootCandidate | undefined): void {
    const before = this.active;
    this.active = next;
    if (before?.path !== next?.path) this.changed.fire(next);
  }

  dispose(): void {
    this.changed.dispose();
    this.listChanged.dispose();
  }
}
