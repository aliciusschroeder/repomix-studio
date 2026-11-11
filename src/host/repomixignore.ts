// Pure text edits for `.repomixignore` (gitignore syntax). Existing lines, comments and line endings are kept;
// new lines go at the end, where they win over earlier lines.

export type IgnoreFileEdit =
  | { kind: 'append'; lines: string[] }
  /** Remove the line at this 1-based number when it still reads `text`; otherwise the last line that does. */
  | { kind: 'remove'; line?: number; text: string };

const eolOf = (text: string): string => (text.includes('\r\n') ? '\r\n' : '\n');

const splitLines = (text: string): string[] => (text === '' ? [] : text.split(/\r?\n/));

/** Lines as Git reads them: trailing spaces that are not escaped do not count. */
const normalized = (line: string): string => line.replace(/(?<!\\)\s+$/, '');

/** Appends the lines that the file does not contain yet, in order. */
export function appendLines(text: string, lines: readonly string[]): string {
  const existing = new Set(splitLines(text).map(normalized));
  const missing = lines.filter((line) => !existing.has(normalized(line)));
  if (missing.length === 0) return text;
  const eol = eolOf(text);
  const base = text === '' || text.endsWith('\n') ? text : `${text}${eol}`;
  return `${base}${missing.join(eol)}${eol}`;
}

/** Removes one line. Returns the text unchanged when no line matches. */
export function removeLine(text: string, target: string, lineNumber?: number): string {
  const lines = text.split(/\r?\n/);
  const want = normalized(target);
  let index = -1;
  if (lineNumber !== undefined && normalized(lines[lineNumber - 1] ?? '') === want) {
    index = lineNumber - 1;
  } else {
    for (let i = lines.length - 1; i >= 0; i--) {
      if (normalized(lines[i] ?? '') === want) {
        index = i;
        break;
      }
    }
  }
  if (index < 0) return text;
  lines.splice(index, 1);
  return lines.join(eolOf(text));
}

export function applyIgnoreFileEdits(text: string, edits: readonly IgnoreFileEdit[]): string {
  let next = text;
  for (const edit of edits) {
    next = edit.kind === 'append' ? appendLines(next, edit.lines) : removeLine(next, edit.text, edit.line);
  }
  return next;
}
