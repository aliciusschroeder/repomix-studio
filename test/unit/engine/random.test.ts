// Randomized differential test: random trees with random ignore files, random configs; the composed scope must
// equal Repomix's own `searchFiles` every time. Configs that share bulk inputs reuse one scan, which also checks
// that pattern edits are served correctly from cached sets.
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { bulkKey } from '../../../src/engine/universe';
import type { RepomixConfig } from '../../../src/shared/model';
import { evaluate, inScopeFiles, type Pipeline, pipeline, prng, realFiles, repomix, tempDir } from './helpers';

const BASE_SEED = Number(process.env.RS_SEED ?? 20261111);
const TREES = Number(process.env.RS_TREES ?? 30);
const CONFIGS_PER_TREE = 11;

const DIRS = [
  'src',
  'lib',
  'a',
  'b',
  'docs',
  'test',
  'build',
  'dist',
  'node_modules',
  'tmp',
  'x y',
  '(g)',
  '[id]',
  '.hidden',
  'sub',
  'logs',
];
const FILES = [
  'index.ts',
  'a.js',
  'b.md',
  'c.log',
  'd.test.ts',
  'e.json',
  'f.txt',
  '.env',
  'g.tmp',
  'h.bak',
  'README.md',
  'x.gen.ts',
  'page.tsx',
];
const IGNORE_FILES = ['.gitignore', '.ignore', '.repomixignore'];

type Rnd = () => number;
const pick = <T>(rnd: Rnd, items: readonly T[]): T => items[Math.floor(rnd() * items.length)] as T;

function ignoreRule(rnd: Rnd, dirs: string[]): string {
  const dir = pick(rnd, DIRS);
  const file = pick(rnd, FILES);
  const ext = file.includes('.') ? file.slice(file.lastIndexOf('.') + 1) : 'ts';
  const deep = pick(rnd, dirs.filter(Boolean).concat(['src']));
  const forms = [
    () => file,
    () => `*.${ext}`,
    () => `${dir}/`,
    () => `/${dir}`,
    () => `**/${dir}`,
    () => `${dir}/*`,
    () => `!${file}`,
    () => `!*.${ext}`,
    () => `${deep}/**`,
    () => `!${deep}/`,
    () => `/${deep}/${file}`,
    () => `${dir}/${file}`,
    () => `!/${deep}/${file}`,
  ];
  return pick(rnd, forms)();
}

interface Case {
  spec: Record<string, string | { link: string }>;
}

function randomTree(rnd: Rnd): Case {
  const spec: Case['spec'] = {};
  const dirs = [''];
  const dirCount = 6 + Math.floor(rnd() * 14);
  for (let i = 0; i < dirCount; i++) {
    const parent = pick(rnd, dirs);
    if (parent.split('/').length >= 4) continue;
    const d = parent ? `${parent}/${pick(rnd, DIRS)}` : pick(rnd, DIRS);
    if (!dirs.includes(d)) dirs.push(d);
  }
  const fileCount = 120 + Math.floor(rnd() * 200);
  for (let i = 0; i < fileCount; i++) {
    const d = pick(rnd, dirs);
    const name = rnd() < 0.7 ? pick(rnd, FILES) : `${i}-${pick(rnd, FILES)}`;
    spec[d ? `${d}/${name}` : name] = `content ${i}\n`;
  }
  const ignoreFileCount = 1 + Math.floor(rnd() * 5);
  for (let i = 0; i < ignoreFileCount; i++) {
    const d = pick(rnd, dirs);
    const lines = Array.from({ length: 1 + Math.floor(rnd() * 5) }, () => ignoreRule(rnd, dirs));
    spec[d ? `${d}/${pick(rnd, IGNORE_FILES)}` : pick(rnd, IGNORE_FILES)] = `${lines.join('\n')}\n`;
  }
  if (rnd() < 0.5) {
    spec['.git/HEAD'] = 'ref: refs/heads/main\n';
    const lines = Array.from({ length: 1 + Math.floor(rnd() * 3) }, () => ignoreRule(rnd, dirs));
    spec['.git/info/exclude'] = `${lines.join('\n')}\n`;
  }
  if (rnd() < 0.4) spec[`${pick(rnd, dirs) || 'src'}/link`] = { link: '..' };
  if (rnd() < 0.4) spec['file-link.ts'] = { link: 'index.ts' };
  return { spec };
}

const INCLUDE_POOL = [
  'src/**',
  '**/*.ts',
  '**/*.md',
  '*.json',
  'docs',
  '{src,lib}/**/*.{ts,js}',
  '!**/*.test.ts',
  '!src/**',
  '(g)/**',
  '[id]/**',
  '**/sub/**',
  'a/b/**',
  '!**/*.md',
  'lib/',
];
const IGNORE_POOL = [
  'docs',
  '*.log',
  '**/*.log',
  '**/tmp',
  'src/',
  '**/*.json',
  'lib/**',
  '**/.gitignore',
  '.repomixignore',
  '!src/index.ts',
  'a/*',
  '**/(g)/**',
  '**/x y',
  'b/**/*.ts',
];

function randomConfig(rnd: Rnd): RepomixConfig {
  const config: RepomixConfig = {};
  if (rnd() < 0.5) config.include = Array.from({ length: 1 + Math.floor(rnd() * 3) }, () => pick(rnd, INCLUDE_POOL));
  const ignore: NonNullable<RepomixConfig['ignore']> = {};
  if (rnd() < 0.6)
    ignore.customPatterns = Array.from({ length: 1 + Math.floor(rnd() * 3) }, () => pick(rnd, IGNORE_POOL));
  if (rnd() < 0.2) ignore.useGitignore = false;
  if (rnd() < 0.2) ignore.useDotIgnore = false;
  if (rnd() < 0.2) ignore.useDefaultPatterns = false;
  config.ignore = ignore;
  if (rnd() < 0.15) config.output = { filePath: 'src/pack.xml', ...(rnd() < 0.5 ? { splitOutput: 1000 } : {}) };
  return config;
}

function writeCase(root: string, c: Case): void {
  for (const [rel, value] of Object.entries(c.spec)) {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    if (typeof value === 'object') {
      if (!fs.existsSync(abs)) fs.symlinkSync(value.link, abs);
    } else if (!fs.existsSync(abs) || fs.statSync(abs).isFile()) {
      fs.writeFileSync(abs, value);
    }
  }
}

const roots: string[] = [];
afterAll(() => {
  // RS_KEEP=1 keeps the generated trees for inspection.
  if (process.env.RS_KEEP) return;
  for (const r of roots) fs.rmSync(r, { recursive: true, force: true });
});

describe('randomized differential test against searchFiles', () => {
  it(`agrees on ${TREES * CONFIGS_PER_TREE} random cases (seed ${BASE_SEED})`, { timeout: 600_000 }, async () => {
    const rx = await repomix();
    let cases = 0;
    for (let t = 0; t < TREES; t++) {
      const seed = BASE_SEED + t;
      const rnd = prng(seed);
      const tree = randomTree(rnd);
      const root = tempDir(`rs-random-${seed}`);
      roots.push(root);
      writeCase(root, tree);
      const configs = Array.from({ length: CONFIGS_PER_TREE }, () => randomConfig(rnd));
      const pipelines = new Map<string, Pipeline>();
      for (const [k, config] of configs.entries()) {
        const key = bulkKey(rx.mergeConfigs(root, config, {}));
        let p = pipelines.get(key);
        if (!p) {
          p = await pipeline(root, config);
          pipelines.set(key, p);
        }
        const ev = await evaluate(p, config);
        const ours = inScopeFiles(p.universe, ev.flags);
        const real = await realFiles(rx, root, config);
        if (JSON.stringify(ours) !== JSON.stringify(real)) {
          const missing = real.filter((f) => !ours.includes(f));
          const extra = ours.filter((f) => !real.includes(f));
          const repro = { seed, configIndex: k, config, missing, extra, root };
          expect.fail(
            `Mismatch. Reproduce with RS_SEED=${seed} RS_TREES=1 RS_KEEP=1 (config ${k}):\n${JSON.stringify(repro, null, 2)}`,
          );
        }
        cases++;
      }
    }
    expect(cases).toBe(TREES * CONFIGS_PER_TREE);
  });
});
