// Config helpers by dotted path (src/shared/configOps.ts).
import { describe, expect, it } from 'vitest';
import {
  cloneConfig,
  deepEqual,
  defaultAt,
  deleteAt,
  effectiveAt,
  getAt,
  isModified,
  setAt,
} from '../../../src/shared/configOps';
import { OUTPUT_FILE_BY_STYLE, REPOMIX_DEFAULTS, type RepomixConfig } from '../../../src/shared/model';

describe('getAt', () => {
  it('reads nested values and returns undefined for missing or non-object parents', () => {
    const c = { output: { git: { includeLogs: true } }, include: ['a'] };
    expect(getAt(c, 'output.git.includeLogs')).toBe(true);
    expect(getAt(c, 'output.git')).toEqual({ includeLogs: true });
    expect(getAt(c, 'output.style')).toBeUndefined();
    expect(getAt(c, 'input.maxFileSize')).toBeUndefined();
    expect(getAt(c, 'include.0')).toBeUndefined();
    expect(getAt({ output: null }, 'output.style')).toBeUndefined();
    expect(getAt(undefined, 'a')).toBeUndefined();
  });
});

describe('setAt', () => {
  it('creates parents and keeps siblings', () => {
    const c: Record<string, unknown> = { output: { style: 'xml' } };
    setAt(c, 'output.git.includeDiffs', true);
    expect(c).toEqual({ output: { style: 'xml', git: { includeDiffs: true } } });
    setAt(c, 'include', ['src/**']);
    expect(c.include).toEqual(['src/**']);
  });
  it('replaces non-object parents', () => {
    const c: Record<string, unknown> = { output: 'broken', ignore: ['x'] };
    setAt(c, 'output.style', 'json');
    setAt(c, 'ignore.useGitignore', false);
    expect(c).toEqual({ output: { style: 'json' }, ignore: { useGitignore: false } });
  });
});

describe('deleteAt', () => {
  it('removes the key and prunes parents that become empty', () => {
    const c: Record<string, unknown> = { output: { git: { includeLogs: true } }, include: ['a'] };
    deleteAt(c, 'output.git.includeLogs');
    expect(c).toEqual({ include: ['a'] });
  });
  it('stops pruning at the first parent that still has keys', () => {
    const c: Record<string, unknown> = { output: { style: 'xml', git: { includeLogs: true } } };
    deleteAt(c, 'output.git.includeLogs');
    expect(c).toEqual({ output: { style: 'xml' } });
  });
  it('does nothing for missing paths and non-object parents', () => {
    const c: Record<string, unknown> = { output: { style: 'xml' }, include: ['a'] };
    deleteAt(c, 'output.git.includeLogs');
    deleteAt(c, 'include.0');
    deleteAt(c, 'input.maxFileSize');
    expect(c).toEqual({ output: { style: 'xml' }, include: ['a'] });
  });
  it('removes top-level keys', () => {
    const c: Record<string, unknown> = { include: ['a'], output: {} };
    deleteAt(c, 'include');
    expect(c).toEqual({ output: {} });
  });
});

describe('deepEqual and cloneConfig', () => {
  it('compares plain JSON values', () => {
    expect(deepEqual({ a: [1, { b: 2 }] }, { a: [1, { b: 2 }] })).toBe(true);
    expect(deepEqual({ a: 1 }, { a: 1, b: undefined })).toBe(false);
    expect(deepEqual([1, 2], [2, 1])).toBe(false);
    expect(deepEqual([], {})).toBe(false);
    expect(deepEqual(null, {})).toBe(false);
    expect(deepEqual('1', 1)).toBe(false);
  });
  it('clones deeply', () => {
    const c: RepomixConfig = { output: { git: { includeLogs: true } } };
    const copy = cloneConfig(c);
    expect(copy).toEqual(c);
    expect(copy).not.toBe(c);
    expect(copy.output).not.toBe(c.output);
    expect(cloneConfig(undefined)).toBeUndefined();
  });
});

describe('defaultAt', () => {
  it('reads REPOMIX_DEFAULTS', () => {
    expect(defaultAt('output.style')).toBe('xml');
    expect(defaultAt('input.maxFileSize')).toBe(REPOMIX_DEFAULTS.input.maxFileSize);
    expect(defaultAt('ignore.customPatterns')).toEqual([]);
    expect(defaultAt('output.git.includeLogsCount')).toBe(50);
  });
  it('has no default for keys Repomix leaves unset', () => {
    expect(defaultAt('output.tokenBudget')).toBeUndefined();
    expect(defaultAt('output.headerText')).toBeUndefined();
    expect(defaultAt('input.processors')).toBeUndefined();
  });
  it('lets the output file name follow the style', () => {
    expect(defaultAt('output.filePath')).toBe('repomix-output.xml');
    for (const [style, file] of Object.entries(OUTPUT_FILE_BY_STYLE)) {
      expect(defaultAt('output.filePath', { output: { style: style as 'xml' } })).toBe(file);
    }
    expect(defaultAt('output.filePath', { output: { style: 'yaml' as 'xml' } })).toBe('repomix-output.xml');
  });
});

describe('effectiveAt', () => {
  it('returns the configured value, else the default', () => {
    const c: RepomixConfig = { output: { style: 'markdown', compress: true } };
    expect(effectiveAt(c, 'output.compress')).toBe(true);
    expect(effectiveAt(c, 'output.removeComments')).toBe(false);
    expect(effectiveAt(c, 'output.filePath')).toBe('repomix-output.md');
    expect(effectiveAt({}, 'output.tokenBudget')).toBeUndefined();
  });
  it('keeps falsy configured values', () => {
    const c: RepomixConfig = { output: { topFilesLength: 0, filePath: '' }, ignore: { useGitignore: false } };
    expect(effectiveAt(c, 'output.topFilesLength')).toBe(0);
    expect(effectiveAt(c, 'output.filePath')).toBe('');
    expect(effectiveAt(c, 'ignore.useGitignore')).toBe(false);
  });
});

describe('isModified', () => {
  it('is false for absent keys and values equal to the default', () => {
    expect(isModified({}, 'output.style')).toBe(false);
    expect(isModified({ output: { style: 'xml' } }, 'output.style')).toBe(false);
    expect(isModified({ ignore: { customPatterns: [] } }, 'ignore.customPatterns')).toBe(false);
  });
  it('is true for values that differ from the default', () => {
    expect(isModified({ output: { style: 'json' } }, 'output.style')).toBe(true);
    expect(isModified({ ignore: { customPatterns: ['x'] } }, 'ignore.customPatterns')).toBe(true);
    expect(isModified({ output: { tokenBudget: 1000 } }, 'output.tokenBudget')).toBe(true);
  });
  it('compares the file path with the default of the configured style', () => {
    expect(isModified({ output: { style: 'markdown', filePath: 'repomix-output.md' } }, 'output.filePath')).toBe(false);
    expect(isModified({ output: { style: 'markdown', filePath: 'repomix-output.xml' } }, 'output.filePath')).toBe(true);
    expect(isModified({ output: { filePath: 'repomix-output.xml' } }, 'output.filePath')).toBe(false);
  });
});
