import { describe, expect, it } from 'vitest';
import { SECTIONS, settingAt } from '../../../src/shared/catalog';
import type { RepomixConfig } from '../../../src/shared/model';
import { allSections, issuesFor, looseIssues, matchesFilter, sectionRows } from '../../../src/webview/state/settings';

const section = (id: string) => SECTIONS.find((s) => s.id === id)!;
const noFilter = { query: '', changedOnly: false };
const paths = (rows: { path: string }[]) => rows.map((r) => r.path);

describe('settings filter', () => {
  it('matches label, key, help and keywords, every word', () => {
    const compress = settingAt('output.compress')!;
    expect(matchesFilter(compress, 'compress')).toBe(true);
    expect(matchesFilter(compress, 'output.compress')).toBe(true);
    expect(matchesFilter(compress, 'tree-sitter')).toBe(true);
    expect(matchesFilter(compress, 'SIGNATURES bodies')).toBe(true);
    expect(matchesFilter(compress, 'compress clipboard')).toBe(false);
    expect(matchesFilter(compress, '   ')).toBe(true);
  });

  it('shows matches across sections without folding, and hides sections without matches', () => {
    const all = allSections({}, { query: 'tokenizer', changedOnly: false }, false, []);
    const visible = all.filter((s) => s.visible);
    expect(visible.map((s) => s.def.id)).toEqual(['tokens']);
    expect(paths(visible[0]!.rows)).toEqual(['tokenCount.encoding']);
  });

  it('Changed shows only settings that differ from the default', () => {
    const config: RepomixConfig = { output: { compress: true, removeComments: false, git: { includeLogs: true } } };
    const all = allSections(config, { query: '', changedOnly: true }, false, []);
    const rows = all.flatMap((s) => paths(s.rows));
    // removeComments: false equals the default, so it is not a change.
    expect(rows).toEqual(['output.compress', 'output.git.includeLogs']);
  });

  it('combines the text query with Changed', () => {
    const config: RepomixConfig = { output: { compress: true, removeEmptyLines: true } };
    const all = allSections(config, { query: 'empty', changedOnly: true }, false, []);
    expect(all.flatMap((s) => paths(s.rows))).toEqual(['output.removeEmptyLines']);
  });
});

describe('tiers', () => {
  it('folds advanced settings behind Show n more', () => {
    const r = sectionRows(section('output'), {}, { filter: noFilter, showAdvanced: false, expanded: false });
    expect(paths(r.rows)).toEqual([
      'output.style',
      'output.filePath',
      'output.headerText',
      'output.instructionFilePath',
      'output.copyToClipboard',
    ]);
    expect(paths(r.folded)).toEqual(['output.splitOutput', 'output.parsableStyle', 'output.filePathStyle']);
  });

  it('keeps a changed advanced setting visible', () => {
    const r = sectionRows(
      section('output'),
      { output: { parsableStyle: true } },
      {
        filter: noFilter,
        showAdvanced: false,
        expanded: false,
      },
    );
    expect(paths(r.rows)).toContain('output.parsableStyle');
    expect(paths(r.folded)).toEqual(['output.splitOutput', 'output.filePathStyle']);
    expect(r.changed).toBe(1);
  });

  it('folds nothing when expanded or with showAdvanced', () => {
    for (const opts of [
      { filter: noFilter, showAdvanced: true, expanded: false },
      { filter: noFilter, showAdvanced: false, expanded: true },
    ]) {
      const r = sectionRows(section('output'), {}, opts);
      expect(r.folded).toEqual([]);
      expect(r.rows).toHaveLength(8);
    }
  });

  it('hides settings that cannot have an effect', () => {
    const off = sectionRows(section('git'), {}, { filter: noFilter, showAdvanced: true, expanded: false });
    expect(paths(off.rows)).not.toContain('output.git.includeLogsCount');
    const on = sectionRows(
      section('git'),
      { output: { git: { includeLogs: true } } },
      {
        filter: noFilter,
        showAdvanced: true,
        expanded: false,
      },
    );
    expect(paths(on.rows)).toContain('output.git.includeLogsCount');
  });

  it('orders essential, then common, then advanced', () => {
    const r = sectionRows(section('scope'), {}, { filter: noFilter, showAdvanced: true, expanded: false });
    const tiers = r.rows.map((s) => s.tier);
    expect(tiers).toEqual(
      [...tiers].sort(
        (a, b) => ['essential', 'common', 'advanced'].indexOf(a) - ['essential', 'common', 'advanced'].indexOf(b),
      ),
    );
  });
});

describe('issues', () => {
  const issues = [
    { path: 'output.git.includeLogsCount', message: 'Must be at least 1.', severity: 'error' as const },
    { path: 'input.processors.0.command', message: 'Required.', severity: 'error' as const },
    { path: '', message: 'Unknown key "outptu".', severity: 'warning' as const },
  ];
  it('assigns issues to their setting, including nested paths', () => {
    expect(issuesFor(issues, 'output.git.includeLogsCount')).toHaveLength(1);
    expect(issuesFor(issues, 'input.processors')).toHaveLength(1);
    expect(issuesFor(issues, 'output.git.includeLogs')).toHaveLength(0);
  });
  it('keeps file-level issues for the top of the panel', () => {
    expect(looseIssues(issues).map((i) => i.message)).toEqual(['Unknown key "outptu".']);
  });
});

describe('section summaries', () => {
  const summary = (id: string, config: RepomixConfig) => section(id).summary(config);
  it('say the current value in one line', () => {
    expect(summary('scope', {})).toBe('All files');
    expect(summary('scope', { include: ['src/**'], ignore: { customPatterns: ['a', 'b'] } })).toBe(
      '1 include pattern, 2 ignore patterns',
    );
    expect(summary('output', { output: { style: 'markdown' } })).toBe('Markdown to repomix-output.md');
    expect(summary('contents', { output: { fileSummary: false } })).toBe('Tree, files');
    expect(summary('processing', {})).toBe('Files packed as they are');
    expect(summary('processing', { output: { compress: true, showLineNumbers: true } })).toBe(
      'Compressed, line numbers',
    );
    expect(summary('security', { security: { enableSecurityCheck: false } })).toBe('Secret scan off');
    expect(summary('tokens', { output: { tokenBudget: 200000 } })).toBe('o200k_base, budget 200,000');
  });
});
