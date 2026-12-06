// Generates schemas/repomix-config.schema.json, the schema VS Code uses for repomix.config.json(c).
//
// Structure (types, enums, constraints, additionalProperties) comes from Repomix's own published schema for the
// bundled version, kept in schemas/upstream/. Texts, defaults and enum descriptions come from the settings catalog
// (src/shared/catalog.ts) and REPOMIX_DEFAULTS (src/shared/model.ts), which are bundled in memory with esbuild so
// this runs with plain `node`. The script never touches the network and fails when the catalog and the upstream
// schema disagree about which settings exist.
//
//   node scripts/gen-schema.mjs           write the schema
//   node scripts/gen-schema.mjs --check   exit 1 when the file on disk is out of date
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const UPSTREAM_VERSION = '1.19.0';
export const UPSTREAM_FILE = path.join(REPO, 'schemas/upstream', `schema-${UPSTREAM_VERSION}.json`);
export const OUTPUT_FILE = path.join(REPO, 'schemas/repomix-config.schema.json');

/** Texts for nodes the catalog does not describe: containers, `$schema`, and the fields of array items. */
const EXTRA = {
  $schema: {
    help: 'URL of the JSON schema for this file. Editors use it for completion and validation; Repomix ignores it.',
  },
  input: { help: 'How files are read before they are packed.' },
  output: { help: 'What the packed output contains, how it is formatted and where it is written.' },
  'output.git': { help: 'Git-based file order and the optional diff and commit log sections.' },
  ignore: { help: 'Which ignore sources apply, plus your own ignore patterns.' },
  security: { help: 'The secret scan that runs before packing.' },
  tokenCount: { help: 'How tokens are counted.' },
  'input.processors[]': { help: 'One file processor: a glob and the command that turns matching files into text.' },
  'input.processors[].pattern': {
    help: 'Glob pattern (minimatch, dotfiles included) of the files this processor handles. The first matching processor wins.',
  },
  'input.processors[].command': {
    help: 'Shell command whose standard output replaces the file content. It must contain {file}, which stands for a temporary copy of the file.',
  },
  'input.processors[].timeout': { help: 'Time limit for the command, in milliseconds.', default: 60_000 },
  'input.processors[].onError': {
    help: 'What happens when the command fails or times out.',
    default: 'fail',
    enumDescriptions: {
      fail: 'Stop the pack with an error.',
      skip: 'Pack the original file content instead.',
    },
  },
  'output.patterns[]': { help: 'One detail-level line: a glob and how much of the matching files to pack.' },
  'output.patterns[].pattern': {
    help: 'Glob pattern (minimatch, dotfiles included) of the files this line applies to. The first matching line wins.',
  },
  'output.patterns[].compress': { help: 'Pack matching files compressed: signatures and types, no function bodies.' },
  'output.patterns[].directoryStructureOnly': {
    help: 'List matching files in the directory tree without their content. Takes precedence over compress.',
  },
};

/** Bundles a TypeScript module from src/ in memory and imports it. */
async function importTs(relative) {
  const result = await esbuild.build({
    entryPoints: [path.join(REPO, relative)],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'neutral',
    target: 'es2022',
    logLevel: 'silent',
  });
  const code = result.outputFiles[0].text;
  return import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
}

/** @param {string} a @param {string} b */
const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

const isContainer = (node) => node?.type === 'object' && node.properties !== undefined;

/** Dotted paths of every setting in the upstream schema: properties that are not plain containers. */
export function upstreamSettingPaths(schema) {
  const out = [];
  const walk = (node, prefix) => {
    for (const [key, child] of Object.entries(node.properties ?? {})) {
      const p = prefix ? `${prefix}.${key}` : key;
      if (p === '$schema') continue;
      if (isContainer(child)) walk(child, p);
      else out.push(p);
    }
  };
  walk(schema, '');
  return out;
}

const getAt = (object, dotted) => dotted.split('.').reduce((o, k) => (o == null ? undefined : o[k]), object);

const markdownFor = (setting) => {
  const lines = [setting.help];
  const facts = [];
  if (setting.cli) facts.push(`CLI: \`${setting.cli}\``);
  if (setting.since) facts.push(`Since Repomix ${setting.since}`);
  if (facts.length) lines.push(facts.join('. '));
  if (setting.docs) lines.push(`[Documentation](${setting.docs})`);
  return lines.join('\n\n');
};

/**
 * Builds the schema object. Throws when the catalog and the upstream schema disagree.
 * `upstream` replaces the copy in schemas/upstream/ (tests use it to check the failure path).
 */
export async function buildSchema({ upstream = JSON.parse(readFileSync(UPSTREAM_FILE, 'utf8')) } = {}) {
  const [{ SETTINGS }, { REPOMIX_DEFAULTS, TOKEN_ENCODINGS }] = await Promise.all([
    importTs('src/shared/catalog.ts'),
    importTs('src/shared/model.ts'),
  ]);

  const upstreamPaths = upstreamSettingPaths(upstream);
  const catalogPaths = SETTINGS.map((s) => s.path);
  const missing = upstreamPaths.filter((p) => !catalogPaths.includes(p));
  const unknown = catalogPaths.filter((p) => !upstreamPaths.includes(p));
  const problems = [];
  if (missing.length) problems.push(`settings in the upstream schema but not in the catalog: ${missing.join(', ')}`);
  if (unknown.length) problems.push(`settings in the catalog but not in the upstream schema: ${unknown.join(', ')}`);

  const bySetting = new Map(SETTINGS.map((s) => [s.path, s]));
  const schema = structuredClone(upstream);

  const describe = (node, help, markdown) => {
    node.description = help;
    if (markdown && markdown !== help) node.markdownDescription = markdown;
  };

  const decorate = (node, dotted) => {
    const setting = bySetting.get(dotted);
    const extra = EXTRA[dotted];
    if (setting) {
      describe(node, setting.help, markdownFor(setting));
      const fallback = getAt(REPOMIX_DEFAULTS, dotted);
      if (fallback !== undefined) node.default = structuredClone(fallback);
      if (dotted === 'tokenCount.encoding') {
        if (node.type !== 'string') problems.push('tokenCount.encoding is no longer a string upstream');
        node.enum = [...TOKEN_ENCODINGS];
      }
      if (setting.options) {
        const values = setting.options.map((o) => o.value);
        if (!node.enum) problems.push(`${dotted}: the catalog lists options but the upstream schema has no enum`);
        else if (JSON.stringify([...node.enum].sort(byText)) !== JSON.stringify([...values].sort(byText))) {
          problems.push(`${dotted}: catalog options ${values.join('|')} differ from enum ${node.enum.join('|')}`);
        }
        const byValue = new Map(setting.options.map((o) => [o.value, o]));
        node.enumDescriptions = (node.enum ?? []).map((v) => {
          const o = byValue.get(v);
          return o ? (o.help ?? o.label) : '';
        });
      } else if (node.enum && !extra?.enumDescriptions) {
        problems.push(`${dotted}: the upstream schema has an enum but the catalog lists no options`);
      }
    } else if (extra) {
      describe(node, extra.help);
      if (extra.default !== undefined) node.default = extra.default;
      if (extra.enumDescriptions) {
        node.enumDescriptions = (node.enum ?? []).map((v) => {
          const text = extra.enumDescriptions[v];
          if (text === undefined) problems.push(`${dotted}: no description for enum value ${v}`);
          return text ?? '';
        });
      }
    } else if (dotted !== '') {
      problems.push(`${dotted}: no description (neither in the catalog nor in gen-schema.mjs)`);
    }

    for (const [key, child] of Object.entries(node.properties ?? {})) {
      decorate(child, dotted ? `${dotted}.${key}` : key);
    }
    if (node.type === 'array' && isContainer(node.items)) decorate(node.items, `${dotted}[]`);
  };
  decorate(schema, '');

  if (problems.length) {
    throw new Error(
      `gen-schema: the catalog and Repomix ${UPSTREAM_VERSION}'s schema disagree:\n  ${problems.join('\n  ')}`,
    );
  }

  // Repomix parses every JSON flavour with JSON5, so comments and trailing commas are fine in the file.
  const { $schema: draft, title, description, ...rest } = schema;
  return {
    $schema: draft,
    $comment: `Generated by scripts/gen-schema.mjs from Repomix ${UPSTREAM_VERSION}'s schema and the Repomix Studio settings catalog. Do not edit by hand.`,
    title,
    description: `${description}. Repomix reads the file as JSON5: comments and trailing commas are allowed.`,
    allowComments: true,
    allowTrailingCommas: true,
    ...rest,
  };
}

export const serialize = (schema) => `${JSON.stringify(schema, null, 2)}\n`;

async function main() {
  const text = serialize(await buildSchema());
  if (process.argv.includes('--check')) {
    let current = '';
    try {
      current = readFileSync(OUTPUT_FILE, 'utf8');
    } catch {}
    if (current !== text) {
      console.error(`${path.relative(REPO, OUTPUT_FILE)} is out of date. Run: npm run schema`);
      process.exit(1);
    }
    console.log(`${path.relative(REPO, OUTPUT_FILE)} is up to date`);
    return;
  }
  writeFileSync(OUTPUT_FILE, text);
  console.log(`wrote ${path.relative(REPO, OUTPUT_FILE)}`);
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
