// Which config file Repomix uses (DESIGN §3, §5.1) and how it can be edited. Pure.
import * as path from 'node:path';
import JSON5 from 'json5';
import { CONFIG_FILE_NAMES, type ConfigFormat, type ConfigSource, type RepomixConfig } from '../shared/model';
import { checkEditable } from './configEdit';

/** Global config folders in Repomix's order of preference for this platform. */
export function globalConfigDirs(env: NodeJS.ProcessEnv, platform: NodeJS.Platform, home: string): string[] {
  if (platform === 'win32') {
    const local = env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local');
    return [path.win32.join(local, 'Repomix')];
  }
  const dirs: string[] = [];
  if (env.XDG_CONFIG_HOME) dirs.push(path.join(env.XDG_CONFIG_HOME, 'repomix'));
  dirs.push(path.join(home, '.config', 'repomix'));
  return dirs.filter((dir, i) => dirs.indexOf(dir) === i);
}

/** The first existing name by Repomix's priority, and the names it shadows. */
export function pickConfigFile(existing: readonly string[]): { file?: string; shadowed: string[] } {
  const present = CONFIG_FILE_NAMES.filter((name) => existing.includes(name));
  const [file, ...shadowed] = present;
  return { ...(file ? { file } : {}), shadowed };
}

export function formatOf(fileName: string): ConfigFormat {
  if (fileName.endsWith('.json')) return 'json';
  if (fileName.endsWith('.jsonc')) return 'jsonc';
  if (fileName.endsWith('.json5')) return 'json5';
  return 'script';
}

export interface ParsedConfig {
  config: RepomixConfig;
  /** True when edits can be applied to the text in place. */
  editable: boolean;
  readonlyReason?: ConfigSource['readonlyReason'];
  error?: string;
}

const isPlainObject = (value: unknown): value is RepomixConfig =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Reads a JSON-family config like Repomix does (JSON5), and decides whether jsonc-parser can edit it without
 * damage. A file Repomix cannot read is shown with defaults and an error.
 */
export function parseConfigText(text: string): ParsedConfig {
  let value: unknown;
  try {
    value = text.trim() === '' ? {} : JSON5.parse(text);
  } catch (error) {
    return { config: {}, editable: false, readonlyReason: 'invalid', error: (error as Error).message };
  }
  if (!isPlainObject(value)) {
    return { config: {}, editable: false, readonlyReason: 'invalid', error: 'The config must be a JSON object.' };
  }
  if (!checkEditable(text).ok) return { config: value, editable: false, readonlyReason: 'json5' };
  return { config: value, editable: true };
}
