// Files column of the Scope Editor: toolbar, then the tree (or the map).
import { useSignalEffect } from '@preact/signals';
import type { ComponentChildren } from 'preact';
import { useRef } from 'preact/hooks';
import type { StudioState } from '../../../shared/model';
import { useStore } from '../../state/context';
import { changedEntries, type TreeAggregates, type TreeSort, type TreeView } from '../../state/treeModel';
import { IconButton, LinkButton } from '../../ui/Button';
import { Icon } from '../../ui/Icon';
import { Segmented } from '../../ui/Segmented';
import { Select } from '../../ui/Select';
import { focusedRule } from '../contracts';
import { TreeMap } from '../map/TreeMap';
import { FileTree } from './FileTree';
import { getTreeState } from './treeState';

const VIEW_OPTIONS: { value: TreeView; label: string }[] = [
  { value: 'all', label: 'All files' },
  { value: 'in', label: 'In scope' },
  { value: 'out', label: 'Out of scope' },
  { value: 'changed', label: 'Changed since baseline' },
];

const SORT_OPTIONS: { value: TreeSort; label: string }[] = [
  { value: 'name', label: 'By name' },
  { value: 'tokens', label: 'By tokens' },
];

const MODE_OPTIONS = [
  { value: 'tree', label: 'Tree', help: 'Folders and files with their tokens' },
  { value: 'map', label: 'Map', help: 'Files in scope as areas sized by tokens' },
];

function Toolbar() {
  const store = useStore();
  const tree = getTreeState(store);
  const state = store.state.value as StudioState;
  const filterRef = useRef<HTMLInputElement>(null);
  const focus = focusedRule.value;
  const rule = focus ? state.rules.find((r) => r.id === focus) : undefined;
  const isTree = tree.mode.value === 'tree';
  return (
    <div class="rs-ftools">
      <div class="rs-ftools-row">
        {isTree && (
          <label class="rs-ffilter">
            <Icon name="search" />
            <input
              ref={filterRef}
              type="text"
              class="rs-ffilter-input"
              placeholder="Filter by name or path"
              aria-label="Filter files by name or path"
              spellcheck={false}
              autocomplete="off"
              value={tree.filter.value}
              onInput={(e) => {
                tree.filter.value = e.currentTarget.value;
                tree.collapsed.value = new Set();
              }}
              onKeyDown={(e) => {
                if (e.key === 'Escape' && tree.filter.value) {
                  e.preventDefault();
                  e.stopPropagation();
                  tree.filter.value = '';
                  tree.persist();
                } else if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  (document.querySelector('.rs-trow[tabindex="0"]') as HTMLElement | null)?.focus();
                }
              }}
              onBlur={() => tree.persist()}
            />
            {tree.filter.value && (
              <IconButton
                icon="close"
                label="Clear filter"
                class="rs-ffilter-clear"
                onClick={() => {
                  tree.filter.value = '';
                  tree.persist();
                  filterRef.current?.focus();
                }}
              />
            )}
          </label>
        )}
        {isTree && (
          <Select
            class="rs-fview"
            value={tree.view.value}
            options={VIEW_OPTIONS}
            ariaLabel="Show"
            onChange={(v) => {
              tree.view.value = v as TreeView;
              tree.collapsed.value = new Set();
              tree.persist();
            }}
          />
        )}
        {isTree && (
          <Select
            class="rs-fsort"
            value={tree.sort.value}
            options={SORT_OPTIONS}
            ariaLabel="Sort"
            onChange={(v) => {
              tree.sort.value = v as TreeSort;
              tree.persist();
            }}
          />
        )}
        {isTree && <IconButton icon="expand-all" label="Expand all" onClick={() => tree.expandAll()} />}
        {isTree && <IconButton icon="collapse-all" label="Collapse all" onClick={() => tree.collapseAll()} />}
        <span class="rs-fmode">
          <Segmented
            value={tree.mode.value}
            options={MODE_OPTIONS}
            ariaLabel="Files as"
            onChange={(v) => {
              tree.mode.value = v === 'map' ? 'map' : 'tree';
              tree.persist();
            }}
          />
        </span>
      </div>
      {rule && isTree && (
        <div class="rs-ffocus">
          <Icon name="filter" />
          <span class="rs-ffocus-text">
            Only entries that <code>{rule.pattern}</code> matches
          </span>
          <IconButton icon="close" label="Show all files again" onClick={() => (focusedRule.value = undefined)} />
        </div>
      )}
    </div>
  );
}

function Empty({ children, busy }: { children: ComponentChildren; busy?: boolean }) {
  return (
    <div class="rs-fempty" role="status">
      {busy && <Icon name="loading" spin />}
      <div>{children}</div>
    </div>
  );
}

/** Pulses rows whose state changed with the last scope update, once. */
function usePulse() {
  const store = useStore();
  const tree = getTreeState(store);
  const previous = useRef<TreeAggregates | undefined>(undefined);
  const seq = useRef(0);
  useSignalEffect(() => {
    const agg = tree.aggregates.value;
    const before = previous.current;
    previous.current = agg;
    if (!agg || !before || before.scopeRev === agg.scopeRev || !store.animate.peek()) return;
    const mask = changedEntries(before, agg);
    if (!mask) return;
    const mine = ++seq.current;
    tree.pulse.value = { mask, seq: mine };
    setTimeout(() => {
      if (tree.pulse.peek()?.seq === mine) tree.pulse.value = undefined;
    }, 900);
  });
}

export function FilesColumn() {
  const store = useStore();
  const tree = getTreeState(store);
  const state = store.state.value as StudioState;
  usePulse();
  const universe = store.universe.value;
  const flat = tree.flat.value;
  const agg = tree.aggregates.value;
  let body: ComponentChildren;
  if (!state.workspace.hasFolder) body = <Empty>Open a folder to see its files.</Empty>;
  else if (!universe) {
    body =
      state.engine.phase === 'error' ? (
        <Empty>The scan stopped. Restart the engine from the sidebar to try again.</Empty>
      ) : (
        <Empty busy>Scanning files…</Empty>
      );
  } else if (!flat || !agg) body = <Empty busy>Evaluating the scope…</Empty>;
  else if (tree.mode.value === 'map')
    body = (
      <TreeMap
        zoom={tree.zoom.value}
        onZoom={(p) => {
          tree.zoom.value = p;
          tree.persist();
        }}
      />
    );
  else if (flat.length === 0)
    body = flat.narrowed ? (
      <Empty>
        <p>No files match this filter.</p>
        <LinkButton
          onClick={() => {
            tree.filter.value = '';
            tree.view.value = 'all';
            focusedRule.value = undefined;
            tree.persist();
          }}
        >
          Show all files
        </LinkButton>
      </Empty>
    ) : (
      <Empty>The folder is empty.</Empty>
    );
  else body = <FileTree flat={flat} agg={agg} />;
  return (
    <section class="rs-files-col" aria-label="Files">
      <Toolbar />
      <div class="rs-fbody">{body}</div>
    </section>
  );
}
