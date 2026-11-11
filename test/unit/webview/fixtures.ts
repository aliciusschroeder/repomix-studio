// Small hand-made universes for the webview tests.
import { bitsNew } from '../../../src/shared/bits';
import {
  KIND_DIR,
  KIND_FILE,
  KIND_SYMLINK,
  R_DEFAULT,
  R_INCLUDE_MISS,
  R_UNSCANNED,
  type ScopeData,
  T_ESTIMATE,
  T_EXACT,
  T_NONE,
  T_PENDING,
  T_SKIP_BINARY,
  type TokenData,
  type UniverseData,
} from '../../../src/shared/model';

export interface Row {
  path: string;
  kind: number;
  size?: number;
  flags?: number;
  tokens?: number;
  state?: number;
}

/** Rows in universe order (a folder directly before its subtree). */
export const ROWS: Row[] = [
  { path: 'README.md', kind: KIND_FILE, size: 400, tokens: 100, state: T_EXACT },
  { path: 'docs', kind: KIND_DIR },
  { path: 'docs/a.md', kind: KIND_FILE, size: 800, tokens: 200, state: T_EXACT },
  { path: 'docs/big.md', kind: KIND_FILE, size: 4_000_000, tokens: 50, state: T_ESTIMATE },
  { path: 'latest', kind: KIND_SYMLINK, flags: 1 << 8 },
  { path: 'node_modules', kind: KIND_DIR, flags: R_DEFAULT | R_UNSCANNED },
  { path: 'src', kind: KIND_DIR },
  { path: 'src/a.ts', kind: KIND_FILE, size: 3000, tokens: 1000, state: T_EXACT },
  { path: 'src/b.ts', kind: KIND_FILE, size: 2000, tokens: 600, state: T_EXACT },
  { path: 'src/img.png', kind: KIND_FILE, size: 9000, tokens: 0, state: T_SKIP_BINARY },
  { path: 'src/lib', kind: KIND_DIR },
  { path: 'src/lib/c.ts', kind: KIND_FILE, size: 1000, tokens: 300, state: T_PENDING },
  { path: 'src/lib/out.ts', kind: KIND_FILE, size: 1000, tokens: 900, state: T_EXACT, flags: R_INCLUDE_MISS },
  { path: 'tests', kind: KIND_DIR },
  { path: 'tests/x.test.ts', kind: KIND_FILE, size: 500, tokens: 150, state: T_EXACT },
];

export function build(rows: Row[] = ROWS, rev = 1) {
  const universe: UniverseData = {
    rev,
    root: '/repo',
    paths: rows.map((r) => r.path),
    kinds: Uint8Array.from(rows.map((r) => r.kind)),
    sizes: Float64Array.from(rows.map((r) => r.size ?? 0)),
    truncated: false,
  };
  const scope: ScopeData = {
    universeRev: rev,
    rev: 1,
    flags: Uint16Array.from(rows.map((r) => r.flags ?? 0)),
    levels: new Uint8Array(rows.length),
    rules: { r1: { match: bitsNew(rows.length), effect: bitsNew(rows.length) } },
    sources: {},
  };
  const tokens: TokenData = {
    universeRev: rev,
    rev: 1,
    tokens: Uint32Array.from(rows.map((r) => r.tokens ?? 0)),
    states: Uint8Array.from(rows.map((r) => r.state ?? T_NONE)),
  };
  return { universe, scope, tokens };
}
