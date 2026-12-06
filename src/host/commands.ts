// Every command contributed in package.json: palette and view commands, Explorer commands and the
// `repomixStudio.ctx.*` commands of the webviews' native context menus.
import * as vscode from 'vscode';
import type { FileLevel } from '../shared/model';
import { extensionOf, extensionPattern, nameAnywherePattern } from '../shared/patterns';
import { globToIgnoreLine } from './rules';
import { ROOT_IGNORE_FILE } from './scopeActions';
import type { Studio } from './studio';
import type { ViewHub } from './views';

const t = vscode.l10n.t;

export interface CommandDeps {
  studio: Studio;
  hub: ViewHub;
  log: vscode.LogOutputChannel;
  extensionId: string;
}

/** The `data-vscode-context` object a webview context menu passes to `repomixStudio.ctx.*` (DESIGN §5.4). */
interface WebviewContext {
  section?: string;
  path?: string;
  included?: boolean;
  hasExt?: boolean;
  ruleId?: string;
  ruleList?: string;
}

function webviewContext(arg: unknown): WebviewContext {
  if (typeof arg !== 'object' || arg === null) return {};
  const raw = arg as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
  const out: WebviewContext = {};
  const section = str(raw.webviewSection);
  const path = str(raw.rsPath);
  const ruleId = str(raw.rsRuleId);
  const ruleList = str(raw.rsRuleList);
  if (section !== undefined) out.section = section;
  if (path !== undefined) out.path = path;
  if (typeof raw.rsIncluded === 'boolean') out.included = raw.rsIncluded;
  if (typeof raw.rsHasExt === 'boolean') out.hasExt = raw.rsHasExt;
  if (ruleId !== undefined) out.ruleId = ruleId;
  if (ruleList !== undefined) out.ruleList = ruleList;
  return out;
}

/** Explorer commands get the clicked resource and the selection; from the palette, the active editor's file. */
function explorerTargets(uri: unknown, uris: unknown): vscode.Uri[] {
  if (Array.isArray(uris) && uris.length > 0 && uris.every((u) => u instanceof vscode.Uri)) return uris;
  if (uri instanceof vscode.Uri) return [uri];
  const active = vscode.window.activeTextEditor?.document.uri;
  return active?.scheme === 'file' ? [active] : [];
}

export function registerCommands(deps: CommandDeps): vscode.Disposable[] {
  const { studio, hub, log } = deps;

  /** Wraps a handler so failures end up in the log and in one error message instead of an unhandled rejection. */
  const command = (id: string, handler: (...args: unknown[]) => unknown): vscode.Disposable =>
    vscode.commands.registerCommand(id, async (...args: unknown[]) => {
      try {
        await handler(...args);
      } catch (error) {
        const message = (error as Error).message;
        log.error(`${id} failed: ${message}`);
        void vscode.window.showErrorMessage(message);
      }
    });

  const withExplorerTargets =
    (handler: (targets: vscode.Uri[]) => Promise<void>) => async (uri: unknown, uris: unknown) => {
      const targets = explorerTargets(uri, uris);
      if (targets.length === 0) {
        void vscode.window.showInformationMessage(t('Select a file or folder in the Explorer first.'));
        return;
      }
      await handler(targets);
    };

  /** Runs a context-menu handler with the checked root-relative path of the clicked row. */
  const withPath =
    (handler: (path: string, context: WebviewContext) => unknown) =>
    async (arg: unknown): Promise<void> => {
      const context = webviewContext(arg);
      if (context.path === undefined) return;
      await handler(studio.checkPath(context.path), context);
    };

  const withRule =
    (handler: (ruleId: string, pattern: string) => unknown) =>
    async (arg: unknown): Promise<void> => {
      const { ruleId } = webviewContext(arg);
      const rule = ruleId ? studio.ruleById(ruleId) : undefined;
      if (ruleId && rule) await handler(ruleId, rule.pattern);
    };

  const level = (value: FileLevel) =>
    withPath((path, context) => studio.setLevel(path, context.section === 'rsDir', value, 'context'));

  const absolute = (relative: string): vscode.Uri | undefined => {
    const root = studio.root;
    return root ? vscode.Uri.joinPath(vscode.Uri.file(root), ...relative.split('/')) : undefined;
  };

  return [
    command('repomixStudio.pack', () => studio.pack()),
    command('repomixStudio.packToClipboard', () => studio.pack('clipboard', 'builtin')),
    command('repomixStudio.packInTerminal', () => studio.pack('file', 'terminal')),
    command('repomixStudio.cancelPack', () => studio.cancelPack()),
    command('repomixStudio.openScopeEditor', () => hub.openScopeEditor()),
    command('repomixStudio.openConfigFile', () => studio.openConfigFile()),
    command('repomixStudio.createConfigFile', () => studio.createConfigFile()),
    command('repomixStudio.selectRoot', () => studio.pickRoot()),
    command('repomixStudio.refresh', () => studio.rescan()),
    command('repomixStudio.setTokenBudget', () => studio.setBudget('prompt')),
    command('repomixStudio.openOutput', () => studio.openOutput()),
    command('repomixStudio.copyOutput', () => studio.copyOutput()),
    command('repomixStudio.undo', () => studio.undo()),
    command('repomixStudio.redo', () => studio.redo()),
    command(
      'repomixStudio.includePath',
      withExplorerTargets((targets) => studio.explorerScope(targets, true)),
    ),
    command(
      'repomixStudio.excludePath',
      withExplorerTargets((targets) => studio.explorerScope(targets, false)),
    ),
    command(
      'repomixStudio.revealInScope',
      withExplorerTargets((targets) => studio.revealInScope(targets[0] as vscode.Uri)),
    ),
    command('repomixStudio.useFolderAsRoot', async (uri: unknown) => {
      if (uri instanceof vscode.Uri) await studio.useFolderAsRoot(uri);
    }),
    command('repomixStudio.openSettings', () =>
      vscode.commands.executeCommand('workbench.action.openSettings', `@ext:${deps.extensionId}`),
    ),
    command('repomixStudio.showLog', () => log.show(true)),
    command('repomixStudio.restartEngine', () => studio.restartEngine()),
    command('repomixStudio.showDismissedHints', () => studio.showDismissedHints()),

    command(
      'repomixStudio.ctx.open',
      withPath((path) => studio.openRelative(path)),
    ),
    command(
      'repomixStudio.ctx.openToSide',
      withPath((path) => studio.openRelative(path, { toSide: true })),
    ),
    command(
      'repomixStudio.ctx.revealInExplorer',
      withPath((path) => vscode.commands.executeCommand('revealInExplorer', absolute(path))),
    ),
    command(
      'repomixStudio.ctx.copyPath',
      withPath((path) => vscode.env.clipboard.writeText(path)),
    ),
    command(
      'repomixStudio.ctx.exclude',
      withPath((path) => studio.changeScope([path], false, 'context')),
    ),
    command(
      'repomixStudio.ctx.include',
      withPath((path) => studio.changeScope([path], true, 'context')),
    ),
    command(
      'repomixStudio.ctx.explain',
      withPath((path) => studio.reveal({ type: 'reveal', path, explain: true }, false)),
    ),
    command(
      'repomixStudio.ctx.ignoreExtension',
      withPath((path) => {
        const extension = extensionOf(path);
        return extension
          ? studio.ruleEdit({ op: 'add', list: 'ignore', pattern: extensionPattern(extension) }, 'context')
          : undefined;
      }),
    ),
    command(
      'repomixStudio.ctx.ignoreNameAnywhere',
      withPath((path) =>
        studio.ruleEdit(
          { op: 'add', list: 'ignore', pattern: nameAnywherePattern(path.slice(path.lastIndexOf('/') + 1)) },
          'context',
        ),
      ),
    ),
    command('repomixStudio.ctx.levelFull', level('full')),
    command('repomixStudio.ctx.levelCompress', level('compress')),
    command('repomixStudio.ctx.levelTreeOnly', level('treeOnly')),
    command(
      'repomixStudio.ctx.diff',
      withPath((path) => studio.openDiff(path, 'current')),
    ),
    command(
      'repomixStudio.ctx.focusRule',
      withRule((ruleId) => studio.reveal({ type: 'reveal', ruleId }, false)),
    ),
    command(
      'repomixStudio.ctx.copyPattern',
      withRule((_, pattern) => vscode.env.clipboard.writeText(pattern)),
    ),
    command(
      'repomixStudio.ctx.removeRule',
      withRule((ruleId) => studio.ruleEdit({ op: 'remove', id: ruleId }, 'context')),
    ),
    command(
      'repomixStudio.ctx.moveRuleToRepomixignore',
      withRule((ruleId, pattern) =>
        studio.runEdits(
          t('Move "{0}" to .repomixignore', pattern),
          [
            { kind: 'rule', op: { op: 'remove', id: ruleId } },
            {
              kind: 'ignoreFile',
              file: ROOT_IGNORE_FILE,
              edits: [{ kind: 'append', lines: [globToIgnoreLine(pattern)] }],
            },
          ],
          'context',
        ),
      ),
    ),
  ];
}
