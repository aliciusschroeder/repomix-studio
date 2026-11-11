// Conversion of the engine's typed arrays to the ArrayBuffer shapes of protocol.ts. Pure.
import type { PreviewResult } from '../shared/engineProtocol';
import type { RuleSets, ScopeData, SourceId, TokenData, UniverseData } from '../shared/model';
import type { WirePreview, WireScope, WireSets, WireTokens, WireUniverse } from '../shared/protocol';

/**
 * The exact bytes of a typed array as an ArrayBuffer. A view that covers its whole (non-shared) buffer is passed
 * through; anything else (a view into a larger buffer, as IPC deserialization may produce) is copied, so the
 * webview never receives bytes that belong to other arrays.
 */
export function bytesOf(view: ArrayBufferView): ArrayBuffer {
  const buffer = view.buffer;
  if (buffer instanceof ArrayBuffer && view.byteOffset === 0 && view.byteLength === buffer.byteLength) return buffer;
  const copy = new ArrayBuffer(view.byteLength);
  new Uint8Array(copy).set(new Uint8Array(buffer, view.byteOffset, view.byteLength));
  return copy;
}

const wireSets = (sets: RuleSets): WireSets => ({
  match: bytesOf(sets.match),
  effect: bytesOf(sets.effect),
  ...(sets.frontier?.length ? { frontier: sets.frontier } : {}),
});

export const toWireUniverse = (data: UniverseData): WireUniverse => ({
  rev: data.rev,
  root: data.root,
  paths: data.paths,
  kinds: bytesOf(data.kinds),
  sizes: bytesOf(data.sizes),
  truncated: data.truncated,
});

export function toWireScope(data: ScopeData): WireScope {
  const rules: Record<string, WireSets> = {};
  for (const [id, sets] of Object.entries(data.rules)) rules[id] = wireSets(sets);
  const sources: Partial<Record<SourceId, WireSets>> = {};
  for (const [id, sets] of Object.entries(data.sources) as [SourceId, RuleSets | undefined][]) {
    if (sets) sources[id] = wireSets(sets);
  }
  return {
    universeRev: data.universeRev,
    rev: data.rev,
    flags: bytesOf(data.flags),
    levels: bytesOf(data.levels),
    rules,
    sources,
  };
}

export const toWireTokens = (data: TokenData): WireTokens => ({
  universeRev: data.universeRev,
  rev: data.rev,
  tokens: bytesOf(data.tokens),
  states: bytesOf(data.states),
});

export const toWirePreview = (reqId: number, result: PreviewResult): WirePreview => ({
  reqId,
  universeRev: result.universeRev,
  ...(result.sets ? { sets: wireSets(result.sets) } : {}),
  ...(result.error ? { error: result.error } : {}),
});
