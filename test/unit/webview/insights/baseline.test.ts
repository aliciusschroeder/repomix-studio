import { describe, expect, it } from 'vitest';
import { R_CUSTOM, T_PENDING } from '../../../../src/shared/model';
import { getBaseline } from '../../../../src/webview/state/baseline';
import { feed, makeRepo, makeStore } from './helpers';

const FILES = [
  { path: 'README.md', tokens: 100 },
  { path: 'src/a.ts', tokens: 1000 },
  { path: 'src/b.ts', tokens: 600 },
  { path: 'src/lib/c.ts', tokens: 300 },
  { path: 'docs/x.md', tokens: 50, flags: R_CUSTOM },
];

describe('baseline', () => {
  it('is one object per store and waits for a complete scope', () => {
    const { store } = makeStore();
    const b = getBaseline(store);
    expect(getBaseline(store)).toBe(b);
    expect(b.ready.value).toBe(false);
    expect(b.delta.value).toBeUndefined();
    const repo = makeRepo(FILES);
    store.universe.value = repo.universe;
    expect(b.ready.value).toBe(false);
    store.scope.value = { ...repo.scope, universeRev: 99 };
    expect(b.ready.value).toBe(false);
    store.scope.value = repo.scope;
    expect(b.ready.value).toBe(true);
    expect(b.delta.value).toBeUndefined();
  });

  it('reports files that left and entered, with tokens, and marks them and their folders as changed', () => {
    const { store } = makeStore();
    const b = getBaseline(store);
    const repo = makeRepo(FILES);
    feed(store, repo);
    expect(b.delta.value).toBeUndefined();

    const next = makeRepo(
      FILES.map((f) =>
        f.path === 'src/lib/c.ts' ? { ...f, flags: R_CUSTOM } : f.path === 'docs/x.md' ? { ...f, flags: 0 } : f,
      ),
      1,
      2,
    );
    store.scope.value = next.scope;
    expect(b.delta.value).toEqual({ added: 1, removed: 1, tokens: 50 - 300 });
    const changes = b.changes.value;
    expect(changes?.added.map((f) => [f.path, f.tokens])).toEqual([['docs/x.md', 50]]);
    expect(changes?.removed.map((f) => [f.path, f.tokens])).toEqual([['src/lib/c.ts', 300]]);
    expect(b.changed(repo.index('src/lib/c.ts'))).toBe(true);
    expect(b.changed(repo.index('src/lib'))).toBe(true);
    expect(b.changed(repo.index('src'))).toBe(true);
    expect(b.changed(repo.index('docs'))).toBe(true);
    expect(b.changed(repo.index('src/a.ts'))).toBe(false);
    expect(b.changed(repo.index('README.md'))).toBe(false);
  });

  it('follows token counts that finish after the capture, then freezes', () => {
    const { store } = makeStore();
    const b = getBaseline(store);
    const pending = makeRepo(FILES.map((f) => ({ ...f, state: T_PENDING })));
    feed(store, pending);
    expect(b.ready.value).toBe(true);
    // Counts arrive for the same scope: nothing changed.
    store.tokens.value = makeRepo(FILES).tokens;
    expect(b.delta.value).toBeUndefined();
    // A processing change lowers tokens without moving files.
    const lighter = makeRepo(
      FILES.map((f) => ({ ...f, tokens: (f.tokens ?? 0) / 2 })),
      1,
      2,
    );
    store.scope.value = lighter.scope;
    store.tokens.value = lighter.tokens;
    expect(b.delta.value).toEqual({ added: 0, removed: 0, tokens: -1000 });
  });

  it('reset makes the current scope the baseline', () => {
    const { store } = makeStore();
    const b = getBaseline(store);
    feed(store, makeRepo(FILES));
    store.scope.value = makeRepo(
      FILES.map((f) => ({ ...f, flags: R_CUSTOM })),
      1,
      2,
    ).scope;
    expect(b.delta.value?.removed).toBe(4);
    b.reset();
    expect(b.delta.value).toBeUndefined();
    expect(b.changed(1)).toBe(false);
  });

  it('survives a universe change by path', () => {
    const { store } = makeStore();
    const b = getBaseline(store);
    feed(store, makeRepo(FILES));
    // A rescan adds a file before the others, so every index shifts; one file was deleted on disk.
    const rescanned = makeRepo([{ path: 'AAA.md', tokens: 70 }, ...FILES.filter((f) => f.path !== 'src/b.ts')], 2, 5);
    store.universe.value = rescanned.universe;
    store.scope.value = rescanned.scope;
    store.tokens.value = rescanned.tokens;
    const c = b.changes.value;
    expect(c?.added.map((f) => f.path)).toEqual(['AAA.md']);
    expect(c?.removed).toEqual([{ path: 'src/b.ts', index: -1, tokens: 600 }]);
    expect(b.delta.value).toEqual({ added: 1, removed: 1, tokens: 70 - 600 });
    expect(b.changed(rescanned.index('AAA.md'))).toBe(true);
    expect(b.changed(rescanned.index('src'))).toBe(true);
    expect(b.changed(rescanned.index('src/a.ts'))).toBe(false);
  });
});
