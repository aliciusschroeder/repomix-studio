// Named states for the harness (`?scenario=`). Each builds a mock repository and a Studio state.
import { SECTIONS } from '../../shared/catalog';
import { REPOMIX_SCHEMA_URL, type RepomixConfig, type StudioState } from '../../shared/model';
import type { UiState } from '../state/store';
import type { CapturedSnapshot, MockHost } from './mockHost';
import { generateRepo, type MockRepo } from './mockRepo';
import capture from './snapshots/repomix.json';

export interface ScenarioSetup {
  state: StudioState;
  repo: MockRepo | undefined;
  ui?: Partial<UiState>;
  /** Runs after the mock host computed its arrays (for results that depend on the numbers). */
  after?: (host: MockHost) => void;
}

const ROOT = '/home/dev/projects/acme-studio';

export const DEFAULT_CONFIG: RepomixConfig = {
  $schema: REPOMIX_SCHEMA_URL,
  output: { filePath: 'repomix-output.xml', style: 'xml', removeComments: true },
  ignore: { customPatterns: ['**/*.test.ts', 'data/**', 'src/generated/**', 'tests/fixtures/**'] },
};

export function baseState(config: RepomixConfig = DEFAULT_CONFIG): StudioState {
  return {
    rev: 1,
    workspace: {
      hasFolder: true,
      trusted: true,
      root: { path: ROOT, label: 'acme-studio', configFile: 'repomix.config.json' },
      candidates: [
        { path: `${ROOT}/packages/api`, label: 'acme-studio/packages/api' },
        { path: `${ROOT}/packages/web`, label: 'acme-studio/packages/web', configFile: 'repomix.config.json' },
      ],
    },
    source: {
      kind: 'file',
      scope: 'project',
      path: `${ROOT}/repomix.config.json`,
      fileName: 'repomix.config.json',
      format: 'json',
    },
    config: JSON.parse(JSON.stringify(config)),
    issues: [],
    pending: { mode: 'auto', count: 0 },
    rules: [],
    sources: [],
    history: { canUndo: false, canRedo: false },
    engine: { phase: 'ready', repomixVersion: '1.19.0', verify: 'ok' },
    pack: { running: false },
    transforms: {},
    budget: { limit: 0, source: 'none', warnAt: 0.8 },
    prefs: {
      writeMode: 'auto',
      numberFormat: 'compact',
      showAdvanced: false,
      animations: true,
      openFileOnClick: false,
      excludeTarget: 'customPatterns',
      measure: 'auto',
      packMode: 'file',
      hiddenHints: [],
    },
  };
}

const withBudget = (config: RepomixConfig, budget: number): RepomixConfig => ({
  ...config,
  output: { ...config.output, tokenBudget: budget },
});

const repoCache = new Map<number, MockRepo>();
const repo = (extraPackages = 0) => {
  let r = repoCache.get(extraPackages);
  if (!r) {
    r = generateRepo({ extraPackages, root: ROOT });
    repoCache.set(extraPackages, r);
  }
  return r;
};

const measured = (h: MockHost) => h.measureAll('done');

export const SCENARIOS: Record<string, () => ScenarioSetup> = {
  default: () => ({ state: baseState(withBudget(DEFAULT_CONFIG, 1_000_000)), repo: repo(), after: measured }),

  'no-folder': () => {
    const state = baseState({});
    state.workspace = { hasFolder: false, trusted: true, candidates: [] };
    state.source = { kind: 'none', scope: 'none' };
    state.engine = { phase: 'off', verify: 'off' };
    return { state, repo: undefined };
  },

  'no-config': () => {
    const state = baseState({});
    state.source = { kind: 'none', scope: 'none' };
    state.pending = { mode: 'session', count: 0 };
    return { state, repo: repo() };
  },

  'readonly-script': () => {
    const state = baseState(DEFAULT_CONFIG);
    state.source = {
      kind: 'readonly',
      scope: 'project',
      path: `${ROOT}/repomix.config.ts`,
      fileName: 'repomix.config.ts',
      format: 'script',
      readonlyReason: 'script',
      shadowed: ['repomix.config.json'],
    };
    state.pending = { mode: 'session', count: 2 };
    return { state, repo: repo(), after: measured };
  },

  'global-config': () => {
    const state = baseState({ output: { style: 'markdown', compress: true }, ignore: { customPatterns: ['**/*.md'] } });
    state.source = {
      kind: 'readonly',
      scope: 'global',
      path: '/home/dev/.config/repomix/repomix.config.json',
      fileName: 'repomix.config.json',
      format: 'json',
      readonlyReason: 'global',
    };
    state.pending = { mode: 'session', count: 0 };
    return { state, repo: repo(), after: measured };
  },

  'manual-pending': () => {
    const state = baseState(withBudget(DEFAULT_CONFIG, 1_000_000));
    state.prefs.writeMode = 'manual';
    state.pending = { mode: 'manual', count: 3 };
    return { state, repo: repo(), after: measured };
  },

  'session-pending': () => {
    const state = baseState({ output: { compress: true }, ignore: { customPatterns: ['data/**'] } });
    state.source = { kind: 'none', scope: 'none' };
    state.pending = { mode: 'session', count: 3 };
    return { state, repo: repo(), after: measured };
  },

  scanning: () => {
    const state = baseState(DEFAULT_CONFIG);
    state.engine = { phase: 'scanning', verify: 'off' };
    return { state, repo: undefined };
  },

  counting: () => ({
    state: baseState(withBudget(DEFAULT_CONFIG, 1_000_000)),
    repo: repo(),
    after: (h) => {
      h.pendingShare = 0.55;
      h.recompute();
      const total = h.inScopeTotals().files;
      h.state.engine = { ...h.state.engine, counting: { done: Math.round(total * 0.45), total } };
      h.measureAll('unknown');
    },
  }),

  packing: () => {
    const state = baseState(withBudget(DEFAULT_CONFIG, 1_000_000));
    state.pack = { running: true, mode: 'file', stage: 'Processing files' };
    return { state, repo: repo(), after: measured };
  },

  packed: () => ({
    state: baseState(withBudget(DEFAULT_CONFIG, 1_000_000)),
    repo: repo(),
    after: (h) => {
      measured(h);
      h.state.pack = { running: false, last: h.packResult('file') };
    },
  }),

  'packed-warnings': () => ({
    state: baseState(withBudget(DEFAULT_CONFIG, 400_000)),
    repo: repo(),
    after: (h) => {
      measured(h);
      const last = h.packResult('both');
      last.suspicious = [
        { path: 'src/server/session12.ts', messages: ['Possible AWS access key on line 41'] },
        { path: 'packages/api/src/handlers/payment3.ts', messages: ['Possible Stripe secret key on line 12'] },
        { path: 'scripts/deploy_settings_4.py', messages: ['Possible private key block on line 88'] },
      ];
      last.overBudget = { budget: 400_000, total: Math.max(last.totalTokens, 461_820) };
      last.stale = true;
      h.state.pack = { running: false, last };
    },
  }),

  'over-budget': () => ({ state: baseState(withBudget(DEFAULT_CONFIG, 200_000)), repo: repo(), after: measured }),

  'config-error': () => {
    const state = baseState({});
    state.source = {
      kind: 'readonly',
      scope: 'project',
      path: `${ROOT}/repomix.config.json`,
      fileName: 'repomix.config.json',
      format: 'json',
      readonlyReason: 'invalid',
      error: 'Unexpected token } in JSON at line 14, column 3',
    };
    state.issues = [{ path: '', message: 'The file is not valid JSON.', severity: 'error' }];
    return { state, repo: repo() };
  },

  'engine-error': () => {
    const state = baseState(withBudget(DEFAULT_CONFIG, 1_000_000));
    state.engine = {
      phase: 'error',
      verify: 'off',
      error: 'Engine process exited with code 134 after running out of memory.',
    };
    return { state, repo: repo(), after: measured };
  },

  'limit-hit': () => {
    const state = baseState(withBudget(DEFAULT_CONFIG, 1_000_000));
    state.engine = { phase: 'ready', verify: 'ok', limitHit: 50_000 };
    return { state, repo: repo(), after: measured };
  },

  'verify-mismatch': () => {
    const state = baseState(withBudget(DEFAULT_CONFIG, 1_000_000));
    state.engine = {
      phase: 'ready',
      verify: 'mismatch',
      verifyDetail: {
        missing: ['packages/web/src/legacy/[id]/page.tsx', 'packages/web/src/legacy/(auth)/layout.tsx'],
        extra: ['src/styles/theme-3.css'],
      },
    };
    return { state, repo: repo(), after: measured };
  },

  untrusted: () => {
    const state = baseState(withBudget(DEFAULT_CONFIG, 1_000_000));
    state.workspace.trusted = false;
    return { state, repo: repo(), after: measured };
  },

  'all-open': () => {
    const config: RepomixConfig = {
      ...withBudget(DEFAULT_CONFIG, 1_000_000),
      include: ['src/**', 'packages/**', 'docs/**/*.md', '*.md'],
      output: {
        filePath: 'out/[branch]/repomix-output.xml',
        style: 'xml',
        removeComments: true,
        headerText: 'Acme Studio: a web app with a Go billing service and a Rust parser. Review the API layer.',
        tokenBudget: 1_000_000,
        tokenCountTree: 50,
        patterns: [{ pattern: 'src/generated/**', directoryStructureOnly: true }],
        git: { includeLogs: true, includeLogsCount: 0 },
      },
      input: {
        processors: [
          { pattern: '**/*.ipynb', command: 'jupyter nbconvert --to script --stdout {file}', timeout: 30000 },
        ],
      },
    };
    const state = baseState(config);
    state.prefs.showAdvanced = true;
    state.issues = [{ path: 'output.git.includeLogsCount', message: 'Must be at least 1.', severity: 'error' }];
    return { state, repo: repo(), ui: { open: SECTIONS.map((s) => s.id) }, after: measured };
  },

  filter: () => ({
    state: baseState(withBudget(DEFAULT_CONFIG, 1_000_000)),
    repo: repo(),
    ui: { filterOpen: true, filter: 'line' },
    after: measured,
  }),

  /** A capture of the real engine and host on the Repomix repository itself. */
  real: () => {
    const snapshot = structuredClone(capture) as unknown as CapturedSnapshot;
    return {
      // The mock host rewrites the state it is constructed with; the capture is loaded untouched afterwards.
      state: structuredClone(snapshot.state),
      repo: undefined,
      after: (h) => h.loadSnapshot(snapshot),
    };
  },

  huge: () => ({
    state: baseState({ ...DEFAULT_CONFIG, ignore: { customPatterns: ['data/**', '**/*.test.ts'] } }),
    repo: repo(241),
    after: measured,
  }),
};

export const SCENARIO_NAMES = Object.keys(SCENARIOS);
