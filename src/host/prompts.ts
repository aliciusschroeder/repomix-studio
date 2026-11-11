// Native pickers: token budget, root folder, and the choice of scope action when no single one is obvious.
import * as vscode from 'vscode';
import { BUDGET_PRESETS } from '../shared/catalog';
import { formatCount } from '../shared/format';
import type { RootCandidate, ScopeAction } from '../shared/model';
import { parseBudget } from './stateModel';

const t = vscode.l10n.t;

/** A budget from the presets or typed in; 0 means no budget, undefined means cancelled. */
export async function pickBudget(current: number | undefined): Promise<number | undefined> {
  type Item = vscode.QuickPickItem & { value?: number; custom?: boolean };
  const items: Item[] = BUDGET_PRESETS.map((preset) => ({
    label: formatCount(preset),
    value: preset,
    ...(preset === current ? { description: t('current') } : {}),
  }));
  items.push({ label: t('Custom…'), custom: true });
  if (current) items.push({ label: t('No budget'), value: 0 });
  const picked = await vscode.window.showQuickPick(items, {
    title: t('Token budget'),
    placeHolder: t('Choose a budget'),
  });
  if (!picked) return undefined;
  if (!picked.custom) return picked.value;
  const text = await vscode.window.showInputBox({
    title: t('Token budget'),
    prompt: t('Tokens, for example 150000 or 150k. Use 0 for no budget.'),
    value: current ? String(current) : '',
    validateInput: (input) => (parseBudget(input) === undefined ? t('Enter a whole number of tokens.') : undefined),
  });
  return text === undefined ? undefined : parseBudget(text);
}

/** A root from the candidates, or any folder picked in the folder dialog. */
export async function pickRootFolder(
  candidates: readonly RootCandidate[],
  current?: string,
): Promise<string | undefined> {
  type Item = vscode.QuickPickItem & { folder?: string; browse?: boolean };
  const items: Item[] = candidates.map((c) => ({
    label: c.path === current ? `$(check) ${c.label}` : c.label,
    description: c.configFile ?? t('no config file'),
    detail: c.path,
    folder: c.path,
  }));
  items.push({ label: `$(folder-opened) ${t('Choose another folder…')}`, browse: true });
  const picked = await vscode.window.showQuickPick(items, {
    title: t('Repomix root folder'),
    placeHolder: t('Choose the folder Repomix packs'),
  });
  if (!picked?.browse) return picked?.folder;
  const chosen = await vscode.window.showOpenDialog({
    canSelectFiles: false,
    canSelectFolders: true,
    canSelectMany: false,
    ...(current ? { defaultUri: vscode.Uri.file(current) } : {}),
    openLabel: t('Use as Repomix root'),
  });
  return chosen?.[0]?.fsPath;
}

/** Lets the user choose how to bring back an excluded entry. Returns the action id. */
export async function pickScopeAction(path: string, actions: readonly ScopeAction[]): Promise<string | undefined> {
  if (actions.length === 0) {
    void vscode.window.showInformationMessage(
      t('Repomix never packs {0}: it is a symbolic link, a special file or the output file.', path),
    );
    return undefined;
  }
  const picked = await vscode.window.showQuickPick(
    actions.map((a) => ({ label: a.label, ...(a.detail ? { detail: a.detail } : {}), id: a.id })),
    { title: t('Include {0}', path), placeHolder: t('Choose how to bring it back') },
  );
  return picked?.id;
}
