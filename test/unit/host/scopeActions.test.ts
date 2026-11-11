import { describe, expect, it } from 'vitest';
import { formatMessage } from '../../../src/host/l10n';
import { emptyMemory, type RuleMemory, reconcile } from '../../../src/host/rules';
import {
  buildScopeActions,
  levelEdits,
  planScopeAction,
  primaryAction,
  reincludeLines,
  type ScopeContext,
} from '../../../src/host/scopeActions';
import { DEFAULT_IGNORE_PATTERNS } from '../../../src/shared/defaultIgnore';
import type { ExplainRaw } from '../../../src/shared/engineProtocol';
import {
  R_CUSTOM,
  R_DEFAULT,
  R_DOTIGNORE,
  R_GIT_EXCLUDE,
  R_GITIGNORE,
  R_INCLUDE_MISS,
  R_OUTPUT_FILE,
  R_REPOMIXIGNORE,
  R_SYMLINK,
  type ReasonDetail,
  type RepomixConfig,
} from '../../../src/shared/model';

const raw = (path: string, reasons: ReasonDetail[] = [], extra: Partial<ExplainRaw> = {}): ExplainRaw => ({
  path,
  found: true,
  isDir: false,
  flags: reasons.reduce((flags, r) => flags | r.flag, 0),
  tokenState: 2,
  tokens: 10,
  reasons,
  includedBy: [],
  siblings: {},
  ...extra,
});

const ctx = (config: RepomixConfig = {}, overrides: Partial<ScopeContext> = {}): ScopeContext => ({
  rules: reconcile(emptyMemory(), config),
  excludeTarget: 'customPatterns',
  t: formatMessage,
  ...overrides,
});

const ids = (entry: ExplainRaw, context: ScopeContext) => buildScopeActions(entry, context).map((a) => a.id);
const primaryId = (entry: ExplainRaw, context: ScopeContext) => primaryAction(entry, context)?.action.id;

describe('exclude (entry in scope)', () => {
  it('removes the include line that names exactly this entry', () => {
    const context = ctx({ include: ['src/a.ts', 'docs/**'] });
    const entry = raw('src/a.ts', [], { includedBy: ['src/a.ts'] });
    const id = context.rules.include[0]?.id;
    expect(primaryId(entry, context)).toBe(`include.remove:${id}`);
    expect(planScopeAction(entry, `include.remove:${id}`, context)?.edits).toEqual([
      { kind: 'rule', op: { op: 'remove', id } },
    ]);
  });

  it('does not offer removing the include line when another include pattern still matches', () => {
    const context = ctx({ include: ['src/a.ts', 'src/**'] });
    const entry = raw('src/a.ts', [], { includedBy: ['src/a.ts', 'src/**'] });
    expect(ids(entry, context).some((id) => id.startsWith('include.remove'))).toBe(false);
    expect(primaryId(entry, context)).toBe('exclude.custom');
  });

  it('adds an escaped ignore pattern when the target is customPatterns', () => {
    const entry = raw('app/[id]/page.tsx');
    const context = ctx();
    expect(ids(entry, context)).toEqual([
      'exclude.custom',
      'exclude.repomixignore',
      'exclude.extension',
      'exclude.name',
      'level.treeOnly',
      'level.compress',
    ]);
    expect(primaryId(entry, context)).toBe('exclude.custom');
    expect(planScopeAction(entry, 'exclude.custom', context)?.edits).toEqual([
      { kind: 'rule', op: { op: 'add', list: 'ignore', pattern: 'app/\\[id\\]/page.tsx' } },
    ]);
  });

  it('adds a .repomixignore line when that is the target', () => {
    const entry = raw('build', [], { isDir: true });
    const context = ctx({}, { excludeTarget: 'repomixignore' });
    const actions = buildScopeActions(entry, context);
    expect(actions[0]).toMatchObject({ id: 'exclude.repomixignore', primary: true, detail: '/build/' });
    expect(actions[1]).toMatchObject({ id: 'exclude.custom', detail: 'build/**' });
    expect(planScopeAction(entry, 'exclude.repomixignore', context)?.edits).toEqual([
      { kind: 'ignoreFile', file: '.repomixignore', edits: [{ kind: 'append', lines: ['/build/'] }] },
    ]);
  });

  it('switches an identical switched-off ignore rule back on instead of adding a duplicate', () => {
    const memory: RuleMemory = {
      ...emptyMemory(),
      ignore: [{ id: 'r9', pattern: 'a.log', enabled: false }],
      nextId: 10,
    };
    const plan = planScopeAction(raw('a.log'), 'exclude.custom', { ...ctx(), rules: memory });
    expect(plan?.edits).toEqual([{ kind: 'rule', op: { op: 'toggle', id: 'r9', enabled: true } }]);
  });

  it('offers extension and name patterns for files', () => {
    const context = ctx();
    const actions = buildScopeActions(raw('src/data/big.json'), context);
    expect(actions.find((a) => a.id === 'exclude.extension')).toMatchObject({
      label: 'Ignore every *.json file',
      detail: '**/*.json',
    });
    expect(actions.find((a) => a.id === 'exclude.name')?.detail).toBe('**/big.json');
  });

  it('offers no extension action for dotfiles and folders', () => {
    expect(ids(raw('.env'), ctx())).not.toContain('exclude.extension');
    const folder = raw('pkg/fixtures', [], { isDir: true });
    expect(ids(folder, ctx())).not.toContain('exclude.extension');
    expect(buildScopeActions(folder, ctx()).find((a) => a.id === 'exclude.name')?.detail).toBe('**/fixtures');
  });

  it('offers detail levels as first-matching rules', () => {
    const plan = planScopeAction(raw('gen', [], { isDir: true }), 'level.treeOnly', ctx());
    expect(plan?.edits).toEqual([
      { kind: 'rule', op: { op: 'add', list: 'level', pattern: 'gen/**', level: 'treeOnly', index: 0 } },
    ]);
  });
});

describe('include (entry out of scope)', () => {
  it('removes a custom pattern that is exactly this entry', () => {
    const context = ctx({ ignore: { customPatterns: ['secret.txt'] } });
    const id = context.rules.ignore[0]?.id as string;
    const entry = raw('secret.txt', [{ flag: R_CUSTOM, ruleId: id, pattern: 'secret.txt' }]);
    expect(buildScopeActions(entry, context)).toEqual([
      { id: `custom.remove:${id}`, label: 'Remove ignore pattern', detail: 'secret.txt', primary: true },
    ]);
  });

  it('offers switching off a broader custom pattern with the number of other files', () => {
    const context = ctx({ ignore: { customPatterns: ['**/*.log'] } });
    const id = context.rules.ignore[0]?.id as string;
    const entry = raw('a.log', [{ flag: R_CUSTOM, ruleId: id, pattern: '**/*.log' }], { siblings: { [id]: 118 } });
    const [action] = buildScopeActions(entry, context);
    expect(action).toEqual({
      id: `custom.off:${id}`,
      label: 'Switch off "**/*.log"',
      detail: 'Also brings back 118 other files',
    });
    expect(primaryAction(entry, context)).toBeUndefined();
    expect(planScopeAction(entry, `custom.off:${id}`, context)?.edits).toEqual([
      { kind: 'rule', op: { op: 'toggle', id, enabled: false } },
    ]);
  });

  it('treats a match through a parent folder as broader', () => {
    const context = ctx({ ignore: { customPatterns: ['docs/**'] } });
    const id = context.rules.ignore[0]?.id as string;
    const entry = raw('docs', [{ flag: R_CUSTOM, ruleId: id, pattern: 'docs/**', via: 'docs' }], { isDir: true });
    expect(ids(entry, context)).toEqual([`custom.off:${id}`]);
  });

  it('adds an include pattern when none matches', () => {
    const context = ctx({ include: ['src/**'] });
    const entry = raw('README.md', [{ flag: R_INCLUDE_MISS }]);
    expect(primaryId(entry, context)).toBe('include.add');
    expect(planScopeAction(entry, 'include.add', context)?.edits).toEqual([
      { kind: 'rule', op: { op: 'add', list: 'include', pattern: 'README.md' } },
    ]);
    const folder = raw('docs', [{ flag: R_INCLUDE_MISS }], { isDir: true });
    expect(buildScopeActions(folder, context)[0]?.detail).toBe('docs/**');
  });

  it('cannot express paths with glob characters as include patterns', () => {
    expect(buildScopeActions(raw('weird*.txt', [{ flag: R_INCLUDE_MISS }]), ctx())).toEqual([]);
  });

  it('re-includes a .gitignore match with one line', () => {
    const entry = raw('generated.ts', [{ flag: R_GITIGNORE, file: '.gitignore', line: 3, pattern: 'generated.ts' }]);
    const context = ctx();
    expect(ids(entry, context)).toEqual(['reinclude', 'source.off:gitignore']);
    expect(primaryId(entry, context)).toBe('reinclude');
    expect(planScopeAction(entry, 'reinclude', context)?.edits).toEqual([
      { kind: 'ignoreFile', file: '.repomixignore', edits: [{ kind: 'append', lines: ['!/generated.ts'] }] },
    ]);
    expect(planScopeAction(entry, 'source.off:gitignore', context)?.edits).toEqual([
      { kind: 'config', ops: [{ op: 'set', path: 'ignore.useGitignore', value: false }] },
    ]);
  });

  it('writes the re-include chain when a parent folder is ignored', () => {
    const entry = raw('a/b/file.txt', [{ flag: R_GITIGNORE, file: '.gitignore', line: 1, pattern: 'a/', via: 'a' }]);
    const plan = planScopeAction(entry, 'reinclude', ctx());
    expect(plan?.edits).toEqual([
      {
        kind: 'ignoreFile',
        file: '.repomixignore',
        edits: [{ kind: 'append', lines: ['!/a/', '/a/*', '!/a/b/', '/a/b/*', '!/a/b/file.txt'] }],
      },
    ]);
  });

  it('offers switching off .ignore rules for a .ignore match', () => {
    const entry = raw('x.txt', [{ flag: R_DOTIGNORE, file: '.ignore', line: 1, pattern: 'x.txt' }]);
    expect(ids(entry, ctx())).toEqual(['reinclude', 'source.off:dotignore']);
  });

  it('removes a .repomixignore line that names exactly this entry', () => {
    const entry = raw('notes.md', [{ flag: R_REPOMIXIGNORE, file: '.repomixignore', line: 4, pattern: '/notes.md' }]);
    const context = ctx();
    expect(primaryId(entry, context)).toBe('rxi.remove:.repomixignore:4');
    expect(planScopeAction(entry, 'rxi.remove:.repomixignore:4', context)?.edits).toEqual([
      { kind: 'ignoreFile', file: '.repomixignore', edits: [{ kind: 'remove', line: 4, text: '/notes.md' }] },
    ]);
  });

  it('matches lines of nested .repomixignore files relative to their folder', () => {
    const entry = raw('pkg/a/b.ts', [
      { flag: R_REPOMIXIGNORE, file: 'pkg/.repomixignore', line: 2, pattern: 'a/b.ts' },
    ]);
    expect(primaryId(entry, ctx())).toBe('rxi.remove:pkg/.repomixignore:2');
  });

  it('opens .repomixignore for a broader line', () => {
    const entry = raw('x.log', [{ flag: R_REPOMIXIGNORE, file: '.repomixignore', line: 1, pattern: '*.log' }]);
    expect(buildScopeActions(entry, ctx())).toEqual([
      { id: 'open:.repomixignore', label: 'Open .repomixignore', detail: '*.log' },
    ]);
    expect(planScopeAction(entry, 'open:.repomixignore', ctx())?.edits).toEqual([
      { kind: 'open', file: '.repomixignore', line: 1 },
    ]);
  });

  it('offers switching off or customizing the default patterns', () => {
    const entry = raw('package-lock.json', [{ flag: R_DEFAULT, pattern: '**/package-lock.json' }]);
    const context = ctx({ ignore: { customPatterns: ['**/node_modules/**'] } });
    expect(ids(entry, context)).toEqual(['source.off:defaults', 'defaults.customize']);
    expect(primaryAction(entry, context)).toBeUndefined();
    const plan = planScopeAction(entry, 'defaults.customize', context);
    const [first, ...rest] = plan?.edits ?? [];
    expect(first).toEqual({ kind: 'config', ops: [{ op: 'set', path: 'ignore.useDefaultPatterns', value: false }] });
    const added = rest.map((e) => (e.kind === 'rule' && e.op.op === 'add' ? e.op.pattern : ''));
    expect(added).not.toContain('**/package-lock.json');
    expect(added).not.toContain('**/node_modules/**');
    expect(added).toHaveLength(DEFAULT_IGNORE_PATTERNS.length - 2);
  });

  it('offers switching off .gitignore rules and opening the exclude file for .git/info/exclude', () => {
    const entry = raw('tmp.txt', [{ flag: R_GIT_EXCLUDE, pattern: 'tmp.txt', line: 7 }]);
    expect(ids(entry, ctx())).toEqual(['source.off:gitignore', 'open:.git/info/exclude']);
  });

  it('explains symlinks and the output file without actions', () => {
    expect(buildScopeActions(raw('link', [{ flag: R_SYMLINK }]), ctx())).toEqual([]);
    expect(buildScopeActions(raw('repomix-output.xml', [{ flag: R_OUTPUT_FILE }]), ctx())).toEqual([]);
  });

  it('has no primary action when two rules block the entry', () => {
    const entry = raw('docs/a.md', [
      { flag: R_INCLUDE_MISS },
      { flag: R_GITIGNORE, file: '.gitignore', line: 1, pattern: 'docs/a.md' },
    ]);
    expect(primaryAction(entry, ctx({ include: ['src/**'] }))).toBeUndefined();
    expect(ids(entry, ctx({ include: ['src/**'] }))).toEqual(['include.add', 'reinclude', 'source.off:gitignore']);
  });

  it('counts duplicate reasons once', () => {
    const reason = { flag: R_GITIGNORE, file: '.gitignore', line: 1, pattern: 'x' };
    expect(primaryId(raw('x', [reason, { ...reason }]), ctx())).toBe('reinclude');
  });

  it('ignores informational reasons', () => {
    const entry = raw('src/a.ts', [
      { flag: 0, pattern: 'src/**' },
      { flag: R_GITIGNORE, file: '.gitignore', pattern: 'src/a.ts' },
    ]);
    expect(primaryId(entry, ctx())).toBe('reinclude');
  });
});

describe('edge cases', () => {
  it('has no actions for an entry the engine does not know', () => {
    expect(buildScopeActions(raw('missing', [], { found: false }), ctx())).toEqual([]);
  });

  it('returns no plan for an unknown action id', () => {
    expect(planScopeAction(raw('a.ts'), 'nope', ctx())).toBeUndefined();
  });
});

describe('reincludeLines', () => {
  it('re-includes a folder with a trailing slash', () => {
    expect(reincludeLines('a/b', true)).toEqual(['!/a/b/']);
  });

  it('starts the chain at the ignored ancestor', () => {
    expect(reincludeLines('x/a/b/c.ts', false, 'x/a')).toEqual([
      '!/x/a/',
      '/x/a/*',
      '!/x/a/b/',
      '/x/a/b/*',
      '!/x/a/b/c.ts',
    ]);
  });

  it('escapes gitignore syntax in paths', () => {
    expect(reincludeLines('a/[x]*.ts', false)).toEqual(['!/a/\\[x\\]\\*.ts']);
  });
});

describe('levelEdits', () => {
  it('adds a first rule for a path without one', () => {
    expect(levelEdits(emptyMemory(), 'gen', true, 'compress', 'full')).toEqual([
      { kind: 'rule', op: { op: 'add', list: 'level', pattern: 'gen/**', level: 'compress', index: 0 } },
    ]);
  });

  it('does nothing when the path already has the level', () => {
    expect(levelEdits(emptyMemory(), 'a.ts', false, 'full', 'full')).toEqual([]);
  });

  it('updates and switches on the rule for exactly this path', () => {
    const rules: RuleMemory = {
      ...emptyMemory(),
      level: [{ id: 'r4', pattern: 'a.ts', enabled: false, level: 'compress' }],
      nextId: 5,
    };
    expect(levelEdits(rules, 'a.ts', false, 'treeOnly', 'full')).toEqual([
      { kind: 'rule', op: { op: 'update', id: 'r4', level: 'treeOnly' } },
      { kind: 'rule', op: { op: 'toggle', id: 'r4', enabled: true } },
    ]);
  });
});
