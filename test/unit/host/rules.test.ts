import { describe, expect, it } from 'vitest';
import { applyConfigOps } from '../../../src/host/configEdit';
import { formatMessage } from '../../../src/host/l10n';
import {
  applyRuleOp,
  deriveRules,
  emptyMemory,
  globToIgnoreLine,
  levelOf,
  type RuleMemory,
  type RuleOp,
  reconcile,
  sanitizeMemory,
  toEngineRules,
} from '../../../src/host/rules';
import type { RepomixConfig } from '../../../src/shared/model';

const t = formatMessage;

/** Applies a rule operation end to end: memory, config text, and reconciliation, like the controller does. */
function step(memory: RuleMemory, text: string, op: RuleOp) {
  const config = JSON.parse(text) as RepomixConfig;
  const result = applyRuleOp(memory, config, op, t);
  const nextText = applyConfigOps(text, result.configOps, { keepDefaultValues: false });
  const nextConfig = JSON.parse(nextText) as RepomixConfig;
  return { ...result, text: nextText, config: nextConfig, memory: reconcile(result.memory, nextConfig) };
}

const patterns = (memory: RuleMemory, list: 'include' | 'ignore' | 'level') =>
  memory[list].map((e) => `${e.enabled ? '' : '-'}${e.pattern}`);

const start = (config: RepomixConfig) => {
  const text = JSON.stringify(config, null, 2);
  return { text, memory: reconcile(emptyMemory(), config) };
};

describe('levelOf', () => {
  it('maps output.patterns flags to levels', () => {
    expect(levelOf({ pattern: 'a' })).toBe('full');
    expect(levelOf({ pattern: 'a', compress: true })).toBe('compress');
    expect(levelOf({ pattern: 'a', directoryStructureOnly: true })).toBe('treeOnly');
    expect(levelOf({ pattern: 'a', compress: true, directoryStructureOnly: true })).toBe('treeOnly');
  });
});

describe('reconcile', () => {
  it('assigns ids to every config line', () => {
    const memory = reconcile(emptyMemory(), {
      include: ['src/**', 'docs/**'],
      ignore: { customPatterns: ['**/*.log'] },
      output: { patterns: [{ pattern: 'gen/**', compress: true }] },
    });
    expect(memory.include.map((e) => e.id)).toEqual(['r1', 'r2']);
    expect(memory.ignore[0]).toEqual({ id: 'r3', pattern: '**/*.log', enabled: true });
    expect(memory.level[0]).toEqual({ id: 'r4', pattern: 'gen/**', enabled: true, level: 'compress' });
    expect(memory.nextId).toBe(5);
  });

  it('keeps ids when lines are added, removed or reordered externally', () => {
    const memory = reconcile(emptyMemory(), { include: ['a', 'b', 'c'] });
    const [a, b, c] = memory.include.map((e) => e.id);
    const next = reconcile(memory, { include: ['c', 'new', 'a', 'other'] });
    expect(next.include.map((e) => [e.pattern, e.id])).toEqual([
      ['c', c],
      ['new', 'r4'],
      ['a', a],
      ['other', 'r5'],
    ]);
    expect(next.include.some((e) => e.id === b)).toBe(false);
  });

  it('keeps the id of a line edited in place', () => {
    const memory = reconcile(emptyMemory(), { include: ['a', 'b', 'c'] });
    const next = reconcile(memory, { include: ['a', 'B', 'c'] });
    expect(next.include.map((e) => e.id)).toEqual(memory.include.map((e) => e.id));
    expect(next.include[1]?.pattern).toBe('B');
  });

  it('keeps switched-off lines after the line they followed', () => {
    let memory = reconcile(emptyMemory(), { include: ['a', 'b', 'c'] });
    memory = { ...memory, include: memory.include.map((e) => (e.pattern === 'b' ? { ...e, enabled: false } : e)) };
    const next = reconcile(memory, { include: ['a', 'c', 'd'] });
    expect(patterns(next, 'include')).toEqual(['a', '-b', 'c', 'd']);
  });

  it('moves switched-off lines up when their anchor disappears', () => {
    let memory = reconcile(emptyMemory(), { include: ['a', 'b', 'c'] });
    memory = { ...memory, include: memory.include.map((e) => (e.pattern === 'c' ? { ...e, enabled: false } : e)) };
    const next = reconcile(memory, { include: ['a'] });
    expect(patterns(next, 'include')).toEqual(['a', '-c']);
    const first = reconcile(
      { ...memory, include: [{ id: 'x', pattern: 'z', enabled: false }, ...memory.include] },
      {
        include: ['b'],
      },
    );
    expect(patterns(first, 'include')[0]).toBe('-z');
  });

  it('drops a switched-off line that is back in the config', () => {
    const memory: RuleMemory = { ...emptyMemory(), include: [{ id: 'r1', pattern: 'a', enabled: false }], nextId: 2 };
    expect(patterns(reconcile(memory, { include: ['a'] }), 'include')).toEqual(['a']);
  });

  it('skips malformed entries', () => {
    const memory = reconcile(emptyMemory(), {
      include: ['a', 3 as unknown as string],
      output: { patterns: [{ compress: true } as never, { pattern: 'x' }] },
    });
    expect(patterns(memory, 'include')).toEqual(['a']);
    expect(patterns(memory, 'level')).toEqual(['x']);
  });
});

describe('deriveRules', () => {
  it('lists include, ignore and level rules with hints', () => {
    const config: RepomixConfig = {
      include: ['*.ts'],
      ignore: { customPatterns: ['docs'] },
      output: { patterns: [{ pattern: 'a/**' }] },
    };
    const rules = deriveRules(reconcile(emptyMemory(), config), config);
    expect(rules.map((r) => [r.list, r.pattern, r.level])).toEqual([
      ['include', '*.ts', undefined],
      ['ignore', 'docs', undefined],
      ['level', 'a/**', 'full'],
    ]);
    expect(rules[0]?.hints.map((h) => h.code)).toContain('root-only');
    expect(rules[1]?.hints.map((h) => h.code)).toContain('root-only');
  });

  it('flags duplicates among enabled lines only', () => {
    const memory: RuleMemory = {
      ...emptyMemory(),
      include: [
        { id: 'r1', pattern: 'src/**', enabled: true },
        { id: 'r2', pattern: 'src/**', enabled: true },
      ],
      nextId: 3,
    };
    expect(deriveRules(memory, {})[0]?.hints.map((h) => h.code)).toContain('duplicate');
  });

  it('includes switched-off rules for the engine', () => {
    const memory: RuleMemory = { ...emptyMemory(), ignore: [{ id: 'r1', pattern: 'x', enabled: false }], nextId: 2 };
    expect(toEngineRules(memory)).toEqual([{ id: 'r1', list: 'ignore', pattern: 'x', enabled: false }]);
  });
});

describe('operations', () => {
  it('adds at the end and at a display index', () => {
    let { text, memory } = start({ include: ['a', 'b'] });
    ({ text, memory } = step(memory, text, { op: 'add', list: 'include', pattern: 'c' }));
    expect(JSON.parse(text).include).toEqual(['a', 'b', 'c']);
    ({ text, memory } = step(memory, text, { op: 'add', list: 'include', pattern: 'z', index: 1 }));
    expect(JSON.parse(text).include).toEqual(['a', 'z', 'b', 'c']);
    expect(patterns(memory, 'include')).toEqual(['a', 'z', 'b', 'c']);
  });

  it('inserts at the right config index when switched-off lines come first', () => {
    let { text, memory } = start({ include: ['a', 'b'] });
    const idA = memory.include[0]?.id as string;
    ({ text, memory } = step(memory, text, { op: 'toggle', id: idA, enabled: false }));
    ({ text, memory } = step(memory, text, { op: 'add', list: 'include', pattern: 'z', index: 1 }));
    expect(patterns(memory, 'include')).toEqual(['-a', 'z', 'b']);
    expect(JSON.parse(text).include).toEqual(['z', 'b']);
  });

  it('trims patterns and ignores empty ones', () => {
    const { text, memory } = start({});
    const result = step(memory, text, { op: 'add', list: 'ignore', pattern: '  ' });
    expect(result.label).toBe('');
    expect(result.configOps).toEqual([]);
  });

  it('adds level rules with compress by default', () => {
    const { text, memory } = start({});
    const result = step(memory, text, { op: 'add', list: 'level', pattern: 'gen/**' });
    expect(result.config.output?.patterns).toEqual([{ pattern: 'gen/**', compress: true }]);
    const tree = step(memory, text, { op: 'add', list: 'level', pattern: 'gen/**', level: 'treeOnly' });
    expect(tree.config.output?.patterns).toEqual([{ pattern: 'gen/**', directoryStructureOnly: true }]);
  });

  it('switches a rule off and back on at its old position', () => {
    let { text, memory } = start({ include: ['a', 'b', 'c'] });
    const id = memory.include[1]?.id as string;
    let result = step(memory, text, { op: 'toggle', id, enabled: false });
    expect(result.label).toBe('Switch off "b"');
    ({ text, memory } = result);
    expect(JSON.parse(text).include).toEqual(['a', 'c']);
    expect(patterns(memory, 'include')).toEqual(['a', '-b', 'c']);
    result = step(memory, text, { op: 'toggle', id, enabled: true });
    expect(JSON.parse(result.text).include).toEqual(['a', 'b', 'c']);
    expect(result.memory.include[1]?.id).toBe(id);
  });

  it('does nothing when toggling to the current state', () => {
    const { text, memory } = start({ include: ['a'] });
    expect(step(memory, text, { op: 'toggle', id: memory.include[0]?.id as string, enabled: true }).label).toBe('');
  });

  it('updates an enabled rule in the config and a switched-off one in memory only', () => {
    let { text, memory } = start({ ignore: { customPatterns: ['x', 'y'] } });
    const [x, y] = memory.ignore.map((e) => e.id) as [string, string];
    let result = step(memory, text, { op: 'update', id: x, pattern: 'xx' });
    expect(result.config.ignore?.customPatterns).toEqual(['xx', 'y']);
    expect(result.memory.ignore[0]?.id).toBe(x);
    ({ text, memory } = step(result.memory, result.text, { op: 'toggle', id: y, enabled: false }));
    result = step(memory, text, { op: 'update', id: y, pattern: 'yy' });
    expect(result.configOps).toEqual([]);
    expect(patterns(result.memory, 'ignore')).toEqual(['xx', '-yy']);
  });

  it('changes the level of a level rule', () => {
    const { text, memory } = start({ output: { patterns: [{ pattern: 'a/**', compress: true }] } });
    const result = step(memory, text, { op: 'update', id: memory.level[0]?.id as string, level: 'treeOnly' });
    expect(result.config.output?.patterns).toEqual([{ pattern: 'a/**', directoryStructureOnly: true }]);
    expect(result.label).toBe('Change detail level of "a/**"');
  });

  it('removes enabled and switched-off rules', () => {
    let { text, memory } = start({ include: ['a', 'b'] });
    const [a, b] = memory.include.map((e) => e.id) as [string, string];
    ({ text, memory } = step(memory, text, { op: 'toggle', id: a, enabled: false }));
    let result = step(memory, text, { op: 'remove', id: a });
    expect(result.configOps).toEqual([]);
    expect(patterns(result.memory, 'include')).toEqual(['b']);
    result = step(result.memory, result.text, { op: 'remove', id: b });
    expect(result.config.include).toBeUndefined();
  });

  it('moves rules and keeps the config order in step', () => {
    let { text, memory } = start({ include: ['a', 'b', 'c', 'd'] });
    const [a, , c] = memory.include.map((e) => e.id) as [string, string, string];
    ({ text, memory } = step(memory, text, { op: 'move', id: c, toIndex: 0 }));
    expect(JSON.parse(text).include).toEqual(['c', 'a', 'b', 'd']);
    ({ text, memory } = step(memory, text, { op: 'move', id: a, toIndex: 3 }));
    expect(JSON.parse(text).include).toEqual(['c', 'b', 'd', 'a']);
    expect(patterns(memory, 'include')).toEqual(['c', 'b', 'd', 'a']);
  });

  it('moves a switched-off rule in memory only', () => {
    let { text, memory } = start({ include: ['a', 'b', 'c'] });
    const b = memory.include[1]?.id as string;
    ({ text, memory } = step(memory, text, { op: 'toggle', id: b, enabled: false }));
    const result = step(memory, text, { op: 'move', id: b, toIndex: 0 });
    expect(result.configOps).toEqual([]);
    expect(patterns(result.memory, 'include')).toEqual(['-b', 'a', 'c']);
  });

  it('moves past a switched-off rule without touching the config when the order of enabled rules is unchanged', () => {
    let { text, memory } = start({ include: ['a', 'b'] });
    const [a, b] = memory.include.map((e) => e.id) as [string, string];
    ({ text, memory } = step(memory, text, { op: 'toggle', id: b, enabled: false }));
    const result = step(memory, text, { op: 'move', id: a, toIndex: 1 });
    expect(result.configOps).toEqual([]);
    expect(patterns(result.memory, 'include')).toEqual(['-b', 'a']);
  });

  it('ignores unknown ids', () => {
    const { text, memory } = start({ include: ['a'] });
    expect(step(memory, text, { op: 'remove', id: 'nope' }).label).toBe('');
  });
});

describe('fixes', () => {
  it('applies a pattern fix', () => {
    const { text, memory } = start({ ignore: { customPatterns: ['docs'] } });
    const result = step(memory, text, { op: 'fix', id: memory.ignore[0]?.id as string, hintCode: 'root-only' });
    expect(result.config.ignore?.customPatterns).toEqual(['**/docs']);
  });

  it('removes a duplicate', () => {
    const { text, memory } = start({ include: ['a', 'a'] });
    const result = step(memory, text, { op: 'fix', id: memory.include[1]?.id as string, hintCode: 'duplicate' });
    expect(result.config.include).toEqual(['a']);
  });

  it('splits a comma-separated line in place', () => {
    const { text, memory } = start({ include: ['x', 'src/**,docs/**', 'y'] });
    const result = step(memory, text, { op: 'fix', id: memory.include[1]?.id as string, hintCode: 'comma' });
    expect(result.config.include).toEqual(['x', 'src/**', 'docs/**', 'y']);
    expect(result.memory.include[1]?.id).toBe(memory.include[1]?.id);
    expect(result.label).toBe('Split "src/**,docs/**"');
  });

  it('moves a negated ignore pattern to .repomixignore', () => {
    const { text, memory } = start({ ignore: { customPatterns: ['!keep/**', 'x'] } });
    const result = step(memory, text, {
      op: 'fix',
      id: memory.ignore[0]?.id as string,
      hintCode: 'negation-unsupported',
    });
    expect(result.config.ignore?.customPatterns).toEqual(['x']);
    expect(result.ignoreFile).toEqual([{ kind: 'append', lines: ['!/keep/**'] }]);
  });

  it('does nothing for a hint that does not apply', () => {
    const { text, memory } = start({ include: ['src/**'] });
    expect(step(memory, text, { op: 'fix', id: memory.include[0]?.id as string, hintCode: 'root-only' }).label).toBe(
      '',
    );
  });
});

describe('globToIgnoreLine', () => {
  it('anchors root-relative globs and keeps anywhere-globs', () => {
    expect(globToIgnoreLine('docs/**')).toBe('/docs/**');
    expect(globToIgnoreLine('*.log')).toBe('/*.log');
    expect(globToIgnoreLine('**/*.log')).toBe('**/*.log');
    expect(globToIgnoreLine('!keep')).toBe('!/keep');
  });
});

describe('sanitizeMemory', () => {
  it('accepts stored memory and drops broken entries', () => {
    const memory = sanitizeMemory({
      include: [{ id: 'r7', pattern: 'a', enabled: false }, { id: 3 }],
      ignore: 'nope',
      nextId: 2,
    });
    expect(memory.include).toEqual([{ id: 'r7', pattern: 'a', enabled: false }]);
    expect(memory.ignore).toEqual([]);
    expect(memory.nextId).toBe(8);
  });

  it('returns empty memory for garbage', () => {
    expect(sanitizeMemory(undefined)).toEqual(emptyMemory());
  });
});
