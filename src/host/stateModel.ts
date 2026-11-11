// Pure pieces of the panel state that the controller assembles.
import { getAt } from '../shared/configOps';
import type { EngineStatusEvent } from '../shared/engineProtocol';
import {
  type BudgetInfo,
  type EngineStatus,
  EXCLUDE_MASK,
  type HistoryState,
  KIND_FILE,
  type RepomixConfig,
  type ScopeData,
  T_ESTIMATE,
  T_PENDING,
  type TokenData,
  type UniverseData,
} from '../shared/model';
import type { StudioSettings } from './settingsModel';

/** `output.tokenBudget` from the effective config wins over the extension's fallback setting. */
export function budgetOf(config: RepomixConfig, settings: StudioSettings): BudgetInfo {
  const warnAt = Math.min(1, Math.max(0.01, settings.budgetWarnAtPercent / 100));
  const configured = getAt(config, 'output.tokenBudget');
  if (typeof configured === 'number' && Number.isFinite(configured) && configured > 0) {
    return { limit: configured, source: 'config', warnAt };
  }
  if (settings.budgetFallbackLimit > 0) return { limit: settings.budgetFallbackLimit, source: 'setting', warnAt };
  return { limit: 0, source: 'none', warnAt };
}

/** Parses a budget typed by the user: `200000`, `200,000`, `200k`, `1.5M`. */
export function parseBudget(text: string): number | undefined {
  const match = /^\s*([\d.,_ ]+)\s*([kKmM]?)\s*$/.exec(text);
  if (!match) return undefined;
  const value = Number((match[1] as string).replace(/[,_ ]/g, ''));
  if (!Number.isFinite(value)) return undefined;
  const scale = { k: 1e3, K: 1e3, m: 1e6, M: 1e6 }[match[2] as string] ?? 1;
  const result = Math.round(value * scale);
  return result >= 0 ? result : undefined;
}

export interface ScopeTotals {
  files: number;
  tokens: number;
  /** Files in scope whose count is still pending. */
  pending: number;
  /** True when estimated counts are part of the total. */
  estimated: boolean;
}

/** Files and tokens in scope, as the status bar shows them. Mismatched revisions count as no data. */
export function scopeTotals(universe?: UniverseData, scope?: ScopeData, tokens?: TokenData): ScopeTotals | undefined {
  if (!universe || !scope || scope.universeRev !== universe.rev) return undefined;
  const useTokens = tokens && tokens.universeRev === universe.rev ? tokens : undefined;
  const totals: ScopeTotals = { files: 0, tokens: 0, pending: 0, estimated: false };
  for (let i = 0; i < universe.paths.length; i++) {
    if (universe.kinds[i] !== KIND_FILE || ((scope.flags[i] ?? 0) & EXCLUDE_MASK) !== 0) continue;
    totals.files++;
    if (!useTokens) {
      totals.pending++;
      continue;
    }
    totals.tokens += useTokens.tokens[i] ?? 0;
    const state = useTokens.states[i];
    if (state === T_PENDING) totals.pending++;
    else if (state === T_ESTIMATE) totals.estimated = true;
  }
  return totals;
}

export const historyStateOf = (
  undo: readonly { label: string }[],
  redo: readonly { label: string }[],
): HistoryState => {
  const last = undo[undo.length - 1];
  const next = redo[redo.length - 1];
  return {
    canUndo: !!last,
    canRedo: !!next,
    ...(last ? { undoLabel: last.label } : {}),
    ...(next ? { redoLabel: next.label } : {}),
  };
};

/** Applies a status event. Fields the event leaves out keep their value, except progress and errors. */
export function mergeStatus(current: EngineStatus, event: EngineStatusEvent): EngineStatus {
  const { phase, error, counting, verify, verifyDetail, limitHit } = event;
  const next: EngineStatus = {
    phase,
    verify: verify ?? current.verify,
    ...(current.repomixVersion ? { repomixVersion: current.repomixVersion } : {}),
    ...(error ? { error } : {}),
    ...(counting ? { counting } : {}),
  };
  const detail = verifyDetail ?? (verify === undefined ? current.verifyDetail : undefined);
  if (detail && next.verify === 'mismatch') next.verifyDetail = detail;
  const limit = limitHit ?? current.limitHit;
  if (limit !== undefined) next.limitHit = limit;
  return next;
}
