// Integration tests (@vscode/test-cli). Run `node esbuild.mjs --only=host` first, then `xvfb-run -a npx vscode-test`.
// Each configuration opens a fresh fixture workspace in its own VS Code instance. Fixtures, compiled tests and
// profiles live under REPOMIX_STUDIO_TEST_DIR (default: <tmp>/repomix-studio-test), never in the repository.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { defineConfig } from '@vscode/test-cli';
import { buildSync } from 'esbuild';

const base = path.resolve(process.env.REPOMIX_STUDIO_TEST_DIR ?? path.join(tmpdir(), 'repomix-studio-test'));
const out = path.join(base, 'out');
const workspaces = path.join(base, 'workspaces');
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

const single = writeTree(path.join(workspaces, 'single'), {
  ...sources,
  'repomix.config.json':
    '{\n  // Files to pack\n  "include": ["src/**", "README.md"],\n  "output": {\n    "style": "xml" // keep XML\n  }\n}\n',
  'scripted/repomix.config.ts': 'export default { include: ["x"] };\n',
  'scripted/x': 'x\n',
});

const noConfig = writeTree(path.join(workspaces, 'no-config'), sources);

const multiA = writeTree(path.join(workspaces, 'multi', 'alpha'), sources);
const multiB = writeTree(path.join(workspaces, 'multi', 'beta'), {
  ...sources,
  'packages/api/repomix.config.json': '{}\n',
  'node_modules/dep/repomix.config.json': '{}\n',
});
const multiWorkspace = path.join(workspaces, 'multi', 'multi.code-workspace');
writeFileSync(multiWorkspace, JSON.stringify({ folders: [{ path: multiA }, { path: multiB }] }, null, 2));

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
const config = (label, files, workspaceFolder) => ({
  label,
  version: '1.146.0',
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

export default defineConfig([
  config('single', 'single.test.js', single),
  config('noConfig', 'noConfig.test.js', noConfig),
  config('multiRoot', 'multiRoot.test.js', multiWorkspace),
  config('noFolder', 'noFolder.test.js'),
]);
