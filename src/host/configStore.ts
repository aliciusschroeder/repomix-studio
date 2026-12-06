// The config of one root (DESIGN §5.1): discovery, reading, and where edits go (file, staged, session).
import * as os from 'node:os';
import * as path from 'node:path';
import JSON5 from 'json5';
import * as vscode from 'vscode';
import { cloneConfig } from '../shared/configOps';
import type { ConfigSource, PendingChanges, RepomixConfig } from '../shared/model';
import { formatOf, globalConfigDirs, parseConfigText, pickConfigFile } from './configDiscovery';
import { applyConfigOps, type ConfigOp, minimalReplace, newConfigText } from './configEdit';
import type { Logger } from './emitter';
import type { Translate } from './l10n';
import type { StudioSettings } from './settingsModel';

/** Changes that are not in the config file: staged in manual mode, or kept for the session. */
export interface Staged {
  mode: 'manual' | 'session';
  /** Full config text with the changes applied (comments of the file kept in manual mode). */
  text: string;
  count: number;
  /** Manual mode: the file text the changes were staged on. */
  baseText?: string;
}

/** What Undo restores: the file text (undefined = no file) and the staged changes. */
export interface ConfigSnapshot {
  fileName?: string;
  fileText?: string;
  staged?: Staged;
}

export type ApplyOutcome = 'written' | 'staged' | 'session' | 'cancelled' | 'unchanged';

export interface ConfigStoreDeps {
  root: string;
  settings: () => StudioSettings;
  state: vscode.Memento;
  log: Logger;
  isTrusted: () => boolean;
  /** Loads a TS/JS config through the engine (trusted workspaces only). */
  loadScript: (file: string) => Promise<{ config?: RepomixConfig; error?: string }>;
  t: Translate;
}

const readText = async (uri: vscode.Uri): Promise<string> =>
  new TextDecoder('utf-8').decode(await vscode.workspace.fs.readFile(uri)).replace(/^﻿/, '');

export class ConfigStore {
  source: ConfigSource = { kind: 'none', scope: 'none' };
  /** Parsed file, global or script config, without staged changes. */
  private base: RepomixConfig = {};
  /** Text of the project config file as last read or written by us (any format). */
  private diskText: string | undefined;
  private stagedChanges: Staged | undefined;
  /** The answer to "create a file or keep for this session?", asked once per root and session. */
  private createDecision: 'create' | 'session' | undefined;

  constructor(private readonly deps: ConfigStoreDeps) {}

  get root(): string {
    return this.deps.root;
  }

  private get sessionKey(): string {
    return `repomixStudio.session:${this.deps.root}`;
  }

  get editable(): boolean {
    return this.source.kind === 'file';
  }

  get staged(): Staged | undefined {
    return this.stagedChanges;
  }

  /** The config Repomix should see: file (or global / script) plus staged or session changes. */
  get effective(): RepomixConfig {
    if (!this.stagedChanges) return this.base;
    try {
      return JSON5.parse<RepomixConfig>(this.stagedChanges.text);
    } catch {
      return this.base;
    }
  }

  get pending(): PendingChanges {
    if (this.stagedChanges) return { mode: this.stagedChanges.mode, count: this.stagedChanges.count };
    if (!this.editable) return { mode: 'session', count: 0 };
    return { mode: this.deps.settings().writeMode, count: 0 };
  }

  get fileUri(): vscode.Uri | undefined {
    return this.source.scope === 'project' && this.source.path ? vscode.Uri.file(this.source.path) : undefined;
  }

  /** Discovers and reads the config. Session changes for this root are restored from workspace state. */
  async load(): Promise<void> {
    const { root, log } = this.deps;
    const names = await this.listConfigNames(root);
    const { file, shadowed } = pickConfigFile(names);
    const previousManual = this.stagedChanges?.mode === 'manual' ? this.stagedChanges : undefined;
    this.diskText = undefined;
    this.stagedChanges = undefined;
    if (file) {
      await this.readSource(path.join(root, file), 'project', shadowed);
    } else {
      const global = await this.findGlobal();
      if (global) await this.readSource(global, 'global', []);
      else {
        this.source = { kind: 'none', scope: 'none' };
        this.base = {};
      }
    }
    if (this.editable) {
      // Staged edits survive a reload only when the file did not change underneath them.
      if (previousManual && previousManual.baseText === this.diskText) this.stagedChanges = previousManual;
    } else {
      const session = this.deps.state.get<Staged>(this.sessionKey);
      if (session && typeof session.text === 'string' && typeof session.count === 'number') {
        this.stagedChanges = { mode: 'session', text: session.text, count: session.count };
      }
    }
    log.info(`Config for ${root}: ${this.describe()}`);
  }

  private describe(): string {
    const s = this.source;
    if (s.kind === 'none') return 'none';
    return `${s.path} (${s.kind}${s.readonlyReason ? `, ${s.readonlyReason}` : ''}${s.error ? `, error: ${s.error}` : ''})`;
  }

  private async listConfigNames(folder: string): Promise<string[]> {
    try {
      const entries = await vscode.workspace.fs.readDirectory(vscode.Uri.file(folder));
      return entries.filter(([, type]) => (type & vscode.FileType.File) !== 0).map(([name]) => name);
    } catch {
      return [];
    }
  }

  private async findGlobal(): Promise<string | undefined> {
    for (const dir of globalConfigDirs(process.env, process.platform, os.homedir())) {
      const { file } = pickConfigFile(await this.listConfigNames(dir));
      if (file) return path.join(dir, file);
    }
    return undefined;
  }

  private async readSource(file: string, scope: 'project' | 'global', shadowed: string[]): Promise<void> {
    const fileName = path.basename(file);
    const format = formatOf(fileName);
    const common = { scope, path: file, fileName, format, ...(shadowed.length > 0 ? { shadowed } : {}) } as const;
    if (format === 'script') {
      if (scope === 'project') this.diskText = await readText(vscode.Uri.file(file)).catch(() => undefined);
      if (!this.deps.isTrusted()) {
        this.base = {};
        this.source = { ...common, kind: 'readonly', readonlyReason: 'untrusted' };
        return;
      }
      const loaded = await this.deps.loadScript(file).catch((error: Error) => ({ error: error.message }));
      this.base = 'config' in loaded && loaded.config ? loaded.config : {};
      this.source = {
        ...common,
        kind: 'readonly',
        readonlyReason: 'script',
        ...(loaded.error ? { error: loaded.error } : {}),
      };
      return;
    }
    let text: string;
    try {
      text = await readText(vscode.Uri.file(file));
    } catch (error) {
      this.base = {};
      this.source = { ...common, kind: 'readonly', readonlyReason: 'invalid', error: (error as Error).message };
      return;
    }
    const parsed = parseConfigText(text);
    this.base = parsed.config;
    if (scope === 'project') this.diskText = text;
    if (scope === 'global') {
      this.source = {
        ...common,
        kind: 'readonly',
        readonlyReason: 'global',
        ...(parsed.error ? { error: parsed.error } : {}),
      };
      return;
    }
    if (parsed.editable) {
      this.source = { ...common, kind: 'file' };
      return;
    }
    this.source = {
      ...common,
      kind: 'readonly',
      ...(parsed.readonlyReason ? { readonlyReason: parsed.readonlyReason } : {}),
      ...(parsed.error ? { error: parsed.error } : {}),
    };
  }

  /** Whether the project config changed on disk since we last read or wrote it (or another file now wins). */
  async changedOnDisk(): Promise<boolean> {
    const { file } = pickConfigFile(await this.listConfigNames(this.deps.root));
    const current = this.source.scope === 'project' ? this.source.fileName : undefined;
    if (file !== current) return true;
    if (!file) return false;
    const text = await readText(vscode.Uri.file(path.join(this.deps.root, file))).catch(() => undefined);
    return text !== this.diskText;
  }

  snapshot(): ConfigSnapshot {
    return {
      ...(this.source.scope === 'project' && this.source.fileName ? { fileName: this.source.fileName } : {}),
      ...(this.editable && this.diskText !== undefined ? { fileText: this.diskText } : {}),
      ...(this.stagedChanges ? { staged: { ...this.stagedChanges } } : {}),
    };
  }

  /** Puts the config back to a snapshot: rewrites (or deletes) the file and restores staged changes. */
  async restore(snapshot: ConfigSnapshot): Promise<void> {
    const current = this.snapshot();
    if (current.fileText !== snapshot.fileText || current.fileName !== snapshot.fileName) {
      if (snapshot.fileText === undefined) {
        // The change created the file; undoing it removes the file again.
        const uri = this.fileUri;
        if (uri && this.editable) await vscode.workspace.fs.delete(uri);
      } else if (snapshot.fileName) {
        await this.writeText(vscode.Uri.file(path.join(this.deps.root, snapshot.fileName)), snapshot.fileText);
      }
      await this.load();
    }
    this.stagedChanges = snapshot.staged ? { ...snapshot.staged } : undefined;
    await this.persistSession();
  }

  /**
   * Applies operations where the settings say they go. Returns where they went, or `cancelled` when the user
   * dismissed the create-file question.
   */
  async apply(ops: readonly ConfigOp[]): Promise<ApplyOutcome> {
    if (ops.length === 0) return 'unchanged';
    const settings = this.deps.settings();
    const options = { keepDefaultValues: settings.keepDefaultValues };

    if (this.stagedChanges) {
      const text = applyConfigOps(this.stagedChanges.text, ops, options);
      if (text === this.stagedChanges.text) return 'unchanged';
      this.stagedChanges = { ...this.stagedChanges, text, count: this.stagedChanges.count + 1 };
      await this.persistSession();
      return this.stagedChanges.mode === 'manual' ? 'staged' : 'session';
    }

    if (this.editable && this.fileUri) {
      const base = this.diskText ?? '';
      if (settings.writeMode === 'manual') {
        const text = applyConfigOps(base, ops, options);
        if (text === base) return 'unchanged';
        this.stagedChanges = { mode: 'manual', text, count: 1, baseText: base };
        return 'staged';
      }
      return (await this.writeOps(this.fileUri, ops)) ? 'written' : 'unchanged';
    }

    if (this.source.kind === 'none' || this.source.scope === 'global') {
      const decision = await this.decideCreate(settings);
      if (decision === undefined) return 'cancelled';
      if (decision === 'create') {
        await this.createFile(ops);
        return 'written';
      }
    }

    const start = JSON.stringify(this.base, null, 2);
    const text = applyConfigOps(start, ops, options);
    if (text === start) return 'unchanged';
    this.stagedChanges = { mode: 'session', text, count: 1 };
    await this.persistSession();
    return 'session';
  }

  private async decideCreate(settings: StudioSettings): Promise<'create' | 'session' | undefined> {
    if (settings.createFile === 'always') return 'create';
    if (settings.createFile === 'never') return 'session';
    if (this.createDecision) return this.createDecision;
    const { t } = this.deps;
    const create = t('Create file');
    const session = t('Keep for this session');
    const answer = await vscode.window.showInformationMessage(
      t('This folder has no Repomix config file yet.'),
      {
        modal: true,
        detail: t(
          'Create {0} so the change also applies to the Repomix CLI and your teammates, or keep changes for this session in Repomix Studio only.',
          settings.newFileName,
        ),
      },
      create,
      session,
    );
    if (answer === create) this.createDecision = 'create';
    else if (answer === session) this.createDecision = 'session';
    return this.createDecision;
  }

  /** Applies operations to the file (see `writeText`). */
  private async writeOps(uri: vscode.Uri, ops: readonly ConfigOp[]): Promise<boolean> {
    const before = await this.currentText(uri);
    const after = applyConfigOps(before, ops, { keepDefaultValues: this.deps.settings().keepDefaultValues });
    if (after === before) return false;
    await this.writeText(uri, after);
    this.base = parseConfigText(after).config;
    return true;
  }

  /** The text edits are based on: unsaved editor changes when there are any, otherwise the file on disk. */
  private async currentText(uri: vscode.Uri): Promise<string> {
    const open = vscode.workspace.textDocuments.find((d) => d.uri.toString() === uri.toString());
    if (open?.isDirty) return open.getText();
    return readText(uri).catch(() => '');
  }

  private async replaceDocument(document: vscode.TextDocument, before: string, after: string): Promise<void> {
    const change = minimalReplace(before, after);
    const edit = new vscode.WorkspaceEdit();
    edit.replace(
      document.uri,
      new vscode.Range(document.positionAt(change.start), document.positionAt(change.end)),
      change.text,
    );
    if (!(await vscode.workspace.applyEdit(edit))) {
      throw new Error(
        this.deps.t('Could not edit {0}. Close other editors of the file and try again.', document.fileName),
      );
    }
    if (!(await document.save())) {
      throw new Error(this.deps.t('Could not save {0}. Check that the file is writable.', document.fileName));
    }
  }

  /**
   * Writes the file directly, unless an editor holds unsaved changes to it: then the edit goes into that document
   * (on top of those changes) and the document is saved, so nothing the user typed is lost.
   *
   * A document without unsaved changes is never saved, even when its text matches the disk. VS Code checks the
   * file's modification time on save, and the document can have loaded the same text from an earlier write whose
   * file-change event it has not processed yet (the file was just created, deleted or rewritten). The save would
   * then fail with "File Modified Since" and leave the edit behind as unsaved changes. A direct write cannot
   * conflict, and VS Code reloads the editor from disk, keeping its undo history and cursor.
   */
  private async writeText(uri: vscode.Uri, text: string): Promise<void> {
    const open = vscode.workspace.textDocuments.find((d) => d.uri.toString() === uri.toString());
    const disk = await readText(uri).catch(() => undefined);
    if (open?.isDirty && disk !== undefined) {
      await this.replaceDocument(open, open.getText(), text);
    } else {
      await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(text));
    }
    this.diskText = text;
  }

  /** Writes staged (manual) changes to the file. */
  async save(): Promise<boolean> {
    const staged = this.stagedChanges;
    const uri = this.fileUri;
    if (staged?.mode !== 'manual' || !uri) return false;
    await this.writeText(uri, staged.text);
    this.stagedChanges = undefined;
    this.base = parseConfigText(staged.text).config;
    return true;
  }

  async discard(): Promise<boolean> {
    if (!this.stagedChanges) return false;
    this.stagedChanges = undefined;
    await this.persistSession();
    return true;
  }

  /**
   * Creates `config.newFileName` in the root with the current effective config (session changes included) and
   * `ops` applied. Returns false when a project config already exists.
   */
  async createFile(ops: readonly ConfigOp[] = []): Promise<boolean> {
    if (this.source.scope === 'project') return false;
    const settings = this.deps.settings();
    const config = cloneConfig(this.effective);
    const uri = vscode.Uri.file(path.join(this.deps.root, settings.newFileName));
    const text = applyConfigOps(newConfigText(config, { schema: settings.addSchemaReference }), ops, {
      keepDefaultValues: settings.keepDefaultValues,
    });
    await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(text));
    this.deps.log.info(`Created ${uri.fsPath}`);
    this.stagedChanges = undefined;
    await this.deps.state.update(this.sessionKey, undefined);
    await this.load();
    return true;
  }

  private async persistSession(): Promise<void> {
    const staged = this.stagedChanges?.mode === 'session' ? this.stagedChanges : undefined;
    await this.deps.state.update(this.sessionKey, staged);
  }
}
