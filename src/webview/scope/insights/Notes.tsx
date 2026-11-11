// Notes: grouped facts about the scope. Each group hides itself when it has nothing to say.
import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import { formatBytes, formatCount } from '../../../shared/format';
import { REPOMIX_DEFAULTS, type Rule } from '../../../shared/model';
import { useStore } from '../../state/context';
import { getInsights } from '../../state/insights';
import { LinkButton } from '../../ui/Button';
import { Collapsible } from '../../ui/Collapsible';
import { focusedRule, revealInTree } from '../contracts';
import { Empty, GroupTitle, PathLabel, RowList } from './common';

const PAGE = 50;

function PathList({ paths, label, onPick }: { paths: string[]; label: string; onPick?: (path: string) => void }) {
  const store = useStore();
  const [shown, setShown] = useState(PAGE);
  const pick = onPick ?? ((path: string) => revealInTree(store, path));
  const items = paths.slice(0, shown);
  return (
    <>
      <RowList
        items={items}
        label={label}
        keyOf={(p) => p}
        onActivate={pick}
        render={(p) => (
          <div class="rs-ins-cells is-plain" onClick={() => pick(p)}>
            <span class="rs-ins-main">
              <PathLabel path={p} />
            </span>
          </div>
        )}
      />
      {paths.length > items.length && (
        <div class="rs-ins-more">
          <LinkButton onClick={() => setShown(shown + PAGE)}>
            Show {formatCount(Math.min(PAGE, paths.length - items.length))} more
          </LinkButton>
        </div>
      )}
    </>
  );
}

function Fold({ title, count, children }: { title: string; count: number; children: ComponentChildren }) {
  const [open, setOpen] = useState(false);
  return (
    <Collapsible
      class="rs-ins-unfold"
      open={open}
      onToggle={setOpen}
      header={
        <span class="rs-ins-unfold-label">
          {title} <span class="rs-muted rs-num">{formatCount(count)}</span>
        </span>
      }
    >
      {children}
    </Collapsible>
  );
}

function Group({ title, count, children }: { title: string; count?: number; children: ComponentChildren }) {
  return (
    <section class="rs-ins-group" aria-label={title}>
      <GroupTitle aside={count !== undefined && <span class="rs-ins-count">{formatCount(count)}</span>}>
        {title}
      </GroupTitle>
      {children}
    </section>
  );
}

const LIST_NAMES: Record<Rule['list'], string> = { include: 'include', ignore: 'ignore', level: 'detail level' };

function Skipped() {
  const store = useStore();
  const skipped = getInsights(store).skipped.value;
  const universe = store.universe.value;
  if (!skipped || !universe) return null;
  const total = skipped.binary.length + skipped.size.length + skipped.encoding.length;
  if (total === 0 && skipped.error.length === 0) return null;
  const paths = (list: number[]) => list.map((i) => universe.paths[i] as string);
  const limit = store.config.value.input?.maxFileSize ?? REPOMIX_DEFAULTS.input.maxFileSize;
  return (
    <>
      {total > 0 && (
        <Group title="Content skipped by Repomix" count={total}>
          <p class="rs-ins-text">
            These files are in scope and listed in the directory tree, but Repomix packs no content for them.
          </p>
          {skipped.binary.length > 0 && (
            <Fold title="Binary" count={skipped.binary.length}>
              <PathList paths={paths(skipped.binary)} label="Binary files" />
            </Fold>
          )}
          {skipped.size.length > 0 && (
            <Fold title={`Larger than ${formatBytes(limit)}`} count={skipped.size.length}>
              <PathList paths={paths(skipped.size)} label="Files over the size limit" />
            </Fold>
          )}
          {skipped.encoding.length > 0 && (
            <Fold title="Not decodable as text" count={skipped.encoding.length}>
              <PathList paths={paths(skipped.encoding)} label="Undecodable files" />
            </Fold>
          )}
        </Group>
      )}
      {skipped.error.length > 0 && (
        <Group title="Files that could not be read" count={skipped.error.length}>
          <p class="rs-ins-text">
            Their tokens are missing from the total.{' '}
            <LinkButton onClick={() => store.post({ type: 'open', target: { what: 'log' } })}>Show log</LinkButton>
          </p>
          <PathList paths={paths(skipped.error)} label="Files that could not be read" />
        </Group>
      )}
    </>
  );
}

function SecretScan() {
  const store = useStore();
  const last = store.state.value?.pack.last;
  if (!last || last.suspicious.length === 0) return null;
  const open = (path: string) => store.post({ type: 'open', target: { what: 'file', path } });
  return (
    <Group title="Left out by the secret scan" count={last.suspicious.length}>
      <p class="rs-ins-text">
        The last pack left these files out because they may contain secrets.
        {last.stale && ' The scope changed since then.'}
      </p>
      <RowList
        items={last.suspicious}
        label="Files the secret scan left out"
        keyOf={(s) => s.path}
        onActivate={(s) => open(s.path)}
        class="is-tall"
        render={(s) => (
          <div class="rs-ins-cells is-plain is-tall" onClick={() => open(s.path)}>
            <span class="rs-ins-main">
              <PathLabel path={s.path} />
            </span>
            <span class="rs-ins-sub">{s.messages.join(' ')}</span>
          </div>
        )}
      />
    </Group>
  );
}

function Unmatched() {
  const store = useStore();
  const rules = getInsights(store).unmatched.value;
  if (rules.length === 0) return null;
  return (
    <Group title="Patterns that match nothing" count={rules.length}>
      <RowList
        items={rules}
        label="Patterns that match nothing"
        keyOf={(r) => r.id}
        onActivate={(r) => {
          focusedRule.value = r.id;
        }}
        render={(r) => (
          <div
            class="rs-ins-cells is-plain"
            onClick={() => {
              focusedRule.value = r.id;
            }}
          >
            <span class="rs-ins-main">
              <code class="rs-ins-pattern">{r.pattern}</code>
              <span class="rs-ins-folder-plain">{LIST_NAMES[r.list]}</span>
            </span>
          </div>
        )}
      />
    </Group>
  );
}

function Unscanned() {
  const store = useStore();
  const folders = getInsights(store).unscanned.value;
  const universe = store.universe.value;
  if (!universe || folders.length === 0) return null;
  return (
    <Group title="Folders not scanned" count={folders.length}>
      <p class="rs-ins-text">
        Ignored as a whole, so the scan never reads them. Nothing inside them is listed or counted.
      </p>
      <Fold title="Show folders" count={folders.length}>
        <PathList paths={folders.map((i) => universe.paths[i] as string)} label="Folders not scanned" />
      </Fold>
    </Group>
  );
}

function Limit() {
  const store = useStore();
  const limit = store.state.value?.engine.limitHit;
  if (!limit) return null;
  return (
    <Group title="Scan limit reached">
      <p class="rs-ins-text">
        The scan stopped at {formatCount(limit)} entries, so some files are missing here and from every number.{' '}
        <LinkButton
          onClick={() =>
            store.post({ type: 'open', target: { what: 'extensionSettings', query: 'repomixStudio.scan.maxFiles' } })
          }
        >
          Change the limit
        </LinkButton>
      </p>
    </Group>
  );
}

function Verification() {
  const store = useStore();
  const engine = store.state.value?.engine;
  if (!engine) return null;
  const log = <LinkButton onClick={() => store.post({ type: 'open', target: { what: 'log' } })}>Show log</LinkButton>;
  let text: ComponentChildren;
  switch (engine.verify) {
    case 'off':
      text = 'Verification is off: the preview is not compared with Repomix’s own file search.';
      break;
    case 'pending':
      text = 'Comparing the preview with Repomix’s own file search.';
      break;
    case 'ok':
      text = 'The preview matches Repomix’s own file search.';
      break;
    case 'mismatch':
      text = 'The preview differs from Repomix’s own file search. Repomix’s result is what gets packed.';
      break;
  }
  const detail = engine.verify === 'mismatch' ? engine.verifyDetail : undefined;
  const open = (path: string) => store.post({ type: 'open', target: { what: 'file', path } });
  return (
    <Group title="Verification">
      <p class={`rs-ins-text${engine.verify === 'mismatch' ? ' is-warning' : ''}`}>
        {text} {engine.verify === 'mismatch' && log}
      </p>
      {detail && detail.missing.length > 0 && (
        <Fold title="Packed by Repomix, not shown here" count={detail.missing.length}>
          <PathList paths={detail.missing} label="Packed by Repomix, not shown here" onPick={open} />
        </Fold>
      )}
      {detail && detail.extra.length > 0 && (
        <Fold title="Shown here, not packed by Repomix" count={detail.extra.length}>
          <PathList paths={detail.extra} label="Shown here, not packed by Repomix" onPick={open} />
        </Fold>
      )}
    </Group>
  );
}

export function Notes() {
  const store = useStore();
  if (!store.universe.value || !store.scope.value) {
    return (
      <Empty>
        Notes about skipped files, unmatched patterns and unscanned folders appear here once the scope is known.
      </Empty>
    );
  }
  return (
    <div class="rs-ins-notes">
      <Skipped />
      <SecretScan />
      <Unmatched />
      <Unscanned />
      <Limit />
      <Verification />
    </div>
  );
}
