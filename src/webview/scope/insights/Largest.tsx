// Largest: files (or folders) in scope by tokens, with share, a weight bar and row actions.
import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import { formatCount, formatPercent, plural } from '../../../shared/format';
import { KIND_DIR, LEVEL_COMPRESS } from '../../../shared/model';
import { extensionOf } from '../../../shared/patterns';
import { useStore } from '../../state/context';
import { getInsights } from '../../state/insights';
import { IconButton, LinkButton } from '../../ui/Button';
import { Segmented } from '../../ui/Segmented';
import { useTip } from '../../ui/Tooltip';
import { revealInTree, toggleEntry } from '../contracts';
import {
  anchorOf,
  colorOf,
  contextFor,
  Empty,
  editorValue,
  PathLabel,
  RowList,
  setEditorValue,
  useTokens,
  WeightBar,
} from './common';

const PAGE = 100;
const MODES = [
  { value: 'files', label: 'Files' },
  { value: 'folders', label: 'Folders' },
] as const;

interface Item {
  index: number;
  path: string;
  isDir: boolean;
  tokens: number;
  files: number;
}

function RowTip({ item, total }: { item: Item; total: number }) {
  return (
    <div class="rs-ins-tip">
      <div class="rs-mono">{item.path}</div>
      <div class="rs-ins-tip-figures">
        <span>{formatCount(item.tokens)} tokens</span>
        <span>{formatPercent(total > 0 ? item.tokens / total : 0)} of the scope</span>
        {item.isDir && <span>{plural(item.files, 'file', 'files')}</span>}
      </div>
    </div>
  );
}

function LargestRow({ item, total, max, active }: { item: Item; total: number; max: number; active: boolean }) {
  const store = useStore();
  const fmt = useTokens();
  const tip = useTip(() => <RowTip item={item} total={total} />);
  const compressed = store.scope.value?.levels[item.index] === LEVEL_COMPRESS;
  const tab = active ? 0 : -1;
  const open = () =>
    store.post({
      type: 'open',
      target: item.isDir ? { what: 'explorer', path: item.path } : { what: 'file', path: item.path },
    });
  return (
    <div
      class="rs-ins-cells"
      data-path={item.path}
      data-vscode-context={contextFor(item.path, item.isDir, true, !item.isDir && extensionOf(item.path) !== '')}
      onDblClick={() => revealInTree(store, item.path)}
    >
      <span class="rs-ins-main" {...tip}>
        <PathLabel path={item.path} />
      </span>
      <span class="rs-ins-num">{fmt(item.tokens)}</span>
      <span class="rs-ins-share">{formatPercent(total > 0 ? item.tokens / total : 0)}</span>
      <WeightBar ratio={max > 0 ? item.tokens / max : 0} color={colorOf(store, item.index)} />
      <span class="rs-ins-actions">
        <IconButton
          icon="eye-closed"
          label="Exclude"
          tabIndex={tab}
          onClick={(e) =>
            void toggleEntry(store, item.path, item.isDir, false, anchorOf(e.currentTarget.closest('li')))
          }
        />
        <IconButton
          icon={compressed ? 'unfold' : 'fold'}
          label={compressed ? 'Full' : 'Compress'}
          tip={compressed ? 'Full: pack the whole content again' : 'Compress: keep signatures, drop bodies'}
          tabIndex={tab}
          onClick={() => store.setLevel(item.path, item.isDir, compressed ? 'full' : 'compress')}
        />
        <IconButton
          icon={item.isDir ? 'folder-opened' : 'go-to-file'}
          label={item.isDir ? 'Open in Explorer view' : 'Open'}
          tabIndex={tab}
          onClick={open}
        />
        <IconButton
          icon="list-tree"
          label="Reveal in tree"
          tabIndex={tab}
          onClick={() => revealInTree(store, item.path)}
        />
      </span>
    </div>
  );
}

export function Largest() {
  const store = useStore();
  const insights = getInsights(store);
  const fmt = useTokens();
  const mode = editorValue<'files' | 'folders'>(
    store,
    'insightsLargest',
    'files',
    (v) => v === 'files' || v === 'folders',
  );
  const [shown, setShown] = useState(PAGE);
  const universe = store.universe.value;
  const weights = insights.weights.value;
  const totals = store.totals.value;

  let body: ComponentChildren;
  if (!universe || !weights) {
    body = <Empty>The largest files appear here once the scope is known.</Empty>;
  } else if (totals.files === 0) {
    body = <Empty>No files are in scope. Files appear here, heaviest first, as soon as rules let some in.</Empty>;
  } else {
    const ranked = mode === 'files' ? insights.rankedFiles.value : insights.rankedFolders.value;
    if (ranked.length === 0) {
      body = <Empty icon="loading">Counting tokens. The heaviest {mode} appear here as counts arrive.</Empty>;
    } else {
      const items: Item[] = [];
      for (const i of ranked.subarray(0, shown)) {
        items.push({
          index: i,
          path: universe.paths[i] as string,
          isDir: universe.kinds[i] === KIND_DIR,
          tokens: weights.tokens[i] as number,
          files: weights.files[i] as number,
        });
      }
      const max = items[0]?.tokens ?? 0;
      const more = ranked.length - items.length;
      body = (
        <>
          <RowList
            items={items}
            label={mode === 'files' ? 'Largest files' : 'Largest folders'}
            keyOf={(it) => it.path}
            onActivate={(it) => revealInTree(store, it.path)}
            onDelete={(it, row) => void toggleEntry(store, it.path, it.isDir, false, anchorOf(row))}
            render={(it, active) => <LargestRow item={it} total={weights.total} max={max} active={active} />}
          />
          {more > 0 && (
            <div class="rs-ins-more">
              <LinkButton onClick={() => setShown(shown + PAGE)}>
                Show {formatCount(Math.min(PAGE, more))} more
              </LinkButton>
              <span class="rs-muted">of {formatCount(ranked.length)}</span>
            </div>
          )}
        </>
      );
    }
  }

  return (
    <div class="rs-ins-largest">
      <div class="rs-ins-toolbar">
        <Segmented
          value={mode}
          options={MODES}
          ariaLabel="Show"
          onChange={(v) => {
            setShown(PAGE);
            setEditorValue(store, 'insightsLargest', v);
          }}
        />
        {weights && totals.files > 0 && (
          <span class="rs-ins-caption">
            {totals.approximate ? '≈' : ''}
            {fmt(weights.total)} tokens in {plural(totals.files, 'file', 'files')}
          </span>
        )}
      </div>
      {body}
    </div>
  );
}
