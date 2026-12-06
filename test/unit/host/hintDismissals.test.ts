import { describe, expect, it } from 'vitest';
import {
  DismissalCounter,
  dismissalKey,
  OFFER_AFTER_DISMISSALS,
  sanitizeDismissals,
  undismissed,
} from '../../../src/host/hintDismissals';
import { deriveRules, emptyMemory, reconcile, ruleHint } from '../../../src/host/rules';
import type { RepomixConfig } from '../../../src/shared/model';
import { withoutHidden } from '../../../src/shared/patterns';

const config: RepomixConfig = { include: ['*.py', 'src/**'], ignore: { customPatterns: ['*.log'] } };
const memory = reconcile(emptyMemory(), config);
const codesOf = (pattern: string, rules = deriveRules(memory, config)) =>
  rules.find((r) => r.pattern === pattern)!.hints.map((h) => h.code);

describe('hint dismissals', () => {
  it('hides a dismissed hint on its own rule only', () => {
    expect(codesOf('*.py')).toEqual(['root-only']);
    expect(codesOf('*.log')).toEqual(['root-only']);
    const dismissed = new Set([dismissalKey('include', '*.py', 'root-only')]);
    const rules = deriveRules(memory, config, (hints, list, pattern) => undismissed(hints, list, pattern, dismissed));
    expect(codesOf('*.py', rules)).toEqual([]);
    expect(codesOf('*.log', rules)).toEqual(['root-only']);
  });

  it('shows the hint again once the pattern changes', () => {
    const dismissed = new Set([dismissalKey('include', '*.py', 'root-only')]);
    const edited: RepomixConfig = { ...config, include: ['*.ts', 'src/**'] };
    const rules = deriveRules(reconcile(memory, edited), edited, (hints, list, pattern) =>
      undismissed(hints, list, pattern, dismissed),
    );
    expect(codesOf('*.ts', rules)).toEqual(['root-only']);
  });

  it('hides whole kinds of hints from the setting', () => {
    const rules = deriveRules(memory, config, (hints) => withoutHidden(hints, ['root-only']));
    expect(rules.flatMap((r) => r.hints)).toEqual([]);
  });

  it('looks up a rule hint by id and code, also when it is not shown', () => {
    const id = memory.include[0]!.id;
    expect(ruleHint(memory, config, id, 'root-only')).toMatchObject({
      list: 'include',
      pattern: '*.py',
      hint: { code: 'root-only', message: 'Matches in the root folder only.' },
    });
    expect(ruleHint(memory, config, id, 'duplicate')).toBeUndefined();
    expect(ruleHint(memory, config, 'r999', 'root-only')).toBeUndefined();
  });

  it('reads back only well-formed dismissals', () => {
    const key = dismissalKey('ignore', '*.log', 'root-only');
    expect(sanitizeDismissals([key, key, 'nope', 3, null])).toEqual([key]);
    expect(sanitizeDismissals(undefined)).toEqual([]);
    expect(sanitizeDismissals({ key })).toEqual([]);
  });

  it('offers to hide a kind once, after enough dismissals in the same root', () => {
    const counter = new DismissalCounter();
    const results = Array.from({ length: OFFER_AFTER_DISMISSALS + 2 }, () => counter.record('/a', 'root-only'));
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(results[OFFER_AFTER_DISMISSALS - 1]).toBe(true);
    // Other roots and other kinds count separately.
    expect(counter.record('/b', 'root-only')).toBe(false);
    expect(counter.record('/a', 'duplicate')).toBe(false);
  });
});
