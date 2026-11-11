import { describe, expect, it } from 'vitest';
import { appendLines, applyIgnoreFileEdits, removeLine } from '../../../src/host/repomixignore';

describe('appendLines', () => {
  it('creates content for an empty file', () => {
    expect(appendLines('', ['/dist/'])).toBe('/dist/\n');
  });

  it('adds a line break before appending to a file without one at the end', () => {
    expect(appendLines('# mine\n*.log', ['/tmp/'])).toBe('# mine\n*.log\n/tmp/\n');
  });

  it('keeps CRLF line endings', () => {
    expect(appendLines('a\r\nb\r\n', ['c', 'd'])).toBe('a\r\nb\r\nc\r\nd\r\n');
  });

  it('skips lines that already exist, also with trailing spaces', () => {
    expect(appendLines('/a/\n/b/  \n', ['/b/', '/c/'])).toBe('/a/\n/b/  \n/c/\n');
    expect(appendLines('/a/\n', ['/a/'])).toBe('/a/\n');
  });

  it('keeps escaped trailing spaces significant', () => {
    expect(appendLines('name\\ \n', ['name'])).toBe('name\\ \nname\n');
  });
});

describe('removeLine', () => {
  it('removes the line at the given number when it matches', () => {
    expect(removeLine('a\nb\nc\n', 'b', 2)).toBe('a\nc\n');
  });

  it('falls back to the last matching line when the number is stale', () => {
    expect(removeLine('b\na\nb\n', 'b', 2)).toBe('b\na\n');
  });

  it('keeps everything else, including CRLF and comments', () => {
    expect(removeLine('# keep\r\n/x\r\n/y\r\n', '/x')).toBe('# keep\r\n/y\r\n');
  });

  it('leaves the text alone when nothing matches', () => {
    expect(removeLine('a\n', 'z')).toBe('a\n');
  });
});

describe('applyIgnoreFileEdits', () => {
  it('applies edits in order', () => {
    expect(
      applyIgnoreFileEdits('/a\n', [
        { kind: 'append', lines: ['/b'] },
        { kind: 'remove', text: '/a' },
      ]),
    ).toBe('/b\n');
  });
});
