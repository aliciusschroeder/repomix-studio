// Walks through the extension in the real VS Code and saves screenshots of each surface.
// Used for visual review and to produce the README screenshots.
//
//   xvfb-run -a -s "-screen 0 1600x1000x24" node test/ui/e2e/tour.mjs --source=<repo folder> --work=<scratch dir> --profile=<short dir> [--theme="Default Light Modern"] [--out=<dir>]
import { cp, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { launch } from '../vscode-e2e.mjs';

const arg = (name, fallback) =>
  process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const source = path.resolve(arg('source', ''));
const work = path.resolve(arg('work', '/tmp/rs-tour'));
const profile = arg('profile', '/tmp/rs-tour-profile');
const theme = arg('theme', 'Default Dark Modern');
const out = path.resolve(arg('out', path.join(work, 'shots')));
// The folder name shows up in the UI, so screenshots can use a meaningful one.
const workspace = path.join(work, arg('name', 'ws'));
// `--readme=<dir>` also writes the cropped screenshots the README shows.
const readme = arg('readme', '');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

await rm(workspace, { recursive: true, force: true });
await mkdir(out, { recursive: true });
await cp(source, workspace, { recursive: true });

const vs = await launch({ workspace, profile, theme, port: Number(arg('port', '9340')) });
const { page } = vs;
const shot = (name, clip) => page.screenshot({ path: path.join(out, `${name}.png`), ...(clip ? { clip } : {}) });
if (readme) await mkdir(path.resolve(readme), { recursive: true });
// Everything below the title bar, which carries development-host noise.
const WINDOW = { x: 0, y: 32, width: 1600, height: 936 };
const readmeShot = async (name, clip = WINDOW) => {
  if (readme) await page.screenshot({ path: path.join(path.resolve(readme), `${name}.png`), clip });
};

/** Finds the webview frame that contains `selector`. */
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
const settle = async (frame, selector, timeout = 90_000) => {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const text =
      (await frame
        .locator(selector)
        .first()
        .textContent()
        .catch(() => '')) ?? '';
    if (text && !/Scanning|Counting|≈/.test(text)) return text;
    await sleep(400);
  }
  return '';
};

try {
  await vs.command('Repomix Studio: Focus on Configure View');
  const side = await frameWith('.rs-sidebar');
  await settle(side, '.rs-scale');
  await sleep(1500);
  await vs.command('Notifications: Clear All Notifications');
  await sleep(500);
  await shot('01-sidebar');
  await readmeShot('sidebar', { x: 0, y: 32, width: 350, height: 936 });

  // Unfold two sections so the screenshot shows settings, tiers and measured savings.
  for (const title of ['Output', 'Processing']) {
    await side.locator('.rs-section-title', { hasText: title }).first().click();
    await sleep(300);
  }
  await sleep(2500);
  await shot('02-sidebar-sections');

  await vs.command('Repomix Studio: Open Scope Editor');
  const editor = await frameWith('.rs-editor .rs-ehead');
  await editor.locator('.rs-trow').first().waitFor({ timeout: 60_000 });
  await settle(editor, '.rs-ehead');
  await sleep(1500);
  await shot('03-scope-editor');
  await readmeShot('scope-editor');

  // Hover a rule: its files light up in the tree.
  await editor.locator('.rs-rule', { hasText: '**/*.test.ts' }).first().hover();
  await editor
    .locator('.rs-trow[data-path="tests"] .rs-twistie')
    .click()
    .catch(() => {});
  await sleep(600);
  await shot('04-rule-hover');

  // Why is this file out of scope?
  await editor.locator('.rs-ffilter-input').fill('README.md');
  await sleep(600);
  await editor.locator('.rs-trow[data-path="README.md"] .rs-ttag').click();
  await editor.locator('.rs-popover').waitFor({ timeout: 10_000 });
  await sleep(400);
  await shot('05-explain');
  await page.keyboard.press('Escape');
  await editor.locator('.rs-ffilter-input').fill('');

  for (const [tab, name] of [
    ['Types', '06-types'],
    ['Processing', '07-processing'],
    ['Notes', '09-notes'],
  ]) {
    await editor.locator('[role="tab"]', { hasText: tab }).click();
    await sleep(tab === 'Processing' ? 9000 : 700);
    if (tab === 'Processing') {
      await editor
        .locator('.rs-insights')
        .getByText('Most affected files')
        .first()
        .click()
        .catch(() => {});
      await sleep(600);
      await readmeShot('processing');
    }
    await shot(name);
  }

  // A change against the baseline, then the Changes tab.
  await editor.locator('.rs-rule', { hasText: 'tests/fixtures/**' }).first().locator('.rs-check-box').click();
  await sleep(1500);
  await editor.locator('[role="tab"]', { hasText: 'Changes' }).click();
  await sleep(700);
  await shot('08-changes');
  await editor.locator('.rs-rule', { hasText: 'tests/fixtures/**' }).first().locator('.rs-check-box').click();
  await sleep(1200);

  await editor.locator('[role="tab"]', { hasText: 'Largest' }).click();
  await editor
    .getByRole('radio', { name: 'Map' })
    .or(editor.locator('button', { hasText: /^Map$/ }))
    .first()
    .click();
  await sleep(1500);
  await shot('10-map');
  await readmeShot('map');
} catch (error) {
  console.log('tour failed:', String(error?.message ?? error).slice(0, 600));
  await shot('error').catch(() => {});
}
await vs.close();
process.exit(0);
