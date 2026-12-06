// Typed view of every `repomixStudio.*` setting declared in package.json, plus the values derived from them.
// Pure: `readSettings` takes a getter so it can be tested without VS Code.
import type { EngineOptions } from '../shared/engineProtocol';
import type { UiPrefs } from '../shared/model';
import { HINT_CODES } from '../shared/patterns';

export interface StudioSettings {
  writeMode: 'auto' | 'manual';
  createFile: 'ask' | 'always' | 'never';
  newFileName: 'repomix.config.json' | 'repomix.config.jsonc';
  addSchemaReference: boolean;
  keepDefaultValues: boolean;
  excludeTarget: 'customPatterns' | 'repomixignore';
  rememberDisabledPatterns: boolean;
  verifyWithRepomix: boolean;
  openFileOnClick: boolean;
  hiddenHints: string[];
  watchFiles: boolean;
  scanOnStartup: boolean;
  maxFiles: number;
  excludedFiles: 'exact' | 'estimate';
  numberFormat: 'compact' | 'full';
  budgetFallbackLimit: number;
  budgetWarnAtPercent: number;
  measure: 'auto' | 'onDemand';
  autoMeasureMaxFiles: number;
  packDefaultMode: 'file' | 'clipboard' | 'both';
  scopeEditorLocation: 'active' | 'beside';
  packRunner: 'builtin' | 'terminal';
  terminalCommand: string;
  afterPack: 'nothing' | 'open' | 'copy' | 'reveal';
  notification: 'whenHidden' | 'always' | 'never';
  enableFileProcessors: boolean;
  showAdvancedSettings: boolean;
  animations: boolean;
  statusBarEnabled: boolean;
}

type Spec =
  | { key: string; kind: 'enum'; values: readonly string[]; fallback: string }
  | { key: string; kind: 'boolean'; fallback: boolean }
  | { key: string; kind: 'number'; fallback: number; min?: number; max?: number }
  | { key: string; kind: 'string'; fallback: string }
  | { key: string; kind: 'list'; values: readonly string[]; fallback: readonly string[] };

/** Setting id (without the `repomixStudio.` prefix), type and default, mirroring package.json. */
export const SETTING_SPECS: Record<keyof StudioSettings, Spec> = {
  writeMode: { key: 'config.writeMode', kind: 'enum', values: ['auto', 'manual'], fallback: 'auto' },
  createFile: { key: 'config.createFile', kind: 'enum', values: ['ask', 'always', 'never'], fallback: 'ask' },
  newFileName: {
    key: 'config.newFileName',
    kind: 'enum',
    values: ['repomix.config.json', 'repomix.config.jsonc'],
    fallback: 'repomix.config.json',
  },
  addSchemaReference: { key: 'config.addSchemaReference', kind: 'boolean', fallback: true },
  keepDefaultValues: { key: 'config.keepDefaultValues', kind: 'boolean', fallback: false },
  excludeTarget: {
    key: 'scope.excludeTarget',
    kind: 'enum',
    values: ['customPatterns', 'repomixignore'],
    fallback: 'customPatterns',
  },
  rememberDisabledPatterns: { key: 'scope.rememberDisabledPatterns', kind: 'boolean', fallback: true },
  verifyWithRepomix: { key: 'scope.verifyWithRepomix', kind: 'boolean', fallback: true },
  openFileOnClick: { key: 'scope.openFileOnClick', kind: 'boolean', fallback: false },
  hiddenHints: { key: 'scope.hiddenHints', kind: 'list', values: HINT_CODES, fallback: [] },
  watchFiles: { key: 'scan.watchFiles', kind: 'boolean', fallback: true },
  scanOnStartup: { key: 'scan.onStartup', kind: 'boolean', fallback: false },
  maxFiles: { key: 'scan.maxFiles', kind: 'number', fallback: 50000, min: 1000 },
  excludedFiles: { key: 'tokens.excludedFiles', kind: 'enum', values: ['exact', 'estimate'], fallback: 'exact' },
  numberFormat: { key: 'tokens.numberFormat', kind: 'enum', values: ['compact', 'full'], fallback: 'compact' },
  budgetFallbackLimit: { key: 'budget.fallbackLimit', kind: 'number', fallback: 0, min: 0 },
  budgetWarnAtPercent: { key: 'budget.warnAtPercent', kind: 'number', fallback: 80, min: 1, max: 100 },
  measure: { key: 'transforms.measure', kind: 'enum', values: ['auto', 'onDemand'], fallback: 'auto' },
  autoMeasureMaxFiles: { key: 'transforms.autoMeasureMaxFiles', kind: 'number', fallback: 3000, min: 0 },
  packDefaultMode: { key: 'pack.defaultMode', kind: 'enum', values: ['file', 'clipboard', 'both'], fallback: 'file' },
  scopeEditorLocation: {
    key: 'ui.scopeEditorLocation',
    kind: 'enum',
    values: ['active', 'beside'],
    fallback: 'active',
  },
  packRunner: { key: 'pack.runner', kind: 'enum', values: ['builtin', 'terminal'], fallback: 'builtin' },
  terminalCommand: { key: 'pack.terminalCommand', kind: 'string', fallback: 'npx --yes repomix' },
  afterPack: {
    key: 'pack.afterPack',
    kind: 'enum',
    values: ['nothing', 'open', 'copy', 'reveal'],
    fallback: 'nothing',
  },
  notification: {
    key: 'pack.notification',
    kind: 'enum',
    values: ['whenHidden', 'always', 'never'],
    fallback: 'whenHidden',
  },
  enableFileProcessors: { key: 'pack.enableFileProcessors', kind: 'boolean', fallback: false },
  showAdvancedSettings: { key: 'ui.showAdvancedSettings', kind: 'boolean', fallback: false },
  animations: { key: 'ui.animations', kind: 'boolean', fallback: true },
  statusBarEnabled: { key: 'statusBar.enabled', kind: 'boolean', fallback: true },
};

const coerce = (spec: Spec, value: unknown): unknown => {
  switch (spec.kind) {
    case 'enum':
      return typeof value === 'string' && spec.values.includes(value) ? value : spec.fallback;
    case 'boolean':
      return typeof value === 'boolean' ? value : spec.fallback;
    case 'string':
      return typeof value === 'string' && value.trim() !== '' ? value : spec.fallback;
    case 'list':
      return Array.isArray(value) ? spec.values.filter((v) => value.includes(v)) : [...spec.fallback];
    case 'number': {
      if (typeof value !== 'number' || !Number.isFinite(value)) return spec.fallback;
      return Math.min(spec.max ?? Number.POSITIVE_INFINITY, Math.max(spec.min ?? Number.NEGATIVE_INFINITY, value));
    }
  }
};

/** Reads every setting through `get` (a key without prefix → raw value) and falls back on bad values. */
export function readSettings(get: (key: string) => unknown): StudioSettings {
  const out: Record<string, unknown> = {};
  for (const [name, spec] of Object.entries(SETTING_SPECS)) out[name] = coerce(spec, get(spec.key));
  return out as unknown as StudioSettings;
}

export const uiPrefsOf = (s: StudioSettings): UiPrefs => ({
  writeMode: s.writeMode,
  numberFormat: s.numberFormat,
  showAdvanced: s.showAdvancedSettings,
  animations: s.animations,
  openFileOnClick: s.openFileOnClick,
  excludeTarget: s.excludeTarget,
  measure: s.measure,
  packMode: s.packDefaultMode,
  hiddenHints: s.hiddenHints,
});

export const engineOptionsOf = (s: StudioSettings): EngineOptions => ({
  maxFiles: Math.round(s.maxFiles),
  countExcluded: s.excludedFiles,
  verify: s.verifyWithRepomix,
  autoMeasureMaxFiles: s.measure === 'auto' ? Math.round(s.autoMeasureMaxFiles) : 0,
});
