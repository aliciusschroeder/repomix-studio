// Pure text edits for JSON / JSONC / JSON5 Repomix config files. Comments, key order and the file's own
// indentation and line endings survive every edit, because changes are applied as minimal jsonc-parser edits.
// No `vscode` import: unit-tested on plain strings.
import {
  applyEdits,
  createScanner,
  type FormattingOptions,
  findNodeAtLocation,
  type JSONPath,
  modify,
  type Node,
  type ParseError,
  parseTree,
  printParseErrorCode,
} from 'jsonc-parser/lib/esm/main.js';
import { deepEqual, defaultAt } from '../shared/configOps';
import { REPOMIX_SCHEMA_URL, type RepomixConfig } from '../shared/model';

/** One change to a config, addressed by dotted path (`output.compress`). Array indices are separate fields. */
export type ConfigOp =
  /** `value: undefined` removes the key (the same as `remove`). */
  | { op: 'set'; path: string; value: unknown }
  | { op: 'remove'; path: string }
  | { op: 'arrayInsert'; path: string; index: number; value: unknown }
  | { op: 'arrayReplace'; path: string; index: number; value: unknown }
  | { op: 'arrayRemove'; path: string; index: number }
  | { op: 'arrayMove'; path: string; from: number; to: number };

export interface EditOptions {
  /** Keep keys whose value equals Repomix's default instead of removing them. */
  keepDefaultValues: boolean;
}

export interface TextFormat {
  insertSpaces: boolean;
  tabSize: number;
  eol: '\n' | '\r\n';
}

const PARSE_OPTIONS = { allowTrailingComma: true, disallowComments: false, allowEmptyContent: true };

const toPath = (path: string): JSONPath => (path === '' ? [] : path.split('.'));

/** Indentation and line endings as the file already uses them; two spaces and `\n` for new or flat files. */
export function detectFormat(text: string): TextFormat {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  let insertSpaces = true;
  let tabSize = 2;
  for (const line of text.split(/\r?\n/)) {
    const indent = /^([ \t]+)\S/.exec(line)?.[1];
    if (!indent) continue;
    if (indent.startsWith('\t')) {
      insertSpaces = false;
      tabSize = 1;
    } else {
      // The first indented line of a config is a top-level key, so its width is one indentation level.
      tabSize = indent.length;
    }
    break;
  }
  return { insertSpaces, tabSize, eol };
}

const formattingOf = (text: string): FormattingOptions => {
  const format = detectFormat(text);
  return { insertSpaces: format.insertSpaces, tabSize: format.tabSize, eol: format.eol };
};

export interface ParseCheck {
  ok: boolean;
  /** First syntax error in words, with its line. */
  error?: string;
}

/** Whether jsonc-parser reads the text without errors, which is the condition for editing it in place. */
export function checkEditable(text: string): ParseCheck {
  const errors: ParseError[] = [];
  const root = parseTree(text, errors, PARSE_OPTIONS);
  const first = errors[0];
  if (first) {
    const line = text.slice(0, first.offset).split('\n').length;
    return { ok: false, error: `${printParseErrorCode(first.error)} on line ${line}` };
  }
  if (root && root.type !== 'object') return { ok: false, error: 'The config is not a JSON object' };
  return { ok: true };
}

const nodeAt = (text: string, path: JSONPath): Node | undefined => {
  const root = parseTree(text, [], PARSE_OPTIONS);
  return root ? findNodeAtLocation(root, path) : undefined;
};

const edit = (text: string, path: JSONPath, value: unknown, isArrayInsertion = false): string => {
  const edits = modify(text, path, value, { formattingOptions: formattingOf(text), isArrayInsertion });
  return applyEdits(text, edits);
};

/** A text that is empty or only whitespace / comments has no root object yet; give it one. */
const ensureObject = (text: string): string => {
  if (parseTree(text, [], PARSE_OPTIONS)) return text;
  const eol = detectFormat(text).eol;
  const trimmed = text.trimEnd();
  return trimmed === '' ? `{}${eol}` : `${trimmed}${eol}{}${eol}`;
};

/** Removes the key, then every parent object that the removal left empty (never the root). */
const removeWithPruning = (text: string, path: JSONPath): string => {
  if (!nodeAt(text, path)) return text;
  let next = edit(text, path, undefined);
  for (let depth = path.length - 1; depth > 0; depth--) {
    const parentPath = path.slice(0, depth);
    const parent = nodeAt(next, parentPath);
    if (parent?.type !== 'object' || (parent.children?.length ?? 0) > 0) break;
    next = edit(next, parentPath, undefined);
  }
  return next;
};

const arrayNode = (text: string, path: string): Node | undefined => {
  const node = nodeAt(text, toPath(path));
  return node?.type === 'array' ? node : undefined;
};

const valueAt = (text: string, path: string): unknown => {
  const node = nodeAt(text, toPath(path));
  return node ? nodeValue(node) : undefined;
};

const nodeValue = (node: Node): unknown => {
  switch (node.type) {
    case 'object': {
      const out: Record<string, unknown> = {};
      for (const prop of node.children ?? []) {
        const [key, value] = prop.children ?? [];
        if (key && value) out[String(key.value)] = nodeValue(value);
      }
      return out;
    }
    case 'array':
      return (node.children ?? []).map(nodeValue);
    default:
      return node.value;
  }
};

/** An array that has become empty means the same as no array for every Repomix list setting. */
const isRedundant = (path: string, value: unknown, options: EditOptions, config: RepomixConfig): boolean => {
  if (options.keepDefaultValues) return false;
  if (value === undefined) return false;
  const fallback = defaultAt(path, config);
  if (fallback !== undefined) return deepEqual(value, fallback);
  return Array.isArray(value) && value.length === 0;
};

/** Removes the key behind `path` when it now holds a default (see `isRedundant`). */
const pruneDefault = (text: string, path: string, options: EditOptions, config: RepomixConfig): string =>
  isRedundant(path, valueAt(text, path), options, config) ? removeWithPruning(text, toPath(path)) : text;

const clampIndex = (index: number, length: number): number =>
  Number.isInteger(index) ? Math.max(0, Math.min(index, length)) : length;

function applyOne(text: string, op: ConfigOp, options: EditOptions, config: RepomixConfig): string {
  const path = toPath(op.path);
  switch (op.op) {
    case 'set':
      if (op.value === undefined || isRedundant(op.path, op.value, options, config)) {
        return removeWithPruning(text, path);
      }
      return edit(ensureObject(text), path, op.value);
    case 'remove':
      return removeWithPruning(text, path);
    case 'arrayInsert':
    case 'arrayReplace':
    case 'arrayRemove':
    case 'arrayMove': {
      const array = arrayNode(text, op.path);
      if (!array) {
        if (op.op !== 'arrayInsert') return text;
        return pruneDefault(edit(ensureObject(text), path, [op.value]), op.path, options, config);
      }
      const items = (array.children ?? []).map(nodeValue);
      const next = arrayAfter(items, op);
      if (!next) return text;
      const changed = isInline(text, array) ? replaceInline(text, array, next) : editArray(text, path, items, op);
      return op.op === 'arrayRemove' || op.op === 'arrayMove'
        ? pruneDefault(changed, op.path, options, config)
        : changed;
    }
  }
}

type ArrayOp = Extract<ConfigOp, { op: 'arrayInsert' | 'arrayReplace' | 'arrayRemove' | 'arrayMove' }>;

/** The array's items after the operation, or undefined when the operation does not apply. */
function arrayAfter(items: unknown[], op: ArrayOp): unknown[] | undefined {
  const next = items.slice();
  switch (op.op) {
    case 'arrayInsert':
      next.splice(clampIndex(op.index, items.length), 0, op.value);
      return next;
    case 'arrayReplace':
      if (op.index < 0 || op.index >= items.length) return undefined;
      next[op.index] = op.value;
      return next;
    case 'arrayRemove':
      if (op.index < 0 || op.index >= items.length) return undefined;
      next.splice(op.index, 1);
      return next;
    case 'arrayMove': {
      if (op.from < 0 || op.from >= items.length || op.from === op.to) return undefined;
      const [moved] = next.splice(op.from, 1);
      next.splice(clampIndex(op.to, next.length), 0, moved);
      return next;
    }
  }
}

// jsonc-parser's SyntaxKind is an ambient const enum, which isolated modules cannot read; these are its values.
const TOKEN_EOF = 17;
/** LineCommentTrivia, BlockCommentTrivia, LineBreakTrivia. */
const TOKENS_THAT_SPAN_LINES = new Set<number>([12, 13, 14]);

/** Arrays written on one line (`["src/**", "docs/**"]`) stay on one line; jsonc-parser would unfold them. */
const isInline = (text: string, array: Node): boolean => {
  // A token scan, because `"src/**"` contains `/*` and must not be mistaken for a comment.
  const scanner = createScanner(text.slice(array.offset, array.offset + array.length), false);
  for (let token = scanner.scan(); token !== TOKEN_EOF; token = scanner.scan()) {
    if (TOKENS_THAT_SPAN_LINES.has(token)) return false;
  }
  return true;
};

const inlineValue = (value: unknown): string =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? `{ ${Object.entries(value)
        .map(([k, v]) => `${JSON.stringify(k)}: ${inlineValue(v)}`)
        .join(', ')} }`
    : Array.isArray(value)
      ? `[${value.map(inlineValue).join(', ')}]`
      : JSON.stringify(value);

const replaceInline = (text: string, array: Node, items: unknown[]): string =>
  `${text.slice(0, array.offset)}${inlineValue(items)}${text.slice(array.offset + array.length)}`;

/** Multi-line arrays are edited element by element so comments next to untouched elements stay put. */
function editArray(text: string, path: JSONPath, items: unknown[], op: ArrayOp): string {
  switch (op.op) {
    case 'arrayInsert':
      return edit(text, [...path, clampIndex(op.index, items.length)], op.value, true);
    case 'arrayReplace':
      return edit(text, [...path, op.index], op.value);
    case 'arrayRemove':
      return edit(text, [...path, op.index], undefined);
    case 'arrayMove': {
      const without = edit(text, [...path, op.from], undefined);
      return edit(without, [...path, clampIndex(op.to, items.length - 1)], items[op.from], true);
    }
  }
}

/**
 * Applies config operations to config text. `config` is the parsed value before the edit; it decides
 * defaults that depend on other keys (the output file name follows the style).
 */
export function applyConfigOps(text: string, ops: readonly ConfigOp[], options: EditOptions): string {
  let next = text;
  for (const op of ops) {
    const config = (nodeValue(parseTree(next, [], PARSE_OPTIONS) ?? ({ type: 'object' } as Node)) ??
      {}) as RepomixConfig;
    next = applyOne(next, op, options, config);
  }
  return next;
}

/** Text for a newly created config file. */
export function newConfigText(config: RepomixConfig, options: { schema: boolean; eol?: '\n' | '\r\n' }): string {
  const body: Record<string, unknown> = {};
  if (options.schema) body.$schema = REPOMIX_SCHEMA_URL;
  for (const [key, value] of Object.entries(config)) if (key !== '$schema') body[key] = value;
  const eol = options.eol ?? '\n';
  return `${JSON.stringify(body, null, 2).replace(/\n/g, eol)}${eol}`;
}

/**
 * The smallest single replacement that turns `before` into `after` (common prefix and suffix kept), so a
 * document edit leaves cursors and folding outside the changed region alone.
 */
export function minimalReplace(before: string, after: string): { start: number; end: number; text: string } {
  let start = 0;
  const max = Math.min(before.length, after.length);
  while (start < max && before.charCodeAt(start) === after.charCodeAt(start)) start++;
  let tail = 0;
  while (
    tail < max - start &&
    before.charCodeAt(before.length - 1 - tail) === after.charCodeAt(after.length - 1 - tail)
  ) {
    tail++;
  }
  return { start, end: before.length - tail, text: after.slice(start, after.length - tail) };
}
