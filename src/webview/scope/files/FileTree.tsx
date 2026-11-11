// The virtualized files tree: one 22px row per visible entry, ARIA tree semantics, roving tabindex.
import { useComputed } from '@preact/signals';
import { useEffect, useLayoutEffect, useMemo, useRef } from 'preact/hooks';
import { bitGet } from '../../../shared/bits';
import { formatTokens } from '../../../shared/format';
import {
  type Bits,
  EXCLUDE_MASK,
  IGNORE_MASK,
  KIND_DIR,
  KIND_FILE,
  KIND_SYMLINK,
  LEVEL_COMPRESS,
  LEVEL_TREE_ONLY,
  R_CUSTOM,
  R_UNSCANNED,
  T_ERROR,
  T_ESTIMATE,
  T_EXACT,
  T_PENDING,
} from '../../../shared/model';
import { extensionOf } from '../../../shared/patterns';
import { useStore } from '../../state/context';
import { paletteColor } from '../../state/derive';
import type { Store } from '../../state/store';
import {
  AGG_ESTIMATE,
  AGG_PENDING,
  type FlatRows,
  ROW_CLOSED,
  ROW_LEAF,
  ROW_OPEN,
  TRI_ALL,
  TRI_NONE,
  TRI_SOME,
  type TreeAggregates,
} from '../../state/treeModel';
import { Icon } from '../../ui/Icon';
import { useTip } from '../../ui/Tooltip';
import { type ScrollRequest, VirtualList } from '../../ui/VirtualList';
import { hoveredRule, toggleEntry } from '../contracts';
import { explainPath } from '../ExplainPopover';
import { draftMatch } from '../rules/draft';
import { primaryReason, REASON_ORDER, reasonLabels, SOURCE_LABEL, SOURCE_OF_BIT, skipLabel } from './reasons';
import { getTreeState, type TreeState } from './treeState';

export const ROW_HEIGHT = 22;
const INDENT = 12;

const rowId = (i: number) => `rs-t-${i}`;

function iconFor(kind: number, open: boolean, path: string): string {
  if (kind === KIND_DIR) return open ? 'folder-opened' : 'folder';
  if (kind === KIND_SYMLINK) return 'file-symlink-file';
  if (kind !== KIND_FILE) return 'question';
  switch (extensionOf(path).toLowerCase()) {
    case 'md':
    case 'mdx':
      return 'markdown';
    case 'json':
    case 'jsonc':
      return 'json';
    case 'png':
    case 'jpg':
    case 'jpeg':
    case 'gif':
    case 'svg':
    case 'webp':
    case 'ico':
      return 'file-media';
    case 'zip':
    case 'gz':
    case 'tgz':
      return 'file-zip';
    default:
      return 'file';
  }
}

/** Which ignore rules hide an unread folder, in words. */
function hiddenBy(store: Store, i: number, flags: number): string {
  const parts: string[] = [];
  const scope = store.scope.peek();
  if (flags & R_CUSTOM && scope) {
    for (const rule of store.state.peek()?.rules ?? []) {
      const sets = scope.rules[rule.id];
      if (rule.list === 'ignore' && rule.enabled && sets && bitGet(sets.match, i)) parts.push(`"${rule.pattern}"`);
    }
  }
  for (const r of REASON_ORDER) {
    if (!(flags & r.bit & IGNORE_MASK) || r.bit === R_CUSTOM) continue;
    const source = SOURCE_OF_BIT[r.bit];
    if (source) parts.push(source === 'defaults' ? 'the default patterns' : SOURCE_LABEL[source]);
  }
  return parts.length ? parts.join(', ') : 'an ignore rule';
}

interface RowProps {
  store: Store;
  tree: TreeState;
  agg: TreeAggregates;
  flat: FlatRows;
  row: number;
  active: boolean;
  /** Shown as selected: only once the user picked a row (the first row is merely tabbable). */
  selected: boolean;
  highlight: Bits | undefined;
  litWithin: Uint8Array | undefined;
  pulse: Uint8Array | undefined;
  numberFormat: 'compact' | 'full';
  onActivate: (row: number) => void;
}

function TokenCell({ store, agg, i, numberFormat }: Pick<RowProps, 'store' | 'agg' | 'numberFormat'> & { i: number }) {
  const s = agg.structure;
  const kind = s.kinds[i];
  const fmt = (n: number) => formatTokens(n, numberFormat);
  if (kind === KIND_FILE) {
    const t = store.tokens.value;
    const state = t && t.states.length === s.n ? (t.states[i] as number) : T_PENDING;
    const count = t && t.tokens.length === s.n ? (t.tokens[i] as number) : 0;
    const skip = skipLabel(state);
    if (skip) return <span class="rs-tskip">{skip}</span>;
    if (state === T_PENDING)
      return (
        <span class="rs-tpending">
          <span class="rs-visually-hidden">Counting</span>
        </span>
      );
    if (state === T_ERROR) return <span class="rs-tskip">error</span>;
    if (state === T_EXACT || state === T_ESTIMATE)
      return (
        <span class="rs-tsum">
          {state === T_ESTIMATE ? '≈' : ''}
          {fmt(count)}
        </span>
      );
    return null;
  }
  if (kind !== KIND_DIR) return null;
  const inT = agg.inTokens[i] as number;
  const allT = agg.allTokens[i] as number;
  const partial = (agg.inFiles[i] as number) < (agg.allFiles[i] as number) && allT > inT;
  const approx = ((agg.pending[i] as number) & (AGG_PENDING | AGG_ESTIMATE)) !== 0;
  if ((agg.allFiles[i] as number) === 0) return null;
  if ((agg.inFiles[i] as number) === 0) return allT > 0 ? <span class="rs-ttotal">{fmt(allT)}</span> : null;
  return (
    <>
      <span class="rs-tsum">
        {approx ? '≈' : ''}
        {fmt(inT)}
      </span>
      {partial && fmt(allT) !== fmt(inT) && <span class="rs-ttotal">{fmt(allT)}</span>}
    </>
  );
}

function ReasonTag({ store, i, flags, path }: { store: Store; i: number; flags: number; path: string }) {
  const s = store.universe.peek();
  const unscanned = s && s.kinds[i] === KIND_DIR && (flags & R_UNSCANNED) !== 0;
  const tag = unscanned ? 'not scanned' : REASON_ORDER.find((r) => r.bit === primaryReason(flags))?.tag;
  const tip = useTip(() =>
    unscanned ? (
      <span>
        Not scanned: hidden by {hiddenBy(store, i, flags)}. Repomix does not read folders it ignores as a whole.
        <br />
        <span class="rs-muted">Click for details</span>
      </span>
    ) : (
      <span>
        {reasonLabels(flags).join('. ')}.
        <br />
        <span class="rs-muted">Click for details</span>
      </span>
    ),
  );
  if (!tag) return null;
  return (
    <button
      type="button"
      tabIndex={-1}
      class="rs-ttag"
      {...tip}
      onClick={(e) => {
        e.stopPropagation();
        const r = e.currentTarget.getBoundingClientRect();
        void explainPath(store, path, { x: r.left, y: r.bottom });
      }}
    >
      {tag}
    </button>
  );
}

function LevelBadge({ level }: { level: number }) {
  const compress = level === LEVEL_COMPRESS;
  const tip = useTip(
    compress ? 'Compressed: only signatures and structure are packed' : 'Listed in the tree only, no content',
  );
  return (
    <span class="rs-tbadge" {...tip}>
      <span aria-hidden="true">{compress ? 'C' : 'T'}</span>
      <span class="rs-visually-hidden">{compress ? 'Compressed' : 'Tree only'}</span>
    </span>
  );
}

function TreeRow({
  store,
  tree,
  agg,
  flat,
  row,
  active,
  selected,
  highlight,
  litWithin,
  pulse,
  numberFormat,
  onActivate,
}: RowProps) {
  const i = flat.rows[row] as number;
  const s = agg.structure;
  const scope = store.scope.value;
  const index = store.index.value;
  if (!scope) return null;
  const path = s.paths[i] as string;
  const name = path.slice(s.nameStart[i]);
  const kind = s.kinds[i] as number;
  const isDir = kind === KIND_DIR;
  const flags = scope.flags[i] as number;
  const tri = agg.tri[i] as number;
  const open = flat.open[row] as number;
  const out = (flags & EXCLUDE_MASK) !== 0 || (isDir && tri === TRI_NONE);
  const level = kind === KIND_FILE ? (scope.levels[i] as number) : 0;
  const parent = s.parent[i] as number;
  const parentFlags = parent >= 0 ? (scope.flags[parent] as number) : 0;
  // Inside an excluded folder every row would repeat the folder's tag; the folder carries it.
  const showTag = (flags & EXCLUDE_MASK) !== 0 && primaryReason(flags) !== primaryReason(parentFlags);
  const max = agg.maxChildIn[parent < 0 ? s.n : parent] as number;
  const share = !out && max > 0 ? (agg.inTokens[i] as number) / max : 0;
  const slot = index && index.universeRev === store.universe.value?.rev ? (index.slotOf[i] as number) : -1;
  const color = slot >= 0 ? paletteColor(index?.slots[slot]?.colorIndex ?? -1) : paletteColor(-1);
  const lit = !!highlight && bitGet(highlight, i);
  const within = !lit && !!litWithin && litWithin[i] === 1;
  const pulsing = !!pulse && pulse[i] === 1;
  const checked = tri === TRI_ALL ? 'true' : tri === TRI_SOME ? 'mixed' : 'false';
  const context = JSON.stringify({
    webviewSection: isDir ? 'rsDir' : 'rsFile',
    preventDefaultContextMenuItems: true,
    rsPath: path,
    rsIncluded: tri !== TRI_NONE,
    rsHasExt: !isDir && extensionOf(path) !== '',
  });
  const toggle = (e: { currentTarget: EventTarget | null }) => {
    const el = (e.currentTarget as HTMLElement).closest('.rs-trow') ?? (e.currentTarget as HTMLElement);
    const r = el.getBoundingClientRect();
    void toggleEntry(store, path, isDir, tri !== TRI_ALL, { x: r.left + 24, y: r.bottom });
  };
  return (
    <div
      id={rowId(i)}
      role="treeitem"
      aria-level={(s.depth[i] as number) + 1}
      aria-setsize={flat.size[row]}
      aria-posinset={flat.pos[row]}
      aria-expanded={open === ROW_LEAF ? undefined : open === ROW_OPEN}
      aria-selected={selected}
      aria-checked={checked}
      aria-label={name}
      tabIndex={active ? 0 : -1}
      data-path={path}
      data-row={row}
      data-vscode-context={context}
      class={`rs-trow${out ? ' is-out' : ''}${selected ? ' is-active' : ''}${lit ? ' is-lit' : ''}${within ? ' is-lit-within' : ''}${pulsing ? ' is-pulse' : ''}`}
      style={{ paddingLeft: `${4 + (s.depth[i] as number) * INDENT}px` }}
      onClick={(e) => {
        onActivate(row);
        if (isDir && open !== ROW_LEAF && !(e.target as HTMLElement).closest('.rs-tcheck')) {
          tree.setExpanded(path, open !== ROW_OPEN);
        } else if (!isDir && store.state.peek()?.prefs.openFileOnClick) {
          store.post({ type: 'open', target: { what: 'file', path } });
        }
      }}
      onDblClick={() => {
        if (kind === KIND_FILE) store.post({ type: 'open', target: { what: 'file', path } });
      }}
    >
      <span class="rs-twistie" aria-hidden="true">
        {open !== ROW_LEAF && <Icon name={open === ROW_OPEN ? 'chevron-down' : 'chevron-right'} />}
      </span>
      <span
        class={`rs-tcheck is-${tri === TRI_ALL ? 'all' : tri === TRI_SOME ? 'some' : 'none'}`}
        aria-hidden="true"
        onClick={(e) => {
          e.stopPropagation();
          onActivate(row);
          toggle(e);
        }}
      >
        {tri === TRI_ALL && <Icon name="check" />}
        {tri === TRI_SOME && <Icon name="dash" />}
      </span>
      <Icon name={iconFor(kind, open === ROW_OPEN, path)} class="rs-ticon" />
      <span class="rs-tname">{name}</span>
      {(level === LEVEL_COMPRESS || level === LEVEL_TREE_ONLY) && !out && <LevelBadge level={level} />}
      {showTag && <ReasonTag store={store} i={i} flags={flags} path={path} />}
      <span class="rs-tfill" />
      <span class="rs-ttokens">
        <TokenCell store={store} agg={agg} i={i} numberFormat={numberFormat} />
      </span>
      <span class="rs-tbar" aria-hidden="true">
        {share > 0 && <span style={{ width: `${Math.max(4, share * 100)}%`, background: color }} />}
      </span>
    </div>
  );
}

export interface FileTreeProps {
  flat: FlatRows;
  agg: TreeAggregates;
}

export function FileTree({ flat, agg }: FileTreeProps) {
  const store = useStore();
  const tree = getTreeState(store);
  const listRef = useRef<HTMLDivElement | null>(null);
  const typed = useRef({ text: '', at: 0 });
  const wantFocus = useRef(false);
  const s = agg.structure;
  const highlight = useComputed(() => {
    const id = hoveredRule.value;
    return draftMatch.value ?? (id ? store.scope.value?.rules[id]?.match : undefined);
  }).value;
  // Folders that hold a highlighted entry are marked too, so a match deep in a closed folder is not lost.
  const litWithin = useMemo(() => {
    if (!highlight) return undefined;
    const mask = new Uint8Array(s.n);
    for (let i = s.n - 1; i >= 0; i--) {
      if (!bitGet(highlight, i) && !mask[i]) continue;
      const p = s.parent[i] as number;
      if (p >= 0) mask[p] = 1;
    }
    return mask;
  }, [highlight, s]);
  const pulse = tree.pulse.value?.mask;
  const numberFormat = store.state.value?.prefs.numberFormat ?? 'compact';

  // Row of the active path; falls back to the first row.
  const activePath = tree.active.value;
  const activeRow = useMemo(() => {
    if (activePath === undefined) return flat.length > 0 ? 0 : -1;
    for (let r = 0; r < flat.length; r++) if (s.paths[flat.rows[r] as number] === activePath) return r;
    return flat.length > 0 ? 0 : -1;
  }, [flat, activePath, s]);

  const scrollReq = tree.scrollTo.value;
  const scrollTo = useMemo<ScrollRequest | undefined>(() => {
    if (!scrollReq) return undefined;
    for (let r = 0; r < flat.length; r++)
      if (s.paths[flat.rows[r] as number] === scrollReq.path)
        return { index: r, seq: scrollReq.seq, align: scrollReq.align };
    return undefined;
  }, [scrollReq, flat, s]);

  const focusSeq = useRef(0);
  const activate = (row: number, focus = false, align: 'nearest' | 'center' = 'nearest') => {
    const i = flat.rows[row];
    if (i === undefined) return;
    const path = s.paths[i] as string;
    tree.active.value = path;
    if (focus) {
      wantFocus.current = true;
      tree.scrollTo.value = { path, seq: ++focusSeq.current + 1e6, align };
    }
  };

  useLayoutEffect(() => {
    if (!wantFocus.current || activeRow < 0) return;
    const el = listRef.current?.querySelector<HTMLElement>(`#${rowId(flat.rows[activeRow] as number)}`);
    if (el) {
      el.focus();
      wantFocus.current = false;
    }
  });

  useEffect(() => {
    const t = setTimeout(() => {
      tree.persist();
    }, 300);
    return () => clearTimeout(t);
  }, [activePath, tree]);

  const onKeyDown = (e: KeyboardEvent) => {
    if ((e.target as HTMLElement).closest('input, select, textarea')) return;
    if (activeRow < 0) return;
    const i = flat.rows[activeRow] as number;
    const path = s.paths[i] as string;
    const open = flat.open[activeRow] as number;
    const page = Math.max(1, Math.floor((listRef.current?.clientHeight ?? 400) / ROW_HEIGHT) - 1);
    const move = (to: number) => activate(Math.max(0, Math.min(flat.length - 1, to)), true);
    switch (e.key) {
      case 'ArrowDown':
        move(activeRow + 1);
        break;
      case 'ArrowUp':
        move(activeRow - 1);
        break;
      case 'PageDown':
        move(activeRow + page);
        break;
      case 'PageUp':
        move(activeRow - page);
        break;
      case 'Home':
        move(0);
        break;
      case 'End':
        move(flat.length - 1);
        break;
      case 'ArrowRight':
        if (open === ROW_CLOSED) tree.setExpanded(path, true);
        else if (open === ROW_OPEN) move(activeRow + 1);
        break;
      case 'ArrowLeft': {
        if (open === ROW_OPEN) {
          tree.setExpanded(path, false);
          break;
        }
        const parent = s.parent[i] as number;
        if (parent < 0) break;
        for (let r = activeRow - 1; r >= 0; r--)
          if (flat.rows[r] === parent) {
            move(r);
            break;
          }
        break;
      }
      case ' ': {
        const el = listRef.current?.querySelector<HTMLElement>(`#${rowId(i)}`);
        const r = el?.getBoundingClientRect();
        const tri = agg.tri[i];
        void toggleEntry(
          store,
          path,
          s.kinds[i] === KIND_DIR,
          tri !== TRI_ALL,
          r ? { x: r.left + 24, y: r.bottom } : undefined,
        );
        break;
      }
      case 'Enter': {
        if (e.shiftKey || e.altKey) {
          const el = listRef.current?.querySelector<HTMLElement>(`#${rowId(i)}`);
          const r = el?.getBoundingClientRect();
          void explainPath(store, path, r ? { x: r.left + 24, y: r.bottom } : undefined);
        } else if (s.kinds[i] === KIND_FILE) store.post({ type: 'open', target: { what: 'file', path } });
        else if (open !== ROW_LEAF) tree.setExpanded(path, open !== ROW_OPEN);
        break;
      }
      default: {
        if (e.key.length !== 1 || e.ctrlKey || e.metaKey || e.altKey || !/\S/.test(e.key)) return;
        const now = Date.now();
        const t = typed.current;
        t.text = now - t.at > 700 ? e.key.toLowerCase() : t.text + e.key.toLowerCase();
        t.at = now;
        // A repeated single letter cycles through the rows that start with it.
        const start = t.text.length === 1 ? activeRow + 1 : activeRow;
        for (let k = 0; k < flat.length; k++) {
          const r = (start + k) % flat.length;
          if ((s.lowerNames[flat.rows[r] as number] as string).startsWith(t.text)) {
            move(r);
            break;
          }
        }
      }
    }
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <VirtualList
      listRef={listRef}
      class="rs-tree"
      role="tree"
      aria-label="Files"
      aria-multiselectable={false}
      count={flat.length}
      rowHeight={ROW_HEIGHT}
      pinned={activeRow >= 0 ? activeRow : undefined}
      scrollTo={scrollTo}
      onKeyDown={onKeyDown}
      renderRow={(row) => (
        <TreeRow
          store={store}
          tree={tree}
          agg={agg}
          flat={flat}
          row={row}
          active={row === activeRow}
          selected={row === activeRow && activePath !== undefined}
          highlight={highlight}
          litWithin={litWithin}
          pulse={pulse}
          numberFormat={numberFormat}
          onActivate={(r) => activate(r)}
        />
      )}
    />
  );
}
