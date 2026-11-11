// What a rule or an ignore source does, in files and tokens, read from its sets and the token arrays.
import {
  type Bits,
  EXCLUDE_MASK,
  KIND_DIR,
  KIND_FILE,
  R_UNSCANNED,
  type RuleSets,
  type ScopeData,
  T_ESTIMATE,
  T_EXACT,
  T_PENDING,
  type TokenData,
  type UniverseData,
} from '../../../shared/model';
import { scopeMatches, tokensMatch } from '../../state/derive';

export interface RuleFigures {
  /** Files the pattern matches on its own. */
  matchFiles: number;
  /** Folders in the match that the scan never read (their files are unknown). */
  matchUnscanned: number;
  /** Files whose state the rule decides (its `effect`). */
  effectFiles: number;
  /**
   * Signed change, from the rule's point of view: for a rule that is on, what it does by being on; for a rule
   * that is off, what switching it on would do. Positive = files come into scope.
   */
  files: number;
  tokens: number;
  /** Files of the effect still waiting for a count, or counted by estimate. */
  approximate: boolean;
}

export const EMPTY_FIGURES: RuleFigures = {
  matchFiles: 0,
  matchUnscanned: 0,
  effectFiles: 0,
  files: 0,
  tokens: 0,
  approximate: false,
};

/** Calls `fn` for every set bit below `limit`. */
function eachBit(bits: Bits, limit: number, fn: (i: number) => void) {
  const bytes = Math.min(bits.length, (limit + 7) >> 3);
  for (let b = 0; b < bytes; b++) {
    let v = bits[b] as number;
    while (v) {
      const low = v & -v;
      const i = (b << 3) + (31 - Math.clz32(low));
      if (i < limit) fn(i);
      v ^= low;
    }
  }
}

/**
 * Figures for one rule. `enabled` decides the point of view (see `RuleFigures.files`). Level rules have no
 * sign: their effect is a change of detail, so `files` and `tokens` count the affected files in scope.
 */
export function ruleFigures(
  sets: RuleSets | undefined,
  universe: UniverseData | undefined,
  scope: ScopeData | undefined,
  tokens: TokenData | undefined,
  enabled: boolean,
  level = false,
): RuleFigures {
  if (!sets || !universe || !scopeMatches(universe, scope)) return EMPTY_FIGURES;
  const { kinds } = universe;
  const n = kinds.length;
  const flags = scope.flags;
  const hasTokens = tokensMatch(universe, tokens);
  const counts = hasTokens ? tokens.tokens : undefined;
  const states = hasTokens ? tokens.states : undefined;
  const out: RuleFigures = { ...EMPTY_FIGURES };
  eachBit(sets.match, n, (i) => {
    const kind = kinds[i];
    if (kind === KIND_FILE) out.matchFiles++;
    else if (kind === KIND_DIR && ((flags[i] as number) & R_UNSCANNED) !== 0) out.matchUnscanned++;
  });
  eachBit(sets.effect, n, (i) => {
    if (kinds[i] !== KIND_FILE) return;
    out.effectFiles++;
    const inScope = ((flags[i] as number) & EXCLUDE_MASK) === 0;
    const state = states ? (states[i] as number) : T_PENDING;
    const count = counts && (state === T_EXACT || state === T_ESTIMATE) ? (counts[i] as number) : 0;
    if (state === T_PENDING || state === T_ESTIMATE) out.approximate = true;
    if (level) {
      out.files++;
      out.tokens += count;
      return;
    }
    // On: a file in scope is there because of the rule (+), a file out is kept out by it (−).
    // Off: switching it on flips each file, so the signs swap.
    const sign = inScope === enabled ? 1 : -1;
    out.files += sign;
    out.tokens += sign * count;
  });
  return out;
}

export interface SourceFigures {
  /** Files the source excludes, and unread folders below it. */
  hides: number;
  hidesUnscanned: number;
  /** Files only this source excludes. */
  alone: number;
  aloneTokens: number;
}

export function sourceFigures(
  sets: RuleSets | undefined,
  universe: UniverseData | undefined,
  scope: ScopeData | undefined,
  tokens: TokenData | undefined,
): SourceFigures | undefined {
  if (!sets || !universe || !scopeMatches(universe, scope)) return undefined;
  const f = ruleFigures(sets, universe, scope, tokens, true);
  return { hides: f.matchFiles, hidesUnscanned: f.matchUnscanned, alone: f.effectFiles, aloneTokens: -f.tokens };
}

/** Frontier folders worth mentioning: everything except the usual heavy folders nobody wants to read. */
export const notableFrontier = (frontier: readonly string[] | undefined): string[] =>
  (frontier ?? []).filter((f) => {
    const name = f.slice(f.lastIndexOf('/') + 1);
    return name !== '.git' && name !== 'node_modules';
  });
