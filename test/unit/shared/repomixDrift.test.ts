// Drift guards: the constants in src/shared mirror the bundled Repomix package. When Repomix is upgraded, these
// tests name every value that has to follow.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as repomix from 'repomix';
import { beforeAll, describe, expect, it } from 'vitest';
import { SETTINGS } from '../../../src/shared/catalog';
import { getAt } from '../../../src/shared/configOps';
import { DEFAULT_IGNORE_PATTERNS } from '../../../src/shared/defaultIgnore';
import {
  BUNDLED_REPOMIX_VERSION,
  CONFIG_FILE_NAMES,
  OUTPUT_FILE_BY_STYLE,
  type OutputStyle,
  REPOMIX_DEFAULTS,
  TOKEN_ENCODINGS,
} from '../../../src/shared/model';

const require = createRequire(import.meta.url);
const ENTRY = require.resolve('repomix');
const LIB = path.dirname(ENTRY);
const PKG = path.join(LIB, '..');

// Repomix internals are plain JavaScript loaded by file path; they have no static types here.
// oxlint-disable-next-line typescript/no-explicit-any -- module namespace of an untyped JS file
const internal = (relative: string): Promise<any> => import(pathToFileURL(path.join(LIB, relative)).href);

const CWD = path.resolve(__dirname, '../../..');

// valibot nodes: `optional` wraps, `object` has `entries`, everything else is a setting.
interface ValibotNode {
  type: string;
  wrapped?: ValibotNode;
  entries?: Record<string, ValibotNode>;
}
const unwrap = (node: ValibotNode): ValibotNode => (node.wrapped ? unwrap(node.wrapped) : node);

/** Dotted paths of every setting in a valibot object schema (`$schema` excluded). */
function valibotSettingPaths(node: ValibotNode, prefix = ''): string[] {
  const out: string[] = [];
  for (const [key, child] of Object.entries(unwrap(node).entries ?? {})) {
    const p = prefix ? `${prefix}.${key}` : key;
    if (p === '$schema') continue;
    const inner = unwrap(child);
    if (inner.type === 'object') out.push(...valibotSettingPaths(inner, p));
    else out.push(p);
  }
  return out;
}

/** Leaf paths of a plain object (arrays are leaves). */
function leafPaths(value: unknown, prefix = ''): string[] {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return [prefix];
  return Object.entries(value).flatMap(([k, v]) => leafPaths(v, prefix ? `${prefix}.${k}` : k));
}

beforeAll(() => {
  repomix.setLogLevel(-1);
});

describe('bundled Repomix', () => {
  it('has the version src/shared/model.ts declares', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(PKG, 'package.json'), 'utf8')) as { version: string };
    expect(pkg.version).toBe(BUNDLED_REPOMIX_VERSION);
    const ours = JSON.parse(fs.readFileSync(path.join(CWD, 'package.json'), 'utf8')) as {
      dependencies: Record<string, string>;
    };
    expect(ours.dependencies.repomix).toBe(BUNDLED_REPOMIX_VERSION);
  });

  it('has exactly the config keys the catalog covers', async () => {
    const { repomixConfigFileSchema } = await internal('config/configSchema.js');
    const keys = valibotSettingPaths(repomixConfigFileSchema).sort();
    expect(keys.length).toBeGreaterThan(30);
    expect(SETTINGS.map((s) => s.path).sort()).toEqual(keys);
  });

  it('has the defaults REPOMIX_DEFAULTS lists, and none for the other catalog keys', () => {
    const merged = repomix.mergeConfigs(CWD, {}, {}) as unknown as Record<string, unknown>;
    for (const setting of SETTINGS) {
      expect({ path: setting.path, value: getAt(REPOMIX_DEFAULTS, setting.path) }).toEqual({
        path: setting.path,
        value: getAt(merged, setting.path),
      });
    }
    // REPOMIX_DEFAULTS holds nothing beyond catalog keys.
    const catalog = new Set(SETTINGS.map((s) => s.path));
    expect(leafPaths(REPOMIX_DEFAULTS).filter((p) => !catalog.has(p))).toEqual([]);
  });

  it('matches the default config object Repomix exports', async () => {
    const { defaultConfig } = await internal('config/configSchema.js');
    expect(JSON.parse(JSON.stringify(defaultConfig))).toEqual(JSON.parse(JSON.stringify(REPOMIX_DEFAULTS)));
  });

  it('picks the output file name by style the way OUTPUT_FILE_BY_STYLE says', async () => {
    const { defaultFilePathMap } = await internal('config/configSchema.js');
    expect(OUTPUT_FILE_BY_STYLE).toEqual(defaultFilePathMap);
    for (const style of Object.keys(OUTPUT_FILE_BY_STYLE) as OutputStyle[]) {
      // From the file config and from the CLI config, as long as no file path is set.
      expect(repomix.mergeConfigs(CWD, { output: { style } }, {}).output.filePath).toBe(OUTPUT_FILE_BY_STYLE[style]);
      expect(repomix.mergeConfigs(CWD, {}, { output: { style } }).output.filePath).toBe(OUTPUT_FILE_BY_STYLE[style]);
    }
    expect(repomix.mergeConfigs(CWD, { output: { style: 'json', filePath: 'x.txt' } }, {}).output.filePath).toBe(
      'x.txt',
    );
  });

  it('supports the token encodings TOKEN_ENCODINGS lists, in the same order', async () => {
    const { TOKEN_ENCODINGS: theirs } = await internal('core/metrics/tokenEncodings.js');
    expect([...TOKEN_ENCODINGS]).toEqual(theirs);
    const encoding = SETTINGS.find((s) => s.path === 'tokenCount.encoding');
    expect(encoding?.options?.map((o) => o.value)).toEqual(theirs);
  });

  it('looks for config files in the order CONFIG_FILE_NAMES lists', () => {
    // `defaultConfigPaths` is not exported; read the literal from the module source.
    const source = fs.readFileSync(path.join(LIB, 'config/configLoad.js'), 'utf8');
    const literal = /const defaultConfigPaths = \[([^\]]*)\]/.exec(source)?.[1];
    expect(literal).toBeDefined();
    const names = [...(literal ?? '').matchAll(/'([^']+)'/g)].map((m) => m[1]);
    expect(names).toEqual([...CONFIG_FILE_NAMES]);
  });

  it('ignores by default exactly DEFAULT_IGNORE_PATTERNS', () => {
    expect([...DEFAULT_IGNORE_PATTERNS]).toEqual(repomix.defaultIgnoreList);
  });

  it('has the catalog options for every picklist in its schema', async () => {
    const { repomixOutputStyleSchema, repomixOutputFilePathStyleSchema } = await internal('config/configSchema.js');
    const values = (p: string) => SETTINGS.find((s) => s.path === p)?.options?.map((o) => o.value);
    expect(values('output.style')).toEqual(repomixOutputStyleSchema.options);
    expect(values('output.filePathStyle')).toEqual(repomixOutputFilePathStyleSchema.options);
  });
});
