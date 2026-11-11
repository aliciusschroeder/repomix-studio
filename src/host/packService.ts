// Packing (DESIGN §5.5): the built-in runner with progress and a result summary, clipboard-only runs through a
// temp file, the terminal runner, and the Restricted Mode guard.
import * as path from 'node:path';
import * as vscode from 'vscode';
import { effectiveAt } from '../shared/configOps';
import type { PackRunResult } from '../shared/engineProtocol';
import { formatCount } from '../shared/format';
import {
  type BudgetInfo,
  type ConfigSource,
  OUTPUT_FILE_BY_STYLE,
  type OutputStyle,
  type PackMode,
  type PackResultSummary,
  type PackState,
  type PendingChanges,
  type RepomixConfig,
} from '../shared/model';
import type { Logger } from './emitter';
import type { ForkFn } from './engineClient';
import { type PackRun, PackRunError, startPackRun } from './packRun';
import type { StudioSettings } from './settingsModel';
import { PANEL_VIEW_ID } from './views';

export interface PackContext {
  root: string;
  config: RepomixConfig;
  source: ConfigSource;
  pending: PendingChanges;
  budget: BudgetInfo;
}

export interface PackDeps {
  log: Logger;
  script: string;
  fork: () => ForkFn;
  /** Global storage folder for temp outputs and temp configs. */
  storage: vscode.Uri;
  settings: () => StudioSettings;
  isTrusted: () => boolean;
  context: () => PackContext | undefined;
  /** Whether a Repomix Studio webview is on screen (decides `pack.notification: whenHidden`). */
  viewVisible: () => boolean;
}

const t = vscode.l10n.t;

/** Shell quoting for the integrated terminal's default shell. */
export const quoteArg = (value: string, platform: NodeJS.Platform = process.platform): string =>
  platform === 'win32' ? `"${value.replace(/"/g, '""')}"` : `'${value.replace(/'/g, `'\\''`)}'`;

export class PackService implements vscode.Disposable {
  private current: PackState = { running: false };
  private run: PackRun | undefined;
  private terminal: vscode.Terminal | undefined;
  private terminalRoot: string | undefined;
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChange = this.changed.event;

  constructor(private readonly deps: PackDeps) {}

  get state(): PackState {
    return this.current;
  }

  private update(next: PackState): void {
    this.current = next;
    this.changed.fire();
  }

  /** Called after any config or file change: the last result no longer reflects the scope. */
  markStale(): void {
    const last = this.current.last;
    if (!last || last.stale) return;
    this.update({ ...this.current, last: { ...last, stale: true } });
  }

  /** Clears the result, e.g. when the root changes. */
  reset(): void {
    this.cancel();
    this.update({ running: false });
  }

  private refuseUntrusted(): void {
    const manage = t('Manage Workspace Trust');
    void vscode.window
      .showWarningMessage(t('Packing is off in Restricted Mode. Trust this workspace to pack it.'), manage)
      .then((choice) => {
        if (choice === manage) void vscode.commands.executeCommand('workbench.trust.manage');
      });
  }

  async pack(mode: PackMode, runner?: 'builtin' | 'terminal'): Promise<void> {
    if (!this.deps.isTrusted()) {
      this.refuseUntrusted();
      return;
    }
    const context = this.deps.context();
    if (!context) {
      void vscode.window.showInformationMessage(t('Open a folder to pack it with Repomix.'));
      return;
    }
    if ((runner ?? this.deps.settings().packRunner) === 'terminal') {
      await this.packInTerminal(context);
      return;
    }
    if (this.current.running) return;
    await this.packBuiltin(context, mode);
  }

  cancel(): void {
    this.run?.cancel();
  }

  private async packBuiltin(context: PackContext, mode: PackMode): Promise<void> {
    const { log, settings } = this.deps;
    const clipboardOnly = mode === 'clipboard';
    let tempFile: vscode.Uri | undefined;
    if (clipboardOnly) {
      const style = (effectiveAt(context.config, 'output.style') as OutputStyle) ?? 'xml';
      const extension = path.extname(OUTPUT_FILE_BY_STYLE[style] ?? '.xml');
      await vscode.workspace.fs.createDirectory(this.deps.storage);
      tempFile = vscode.Uri.joinPath(this.deps.storage, `pack-${Date.now()}${extension}`);
    }
    const started = Date.now();
    this.update({
      running: true,
      mode,
      stage: t('Starting'),
      ...(this.current.last ? { last: this.current.last } : {}),
    });
    log.info(`Pack started (${mode}) in ${context.root}`);
    const run = startPackRun({
      script: this.deps.script,
      fork: this.deps.fork(),
      log,
      request: {
        type: 'pack',
        root: context.root,
        config: context.config,
        ...(tempFile ? { outputPathOverride: tempFile.fsPath } : {}),
        enableFileProcessors: this.deps.isTrusted() && settings().enableFileProcessors,
      },
      onProgress: (message) => {
        if (this.run === run) this.update({ ...this.current, stage: message });
      },
    });
    this.run = run;
    void vscode.window.withProgress({ location: { viewId: PANEL_VIEW_ID } }, () => run.result.catch(() => undefined));

    try {
      const result = await run.result;
      const summary = await this.summarize(result, context, mode, tempFile, Date.now() - started);
      this.update({ running: false, last: summary });
      log.info(`Packed ${summary.totalFiles} files, ${summary.totalTokens} tokens into ${summary.outputLabel}`);
      await this.afterPack(summary);
      this.notifyDone(summary);
    } catch (error) {
      const failure = error instanceof PackRunError ? error : new PackRunError((error as Error).message);
      const last = this.current.last;
      if (failure.cancelled) {
        log.info('Pack cancelled');
        this.update({ running: false, ...(last ? { last } : {}) });
      } else {
        const issues = failure.issues.map((issue) => `${issue.path ? `${issue.path}: ` : ''}${issue.message}`);
        const message = [failure.message, ...issues].join('\n');
        log.error(`Pack failed: ${message}`);
        this.update({ running: false, error: message, ...(last ? { last } : {}) });
        this.notifyError(failure.message);
      }
    } finally {
      if (this.run === run) this.run = undefined;
      if (tempFile) await vscode.workspace.fs.delete(tempFile).then(undefined, () => undefined);
    }
  }

  private async summarize(
    result: PackRunResult,
    context: PackContext,
    mode: PackMode,
    tempFile: vscode.Uri | undefined,
    elapsed: number,
  ): Promise<PackResultSummary> {
    const files = tempFile ? [tempFile.fsPath] : result.outputFiles;
    const wantsCopy = mode !== 'file' || result.wantsClipboard || this.deps.settings().afterPack === 'copy';
    const copied = wantsCopy ? await this.copyFiles(files) : false;
    const outputFiles = tempFile ? [] : result.outputFiles;
    const first = outputFiles[0];
    const outputLabel = !first
      ? t('clipboard')
      : outputFiles.length > 1
        ? t('{0} and {1} more', path.basename(first), outputFiles.length - 1)
        : path.basename(first);
    const { budget } = context;
    return {
      at: Date.now(),
      durationMs: result.durationMs || elapsed,
      mode,
      outputFiles,
      outputLabel,
      totalFiles: result.totalFiles,
      totalTokens: result.totalTokens,
      totalCharacters: result.totalCharacters,
      topFiles: result.topFiles,
      suspicious: result.suspicious,
      skipped: result.skipped,
      gitDiffTokens: result.gitDiffTokens,
      gitLogTokens: result.gitLogTokens,
      ...(budget.limit > 0 && result.totalTokens > budget.limit
        ? { overBudget: { budget: budget.limit, total: result.totalTokens } }
        : {}),
      copied,
      stale: false,
    };
  }

  private async copyFiles(files: readonly string[]): Promise<boolean> {
    try {
      const parts: string[] = [];
      for (const file of files) {
        parts.push(new TextDecoder('utf-8').decode(await vscode.workspace.fs.readFile(vscode.Uri.file(file))));
      }
      await vscode.env.clipboard.writeText(parts.join('\n'));
      return true;
    } catch (error) {
      this.deps.log.error(`Could not copy the output: ${(error as Error).message}`);
      return false;
    }
  }

  private async afterPack(summary: PackResultSummary): Promise<void> {
    const first = summary.outputFiles[0];
    if (!first) return;
    switch (this.deps.settings().afterPack) {
      case 'open':
        await vscode.window.showTextDocument(vscode.Uri.file(first), { preview: true });
        break;
      case 'reveal':
        await vscode.commands.executeCommand('revealInExplorer', vscode.Uri.file(first));
        break;
      default:
        break;
    }
  }

  private shouldNotify(): boolean {
    const setting = this.deps.settings().notification;
    return setting === 'always' || (setting === 'whenHidden' && !this.deps.viewVisible());
  }

  private notifyDone(summary: PackResultSummary): void {
    if (!this.shouldNotify()) return;
    const tokens = formatCount(summary.totalTokens);
    let message = summary.outputFiles.length
      ? t('Packed {0} tokens into {1}.', tokens, summary.outputLabel)
      : t('Packed {0} tokens and copied them to the clipboard.', tokens);
    if (summary.overBudget)
      message += ` ${t('That is over the budget of {0}.', formatCount(summary.overBudget.budget))}`;
    const open = t('Open');
    const copy = t('Copy');
    const actions = summary.outputFiles.length ? [open, copy] : [];
    void vscode.window.showInformationMessage(message, ...actions).then((choice) => {
      if (choice === open) void this.openOutput();
      else if (choice === copy) void this.copyOutput();
    });
  }

  private notifyError(message: string): void {
    if (this.deps.settings().notification === 'never' || this.deps.viewVisible()) return;
    const showLog = t('Show Log');
    void vscode.window.showErrorMessage(t('Packing failed: {0}', message), showLog).then((choice) => {
      if (choice === showLog) void vscode.commands.executeCommand('repomixStudio.showLog');
    });
  }

  get outputFile(): vscode.Uri | undefined {
    const first = this.current.last?.outputFiles[0];
    return first ? vscode.Uri.file(first) : undefined;
  }

  async openOutput(): Promise<void> {
    const uri = this.outputFile;
    if (!uri) {
      void vscode.window.showInformationMessage(t('There is no output file yet. Pack first.'));
      return;
    }
    try {
      await vscode.window.showTextDocument(uri, { preview: true });
    } catch (error) {
      void vscode.window.showErrorMessage(
        t('Could not open {0}: {1}. Pack again to recreate it.', uri.fsPath, (error as Error).message),
      );
    }
  }

  async copyOutput(): Promise<void> {
    const files = this.current.last?.outputFiles ?? [];
    if (files.length === 0) {
      void vscode.window.showInformationMessage(t('There is no output file yet. Pack first.'));
      return;
    }
    if (await this.copyFiles(files)) {
      vscode.window.setStatusBarMessage(t('Copied the packed output to the clipboard.'), 3000);
      const last = this.current.last;
      if (last && !last.copied) this.update({ ...this.current, last: { ...last, copied: true } });
    } else {
      void vscode.window.showErrorMessage(t('Could not read the output file. Pack again to recreate it.'));
    }
  }

  private async packInTerminal(context: PackContext): Promise<void> {
    const settings = this.deps.settings();
    let configFile = context.source.scope !== 'none' ? context.source.path : undefined;
    if (context.pending.count > 0 || context.source.error) {
      // Staged and session changes exist only in memory; the CLI gets them through a temp config.
      await vscode.workspace.fs.createDirectory(this.deps.storage);
      const temp = vscode.Uri.joinPath(this.deps.storage, 'terminal-config.json');
      await vscode.workspace.fs.writeFile(temp, new TextEncoder().encode(JSON.stringify(context.config, null, 2)));
      configFile = temp.fsPath;
    }
    const command = configFile
      ? `${settings.terminalCommand} --config ${quoteArg(configFile)}`
      : settings.terminalCommand;
    if (!this.terminal || this.terminal.exitStatus !== undefined || this.terminalRoot !== context.root) {
      this.terminal = vscode.window.createTerminal({ name: 'Repomix', cwd: context.root });
      this.terminalRoot = context.root;
    }
    this.terminal.show();
    this.terminal.sendText(command);
    this.deps.log.info(`Pack in terminal: ${command}`);
  }

  dispose(): void {
    this.cancel();
    this.changed.dispose();
  }
}
