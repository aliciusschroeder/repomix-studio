// Drives the real VS Code UI through the Chrome DevTools Protocol (playwright-core), including the extension's
// webviews. Used for end-to-end checks and real screenshots.
//
//   xvfb-run -a -s "-screen 0 1600x1000x24" node test/ui/<script>.mjs
//
// VS Code comes from `.vscode-test/` and is downloaded on first use: `stable` unless RS_VSCODE names a version.
import { spawn } from 'node:child_process';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { downloadAndUnzipVSCode } from '@vscode/test-electron';
import { chromium } from 'playwright-core';

const here = path.dirname(fileURLToPath(import.meta.url));
export const repo = path.resolve(here, '../..');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Path of the VS Code executable for this platform, downloaded into `.vscode-test/` when missing. */
export function vscodeExecutable(version = process.env.RS_VSCODE || 'stable') {
  return downloadAndUnzipVSCode({ version, cachePath: path.join(repo, '.vscode-test') });
}

/**
 * Starts VS Code with the extension loaded from the repository.
 * `profile` must be a short path: VS Code puts an IPC socket inside it and the path limit is 107 characters.
 */
export async function launch({
  workspace,
  profile,
  theme = 'Default Dark Modern',
  settings = {},
  port = 9229,
  size = [1600, 1000],
}) {
  await rm(profile, { recursive: true, force: true });
  await mkdir(path.join(profile, 'User', 'globalStorage'), { recursive: true });
  await writeFile(
    path.join(profile, 'User', 'settings.json'),
    JSON.stringify({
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
      ...settings,
    }),
  );
  await writeFile(
    path.join(profile, 'User', 'globalStorage', 'storage.json'),
    JSON.stringify({
      windowsState: { lastActiveWindow: { uiState: { mode: 1, x: 0, y: 0, width: size[0], height: size[1] } } },
    }),
  );
  const child = spawn(
    await vscodeExecutable(),
    [
      workspace,
      `--extensionDevelopmentPath=${repo}`,
      `--remote-debugging-port=${port}`,
      '--no-sandbox',
      '--disable-gpu',
      '--disable-extensions',
      '--skip-welcome',
      '--skip-release-notes',
      `--user-data-dir=${profile}`,
    ],
    { stdio: 'ignore', env: { ...process.env } },
  );
  let browser;
  for (let attempt = 0; attempt < 60 && !browser; attempt++) {
    await sleep(500);
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`).catch(() => undefined);
  }
  if (!browser) {
    child.kill();
    throw new Error('VS Code did not open its debugging port.');
  }
  let page;
  for (let attempt = 0; attempt < 60 && !page; attempt++) {
    page = browser
      .contexts()
      .flatMap((context) => context.pages())
      .find((p) => p.url().includes('workbench'));
    if (!page) await sleep(500);
  }
  if (!page) throw new Error('No workbench window found.');
  await page.waitForSelector('.monaco-workbench', { timeout: 60_000 });

  /** Content frame of the extension webview whose host iframe URL contains `marker` (default: any of ours). */
  const webview = async (index = 0, timeout = 30_000) => {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      const frames = page
        .frames()
        .filter((f) => f.url().startsWith('vscode-webview://') && f.url().includes('extensionId=repomix-studio'));
      const inner = frames.flatMap((f) => f.childFrames());
      const ready = [];
      for (const frame of inner) {
        if (
          await frame
            .locator('#root > *')
            .count()
            .catch(() => 0)
        )
          ready.push(frame);
      }
      if (ready[index]) return ready[index];
      await sleep(300);
    }
    throw new Error(`Webview ${index} did not appear.`);
  };

  /** Runs a command through the command palette. */
  const command = async (title) => {
    await page.keyboard.press('F1');
    await page.waitForSelector('.quick-input-widget:not([style*="display: none"]) input', { timeout: 10_000 });
    await page.keyboard.type(title, { delay: 5 });
    await sleep(400);
    await page.keyboard.press('Enter');
    await sleep(300);
  };

  const close = async () => {
    await browser.close().catch(() => {});
    child.kill();
    await sleep(500);
  };
  return { page, webview, command, close, sleep, child };
}
