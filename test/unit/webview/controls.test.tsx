// @vitest-environment happy-dom
import { h, render } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { RepomixConfig, StudioState } from '../../../src/shared/model';
import type { WebToHost } from '../../../src/shared/protocol';
import { App } from '../../../src/webview/App';
import { baseState } from '../../../src/webview/harness/scenarios';
import { str } from '../../../src/webview/sidebar/controls';
import { createStore, type Store, type UiState } from '../../../src/webview/state/store';

let root: HTMLElement;
let sent: WebToHost[];
let store: Store;

async function mount(config: RepomixConfig = {}, ui?: Partial<UiState>, patch?: (s: StudioState) => void) {
  sent = [];
  const state = baseState(config);
  patch?.(state);
  store = createStore(
    'sidebar',
    {
      postMessage: (m) => sent.push(m as WebToHost),
      getState: () =>
        ui ? { open: ['scope'], more: [], filterOpen: false, filter: '', changedOnly: false, ...ui } : undefined,
      setState: () => undefined,
    },
    { reducedMotion: () => true, toastMs: 0 },
  );
  await act(() => {
    store.handle({ type: 'init', view: 'sidebar', state });
    render(h(App, { store }), root);
  });
}

const row = (path: string) => {
  const el = root.querySelector<HTMLElement>(`[data-path="${path}"]`);
  if (!el) throw new Error(`no row for ${path}`);
  return el;
};
const sets = () => sent.filter((m): m is Extract<WebToHost, { type: 'set' }> => m.type === 'set');
const lastSet = () => sets().at(-1);

async function typeAndCommit(
  input: HTMLInputElement | HTMLTextAreaElement,
  text: string,
  how: 'enter' | 'blur' = 'enter',
) {
  await act(() => {
    input.value = text;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(() => {
    if (how === 'enter') input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    else input.dispatchEvent(new FocusEvent('blur'));
  });
}

const click = (el: Element | null | undefined) =>
  act(() => {
    (el as HTMLElement).click();
  });

const allOpen = { open: ['scope', 'output', 'contents', 'processing', 'git', 'security', 'tokens'] };

beforeEach(() => {
  root = document.createElement('div');
  document.body.appendChild(root);
});

afterEach(() => {
  render(null, root);
  root.remove();
});

describe('setting controls commit set messages', () => {
  it('toggle', async () => {
    await mount({}, allOpen);
    const box = row('output.compress').querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    await click(box);
    expect(lastSet()).toEqual({ type: 'set', path: 'output.compress', value: true });
    expect(box.checked).toBe(true);
  });

  it('reset sends undefined', async () => {
    await mount({ output: { compress: true } }, allOpen);
    const reset = row('output.compress').querySelector('button[aria-label^="Reset"]');
    expect(reset).not.toBeNull();
    await click(reset);
    expect(lastSet()).toEqual({ type: 'set', path: 'output.compress', value: undefined });
    expect('value' in (lastSet() as object)).toBe(true);
  });

  it('segmented and select', async () => {
    await mount({}, allOpen);
    await click(row('output.style').querySelector('[data-value="markdown"]'));
    expect(lastSet()).toEqual({ type: 'set', path: 'output.style', value: 'markdown' });
    const select = row('tokenCount.encoding').querySelector('select')!;
    await act(() => {
      select.value = 'cl100k_base';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(lastSet()).toEqual({ type: 'set', path: 'tokenCount.encoding', value: 'cl100k_base' });
  });

  it('text: a value, and empty resets', async () => {
    await mount({}, allOpen);
    const input = row('output.filePath').querySelector('input')!;
    await typeAndCommit(input, 'out/pack.xml');
    expect(lastSet()).toEqual({ type: 'set', path: 'output.filePath', value: 'out/pack.xml' });
    await typeAndCommit(input, '', 'blur');
    expect(lastSet()).toEqual({ type: 'set', path: 'output.filePath', value: undefined });
  });

  it('multiline commits on blur', async () => {
    await mount({}, allOpen);
    const area = row('output.headerText').querySelector('textarea')!;
    await typeAndCommit(area, 'Review the API.', 'blur');
    expect(lastSet()).toEqual({ type: 'set', path: 'output.headerText', value: 'Review the API.' });
  });

  it('number validates before it commits', async () => {
    await mount({}, { ...allOpen, more: ['tokens'] });
    const input = row('output.topFilesLength').querySelector('input')!;
    await typeAndCommit(input, 'abc');
    expect(sets()).toHaveLength(0);
    expect(row('output.topFilesLength').querySelector('[role="alert"]')?.textContent).toContain('whole number');
    await typeAndCommit(input, '12');
    expect(lastSet()).toEqual({ type: 'set', path: 'output.topFilesLength', value: 12 });
  });

  it('bytes converts to bytes in the chosen unit', async () => {
    await mount({}, { ...allOpen, more: ['scope'] });
    const input = row('input.maxFileSize').querySelector('input')!;
    await typeAndCommit(input, '2');
    expect(lastSet()).toEqual({ type: 'set', path: 'input.maxFileSize', value: 2 * 1024 * 1024 });
    await mount({ input: { maxFileSize: 2 * 1024 * 1024 } }, { ...allOpen, more: ['scope'] });
    const unit = row('input.maxFileSize').querySelector('select')!;
    await act(() => {
      unit.value = 'KB';
      unit.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(lastSet()).toEqual({ type: 'set', path: 'input.maxFileSize', value: 2 * 1024 });
  });

  it('budget: presets, typed values and clear', async () => {
    await mount({}, allOpen);
    await click(row('output.tokenBudget').querySelector('button[aria-label="128,000 tokens"]'));
    expect(lastSet()).toEqual({ type: 'set', path: 'output.tokenBudget', value: 128_000 });
    const input = row('output.tokenBudget').querySelector('input')!;
    await typeAndCommit(input, '150k');
    expect(lastSet()).toEqual({ type: 'set', path: 'output.tokenBudget', value: 150_000 });
    await mount({ output: { tokenBudget: 200_000 } }, allOpen);
    const chip = row('output.tokenBudget').querySelector('button[aria-label="200,000 tokens"]');
    expect(chip?.getAttribute('aria-pressed')).toBe('true');
    const clear = [...row('output.tokenBudget').querySelectorAll('button')].find((b) => b.textContent === 'Clear');
    await click(clear);
    expect(lastSet()).toEqual({ type: 'set', path: 'output.tokenBudget', value: undefined });
  });

  it('token tree: off, on and a minimum', async () => {
    await mount({}, { ...allOpen, more: ['tokens'] });
    await click(row('output.tokenCountTree').querySelector('[data-value="min"]'));
    expect(lastSet()).toEqual({ type: 'set', path: 'output.tokenCountTree', value: 100 });
    await click(row('output.tokenCountTree').querySelector('[data-value="on"]'));
    expect(lastSet()).toEqual({ type: 'set', path: 'output.tokenCountTree', value: true });
  });

  it('path suggests files from the universe', async () => {
    await mount({}, allOpen);
    await act(() => {
      store.handle({
        type: 'universe',
        data: {
          rev: 1,
          root: '/r',
          paths: ['docs', 'docs/prompt.md', 'prompts.md'],
          kinds: new Uint8Array([1, 0, 0]).buffer,
          sizes: new Float64Array(3).buffer,
          truncated: false,
        },
      });
    });
    const input = row('output.instructionFilePath').querySelector('input')!;
    await act(() => {
      input.value = 'prompt';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const options = [...row('output.instructionFilePath').querySelectorAll('[role="option"]')].map(
      (o) => o.textContent,
    );
    expect(options).toEqual(['prompts.md', 'docs/prompt.md']);
    await act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    });
    await act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(lastSet()).toEqual({ type: 'set', path: 'output.instructionFilePath', value: 'prompts.md' });
  });

  it('processors: add, then remove', async () => {
    await mount({}, { ...allOpen, more: ['processing'] });
    const add = [...row('input.processors').querySelectorAll('button')].find((b) => b.textContent?.includes('Add'));
    await click(add);
    const [pattern, command] = row('input.processors').querySelectorAll<HTMLInputElement>('input');
    await typeAndCommit(pattern!, '**/*.ipynb');
    expect(sets()).toHaveLength(0);
    await typeAndCommit(command!, 'nbconvert {file}');
    expect(lastSet()).toEqual({
      type: 'set',
      path: 'input.processors',
      value: [{ pattern: '**/*.ipynb', command: 'nbconvert {file}' }],
    });
    await mount({ input: { processors: [{ pattern: 'a', command: 'b' }] } }, allOpen);
    await click(row('input.processors').querySelector('button[aria-label="Remove processor 1"]'));
    expect(lastSet()).toEqual({ type: 'set', path: 'input.processors', value: undefined });
  });
});

describe('sidebar structure', () => {
  it('section headers are buttons with aria-expanded and summaries', async () => {
    await mount({ output: { style: 'json' } });
    const header = root.querySelector('#section-output button[aria-expanded]')!;
    expect(header.getAttribute('aria-expanded')).toBe('false');
    expect(header.textContent).toContain('JSON to repomix-output.json');
    await click(header);
    expect(root.querySelector('#section-output button[aria-expanded]')?.getAttribute('aria-expanded')).toBe('true');
    expect(root.querySelector('[data-path="output.style"]')).not.toBeNull();
  });

  it('Show n more unfolds advanced settings; a changed advanced one stays visible', async () => {
    await mount({ output: { parsableStyle: true } }, { open: ['output'] });
    expect(root.querySelector('[data-path="output.parsableStyle"]')).not.toBeNull();
    expect(root.querySelector('[data-path="output.splitOutput"]')).toBeNull();
    const more = [...root.querySelectorAll('button')].find((b) => b.textContent === 'Show 2 more');
    await click(more);
    expect(root.querySelector('[data-path="output.splitOutput"]')).not.toBeNull();
  });

  it('the filter shows matches only, and Changed narrows further', async () => {
    await mount({ output: { compress: true } }, { filterOpen: true, filter: 'compress' });
    const shown = [...root.querySelectorAll('[data-path]')].map((e) => e.getAttribute('data-path'));
    expect(shown).toContain('output.compress');
    expect(shown).not.toContain('output.style');
    await click(root.querySelector('.rs-filter-option'));
    const changed = [...root.querySelectorAll('[data-path]')].map((e) => e.getAttribute('data-path'));
    expect(changed).toEqual(['output.compress']);
  });

  it('shows validation issues and notes under the row', async () => {
    await mount({ output: { filePath: 'out/[x].xml' } }, allOpen, (s) => {
      s.issues = [{ path: 'output.filePath', message: 'Bad path.', severity: 'error' }];
    });
    const text = row('output.filePath').textContent ?? '';
    expect(text).toContain('Bad path.');
    expect(text).toContain('as a glob');
  });

  it('the pack menu offers four ways to pack', async () => {
    await mount();
    await click(root.querySelector('button[aria-haspopup="menu"]'));
    const items = [...document.querySelectorAll('[role="menuitem"]')];
    expect(items.map((i) => i.textContent)).toEqual([
      'Pack to file',
      'Pack to clipboard',
      'Pack to file and clipboard',
      'Pack in terminal',
    ]);
    await act(() => {
      document
        .querySelector('[role="menu"]')!
        .dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    });
    await act(() => {
      document
        .querySelector('[role="menu"]')!
        .dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(sent.at(-1)).toEqual({ type: 'pack', mode: 'file', runner: 'terminal' });
    expect(document.querySelector('[role="menu"]')).toBeNull();
  });

  it('packing turns Pack into Cancel', async () => {
    await mount(undefined, undefined, (s) => {
      s.pack = { running: true, stage: 'Processing files' };
    });
    const cancel = [...root.querySelectorAll('button')].find((b) => b.textContent === 'Cancel');
    expect(root.textContent).toContain('Processing files');
    await click(cancel);
    expect(sent.at(-1)).toEqual({ type: 'pack.cancel' });
  });

  it('shows one banner by priority', async () => {
    await mount(undefined, undefined, (s) => {
      s.workspace.trusted = false;
      s.engine = { phase: 'error', verify: 'mismatch', error: 'boom' };
    });
    const banners = root.querySelectorAll('[data-banner]');
    expect([...banners].map((b) => b.getAttribute('data-banner'))).toEqual(['engine-error']);
  });

  it('pending bar offers Save and Discard in manual mode', async () => {
    await mount(undefined, undefined, (s) => {
      s.pending = { mode: 'manual', count: 3 };
    });
    expect(root.textContent).toContain('3 unsaved changes');
    await click([...root.querySelectorAll('button')].find((b) => b.textContent === 'Save'));
    expect(sent.at(-1)).toEqual({ type: 'config', action: 'save' });
  });
});

describe('str', () => {
  it('shows primitives and arrays as String() does, and objects as JSON', () => {
    expect(str('xml')).toBe('xml');
    expect(str(undefined)).toBe('');
    expect(str(null)).toBe('');
    expect(str(3)).toBe('3');
    expect(str(false)).toBe('false');
    expect(str(10n)).toBe('10');
    expect(str(['a', 'b', ['c', null]])).toBe('a,b,c,');
    expect(str({ a: 1 })).toBe('{"a":1}');
    expect(str(() => 1)).toBe('');
  });
});
