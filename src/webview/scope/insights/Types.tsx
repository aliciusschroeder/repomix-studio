// Types: tokens and files by extension with one-click ignore, and a short list of suggestions above it.
import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import { formatCount, formatPercent, plural } from '../../../shared/format';
import { extensionPattern } from '../../../shared/patterns';
import { useStore } from '../../state/context';
import { applySuggestion, getInsights, type Suggestion, type TypeWeight } from '../../state/insights';
import { IconButton, LinkButton } from '../../ui/Button';
import { useTip } from '../../ui/Tooltip';
import { Empty, editorValue, GroupTitle, RowList, setEditorValue, useTokens, WeightBar } from './common';

const MAX_SUGGESTIONS = 4;
const PAGE = 40;
const DISMISSED = 'insightsDismissed';

const isStringArray = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');

function SuggestionTip({ s }: { s: Suggestion }) {
  return (
    <div class="rs-ins-tip">
      <div>{s.detail}</div>
      {s.examples.length > 0 && (
        <div class="rs-ins-tip-list">
          {s.examples.map((p) => (
            <div key={p} class="rs-mono">
              {p}
            </div>
          ))}
          {s.files > s.examples.length && (
            <div class="rs-muted">and {plural(s.files - s.examples.length, 'more file', 'more files')}</div>
          )}
        </div>
      )}
    </div>
  );
}

function ActionTip({ patterns, verb }: { patterns: string[]; verb: string }) {
  return (
    <div class="rs-ins-tip">
      <div>{verb}</div>
      {patterns.map((p) => (
        <div key={p} class="rs-mono">
          {p}
        </div>
      ))}
    </div>
  );
}

function SuggestionAction({ s, i }: { s: Suggestion; i: number }) {
  const store = useStore();
  const action = s.actions[i];
  const tip = useTip(() => {
    if (!action) return null;
    if (action.kind === 'set') return 'Switches on Shorten base64 under Processing.';
    return (
      <ActionTip
        verb={action.kind === 'ignore' ? 'Adds to the ignore patterns:' : 'Adds to Detail levels as tree only:'}
        patterns={action.patterns}
      />
    );
  });
  if (!action) return null;
  return (
    <LinkButton {...tip} onClick={() => applySuggestion(store, action)}>
      {action.label}
    </LinkButton>
  );
}

function SuggestionRow({ s, onDismiss }: { s: Suggestion; onDismiss: () => void }) {
  const fmt = useTokens();
  const tip = useTip(() => <SuggestionTip s={s} />);
  return (
    <li class="rs-ins-suggestion">
      <div class="rs-ins-suggestion-head">
        <button type="button" class="rs-tiptext rs-ins-suggestion-title" {...tip}>
          {s.title}
        </button>
        <span class="rs-ins-saves">
          saves <span class="rs-num">{fmt(s.tokens)}</span>
        </span>
        <IconButton icon="close" label={`Dismiss ${s.title}`} class="rs-ins-dismiss" onClick={onDismiss} />
      </div>
      <div class="rs-ins-suggestion-actions">
        {s.actions.map((a, i) => (
          <SuggestionAction key={a.label} s={s} i={i} />
        ))}
        <span class="rs-muted">{plural(s.files, 'file', 'files')}</span>
      </div>
    </li>
  );
}

function Suggestions() {
  const store = useStore();
  const all = getInsights(store).suggestions.value;
  const dismissed = editorValue<string[]>(store, DISMISSED, [], isStringArray);
  const visible = all.filter((s) => !dismissed.includes(s.id)).slice(0, MAX_SUGGESTIONS);
  if (visible.length === 0) return null;
  return (
    <section class="rs-ins-group" aria-label="Suggestions">
      <GroupTitle>Suggestions</GroupTitle>
      <ul class="rs-ins-suggestions">
        {visible.map((s) => (
          <SuggestionRow key={s.id} s={s} onDismiss={() => setEditorValue(store, DISMISSED, [...dismissed, s.id])} />
        ))}
      </ul>
    </section>
  );
}

function TypeRow({ t, max, active }: { t: TypeWeight; max: number; active: boolean }) {
  const store = useStore();
  const fmt = useTokens();
  const pattern = t.ext ? extensionPattern(t.ext) : undefined;
  const tip = useTip(pattern ? <ActionTip verb="Adds to the ignore patterns:" patterns={[pattern]} /> : undefined);
  return (
    <div class="rs-ins-cells is-type">
      <span class="rs-ins-main">
        <span class={t.ext ? 'rs-ins-ext' : 'rs-ins-ext is-none'}>{t.ext ? `.${t.ext}` : 'No extension'}</span>
        <span class="rs-ins-files">{formatCount(t.files)}</span>
      </span>
      <span class="rs-ins-num">{fmt(t.tokens)}</span>
      <span class="rs-ins-share">{formatPercent(t.share)}</span>
      <WeightBar ratio={max > 0 ? t.tokens / max : 0} color="var(--rs-ins-type)" />
      {pattern && (
        <span class="rs-ins-actions">
          <LinkButton
            class="rs-ins-ignore"
            tabIndex={active ? 0 : -1}
            {...tip}
            onClick={() => store.post({ type: 'rule.add', list: 'ignore', pattern })}
          >
            Ignore <code>{pattern}</code>
          </LinkButton>
        </span>
      )}
    </div>
  );
}

export function Types() {
  const store = useStore();
  const insights = getInsights(store);
  const [shown, setShown] = useState(PAGE);
  const weights = insights.weights.value;
  const types = insights.types.value;
  let list: ComponentChildren;
  if (!weights) list = <Empty>Tokens by file type appear here once the scope is known.</Empty>;
  else if (types.length === 0) list = <Empty>No files are in scope. Their types appear here.</Empty>;
  else {
    const max = types[0]?.tokens ?? 0;
    const items = types.slice(0, shown);
    list = (
      <>
        <div class="rs-ins-head" aria-hidden="true">
          <span class="rs-ins-main">
            <span>Type</span>
            <span class="rs-ins-files">Files</span>
          </span>
          <span class="rs-ins-num">Tokens</span>
          <span class="rs-ins-share">Share</span>
          <span />
        </div>
        <RowList
          items={items}
          label="Tokens by file type"
          keyOf={(t) => t.ext || '(none)'}
          render={(t, active) => <TypeRow t={t} max={max} active={active} />}
        />
        {types.length > items.length && (
          <div class="rs-ins-more">
            <LinkButton onClick={() => setShown(types.length)}>
              Show {formatCount(types.length - items.length)} more
            </LinkButton>
          </div>
        )}
      </>
    );
  }
  return (
    <div class="rs-ins-types">
      <Suggestions />
      <section class="rs-ins-group" aria-label="File types">
        <GroupTitle>File types</GroupTitle>
        {list}
      </section>
    </div>
  );
}
