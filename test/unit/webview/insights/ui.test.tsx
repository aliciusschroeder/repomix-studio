// @vitest-environment happy-dom
import { type ComponentChildren, h, render } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LEVEL_COMPRESS, R_CUSTOM, type Rule } from '../../../../src/shared/model';
import type { WebToHost } from '../../../../src/shared/protocol';
import { baseState } from '../../../../src/webview/harness/scenarios';
import { focusedRule } from '../../../../src/webview/scope/contracts';
import { Insights } from '../../../../src/webview/scope/insights/Insights';
import { TreeMap } from '../../../../src/webview/scope/map/TreeMap';
import { getBaseline } from '../../../../src/webview/state/baseline';
import { StoreContext } from '../../../../src/webview/state/context';
import type { Store } from '../../../../src/webview/state/store';
import { feed, makeRepo, makeStore, ruleSets } from './helpers';

const FILES = [
  { path: 'README.md', tokens: 2_000 },
  { path: 'src/a.ts', tokens: 40_000 },
  { path: 'src/b.ts', tokens: 30_000, level: LEVEL_COMPRESS },
  { path: 'src/c.tsx', tokens: 20_000 },
  { path: 'docs/guide.md', tokens: 8_000 },
  { path: 'docs/old.md', tokens: 5_000, flags: R_CUSTOM },
];

let root: HTMLElement;
let store: Store;
let sent: WebToHost[];

beforeEach(() => {
  root = document.createElement('div');
  document.body.appendChild(root);
});
afterEach(() => {
  render(null, root);
  root.remove();
});

async function mount(node: ComponentChildren, patch?: (s: ReturnType<typeof baseState>) => void) {
  const made = makeStore();
  store = made.store;
  sent = made.sent;
  const state = baseState({});
  patch?.(state);
  const repo = makeRepo(FILES);
  await act(() => {
    feed(store, repo, state);
    render(h(StoreContext.Provider, { value: store }, node), root);
  });
  return repo;
}

const q = <T extends Element = HTMLElement>(sel: string) => {
  const el = root.querySelector<T & Element>(sel);
  if (!el) throw new Error(`nothing matches ${sel}`);
  return el;
};
const key = (el: Element, k: string) =>
  act(() => {
    el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
  });
const click = (el: Element) =>
  act(() => {
    (el as HTMLElement).click();
  });
const selectedTab = () => root.querySelector('[role="tab"][aria-selected="true"]')?.textContent;

describe('Insights tabs', () => {
  it('moves with arrow keys, Home and End, and persists the tab', async () => {
    await mount(h(Insights, {}));
    expect(selectedTab()).toBe('Largest');
    const list = q('[role="tablist"]');
    q<HTMLButtonElement>('[role="tab"][aria-selected="true"]').focus();
    await key(list, 'ArrowRight');
    expect(selectedTab()).toBe('Types');
    expect(document.activeElement?.id).toBe('rs-ins-tab-types');
    expect(store.ui.value.editor.insightsTab).toBe('types');
    await key(list, 'End');
    expect(selectedTab()).toBe('Notes');
    await key(list, 'ArrowRight');
    expect(selectedTab()).toBe('Largest');
    await key(list, 'ArrowLeft');
    expect(selectedTab()).toBe('Notes');
    await key(list, 'Home');
    expect(selectedTab()).toBe('Largest');
    // One tab stop: only the selected tab is tabbable.
    expect(root.querySelectorAll('[role="tab"][tabindex="0"]')).toHaveLength(1);
    expect(q('[role="tabpanel"]').getAttribute('aria-labelledby')).toBe('rs-ins-tab-largest');
  });

  it('switches to the tab the host asks for', async () => {
    await mount(h(Insights, {}));
    await act(() => store.handle({ type: 'reveal', section: 'processing' }));
    expect(selectedTab()).toBe('Processing');
    await act(() => store.handle({ type: 'reveal', section: 'not-a-tab' }));
    expect(selectedTab()).toBe('Processing');
  });
});

describe('Largest', () => {
  it('lists files in scope heaviest first and posts row actions', async () => {
    await mount(h(Insights, {}));
    const rows = [...root.querySelectorAll('.rs-ins-row [data-path]')].map((r) => r.getAttribute('data-path'));
    expect(rows).toEqual(['src/a.ts', 'src/b.ts', 'src/c.tsx', 'docs/guide.md', 'README.md']);
    const row = q('[data-path="src/a.ts"]');
    expect(JSON.parse(row.getAttribute('data-vscode-context') ?? '{}')).toEqual({
      webviewSection: 'rsFile',
      rsPath: 'src/a.ts',
      rsIncluded: true,
      rsHasExt: true,
      preventDefaultContextMenuItems: true,
    });
    await click(row.querySelector('[aria-label="Exclude"]') as Element);
    expect(sent.at(-1)).toMatchObject({ type: 'tree.toggle', path: 'src/a.ts', isDir: false, include: false });
    await click(row.querySelector('[aria-label="Compress"]') as Element);
    expect(sent.at(-1)).toEqual({ type: 'level.set', path: 'src/a.ts', isDir: false, level: 'compress' });
    await click(q('[data-path="src/b.ts"] [aria-label="Full"]'));
    expect(sent.at(-1)).toEqual({ type: 'level.set', path: 'src/b.ts', isDir: false, level: 'full' });
    await click(row.querySelector('[aria-label="Open"]') as Element);
    expect(sent.at(-1)).toEqual({ type: 'open', target: { what: 'file', path: 'src/a.ts' } });
    await click(row.querySelector('[aria-label="Reveal in tree"]') as Element);
    expect(store.reveal.value?.path).toBe('src/a.ts');
  });

  it('switches to folders and walks rows with the keyboard', async () => {
    await mount(h(Insights, {}));
    await click(q('.rs-segment[data-value="folders"]'));
    expect(store.ui.value.editor.insightsLargest).toBe('folders');
    const rows = [...root.querySelectorAll('.rs-ins-row [data-path]')].map((r) => r.getAttribute('data-path'));
    expect(rows).toEqual(['src', 'docs']);
    const first = q<HTMLLIElement>('.rs-ins-row');
    first.focus();
    await key(first, 'ArrowDown');
    expect((document.activeElement as HTMLElement).dataset.i).toBe('1');
    await key(document.activeElement as Element, 'Enter');
    expect(store.reveal.value?.path).toBe('docs');
    await click(q('[data-path="docs"] [aria-label="Open in Explorer view"]'));
    expect(sent.at(-1)).toEqual({ type: 'open', target: { what: 'explorer', path: 'docs' } });
  });
});

describe('Types, Processing, Changes and Notes', () => {
  it('ignores an extension with one click', async () => {
    await mount(h(Insights, {}));
    await click(q('#rs-ins-tab-types'));
    await click(q('.rs-ins-ignore'));
    expect(sent.at(-1)).toEqual({ type: 'rule.add', list: 'ignore', pattern: '**/*.ts' });
  });

  it('measures and switches transforms', async () => {
    await mount(h(Insights, {}), (s) => {
      s.transforms = {
        removeComments: { id: 'removeComments', state: 'done', offTokens: 1000, onTokens: 800, files: 2, top: [] },
        showLineNumbers: { id: 'showLineNumbers', state: 'done', offTokens: 1000, onTokens: 1100, files: 3, top: [] },
      };
    });
    await click(q('#rs-ins-tab-processing'));
    const text = q('.rs-ins-processing').textContent ?? '';
    expect(text).toContain('Saves200');
    expect(text).toContain('Adds100');
    await click(q('.rs-ins-measure'));
    expect(sent.at(-1)).toEqual({ type: 'measure', transform: 'compress' });
    await click(q('[role="switch"][aria-label="Compress code"]'));
    expect(sent.at(-1)).toEqual({ type: 'set', path: 'output.compress', value: true });
  });

  it('compares with the defaults, sets the edited scope as baseline and goes back', async () => {
    const repo = await mount(h(Insights, {}));
    await click(q('#rs-ins-tab-changes'));
    expect(q('.rs-ins-changes').textContent).toContain("Compared with Repomix's defaults");
    // docs/old.md is out by a custom ignore line, which the defaults do not have.
    expect(getBaseline(store).delta.value).toEqual({ added: 0, removed: 1, tokens: -5_000 });
    expect(q<HTMLButtonElement>('.rs-ins-set').disabled).toBe(false);
    await click(q('.rs-ins-set'));
    expect(q('.rs-ins-changes').textContent).toContain('Nothing changed since the baseline');
    expect(q<HTMLButtonElement>('.rs-ins-set').disabled).toBe(true);
    const flags = Uint16Array.from(repo.scope.flags);
    flags[repo.index('src/c.tsx')] = R_CUSTOM;
    await act(() => {
      store.scope.value = { ...repo.scope, rev: 2, flags };
    });
    expect(getBaseline(store).delta.value).toEqual({ added: 0, removed: 1, tokens: -20_000 });
    expect(root.querySelector('.rs-ins-dot')).not.toBeNull();
    await click(q('.rs-ins-changes [data-path="src/c.tsx"]'));
    expect(store.reveal.value?.path).toBe('src/c.tsx');
    await click(q('.rs-ins-set'));
    expect(getBaseline(store).delta.value).toBeUndefined();
    expect(q('.rs-ins-changes').textContent).toContain('Nothing changed since the baseline');
    await click(q('.rs-ins-defaults'));
    expect(getBaseline(store).kind.value).toBe('defaults');
    expect(getBaseline(store).delta.value).toEqual({ added: 0, removed: 2, tokens: -25_000 });
  });

  it('shows rules that match nothing and focuses them on click', async () => {
    const rule: Rule = { id: 'r9', list: 'ignore', pattern: '**/*.nothing', enabled: true, hints: [] };
    const repo = await mount(h(Insights, {}), (s) => {
      s.rules = [rule];
    });
    await act(() => {
      store.scope.value = { ...repo.scope, rules: { r9: ruleSets(repo.n, []) } };
    });
    await click(q('#rs-ins-tab-notes'));
    expect(q('.rs-ins-notes').textContent).toContain('**/*.nothing');
    await click(q('.rs-ins-notes .rs-ins-row .rs-ins-cells'));
    expect(focusedRule.value).toBe('r9');
  });
});

describe('TreeMap', () => {
  it('lays out cells, zooms into folders, opens files, and keeps one tab stop', async () => {
    // oxlint-disable-next-line typescript/unbound-method -- only put back on the prototype afterwards
    const original = HTMLElement.prototype.getBoundingClientRect;
    HTMLElement.prototype.getBoundingClientRect = () => ({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 600,
      bottom: 400,
      width: 600,
      height: 400,
      toJSON() {},
    });
    try {
      const zooms: string[] = [];
      await mount(h(TreeMap, { zoom: '', onZoom: (p: string) => zooms.push(p) }));
      const cells = root.querySelectorAll<HTMLElement>('[data-cell]');
      expect(cells.length).toBeGreaterThan(3);
      expect(root.querySelectorAll('[data-cell][tabindex="0"]')).toHaveLength(1);
      const src = q('[data-cell][data-path="src"]');
      expect(JSON.parse(src.dataset.vscodeContext ?? '{}')).toMatchObject({ webviewSection: 'rsDir', rsPath: 'src' });
      await click(src);
      expect(zooms).toEqual(['src']);
      const file = q('[data-cell][data-path="src/a.ts"]');
      file.focus();
      await key(file, 'Enter');
      expect(sent.at(-1)).toEqual({ type: 'open', target: { what: 'file', path: 'src/a.ts' } });
      await key(file, 'ArrowRight');
      expect((document.activeElement as HTMLElement).dataset.cell).not.toBe(file.dataset.cell);
      expect(root.querySelectorAll('[data-cell][tabindex="0"]')).toHaveLength(1);
    } finally {
      HTMLElement.prototype.getBoundingClientRect = original;
    }
  });

  it('shows a breadcrumb that zooms out', async () => {
    const zooms: string[] = [];
    await mount(h(TreeMap, { zoom: 'src', onZoom: (p: string) => zooms.push(p) }));
    expect(q('.rs-map-here').textContent).toBe('src');
    await click(q('.rs-map-crumb-button'));
    expect(zooms).toEqual(['']);
  });
});
