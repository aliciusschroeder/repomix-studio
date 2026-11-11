// Changes: files that entered or left the scope since the baseline.
import { useState } from 'preact/hooks';
import { formatCount, formatDelta, plural } from '../../../shared/format';
import { extensionOf } from '../../../shared/patterns';
import { type BaselineFile, getBaseline } from '../../state/baseline';
import { useStore } from '../../state/context';
import { Button, LinkButton } from '../../ui/Button';
import { revealInTree } from '../contracts';
import { contextFor, Empty, GroupTitle, PathLabel, RowList } from './common';

const PAGE = 100;

function ChangeList({ files, entered }: { files: BaselineFile[]; entered: boolean }) {
  const store = useStore();
  const [shown, setShown] = useState(PAGE);
  const items = files.slice(0, shown);
  const mode = store.state.value?.prefs.numberFormat;
  return (
    <>
      <RowList
        items={items}
        label={entered ? 'Files that entered the scope' : 'Files that left the scope'}
        keyOf={(f) => f.path}
        onActivate={(f) => revealInTree(store, f.path)}
        render={(f) => (
          <div
            class="rs-ins-cells is-change"
            data-path={f.path}
            data-vscode-context={
              f.index >= 0 ? contextFor(f.path, false, entered, extensionOf(f.path) !== '') : undefined
            }
            onClick={() => revealInTree(store, f.path)}
          >
            <span class="rs-ins-main">
              <PathLabel path={f.path} />
            </span>
            <span class={`rs-ins-num ${entered ? 'rs-gain' : 'rs-loss'}`}>
              {f.tokens < 0 ? '' : f.tokens === 0 ? '0' : formatDelta(entered ? f.tokens : -f.tokens, mode)}
            </span>
          </div>
        )}
      />
      {files.length > items.length && (
        <div class="rs-ins-more">
          <LinkButton onClick={() => setShown(shown + PAGE)}>
            Show {formatCount(Math.min(PAGE, files.length - items.length))} more
          </LinkButton>
          <span class="rs-muted">of {formatCount(files.length)}</span>
        </div>
      )}
    </>
  );
}

export function Changes() {
  const store = useStore();
  const baseline = getBaseline(store);
  const changes = baseline.changes.value;
  const mode = store.state.value?.prefs.numberFormat;
  const setBaseline = (
    <Button class="rs-ins-small" onClick={() => baseline.reset()} disabled={!baseline.delta.value}>
      Set baseline
    </Button>
  );
  if (!changes) {
    return (
      <div class="rs-ins-changes">
        <Empty>
          The baseline is taken once the scope is known. Files that enter or leave the scope after that appear here.
        </Empty>
      </div>
    );
  }
  const none = changes.added.length === 0 && changes.removed.length === 0;
  const since = new Date(changes.at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  return (
    <div class="rs-ins-changes">
      <div class="rs-ins-toolbar">
        <span class="rs-ins-caption">Since the baseline from {since}</span>
        {setBaseline}
      </div>
      {none ? (
        <Empty>
          {changes.tokens === 0
            ? 'Nothing changed since the baseline. Files that enter or leave the scope appear here.'
            : `The same files are in scope, with ${formatDelta(changes.tokens, mode)} tokens from processing changes. Files that enter or leave the scope appear here.`}
        </Empty>
      ) : (
        <>
          <div class="rs-ins-summary" role="status">
            <span class={changes.added.length ? 'rs-gain' : 'rs-muted'}>
              {plural(changes.added.length, 'file entered', 'files entered')}
            </span>
            <span class={changes.removed.length ? 'rs-loss' : 'rs-muted'}>
              {plural(changes.removed.length, 'file left', 'files left')}
            </span>
            <span class={changes.tokens > 0 ? 'rs-gain' : changes.tokens < 0 ? 'rs-loss' : 'rs-muted'}>
              {formatDelta(changes.tokens, mode)} tokens
            </span>
          </div>
          {changes.added.length > 0 && (
            <section class="rs-ins-group" aria-label="Entered the scope">
              <GroupTitle aside={<span class="rs-ins-count">{formatCount(changes.added.length)}</span>}>
                Entered the scope
              </GroupTitle>
              <ChangeList files={changes.added} entered />
            </section>
          )}
          {changes.removed.length > 0 && (
            <section class="rs-ins-group" aria-label="Left the scope">
              <GroupTitle aside={<span class="rs-ins-count">{formatCount(changes.removed.length)}</span>}>
                Left the scope
              </GroupTitle>
              <ChangeList files={changes.removed} entered={false} />
            </section>
          )}
        </>
      )}
    </div>
  );
}
