// Pattern hints and pattern builders (src/shared/patterns.ts).
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { PatternHint, RuleList } from '../../../src/shared/model';
import {
  escapeGlob,
  extensionOf,
  HINT_CODES,
  extensionPattern,
  ignorePatternFor,
  includeNeedsEscaping,
  includePatternFor,
  levelPatternFor,
  lintPattern,
  nameAnywherePattern,
  repomixignoreLineFor,
  splitPatternList,
} from '../../../src/shared/patterns';

const lint = (list: RuleList, pattern: string, others: string[] = [], useDefaultPatterns = true): PatternHint[] =>
  lintPattern(list, pattern, { others, useDefaultPatterns });
const codes = (list: RuleList, pattern: string, others: string[] = [], useDefaultPatterns = true): string[] =>
  lint(list, pattern, others, useDefaultPatterns).map((h) => h.code);
const hint = (list: RuleList, pattern: string, code: string, others: string[] = []) =>
  lint(list, pattern, others).find((h) => h.code === code);

describe('splitPatternList', () => {
  it('splits on commas and line breaks, trims and drops empty parts', () => {
    expect(splitPatternList('src/**, docs/**\nREADME.md\r\n, ,')).toEqual(['src/**', 'docs/**', 'README.md']);
  });
  it('keeps commas inside braces, also nested ones', () => {
    expect(splitPatternList('**/*.{ts,tsx},lib/**')).toEqual(['**/*.{ts,tsx}', 'lib/**']);
    expect(splitPatternList('a/{b,{c,d}}/e, f')).toEqual(['a/{b,{c,d}}/e', 'f']);
  });
  it('recovers from a stray closing brace', () => {
    expect(splitPatternList('a},b')).toEqual(['a}', 'b']);
  });
  it('returns nothing for blank input', () => {
    expect(splitPatternList('')).toEqual([]);
    expect(splitPatternList(' \n , ')).toEqual([]);
  });
});

describe('lintPattern', () => {
  it('empty: blank patterns are an error and nothing else is reported', () => {
    expect(lint('ignore', '')).toEqual([{ severity: 'error', code: 'empty', message: expect.any(String) }]);
    expect(codes('include', '   ')).toEqual(['empty']);
    expect(codes('include', 'src/**')).not.toContain('empty');
  });

  it('whitespace: leading or trailing spaces, with a trimmed fix', () => {
    expect(hint('include', ' src/** ', 'whitespace')?.fix?.pattern).toBe('src/**');
    expect(codes('include', 'src/my file.ts')).not.toContain('whitespace');
  });

  it('comma: comma-separated lists, offering a split', () => {
    const h = hint('ignore', '**/a/**,**/b/**', 'comma');
    expect(h?.fix).toEqual({ label: 'Split into 2 patterns', action: 'split' });
    expect(codes('include', '**/*.{ts,tsx}')).not.toContain('comma');
  });

  it('leading-slash: anchored patterns match nothing, also negated ones', () => {
    expect(hint('ignore', '/docs/**', 'leading-slash')?.fix?.pattern).toBe('docs/**');
    expect(hint('include', '!/docs/**', 'leading-slash')?.fix?.pattern).toBe('!docs/**');
    expect(codes('ignore', 'docs/**')).not.toContain('leading-slash');
  });

  it('dot-slash: ./ prefix, worded per list', () => {
    expect(hint('include', './src/**', 'dot-slash')?.message).toMatch(/packed paths/);
    expect(hint('ignore', './src/**', 'dot-slash')?.message).toMatch(/not needed/);
    expect(hint('include', '!./src/**', 'dot-slash')?.fix?.pattern).toBe('!src/**');
    expect(codes('include', 'src/./x')).not.toContain('dot-slash');
  });

  it('parent-dir: .. segments', () => {
    expect(codes('include', '../other/**')).toContain('parent-dir');
    expect(codes('ignore', 'a/../b')).toContain('parent-dir');
    expect(codes('ignore', 'a/..b/**')).not.toContain('parent-dir');
    expect(codes('include', 'a..b/**')).not.toContain('parent-dir');
  });

  it('backslash: always in include patterns, only for Windows-style paths in other lists', () => {
    expect(hint('include', 'src\\lib\\**', 'backslash')?.fix?.pattern).toBe('src/lib/**');
    expect(hint('include', 'a\\*', 'backslash')).toBeDefined();
    expect(hint('ignore', 'src\\lib\\x.ts', 'backslash')?.fix?.pattern).toBe('src/lib/x.ts');
    // An escape before a glob character is intended.
    expect(hint('ignore', 'src/\\*.ts', 'backslash')).toBeUndefined();
    expect(codes('level', 'src/lib/**')).not.toContain('backslash');
  });

  it('include-negation: ! lines in the include list', () => {
    expect(codes('include', '!src/**/*.test.ts')).toContain('include-negation');
    expect(codes('include', 'src/**')).not.toContain('include-negation');
    // `!(…)` is an extglob, not a negation.
    expect(codes('include', '!(foo)/**')).not.toContain('include-negation');
  });

  it('literal-brackets: brackets and parentheses in include patterns', () => {
    expect(codes('include', 'app/(site)/[id]/**')).toContain('literal-brackets');
    expect(codes('include', 'src/**')).not.toContain('literal-brackets');
    expect(codes('ignore', 'app/[id]/**')).not.toContain('literal-brackets');
  });

  it('root-only: wildcard include patterns without a folder', () => {
    expect(hint('include', '*.ts', 'root-only')?.fix?.pattern).toBe('**/*.ts');
    expect(hint('include', '!*.md', 'root-only')?.fix?.pattern).toBe('!**/*.md');
    expect(codes('include', 'README.md')).not.toContain('root-only');
    expect(codes('include', '**/*.ts')).not.toContain('root-only');
    expect(codes('include', 'src/*.ts')).not.toContain('root-only');
  });

  it('root-only: ignore patterns without a folder, wildcard or not', () => {
    expect(hint('ignore', 'docs', 'root-only')?.fix?.pattern).toBe('**/docs');
    expect(hint('ignore', 'docs/', 'root-only')?.fix?.pattern).toBe('**/docs');
    expect(hint('ignore', '*.log', 'root-only')?.message).toMatch(/not \.gitignore syntax/);
    expect(codes('ignore', '**/docs')).not.toContain('root-only');
    expect(codes('ignore', 'docs/**')).not.toContain('root-only');
  });

  it('root-only: wildcard detail-level patterns without a folder', () => {
    expect(hint('level', '*.md', 'root-only')?.fix?.pattern).toBe('**/*.md');
    expect(codes('level', 'docs/**/*.md')).not.toContain('root-only');
    expect(codes('level', 'README.md')).not.toContain('root-only');
  });

  it('negation-unsupported: ! lines in the ignore list, offering .repomixignore', () => {
    const h = hint('ignore', '!src/keep.ts', 'negation-unsupported');
    expect(h?.severity).toBe('warning');
    expect(h?.fix?.action).toBe('moveToRepomixignore');
    expect(codes('ignore', '!src/keep.ts')).not.toContain('root-only');
    expect(codes('ignore', 'src/keep.ts')).not.toContain('negation-unsupported');
  });

  it('covered-by-defaults: only while the default patterns are on', () => {
    expect(hint('ignore', '**/node_modules/**', 'covered-by-defaults')?.fix?.action).toBe('remove');
    expect(codes('ignore', '**/node_modules/**', [], false)).not.toContain('covered-by-defaults');
    expect(codes('ignore', '**/vendor/**')).not.toContain('covered-by-defaults');
    expect(codes('include', '**/node_modules/**')).not.toContain('covered-by-defaults');
  });

  it('control-file: ignoring .gitignore, .ignore or .repomixignore themselves', () => {
    expect(codes('ignore', '**/.gitignore')).toContain('control-file');
    expect(codes('ignore', 'pkg/.repomixignore')).toContain('control-file');
    expect(codes('ignore', '**/.ignore/')).toContain('control-file');
    expect(codes('ignore', '**/.gitignore-old')).not.toContain('control-file');
    expect(codes('include', '**/.gitignore')).not.toContain('control-file');
  });

  it('level-negation: ! lines in the detail-level list', () => {
    expect(codes('level', '!docs/**')).toContain('level-negation');
    expect(codes('level', '!docs/**')).not.toContain('folder-needs-glob');
    expect(codes('level', 'docs/**')).not.toContain('level-negation');
  });

  it('folder-needs-glob: detail-level folder names without /**', () => {
    expect(hint('level', 'docs', 'folder-needs-glob')?.fix?.pattern).toBe('docs/**');
    expect(hint('level', 'src/generated/', 'folder-needs-glob')?.fix?.pattern).toBe('src/generated/**');
    expect(codes('level', 'docs/**')).not.toContain('folder-needs-glob');
    expect(codes('level', 'README.md')).not.toContain('folder-needs-glob');
    expect(codes('level', 'src/generated')).not.toContain('folder-needs-glob');
  });

  it('duplicate: the same pattern twice in a list', () => {
    expect(hint('include', 'src/**', 'duplicate', ['lib/**', 'src/**'])?.fix?.action).toBe('remove');
    expect(codes('include', 'src/**', ['lib/**'])).not.toContain('duplicate');
    expect(codes('ignore', ' src/** ', ['src/**'])).toContain('duplicate');
  });

  it('reports nothing for clean patterns', () => {
    expect(lint('include', 'src/**/*.ts')).toEqual([]);
    expect(lint('ignore', '**/*.snap')).toEqual([]);
    expect(lint('level', 'docs/**')).toEqual([]);
  });

  it('offers fixes that are clean themselves', () => {
    const cases: [RuleList, string][] = [
      ['include', '*.ts'],
      ['ignore', 'docs'],
      ['ignore', '/dist/**'],
      ['level', 'docs'],
      ['include', ' ./src/** '],
    ];
    for (const [list, pattern] of cases) {
      for (const h of lint(list, pattern)) {
        if (!h.fix?.pattern) continue;
        const after = codes(list, h.fix.pattern);
        expect(after, `${pattern} -> ${h.fix.pattern}`).not.toContain(h.code);
      }
    }
  });
});

describe('pattern builders', () => {
  it('escapeGlob escapes glob syntax, a leading ! and extglob prefixes', () => {
    expect(escapeGlob('src/a.ts')).toBe('src/a.ts');
    // Brackets and a leading ! use glob syntax, not a backslash, so the pattern also works on Windows.
    expect(escapeGlob('app/(site)/[id]/page.tsx')).toBe('app/\\(site\\)/[[]id[]]/page.tsx');
    expect(escapeGlob('a]b[c')).toBe('a[]]b[[]c');
    expect(escapeGlob('a*b?c{d}|e')).toBe('a\\*b\\?c\\{d\\}\\|e');
    expect(escapeGlob('!important.md')).toBe('@(!)important.md');
    expect(escapeGlob('!(x).md')).toBe('@(!)\\(x\\).md');
    // minimatch (detail levels) reads a leading # as a comment.
    expect(escapeGlob('#notes.md')).toBe('[#]notes.md');
    expect(escapeGlob('a/#b.md')).toBe('a/#b.md');
    expect(escapeGlob('dir\\file')).toBe('dir\\\\file');
    expect(escapeGlob('x/@(y)')).toBe('x/\\@\\(y\\)');
    expect(escapeGlob('x/+(y)')).toBe('x/\\+\\(y\\)');
    expect(escapeGlob('a!b')).toBe('a!b');
  });

  it('includePatternFor uses the path as it is, plus /** for folders', () => {
    expect(includePatternFor('app/(site)/[id]', true)).toBe('app/(site)/[id]/**');
    expect(includePatternFor('src/a.ts', false)).toBe('src/a.ts');
  });

  it('includeNeedsEscaping flags paths an include pattern cannot express', () => {
    expect(includeNeedsEscaping('app/(site)/[id]/page.tsx')).toBe(false);
    for (const p of ['a*b', 'a?b', 'a{b}', 'a\\b', '!a']) expect(includeNeedsEscaping(p), p).toBe(true);
  });

  it('ignorePatternFor and levelPatternFor escape the path', () => {
    expect(ignorePatternFor('app/[id]', true)).toBe('app/[[]id[]]/**');
    expect(ignorePatternFor('a/b.ts', false)).toBe('a/b.ts');
    expect(levelPatternFor('docs', true)).toBe('docs/**');
  });

  it('extensionPattern and nameAnywherePattern match in every folder', () => {
    expect(extensionPattern('ts')).toBe('**/*.ts');
    expect(extensionPattern('[x]')).toBe('**/*.[[]x[]]');
    expect(nameAnywherePattern('.DS_Store')).toBe('**/.DS_Store');
    expect(nameAnywherePattern('a*')).toBe('**/a\\*');
  });

  it('repomixignoreLineFor writes anchored gitignore lines', () => {
    expect(repomixignoreLineFor('src/a.ts', false)).toBe('/src/a.ts');
    expect(repomixignoreLineFor('src/gen', true)).toBe('/src/gen/');
    expect(repomixignoreLineFor('src/keep.ts', false, true)).toBe('!/src/keep.ts');
    expect(repomixignoreLineFor('a[1]*?.ts', false)).toBe('/a\\[1\\]\\*\\?.ts');
    expect(repomixignoreLineFor('trailing  ', false)).toBe('/trailing\\ \\ ');
    expect(repomixignoreLineFor('#notes.md', false)).toBe('/#notes.md');
  });

  it('extensionOf returns the last extension, none for dotfiles', () => {
    expect(extensionOf('src/a.ts')).toBe('ts');
    expect(extensionOf('a.test.tsx')).toBe('tsx');
    expect(extensionOf('archive.tar.gz')).toBe('gz');
    expect(extensionOf('.env')).toBe('');
    expect(extensionOf('pkg/.eslintrc.json')).toBe('json');
    expect(extensionOf('Makefile')).toBe('');
    expect(extensionOf('dir.d/file')).toBe('');
    expect(extensionOf('trailing.')).toBe('');
  });
});

describe('HINT_CODES', () => {
  const ROOT = path.resolve(__dirname, '../../..');
  it('lists every code lintPattern can produce except empty, and package.json offers the same', () => {
    const source = fs.readFileSync(path.join(ROOT, 'src/shared/patterns.ts'), 'utf8');
    const produced = new Set([...source.matchAll(/code: '([\w-]+)'/g)].map((m) => m[1]));
    produced.delete('empty');
    expect(new Set(produced)).toEqual(new Set(HINT_CODES));
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as {
      contributes: { configuration: { properties: Record<string, { items?: { enum?: string[] } }> }[] };
    };
    const setting = pkg.contributes.configuration.find((c) => c.properties['repomixStudio.scope.hiddenHints'])!
      .properties['repomixStudio.scope.hiddenHints']!;
    expect(setting.items?.enum).toEqual([...HINT_CODES]);
  });
});
