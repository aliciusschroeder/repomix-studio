// Changes: files that entered or left the scope compared with the baseline (Repomix's defaults until one is set).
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
  if (!changes) {
    return (
      <div class="rs-ins-changes">
        <Empty>
          Once the scope is known, this lists the files that differ from Repomix's defaults or from a baseline you set.
        </Empty>
      </div>
    );
  }
  const defaults = changes.kind === 'defaults';
  const none = changes.added.length === 0 && changes.removed.length === 0;
  const since =
    changes.at === undefined
      ? ''
      : new Date(changes.at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  const against = defaults ? "Repomix's defaults" : 'the baseline';
  return (
    <div class="rs-ins-changes">
      <div class="rs-ins-toolbar">
        <span class="rs-ins-caption">
          {defaults ? "Compared with Repomix's defaults" : `Compared with the baseline from ${since}`}
        </span>
        {!defaults && (
          <LinkButton class="rs-ins-defaults" onClick={() => baseline.useDefaults()}>
            Compare with defaults
          </LinkButton>
        )}
        <Button
          class="rs-ins-small rs-ins-set"
          onClick={() => baseline.reset()}
          disabled={!baseline.delta.value}
          title="Compare later changes with the scope as it is now"
        >
          Set baseline
        </Button>
      </div>
      {none ? (
        <Empty>
          {changes.tokens !== 0
            ? `The same files are in scope as with ${against}, with ${formatDelta(changes.tokens, mode)} tokens from processing changes. Files that enter or leave the scope appear here.`
            : defaults
              ? "The scope is the same as with Repomix's defaults. Files your config adds or leaves out appear here."
              : 'Nothing changed since the baseline. Files that enter or leave the scope appear here.'}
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
