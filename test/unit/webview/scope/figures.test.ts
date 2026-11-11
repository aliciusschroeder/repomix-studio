import { describe, expect, it } from 'vitest';
import { bitSet, bitsNew } from '../../../../src/shared/bits';
import { R_CUSTOM } from '../../../../src/shared/model';
import { notableFrontier, ruleFigures, sourceFigures } from '../../../../src/webview/scope/rules/figures';
import { figureWords, previewSentence } from '../../../../src/webview/scope/rules/words';
import { build, ROWS } from '../fixtures';

const rows = ROWS.map((r) => (r.path === 'tests/x.test.ts' ? { ...r, flags: R_CUSTOM } : r));
const { universe, scope, tokens } = build(rows);
const at = (p: string) => universe.paths.indexOf(p);
const sets = (match: string[], effect: string[]) => {
  const m = bitsNew(universe.paths.length);
  const e = bitsNew(universe.paths.length);
  for (const p of match) bitSet(m, at(p));
  for (const p of effect) bitSet(e, at(p));
  return { match: m, effect: e };
};

describe('rule figures', () => {
  it('an enabled ignore rule removes what its effect holds', () => {
    const f = ruleFigures(sets(['tests', 'tests/x.test.ts'], ['tests/x.test.ts']), universe, scope, tokens, true);
    expect(f).toMatchObject({ matchFiles: 1, effectFiles: 1, files: -1, tokens: -150 });
    expect(figureWords(f, 'ignore', true, 'compact').meta).toBe('Removes 1 file');
    expect(figureWords(f, 'ignore', true, 'compact').tone).toBe('loss');
  });

  it('a switched-off ignore rule says what switching it on would remove', () => {
    const f = ruleFigures(sets(['src/a.ts', 'src/b.ts'], ['src/a.ts']), universe, scope, tokens, false);
    expect(f.files).toBe(-1);
    expect(f.tokens).toBe(-1000);
    const w = figureWords(f, 'ignore', false, 'compact');
    expect(w.meta).toBe('Would remove 1 file, matches 2');
    expect(w.tokens).toBe('−1k');
  });

  it('an include rule adds files', () => {
    const f = ruleFigures(sets(['src/a.ts', 'src/b.ts'], ['src/a.ts', 'src/b.ts']), universe, scope, tokens, true);
    expect(f.files).toBe(2);
    expect(figureWords(f, 'include', true, 'compact').tone).toBe('gain');
  });

  it('marks pending counts as approximate', () => {
    const f = ruleFigures(sets(['src/lib/c.ts'], ['src/lib/c.ts']), universe, scope, tokens, true);
    expect(f.approximate).toBe(true);
  });

  it('a rule that matches nothing says so, and names unread folders worth a look', () => {
    const f = ruleFigures(sets([], []), universe, scope, tokens, true);
    expect(figureWords(f, 'ignore', true, 'compact').meta).toBe('Matches nothing');
    expect(figureWords(f, 'ignore', true, 'compact', ['.git', 'vendor']).meta).toContain('vendor');
    expect(notableFrontier(['.git', 'a/node_modules', 'out'])).toEqual(['out']);
  });

  it('level rules are not signed', () => {
    const f = ruleFigures(sets(['src/a.ts'], ['src/a.ts']), universe, scope, tokens, true, true);
    expect(figureWords(f, 'level', true, 'compact').meta).toBe('Sets the detail of 1 file');
  });

  it('previews in words', () => {
    const f = ruleFigures(sets(['src/a.ts'], ['src/a.ts']), universe, scope, tokens, false);
    expect(previewSentence(f, 'ignore', 'full')).toBe('Would remove 1 file, 1,000 tokens');
  });

  it('source figures count hidden files and those only the source hides', () => {
    const f = sourceFigures(sets(['tests/x.test.ts', 'docs/a.md'], ['tests/x.test.ts']), universe, scope, tokens);
    expect(f).toEqual({ hides: 2, hidesUnscanned: 0, alone: 1, aloneTokens: 150 });
  });
});
