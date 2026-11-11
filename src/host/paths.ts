// Path rules for anything that arrives from a webview or the engine. Pure (node:path only).
import * as path from 'node:path';

/** Absolute path for a root-relative POSIX path, or undefined when it would leave the root. */
export function resolveInside(root: string, relative: string): string | undefined {
  if (typeof relative !== 'string' || relative.includes('\0')) return undefined;
  if (path.isAbsolute(relative) || /^[a-zA-Z]:/.test(relative)) return undefined;
  const resolved = path.resolve(root, ...relative.split('/'));
  const rel = path.relative(root, resolved);
  if (rel === '') return resolved;
  if (rel.startsWith('..') || path.isAbsolute(rel)) return undefined;
  return resolved;
}

/** Root-relative POSIX path of an absolute path, or undefined when it is outside the root. */
export function relativeInside(root: string, absolute: string): string | undefined {
  const rel = path.relative(root, absolute);
  if (rel === '') return '';
  if (rel.startsWith('..') || path.isAbsolute(rel)) return undefined;
  return rel.split(path.sep).join('/');
}

/** True when `child` is `parent` or inside it. */
export const isInside = (parent: string, child: string): boolean => relativeInside(parent, child) !== undefined;

const IGNORE_FILE_NAMES = new Set(['.gitignore', '.ignore', '.repomixignore']);

/**
 * Absolute path of an ignore file named by a webview. Files above the root (`../.gitignore`) are allowed only
 * when the engine reported them as rule sources; everything else must stay inside the root.
 */
export function ignoreFilePath(root: string, relative: string, reported: readonly string[]): string | undefined {
  const name = relative.slice(relative.lastIndexOf('/') + 1);
  if (IGNORE_FILE_NAMES.has(name) && reported.includes(relative) && !relative.includes('\0')) {
    return path.resolve(root, ...relative.split('/'));
  }
  return resolveInside(root, relative);
}
