// The Include, Ignore and Detail levels lists, in the editor and (compact) in the sidebar.
import { useState } from 'preact/hooks';
import { settingAt } from '../../../shared/catalog';
import type { Rule, RuleList } from '../../../shared/model';
import { settingFacts } from '../../sidebar/SettingRow';
import { useStore } from '../../state/context';
import { IconButton } from '../../ui/Button';
import { InfoTip } from '../../ui/InfoTip';
import { AddRule } from './AddRule';
import { RuleRow } from './RuleRow';

export const LISTS: { list: RuleList; title: string; path: string }[] = [
  { list: 'include', title: 'Include', path: 'include' },
  { list: 'ignore', title: 'Ignore', path: 'ignore.customPatterns' },
  { list: 'level', title: 'Detail levels', path: 'output.patterns' },
];

/** The one sentence each list needs to prevent the usual mistake. */
function guidance(list: RuleList, rules: Rule[]): string | undefined {
  const on = rules.filter((r) => r.enabled).length;
  switch (list) {
    case 'include':
      return on === 0
        ? 'No include patterns, so every file is a candidate.'
        : 'Only files that match one of these are candidates.';
    case 'ignore':
      return 'Globs, not .gitignore syntax: docs or *.log match in the root folder only.';
    case 'level':
      return rules.length === 0
        ? 'Compress or list files in the tree only, by pattern.'
        : 'The first matching pattern wins.';
  }
}

export function RuleListSection({
  list,
  title,
  path,
  compact,
}: {
  list: RuleList;
  title: string;
  path: string;
  compact?: boolean;
}) {
  const store = useStore();
  const state = store.state.value;
  const config = store.config.value;
  const [adding, setAdding] = useState(false);
  const [dragging, setDragging] = useState<string | undefined>();
  if (!state) return null;
  const rules = state.rules.filter((r) => r.list === list);
  const on = rules.filter((r) => r.enabled).length;
  const def = settingAt(path);
  const note = guidance(list, rules);
  const headId = `rs-rules-${list}${compact ? '-c' : ''}`;
  const showAdd = !compact || adding;
  return (
    <section class={`rs-rlist${compact ? ' is-compact' : ''}`} aria-labelledby={headId} data-list={list}>
      <div class="rs-rlist-head">
        <h3 id={headId} class="rs-rlist-title">
          {title}
        </h3>
        <span class="rs-rlist-count">
          {rules.length === 0 ? '' : on === rules.length ? String(on) : `${on} of ${rules.length} on`}
        </span>
        <span class="rs-rlist-tools">
          {compact && (
            <IconButton
              icon="add"
              label={`Add ${title.toLowerCase()} pattern`}
              active={adding}
              onClick={() => setAdding(!adding)}
            />
          )}
          {def && <InfoTip subject={title} help={def.help} facts={settingFacts(def, config)} docs={def.docs} />}
        </span>
      </div>
      {!compact && note && <p class="rs-rlist-note">{note}</p>}
      {compact && list === 'include' && on === 0 && <p class="rs-rlist-note">Every file is a candidate.</p>}
      {rules.length > 0 && (
        <div class="rs-rlist-rows">
          {rules.map((rule, i) => (
            <RuleRow
              key={rule.id}
              rule={rule}
              index={i}
              count={rules.length}
              compact={compact}
              dragging={dragging}
              onDragState={setDragging}
            />
          ))}
        </div>
      )}
      {showAdd && <AddRule list={list} compact={compact} onDone={compact ? () => setAdding(false) : undefined} />}
    </section>
  );
}

export function RuleLists({ compact }: { compact?: boolean }) {
  return (
    <>
      {LISTS.map((l) => (
        <RuleListSection key={l.list} {...l} compact={compact} />
      ))}
    </>
  );
}
