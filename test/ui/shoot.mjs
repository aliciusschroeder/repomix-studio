// Screenshots of the webview harness in headless Chrome.
//
//   node test/ui/shoot.mjs --scenario=default --theme=dark --width=340 [--view=sidebar] [--out=file.png]
//   node test/ui/shoot.mjs --all                      every scenario x theme x width
//   node test/ui/shoot.mjs --scenario=default,filter --theme=dark,light --width=280,440
//
// Interaction before the capture (repeatable, run in this order: click, focus, hover, press):
//   --click=<css selector>  --focus=<css selector>  --hover=<css selector>  --press=Tab,Tab,Enter
// Other options: --height=900 --scale=2 --motion=reduce --no-build --viewport (capture the viewport only)
// Output: test/ui/shots/<view>-<scenario>-<theme>-<width>.png (the folder is git-ignored).
import { spawnSync } from 'node:child_process';
import { createReadStream, existsSync, mkdirSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../..');
// `--harness-dir=<name>` keeps parallel runs apart: each builds and serves its own harness folder.
const harnessName =
  process.argv.find((a) => a.startsWith('--harness-dir='))?.slice('--harness-dir='.length) ?? 'dist-harness-ui';
const harnessDir = join(repoRoot, harnessName);
const shotsDir = join(here, 'shots');

const SCENARIOS = [
  'default',
  'no-folder',
  'no-config',
  'readonly-script',
  'global-config',
  'manual-pending',
  'session-pending',
  'scanning',
  'counting',
  'packing',
  'packed',
  'packed-warnings',
  'over-budget',
  'config-error',
  'engine-error',
  'limit-hit',
  'verify-mismatch',
  'untrusted',
  'all-open',
  'filter',
  'huge',
];
const THEMES = ['dark', 'light', 'hc-dark', 'hc-light'];
const WIDTHS = [280, 340, 440];

const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const values = (name) => args.filter((a) => a.startsWith(`--${name}=`)).map((a) => a.slice(name.length + 3));
const value = (name, fallback) => values(name)[0] ?? fallback;
const list = (name, fallback) => (values(name).length ? values(name).flatMap((v) => v.split(',')) : fallback);

const all = flag('all');
const view = value('view', 'sidebar');
const scenarios = all ? SCENARIOS : list('scenario', ['default']);
const themes = all ? THEMES : list('theme', ['dark']);
const widths = (all ? WIDTHS : list('width', ['340'])).map(Number);
const height = Number(value('height', '900'));
const scale = Number(value('scale', '2'));
const out = value('out', undefined);
const motion = value('motion', undefined);

if (!flag('no-build') || !existsSync(join(harnessDir, 'index.html'))) {
  const built = spawnSync(process.execPath, ['esbuild.mjs', '--harness', `--outdir=${harnessName}`], {
    cwd: repoRoot,
    encoding: 'utf8',
  });
  if (built.status !== 0) {
    process.stderr.write(built.stderr ?? '');
    process.exit(built.status ?? 1);
  }
}

const TYPES = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.ttf': 'font/ttf',
  '.map': 'application/json',
};

const server = createServer((req, res) => {
  const path = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname);
  if (path === '/favicon.ico') {
    res.writeHead(204).end();
    return;
  }
  const file = join(harnessDir, path === '/' ? 'index.html' : path);
  if (!file.startsWith(harnessDir) || !existsSync(file) || !statSync(file).isFile()) {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' });
  createReadStream(file).pipe(res);
});
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
const port = server.address().port;

const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
mkdirSync(shotsDir, { recursive: true });
const written = [];
const errors = [];

try {
  for (const scenario of scenarios) {
    for (const theme of themes) {
      for (const width of widths) {
        const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: scale });
        page.on('pageerror', (e) => errors.push(`${scenario}/${theme}/${width}: ${e.message}`));
        page.on('console', (m) => {
          if (m.type() === 'error') errors.push(`${scenario}/${theme}/${width}: ${m.text()}`);
        });
        const query = new URLSearchParams({ view, theme, scenario });
        if (motion) query.set('motion', motion);
        const part = process.argv.find((a) => a.startsWith('--part='))?.slice('--part='.length);
        if (part) query.set('part', part);
        await page.goto(`http://127.0.0.1:${port}/?${query}`);
        await page.waitForFunction(() => document.body.dataset.rsReady === '1', null, { timeout: 15_000 });
        await page.evaluate(() => document.fonts.ready);
        await page.waitForTimeout(120);
        for (const selector of values('click')) await page.click(selector);
        for (const selector of values('focus')) await page.focus(selector);
        for (const selector of values('hover')) await page.hover(selector);
        for (const key of list('press', [])) await page.keyboard.press(key);
        if (values('click').length || values('focus').length || values('hover').length || values('press').length) {
          await page.waitForTimeout(700);
        }
        const name = `${view}-${scenario}-${theme}-${width}.png`;
        const target =
          out && scenarios.length * themes.length * widths.length === 1
            ? resolve(out)
            : join(out ? resolve(out) : shotsDir, name);
        mkdirSync(dirname(target), { recursive: true });
        await page.screenshot({ path: target, fullPage: !flag('viewport') });
        written.push(target);
        await page.close();
      }
    }
  }
} finally {
  await browser.close();
  server.close();
}

for (const file of written) console.log(file);
if (errors.length) {
  console.error(`\n${errors.length} page error(s):`);
  for (const e of errors) console.error(`  ${e}`);
  process.exitCode = 1;
}
