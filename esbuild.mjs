// Build script. Three bundles ship in the extension:
//   dist/extension.mjs      extension host (ESM, imports `vscode`; VS Code 1.100+ loads an .mjs main with import())
//   dist/engine.mjs         forked child process that drives Repomix (ESM, `repomix` stays external)
//   dist/metricsWorker.mjs  worker thread inside the engine (reads, processes and tokenizes files)
//   dist/webview.js + .css  the UI shared by the sidebar view and the Scope Editor tab
// `--harness` additionally builds dist-harness/, a browser page that runs the UI against a mock host.
import { cp, mkdir, rm } from 'node:fs/promises';
import * as esbuild from 'esbuild';

const production = process.argv.includes('--production');
const watch = process.argv.includes('--watch');
const harness = process.argv.includes('--harness');
const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
// `--only=engine` (or host, webview; comma-separated) rebuilds just those bundles and leaves the rest of dist/ alone.
const only = arg('only')?.split(',');
// `--outdir=<dir>` redirects the harness build, so several harness builds can coexist.
const harnessOut = arg('outdir') ?? 'dist-harness';

const common = {
  bundle: true,
  minify: production,
  sourcemap: !production,
  sourcesContent: false,
  legalComments: 'none',
  logLevel: 'info',
  define: { __DEV__: JSON.stringify(!production) },
};

const host = {
  ...common,
  entryPoints: ['src/host/extension.ts'],
  outfile: 'dist/extension.mjs',
  platform: 'node',
  format: 'esm',
  target: 'node22',
  external: ['vscode'],
};

const engine = {
  ...common,
  entryPoints: { engine: 'src/engine/main.ts', metricsWorker: 'src/engine/metricsWorker.ts' },
  outdir: 'dist',
  outExtension: { '.js': '.mjs' },
  platform: 'node',
  format: 'esm',
  target: 'node22',
  // Repomix (and everything it depends on) is loaded from node_modules at runtime, exactly as published.
  external: ['repomix'],
};

const webview = {
  ...common,
  entryPoints: { webview: 'src/webview/main.tsx' },
  outdir: 'dist',
  platform: 'browser',
  format: 'iife',
  target: 'es2022',
  jsx: 'automatic',
  jsxImportSource: 'preact',
};

const harnessBuild = {
  ...common,
  minify: false,
  sourcemap: true,
  entryPoints: { webview: 'src/webview/main.tsx', harness: 'src/webview/harness/harness.ts' },
  outdir: harnessOut,
  platform: 'browser',
  format: 'iife',
  target: 'es2022',
  jsx: 'automatic',
  jsxImportSource: 'preact',
};

async function copyStatic(outdir) {
  await mkdir(outdir, { recursive: true });
  await cp('node_modules/@vscode/codicons/dist/codicon.css', `${outdir}/codicon.css`);
  await cp('node_modules/@vscode/codicons/dist/codicon.ttf', `${outdir}/codicon.ttf`);
}

async function main() {
  if (harness) {
    await rm(harnessOut, { recursive: true, force: true });
    await copyStatic(harnessOut);
    await cp('src/webview/harness/index.html', `${harnessOut}/index.html`);
    await cp('src/webview/harness/themes', `${harnessOut}/themes`, { recursive: true });
    await esbuild.build(harnessBuild);
    return;
  }
  if (!watch && !only) await rm('dist', { recursive: true, force: true });
  await copyStatic('dist');
  const all = { host, engine, webview };
  const configs = only ? only.map((name) => all[name]).filter(Boolean) : Object.values(all);
  if (watch) {
    const contexts = await Promise.all(configs.map((c) => esbuild.context(c)));
    await Promise.all(contexts.map((c) => c.watch()));
    console.log('[watch] build finished, watching for changes...');
  } else {
    await Promise.all(configs.map((c) => esbuild.build(c)));
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
