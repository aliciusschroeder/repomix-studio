import { describe, expect, it, vi } from 'vitest';
import type { HostToWeb, WebToHost, WireScope, WireTokens, WireUniverse } from '../../../src/shared/protocol';
import { baseState } from '../../../src/webview/harness/scenarios';
import { createStore, type HostApi, wrapScope } from '../../../src/webview/state/store';
import { build } from './fixtures';

function fakeApi(initial?: unknown) {
  const sent: WebToHost[] = [];
  let saved = initial;
  const api: HostApi = {
    postMessage: (m) => sent.push(m as WebToHost),
    getState: () => saved,
    setState: (s) => {
      saved = s;
    },
  };
  return { api, sent, saved: () => saved };
}

const buf = (a: ArrayBufferView) => (a.buffer as ArrayBuffer).slice(a.byteOffset, a.byteOffset + a.byteLength);

function wire() {
  const { universe, scope, tokens } = build();
  const u: WireUniverse = { ...universe, kinds: buf(universe.kinds), sizes: buf(universe.sizes) };
  const s: WireScope = {
    universeRev: scope.universeRev,
    rev: scope.rev,
    flags: buf(scope.flags),
    levels: buf(scope.levels),
    rules: { r1: { match: buf(scope.rules.r1!.match), effect: buf(scope.rules.r1!.effect) } },
    sources: {},
  };
  const t: WireTokens = { universeRev: 1, rev: 1, tokens: buf(tokens.tokens), states: buf(tokens.states) };
  return { u, s, t };
}

const opts = { reducedMotion: () => false };

describe('store message handling', () => {
  it('wraps wire buffers into typed arrays on init', () => {
    const { api } = fakeApi();
    const store = createStore('sidebar', api, opts);
    const { u, s, t } = wire();
    store.handle({ type: 'init', view: 'sidebar', state: baseState(), universe: u, scope: s, tokens: t });
    expect(store.universe.value?.kinds).toBeInstanceOf(Uint8Array);
    expect(store.universe.value?.sizes).toBeInstanceOf(Float64Array);
    expect(store.scope.value?.flags).toBeInstanceOf(Uint16Array);
    expect(store.scope.value?.rules.r1?.match).toBeInstanceOf(Uint8Array);
    expect(store.tokens.value?.tokens).toBeInstanceOf(Uint32Array);
    expect(store.tokens.value?.tokens[7]).toBe(1000);
    expect(store.totals.value.files).toBe(8);
    expect(store.weights.value[0]?.name).toBe('src');
  });

  it('accepts typed-array views as well as plain buffers', () => {
    const { s } = wire();
    const flags = new Uint16Array(s.flags);
    const padded = new Uint8Array(flags.byteLength + 1);
    padded.set(new Uint8Array(flags.buffer), 1);
    // A misaligned view is copied; an aligned one is used as it is.
    const a = wrapScope({ ...s, flags: new Uint8Array(padded.buffer, 1, flags.byteLength) as unknown as ArrayBuffer });
    expect(Array.from(a.flags)).toEqual(Array.from(flags));
    const b = wrapScope({ ...s, flags: flags as unknown as ArrayBuffer });
    expect(b.flags.buffer).toBe(flags.buffer);
  });

  it('applies universe, scope and tokens messages separately', () => {
    const { api } = fakeApi();
    const store = createStore('sidebar', api, opts);
    const { u, s, t } = wire();
    store.handle({ type: 'init', view: 'sidebar', state: baseState() });
    expect(store.totals.value.ready).toBe(false);
    store.handle({ type: 'universe', data: u });
    store.handle({ type: 'scope', data: s });
    expect(store.totals.value.ready).toBe(true);
    expect(store.totals.value.pending).toBe(8);
    store.handle({ type: 'tokens', data: t });
    expect(store.totals.value.pending).toBe(1);
  });

  it('does not recompute totals for a state message', () => {
    const { api } = fakeApi();
    const store = createStore('sidebar', api, opts);
    const { u, s, t } = wire();
    store.handle({ type: 'init', view: 'sidebar', state: baseState(), universe: u, scope: s, tokens: t });
    const before = store.totals.value;
    const weights = store.weights.value;
    store.handle({ type: 'state', state: { ...baseState(), rev: 2 } });
    expect(store.totals.value).toBe(before);
    expect(store.weights.value).toBe(weights);
  });

  it('shows a set value at once and drops the overlay when the host answers', () => {
    const { api, sent } = fakeApi();
    const store = createStore('sidebar', api, opts);
    store.handle({ type: 'init', view: 'sidebar', state: baseState() });
    store.set('output.compress', true);
    expect(sent.at(-1)).toEqual({ type: 'set', path: 'output.compress', value: true });
    expect(store.config.value.output?.compress).toBe(true);
    store.set('output.removeComments', undefined);
    expect(store.config.value.output?.removeComments).toBeUndefined();
    store.handle({ type: 'state', state: baseState() });
    expect(store.config.value.output?.compress).toBeUndefined();
    expect(store.config.value.output?.removeComments).toBe(true);
  });

  it('pairs explain and preview requests by reqId; older previews resolve empty', async () => {
    const { api, sent } = fakeApi();
    const store = createStore('editor', api, opts);
    const explained = store.explain('src/a.ts');
    const req = sent.at(-1) as Extract<WebToHost, { type: 'explain' }>;
    const result = {
      path: 'src/a.ts',
      isDir: false,
      included: true,
      tokenState: 2,
      reasons: [],
      includedBy: [],
      actions: [],
    };
    store.handle({ type: 'explain', reqId: req.reqId + 100, result: { ...result, path: 'other' } });
    store.handle({ type: 'explain', reqId: req.reqId, result });
    await expect(explained).resolves.toEqual(result);

    const first = store.preview('ignore', 'src/**');
    const second = store.preview('ignore', 'src/a*');
    const p2 = sent.at(-1) as Extract<WebToHost, { type: 'preview' }>;
    await expect(first).resolves.toBeUndefined();
    const bits = new Uint8Array([1, 2]).buffer;
    store.handle({ type: 'preview', data: { reqId: p2.reqId, universeRev: 1, sets: { match: bits, effect: bits } } });
    const r = await second;
    expect(r?.sets?.match).toBeInstanceOf(Uint8Array);
  });

  it('resolves tree.toggle with an explanation, or with undefined once the host applied it', async () => {
    const { api, sent } = fakeApi();
    const store = createStore('editor', api, opts);
    const applied = store.treeToggle('src', true, false);
    expect(sent.at(-1)).toMatchObject({ type: 'tree.toggle', path: 'src', isDir: true, include: false });
    store.handle({ type: 'state', state: baseState() });
    await expect(applied).resolves.toBeUndefined();

    const asked = store.treeToggle('src/a.ts', false, true);
    const req = sent.at(-1) as Extract<WebToHost, { type: 'tree.toggle' }>;
    const result = {
      path: 'src/a.ts',
      isDir: false,
      included: false,
      tokenState: 2,
      reasons: [],
      includedBy: [],
      actions: [],
    };
    store.handle({ type: 'explain', reqId: req.reqId, result });
    await expect(asked).resolves.toEqual(result);
  });

  it('keeps toasts, dismisses them after a while, and posts undo', () => {
    vi.useFakeTimers();
    try {
      const { api, sent } = fakeApi();
      const store = createStore('sidebar', api, { ...opts, toastMs: 1000 });
      store.handle({ type: 'toast', toast: { id: 1, message: 'Excluded src', kind: 'success', undo: true } });
      store.handle({ type: 'toast', toast: { id: 2, message: 'Saved', kind: 'info' } });
      expect(store.toasts.value).toHaveLength(2);
      vi.advanceTimersByTime(1001);
      expect(store.toasts.value.map((t) => t.id)).toEqual([1]);
      store.undoToast(1);
      expect(sent.at(-1)).toEqual({ type: 'toast.undo', id: 1 });
      expect(store.toasts.value).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('persists UI state and opens a revealed section', () => {
    const { api, saved } = fakeApi({
      open: ['git'],
      more: ['output'],
      filterOpen: true,
      filter: 'x',
      changedOnly: false,
    });
    const store = createStore('sidebar', api, opts);
    expect(store.ui.value.open).toEqual(['git']);
    store.toggleSection('tokens');
    expect((saved() as { open: string[] }).open).toEqual(['git', 'tokens']);
    store.toggleSection('git');
    expect(store.ui.value.open).toEqual(['tokens']);
    const reveal: HostToWeb = { type: 'reveal', section: 'security' };
    store.handle(reveal);
    expect(store.reveal.value).toMatchObject({ seq: 1, section: 'security' });
    expect(store.ui.value.open).toContain('security');
  });

  it('starts with Scope open and posts ready on connect', () => {
    const { api, sent } = fakeApi(undefined);
    const store = createStore('sidebar', api, opts);
    expect(store.ui.value.open).toEqual(['scope']);
    const target = new EventTarget() as unknown as Window;
    const dispose = store.connect(target);
    expect(sent[0]).toEqual({ type: 'ready', view: 'sidebar' });
    target.dispatchEvent(Object.assign(new Event('message'), { data: { type: 'state', state: baseState() } }));
    expect(store.state.value?.rev).toBe(1);
    dispose();
  });

  it('turns motion off when the preference says so', () => {
    const { api } = fakeApi();
    const store = createStore('sidebar', api, opts);
    const state = baseState();
    store.handle({ type: 'init', view: 'sidebar', state });
    expect(store.animate.value).toBe(true);
    store.handle({ type: 'state', state: { ...state, prefs: { ...state.prefs, animations: false } } });
    expect(store.animate.value).toBe(false);
    const reduced = createStore('sidebar', api, { reducedMotion: () => true });
    reduced.handle({ type: 'init', view: 'sidebar', state });
    expect(reduced.animate.value).toBe(false);
  });
});
