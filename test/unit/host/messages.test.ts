import { describe, expect, it } from 'vitest';
import { isConfigPath, validateMessage } from '../../../src/host/messages';

describe('validateMessage', () => {
  it.each([
    { type: 'ready', view: 'sidebar' },
    { type: 'set', path: 'output.style', value: 'markdown' },
    { type: 'set', path: 'output.compress' },
    { type: 'set', path: 'include', value: ['src/**'] },
    { type: 'rule.add', list: 'level', pattern: 'a/**', level: 'compress', index: 0 },
    { type: 'rule.update', id: 'r1', pattern: 'b' },
    { type: 'rule.toggle', id: 'r1', enabled: false },
    { type: 'rule.remove', id: 'r1' },
    { type: 'rule.move', id: 'r1', toIndex: 2 },
    { type: 'rule.fix', id: 'r1', hintCode: 'root-only' },
    { type: 'hint.dismiss', id: 'r1', hintCode: 'root-only' },
    { type: 'source.toggle', id: 'gitignore', enabled: false },
    { type: 'tree.toggle', reqId: 1, path: 'src', isDir: true, include: false },
    { type: 'level.set', path: 'src/a.ts', isDir: false, level: 'treeOnly' },
    { type: 'explain', reqId: 2, path: 'a' },
    { type: 'action', path: 'a', actionId: 'exclude.custom' },
    { type: 'preview', reqId: 3, list: 'ignore', pattern: '**/*.log', replaceId: 'r2' },
    { type: 'open', target: { what: 'file', path: 'a.ts', toSide: true } },
    { type: 'open', target: { what: 'scopeEditor', revealPath: 'a', insight: 'processing' } },
    { type: 'open', target: { what: 'docs', anchor: 'configuration#include' } },
    { type: 'open', target: { what: 'walkthrough' } },
    { type: 'diff', path: 'a.ts', transform: 'compress' },
    { type: 'diff', path: 'a.ts', transform: 'current' },
    { type: 'measure', transform: 'all' },
    { type: 'pack', mode: 'both' },
    { type: 'pack', mode: 'file', runner: 'terminal' },
    { type: 'pack.cancel' },
    { type: 'pack.copyLast' },
    { type: 'config', action: 'copyAsJson' },
    { type: 'budget.set', limit: 200000 },
    { type: 'budget.set', limit: 'prompt' },
    { type: 'copy', text: 'x' },
    { type: 'toast.undo', id: 4 },
  ])('accepts $type', (message) => {
    expect(validateMessage(message)).toBe(message);
  });

  it.each([
    null,
    'ready',
    { type: 'nope' },
    { type: 'ready', view: 'panel' },
    { type: 'set', path: '__proto__.x', value: 1 },
    { type: 'set', path: 'output.style', value: () => 1 },
    { type: 'set', path: 'a', value: Number.NaN },
    { type: 'rule.add', list: 'other', pattern: 'x' },
    { type: 'rule.toggle', id: 'r1', enabled: 'yes' },
    { type: 'rule.move', id: 'r1', toIndex: 1.5 },
    { type: 'source.toggle', id: 'everything', enabled: true },
    { type: 'tree.toggle', reqId: 1, path: 'a', isDir: true },
    { type: 'level.set', path: 'a', isDir: false, level: 'huge' },
    { type: 'open', target: { what: 'file' } },
    { type: 'open', target: { what: 'docs', anchor: 'javascript:alert(1)' } },
    { type: 'open', target: { what: 'scopeEditor', insight: 'nope' } },
    { type: 'diff', path: 'a', transform: 'minify' },
    { type: 'pack', mode: 'disk' },
    { type: 'pack', mode: 'file', runner: 'cloud' },
    { type: 'config', action: 'format' },
    { type: 'budget.set', limit: -1 },
    { type: 'toast.undo', id: '4' },
  ])('rejects %j', (message) => {
    expect(validateMessage(message)).toBeUndefined();
  });
});

describe('isConfigPath', () => {
  it('accepts dotted identifiers only', () => {
    expect(isConfigPath('output.git.includeLogs')).toBe(true);
    expect(isConfigPath('$schema')).toBe(true);
    expect(isConfigPath('output..style')).toBe(false);
    expect(isConfigPath('constructor')).toBe(false);
    expect(isConfigPath('a-b')).toBe(false);
  });
});
