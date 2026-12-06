// Smoke test of a packaged VSIX in a real VS Code: installs the VSIX into a fresh extensions folder, starts
// VS Code with it (no --extensionDevelopmentPath), and drives the UI over the Chrome DevTools Protocol.
// Checks: the activity bar entry exists, the view shows a token total and a file count, the engine runs from the
// installed extension, and Pack writes the output file. Saves a screenshot of the window.
//
//   xvfb-run -a -s "-screen 0 1600x1000x24" node scripts/smoke-vscode.mjs <file.vsix> --workspace=<folder>
//       [--vscode=<version|stable|insiders>] [--code=<VS Code executable>] [--profile=<short dir>]
//       [--shot=<file.png>] [--port=9333]
//
// VS Code comes from `.vscode-test/` (downloaded on first use, `stable` by default) unless `--code` names an
// executable.
// The workspace is copied first, so the original stays untouched. `--profile` must be a short path: VS Code puts
// an IPC socket inside the user data folder, and socket paths are limited to 107 characters.
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { downloadAndUnzipVSCode, resolveCliPathFromVSCodeExecutablePath } from '@vscode/test-electron';
import { chromium } from 'playwright-core';

// The id VS Code gives the installed extension: <publisher>.<name> from the manifest.
const MANIFEST = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const EXTENSION_ID = `${MANIFEST.publisher}.${MANIFEST.name}`.toLowerCase();

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..');
const arg = (name, fallback) =>
  process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const vsix = process.argv.slice(2).find((a) => !a.startsWith('--'));
const workspaceSource = arg('workspace');
if (!vsix || !workspaceSource) {
  console.error('usage: node scripts/smoke-vscode.mjs <file.vsix> --workspace=<folder> [--code=..] [--profile=..]');
  process.exit(2);
}
const executable = arg('code')
  ? path.resolve(arg('code'))
  : await downloadAndUnzipVSCode({ version: arg('vscode', 'stable'), cachePath: path.join(repo, '.vscode-test') });
const profileRoot = path.resolve(arg('profile', path.join(os.tmpdir(), 'rs-smoke')));
const port = Number(arg('port', '9333'));
// The profile folder is the user data folder; the extensions folder and the workspace copy sit next to it.
const userData = profileRoot;
const extensionsDir = `${profileRoot}-ext`;
const workspace = `${profileRoot}-ws`;
const shot = path.resolve(arg('shot', `${profileRoot}-installed.png`));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const failures = [];
const check = (condition, message) => {
  console.log(`${condition ? 'ok  ' : 'FAIL'}  ${message}`);
  if (!condition) failures.push(message);
  return Boolean(condition);
};

async function until(fn, timeoutMs, what) {
  const start = Date.now();
  for (;;) {
    const value = await fn().catch(() => undefined);
    if (value) return value;
    if (Date.now() - start > timeoutMs) throw new Error(`timed out after ${timeoutMs} ms waiting for ${what}`);
    await sleep(300);
  }
}

// VS Code's main socket is <user data>/<major.minor>-main.sock.
if (`${userData}/1.999-main.sock`.length > 107) {
  console.error(`--profile is too long for VS Code's IPC socket: ${userData}`);
  process.exit(2);
}

// ── Fresh profile, extensions folder and workspace copy ──
for (const dir of [userData, extensionsDir, workspace]) fs.rmSync(dir, { recursive: true, force: true });
fs.mkdirSync(path.join(userData, 'User', 'globalStorage'), { recursive: true });
fs.mkdirSync(extensionsDir, { recursive: true });
fs.cpSync(path.resolve(workspaceSource), workspace, { recursive: true, verbatimSymlinks: true });
const settings = {
  'workbench.colorTheme': 'Default Dark Modern',
  'workbench.startupEditor': 'none',
  'workbench.secondarySideBar.defaultVisibility': 'hidden',
  'workbench.tips.enabled': false,
  'telemetry.telemetryLevel': 'off',
  'update.mode': 'none',
  'extensions.autoUpdate': false,
  'extensions.autoCheckUpdates': false,
  'security.workspace.trust.enabled': false,
  'chat.commandCenter.enabled': false,
  'window.commandCenter': false,
  'workbench.layoutControl.enabled': false,
  'git.enabled': false,
  'extensions.ignoreRecommendations': true,
};
fs.writeFileSync(path.join(userData, 'User', 'settings.json'), JSON.stringify(settings, null, 2));
fs.writeFileSync(
  path.join(userData, 'User', 'globalStorage', 'storage.json'),
  JSON.stringify({
    windowsState: { lastActiveWindow: { uiState: { mode: 1, x: 0, y: 0, width: 1600, height: 1000 } } },
  }),
);

// ── Install ──
const common = [`--extensions-dir=${extensionsDir}`, `--user-data-dir=${userData}`, '--no-sandbox'];
// On Windows the CLI is a .cmd script, which Node only runs through a shell (CVE-2024-27980), so quote everything.
const cliPath = resolveCliPathFromVSCodeExecutablePath(executable);
const windows = process.platform === 'win32';
const cli = (args) =>
  execFileSync(windows ? `"${cliPath}"` : cliPath, windows ? args.map((a) => `"${a}"`) : args, {
    encoding: 'utf8',
    shell: windows,
  });
const installLog = cli(['--install-extension', path.resolve(vsix), ...common]);
console.log(installLog.trim());
const listed = cli(['--list-extensions', '--show-versions', ...common]).trim();
check(
  listed.split('\n').some((line) => line.startsWith(`${EXTENSION_ID}@`)),
  `installed: ${listed.replace(/\n/g, ', ')}`,
);
const installedDir = fs.readdirSync(extensionsDir).find((d) => d.startsWith(`${EXTENSION_ID}-`));
const installedPath = installedDir ? path.join(extensionsDir, installedDir) : '';
check(fs.existsSync(path.join(installedPath, 'dist', 'engine.mjs')), `extension folder: ${installedPath}`);

// ── Start VS Code with the installed extension ──
const outputFile = path.join(workspace, 'repomix-output.xml');
fs.rmSync(outputFile, { force: true });
const child = spawn(
  executable,
  [
    workspace,
    ...common,
    '--disable-gpu',
    '--skip-welcome',
    '--skip-release-notes',
    '--disable-workspace-trust',
    `--remote-debugging-port=${port}`,
  ],
  { stdio: 'ignore' },
);

let browser;
try {
  browser = await until(() => chromium.connectOverCDP(`http://127.0.0.1:${port}`), 60_000, 'the debugging port');
  const page = await until(
    async () =>
      browser
        .contexts()
        .flatMap((c) => c.pages())
        .find((p) => p.url().includes('workbench')),
    60_000,
    'the workbench window',
  );
  await page.waitForSelector('.monaco-workbench', { timeout: 60_000 });

  const entry = page.locator('.part.activitybar [aria-label^="Repomix Studio"]').first();
  await until(async () => (await entry.count()) > 0, 30_000, 'the activity bar entry');
  check(true, 'activity bar entry "Repomix Studio" exists');
  await entry.click();

  const frame = await until(
    async () => {
      for (const outer of page.frames().filter((f) => f.url().includes(`extensionId=${EXTENSION_ID}`))) {
        for (const inner of outer.childFrames()) {
          if ((await inner.locator('.rs-total').count()) > 0) return inner;
        }
      }
      return undefined;
    },
    60_000,
    'the Repomix Studio view',
  );
  const figures = await until(
    async () => {
      const total = ((await frame.locator('.rs-total').textContent()) ?? '').replace(/\s*tokens/, ' tokens').trim();
      const files = ((await frame.locator('.rs-files').textContent()) ?? '').replace(/\s+/g, ' ').trim();
      const counting = (await frame.locator('.rs-figures.is-empty').count()) > 0;
      // A leading ≈ means counting is still running; wait for the exact, non-zero total.
      const exact = !total.includes('\u2248') && /[1-9]/.test(total);
      return !counting && exact && /\d+.*files?/.test(files) ? { total, files } : undefined;
    },
    300_000,
    'an exact token total and a file count',
  );
  // The total animates and token counts arrive in batches; report the value once it has been stable for 5 s.
  const readTotal = async () =>
    ((await frame.locator('.rs-total').textContent()) ?? '').replace(/\s*tokens/, ' tokens').trim();
  const seen = [figures.total];
  for (let stable = 0; stable < 5 && seen.length < 200; ) {
    await sleep(1000);
    const now = await readTotal();
    stable = now === seen.at(-1) ? stable + 1 : 0;
    if (now !== seen.at(-1)) seen.push(now);
  }
  const caption = ((await frame.locator('.rs-caption').textContent()) ?? '').trim();
  check(true, `view shows "${seen.at(-1)}" and "${figures.files}" (caption "${caption}"; seen ${seen.join(', ')})`);

  // Command lines of all processes: `ps` on Linux and macOS; Windows has none (Git's MSYS `ps` lacks `-o`).
  const commandLines = windows
    ? execFileSync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', 'Get-CimInstance Win32_Process | ForEach-Object CommandLine'],
        { encoding: 'utf8' },
      )
    : execFileSync('ps', ['-eo', 'args'], { encoding: 'utf8' });
  // Windows paths compare case-insensitively (the drive letter's case varies).
  const fold = (text) => (windows ? text.toLowerCase() : text);
  const engines = commandLines.split(/\r?\n/).filter((l) => l.includes('engine.mjs'));
  check(
    engines.some((l) => fold(l).includes(fold(path.join(installedPath, 'dist', 'engine.mjs')))),
    `engine runs from the installed extension (${engines.length} engine process(es))`,
  );

  // Pack through the command palette, the way a user would.
  await page.keyboard.press('F1');
  await page.waitForSelector('.quick-input-widget input', { state: 'visible', timeout: 10_000 });
  await page.keyboard.type('Repomix Studio: Pack', { delay: 5 });
  await sleep(600);
  await page.keyboard.press('Enter');
  const packed = await until(
    async () => {
      const size = fs.existsSync(outputFile) ? fs.statSync(outputFile).size : 0;
      if (size === 0) return undefined;
      const text = ((await frame.locator('body').textContent()) ?? '').replace(/\s+/g, ' ');
      const line = /Packed [\d,]+ tokens into\s*[\w.-]+?\.(xml|md|txt|json)/.exec(text)?.[0];
      return line ? { size, line } : undefined;
    },
    300_000,
    'the pack result',
  );
  check(packed.size > 1000, `Pack wrote ${path.basename(outputFile)} (${packed.size} bytes): "${packed.line?.trim()}"`);
  const head = fs.readFileSync(outputFile, 'utf8').slice(0, 2000);
  check(/<file_summary>|<directory_structure>/.test(head), 'output file is Repomix XML');

  await page.mouse.move(800, 500);
  await sleep(800);
  fs.mkdirSync(path.dirname(shot), { recursive: true });
  await page.screenshot({ path: shot });
  console.log(`screenshot: ${shot}`);
} catch (error) {
  failures.push(error instanceof Error ? error.message : String(error));
  console.log(`FAIL  ${failures.at(-1)}`);
} finally {
  await browser?.close().catch(() => {});
  child.kill();
  await sleep(1000);
}

console.log(failures.length === 0 ? '\nPASS' : `\nFAIL (${failures.length})`);
process.exit(failures.length === 0 ? 0 : 1);
