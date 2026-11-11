// Tokens: per-file counts equal what Repomix's own `pack()` reports in `fileTokenCounts`, for every processing
// option and for detail levels; skipped files get the right state; the cache carries over to a new session.
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Session } from '../../../src/engine/session';
import type { RepomixConfig, TransformMeasure } from '../../../src/shared/model';
import { isSkippedState, KIND_FILE, T_EXACT, T_SKIP_BINARY, T_SKIP_SIZE } from '../../../src/shared/model';
import { buildWorker, EventLog, finalTokens, repomix, rulesOf, tempDir, writeTree } from './helpers';

const CODE = `// Leading comment
import { readFileSync } from 'node:fs';

/**
 * Doc comment for the function.
 */
export function load(path: string): string {
  // read the file

  const text = readFileSync(path, 'utf8'); // trailing comment


  return text.trim();
}

export class Store {
  private items = new Map<string, number>();

  add(key: string, value: number): void {
    /* block */ this.items.set(key, value);
  }
}
`;

const PY = `# comment
def greet(name):
    """Docstring."""

    # inner comment
    return f"hello {name}"


class A:
    def run(self):
        return 1
`;

const BASE64 = `const logo = "data:image/png;base64,${'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='.repeat(8)}";\nexport default logo;\n`;

const BASE_CONFIG: RepomixConfig = { input: { maxFileSize: 6000 }, security: { enableSecurityCheck: false } };

const VARIANTS: Record<string, RepomixConfig> = {
  plain: {},
  compress: { output: { compress: true } },
  removeComments: { output: { removeComments: true } },
  removeEmptyLines: { output: { removeEmptyLines: true } },
  showLineNumbers: { output: { showLineNumbers: true } },
  truncateBase64: { output: { truncateBase64: true } },
  levels: {
    output: {
      patterns: [
        { pattern: 'src/**', compress: true },
        { pattern: '**/*.md', directoryStructureOnly: true },
        { pattern: 'lib/**', compress: false },
      ],
      compress: true,
    },
  },
};

const withBase = (config: RepomixConfig): RepomixConfig => ({
  ...BASE_CONFIG,
  ...config,
  output: { ...config.output },
});

let root: string;
let outDir: string;
let workerUrl: URL;

beforeAll(async () => {
  workerUrl = await buildWorker();
  root = tempDir('rs-tokens');
  outDir = tempDir('rs-tokens-out');
  writeTree(root, {
    'src/store.ts': CODE,
    'src/app.py': PY,
    'src/logo.ts': BASE64,
    'lib/util.ts': CODE.replace(/Store/g, 'Util'),
    'lib/empty.ts': '',
    'README.md': '# Title\n\nSome text.\n\n\n\nMore text.\n',
    'docs/guide.md': '## Guide\n\n- one\n- two\n',
    'image.png': Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 13, 1, 2, 3]),
    'blob.xyz': Buffer.from([65, 66, 0, 0, 67, 68, 0, 1, 2]),
    'huge.txt': 'x'.repeat(10_000),
    'notes.txt': 'plain notes\n\nwith empty lines\n',
  });
});
afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(outDir, { recursive: true, force: true });
});

async function session(cacheFile?: string) {
  const log = new EventLog();
  const s = new Session(log.push, { workerUrl });
  await s.init({
    root,
    cacheFile,
    options: { maxFiles: 100_000, countExcluded: 'exact', verify: false, autoMeasureMaxFiles: 0 },
  });
  return { s, log };
}

async function packCounts(config: RepomixConfig, name: string) {
  const rx = await repomix();
  const merged = rx.mergeConfigs(root, config, { output: { filePath: path.join(outDir, `${name}.xml`) } });
  return rx.pack([root], merged);
}

describe('token counts equal pack().fileTokenCounts', () => {
  it.each(Object.keys(VARIANTS))('%s', { timeout: 120_000 }, async (name) => {
    const config = withBase(VARIANTS[name] ?? {});
    const { s, log } = await session();
    try {
      await s.configure({ rev: 1, config, rules: rulesOf(config) });
      const universe = log.events.find((e) => e.event === 'universe');
      if (universe?.event !== 'universe') throw new Error('no universe');
      const tokens = await finalTokens(log, 1);
      const result = await packCounts(config, name);
      const { paths, kinds } = universe.data;
      const counted = Object.keys(result.fileTokenCounts);
      expect(counted.length).toBeGreaterThan(0);
      for (const [file, expected] of Object.entries(result.fileTokenCounts)) {
        const i = paths.indexOf(file);
        expect(i, file).toBeGreaterThanOrEqual(0);
        expect(tokens.data.states[i], file).toBe(T_EXACT);
        expect(tokens.data.tokens[i], file).toBe(expected);
      }
      const skipped = new Map(result.skippedFiles.map((f) => [f.path, f.reason]));
      for (let i = 0; i < paths.length; i++) {
        if (kinds[i] !== KIND_FILE) continue;
        const file = paths[i] as string;
        if (skipped.has(file)) expect(isSkippedState(tokens.data.states[i] as number), file).toBe(true);
      }
      expect(skipped.get('image.png')).toBe('binary-extension');
      expect(skipped.get('blob.xyz')).toBe('binary-content');
      expect(skipped.get('huge.txt')).toBe('size-limit');
      const stateOf = (file: string) => tokens.data.states[paths.indexOf(file)];
      expect(stateOf('image.png')).toBe(T_SKIP_BINARY);
      expect(stateOf('blob.xyz')).toBe(T_SKIP_BINARY);
      expect(stateOf('huge.txt')).toBe(T_SKIP_SIZE);
      if (name === 'levels') {
        // Tree-only files count 0 and are not in Repomix's per-file counts.
        expect(tokens.data.tokens[paths.indexOf('README.md')]).toBe(0);
        expect(result.fileTokenCounts['README.md']).toBeUndefined();
      }
    } finally {
      await s.dispose();
    }
  });
});

describe('measure', () => {
  it('reports off/on totals that match a pack with the option on', { timeout: 120_000 }, async () => {
    const config = withBase({});
    const { s, log } = await session();
    try {
      await s.configure({ rev: 1, config, rules: [] });
      const tokens = await finalTokens(log, 1);
      s.measure({ transform: 'removeComments' });
      const done = (await log.waitFor((e) => e.event === 'transform' && e.data.state === 'done')) as {
        data: TransformMeasure;
      };
      const on = await packCounts(withBase({ output: { removeComments: true } }), 'measure-on');
      const onTotal = Object.values(on.fileTokenCounts).reduce((a, b) => a + b, 0);
      let offTotal = 0;
      tokens.data.tokens.forEach((t, i) => {
        if (tokens.data.states[i] === T_EXACT) offTotal += t;
      });
      expect(done.data.onTokens).toBe(onTotal);
      expect(done.data.offTokens).toBe(offTotal);
      expect(done.data.files).toBeGreaterThan(0);
      expect(done.data.top[0]?.off).toBeGreaterThan(done.data.top[0]?.on ?? 0);
    } finally {
      await s.dispose();
    }
  });
});

describe('token cache', () => {
  it('is reused by a second session without tokenizing again', { timeout: 120_000 }, async () => {
    const cacheFile = path.join(outDir, 'cache', 'tokens.json');
    const config = withBase({});
    const first = await session(cacheFile);
    await first.s.configure({ rev: 1, config, rules: [] });
    const t1 = await finalTokens(first.log, 1);
    expect(first.s.filesCounted).toBeGreaterThan(0);
    await first.s.dispose();
    expect(JSON.parse(fs.readFileSync(cacheFile, 'utf8')).version).toBe(1);

    const second = await session(cacheFile);
    try {
      await second.s.configure({ rev: 1, config, rules: [] });
      const t2 = await finalTokens(second.log, 1);
      expect(second.s.filesCounted).toBe(0);
      expect([...t2.data.tokens]).toEqual([...t1.data.tokens]);
      expect([...t2.data.states]).toEqual([...t1.data.states]);
    } finally {
      await second.s.dispose();
    }
  });

  it('starts empty from a corrupt cache file', { timeout: 60_000 }, async () => {
    const cacheFile = path.join(outDir, 'corrupt.json');
    fs.writeFileSync(cacheFile, '{"version":1,"entries":[[');
    const { s, log } = await session(cacheFile);
    try {
      await s.configure({ rev: 1, config: withBase({}), rules: [] });
      await finalTokens(log, 1);
      expect(s.filesCounted).toBeGreaterThan(0);
    } finally {
      await s.dispose();
    }
    expect(JSON.parse(fs.readFileSync(cacheFile, 'utf8')).entries.length).toBeGreaterThan(0);
  });
});
