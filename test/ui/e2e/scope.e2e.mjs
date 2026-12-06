// End-to-end round trips of the Scope Editor in the real VS Code, on a copy of a real repository.
//
//   xvfb-run -a -s "-screen 0 1600x1000x24" node test/ui/e2e/scope.e2e.mjs --source=<repo folder> --work=<scratch dir> --profile=<short dir>
//
// Proves: the editor opens and shows totals; switching an ignore rule off and on edits the config on disk
// (comments survive) and changes the totals; unticking a file adds an ignore pattern and its toast's Undo
// restores it; ticking an entry that needs a choice opens the explanation with actions; the add field adds a
// pattern; the tree follows every change.
import { cp, mkdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { launch } from '../vscode-e2e.mjs';

const arg = (name, fallback) =>
  process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const source = path.resolve(arg('source', ''));
const work = path.resolve(arg('work', '/tmp/rs-e2e'));
const profile = arg('profile', '/tmp/rs-e2e-profile');
const port = Number(arg('port', '9333'));
const shots = path.join(work, 'shots');
const workspace = path.join(work, 'ws');
const configPath = path.join(workspace, 'repomix.config.json');
const COMMENT = '// ignore is specified in .repomixignore';

let failures = 0;
const check = (ok, what) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  if (!ok) failures++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const readConfig = () => readFile(configPath, 'utf8');
async function until(fn, what, timeout = 15_000) {
  const start = Date.now();
  let last;
  while (Date.now() - start < timeout) {
    last = await fn().catch(() => false);
    if (last) {
      console.log(`ok   ${what}`);
      return last;
    }
    await sleep(200);
  }
  check(false, `${what} (timed out)`);
  return undefined;
}

/** The frame of the Scope Editor webview. */
async function editorFrame(page, timeout = 40_000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    for (const frame of page.frames()) {
      if (!frame.url().startsWith('vscode-webview://')) continue;
      const found = await frame
        .locator('.rs-editor .rs-ehead')
        .count()
        .catch(() => 0);
      if (found) return frame;
    }
    await sleep(300);
  }
  throw new Error('The Scope Editor did not appear.');
}

const total = (frame) => frame.locator('.rs-etotal').textContent();
const ruleRow = (frame, pattern) =>
  frame
    .locator('.rs-rule')
    .filter({ has: frame.locator('.rs-rpattern', { hasText: pattern }) })
    .first();
const treeRow = (frame, p) => frame.locator(`.rs-trow[data-path="${p}"]`);

async function openEditor(theme) {
  const vs = await launch({ workspace, profile, theme, port, settings: { 'repomixStudio.scan.onStartup': true } });
  await vs.sleep(1500);
  // VS Code's own notifications sit where the webview shows its toasts.
  await vs.command('Notifications: Clear All Notifications');
  await vs.command('Repomix Studio: Open Scope Editor');
  const frame = await editorFrame(vs.page);
  await until(async () => (await frame.locator('.rs-trow').count()) > 0, 'tree rows appear', 60_000);
  await until(async () => /\d/.test(await total(frame)), 'totals appear', 60_000);
  // Wait for token counting to finish (the total stops moving), so totals compare exactly.
  let last = '';
  let since = Date.now();
  await until(
    async () => {
      const t = await total(frame);
      const busy = /Counting|Scanning/.test(await frame.locator('.rs-ehead-tools').textContent());
      if (t !== last || busy || t.includes('≈')) {
        last = t;
        since = Date.now();
        return false;
      }
      return Date.now() - since > 4000;
    },
    'token counting finishes',
    240_000,
  );
  return { vs, frame };
}

await rm(work, { recursive: true, force: true });
await mkdir(shots, { recursive: true });
await cp(source, workspace, { recursive: true });

const { vs, frame } = await openEditor('Default Dark Modern');
const { page } = vs;
try {
  const before = await total(frame);
  check(/tokens/.test(before), `editor shows the total: ${before.replace(/\s+/g, ' ')}`);
  const filesText = await frame.locator('.rs-efiles').textContent();
  check(/of [\d,]+ files/.test(filesText), `editor shows the file count: ${filesText}`);
  await page.screenshot({ path: path.join(shots, 'vscode-editor-dark.png') });

  // 1. Switch an ignore rule off: config on disk loses the pattern, the comment stays, totals change.
  const testRule = ruleRow(frame, '**/*.test.ts');
  await testRule.locator('.rs-check-box').click();
  await until(
    async () => !(await readConfig()).includes('"**/*.test.ts"'),
    'switching off removes the pattern from the file',
  );
  check((await readConfig()).includes(COMMENT), 'the comment in the config survives switching off');
  const off = await until(async () => {
    const t = await total(frame);
    return t !== before && !t.includes('≈') && t;
  }, 'totals change after switching the rule off');
  check(!!off, `total after switching off: ${off?.replace(/\s+/g, ' ')}`);
  check(await testRule.evaluate((el) => el.classList.contains('is-off')), 'the rule reads as off');
  const offMeta = await until(async () => {
    const t = await testRule.locator('.rs-rmeta').textContent();
    return t?.startsWith('Would ') && t;
  }, 'an off rule says what switching it on would do');
  if (offMeta) check(true, `an off rule says what switching it on would do: ${offMeta}`);

  // 2. Switch it back on: the pattern and the total return.
  await testRule.locator('.rs-check-box').click();
  await until(async () => (await readConfig()).includes('"**/*.test.ts"'), 'switching on restores the pattern');
  check((await readConfig()).includes(COMMENT), 'the comment survives switching on');
  await until(async () => (await total(frame)) === before, 'totals return after switching the rule on');

  // 3. Untick a file: an ignore pattern is added, the toast's Undo restores it.
  await treeRow(frame, 'src').locator('.rs-twistie').click();
  const file = treeRow(frame, 'src/index.ts');
  await until(async () => (await file.count()) > 0, 'src/index.ts is visible after opening src');
  const inBefore = await file.getAttribute('aria-checked');
  check(inBefore === 'true', 'src/index.ts starts in scope');
  await file.locator('.rs-tcheck').click();
  await until(
    async () => /"src\/index\.ts"/.test(await readConfig()),
    'unticking adds an ignore pattern to the config',
  );
  await until(async () => (await file.getAttribute('aria-checked')) === 'false', 'the row turns out of scope');
  const toast = frame.locator('.rs-toast').filter({ hasText: 'src/index.ts' }).first();
  await until(async () => (await toast.count()) > 0, 'a toast confirms the change');
  await page.screenshot({ path: path.join(shots, 'vscode-untick-toast-dark.png') });
  // VS Code's own notification ("Reload and Enable Extensions" in this test profile) can cover the
  // bottom of the webview, so the click is dispatched to the button itself.
  await toast.locator('.rs-link', { hasText: 'Undo' }).dispatchEvent('click');
  await until(async () => !/"src\/index\.ts"/.test(await readConfig()), 'Undo removes the pattern again');
  await until(
    async () => (await file.getAttribute('aria-checked')) === 'true',
    'Undo brings the file back in the tree',
  );

  // 4. Tick an entry that needs a choice: the explanation opens with actions.
  const filter = frame.locator('.rs-ffilter-input');
  await filter.fill('README.md');
  const readme = treeRow(frame, 'README.md');
  await until(async () => (await readme.count()) > 0, 'README.md row is listed');
  check((await readme.getAttribute('aria-checked')) === 'false', 'README.md starts out of scope');
  await readme.locator('.rs-tcheck').click();
  const pop = frame.locator('.rs-popover');
  await until(async () => (await pop.count()) > 0, 'ticking README.md opens the explanation');
  const actions = await pop.locator('.rs-explain-action').allTextContents();
  check(actions.length > 0, `the explanation offers actions: ${actions.map((a) => a.split('\n')[0]).join(' | ')}`);
  const reasons = await pop.locator('.rs-explain-reason').allTextContents();
  check(
    reasons.some((r) => r.includes('*.md')),
    `the explanation names the pattern: ${reasons.join(' | ').replace(/\s+/g, ' ')}`,
  );
  await page.screenshot({ path: path.join(shots, 'vscode-explain-dark.png') });
  await page.keyboard.press('Escape');
  await until(async () => (await pop.count()) === 0, 'Escape closes the explanation');
  await filter.fill('');

  // 5. Add a pattern through the add field; the tree follows; remove it again.
  const add = frame.locator('.rs-radd-input[data-list="ignore"]');
  await add.click();
  await add.pressSequentially('src/cli/**', { delay: 20 });
  await until(
    async () => /Would remove/.test(await frame.locator('.rs-radd-preview').first().textContent()),
    'the add field previews the change',
  );
  await page.screenshot({ path: path.join(shots, 'vscode-add-preview-dark.png') });
  await add.press('Enter');
  await until(async () => (await readConfig()).includes('"src/cli/**"'), 'Enter adds the pattern to the config');
  await until(
    async () => (await treeRow(frame, 'src/cli').getAttribute('aria-checked')) === 'false',
    'the tree shows src/cli out of scope',
  );
  const added = ruleRow(frame, 'src/cli/**');
  await added.hover();
  await added.locator('[aria-label^="Remove"]').click();
  await until(async () => !(await readConfig()).includes('"src/cli/**"'), 'Remove takes the pattern out of the config');
  await until(
    async () => (await treeRow(frame, 'src/cli').getAttribute('aria-checked')) === 'true',
    'the tree shows src/cli in scope again',
  );
  check((await readConfig()).includes(COMMENT), 'the comment survives every edit');
  await until(async () => (await total(frame)) === before, `the total is back where it started (${before})`);
} catch (error) {
  failures++;
  console.error(error);
  await page.screenshot({ path: path.join(shots, 'vscode-failure.png') }).catch(() => {});
} finally {
  await vs.close();
  // VS Code keeps writing to its profile for a moment after the window closes.
  for (let k = 0; k < 20; k++) {
    if (
      await rm(profile, { recursive: true, force: true }).then(
        () => true,
        () => false,
      )
    )
      break;
    await sleep(500);
  }
}

// A light-theme look at the same editor with an explanation open.
try {
  const light = await openEditor('Default Light Modern');
  await light.frame.locator('.rs-ffilter-input').fill('README.md');
  await treeRow(light.frame, 'README.md').locator('.rs-ttag').click();
  await until(
    async () => (await light.frame.locator('.rs-popover').count()) > 0,
    'the reason tag opens the explanation (light)',
  );
  await light.vs.page.screenshot({ path: path.join(shots, 'vscode-explain-light.png') });
  await light.vs.close();
} catch (error) {
  failures++;
  console.error(error);
}

console.log(`\nScreenshots in ${shots}`);
console.log(failures ? `${failures} check(s) failed` : 'All checks passed');
process.exit(failures ? 1 : 0);
