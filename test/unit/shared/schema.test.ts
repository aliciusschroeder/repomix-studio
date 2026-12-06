// The generated JSON schema (schemas/repomix-config.schema.json) is up to date, describes every setting and
// accepts the configs Repomix itself documents and writes.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import JSON5 from 'json5';
import * as repomix from 'repomix';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  buildSchema,
  OUTPUT_FILE,
  serialize,
  UPSTREAM_FILE,
  upstreamSettingPaths,
} from '../../../scripts/gen-schema.mjs';
import { SETTINGS } from '../../../src/shared/catalog';
import { REPOMIX_DEFAULTS, TOKEN_ENCODINGS } from '../../../src/shared/model';

interface Schema {
  type?: string;
  enum?: unknown[];
  enumDescriptions?: string[];
  properties?: Record<string, Schema>;
  additionalProperties?: boolean;
  items?: Schema;
  required?: string[];
  anyOf?: Schema[];
  minimum?: number;
  maximum?: number;
  description?: string;
  markdownDescription?: string;
  default?: unknown;
  [key: string]: unknown;
}

const typeOf = (value: unknown): string =>
  value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value === 'number' ? 'number' : typeof value;

/** Validates the subset of JSON Schema draft-07 that Repomix's schema uses. Returns error messages. */
function validate(schema: Schema, value: unknown, at = '$'): string[] {
  if (schema.anyOf) {
    return schema.anyOf.some((s) => validate(s, value, at).length === 0) ? [] : [`${at}: matches no alternative`];
  }
  const errors: string[] = [];
  const actual = typeOf(value);
  if (schema.type) {
    const ok =
      schema.type === 'integer'
        ? Number.isInteger(value)
        : schema.type === actual || (schema.type === 'number' && actual === 'number');
    if (!ok) return [`${at}: expected ${schema.type}, got ${actual}`];
  }
  if (schema.enum && !schema.enum.includes(value)) errors.push(`${at}: ${JSON.stringify(value)} is not allowed`);
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) errors.push(`${at}: below ${schema.minimum}`);
    if (schema.maximum !== undefined && value > schema.maximum) errors.push(`${at}: above ${schema.maximum}`);
  }
  if (actual === 'object' && (schema.properties || schema.additionalProperties === false)) {
    const object = value as Record<string, unknown>;
    for (const key of schema.required ?? []) if (!(key in object)) errors.push(`${at}.${key}: required`);
    for (const [key, child] of Object.entries(object)) {
      const sub = schema.properties?.[key];
      if (sub) errors.push(...validate(sub, child, `${at}.${key}`));
      else if (schema.additionalProperties === false) errors.push(`${at}.${key}: not allowed`);
    }
  }
  if (actual === 'array' && schema.items) {
    (value as unknown[]).forEach((item, i) => {
      errors.push(...validate(schema.items as Schema, item, `${at}[${i}]`));
    });
  }
  return errors;
}

const nodeAt = (schema: Schema, dotted: string): Schema | undefined =>
  dotted.split('.').reduce<Schema | undefined>((node, key) => node?.properties?.[key], schema);

const require = createRequire(import.meta.url);
const REPOMIX_README = path.join(path.dirname(require.resolve('repomix')), '..', 'README.md');

let schema: Schema;
let generated: Schema;

beforeAll(async () => {
  repomix.setLogLevel(-1);
  schema = JSON.parse(fs.readFileSync(OUTPUT_FILE, 'utf8')) as Schema;
  generated = (await buildSchema()) as Schema;
});

describe('generated schema', () => {
  it('is up to date (run npm run schema)', () => {
    expect(fs.readFileSync(OUTPUT_FILE, 'utf8')).toBe(serialize(generated));
  });

  it('is deterministic', async () => {
    expect(serialize(await buildSchema())).toBe(serialize(generated));
  });

  it('allows comments and trailing commas, like the JSON5 parser Repomix uses', () => {
    expect(schema.allowComments).toBe(true);
    expect(schema.allowTrailingCommas).toBe(true);
  });

  it('keeps the upstream structure: same keys, same additionalProperties', () => {
    const upstream = JSON.parse(fs.readFileSync(UPSTREAM_FILE, 'utf8')) as Schema;
    expect(upstreamSettingPaths(schema)).toEqual(upstreamSettingPaths(upstream));
    const flags = (node: Schema, at: string, out: Record<string, unknown>) => {
      if ('additionalProperties' in node) out[at] = node.additionalProperties;
      for (const [k, child] of Object.entries(node.properties ?? {})) flags(child, `${at}.${k}`, out);
      if (node.items) flags(node.items, `${at}[]`, out);
      return out;
    };
    expect(flags(schema, '$', {})).toEqual(flags(upstream, '$', {}));
  });

  it('describes every property, and uses the catalog help for settings', () => {
    const walk = (node: Schema, at: string) => {
      for (const [k, child] of Object.entries(node.properties ?? {})) {
        expect(child.description, `${at}.${k}`).toMatch(/\S/);
        walk(child, `${at}.${k}`);
      }
      if (node.items?.properties) walk(node.items, `${at}[]`);
    };
    walk(schema, '$');
    for (const setting of SETTINGS) expect(nodeAt(schema, setting.path)?.description).toBe(setting.help);
  });

  it('carries the defaults Repomix applies', () => {
    expect(nodeAt(schema, 'output.style')?.default).toBe('xml');
    expect(nodeAt(schema, 'input.maxFileSize')?.default).toBe(REPOMIX_DEFAULTS.input.maxFileSize);
    expect(nodeAt(schema, 'output.git.includeLogsCount')?.default).toBe(50);
    expect(nodeAt(schema, 'ignore.customPatterns')?.default).toEqual([]);
    // No default where Repomix has none.
    expect(nodeAt(schema, 'output.tokenBudget')).not.toHaveProperty('default');
    expect(nodeAt(schema, 'output.splitOutput')).not.toHaveProperty('default');
    // Every default is itself valid.
    for (const setting of SETTINGS) {
      const node = nodeAt(schema, setting.path) as Schema;
      if ('default' in node) expect(validate(node, node.default), setting.path).toEqual([]);
    }
  });

  it('lists enum values with descriptions', () => {
    const encoding = nodeAt(schema, 'tokenCount.encoding');
    expect(encoding?.enum).toEqual([...TOKEN_ENCODINGS]);
    expect(encoding?.enumDescriptions).toHaveLength(TOKEN_ENCODINGS.length);
    for (const p of ['output.style', 'output.filePathStyle', 'tokenCount.encoding']) {
      const node = nodeAt(schema, p) as Schema;
      expect(node.enumDescriptions?.length, p).toBe(node.enum?.length);
      for (const text of node.enumDescriptions ?? []) expect(text).toMatch(/\S/);
    }
  });

  it('accepts the example configuration in Repomix README', () => {
    const readme = fs.readFileSync(REPOMIX_README, 'utf8');
    const section = readme.slice(readme.indexOf('### Example Configuration'));
    const block = /```json5\n([\s\S]*?)```/.exec(section)?.[1];
    expect(block).toBeDefined();
    const example = JSON5.parse(block as string);
    expect(example.output.git.includeLogsCount).toBe(50);
    expect(validate(schema, example)).toEqual([]);
  });

  it('accepts the config `repomix --init` writes and every config the defaults describe', async () => {
    const { defaultConfig } = await import('../../../node_modules/repomix/lib/config/configSchema.js');
    const init = { $schema: 'https://repomix.com/schemas/latest/schema.json', ...defaultConfig };
    expect(validate(schema, JSON.parse(JSON.stringify(init)))).toEqual([]);
    expect(validate(schema, JSON.parse(JSON.stringify(REPOMIX_DEFAULTS)))).toEqual([]);
    for (const encoding of TOKEN_ENCODINGS) expect(validate(schema, { tokenCount: { encoding } })).toEqual([]);
  });

  it('rejects what Repomix rejects', () => {
    expect(validate(schema, { output: { style: 'yaml' } })).not.toEqual([]);
    expect(validate(schema, { output: { splitOutput: 0 } })).not.toEqual([]);
    expect(validate(schema, { tokenCount: { encoding: 'gpt2' } })).not.toEqual([]);
    expect(validate(schema, { input: { processors: [{ pattern: '*.ipynb' }] } })).not.toEqual([]);
    for (const bad of [
      { output: { style: 'yaml' } },
      { output: { splitOutput: 0 } },
      { tokenCount: { encoding: 'gpt2' } },
    ]) {
      // oxlint-disable-next-line vitest/require-to-throw-message -- the message is Repomix's, not ours to pin
      expect(() => repomix.mergeConfigs(process.cwd(), bad as never, {})).toThrow();
    }
  });

  it('fails loudly when the catalog and the upstream schema disagree', async () => {
    const upstream = JSON.parse(fs.readFileSync(UPSTREAM_FILE, 'utf8')) as Schema;
    const output = upstream.properties?.output?.properties as Record<string, Schema>;
    output.newSetting = { type: 'boolean' };
    delete output.compress;
    await expect(buildSchema({ upstream })).rejects.toThrow(/output\.newSetting[\s\S]*output\.compress/);
  });
});
