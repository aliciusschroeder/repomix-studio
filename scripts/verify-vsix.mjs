// Proves that a packaged VSIX works on its own: unpacks it into a temp folder (nothing else on the module path),
// then drives the engine and the pack runner from extension/dist/engine.mjs over IPC, the way the host does,
// against a fixture this script creates. Exits non-zero on any failure.
//
//   node scripts/verify-vsix.mjs <file.vsix> [--keep]
//
// --keep leaves the unpacked VSIX and the fixture in place and prints where they are.
import { execFileSync, fork } from 'node:child_process';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

const args = process.argv.slice(2);
const vsix = args.find((a) => !a.startsWith('--'));
const keep = args.includes('--keep');
if (!vsix) {
  console.error('usage: node scripts/verify-vsix.mjs <file.vsix> [--keep]');
  process.exit(2);
}

// Constants from src/shared/model.ts (this script runs with plain node and does not import TypeScript).
const R_DEFAULT = 1 << 2;
const R_GITIGNORE = 1 << 3;
const KIND_FILE = 0;
const EXCLUDE_MASK = 0b11111111 | (1 << 8) | (1 << 10);
const T_PENDING = 1;
const T_EXACT = 2;
const T_SKIP_BINARY = 4;
const T_ERROR = 7;
const TOKEN_ENCODINGS = ['o200k_base', 'cl100k_base', 'p50k_base', 'p50k_edit', 'r50k_base'];
const TRANSFORMS = ['compress', 'removeComments', 'removeEmptyLines', 'truncateBase64', 'showLineNumbers'];
const STYLES = { xml: 'xml', markdown: 'md', json: 'json', plain: 'txt' };

const failures = [];
const check = (condition, message) => {
  if (!condition) failures.push(message);
  return Boolean(condition);
};
const started = Date.now();
const step = async (name, fn) => {
  const t = Date.now();
  const before = failures.length;
  try {
    await fn();
  } catch (error) {
    failures.push(`${name}: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
  }
  const ok = failures.length === before;
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${name} (${Date.now() - t} ms)`);
  if (!ok) for (const f of failures.slice(before)) console.log(`        ${f}`);
};

// ───────────────────────────── Unpack ─────────────────────────────

/** Reads every entry of the VSIX with yauzl (a vsce dependency) and writes it below `dir`. */
async function unpack(file, dir) {
  const require = createRequire(import.meta.url);
  let yauzl;
  try {
    yauzl = require('yauzl');
  } catch {
    execFileSync('unzip', ['-q', file, '-d', dir]);
    return listFiles(dir).map((f) => ({
      name: path.relative(dir, f).split(path.sep).join('/'),
      size: fs.statSync(f).size,
    }));
  }
  const entries = [];
  await new Promise((resolve, reject) => {
    yauzl.open(file, { lazyEntries: true }, (error, zip) => {
      if (error) return reject(error);
      zip.on('error', reject);
      zip.on('end', resolve);
      zip.on('entry', (entry) => {
        const target = path.join(dir, entry.fileName);
        if (!target.startsWith(dir + path.sep)) return reject(new Error(`unsafe entry ${entry.fileName}`));
        if (entry.fileName.endsWith('/')) {
          fs.mkdirSync(target, { recursive: true });
          zip.readEntry();
          return;
        }
        entries.push({ name: entry.fileName, size: entry.uncompressedSize });
        fs.mkdirSync(path.dirname(target), { recursive: true });
        zip.openReadStream(entry, (err, stream) => {
          if (err) return reject(err);
          const out = fs.createWriteStream(target);
          out.on('close', () => zip.readEntry());
          out.on('error', reject);
          stream.pipe(out);
        });
      });
      zip.readEntry();
    });
  });
  return entries;
}

function listFiles(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...listFiles(p));
    else out.push(p);
  }
  return out;
}

const mb = (bytes) => `${(bytes / 1024 / 1024).toFixed(2)} MB`;

function report(file, entries) {
  const files = entries.filter((e) => e.name.startsWith('extension/'));
  const total = files.reduce((n, e) => n + e.size, 0);
  console.log(
    `VSIX ${path.basename(file)}: ${mb(fs.statSync(file).size)} compressed, ${files.length} files, ${mb(total)} unpacked`,
  );
  const byTop = new Map();
  const byPackage = new Map();
  for (const e of files) {
    const rel = e.name.slice('extension/'.length);
    const parts = rel.split('/');
    byTop.set(parts[0], (byTop.get(parts[0]) ?? 0) + e.size);
    // Innermost package that holds the file, e.g. repomix/node_modules/@secretlint/core.
    const nm = rel.lastIndexOf('node_modules/');
    if (nm < 0) continue;
    const rest = rel.slice(nm + 'node_modules/'.length).split('/');
    const name = rest[0].startsWith('@') ? `${rest[0]}/${rest[1]}` : rest[0];
    byPackage.set(name, (byPackage.get(name) ?? 0) + e.size);
  }
  console.log(`  top level: ${[...byTop].map(([k, v]) => `${k} ${mb(v)}`).join(', ')}`);
  console.log(`  ${byPackage.size} packages; largest:`);
  for (const [name, size] of [...byPackage].sort((a, b) => b[1] - a[1]).slice(0, 15)) {
    console.log(`    ${mb(size).padStart(9)}  ${name}`);
  }
}

// ───────────────────────────── Fixture ─────────────────────────────

const COMPRESS_FILES = {
  'src/app.ts':
    '// REMOVE_ME_COMMENT explains the app\nexport function main(name: string): string {\n  const greeting = "KEEP_ME_STRING";\n\n\n  return greeting + " " + name;\n}\n',
  'src/view.tsx':
    'import { h } from "preact";\n// a view\nexport function View(props: { title: string }) {\n  const t = props.title.trim();\n  return <h1>{t}</h1>;\n}\n',
  'src/util.js': '/* helper */\nexport function add(a, b) {\n  const sum = a + b;\n  return sum;\n}\n',
  'py/tool.py':
    '"""Module docstring."""\n# a comment\ndef run(x):\n    """Run it."""\n    y = x * 2\n    return y\n\n\nclass Thing:\n    def go(self):\n        return 1\n',
  'go/main.go': 'package main\n\n// Main entry\nfunc main() {\n\tx := 1\n\tprintln(x)\n}\n',
  'rust/lib.rs': '/// Adds\npub fn add(a: i32, b: i32) -> i32 {\n    let s = a + b;\n    s\n}\n',
  'java/App.java':
    'public class App {\n  // entry\n  public static void main(String[] args) {\n    int x = 1;\n    System.out.println(x);\n  }\n}\n',
  'cs/Program.cs':
    'class Program {\n  // entry\n  static void Main() {\n    var x = 1;\n    System.Console.WriteLine(x);\n  }\n}\n',
  'ruby/app.rb': '# greet\ndef greet(name)\n  msg = "hi #{name}"\n  puts msg\nend\n',
  'php/index.php': '<?php\n// entry\nfunction greet($n) {\n  $m = "hi " . $n;\n  return $m;\n}\n',
  'swift/main.swift': '// entry\nfunc greet(name: String) -> String {\n  let m = "hi " + name\n  return m\n}\n',
  'c/main.c': '#include <stdio.h>\n/* entry */\nint main(void) {\n  int x = 1;\n  printf("%d", x);\n  return 0;\n}\n',
  'cpp/main.cpp': '#include <iostream>\n// entry\nint main() {\n  int x = 1;\n  std::cout << x;\n  return 0;\n}\n',
  'web/style.css': '/* theme */\nbody {\n  color: red;\n  margin: 0;\n}\n.a { padding: 1px; }\n',
  'sol/Token.sol':
    'pragma solidity ^0.8.0;\n// token\ncontract Token {\n  function total() public pure returns (uint) {\n    uint x = 1;\n    return x;\n  }\n}\n',
  'web/App.vue':
    '<template>\n  <div>{{ msg }}</div>\n</template>\n<script>\n// comp\nexport default {\n  data() {\n    const m = "hi";\n    return { msg: m };\n  }\n};\n</script>\n',
  'dart/main.dart': '// entry\nint add(int a, int b) {\n  final s = a + b;\n  return s;\n}\n',
};

function makeFixture(root) {
  const write = (rel, content) => {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  };
  for (const [rel, content] of Object.entries(COMPRESS_FILES)) write(rel, content);
  write('README.md', '# Fixture\n\nA small project in several languages.\n');
  write('docs/guide.md', `# Guide\n\n${'Some prose about the project. '.repeat(40)}\n`);
  write('docs/notes.txt', 'plain notes\n');
  write('data/table.csv', 'name,value\nalpha,1\nbeta,2\n');
  write('data/config.yaml', 'name: fixture\nitems:\n  - a\n  - b\n');
  write('data/blob.json', JSON.stringify({ image: `data:image/png;base64,${randomBytes(600).toString('base64')}` }));
  write('scripts/build.sh', '#!/bin/sh\n# build\necho build\n');
  write('scripts/deploy.py', 'import sys\n\n# deploy\nprint(sys.argv)\n');
  write('ignored/secret-notes.txt', 'ignored by .gitignore\n');
  write('ignored/more.ts', 'export const x = 1;\n');
  write('node_modules/dep/index.js', 'module.exports = 1;\n');
  write('.gitignore', 'ignored/\n*.tmp\n');
  write('scratch.tmp', 'temp\n');
  write('.repomixignore', 'docs/notes.txt\n');
  // A real PNG header followed by random bytes: binary by extension and by content.
  write('assets/logo.png', Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), randomBytes(2048)]));
  write('assets/raw.bin', Buffer.concat([Buffer.from([0, 1, 2, 3, 0, 0, 255]), randomBytes(512)]));
  // ISO-8859-1 text: not valid UTF-8, few enough high bytes to pass the binary check, so Repomix detects the
  // encoding with jschardet and decodes it with iconv-lite.
  write(
    'legacy/latin1.txt',
    Buffer.from(
      `${'The menu at the café lists a crème brûlée and a fine purée of the season. '.repeat(12)}\n`,
      'latin1',
    ),
  );
  // Whitespace-only lines for the empty-line transform.
  write('src/spaced.ts', 'export const a = 1;\n\n    \n\t\n\nexport const b = 2;\n'.repeat(20));
  // Secrets the scan must flag: a freshly generated private key and a GitHub-style token.
  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 1024,
    privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  const token = `ghp_${randomBytes(27).toString('base64url').replace(/[-_]/g, 'x').slice(0, 36)}`;
  write('deploy/key.js', `export const key = \`${privateKey}\`;\nexport const token = "${token}";\n`);
  write(
    'config/studio.config.ts',
    "const style: string = 'markdown';\nexport default { output: { style }, include: ['src/**'] };\n",
  );

  const git = (...a) =>
    execFileSync(
      'git',
      ['-c', 'user.name=verify', '-c', 'user.email=verify@example.invalid', '-c', 'commit.gpgsign=false', ...a],
      {
        cwd: root,
        stdio: 'ignore',
      },
    );
  git('init', '-q');
  git('add', '-A');
  git('commit', '-q', '-m', 'Initial commit');
  // Uncommitted changes for the diff section.
  fs.appendFileSync(path.join(root, 'src/util.js'), 'export const changed = true;\n');
  write('src/new-file.ts', 'export const fresh = 1;\n');
}

// ───────────────────────────── Engine client ─────────────────────────────

class Engine {
  constructor(enginePath, env) {
    this.events = [];
    this.output = [];
    this.calls = new Map();
    this.listeners = [];
    this.nextId = 1;
    this.child = fork(enginePath, [], { serialization: 'advanced', stdio: ['ignore', 'pipe', 'pipe', 'ipc'], env });
    this.child.stdout.on('data', (d) => this.output.push(d.toString()));
    this.child.stderr.on('data', (d) => this.output.push(d.toString()));
    this.exited = new Promise((resolve) => this.child.once('exit', resolve));
    this.child.on('message', (m) => {
      if ('id' in m) {
        const call = this.calls.get(m.id);
        this.calls.delete(m.id);
        if (m.ok) call?.resolve(m.result);
        else call?.reject(new Error(m.error));
        return;
      }
      this.events.push(m);
      for (const l of this.listeners) l();
    });
  }

  call(method, params) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.calls.set(id, { resolve, reject });
      this.child.send({ id, method, params });
    });
  }

  waitFor(test, what, timeoutMs = 120_000) {
    return new Promise((resolve, reject) => {
      const check = () => {
        const hit = this.events.find(test);
        if (!hit) return false;
        clearTimeout(timer);
        this.listeners = this.listeners.filter((l) => l !== listener);
        resolve(hit);
        return true;
      };
      const listener = () => void check();
      const timer = setTimeout(() => reject(new Error(`timed out waiting for ${what}`)), timeoutMs);
      if (!check()) this.listeners.push(listener);
    });
  }

  async configure(rev, config) {
    const result = await this.call('configure', { rev, config, rules: [] });
    check(result.issues.length === 0, `configure ${rev}: issues ${JSON.stringify(result.issues)}`);
    const scope = await this.waitFor((e) => e.event === 'scope' && e.configRev === rev, `scope ${rev}`);
    const tokens = await this.waitFor(
      (e) => e.event === 'tokens' && e.data.rev === scope.data.rev && !e.data.states.includes(T_PENDING),
      `final tokens ${rev}`,
    );
    return { scope, tokens };
  }
}

// ───────────────────────────── Scenarios ─────────────────────────────

async function engineScenario(ext, root, work, env) {
  const universeOf = () => engine.events.findLast((e) => e.event === 'universe').data;
  const indexOf = (p) => universeOf().paths.indexOf(p);
  const engine = new Engine(path.join(ext, 'dist/engine.mjs'), env);
  const pkg = JSON.parse(fs.readFileSync(path.join(ext, 'node_modules/repomix/package.json'), 'utf8'));
  let first;

  await step('engine: init', async () => {
    const result = await engine.call('init', {
      root,
      cacheFile: path.join(work, 'token-cache.json'),
      options: { maxFiles: 100_000, countExcluded: 'exact', verify: true, autoMeasureMaxFiles: 0 },
    });
    check(
      result.repomixVersion === pkg.version,
      `init: repomixVersion ${result.repomixVersion}, expected ${pkg.version}`,
    );
  });

  await step('engine: configure, scope, final tokens, verification', async () => {
    first = await engine.configure(1, {});
    const { scope, tokens } = first;
    const u = universeOf();
    const flags = scope.data.flags;
    const files = u.paths.filter((_, i) => u.kinds[i] === KIND_FILE && (flags[i] & EXCLUDE_MASK) === 0);
    check(files.length >= 25, `only ${files.length} files in scope`);
    check(flags[indexOf('ignored')] & R_GITIGNORE, 'ignored/ is not excluded by .gitignore');
    check(flags[indexOf('node_modules')] & R_DEFAULT, 'node_modules/ is not excluded by the default patterns');
    check(!files.includes('docs/notes.txt'), '.repomixignore line did not apply');
    const state = (p) => tokens.data.states[indexOf(p)];
    const count = (p) => tokens.data.tokens[indexOf(p)];
    check(state('src/app.ts') === T_EXACT && count('src/app.ts') > 0, 'src/app.ts has no exact token count');
    check(state('assets/logo.png') === T_SKIP_BINARY, `assets/logo.png state ${state('assets/logo.png')}`);
    check(state('assets/raw.bin') === T_SKIP_BINARY, `assets/raw.bin state ${state('assets/raw.bin')}`);
    const latin = state('legacy/latin1.txt');
    check(latin === T_EXACT, `legacy/latin1.txt state ${latin}, expected decoded`);
    console.log(`        ${files.length} files in scope`);
    check(!tokens.data.states.includes(T_ERROR), 'some file has token state T_ERROR');
    await engine.waitFor(
      (e) => e.event === 'status' && (e.data.verify === 'ok' || e.data.verify === 'mismatch'),
      'verify',
    );
    const verify = engine.events.findLast((e) => e.event === 'status' && e.data.verify);
    check(verify.data.verify === 'ok', `verification: ${JSON.stringify(verify.data)}`);
  });

  await step('engine: preview and explain', async () => {
    const preview = await engine.call('preview', { list: 'ignore', pattern: 'src/**' });
    check(preview.sets?.match instanceof Uint8Array && preview.sets.match.some((b) => b), 'preview matched nothing');
    check(
      preview.sets?.effect.some((b) => b),
      'preview has no effect',
    );
    const explain = await engine.call('explain', { path: 'ignored' });
    check(
      explain.reasons.some((r) => r.flag === R_GITIGNORE && r.file === '.gitignore'),
      `explain: ${JSON.stringify(explain.reasons)}`,
    );
  });

  await step(`engine: processed with compress for ${Object.keys(COMPRESS_FILES).length} languages`, async () => {
    for (const [rel, original] of Object.entries(COMPRESS_FILES)) {
      const result = await engine.call('processed', { path: rel, variant: { toggle: 'compress' } });
      check(
        typeof result.content === 'string' && result.tokens > 0,
        `${rel}: no compressed content (${JSON.stringify(result)})`,
      );
      check(result.content !== original, `${rel}: compress changed nothing`);
    }
    const plain = await engine.call('processed', { path: 'py/tool.py', variant: { toggle: 'removeComments' } });
    check(!plain.content?.includes('# a comment'), 'removeComments kept a Python comment');
    const binary = await engine.call('processed', { path: 'assets/logo.png', variant: 'current' });
    check(binary.content === undefined && /binary/.test(binary.skipped ?? ''), `binary: ${JSON.stringify(binary)}`);
  });

  await step('engine: measure all five transforms', async () => {
    await engine.call('measure', { transform: 'all' });
    for (const id of TRANSFORMS) {
      const done = await engine.waitFor(
        (e) => e.event === 'transform' && e.data.id === id && (e.data.state === 'done' || e.data.state === 'error'),
        `transform ${id}`,
      );
      check(done.data.state === 'done', `${id}: ${done.data.error}`);
      const { offTokens, onTokens } = done.data;
      if (id === 'showLineNumbers') check(onTokens > offTokens, `${id}: ${offTokens} -> ${onTokens}`);
      else check(onTokens < offTokens, `${id}: ${offTokens} -> ${onTokens}`);
    }
  });

  await step('engine: every token encoding', async () => {
    const totals = {};
    let rev = 10;
    for (const encoding of TOKEN_ENCODINGS) {
      const { scope, tokens } = await engine.configure(++rev, { tokenCount: { encoding } });
      check(!tokens.data.states.includes(T_ERROR), `${encoding}: token errors`);
      let total = 0;
      for (let i = 0; i < tokens.data.tokens.length; i++) {
        if ((scope.data.flags[i] & EXCLUDE_MASK) === 0) total += tokens.data.tokens[i];
      }
      totals[encoding] = total;
      check(total > 0, `${encoding}: no tokens`);
    }
    check(new Set(Object.values(totals)).size > 1, `all encodings gave the same total ${JSON.stringify(totals)}`);
    console.log(
      `        ${Object.entries(totals)
        .map(([k, v]) => `${k} ${v}`)
        .join(', ')}`,
    );
  });

  await step('engine: TypeScript config through loadScriptConfig', async () => {
    const result = await engine.call('loadScriptConfig', { file: 'config/studio.config.ts' });
    check(
      JSON.stringify(result) === JSON.stringify({ config: { output: { style: 'markdown' }, include: ['src/**'] } }),
      `loadScriptConfig: ${JSON.stringify(result)}`,
    );
  });

  await step('engine: no errors logged, nothing on stdout or stderr, clean exit', async () => {
    const errors = engine.events.filter((e) => e.event === 'log' && (e.level === 'error' || e.level === 'warn'));
    check(errors.length === 0, `engine logged: ${errors.map((e) => e.message).join(' | ')}`);
    check(engine.output.join('') === '', `engine output: ${engine.output.join('').slice(0, 500)}`);
    await new Promise((r) => setTimeout(r, 300));
    engine.child.disconnect();
    check((await engine.exited) === 0, 'engine did not exit with 0 after disconnect');
  });
}

function pack(ext, request, env) {
  const child = fork(path.join(ext, 'dist/engine.mjs'), ['pack'], {
    serialization: 'advanced',
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    env,
  });
  const messages = [];
  let output = '';
  child.stdout.on('data', (d) => (output += d.toString()));
  child.stderr.on('data', (d) => (output += d.toString()));
  child.on('message', (m) => messages.push(m));
  child.send({ type: 'pack', enableFileProcessors: false, ...request });
  return new Promise((resolve) => child.on('exit', (code) => resolve({ messages, code, output })));
}

async function packScenario(ext, root, work, env) {
  const csvCommand = `${JSON.stringify(process.execPath)} -e "process.stdout.write(require('fs').readFileSync(process.argv[1],'utf8').toUpperCase())" {file}`;
  for (const [style, ext2] of Object.entries(STYLES)) {
    for (const split of [false, true]) {
      const name = `pack: ${style}${split ? ', split output' : ''}`;
      await step(name, async () => {
        const dir = path.join(work, 'out', `${style}${split ? '-split' : ''}`);
        const output = {
          style,
          filePath: path.join(dir, `packed.${ext2}`),
          removeComments: true,
          git: { includeDiffs: true, includeLogs: true, includeLogsCount: 5 },
        };
        const extra = {};
        if (split) output.splitOutput = 6_000;
        // Spread the optional code paths over the runs: escaped XML, compression, file processors.
        if (style === 'xml' && !split) output.parsableStyle = true;
        if (style === 'markdown' && !split) output.compress = true;
        if (style === 'plain' && !split && process.platform !== 'win32') {
          extra.input = { processors: [{ pattern: '**/*.csv', command: csvCommand }] };
        }
        const {
          messages,
          code,
          output: stdio,
        } = await pack(
          ext,
          {
            root,
            config: { ...extra, output, security: { enableSecurityCheck: true } },
            enableFileProcessors: Boolean(extra.input),
          },
          env,
        );
        const done = messages.find((m) => m.type === 'done');
        if (!check(code === 0 && done, `exit ${code}: ${JSON.stringify(messages.at(-1))} ${stdio}`)) return;
        check(stdio === '', `pack runner wrote to stdout/stderr: ${stdio.slice(0, 300)}`);
        check(
          messages.some((m) => m.type === 'progress'),
          'no progress messages',
        );
        const r = done.result;
        check(r.outputFiles.length === (split ? r.outputFiles.length : 1), 'unexpected output files');
        if (split) check(r.outputFiles.length > 1, `split produced ${r.outputFiles.length} file(s)`);
        const texts = r.outputFiles.map((f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : ''));
        check(
          texts.every((t) => t.length > 0),
          'missing or empty output file',
        );
        const all = texts.join('\n');
        check(r.totalTokens > 0 && r.totalFiles >= 25, `totals: ${r.totalFiles} files, ${r.totalTokens} tokens`);
        check(
          r.suspicious.some((s) => s.path.endsWith('deploy/key.js')),
          `secret scan missed deploy/key.js: ${JSON.stringify(r.suspicious)}`,
        );
        check(!all.includes('PRIVATE KEY-----\n'), 'the private key reached the output');
        check(r.gitDiffTokens > 0, 'no git diff section');
        check(r.gitLogTokens > 0, 'no git log section');
        check(!all.includes('REMOVE_ME_COMMENT'), 'comment removal kept a comment');
        if (output.compress) check(!all.includes('const greeting'), 'compress kept a function body');
        else check(all.includes('KEEP_ME_STRING'), 'file content missing');
        check(!all.includes('ignored by .gitignore'), 'an ignored file was packed');
        check(all.includes('cr\u00e8me br\u00fbl\u00e9e'), 'the ISO-8859-1 file was not decoded');
        check(all.includes('logo.png'), 'binary file missing from the directory tree');
        if (style === 'json') {
          for (const t of texts) {
            try {
              JSON.parse(t);
            } catch (error) {
              check(false, `JSON output does not parse: ${error.message}`);
            }
          }
        }
        if (extra.input) check(all.includes('ALPHA,1'), 'file processor output missing');
        else check(all.includes('alpha,1'), 'CSV content missing');
      });
    }
  }
}

// ───────────────────────────── Main ─────────────────────────────

const work = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'verify-vsix-'));
try {
  const unpacked = path.join(work, 'vsix');
  const root = path.join(work, 'fixture');
  fs.mkdirSync(unpacked);
  fs.mkdirSync(root);
  const entries = await unpack(path.resolve(vsix), unpacked);
  report(path.resolve(vsix), entries);
  const ext = path.join(unpacked, 'extension');

  // Nothing but the VSIX may provide modules: no node_modules above it, no NODE_PATH, no preloads.
  for (let dir = path.dirname(ext); dir !== path.dirname(dir); dir = path.dirname(dir)) {
    check(!fs.existsSync(path.join(dir, 'node_modules')), `${dir}/node_modules would be on the module path`);
  }
  const env = { ...process.env };
  delete env.NODE_PATH;
  delete env.NODE_OPTIONS;
  env.ELECTRON_RUN_AS_NODE = '1';

  await step('layout', () => {
    for (const f of [
      'package.json',
      'package.nls.json',
      'readme.md',
      'changelog.md',
      'LICENSE.txt',
      'dist/extension.js',
      'dist/engine.mjs',
      'dist/metricsWorker.mjs',
      'dist/webview.js',
      'dist/webview.css',
      'dist/codicon.css',
      'dist/codicon.ttf',
      'media/icon.png',
      'media/activity.svg',
      'schemas/repomix-config.schema.json',
      'node_modules/repomix/package.json',
    ]) {
      check(fs.existsSync(path.join(ext, f)), `missing ${f}`);
    }
    const names = entries.map((e) => e.name.slice('extension/'.length));
    const forbidden = [
      [/^(src|test|docs|scripts|\.vscode|\.vscode-test|dist-harness[^/]*)\//, 'project sources or harness output'],
      [/^dist\/.*\.map$/, 'source maps in dist'],
      [
        /^(package-lock\.json|tsconfig[^/]*\.json|biome\.json|\.oxlintrc\.json|\.oxfmtrc\.json|esbuild\.mjs|vitest\.config\.[^/]+|\.vscode-test\.mjs)$/,
        'lock or config files',
      ],
      [/(^|\/)node_modules\/(typescript|@typescript)\//, 'TypeScript'],
    ];
    for (const [re, what] of forbidden) {
      const hits = names.filter((n) => re.test(n));
      check(hits.length === 0, `${what}: ${hits.slice(0, 5).join(', ')}`);
    }
    for (const pkg of fs.readdirSync(path.join(ext, 'node_modules'))) {
      const dirs = pkg.startsWith('@')
        ? fs.readdirSync(path.join(ext, 'node_modules', pkg)).map((p) => `${pkg}/${p}`)
        : [pkg];
      for (const d of dirs) {
        const files = fs.readdirSync(path.join(ext, 'node_modules', d));
        check(files.includes('package.json'), `node_modules/${d} has no package.json`);
      }
    }
  });

  makeFixture(root);
  await engineScenario(ext, root, work, env);
  await packScenario(ext, root, work, env);
} finally {
  if (keep) console.log(`kept ${work}`);
  else fs.rmSync(work, { recursive: true, force: true });
}

console.log(
  `\n${failures.length === 0 ? 'PASS' : `FAIL (${failures.length})`} in ${((Date.now() - started) / 1000).toFixed(1)} s`,
);
process.exit(failures.length === 0 ? 0 : 1);
