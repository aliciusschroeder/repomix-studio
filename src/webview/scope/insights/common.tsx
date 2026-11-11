// Small pieces shared by the insight tabs: persisted UI keys, path labels, weight bars, row lists.
import type { ComponentChildren } from 'preact';
import { useRef, useState } from 'preact/hooks';
import { formatTokens } from '../../../shared/format';
import { useStore } from '../../state/context';
import { paletteColor } from '../../state/derive';
import type { Store } from '../../state/store';

/** Reads a key of `ui.editor` (persisted with the webview state). */
export function editorValue<T>(store: Store, key: string, fallback: T, valid: (v: unknown) => boolean): T {
  const v = store.ui.value.editor[key];
  return valid(v) ? (v as T) : fallback;
}

export function setEditorValue(store: Store, key: string, value: unknown): void {
  store.setUi({ editor: { ...store.ui.peek().editor, [key]: value } });
}

/** Number formatter that follows `prefs.numberFormat`. */
export function useTokens(): (n: number) => string {
  const store = useStore();
  const mode = store.state.value?.prefs.numberFormat ?? 'compact';
  return (n: number) => formatTokens(n, mode);
}

export const splitPath = (path: string): { name: string; folder: string } => {
  const at = path.lastIndexOf('/');
  return at < 0 ? { name: path, folder: '' } : { name: path.slice(at + 1), folder: path.slice(0, at) };
};

/** Palette colour of the top-level folder that holds an entry. */
export function colorOf(store: Store, index: number): string {
  const idx = store.index.value;
  if (!idx || index < 0) return paletteColor(-1);
  const slot = idx.slotOf[index] ?? -1;
  return paletteColor(slot >= 0 ? (idx.slots[slot]?.colorIndex ?? -1) : -1);
}

/**
 * Name first, folder after it in muted text. The folder truncates from its start, so the part next to the
 * name (the most specific one) stays visible.
 */
export function PathLabel({ path, class: cls }: { path: string; class?: string }) {
  const { name, folder } = splitPath(path);
  return (
    <span class={`rs-ins-path${cls ? ` ${cls}` : ''}`}>
      <span class="rs-ins-name">{name}</span>
      {folder && (
        <span class="rs-ins-folder">
          {/* Marks keep the path in reading order inside the right-to-left box that does the truncation. */}
          <span>{`‎${folder}‎`}</span>
        </span>
      )}
    </span>
  );
}

/** The weight motif at row size: length is the share of the largest row, colour the top-level folder. */
export function WeightBar({ ratio, color }: { ratio: number; color: string }) {
  const pct = Math.max(0, Math.min(1, ratio)) * 100;
  return (
    <span class="rs-ins-bar" aria-hidden="true">
      {pct > 0 && <span class="rs-ins-bar-fill" style={{ width: `${pct}%`, background: color }} />}
    </span>
  );
}

export function Empty({ children, icon }: { children: ComponentChildren; icon?: string }) {
  return (
    <div class="rs-ins-empty">
      {icon && <i class={`codicon codicon-${icon}`} aria-hidden="true" />}
      <div class="rs-ins-empty-text">{children}</div>
    </div>
  );
}

export function GroupTitle({ children, aside }: { children: ComponentChildren; aside?: ComponentChildren }) {
  return (
    <div class="rs-ins-group-title">
      <h3>{children}</h3>
      {aside}
    </div>
  );
}

export interface RowListProps<T> {
  items: readonly T[];
  label: string;
  /** Unique key per item. */
  keyOf: (item: T) => string;
  render: (item: T, active: boolean) => ComponentChildren;
  /** Enter on a row. */
  onActivate?: (item: T, row: HTMLElement) => void;
  /** Delete on a row. */
  onDelete?: (item: T, row: HTMLElement) => void;
  class?: string;
}

/**
 * A list with one tab stop: arrows, Home and End move between rows; the row's own buttons are tabbable only
 * on the active row, so Tab walks the active row's actions and then leaves the list.
 */
export function RowList<T>({ items, label, keyOf, render, onActivate, onDelete, class: cls }: RowListProps<T>) {
  const [active, setActive] = useState(0);
  const ref = useRef<HTMLUListElement>(null);
  const current = Math.min(active, Math.max(0, items.length - 1));
  const focusRow = (i: number) => {
    setActive(i);
    ref.current?.querySelectorAll<HTMLElement>(':scope > li')[i]?.focus();
  };
  const onKeyDown = (e: KeyboardEvent) => {
    const row = (e.target as HTMLElement).closest('li');
    if (!row || row.parentElement !== ref.current) return;
    const i = Number(row.dataset.i);
    const onRow = e.target === row;
    switch (e.key) {
      case 'ArrowDown':
        focusRow(Math.min(items.length - 1, i + 1));
        break;
      case 'ArrowUp':
        focusRow(Math.max(0, i - 1));
        break;
      case 'Home':
        focusRow(0);
        break;
      case 'End':
        focusRow(items.length - 1);
        break;
      case 'Enter':
        if (!onRow || !onActivate) return;
        onActivate(items[i] as T, row);
        break;
      case 'Delete':
        if (!onRow || !onDelete) return;
        onDelete(items[i] as T, row);
        break;
      default:
        return;
    }
    e.preventDefault();
  };
  return (
    <ul
      ref={ref}
      class={`rs-ins-list${cls ? ` ${cls}` : ''}`}
      aria-label={label}
      onKeyDown={onKeyDown}
      onFocusIn={(e) => {
        const row = (e.target as HTMLElement).closest('li');
        if (row && row.parentElement === ref.current) setActive(Number(row.dataset.i));
      }}
    >
      {items.map((item, i) => (
        <li
          key={keyOf(item)}
          data-i={i}
          tabIndex={i === current ? 0 : -1}
          class={`rs-ins-row${i === current ? ' is-active' : ''}`}
        >
          {render(item, i === current)}
        </li>
      ))}
    </ul>
  );
}

/** Anchor point for the explanation popover: the row's left edge, just below it. */
export const anchorOf = (el: Element | null | undefined): { x: number; y: number } | undefined => {
  if (!el) return undefined;
  const r = el.getBoundingClientRect();
  return { x: r.left, y: r.bottom };
};

/** Context-menu attributes for a file or folder, exactly as the tree sets them. */
export const contextFor = (path: string, isDir: boolean, included: boolean, hasExt: boolean): string =>
  JSON.stringify({
    webviewSection: isDir ? 'rsDir' : 'rsFile',
    rsPath: path,
    rsIncluded: included,
    rsHasExt: hasExt,
    preventDefaultContextMenuItems: true,
  });
