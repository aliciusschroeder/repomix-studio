import { describe, expect, it } from 'vitest';
import {
  applyConfigOps,
  type ConfigOp,
  checkEditable,
  detectFormat,
  minimalReplace,
  newConfigText,
} from '../../../src/host/configEdit';

const keep = { keepDefaultValues: true };
const prune = { keepDefaultValues: false };
const apply = (text: string, ops: ConfigOp[], options = prune) => applyConfigOps(text, ops, options);

describe('detectFormat', () => {
  it('reads two and four space indentation', () => {
    expect(detectFormat('{\n  "a": 1\n}')).toEqual({ insertSpaces: true, tabSize: 2, eol: '\n' });
    expect(detectFormat('{\n    "a": 1\n}')).toEqual({ insertSpaces: true, tabSize: 4, eol: '\n' });
  });

  it('reads tabs and CRLF', () => {
    expect(detectFormat('{\r\n\t"a": 1\r\n}\r\n')).toEqual({ insertSpaces: false, tabSize: 1, eol: '\r\n' });
  });

  it('falls back to two spaces for flat text', () => {
    expect(detectFormat('{}')).toEqual({ insertSpaces: true, tabSize: 2, eol: '\n' });
  });
});

describe('set and remove', () => {
  it('keeps comments and the order of other keys', () => {
    const text =
      '{\n  // what we pack\n  "include": ["src/**"],\n  /* style */\n  "output": {\n    "style": "xml"\n  }\n}\n';
    const next = apply(text, [{ op: 'set', path: 'output.style', value: 'markdown' }]);
    expect(next).toBe(
      '{\n  // what we pack\n  "include": ["src/**"],\n  /* style */\n  "output": {\n    "style": "markdown"\n  }\n}\n',
    );
  });

  it('creates nested keys in an empty object', () => {
    expect(apply('{}', [{ op: 'set', path: 'output.git.includeLogs', value: true }])).toBe(
      '{\n  "output": {\n    "git": {\n      "includeLogs": true\n    }\n  }\n}',
    );
  });

  it('creates a root object in an empty file', () => {
    expect(JSON.parse(apply('', [{ op: 'set', path: 'output.compress', value: true }]))).toEqual({
      output: { compress: true },
    });
  });

  it('adds a key after a trailing comma without breaking the file', () => {
    const next = apply('{\n  "a": 1,\n}\n', [{ op: 'set', path: 'output.compress', value: true }]);
    expect(checkEditable(next).ok).toBe(true);
    expect(next).toContain('"a": 1,');
    expect(next).toContain('"compress": true');
  });

  it('follows tab indentation', () => {
    const next = apply('{\n\t"a": 1\n}', [{ op: 'set', path: 'output.compress', value: true }]);
    expect(next).toBe('{\n\t"a": 1,\n\t"output": {\n\t\t"compress": true\n\t}\n}');
  });

  it('follows four space indentation', () => {
    const next = apply('{\n    "a": 1\n}', [{ op: 'set', path: 'output.compress', value: true }]);
    expect(next).toBe('{\n    "a": 1,\n    "output": {\n        "compress": true\n    }\n}');
  });

  it('keeps CRLF line endings', () => {
    const next = apply('{\r\n  "a": 1\r\n}\r\n', [{ op: 'set', path: 'output.compress', value: true }]);
    expect(next).toBe('{\r\n  "a": 1,\r\n  "output": {\r\n    "compress": true\r\n  }\r\n}\r\n');
    expect(next.replace(/\r\n/g, '')).not.toContain('\n');
  });

  it('removes a key and prunes parents that became empty', () => {
    const text = '{\n  "output": {\n    "git": {\n      "includeLogs": true\n    }\n  },\n  "a": 1\n}';
    expect(apply(text, [{ op: 'remove', path: 'output.git.includeLogs' }])).toBe('{\n  "a": 1\n}');
  });

  it('stops pruning at a parent that still has keys', () => {
    const text = '{\n  "output": {\n    "style": "xml",\n    "git": {\n      "includeLogs": true\n    }\n  }\n}';
    const next = apply(text, [{ op: 'remove', path: 'output.git.includeLogs' }]);
    expect(JSON.parse(next)).toEqual({ output: { style: 'xml' } });
  });

  it('treats set with undefined as remove', () => {
    expect(
      apply('{\n  "output": {\n    "compress": true\n  }\n}', [
        { op: 'set', path: 'output.compress', value: undefined },
      ]),
    ).toBe('{\n}');
  });

  it('leaves the text alone when removing a missing key', () => {
    const text = '{\n  // c\n  "a": 1\n}';
    expect(apply(text, [{ op: 'remove', path: 'output.compress' }])).toBe(text);
  });
});

describe('default values', () => {
  const text = '{\n  "output": {\n    "compress": true,\n    "style": "markdown"\n  }\n}';

  it('removes a key set back to its default', () => {
    const next = apply(text, [{ op: 'set', path: 'output.compress', value: false }]);
    expect(JSON.parse(next)).toEqual({ output: { style: 'markdown' } });
  });

  it('keeps the key with keepDefaultValues', () => {
    const next = apply(text, [{ op: 'set', path: 'output.compress', value: false }], keep);
    expect(JSON.parse(next)).toEqual({ output: { compress: false, style: 'markdown' } });
  });

  it('uses the style-dependent default for output.filePath', () => {
    const next = apply(text, [{ op: 'set', path: 'output.filePath', value: 'repomix-output.md' }]);
    expect(JSON.parse(next).output.filePath).toBeUndefined();
    const xml = apply(text, [{ op: 'set', path: 'output.filePath', value: 'repomix-output.xml' }]);
    expect(JSON.parse(xml).output.filePath).toBe('repomix-output.xml');
  });

  it('removes a list emptied by its last remove', () => {
    const next = apply('{\n  "include": ["src/**"],\n  "a": 1\n}', [{ op: 'arrayRemove', path: 'include', index: 0 }]);
    expect(JSON.parse(next)).toEqual({ a: 1 });
  });

  it('keeps an emptied list with keepDefaultValues', () => {
    const next = apply('{\n  "include": ["src/**"]\n}', [{ op: 'arrayRemove', path: 'include', index: 0 }], keep);
    expect(JSON.parse(next)).toEqual({ include: [] });
  });

  it('removes an emptied output.patterns list and its empty parent', () => {
    const next = apply('{\n  "output": {\n    "patterns": [{ "pattern": "a", "compress": true }]\n  }\n}', [
      { op: 'arrayRemove', path: 'output.patterns', index: 0 },
    ]);
    expect(next).toBe('{\n}');
  });
});

describe('arrays', () => {
  const multi = '{\n  "include": [\n    "a", // first\n    "b",\n    "c"\n  ]\n}\n';

  it('inserts at an index in a multi-line array', () => {
    const next = apply(multi, [{ op: 'arrayInsert', path: 'include', index: 3, value: 'd' }]);
    expect(JSON.parse(next.replace('// first', ''))).toEqual({ include: ['a', 'b', 'c', 'd'] });
    expect(next).toContain('"a", // first');
  });

  it('inserts at the start', () => {
    const next = apply(multi, [{ op: 'arrayInsert', path: 'include', index: 0, value: 'z' }]);
    expect(next.indexOf('"z"')).toBeLessThan(next.indexOf('"a"'));
  });

  it('replaces an element and keeps the comment of another', () => {
    const next = apply(multi, [{ op: 'arrayReplace', path: 'include', index: 2, value: 'x' }]);
    expect(next).toBe('{\n  "include": [\n    "a", // first\n    "b",\n    "x"\n  ]\n}\n');
  });

  it('removes an element', () => {
    const next = apply(multi, [{ op: 'arrayRemove', path: 'include', index: 1 }]);
    expect(next).toBe('{\n  "include": [\n    "a", // first\n    "c"\n  ]\n}\n');
  });

  it('moves an element', () => {
    const next = apply(multi, [{ op: 'arrayMove', path: 'include', from: 2, to: 0 }]);
    const values = [...next.matchAll(/"([abc])"/g)].map((m) => m[1]);
    expect(values).toEqual(['c', 'a', 'b']);
  });

  it('keeps single-line arrays on one line', () => {
    const text = '{\n  "include": ["a", "b"], // keep me\n  "x": 1\n}';
    expect(apply(text, [{ op: 'arrayInsert', path: 'include', index: 1, value: 'z' }])).toBe(
      '{\n  "include": ["a", "z", "b"], // keep me\n  "x": 1\n}',
    );
    expect(apply(text, [{ op: 'arrayMove', path: 'include', from: 0, to: 1 }])).toBe(
      '{\n  "include": ["b", "a"], // keep me\n  "x": 1\n}',
    );
    expect(apply(text, [{ op: 'arrayReplace', path: 'include', index: 0, value: 'q' }])).toBe(
      '{\n  "include": ["q", "b"], // keep me\n  "x": 1\n}',
    );
  });

  it('writes objects inline into single-line arrays', () => {
    const text = '{\n  "output": { "patterns": [] }\n}';
    const next = apply(text, [
      { op: 'arrayInsert', path: 'output.patterns', index: 0, value: { pattern: 'a/**', compress: true } },
    ]);
    expect(next).toBe('{\n  "output": { "patterns": [{ "pattern": "a/**", "compress": true }] }\n}');
  });

  it('handles a trailing comma inside an array', () => {
    const next = apply('{\n  "include": [\n    "a",\n    "b",\n  ],\n}\n', [
      { op: 'arrayInsert', path: 'include', index: 2, value: 'c' },
    ]);
    expect(checkEditable(next).ok).toBe(true);
    expect([...next.matchAll(/"([abc])"/g)].map((m) => m[1])).toEqual(['a', 'b', 'c']);
  });

  it('creates the array when inserting into a missing list', () => {
    const next = apply('{\n  // comment\n}', [
      { op: 'arrayInsert', path: 'ignore.customPatterns', index: 0, value: '**/*.log' },
    ]);
    expect(next).toContain('// comment');
    expect(JSON.parse(next.replace('// comment', ''))).toEqual({ ignore: { customPatterns: ['**/*.log'] } });
  });

  it('ignores out-of-range indices', () => {
    const text = '{\n  "include": ["a"]\n}';
    expect(apply(text, [{ op: 'arrayRemove', path: 'include', index: 5 }])).toBe(text);
    expect(apply(text, [{ op: 'arrayReplace', path: 'include', index: -1, value: 'x' }])).toBe(text);
    expect(apply(text, [{ op: 'arrayMove', path: 'include', from: 0, to: 0 }])).toBe(text);
  });

  it('applies several operations in sequence', () => {
    const next = apply('{}', [
      { op: 'arrayInsert', path: 'include', index: 0, value: 'a' },
      { op: 'arrayInsert', path: 'include', index: 1, value: 'b' },
      { op: 'arrayRemove', path: 'include', index: 0 },
    ]);
    expect(JSON.parse(next)).toEqual({ include: ['b'] });
  });
});

describe('checkEditable', () => {
  it('accepts comments and trailing commas', () => {
    expect(checkEditable('{ // c\n "a": [1,], }').ok).toBe(true);
  });

  it('rejects JSON5-only syntax with a line number', () => {
    const result = checkEditable("{\n  a: 'x'\n}");
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/line 2/);
  });

  it('rejects a non-object root', () => {
    expect(checkEditable('[1]').ok).toBe(false);
  });
});

describe('newConfigText', () => {
  it('puts $schema first and ends with a newline', () => {
    const text = newConfigText({ output: { compress: true } }, { schema: true });
    expect(Object.keys(JSON.parse(text))).toEqual(['$schema', 'output']);
    expect(text.endsWith('}\n')).toBe(true);
  });

  it('can leave out the schema and use CRLF', () => {
    expect(newConfigText({}, { schema: false, eol: '\r\n' })).toBe('{}\r\n');
  });
});

describe('minimalReplace', () => {
  it('replaces only the changed middle', () => {
    expect(minimalReplace('abcXYZdef', 'abc12def')).toEqual({ start: 3, end: 6, text: '12' });
  });

  it('handles insertions and identical text', () => {
    expect(minimalReplace('abc', 'abXc')).toEqual({ start: 2, end: 2, text: 'X' });
    expect(minimalReplace('same', 'same')).toEqual({ start: 4, end: 4, text: '' });
  });
});

describe('single-line arrays with glob characters', () => {
  it('does not mistake /* inside a string for a comment', () => {
    const text = '{\n  "include": ["src/**", "README.md"]\n}';
    const removed = applyConfigOps(text, [{ op: 'arrayRemove', path: 'include', index: 0 }], prune);
    expect(removed).toBe('{\n  "include": ["README.md"]\n}');
    const back = applyConfigOps(removed, [{ op: 'arrayInsert', path: 'include', index: 0, value: 'src/**' }], prune);
    expect(back).toBe(text);
  });

  it('edits arrays that hold a comment element by element, keeping the comment', () => {
    const text = '{\n  "include": ["a" /* first */, "b"]\n}';
    const next = applyConfigOps(text, [{ op: 'arrayInsert', path: 'include', index: 2, value: 'c' }], prune);
    expect(next).toContain('/* first */');
    expect(next).toContain('"c"');
  });
});
