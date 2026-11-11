// Launches the real VS Code (downloaded by @vscode/test-electron) with this extension under a virtual display,
// runs the steps in vscodeRunner.cjs and captures screenshots of the whole window with ImageMagick's `import`.
//
//   xvfb-run -a -s "-screen 0 1600x1000x24" node test/ui/vscode-shots.mjs --workspace=<folder> --out=<dir> [--theme="Default Light Modern"] [--steps=a,b]
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { runTests } = require('@vscode/test-electron');

const arg = (name, fallback) =>
  process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../..');
const workspace = path.resolve(arg('workspace', repo));
const out = path.resolve(arg('out', path.join(here, 'shots-vscode')));
const profile = path.resolve(arg('profile', path.join(out, '.profile')));
const theme = arg('theme', 'Default Dark Modern');

await rm(profile, { recursive: true, force: true });
await mkdir(path.join(profile, 'User', 'globalStorage'), { recursive: true });
await mkdir(out, { recursive: true });
await writeFile(
  path.join(profile, 'User', 'settings.json'),
  JSON.stringify(
    {
      'workbench.colorTheme': theme,
      'workbench.startupEditor': 'none',
      'workbench.secondarySideBar.defaultVisibility': 'hidden',
      'workbench.tips.enabled': false,
      'telemetry.telemetryLevel': 'off',
      'update.mode': 'none',
      'extensions.autoUpdate': false,
      'security.workspace.trust.enabled': false,
      'chat.commandCenter.enabled': false,
      'window.commandCenter': false,
      'workbench.layoutControl.enabled': false,
      'git.enabled': false,
      ...JSON.parse(arg('settings', '{}')),
    },
    null,
    2,
  ),
);
await writeFile(
  path.join(profile, 'User', 'globalStorage', 'storage.json'),
  JSON.stringify({
    windowsState: { lastActiveWindow: { uiState: { mode: 1, x: 0, y: 0, width: 1600, height: 1000 } } },
  }),
);

const code = await runTests({
  vscodeExecutablePath: path.join(repo, '.vscode-test/vscode-linux-x64-1.146.0/code'),
  extensionDevelopmentPath: repo,
  extensionTestsPath: path.join(here, 'vscodeRunner.cjs'),
  launchArgs: [workspace, '--no-sandbox', '--disable-gpu', '--disable-extensions', '--user-data-dir', profile],
  extensionTestsEnv: { RS_SHOTS_OUT: out, RS_SHOTS_STEPS: arg('steps', 'sidebar,editor') },
});
process.exit(code);
