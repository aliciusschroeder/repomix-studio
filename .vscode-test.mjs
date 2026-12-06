// Integration tests (@vscode/test-cli). Run `node esbuild.mjs --only=host` first, then `xvfb-run -a npx vscode-test`.
// Every scenario runs twice: on the minimum VS Code version from `engines.vscode` and on `stable`. Run one with
// `npx vscode-test --label single@stable`. Each configuration opens a fresh fixture workspace in its own VS Code
// instance. Fixtures, compiled tests and profiles live under REPOMIX_STUDIO_TEST_DIR (default:
// <tmp>/repomix-studio-test), never in the repository.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { defineConfig } from '@vscode/test-cli';
import { buildSync } from 'esbuild';

// The minimum comes from the manifest, so raising `engines.vscode` raises the tested version with it.
const { engines } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
const minimum = engines.vscode.replace(/^\D+/, ''); // '^1.105.0' -> '1.105.0'

const base = path.resolve(process.env.REPOMIX_STUDIO_TEST_DIR ?? path.join(tmpdir(), 'repomix-studio-test'));
const out = path.join(base, 'out');
rmSync(base, { recursive: true, force: true });

/** Writes a tree of files given as { 'relative/path': 'content' }. */
function writeTree(root, files) {
  for (const [file, content] of Object.entries(files)) {
    const target = path.join(root, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
  return root;
}

const sources = {
  'README.md': '# Fixture\n',
  'src/a.ts': 'export const a = 1;\n',
  'src/b.ts': 'export const b = 2;\n',
};

/** Writes the fixture workspaces for one VS Code version. Tests edit them, so every version gets its own copy. */
function fixtures(version) {
  const root = path.join(base, 'workspaces', version);
  const single = writeTree(path.join(root, 'single'), {
    ...sources,
    'repomix.config.json':
      '{\n  // Files to pack\n  "include": ["src/**", "README.md"],\n  "output": {\n    "style": "xml" // keep XML\n  }\n}\n',
    'scripted/repomix.config.ts': 'export default { include: ["x"] };\n',
    'scripted/x': 'x\n',
  });
  const noConfig = writeTree(path.join(root, 'no-config'), sources);
  const multiA = writeTree(path.join(root, 'multi', 'alpha'), sources);
  const multiB = writeTree(path.join(root, 'multi', 'beta'), {
    ...sources,
    'packages/api/repomix.config.json': '{}\n',
    'node_modules/dep/repomix.config.json': '{}\n',
  });
  const multiRoot = path.join(root, 'multi', 'multi.code-workspace');
  writeFileSync(multiRoot, JSON.stringify({ folders: [{ path: multiA }, { path: multiB }] }, null, 2));
  return { single, noConfig, multiRoot };
}

buildSync({
  entryPoints: ['test/integration/*.test.ts'],
  outdir: out,
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  sourcemap: 'inline',
  external: ['vscode', 'mocha'],
  logLevel: 'warning',
});

// Short profile folder names: VS Code puts an IPC socket in the profile, and socket paths are limited to 107 bytes.
let profiles = 0;
const config = (label, files, workspaceFolder, version) => ({
  label: `${label}@${version}`,
  version,
  files: path.join(out, files),
  ...(workspaceFolder ? { workspaceFolder } : {}),
  launchArgs: [
    '--no-sandbox',
    '--disable-gpu',
    '--disable-extensions',
    `--user-data-dir=${path.join(base, `p${++profiles}`)}`,
  ],
  mocha: { ui: 'tdd', timeout: 30_000 },
});

const scenarios = [
  ['single', 'single.test.js'],
  ['noConfig', 'noConfig.test.js'],
  ['multiRoot', 'multiRoot.test.js'],
  ['noFolder', 'noFolder.test.js'],
];

export default defineConfig(
  [minimum, 'stable'].flatMap((version) => {
    const workspaces = fixtures(version);
    return scenarios.map(([label, files]) => config(label, files, workspaces[label], version));
  }),
);
