// Hints the user dismissed on a single rule, and the per-session count that offers to hide a hint type for good
// (`repomixStudio.scope.hiddenHints`). Pure: no `vscode` import.
import type { PatternHint, RuleList } from '../shared/model';

/** After this many dismissals of one hint type in one session and root, offer to hide the type everywhere. */
export const OFFER_AFTER_DISMISSALS = 3;

/**
 * A dismissal belongs to a rule's list, pattern and hint code. Keyed by pattern rather than rule id, so it
 * survives the config being edited by hand, and an edited pattern counts as a new rule whose hints show again.
 */
export const dismissalKey = (list: RuleList, pattern: string, code: string): string =>
  `${list}\u0000${pattern}\u0000${code}`;

/** Dismissals read back from workspace state; anything malformed is dropped. */
export const sanitizeDismissals = (value: unknown): string[] =>
  Array.isArray(value)
    ? [...new Set(value.filter((v): v is string => typeof v === 'string' && v.split('\u0000').length === 3))]
    : [];

/** Hints of one rule without those dismissed on it. */
export const undismissed = (
  hints: PatternHint[],
  list: RuleList,
  pattern: string,
  dismissed: ReadonlySet<string>,
): PatternHint[] =>
  dismissed.size === 0 ? hints : hints.filter((h) => !dismissed.has(dismissalKey(list, pattern, h.code)));

/** Counts dismissals per root and hint code for this session, and says when to offer hiding the type. */
export class DismissalCounter {
  private readonly counts = new Map<string, number>();
  private readonly offered = new Set<string>();

  constructor(private readonly threshold = OFFER_AFTER_DISMISSALS) {}

  /** Records one dismissal; true exactly once per root and code, when the count reaches the threshold. */
  record(root: string, code: string): boolean {
    const key = `${root}\u0000${code}`;
    const count = (this.counts.get(key) ?? 0) + 1;
    this.counts.set(key, count);
    if (count < this.threshold || this.offered.has(key)) return false;
    this.offered.add(key);
    return true;
  }
}
