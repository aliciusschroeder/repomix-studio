// One left-aligned status bar item with the token total of the scope (DESIGN §5.6).
import * as vscode from 'vscode';
import { formatCount, formatPercent, formatTokens } from '../shared/format';
import type { BudgetInfo, PackState } from '../shared/model';
import type { ScopeTotals } from './stateModel';

const t = vscode.l10n.t;
const LAST_KEY = 'repomixStudio.lastTotals';

export interface StatusInput {
  enabled: boolean;
  root?: string;
  totals?: ScopeTotals;
  budget: BudgetInfo;
  pack: PackState;
  numberFormat: 'compact' | 'full';
}

export class StatusBar implements vscode.Disposable {
  private readonly item = vscode.window.createStatusBarItem('repomixStudio.tokens', vscode.StatusBarAlignment.Left, 50);

  constructor(private readonly state: vscode.Memento) {
    this.item.name = 'Repomix Studio';
    this.item.command = 'repomixStudio.panel.focus';
  }

  update(input: StatusInput): void {
    if (!input.enabled || !input.root) {
      this.item.hide();
      return;
    }
    // Until a scan ran in this window, the numbers of the last session stand in.
    const key = `${LAST_KEY}:${input.root}`;
    let totals = input.totals;
    if (totals && totals.pending === 0) void this.state.update(key, totals);
    totals ??= this.state.get<ScopeTotals>(key);

    if (input.pack.running) {
      this.item.text = `$(sync~spin) ${t('Packing')}`;
    } else if (totals) {
      const approx = totals.pending > 0 || totals.estimated ? '≈' : '';
      this.item.text = `$(package) ${approx}${formatTokens(totals.tokens, input.numberFormat)}`;
    } else {
      this.item.text = '$(package) Repomix';
    }
    const over = input.budget.limit > 0 && (totals?.tokens ?? 0) > input.budget.limit;
    this.item.backgroundColor = over ? new vscode.ThemeColor('statusBarItem.warningBackground') : undefined;
    this.item.tooltip = this.tooltip(input, totals);
    this.item.show();
  }

  private tooltip(input: StatusInput, totals: ScopeTotals | undefined): vscode.MarkdownString {
    const md = new vscode.MarkdownString(undefined, true);
    md.isTrusted = {
      enabledCommands: ['repomixStudio.pack', 'repomixStudio.openScopeEditor', 'repomixStudio.panel.focus'],
    };
    md.appendMarkdown(`**Repomix Studio**\n\n`);
    if (totals) {
      md.appendMarkdown(`${t('{0} files in scope', formatCount(totals.files))}  \n`);
      md.appendMarkdown(`${t('{0} tokens', formatCount(totals.tokens))}`);
      if (totals.pending > 0) md.appendMarkdown(` ${t('(counting)')}`);
      md.appendMarkdown('  \n');
      if (input.budget.limit > 0) {
        md.appendMarkdown(
          `${t('{0} of the budget of {1}', formatPercent(totals.tokens / input.budget.limit), formatCount(input.budget.limit))}  \n`,
        );
      }
    } else {
      md.appendMarkdown(`${t('Not scanned yet')}  \n`);
    }
    md.appendMarkdown(
      `\n[${t('Pack')}](command:repomixStudio.pack)&nbsp;&nbsp;[${t('Open Scope Editor')}](command:repomixStudio.openScopeEditor)`,
    );
    return md;
  }

  dispose(): void {
    this.item.dispose();
  }
}
