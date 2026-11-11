// Pure helpers for reading and changing Repomix config objects by dotted path.
import { OUTPUT_FILE_BY_STYLE, type OutputStyle, REPOMIX_DEFAULTS, type RepomixConfig } from './model';

type Dict = Record<string, unknown>;
const isDict = (value: unknown): value is Dict => typeof value === 'object' && value !== null && !Array.isArray(value);

export const getAt = (object: unknown, path: string): unknown => {
  let current: unknown = object;
  for (const key of path.split('.')) {
    if (!isDict(current)) return undefined;
    current = current[key];
  }
  return current;
};

/** Sets a value, creating parent objects as needed. Mutates `object`. */
export const setAt = (object: Dict, path: string, value: unknown): void => {
  const keys = path.split('.');
  let current: Dict = object;
  for (let i = 0; i < keys.length - 1; i++) {
    const key = keys[i] as string;
    const next = current[key];
    if (isDict(next)) {
      current = next;
    } else {
      const created: Dict = {};
      current[key] = created;
      current = created;
    }
  }
  current[keys[keys.length - 1] as string] = value;
};

/** Removes a key and any parent objects that become empty. Mutates `object`. */
export const deleteAt = (object: Dict, path: string): void => {
  const keys = path.split('.');
  const chain: Dict[] = [object];
  for (let i = 0; i < keys.length - 1; i++) {
    const next = chain[i]?.[keys[i] as string];
    if (!isDict(next)) return;
    chain.push(next);
  }
  delete chain[chain.length - 1]?.[keys[keys.length - 1] as string];
  for (let i = chain.length - 1; i > 0; i--) {
    if (Object.keys(chain[i] as Dict).length > 0) break;
    delete chain[i - 1]?.[keys[i - 1] as string];
  }
};

export const deepEqual = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((item, i) => deepEqual(item, b[i]));
  if (isDict(a) && isDict(b)) {
    const keysA = Object.keys(a);
    const keysB = Object.keys(b);
    return keysA.length === keysB.length && keysA.every((key) => deepEqual(a[key], b[key]));
  }
  return false;
};

export const cloneConfig = <T>(value: T): T => (value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T));

/** Repomix's default for a setting. `output.filePath` follows the configured style. */
export const defaultAt = (path: string, config?: RepomixConfig): unknown => {
  if (path === 'output.filePath') {
    const style = (config?.output?.style ?? 'xml') as OutputStyle;
    return OUTPUT_FILE_BY_STYLE[style] ?? OUTPUT_FILE_BY_STYLE.xml;
  }
  return getAt(REPOMIX_DEFAULTS, path);
};

/** The value Repomix will use: the configured one, or the default. */
export const effectiveAt = (config: RepomixConfig, path: string): unknown => {
  const value = getAt(config, path);
  return value === undefined ? defaultAt(path, config) : value;
};

/** True when the config sets the key to something other than the default. */
export const isModified = (config: RepomixConfig, path: string): boolean => {
  const value = getAt(config, path);
  return value !== undefined && !deepEqual(value, defaultAt(path, config));
};
