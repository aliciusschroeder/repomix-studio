// Pattern knowledge: hints for patterns as they are typed, and builders for the patterns the UI generates.
// Everything here mirrors how Repomix 1.19 treats patterns (see docs/DESIGN.md, "Pattern semantics").
import { DEFAULT_IGNORE_PATTERNS } from './defaultIgnore';
import type { PatternHint, RuleList } from './model';

const CONTROL_FILES = new Set(['.gitignore', '.ignore', '.repomixignore']);
const WILDCARD = /[*?[\]{}]/;

export interface LintContext {
  /** Other patterns of the same list (without the one being checked). */
  others: readonly string[];
  /** Whether Repomix's default ignore patterns are active. */
  useDefaultPatterns: boolean;
}

/** Splits text on commas that are not inside braces, and on line breaks. */
export const splitPatternList = (text: string): string[] => {
  const out: string[] = [];
  let depth = 0;
  let current = '';
  for (const ch of text) {
    if (ch === '{') depth++;
    else if (ch === '}') depth = Math.max(0, depth - 1);
    if ((ch === ',' && depth === 0) || ch === '\n' || ch === '\r') {
      out.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  out.push(current);
  return out.map((p) => p.trim()).filter((p) => p.length > 0);
};

/**
 * Every hint code `lintPattern` can produce that the user may hide (`repomixStudio.scope.hiddenHints`) or
 * dismiss on a rule. `empty` is left out: it only shows while typing and blocks adding the rule.
 */
export const HINT_CODES = [
  'root-only',
  'whitespace',
  'comma',
  'leading-slash',
  'dot-slash',
  'parent-dir',
  'backslash',
  'include-negation',
  'literal-brackets',
  'negation-unsupported',
  'covered-by-defaults',
  'control-file',
  'level-negation',
  'folder-needs-glob',
  'duplicate',
] as const;
export type HintCode = (typeof HINT_CODES)[number];

/** Drops the hints whose code is in `hidden`. */
export const withoutHidden = <T extends { code: string }>(hints: T[], hidden: readonly string[]): T[] =>
  hidden.length === 0 ? hints : hints.filter((h) => !hidden.includes(h.code));

const stripTrailingSlash = (p: string) => (p.endsWith('/') && !p.endsWith('**/') ? p.replace(/\/+$/, '') : p);

export function lintPattern(list: RuleList, pattern: string, ctx: LintContext): PatternHint[] {
  const hints: PatternHint[] = [];
  const add = (hint: PatternHint) => hints.push(hint);

  if (pattern.trim() === '') {
    add({ severity: 'error', code: 'empty', message: 'Enter a pattern.' });
    return hints;
  }
  if (pattern !== pattern.trim()) {
    add({
      severity: 'warning',
      code: 'whitespace',
      message: 'Starts or ends with a space, so it will not match.',
      fix: { label: 'Remove spaces', pattern: pattern.trim() },
    });
  }
  const p = pattern.trim();
  const negated = p.startsWith('!') && p[1] !== '(';
  const body = negated ? p.slice(1) : p;

  const parts = splitPatternList(p);
  if (parts.length > 1 && p.includes(',')) {
    add({
      severity: 'info',
      code: 'comma',
      message: 'Commas separate patterns on the command line, not here.',
      fix: { label: `Split into ${parts.length} patterns`, action: 'split' },
    });
  }

  if (body.startsWith('/')) {
    add({
      severity: 'warning',
      code: 'leading-slash',
      message: 'Patterns are relative to the root folder. A leading / matches nothing.',
      fix: { label: 'Remove the /', pattern: (negated ? '!' : '') + body.replace(/^\/+/, '') },
    });
  } else if (body.startsWith('./')) {
    add({
      severity: 'info',
      code: 'dot-slash',
      message: list === 'include' ? 'The ./ prefix ends up in the packed paths.' : 'The ./ prefix is not needed.',
      fix: { label: 'Remove ./', pattern: (negated ? '!' : '') + body.slice(2) },
    });
  }
  if (/(^|\/)\.\.(\/|$)/.test(body)) {
    add({ severity: 'warning', code: 'parent-dir', message: 'Points outside the root folder.' });
  }
  if (body.includes('\\')) {
    const windowsPath = /[\w.-]\\[\w.-]/.test(body);
    if (list === 'include') {
      add({
        severity: 'warning',
        code: 'backslash',
        message: 'Backslashes are matched literally in include patterns. Use / between folders.',
        fix: { label: 'Use /', pattern: p.replace(/\\/g, '/') },
      });
    } else if (windowsPath) {
      add({
        severity: 'warning',
        code: 'backslash',
        message: 'Use / between folders. A backslash escapes the character after it.',
        fix: { label: 'Use /', pattern: p.replace(/\\(?=[\w.-])/g, '/') },
      });
    }
  }

  const noSlash = !stripTrailingSlash(body).includes('/');
  const everywhere = `**/${stripTrailingSlash(body)}`;

  if (list === 'include') {
    if (negated) {
      add({
        severity: 'info',
        code: 'include-negation',
        message: 'Leaves out matching files from the include patterns above this line.',
      });
    }
    if (/[()[\]]/.test(body)) {
      add({
        severity: 'info',
        code: 'literal-brackets',
        message:
          'Brackets and parentheses are matched literally here, so app/(site)/[id] works but [abc] classes do not.',
      });
    }
    if (noSlash && WILDCARD.test(body) && !body.startsWith('**')) {
      add({
        severity: 'warning',
        code: 'root-only',
        message: 'Matches in the root folder only.',
        fix: { label: 'Match in every folder', pattern: (negated ? '!' : '') + everywhere },
      });
    }
  }

  if (list === 'ignore') {
    if (negated) {
      add({
        severity: 'warning',
        code: 'negation-unsupported',
        message:
          'Repomix skips ignore patterns that start with !. To bring files back, use a ! line in .repomixignore.',
        fix: { label: 'Move to .repomixignore', action: 'moveToRepomixignore' },
      });
    } else {
      if (noSlash && !body.startsWith('**')) {
        add({
          severity: 'warning',
          code: 'root-only',
          message: 'Matches in the root folder only. This is a glob, not .gitignore syntax.',
          fix: { label: 'Match in every folder', pattern: everywhere },
        });
      }
      if (ctx.useDefaultPatterns && DEFAULT_IGNORE_PATTERNS.includes(p)) {
        add({
          severity: 'info',
          code: 'covered-by-defaults',
          message: 'Already covered by the default patterns.',
          fix: { label: 'Remove', action: 'remove' },
        });
      }
      const base = stripTrailingSlash(body).split('/').pop() ?? '';
      if (CONTROL_FILES.has(base)) {
        add({
          severity: 'info',
          code: 'control-file',
          message: 'Keeps the file out of the output. The rules inside it still apply.',
        });
      }
    }
  }

  if (list === 'level') {
    if (negated) {
      add({
        severity: 'warning',
        code: 'level-negation',
        message: 'A leading ! inverts the match, so this applies to every other file.',
      });
    } else if (noSlash && !body.startsWith('**')) {
      if (WILDCARD.test(body)) {
        add({
          severity: 'warning',
          code: 'root-only',
          message: 'Matches in the root folder only.',
          fix: { label: 'Match in every folder', pattern: everywhere },
        });
      } else if (!body.includes('.')) {
        add({
          severity: 'info',
          code: 'folder-needs-glob',
          message: 'To cover a folder, end the pattern with /**.',
          fix: { label: 'Add /**', pattern: `${stripTrailingSlash(body)}/**` },
        });
      }
    } else if (!WILDCARD.test(body) && body.endsWith('/')) {
      add({
        severity: 'info',
        code: 'folder-needs-glob',
        message: 'To cover a folder, end the pattern with /**.',
        fix: { label: 'Add /**', pattern: `${stripTrailingSlash(body)}/**` },
      });
    }
  }

  if (ctx.others.includes(p)) {
    add({ severity: 'info', code: 'duplicate', message: 'Listed twice.', fix: { label: 'Remove', action: 'remove' } });
  }
  return hints;
}

/**
 * Escapes glob syntax so a real path can be used in an ignore or detail-level pattern.
 *
 * `[`, `]` and a leading `!` use glob syntax instead of a backslash: on Windows, Repomix's globby ignores `\[`,
 * `\]` and `\!`, so those patterns would match nothing there. `[[]`, `[]]` and `@(!)` work on every platform,
 * which also keeps a shared config portable. A leading `#` becomes `[#]`: minimatch, which matches detail-level
 * patterns, reads a pattern starting with `#` as a comment that matches nothing.
 */
export const escapeGlob = (path: string): string =>
  path
    .replace(/\\/g, '\\\\')
    .replace(/[*?{}()|]/g, '\\$&')
    .replace(/[[\]]/g, '[$&]')
    .replace(/^!/, '@(!)')
    .replace(/^#/, '[#]')
    .replace(/([!+@])(?=\\\()/g, '\\$1');

/** Include pattern for a path. Repomix escapes ( ) [ ] itself, so the path is used as it is. */
export const includePatternFor = (path: string, isDir: boolean): string => (isDir ? `${path}/**` : path);

/** True when a path cannot be expressed exactly as an include pattern (Repomix cannot escape these). */
export const includeNeedsEscaping = (path: string): boolean => /[*?{}\\]/.test(path) || path.startsWith('!');

export const ignorePatternFor = (path: string, isDir: boolean): string =>
  isDir ? `${escapeGlob(path)}/**` : escapeGlob(path);

export const levelPatternFor = ignorePatternFor;

export const extensionPattern = (extension: string): string => `**/*.${escapeGlob(extension)}`;

export const nameAnywherePattern = (name: string): string => `**/${escapeGlob(name)}`;

const escapeGitignore = (path: string): string =>
  path
    .replace(/\\/g, '\\\\')
    .replace(/[*?[\]]/g, '\\$&')
    .replace(/ +$/, (spaces) => spaces.replace(/ /g, '\\ '));

/** Anchored .repomixignore line (gitignore syntax) for a root-relative path. */
export const repomixignoreLineFor = (path: string, isDir: boolean, negate = false): string =>
  `${negate ? '!' : ''}/${escapeGitignore(path)}${isDir ? '/' : ''}`;

/** File extension without the dot, or '' (dotfiles like `.env` have none). */
export const extensionOf = (path: string): string => {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1) : '';
};
