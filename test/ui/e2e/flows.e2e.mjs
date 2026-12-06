// End-to-end checks of the flows that leave the webview: native diff previews, native context menus,
// tooltips and packing to the clipboard. Runs in the real VS Code on a copy of a real repository.
//
//   xvfb-run -a -s "-screen 0 1600x1000x24" node test/ui/e2e/flows.e2e.mjs --source=<repo folder> --work=<scratch dir> --profile=<short dir>
import { cp, mkdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { launch } from '../vscode-e2e.mjs';

const arg = (name, fallback) =>
  process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const source = path.resolve(arg('source', ''));
const work = path.resolve(arg('work', '/tmp/rs-flows'));
const profile = arg('profile', '/tmp/rs-flows-profile');
const shots = path.join(work, 'shots');
const workspace = path.join(work, 'ws');
const configPath = path.join(workspace, 'repomix.config.json');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let failures = 0;
const check = (ok, what) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  if (!ok) failures++;
};
async function until(fn, what, timeout = 20_000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (await fn().catch(() => false)) {
      console.log(`ok   ${what}`);
      return true;
    }
    await sleep(250);
  }
  check(false, `${what} (timed out)`);
  return false;
}

await rm(work, { recursive: true, force: true });
await mkdir(shots, { recursive: true });
await cp(source, workspace, { recursive: true });

const vs = await launch({ workspace, profile, port: Number(arg('port', '9341')) });
const { page } = vs;
const shot = (name) => page.screenshot({ path: path.join(shots, `${name}.png`) });
async function frameWith(selector, timeout = 60_000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    for (const frame of page.frames()) {
      if (!frame.url().startsWith('vscode-webview://')) continue;
      if (
        await frame
          .locator(selector)
          .count()
          .catch(() => 0)
      )
        return frame;
    }
    await sleep(300);
  }
  throw new Error(`No webview shows ${selector}`);
}

try {
  await vs.command('Repomix Studio: Focus on Configure View');
  const side = await frameWith('.rs-sidebar');
  await until(
    async () => /tokens/.test(await side.locator('.rs-scale').textContent()),
    'the sidebar shows a total',
    90_000,
  );
  await sleep(2500);
  await vs.command('Notifications: Clear All Notifications');

  // Tooltip of a setting's info icon.
  await side.locator('.rs-section-title', { hasText: 'Processing' }).click();
  const row = side.locator('.rs-setting[data-path="output.compress"]');
  await row.hover();
  await row.locator('.rs-infotip').hover();
  await until(async () => (await side.locator('[role="tooltip"]').count()) > 0, 'the info tooltip opens');
  const tip = (await side.locator('[role="tooltip"]').first().textContent()) ?? '';
  check(/output\.compress/.test(tip) && /--compress/.test(tip), 'the tooltip names the config key and the CLI flag');
  await shot('01-tooltip');
  await side.locator('.rs-section-title', { hasText: 'Processing' }).hover();
  await until(
    async () => (await side.locator('[role="tooltip"]').count()) === 0,
    'the tooltip closes when the pointer moves on',
  );

  await vs.command('Repomix Studio: Open Scope Editor');
  let editor = await frameWith('.rs-editor .rs-ehead');
  await editor.locator('.rs-trow').first().waitFor({ timeout: 60_000 });
  await sleep(1500);

  // Processing: open the native diff for the most affected file of Compress code.
  await editor.locator('[role="tab"]', { hasText: 'Processing' }).click();
  await until(
    async () => /Saves/.test(await editor.locator('.rs-insights').textContent()),
    'transform savings are measured',
    60_000,
  );
  await editor.locator('.rs-insights').getByText('Most affected files').first().click();
  await sleep(500);
  await shot('02-affected-files');
  await editor.locator('.rs-ins-affected .rs-ins-cells').first().click();
  await until(async () => (await page.locator('.monaco-diff-editor').count()) > 0, 'the native diff editor opens');
  await until(
    async () => (await page.locator('.monaco-diff-editor .editor.modified .view-line').count()) > 3,
    'both sides of the diff show content',
    30_000,
  );
  const modified = (await page.locator('.monaco-diff-editor .editor.modified').first().textContent()) ?? '';
  check(modified.includes('⋮----'), "the processed side shows Repomix's compressed chunks");
  await sleep(1000);
  await shot('03-diff');
  const tabTitle = (await page.locator('.tab.active').first().textContent()) ?? '';
  check(/original ↔ compressed/.test(tabTitle), `the diff tab says what it compares (${tabTitle.trim()})`);

  // Back to the Scope Editor tab. Its webview is rebuilt when it becomes visible again.
  await page.locator('.tab', { hasText: 'Scope Editor' }).first().click();
  editor = await frameWith('.rs-editor .rs-ehead');
  await editor.locator('.rs-trow').first().waitFor({ timeout: 60_000 });
  await sleep(800);

  // Native context menu on a tree row.
  await editor.locator('.rs-ffilter-input').fill('package.json');
  await sleep(700);
  const target = editor.locator('.rs-trow[data-path="package.json"]');
  await target.click({ button: 'right' });
  await until(
    async () => (await page.locator('.context-view .monaco-menu').count()) > 0,
    'the native context menu opens',
  );
  const items = await page.locator('.context-view .monaco-menu .action-label').allTextContents();
  check(
    items.some((t) => /Exclude from Scope/.test(t)),
    `the menu offers Exclude from Scope (${items.filter(Boolean).join(' | ')})`,
  );
  await shot('04-context-menu');
  await page.locator('.context-view .monaco-menu .action-label', { hasText: 'Exclude from Scope' }).click();
  await until(
    async () => (await readFile(configPath, 'utf8')).includes('"package.json"'),
    'Exclude from Scope adds the pattern to the config file',
  );
  await until(
    async () => /package\.json/.test((await editor.locator('.rs-toast').first().textContent()) ?? ''),
    'a toast confirms the change',
  );
  await shot('05-excluded');

  // Pack to the clipboard: no output file may stay behind.
  await vs.command('Repomix Studio: Pack to Clipboard');
  await until(
    async () => /Packed/.test((await side.locator('.rs-sidebar').textContent()) ?? ''),
    'packing to the clipboard finishes',
    120_000,
  );
  const leftovers = await readFile(path.join(workspace, 'repomix-output.xml'), 'utf8').then(
    () => true,
    () => false,
  );
  check(!leftovers, 'no output file is left in the folder');
  await sleep(500);
  await shot('06-packed-clipboard');
} catch (error) {
  check(false, `flow aborted: ${String(error?.message ?? error).slice(0, 500)}`);
  await shot('error').catch(() => {});
}
await vs.close();
console.log(failures === 0 ? 'ALL OK' : `${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
