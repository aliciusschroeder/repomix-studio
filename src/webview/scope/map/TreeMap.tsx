// Treemap of the files in scope, sized by tokens. Shown in the files column instead of the tree.
import type { ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { formatCount, formatPercent, formatTokens, plural } from '../../../shared/format';
import { KIND_DIR } from '../../../shared/model';
import { extensionOf } from '../../../shared/patterns';
import { useStore } from '../../state/context';
import { indexOfPath, paletteColor } from '../../state/derive';
import { getInsights } from '../../state/insights';
import { LinkButton } from '../../ui/Button';
import { closeTip, openTip } from '../../ui/Tooltip';
import { CELL_DIR, CELL_FILE, CELL_GROUP, CELL_REST, type Cell, LABEL_H, layoutMap } from './layout';

export interface TreeMapProps {
  /** Folder shown as the whole map, as a root-relative path; '' is the root. */
  zoom: string;
  onZoom: (path: string) => void;
}

const ROOT_CONTEXT = JSON.stringify({ preventDefaultContextMenuItems: true });

const nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1);
const parentOf = (path: string) => {
  const at = path.lastIndexOf('/');
  return at < 0 ? '' : path.slice(0, at);
};

/** Nearest cell in the direction of an arrow key, measured between centres; ties favour the straight line. */
function nearest(cells: readonly Cell[], from: number, key: string): number {
  const a = cells[from];
  if (!a) return from;
  const ax = a.x + a.w / 2;
  const ay = a.kind === CELL_GROUP ? a.y + LABEL_H / 2 : a.y + a.h / 2;
  let best = -1;
  let bestScore = Infinity;
  for (let i = 0; i < cells.length; i++) {
    if (i === from) continue;
    const c = cells[i] as Cell;
    const cx = c.x + c.w / 2;
    const cy = c.kind === CELL_GROUP ? c.y + LABEL_H / 2 : c.y + c.h / 2;
    const dx = cx - ax;
    const dy = cy - ay;
    let along: number;
    let across: number;
    if (key === 'ArrowRight') [along, across] = [dx, dy];
    else if (key === 'ArrowLeft') [along, across] = [-dx, dy];
    else if (key === 'ArrowDown') [along, across] = [dy, dx];
    else [along, across] = [-dy, dx];
    if (along <= 0.5) continue;
    const score = along + Math.abs(across) * 2;
    if (score < bestScore) {
      bestScore = score;
      best = i;
    }
  }
  return best < 0 ? from : best;
}

export function TreeMap({ zoom, onZoom }: TreeMapProps) {
  const store = useStore();
  const insights = getInsights(store);
  const canvas = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [active, setActive] = useState(0);
  /** Path of the cell that had focus, to restore it after a relayout. */
  const focusPath = useRef<string | undefined>(undefined);

  useLayoutEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      setSize((s) =>
        Math.round(r.width) === s.w && Math.round(r.height) === s.h
          ? s
          : { w: Math.round(r.width), h: Math.round(r.height) },
      );
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const universe = store.universe.value;
  const structure = insights.structure.value;
  const weights = insights.weights.value;
  const zoomIndex = zoom ? indexOfPath(universe, zoom) : -1;
  const zoomValid = !zoom || (zoomIndex >= 0 && universe?.kinds[zoomIndex] === KIND_DIR);

  const cells = useMemo(() => {
    if (!universe || !structure || !weights || !zoomValid || size.w <= 0 || size.h <= 0) return [];
    return layoutMap({ universe, structure, weights, zoom: zoomIndex, width: size.w, height: size.h });
  }, [universe, structure, weights, zoomIndex, zoomValid, size.w, size.h]);

  const pathOf = (c: Cell) => (c.index >= 0 ? (universe?.paths[c.index] as string) : '');
  const total = weights?.total ?? 0;
  const zoomTokens = zoomIndex >= 0 ? (weights?.tokens[zoomIndex] ?? 0) : total;
  const mode = store.state.value?.prefs.numberFormat ?? 'compact';
  const fmt = (n: number) => formatTokens(n, mode);

  const colorFor = (c: Cell): string => {
    const idx = store.index.value;
    const i = c.index >= 0 ? c.index : zoomIndex;
    if (!idx || i < 0) return paletteColor(-1);
    const slot = idx.slotOf[i] ?? -1;
    return paletteColor(slot >= 0 ? (idx.slots[slot]?.colorIndex ?? -1) : -1);
  };

  const labelOf = (c: Cell): string => {
    if (c.kind === CELL_REST) return plural(c.files, 'smaller file', 'smaller files');
    return nameOf(pathOf(c));
  };

  const ariaOf = (c: Cell): string => {
    const share = formatPercent(total > 0 ? c.tokens / total : 0);
    const what =
      c.kind === CELL_REST
        ? `${plural(c.files, 'smaller file', 'smaller files')}${c.index >= 0 ? ` in ${nameOf(pathOf(c))}` : ''}`
        : c.kind === CELL_FILE
          ? pathOf(c)
          : `Folder ${pathOf(c)}, ${plural(c.files, 'file', 'files')}`;
    return `${what}, ${formatCount(c.tokens)} tokens, ${share}`;
  };

  const tipFor = (c: Cell) => () => (
    <div class="rs-map-tip">
      <div class="rs-map-tip-name">
        <span class="rs-map-swatch" style={{ background: colorFor(c) }} />
        {c.kind === CELL_REST ? (
          <span>
            {plural(c.files, 'smaller file', 'smaller files')}
            {c.index >= 0 && (
              <>
                {' in '}
                <span class="rs-mono">{pathOf(c)}</span>
              </>
            )}
          </span>
        ) : (
          <span class="rs-mono">{pathOf(c)}</span>
        )}
      </div>
      <div class="rs-map-tip-figures">
        <span>{formatCount(c.tokens)} tokens</span>
        <span>{formatPercent(total > 0 ? c.tokens / total : 0)} of the scope</span>
        {c.kind !== CELL_FILE && c.kind !== CELL_REST && <span>{plural(c.files, 'file', 'files')}</span>}
      </div>
      <div class="rs-map-tip-hint">
        {c.kind === CELL_FILE
          ? 'Double-click to open'
          : c.kind === CELL_REST
            ? c.index !== zoomIndex
              ? 'Click to zoom into the folder'
              : 'Too small to show one by one'
            : 'Click to zoom in'}
      </div>
    </div>
  );

  const activate = (i: number, how: 'click' | 'open') => {
    const c = cells[i];
    if (!c) return;
    if (c.kind === CELL_FILE) {
      if (how === 'open' || store.state.value?.prefs.openFileOnClick) {
        store.post({ type: 'open', target: { what: 'file', path: pathOf(c) } });
      }
      return;
    }
    if (c.kind === CELL_REST) {
      if (c.index !== zoomIndex) zoomTo(c.index >= 0 ? pathOf(c) : '');
      return;
    }
    zoomTo(pathOf(c));
  };

  const zoomTo = (path: string) => {
    closeTip();
    if (canvas.current?.contains(document.activeElement)) focusPath.current = '\u0000first';
    onZoom(path);
  };

  const current = Math.min(active, Math.max(0, cells.length - 1));

  // After a relayout keep focus on the same entry, or on the first cell after a zoom.
  useLayoutEffect(() => {
    const want = focusPath.current;
    if (want === undefined) return;
    focusPath.current = undefined;
    let i = want === '\u0000first' ? 0 : cells.findIndex((c) => c.kind !== CELL_REST && pathOf(c) === want);
    if (i < 0) i = 0;
    setActive(i);
    canvas.current?.querySelector<HTMLElement>(`[data-cell="${i}"]`)?.focus();
    // pathOf is rebuilt every render from the same universe the cells come from.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [cells]);

  useEffect(() => () => closeTip(), []);

  const cellAt = (target: EventTarget | null): HTMLElement | null =>
    (target as HTMLElement | null)?.closest?.('[data-cell]') ?? null;
  const indexAt = (el: HTMLElement) => Number(el.dataset.cell);

  const onKeyDown = (e: KeyboardEvent) => {
    const el = cellAt(e.target);
    if (!el) return;
    const i = indexAt(el);
    let next = -1;
    switch (e.key) {
      case 'ArrowRight':
      case 'ArrowLeft':
      case 'ArrowUp':
      case 'ArrowDown':
        next = nearest(cells, i, e.key);
        break;
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = cells.length - 1;
        break;
      case 'Enter':
        e.preventDefault();
        activate(i, 'open');
        return;
      case 'Backspace':
        if (!zoom) return;
        e.preventDefault();
        zoomTo(parentOf(zoom));
        return;
      default:
        return;
    }
    e.preventDefault();
    setActive(next);
    canvas.current?.querySelector<HTMLElement>(`[data-cell="${next}"]`)?.focus();
  };

  const crumbs: { label: string; path: string }[] = [
    { label: store.state.value?.workspace.root?.label ?? 'Root', path: '' },
  ];
  if (zoom) {
    const parts = zoom.split('/');
    for (let k = 0; k < parts.length; k++)
      crumbs.push({ label: parts[k] as string, path: parts.slice(0, k + 1).join('/') });
  }

  let message: ComponentChildren;
  if (!universe || !weights) message = 'The map appears here once the scope is known.';
  else if (!zoomValid)
    message = (
      <>
        This folder is no longer there. <LinkButton onClick={() => onZoom('')}>Show the whole scope</LinkButton>
      </>
    );
  else if (store.totals.value.files === 0) message = 'No files are in scope. Files appear here, sized by tokens.';
  else if (zoomTokens <= 0)
    message =
      total <= 0 ? (
        'Counting tokens. Files appear here, sized by tokens, as counts arrive.'
      ) : (
        <>
          Nothing in scope with tokens under this folder.{' '}
          <LinkButton onClick={() => onZoom(parentOf(zoom))}>Zoom out</LinkButton>
        </>
      );

  return (
    <div class="rs-map" data-vscode-context={ROOT_CONTEXT}>
      <div class="rs-map-bar">
        <nav class="rs-map-crumbs" aria-label="Map location">
          {crumbs.map((c, k) => {
            const last = k === crumbs.length - 1;
            return (
              <span key={c.path} class="rs-map-crumb">
                {k > 0 && (
                  <span class="rs-map-sep" aria-hidden="true">
                    /
                  </span>
                )}
                {last ? (
                  <span aria-current="location" class="rs-map-here">
                    {c.label}
                  </span>
                ) : (
                  <button type="button" class="rs-map-crumb-button" onClick={() => zoomTo(c.path)}>
                    {c.label}
                  </button>
                )}
              </span>
            );
          })}
        </nav>
        {zoomTokens > 0 && (
          <span class="rs-map-figure">
            {fmt(zoomTokens)} tokens{zoom ? `, ${formatPercent(total > 0 ? zoomTokens / total : 0)}` : ''}
          </span>
        )}
      </div>
      <div
        ref={canvas}
        class="rs-map-canvas"
        role="group"
        aria-label={`Treemap of ${zoom || 'the scope'}: arrow keys move, Enter opens or zooms, Backspace zooms out`}
        onKeyDown={onKeyDown}
        onPointerOver={(e) => {
          const el = cellAt(e.target);
          if (el && e.pointerType !== 'touch') openTip(el, tipFor(cells[indexAt(el)] as Cell));
        }}
        onPointerLeave={() => closeTip()}
        onFocusIn={(e) => {
          const el = cellAt(e.target);
          if (!el) return;
          setActive(indexAt(el));
          if (el.matches(':focus-visible')) openTip(el, tipFor(cells[indexAt(el)] as Cell), { delay: 0 });
        }}
        onFocusOut={(e) => {
          const el = cellAt(e.target);
          if (el) closeTip(el);
        }}
        onClick={(e) => {
          const el = cellAt(e.target);
          if (el) activate(indexAt(el), 'click');
        }}
        onDblClick={(e) => {
          const el = cellAt(e.target);
          if (el && cells[indexAt(el)]?.kind === CELL_FILE) activate(indexAt(el), 'open');
        }}
      >
        {message ? (
          <div class="rs-map-message">{message}</div>
        ) : (
          cells.map((c, i) => {
            const path = pathOf(c);
            const isDir = c.kind === CELL_DIR || c.kind === CELL_GROUP;
            const context =
              c.kind === CELL_REST
                ? undefined
                : JSON.stringify({
                    webviewSection: isDir ? 'rsDir' : 'rsFile',
                    rsPath: path,
                    rsIncluded: true,
                    rsHasExt: !isDir && extensionOf(path) !== '',
                    preventDefaultContextMenuItems: true,
                  });
            const showLabel = c.kind === CELL_GROUP || (c.w >= 44 && c.h >= 18);
            const showTokens = c.kind !== CELL_GROUP && c.w >= 56 && c.h >= 34;
            const kind =
              c.kind === CELL_FILE
                ? 'is-file'
                : c.kind === CELL_GROUP
                  ? 'is-group'
                  : c.kind === CELL_DIR
                    ? 'is-dir'
                    : 'is-rest';
            return (
              <div
                key={`${c.kind}:${c.index}:${i}`}
                data-cell={i}
                data-path={c.kind === CELL_REST ? undefined : path}
                data-vscode-context={context}
                role="button"
                tabIndex={i === current ? 0 : -1}
                aria-label={ariaOf(c)}
                class={`rs-map-cell ${kind}`}
                style={{
                  left: `${Math.round(c.x)}px`,
                  top: `${Math.round(c.y)}px`,
                  width: `${Math.max(0, Math.round(c.x + c.w) - Math.round(c.x))}px`,
                  height: `${Math.max(0, Math.round(c.y + c.h) - Math.round(c.y))}px`,
                  '--rs-cell': colorFor(c),
                }}
              >
                {showLabel && (
                  <span class="rs-map-label" aria-hidden="true">
                    <span class="rs-map-name">{labelOf(c)}</span>
                    {c.kind === CELL_GROUP && c.w >= 120 && <span class="rs-map-tokens">{fmt(c.tokens)}</span>}
                  </span>
                )}
                {showTokens && (
                  <span class="rs-map-tokens is-below" aria-hidden="true">
                    {fmt(c.tokens)}
                  </span>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
