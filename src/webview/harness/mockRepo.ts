// A believable repository for the harness: nested folders, several languages, lockfiles, large and binary
// files, and ignored folders that the scan lists but never reads. Deterministic for a given seed.
import { DEFAULT_IGNORE_PATTERNS } from '../../shared/defaultIgnore';
import { KIND_DIR, KIND_FILE, KIND_SYMLINK } from '../../shared/model';
import { comparePaths } from '../state/derive';

export interface MockEntry {
  path: string;
  kind: number;
  size: number;
}

export interface MockRepo {
  root: string;
  paths: string[];
  kinds: Uint8Array;
  sizes: Float64Array;
  /** Parent folder index per entry (-1 at the root). */
  parent: Int32Array;
  /** Precomputed per-source hits (own match, not inherited). */
  defaultHit: Uint8Array;
  gitHit: Uint8Array;
  dotHit: Uint8Array;
  repoHit: Uint8Array;
  unscanned: Uint8Array;
  /** Files Repomix would skip: 1 binary, 2 undecodable. */
  special: Uint8Array;
  /** Characters per token for the file's language, and the share of comments / empty lines / base64. */
  lang: Uint8Array;
  jitter: Float32Array;
}

export const GITIGNORE_LINES = ['dist/', 'coverage/', '*.log', '.env', 'tmp/', 'packages/*/dist/'];
export const DOTIGNORE_LINES = ['docs/archive/'];
export const REPOMIXIGNORE_LINES = ['fixtures/snapshots/', '*.snap'];

// ── Glob matching (a small subset of picomatch; enough for the mock) ────────────────────────

const globCache = new Map<string, RegExp>();

export function globToRegExp(glob: string): RegExp {
  let re = globCache.get(glob);
  if (re) return re;
  let out = '';
  let i = 0;
  let inBrace = 0;
  while (i < glob.length) {
    const c = glob[i] as string;
    if (c === '*') {
      if (glob[i + 1] === '*') {
        const prevSlash = i === 0 || glob[i - 1] === '/';
        const nextSlash = glob[i + 2] === '/';
        if (prevSlash && nextSlash) {
          out += '(?:.*/)?';
          i += 3;
          continue;
        }
        out += '.*';
        i += 2;
        continue;
      }
      out += '[^/]*';
    } else if (c === '?') out += '[^/]';
    else if (c === '{') {
      out += '(?:';
      inBrace++;
    } else if (c === '}' && inBrace > 0) {
      out += ')';
      inBrace--;
    } else if (c === ',' && inBrace > 0) out += '|';
    else if (c === '\\' && i + 1 < glob.length) {
      out += `\\${glob[i + 1]}`;
      i += 2;
      continue;
    } else if ('.+^$()|[]'.includes(c)) out += `\\${c}`;
    else out += c;
    i++;
  }
  re = new RegExp(`^${out}$`);
  globCache.set(glob, re);
  return re;
}

/** Whether a glob matches an entry; `dir/**` also matches `dir` itself, as Repomix's ignore expansion does. */
export function globMatches(glob: string, path: string): boolean {
  const g = glob.replace(/\/+$/, '');
  if (globToRegExp(g).test(path)) return true;
  if (g.endsWith('/**') && globToRegExp(g.slice(0, -3)).test(path)) return true;
  return false;
}

/** Gitignore-ish line match (anchored when it contains a slash, otherwise in every folder). */
function gitignoreMatches(line: string, path: string, isDir: boolean): boolean {
  const dirOnly = line.endsWith('/');
  const body = line.replace(/\/+$/, '');
  if (dirOnly && !isDir) return false;
  const anchored = body.includes('/');
  const glob = anchored ? body.replace(/^\//, '') : `**/${body}`;
  return globToRegExp(glob).test(path);
}

// ── Generation ─────────────────────────────────────────────────────────────────────────────

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Language classes: 0 code, 1 markdown, 2 json/yaml, 3 css, 4 data, 5 svg, 6 other text. */
export const LANG_CODE = 0;
export const LANG_MD = 1;
export const LANG_JSON = 2;
export const LANG_CSS = 3;
export const LANG_DATA = 4;
export const LANG_SVG = 5;
export const LANG_TEXT = 6;

const extLang = (path: string): number => {
  const ext = path.slice(path.lastIndexOf('.') + 1).toLowerCase();
  if (['ts', 'tsx', 'js', 'mjs', 'py', 'go', 'rs', 'java', 'kt', 'rb', 'sh'].includes(ext)) return LANG_CODE;
  if (ext === 'md' || ext === 'mdx') return LANG_MD;
  if (['json', 'yaml', 'yml', 'toml', 'lock'].includes(ext)) return LANG_JSON;
  if (['css', 'scss'].includes(ext)) return LANG_CSS;
  if (['csv', 'tsv', 'ndjson', 'sql'].includes(ext)) return LANG_DATA;
  if (ext === 'svg') return LANG_SVG;
  return LANG_TEXT;
};

const BINARY_EXT = new Set(['png', 'jpg', 'gif', 'woff2', 'ico', 'pdf', 'zip', 'wasm']);

const WORDS = [
  'auth',
  'billing',
  'cache',
  'config',
  'editor',
  'events',
  'export',
  'graph',
  'history',
  'import',
  'invoice',
  'layout',
  'loader',
  'markdown',
  'metrics',
  'notify',
  'parser',
  'payment',
  'preview',
  'queue',
  'render',
  'report',
  'router',
  'search',
  'session',
  'settings',
  'storage',
  'stream',
  'sync',
  'theme',
  'token',
  'upload',
  'user',
  'validate',
  'widget',
  'workspace',
];

const COMPONENTS = [
  'Button',
  'Card',
  'Dialog',
  'Dropdown',
  'Header',
  'Sidebar',
  'Table',
  'Tabs',
  'Toast',
  'Tooltip',
  'Avatar',
  'Breadcrumb',
  'Chart',
  'DatePicker',
  'FileTree',
  'Form',
  'Menu',
  'Pagination',
  'Select',
  'Spinner',
];

export interface RepoOptions {
  seed?: number;
  /** Extra generated packages; each adds about 160 entries. 0 gives about 1,500 entries. */
  extraPackages?: number;
  root?: string;
}

export function generateRepo(opts: RepoOptions = {}): MockRepo {
  const rnd = mulberry32(opts.seed ?? 7);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(rnd() * list.length)] as T;
  /** Log-normal-ish sizes around `median` bytes. */
  const size = (median: number, spread = 0.75) => {
    const u = Math.max(1e-6, rnd());
    const v = rnd();
    const z = Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
    return Math.max(40, Math.round(median * 0.55 * Math.exp(z * spread)));
  };
  const files = new Map<string, MockEntry>();
  const add = (path: string, bytes: number, kind = KIND_FILE) => {
    if (!files.has(path)) files.set(path, { path, kind, size: kind === KIND_FILE ? bytes : 0 });
  };
  const dirs = new Set<string>();
  const unscannedDirs = new Set<string>();
  const addDir = (path: string) => dirs.add(path);

  // Root files
  add('README.md', 9_800);
  add('CHANGELOG.md', 46_000);
  add('CONTRIBUTING.md', 5_200);
  add('LICENSE', 1_080);
  add('package.json', 3_400);
  add('package-lock.json', 812_000);
  add('pnpm-lock.yaml', 402_000);
  add('tsconfig.json', 900);
  add('biome.json', 700);
  add('.gitignore', 120);
  add('.ignore', 30);
  add('.repomixignore', 40);
  add('.editorconfig', 220);
  add('.env', 340);
  add('.env.example', 300);
  add('repomix.config.json', 520);
  add('debug.log', 88_000);
  add('Makefile', 2_300);
  add('docker-compose.yml', 1_900);
  add('Dockerfile', 1_100);

  // src: a TypeScript web app
  for (const area of ['components', 'features', 'hooks', 'lib', 'server', 'styles', 'utils', 'routes', 'store']) {
    const n = area === 'components' ? 90 : area === 'features' ? 0 : 28 + Math.floor(rnd() * 30);
    for (let k = 0; k < n; k++) {
      if (area === 'components') {
        const name = `${COMPONENTS[k % COMPONENTS.length]}${k >= COMPONENTS.length ? Math.floor(k / COMPONENTS.length) + 1 : ''}`;
        add(`src/components/${name}/${name}.tsx`, size(4_200));
        if (k % 3 === 0) add(`src/components/${name}/${name}.module.css`, size(1_400));
        if (k % 2 === 0) add(`src/components/${name}/index.ts`, size(120, 0.3));
      } else if (area === 'styles') {
        if (k < 12) add(`src/styles/${pick(WORDS)}-${k}.css`, size(2_600));
      } else {
        add(`src/${area}/${pick(WORDS)}${k}.ts`, size(area === 'server' ? 5_600 : 3_000));
      }
    }
  }
  for (const feature of ['billing', 'editor', 'onboarding', 'reports', 'search', 'settings', 'sharing']) {
    const n = 14 + Math.floor(rnd() * 16);
    for (let k = 0; k < n; k++) {
      const sub = pick(['api', 'components', 'model', 'hooks']);
      add(`src/features/${feature}/${sub}/${pick(WORDS)}${k}.${sub === 'components' ? 'tsx' : 'ts'}`, size(3_800));
    }
    add(`src/features/${feature}/index.ts`, size(300, 0.3));
  }
  add('src/generated/schema.ts', 640_000);
  add('src/generated/graphql.ts', 280_000);
  add('src/main.tsx', 1_800);
  add('src/app.tsx', 6_200);

  // tests
  for (let k = 0; k < 150; k++) add(`tests/unit/${pick(WORDS)}${k}.test.ts`, size(3_600));
  for (let k = 0; k < 24; k++) add(`tests/e2e/${pick(WORDS)}-${k}.spec.ts`, size(5_200));
  for (let k = 0; k < 30; k++) add(`tests/fixtures/snapshots/${pick(WORDS)}${k}.snap`, size(9_000));
  for (let k = 0; k < 12; k++) add(`tests/fixtures/data/${pick(WORDS)}${k}.json`, size(14_000));

  // monorepo packages
  const packages = ['api', 'web', 'shared', 'cli'];
  for (let p = 0; p < (opts.extraPackages ?? 0); p++) packages.push(`pkg-${String(p).padStart(3, '0')}`);
  for (const pkg of packages) {
    const base = `packages/${pkg}`;
    add(`${base}/package.json`, size(900, 0.3));
    add(`${base}/README.md`, size(2_400));
    add(`${base}/tsconfig.json`, 400);
    const n = pkg === 'api' ? 70 : pkg === 'web' ? 60 : pkg.startsWith('pkg-') ? 150 : 30;
    for (let k = 0; k < n; k++) {
      const sub = pick(['src', 'src', 'src/handlers', 'src/models', 'src/util', 'test']);
      add(`${base}/${sub}/${pick(WORDS)}${k}${sub === 'test' ? '.test' : ''}.ts`, size(3_300));
    }
    addDir(`${base}/node_modules`);
    unscannedDirs.add(`${base}/node_modules`);
    if (pkg === 'web' || pkg === 'api') {
      addDir(`${base}/dist`);
      unscannedDirs.add(`${base}/dist`);
    }
  }

  // services in Go and a Rust crate
  for (let k = 0; k < 46; k++)
    add(`services/billing/${pick(['internal', 'cmd', 'pkg'])}/${pick(WORDS)}${k}.go`, size(5_400));
  add('services/billing/go.mod', 600);
  add('services/billing/go.sum', 48_000);
  for (let k = 0; k < 34; k++) add(`crates/parser/src/${pick(WORDS)}${k}.rs`, size(6_800));
  add('crates/parser/Cargo.toml', 700);
  add('crates/parser/Cargo.lock', 61_000);

  // scripts in Python
  for (let k = 0; k < 26; k++) add(`scripts/${pick(WORDS)}_${k}.py`, size(3_100));
  add('scripts/requirements.txt', 400);

  // docs
  for (let k = 0; k < 64; k++)
    add(`docs/${pick(['guide', 'reference', 'api', 'adr'])}/${pick(WORDS)}-${k}.md`, size(6_400));
  for (let k = 0; k < 22; k++) add(`docs/archive/${pick(WORDS)}-${k}.md`, size(7_800));
  add('docs/images/architecture.svg', 92_000);
  add('docs/images/flow.svg', 74_000);

  // assets: binary files Repomix skips
  for (let k = 0; k < 28; k++) add(`public/images/${pick(WORDS)}-${k}.png`, size(84_000));
  for (const f of ['inter-regular.woff2', 'inter-bold.woff2', 'jetbrains-mono.woff2']) add(`public/fonts/${f}`, 96_000);
  add('public/favicon.ico', 15_000);
  add('public/robots.txt', 80);
  add('public/legacy-latin1.txt', 3_000);

  // data, including one file over Repomix's 50 MB limit
  add('data/seed/customers.csv', 3_800_000);
  add('data/seed/orders.ndjson', 12_400_000);
  add('data/seed/products.json', 920_000);
  add('data/dump/full-export.sql', 64_000_000);
  add('data/README.md', 1_400);

  // folders that are listed but never read
  for (const dir of ['node_modules', 'dist', 'coverage', '.git', 'tmp']) {
    addDir(dir);
    unscannedDirs.add(dir);
  }
  add('latest', 0, KIND_SYMLINK);

  // Every ancestor folder of every file
  for (const f of files.values()) {
    let at = f.path.lastIndexOf('/');
    while (at > 0) {
      dirs.add(f.path.slice(0, at));
      at = f.path.lastIndexOf('/', at - 1);
    }
  }
  for (const u of unscannedDirs) {
    let at = u.lastIndexOf('/');
    while (at > 0) {
      dirs.add(u.slice(0, at));
      at = u.lastIndexOf('/', at - 1);
    }
  }
  const entries: MockEntry[] = [...files.values()];
  for (const d of dirs) entries.push({ path: d, kind: KIND_DIR, size: 0 });
  entries.sort((a, b) => comparePaths(a.path, b.path));

  const n = entries.length;
  const paths = entries.map((e) => e.path);
  const kinds = new Uint8Array(n);
  const sizes = new Float64Array(n);
  const parent = new Int32Array(n).fill(-1);
  const indexOf = new Map<string, number>();
  const defaultHit = new Uint8Array(n);
  const gitHit = new Uint8Array(n);
  const dotHit = new Uint8Array(n);
  const repoHit = new Uint8Array(n);
  const unscanned = new Uint8Array(n);
  const special = new Uint8Array(n);
  const lang = new Uint8Array(n);
  const jitter = new Float32Array(n);
  const defaults = DEFAULT_IGNORE_PATTERNS.map((p) => p);

  for (let i = 0; i < n; i++) {
    const e = entries[i] as MockEntry;
    kinds[i] = e.kind;
    sizes[i] = e.size;
    indexOf.set(e.path, i);
    const slash = e.path.lastIndexOf('/');
    if (slash > 0) parent[i] = indexOf.get(e.path.slice(0, slash)) ?? -1;
    const isDir = e.kind === KIND_DIR;
    if (defaults.some((p) => globMatches(p, e.path))) defaultHit[i] = 1;
    if (GITIGNORE_LINES.some((l) => gitignoreMatches(l, e.path, isDir))) gitHit[i] = 1;
    if (DOTIGNORE_LINES.some((l) => gitignoreMatches(l, e.path, isDir))) dotHit[i] = 1;
    if (REPOMIXIGNORE_LINES.some((l) => gitignoreMatches(l, e.path, isDir))) repoHit[i] = 1;
    if (unscannedDirs.has(e.path)) unscanned[i] = 1;
    const ext = e.path.slice(e.path.lastIndexOf('.') + 1).toLowerCase();
    if (e.kind === KIND_FILE && BINARY_EXT.has(ext)) special[i] = 1;
    if (e.path === 'public/legacy-latin1.txt') special[i] = 2;
    lang[i] = extLang(e.path);
    let h = 2166136261;
    for (let k = 0; k < e.path.length; k++) h = Math.imul(h ^ e.path.charCodeAt(k), 16777619);
    jitter[i] = ((h >>> 0) % 1000) / 1000;
  }
  return {
    root: opts.root ?? '/home/dev/projects/acme-studio',
    paths,
    kinds,
    sizes,
    parent,
    defaultHit,
    gitHit,
    dotHit,
    repoHit,
    unscanned,
    special,
    lang,
    jitter,
  };
}
