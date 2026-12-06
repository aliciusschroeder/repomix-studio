// @vitest-environment happy-dom
import { h, render } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ExplainResult } from '../../../../src/shared/model';
import type { HostToWeb, WebToHost } from '../../../../src/shared/protocol';
import { App } from '../../../../src/webview/App';
import { MockHost } from '../../../../src/webview/harness/mockHost';
import { SCENARIOS } from '../../../../src/webview/harness/scenarios';
import { explainRequest, focusedRule, hoveredRule } from '../../../../src/webview/scope/contracts';
import { getTreeState } from '../../../../src/webview/scope/files/treeState';
import { createStore, type Store } from '../../../../src/webview/state/store';

let root: HTMLElement;
let sent: WebToHost[];
let store: Store;
let host: MockHost;

const wait = (ms = 60) => act(() => new Promise<void>((r) => setTimeout(r, ms)));

async function mount(view: 'editor' | 'sidebar' = 'editor', scenario = 'default') {
  sent = [];
  document.body.dataset.view = view;
  const setup = SCENARIOS[scenario]!();
  host = new MockHost(setup.state, setup.repo, (m: HostToWeb) => store.handle(structuredClone(m)));
  setup.after?.(host);
  host.latency = 1;
  store = createStore(
    view,
    {
      postMessage: (m) => {
        sent.push(m as WebToHost);
        host.receive(structuredClone(m as WebToHost));
      },
      getState: () => undefined,
      setState: () => undefined,
    },
    { reducedMotion: () => true, toastMs: 0 },
  );
  await act(() => {
    render(h(App, { store }), root);
    store.connect(window);
  });
  await wait();
}

const q = <T extends Element = HTMLElement>(sel: string) => {
  const el = root.querySelector<T>(sel) ?? document.querySelector<T>(sel);
  if (!el) throw new Error(`nothing matches ${sel}`);
  return el;
};
const key = (el: Element, k: string, extra: KeyboardEventInit = {}) =>
  act(() => {
    el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...extra }));
  });
const lastOf = <T extends WebToHost['type']>(type: T) =>
  sent.filter((m): m is Extract<WebToHost, { type: T }> => m.type === type).at(-1);

beforeEach(() => {
  root = document.createElement('div');
  document.body.appendChild(root);
  explainRequest.value = undefined;
  focusedRule.value = undefined;
  hoveredRule.value = undefined;
});

afterEach(() => {
  render(null, root);
  root.remove();
});

describe('rule rows', () => {
  it('switches a rule off and on', async () => {
    await mount();
    const rule = store.state.value!.rules.find((r) => r.list === 'ignore')!;
    const box = q<HTMLInputElement>(`[data-rule="${rule.id}"] input[type="checkbox"]`);
    await act(() => box.click());
    expect(lastOf('rule.toggle')).toEqual({ type: 'rule.toggle', id: rule.id, enabled: false });
    await wait();
    expect(store.state.value!.rules.find((r) => r.id === rule.id)!.enabled).toBe(false);
    expect(q(`[data-rule="${rule.id}"]`).classList.contains('is-off')).toBe(true);
    expect(q(`[data-rule="${rule.id}"] .rs-rmeta`).textContent).toMatch(/^Would remove/);
  });

  it('edits a pattern in place: Enter commits, Escape cancels', async () => {
    await mount();
    const rule = store.state.value!.rules.find((r) => r.list === 'ignore')!;
    await act(() => q(`[data-rule="${rule.id}"] .rs-rpattern`).click());
    let input = q<HTMLInputElement>(`[data-rule="${rule.id}"] .rs-redit-input`);
    await act(() => {
      input.value = 'docs/**';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await key(input, 'Escape');
    expect(lastOf('rule.update')).toBeUndefined();
    expect(root.querySelector(`[data-rule="${rule.id}"] .rs-redit-input`)).toBeNull();

    await key(q(`[data-rule="${rule.id}"] .rs-rpattern`), 'F2');
    input = q<HTMLInputElement>(`[data-rule="${rule.id}"] .rs-redit-input`);
    await act(() => {
      input.value = 'docs/**';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await key(input, 'Enter');
    expect(lastOf('rule.update')).toEqual({ type: 'rule.update', id: rule.id, pattern: 'docs/**' });
  });

  it('moves a rule with Alt+Down and removes it', async () => {
    await mount();
    const [first] = store.state.value!.rules.filter((r) => r.list === 'ignore');
    await key(q(`[data-rule="${first!.id}"] .rs-rpattern`), 'ArrowDown', { altKey: true });
    expect(lastOf('rule.move')).toEqual({ type: 'rule.move', id: first!.id, toIndex: 1 });
    await act(() => q(`[data-rule="${first!.id}"] [aria-label^="Remove"]`).click());
    expect(lastOf('rule.remove')).toEqual({ type: 'rule.remove', id: first!.id });
  });

  it('adds one rule on Enter and one per line on paste, with a preview while typing', async () => {
    await mount();
    const input = q<HTMLInputElement>('.rs-radd-input[data-list="ignore"]');
    await act(() => {
      input.value = 'docs';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await wait(250);
    expect(lastOf('preview')).toMatchObject({ list: 'ignore', pattern: 'docs' });
    expect(root.querySelector('[data-hint="root-only"]')).not.toBeNull();
    expect(root.querySelector('.rs-radd-preview')?.textContent).toMatch(/files|Matches/);
    await key(input, 'Enter');
    expect(lastOf('rule.add')).toEqual({ type: 'rule.add', list: 'ignore', pattern: 'docs' });

    const before = sent.length;
    const paste = new Event('paste', { bubbles: true, cancelable: true }) as Event & { clipboardData: unknown };
    paste.clipboardData = { getData: () => '**/*.snap\n**/*.min.js\n' };
    await act(() => {
      input.dispatchEvent(paste);
    });
    const adds = sent.slice(before).filter((m) => m.type === 'rule.add');
    expect(adds.map((m) => (m as { pattern: string }).pattern)).toEqual(['**/*.snap', '**/*.min.js']);
  });

  it('applies a hint fix', async () => {
    await mount();
    const input = q<HTMLInputElement>('.rs-radd-input[data-list="ignore"]');
    await act(() => {
      input.value = 'docs';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await key(input, 'Enter');
    await wait();
    const rule = store.state.value!.rules.find((r) => r.pattern === 'docs')!;
    await act(() => q(`[data-rule="${rule.id}"] [data-hint="root-only"] .rs-link`).click());
    expect(lastOf('rule.fix')).toEqual({ type: 'rule.fix', id: rule.id, hintCode: 'root-only' });
  });

  it('dismisses a hint on one rule', async () => {
    await mount();
    const input = q<HTMLInputElement>('.rs-radd-input[data-list="ignore"]');
    await act(() => {
      input.value = 'docs';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await key(input, 'Enter');
    await wait();
    const rule = store.state.value!.rules.find((r) => r.pattern === 'docs')!;
    const dismiss = q(`[data-rule="${rule.id}"] [data-hint="root-only"] .rs-hint-dismiss`);
    expect(dismiss.getAttribute('aria-label')).toBe('Dismiss this hint');
    await act(() => dismiss.click());
    expect(lastOf('hint.dismiss')).toEqual({ type: 'hint.dismiss', id: rule.id, hintCode: 'root-only' });
    await wait();
    expect(root.querySelector(`[data-rule="${rule.id}"] [data-hint="root-only"]`)).toBeNull();
  });

  it('leaves out hidden kinds of hints while typing', async () => {
    await mount();
    const state = store.state.value!;
    store.state.value = { ...state, prefs: { ...state.prefs, hiddenHints: ['root-only'] } };
    const input = q<HTMLInputElement>('.rs-radd-input[data-list="ignore"]');
    await act(() => {
      input.value = 'docs';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await wait();
    expect(root.querySelector('[data-hint="root-only"]')).toBeNull();
  });

  it('hovering a rule lights the rows it matches', async () => {
    await mount();
    const rule = store.state.value!.rules.find((r) => r.list === 'ignore')!;
    await act(() => {
      q(`[data-rule="${rule.id}"]`).dispatchEvent(new PointerEvent('pointerenter'));
    });
    expect(hoveredRule.value).toBe(rule.id);
  });
});

describe('files tree', () => {
  it('moves, opens and closes with the keyboard and toggles with Space', async () => {
    await mount();
    const rows = () => [...root.querySelectorAll<HTMLElement>('.rs-trow')];
    const first = rows()[0]!;
    expect(first.getAttribute('role')).toBe('treeitem');
    expect(first.tabIndex).toBe(0);
    first.focus();
    await key(first, 'ArrowDown');
    const second = rows()[1]!;
    expect(second.tabIndex).toBe(0);
    expect(first.tabIndex).toBe(-1);
    const path = rows().find((r) => r.getAttribute('aria-expanded') === 'false')!.dataset.path!;
    await act(() => {
      getTreeState(store).active.value = path;
    });
    const dir = q(`.rs-trow[data-path="${path}"]`);
    expect(dir.tabIndex).toBe(0);
    await key(dir, 'ArrowRight');
    expect(q(`.rs-trow[data-path="${path}"]`).getAttribute('aria-expanded')).toBe('true');
    await key(q(`.rs-trow[data-path="${path}"]`), 'ArrowLeft');
    expect(q(`.rs-trow[data-path="${path}"]`).getAttribute('aria-expanded')).toBe('false');
    await key(q(`.rs-trow[data-path="${path}"]`), ' ');
    expect(lastOf('tree.toggle')).toMatchObject({ path, isDir: true });
  });

  it('type-ahead jumps to the next row that starts with the typed letters', async () => {
    await mount();
    const rows = () => [...root.querySelectorAll<HTMLElement>('.rs-trow')];
    const target = rows().find((r) => r.dataset.path?.startsWith('s'))!;
    await key(rows()[0]!, 's');
    expect(target.tabIndex).toBe(0);
  });

  it('carries the native context menu data', async () => {
    await mount();
    const row = q('.rs-trow');
    const ctx = JSON.parse(row.dataset.vscodeContext!);
    expect(ctx).toMatchObject({
      webviewSection: expect.stringMatching(/rsDir|rsFile/),
      preventDefaultContextMenuItems: true,
    });
    expect(ctx.rsPath).toBe(row.dataset.path);
  });
});

describe('explanation popover', () => {
  const result: ExplainResult = {
    path: 'src/a.ts',
    isDir: false,
    included: false,
    tokenState: 2,
    reasons: [{ flag: 1 << 1, ruleId: 'r1', pattern: '**/*.ts' }],
    includedBy: [],
    actions: [
      { id: 'custom.off:r1', label: 'Switch off "**/*.ts"', detail: 'Also brings back 3 other files' },
      { id: 'custom.remove:r1', label: 'Remove ignore pattern', detail: 'src/a.ts', primary: true },
    ],
  };

  it('lists reasons and runs an action, primary first', async () => {
    await mount();
    await act(() => {
      explainRequest.value = { result };
    });
    const buttons = [...document.querySelectorAll<HTMLButtonElement>('.rs-explain-action')];
    expect(buttons.map((b) => b.dataset.action)).toEqual(['custom.remove:r1', 'custom.off:r1']);
    expect(document.activeElement).toBe(buttons[0]);
    expect(q('.rs-explain-state').textContent).toContain('Out of scope');
    await act(() => buttons[1]!.click());
    expect(lastOf('action')).toEqual({ type: 'action', path: 'src/a.ts', actionId: 'custom.off:r1' });
    expect(explainRequest.value).toBeUndefined();
  });

  it('closes on Escape and a reason line focuses its rule', async () => {
    await mount();
    await act(() => {
      explainRequest.value = { result };
    });
    await key(q('.rs-popover'), 'Escape');
    expect(explainRequest.value).toBeUndefined();
    await act(() => {
      explainRequest.value = { result };
    });
    await act(() => q('.rs-explain-reason-link').click());
    expect(focusedRule.value).toBe('r1');
  });

  it('a tick that needs a choice opens the explanation', async () => {
    await mount();
    const out = host.repo!.paths.find((_p, i) => {
      const f = host.scopeArrays!.flags[i]!;
      return host.repo!.kinds[i] === 0 && (f & (1 << 2)) !== 0;
    })!;
    await act(async () => {
      const { toggleEntry } = await import('../../../../src/webview/scope/contracts');
      await toggleEntry(store, out, false, true);
    });
    await wait();
    expect(explainRequest.value?.result.path).toBe(out);
    expect(document.querySelectorAll('.rs-explain-action').length).toBeGreaterThan(0);
  });
});

describe('late explanations', () => {
  it('shows an explanation that arrives after another change resolved the toggle', async () => {
    await mount();
    const pending = store.treeToggle('README.md', false, true);
    const reqId = (lastOf('tree.toggle') as { reqId: number }).reqId;
    await act(() => {
      store.handle({ type: 'state', state: store.state.peek()! });
    });
    expect(await pending).toBeUndefined();
    await act(() => {
      store.handle({
        type: 'explain',
        reqId,
        result: {
          path: 'README.md',
          isDir: false,
          included: false,
          tokenState: 2,
          reasons: [],
          includedBy: [],
          actions: [],
        },
      });
    });
    expect(explainRequest.value?.result.path).toBe('README.md');
  });
});

describe('sidebar', () => {
  it('renders the compact rule lists and the largest files', async () => {
    await mount('sidebar');
    expect(root.querySelectorAll('.rs-rlist.is-compact').length).toBeGreaterThanOrEqual(3);
    expect(root.querySelectorAll('.rs-largest-row').length).toBe(5);
    await act(() => q('.rs-largest-exclude').click());
    expect(lastOf('tree.toggle')).toMatchObject({ include: false, isDir: false });
  });
});
