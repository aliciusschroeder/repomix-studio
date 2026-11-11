// Builders for the insights tests: universes from a compact file list, and a store fed with them.
import { bitSet, bitsNew } from '../../../../src/shared/bits';
import {
  KIND_DIR,
  KIND_FILE,
  type ScopeData,
  T_EXACT,
  type TokenData,
  type UniverseData,
} from '../../../../src/shared/model';
import type { WebToHost } from '../../../../src/shared/protocol';
import { baseState } from '../../../../src/webview/harness/scenarios';
import { comparePaths } from '../../../../src/webview/state/derive';
import { buildStructure, entryWeights } from '../../../../src/webview/state/insights';
import { createStore, type Store } from '../../../../src/webview/state/store';

export interface FileSpec {
  path: string;
  tokens?: number;
  flags?: number;
  state?: number;
  level?: number;
}

/** Universe, scope and tokens for files; parent folders are added and everything is sorted in universe order. */
export function makeRepo(files: FileSpec[], rev = 1, scopeRev = 1) {
  const byPath = new Map<string, FileSpec & { kind: number }>();
  for (const f of files) {
    byPath.set(f.path, { ...f, kind: KIND_FILE });
    let at = f.path.lastIndexOf('/');
    while (at > 0) {
      const dir = f.path.slice(0, at);
      if (!byPath.has(dir)) byPath.set(dir, { path: dir, kind: KIND_DIR });
      at = f.path.lastIndexOf('/', at - 1);
    }
  }
  const rows = [...byPath.values()].sort((a, b) => comparePaths(a.path, b.path));
  const n = rows.length;
  const universe: UniverseData = {
    rev,
    root: '/repo',
    paths: rows.map((r) => r.path),
    kinds: Uint8Array.from(rows.map((r) => r.kind)),
    sizes: Float64Array.from(rows.map((r) => (r.kind === KIND_FILE ? (r.tokens ?? 0) * 4 : 0))),
    truncated: false,
  };
  const scope: ScopeData = {
    universeRev: rev,
    rev: scopeRev,
    flags: Uint16Array.from(rows.map((r) => r.flags ?? 0)),
    levels: Uint8Array.from(rows.map((r) => r.level ?? 0)),
    rules: {},
    sources: {},
  };
  const tokens: TokenData = {
    universeRev: rev,
    rev: 1,
    tokens: Uint32Array.from(rows.map((r) => r.tokens ?? 0)),
    states: Uint8Array.from(rows.map((r) => (r.kind === KIND_FILE ? (r.state ?? T_EXACT) : 0))),
  };
  const index = (path: string) => universe.paths.indexOf(path);
  return { universe, scope, tokens, n, index };
}

export function derived(repo: ReturnType<typeof makeRepo>) {
  const structure = buildStructure(repo.universe);
  const weights = entryWeights(repo.universe, structure, repo.scope, repo.tokens);
  if (!weights) throw new Error('no weights');
  return { structure, weights };
}

/** Rule sets where `match` has the given indices. */
export function ruleSets(n: number, matches: number[]) {
  const match = bitsNew(n);
  for (const i of matches) bitSet(match, i);
  return { match, effect: bitsNew(n) };
}

export function makeStore() {
  const sent: WebToHost[] = [];
  let saved: unknown;
  const store: Store = createStore(
    'editor',
    {
      postMessage: (m) => sent.push(m as WebToHost),
      getState: () => saved,
      setState: (s) => {
        saved = s;
      },
    },
    { reducedMotion: () => true, toastMs: 0 },
  );
  return { store, sent, saved: () => saved };
}

/** Feeds a repo into the store the way the host messages would. */
export function feed(store: Store, repo: ReturnType<typeof makeRepo>, state = baseState({})) {
  store.state.value = state;
  store.universe.value = repo.universe;
  store.scope.value = repo.scope;
  store.tokens.value = repo.tokens;
}
