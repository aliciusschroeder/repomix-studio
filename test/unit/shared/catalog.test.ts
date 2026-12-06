// Invariants of the settings catalog (src/shared/catalog.ts) that the sidebar and the schema generator rely on.
import { describe, expect, it } from 'vitest';
import { BUDGET_PRESETS, SECTIONS, SETTINGS, settingAt, settingsOf } from '../../../src/shared/catalog';
import { REPOMIX_DEFAULTS, type RepomixConfig, TRANSFORM_IDS } from '../../../src/shared/model';

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Configs a user can actually end up with: empty, partial, wrong types, unknown values. */

const ODD_CONFIGS: unknown[] = [
  {},
  REPOMIX_DEFAULTS,
  { output: {} },
  { output: { git: {} } },
  { output: null, ignore: null, include: null, security: null, tokenCount: null, input: null },
  { output: { style: 'yaml', filePath: '' } },
  { output: { style: 'markdown', filePath: 'out/[x].md', parsableStyle: true } },
  { output: { git: { sortByChanges: false, includeDiffs: true, includeLogs: true } } },
  {
    output: {
      compress: true,
      removeComments: true,
      removeEmptyLines: true,
      truncateBase64: true,
      showLineNumbers: true,
      fileSummary: false,
      directoryStructure: false,
      files: false,
      includeFullDirectoryStructure: true,
      tokenBudget: 200_000,
    },
  },
  { include: [], ignore: { customPatterns: [] } },
  { include: ['src/**'], ignore: { customPatterns: ['a', 'b'] } },
  { include: 'src/**', ignore: { customPatterns: 'x' } },
  { tokenCount: { encoding: 'nonsense' }, output: { tokenBudget: 'lots' } },
  { security: { enableSecurityCheck: false } },
];

describe('catalog', () => {
  it('has unique paths', () => {
    const paths = SETTINGS.map((s) => s.path);
    expect(new Set(paths).size).toBe(paths.length);
    for (const p of paths) expect(settingAt(p)?.path).toBe(p);
    expect(settingAt('output.nope')).toBeUndefined();
  });

  it('has unique sections, each with settings, and every setting in a known section', () => {
    const ids = SECTIONS.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(settingsOf(id).length, id).toBeGreaterThan(0);
    for (const s of SETTINGS) expect(ids, s.path).toContain(s.section);
    expect(SECTIONS.map((s) => settingsOf(s.id).length).reduce((a, b) => a + b, 0)).toBe(SETTINGS.length);
  });

  it('gives every section at least one essential setting', () => {
    for (const section of SECTIONS) {
      expect(
        settingsOf(section.id).some((s) => s.tier === 'essential'),
        section.id,
      ).toBe(true);
    }
  });

  it('has section summaries that never throw and never come back empty', () => {
    for (const section of SECTIONS) {
      for (const config of ODD_CONFIGS) {
        const text = section.summary(config as RepomixConfig);
        expect(typeof text, `${section.id} ${JSON.stringify(config)}`).toBe('string');
        expect(text.trim().length, `${section.id} ${JSON.stringify(config)}`).toBeGreaterThan(0);
      }
    }
  });

  it('summarizes the defaults plainly', () => {
    const summary = (id: string, c: RepomixConfig = {}) => SECTIONS.find((s) => s.id === id)?.summary(c);
    expect(summary('scope')).toBe('All files');
    expect(summary('scope', { include: ['a'], ignore: { customPatterns: ['b', 'c'] } })).toBe(
      '1 include pattern, 2 ignore patterns',
    );
    expect(summary('output')).toBe('XML to repomix-output.xml');
    expect(summary('output', { output: { style: 'markdown' } })).toBe('Markdown to repomix-output.md');
    expect(summary('contents')).toBe('Summary, tree, files');
    expect(summary('processing')).toBe('Files packed as they are');
    expect(summary('git')).toBe('Sorted by changes');
    expect(summary('security')).toBe('Secret scan on');
    expect(summary('tokens')).toBe('o200k_base');
    expect(summary('tokens', { output: { tokenBudget: 200_000 } })).toBe('o200k_base, budget 200,000');
  });

  it('has setting callbacks that never throw', () => {
    for (const s of SETTINGS) {
      for (const config of ODD_CONFIGS) {
        const c = config as RepomixConfig;
        expect(() => [s.placeholder?.(c), s.relevant?.(c), s.note?.(c)], s.path).not.toThrow();
      }
    }
  });

  it('links each transform id to exactly one setting', () => {
    const linked = SETTINGS.flatMap((s) => (s.transform ? [s.transform] : []));
    expect([...linked].sort(byText)).toEqual([...TRANSFORM_IDS].sort(byText));
    for (const s of SETTINGS.filter((x) => x.transform)) {
      expect(s.control, s.path).toBe('toggle');
      expect(s.section, s.path).toBe('processing');
      expect(s.path, s.path).toBe(`output.${s.transform}`);
    }
  });

  it('has short sentence-case labels and complete help texts', () => {
    for (const s of SETTINGS) {
      expect(s.label.length, s.label).toBeLessThanOrEqual(28);
      expect(s.label, s.label).toMatch(/^[A-Z.]/);
      expect(s.label, s.label).not.toMatch(/[.:]$/);
      // Sentence case: no capitalised word after the first one, except names and acronyms.
      const rest = s.label.split(' ').slice(1);
      for (const word of rest) expect(word, s.label).not.toMatch(/^[A-Z][a-z]+$/);
      expect(s.help, s.path).toMatch(/^[A-Z].*[.)]$/s);
      expect(s.help.length, s.path).toBeLessThanOrEqual(400);
    }
    for (const section of SECTIONS) expect(section.title).toMatch(/^[A-Z][a-z ]+$/);
  });

  it('gives choice controls their options and uses https documentation links', () => {
    for (const s of SETTINGS) {
      if (s.control === 'segmented' || s.control === 'select') {
        expect(s.options?.length, s.path).toBeGreaterThan(1);
        const values = s.options?.map((o) => o.value) ?? [];
        expect(new Set(values).size, s.path).toBe(values.length);
      } else {
        expect(s.options, s.path).toBeUndefined();
      }
      if (s.docs) expect(s.docs, s.path).toMatch(/^https:\/\/repomix\.com\/guide\//);
      if (s.min !== undefined && s.max !== undefined) expect(s.min).toBeLessThan(s.max);
    }
  });

  it('offers ascending budget presets', () => {
    expect([...BUDGET_PRESETS]).toEqual([...BUDGET_PRESETS].sort((a, b) => a - b));
    expect(new Set(BUDGET_PRESETS).size).toBe(BUDGET_PRESETS.length);
  });
});
