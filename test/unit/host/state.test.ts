import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { formatOf, globalConfigDirs, parseConfigText, pickConfigFile } from '../../../src/host/configDiscovery';
import { buildCandidates, candidateContaining, labelFor, winningConfig } from '../../../src/host/rootModel';
import { engineOptionsOf, readSettings, uiPrefsOf } from '../../../src/host/settingsModel';
import { budgetOf, historyStateOf, mergeStatus, parseBudget, scopeTotals } from '../../../src/host/stateModel';
import {
  KIND_DIR,
  KIND_FILE,
  R_CUSTOM,
  R_INCLUDE_MISS,
  type ScopeData,
  T_ESTIMATE,
  T_EXACT,
  T_PENDING,
  type TokenData,
  type UniverseData,
} from '../../../src/shared/model';

const defaults = readSettings(() => undefined);

describe('readSettings', () => {
  it('uses the package.json defaults for missing values', () => {
    expect(defaults).toMatchObject({
      writeMode: 'auto',
      createFile: 'ask',
      newFileName: 'repomix.config.json',
      addSchemaReference: true,
      keepDefaultValues: false,
      excludeTarget: 'customPatterns',
      maxFiles: 50000,
      budgetWarnAtPercent: 80,
      packRunner: 'builtin',
      terminalCommand: 'npx --yes repomix',
      notification: 'whenHidden',
      statusBarEnabled: true,
    });
  });

  it('falls back on wrong types and clamps numbers', () => {
    const values: Record<string, unknown> = {
      'config.writeMode': 'sometimes',
      'scan.maxFiles': 10,
      'budget.warnAtPercent': 500,
      'pack.terminalCommand': '   ',
      'ui.animations': 'yes',
    };
    const settings = readSettings((key) => values[key]);
    expect(settings.writeMode).toBe('auto');
    expect(settings.maxFiles).toBe(1000);
    expect(settings.budgetWarnAtPercent).toBe(100);
    expect(settings.terminalCommand).toBe('npx --yes repomix');
    expect(settings.animations).toBe(true);
  });

  it('keeps only known hint codes in scope.hiddenHints, in declared order', () => {
    expect(readSettings(() => undefined).hiddenHints).toEqual([]);
    expect(readSettings((key) => (key === 'scope.hiddenHints' ? 'root-only' : undefined)).hiddenHints).toEqual([]);
    const values: Record<string, unknown> = { 'scope.hiddenHints': ['duplicate', 'nope', 'root-only', 7] };
    expect(readSettings((key) => values[key]).hiddenHints).toEqual(['root-only', 'duplicate']);
  });

  it('derives UI prefs and engine options', () => {
    const settings = readSettings(
      (key) =>
        ({ 'transforms.measure': 'onDemand', 'tokens.excludedFiles': 'estimate', 'scope.verifyWithRepomix': false })[
          key
        ],
    );
    expect(uiPrefsOf(settings)).toEqual({
      writeMode: 'auto',
      numberFormat: 'compact',
      showAdvanced: false,
      animations: true,
      openFileOnClick: false,
      excludeTarget: 'customPatterns',
      measure: 'onDemand',
      packMode: 'file',
      hiddenHints: [],
    });
    expect(engineOptionsOf(settings)).toEqual({
      maxFiles: 50000,
      countExcluded: 'estimate',
      verify: false,
      autoMeasureMaxFiles: 0,
    });
    expect(engineOptionsOf(defaults).autoMeasureMaxFiles).toBe(3000);
  });
});

describe('budgetOf', () => {
  it('prefers output.tokenBudget from the config', () => {
    expect(budgetOf({ output: { tokenBudget: 1000 } }, { ...defaults, budgetFallbackLimit: 5 })).toEqual({
      limit: 1000,
      source: 'config',
      warnAt: 0.8,
    });
  });

  it('falls back to the setting, then to no budget', () => {
    expect(budgetOf({}, { ...defaults, budgetFallbackLimit: 5 })).toMatchObject({ limit: 5, source: 'setting' });
    expect(budgetOf({ output: { tokenBudget: 0 } }, defaults)).toMatchObject({ limit: 0, source: 'none' });
  });
});

describe('parseBudget', () => {
  it('reads plain, grouped and suffixed numbers', () => {
    expect(parseBudget('200000')).toBe(200000);
    expect(parseBudget('200,000')).toBe(200000);
    expect(parseBudget('150k')).toBe(150000);
    expect(parseBudget('1.5M')).toBe(1500000);
    expect(parseBudget('0')).toBe(0);
  });

  it('rejects other text', () => {
    expect(parseBudget('lots')).toBeUndefined();
    expect(parseBudget('-5')).toBeUndefined();
    expect(parseBudget('')).toBeUndefined();
  });
});

describe('scopeTotals', () => {
  const universe: UniverseData = {
    rev: 1,
    root: '/r',
    paths: ['src', 'src/a.ts', 'src/b.ts', 'c.ts', 'd.ts'],
    kinds: new Uint8Array([KIND_DIR, KIND_FILE, KIND_FILE, KIND_FILE, KIND_FILE]),
    sizes: new Float64Array(5),
    truncated: false,
  };
  const scope: ScopeData = {
    universeRev: 1,
    rev: 1,
    flags: new Uint16Array([0, 0, 0, R_CUSTOM, R_INCLUDE_MISS]),
    levels: new Uint8Array(5),
    rules: {},
    sources: {},
  };
  const tokens: TokenData = {
    universeRev: 1,
    rev: 1,
    tokens: new Uint32Array([0, 100, 50, 999, 999]),
    states: new Uint8Array([0, T_EXACT, T_ESTIMATE, T_EXACT, T_EXACT]),
  };

  it('sums files and tokens in scope', () => {
    expect(scopeTotals(universe, scope, tokens)).toEqual({ files: 2, tokens: 150, pending: 0, estimated: true });
  });

  it('counts pending files', () => {
    const pending = { ...tokens, states: new Uint8Array([0, T_PENDING, T_EXACT, 0, 0]) };
    expect(scopeTotals(universe, scope, pending)?.pending).toBe(1);
    expect(scopeTotals(universe, scope, undefined)).toEqual({ files: 2, tokens: 0, pending: 2, estimated: false });
  });

  it('returns nothing for mismatched revisions', () => {
    expect(scopeTotals(universe, { ...scope, universeRev: 2 }, tokens)).toBeUndefined();
    expect(scopeTotals(undefined, scope, tokens)).toBeUndefined();
  });
});

describe('historyStateOf', () => {
  it('labels the next undo and redo', () => {
    expect(historyStateOf([{ label: 'a' }, { label: 'b' }], [{ label: 'c' }])).toEqual({
      canUndo: true,
      canRedo: true,
      undoLabel: 'b',
      redoLabel: 'c',
    });
    expect(historyStateOf([], [])).toEqual({ canUndo: false, canRedo: false });
  });
});

describe('config discovery', () => {
  it('picks the file Repomix would use and lists the shadowed ones', () => {
    expect(pickConfigFile(['repomix.config.json', 'README.md', 'repomix.config.ts'])).toEqual({
      file: 'repomix.config.ts',
      shadowed: ['repomix.config.json'],
    });
    expect(pickConfigFile(['package.json'])).toEqual({ shadowed: [] });
  });

  it('knows the formats', () => {
    expect(formatOf('repomix.config.json')).toBe('json');
    expect(formatOf('repomix.config.jsonc')).toBe('jsonc');
    expect(formatOf('repomix.config.json5')).toBe('json5');
    expect(formatOf('repomix.config.mts')).toBe('script');
  });

  it('lists global config folders per platform', () => {
    expect(globalConfigDirs({ XDG_CONFIG_HOME: '/x' }, 'linux', '/home/u')).toEqual([
      path.join('/x', 'repomix'),
      path.join('/home/u', '.config', 'repomix'),
    ]);
    expect(globalConfigDirs({}, 'darwin', '/Users/u')).toEqual([path.join('/Users/u', '.config', 'repomix')]);
    expect(globalConfigDirs({ LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local' }, 'win32', 'C:\\Users\\u')).toEqual([
      'C:\\Users\\u\\AppData\\Local\\Repomix',
    ]);
  });

  it('parses JSON with comments as editable', () => {
    expect(parseConfigText('{ // c\n "include": ["a"], }')).toEqual({ config: { include: ['a'] }, editable: true });
    expect(parseConfigText('')).toEqual({ config: {}, editable: true });
  });

  it('reads JSON5-only syntax but does not edit it', () => {
    expect(parseConfigText("{ include: ['a'] }")).toEqual({
      config: { include: ['a'] },
      editable: false,
      readonlyReason: 'json5',
    });
  });

  it('reports unreadable configs', () => {
    expect(parseConfigText('{ nope')).toMatchObject({ config: {}, editable: false, readonlyReason: 'invalid' });
    expect(parseConfigText('[1]')).toMatchObject({
      readonlyReason: 'invalid',
      error: 'The config must be a JSON object.',
    });
  });
});

describe('root candidates', () => {
  const ws = path.resolve('/ws');
  const folders = [
    { name: 'app', path: path.join(ws, 'app') },
    { name: 'lib', path: path.join(ws, 'lib') },
  ];

  it('lists workspace folders first, then nested config folders', () => {
    const candidates = buildCandidates(folders, [
      path.join(ws, 'lib', 'repomix.config.json'),
      path.join(ws, 'app', 'packages', 'api', 'repomix.config.ts'),
      path.join(ws, 'app', 'packages', 'api', 'repomix.config.json'),
      path.join(ws, 'app', 'notes.json'),
    ]);
    expect(candidates).toEqual([
      { path: path.join(ws, 'app'), label: 'app' },
      { path: path.join(ws, 'lib'), label: 'lib', configFile: 'repomix.config.json' },
      { path: path.join(ws, 'app', 'packages', 'api'), label: 'app/packages/api', configFile: 'repomix.config.ts' },
    ]);
  });

  it('keeps hand-picked folders, also outside the workspace', () => {
    const outside = path.resolve('/elsewhere/x');
    const candidates = buildCandidates(folders, [], [path.join(ws, 'app', 'sub'), outside]);
    expect(candidates.map((c) => c.label)).toEqual(['app', 'lib', 'app/sub', 'x']);
  });

  it('labels and finds the deepest containing candidate', () => {
    expect(labelFor(folders, path.join(ws, 'lib', 'a', 'b'))).toBe('lib/a/b');
    const candidates = buildCandidates(folders, [path.join(ws, 'app', 'pkg', 'repomix.config.json')]);
    expect(candidateContaining(candidates, path.join(ws, 'app', 'pkg', 'src', 'x.ts'))?.label).toBe('app/pkg');
    expect(candidateContaining(candidates, path.join(ws, 'app', 'y.ts'))?.label).toBe('app');
    expect(candidateContaining(candidates, path.resolve('/nowhere'))).toBeUndefined();
  });

  it('picks the winning config name', () => {
    expect(winningConfig(['repomix.config.jsonc', 'repomix.config.json5'])).toBe('repomix.config.json5');
  });
});

describe('mergeStatus', () => {
  it('keeps the version and verification, and drops finished progress', () => {
    const current = {
      phase: 'scanning' as const,
      verify: 'pending' as const,
      repomixVersion: '1.19.0',
      counting: { done: 1, total: 4 },
    };
    expect(mergeStatus(current, { phase: 'ready' })).toEqual({
      phase: 'ready',
      verify: 'pending',
      repomixVersion: '1.19.0',
    });
  });

  it('keeps mismatch details until verification changes', () => {
    const detail = { missing: ['a'], extra: [] };
    const mismatch = mergeStatus(
      { phase: 'ready', verify: 'pending' },
      { phase: 'ready', verify: 'mismatch', verifyDetail: detail },
    );
    expect(mismatch.verifyDetail).toEqual(detail);
    expect(mergeStatus(mismatch, { phase: 'ready', counting: { done: 0, total: 1 } }).verifyDetail).toEqual(detail);
    expect(mergeStatus(mismatch, { phase: 'ready', verify: 'ok' }).verifyDetail).toBeUndefined();
  });

  it('remembers the scan limit', () => {
    const limited = mergeStatus({ phase: 'scanning', verify: 'off' }, { phase: 'ready', limitHit: 50000 });
    expect(mergeStatus(limited, { phase: 'ready' }).limitHit).toBe(50000);
  });
});
