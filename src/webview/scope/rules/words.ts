// Rule figures in plain words, shared by the rule rows, the add field and the compact sidebar lists.
import { formatCount, formatDelta, formatTokens, plural } from '../../../shared/format';
import type { RuleList } from '../../../shared/model';
import { notableFrontier, type RuleFigures } from './figures';

export interface FigureWords {
  /** Short signed token figure for the end of the row, e.g. `−41.2k`. Empty when there is nothing to show. */
  tokens: string;
  tone: 'gain' | 'loss' | 'none';
  /** One muted line under the pattern, e.g. `Removes 12 files, matches 140`. */
  meta: string;
  /** True when the rule matches nothing at all. */
  empty: boolean;
}

const files = (n: number) => plural(Math.abs(n), 'file', 'files');

export function figureWords(
  f: RuleFigures,
  list: RuleList,
  enabled: boolean,
  numberFormat: 'compact' | 'full',
  frontier?: readonly string[],
): FigureWords {
  const approx = f.approximate ? '≈' : '';
  const unread = notableFrontier(frontier);
  if (f.matchFiles === 0 && f.matchUnscanned === 0) {
    return {
      tokens: '',
      tone: 'none',
      meta:
        unread.length > 0
          ? `Matches nothing that was scanned; it may match inside ${unread.slice(0, 2).join(', ')}${unread.length > 2 ? ` and ${unread.length - 2} more` : ''}`
          : 'Matches nothing',
      empty: true,
    };
  }
  const matched = f.matchFiles > f.effectFiles ? `, matches ${formatCount(f.matchFiles)}` : '';
  const unscanned = f.matchUnscanned > 0 ? ` and ${plural(f.matchUnscanned, 'unread folder', 'unread folders')}` : '';
  if (list === 'level') {
    const verb = enabled ? 'Sets the detail of' : 'Would set the detail of';
    return {
      tokens: f.tokens > 0 ? `${approx}${formatTokens(f.tokens, numberFormat)}` : '',
      tone: 'none',
      meta: f.effectFiles > 0 ? `${verb} ${files(f.effectFiles)}${matched}` : `Changes nothing${matched}`,
      empty: false,
    };
  }
  if (f.files === 0) {
    const why = list === 'ignore' && enabled ? ', other rules exclude these files too' : '';
    return {
      tokens: '',
      tone: 'none',
      meta: `${enabled ? 'Changes nothing' : 'Would change nothing'}${why}${matched ? `${matched}` : ''}${unscanned}`,
      empty: false,
    };
  }
  const adds = f.files > 0;
  const verb = enabled ? (adds ? 'Adds' : 'Removes') : adds ? 'Would add' : 'Would remove';
  return {
    tokens: f.tokens !== 0 || !approx ? `${approx}${formatDelta(f.tokens, numberFormat)}` : '',
    tone: adds ? 'gain' : 'loss',
    meta: `${verb} ${files(f.files)}${matched}${unscanned}`,
    empty: false,
  };
}

/** Preview of a pattern that is being typed, as one sentence. */
export function previewSentence(f: RuleFigures, list: RuleList, numberFormat: 'compact' | 'full'): string {
  if (f.matchFiles === 0 && f.matchUnscanned === 0) return 'Matches no files';
  if (list === 'level') {
    return f.effectFiles > 0
      ? `Would change the detail of ${files(f.effectFiles)}`
      : `Matches ${files(f.matchFiles)}, changes nothing`;
  }
  if (f.files === 0) return `Matches ${files(f.matchFiles)}, changes nothing`;
  const tokens = formatTokens(Math.abs(f.tokens), numberFormat);
  return `Would ${f.files > 0 ? 'add' : 'remove'} ${files(f.files)}, ${f.approximate ? '≈' : ''}${tokens} tokens`;
}
