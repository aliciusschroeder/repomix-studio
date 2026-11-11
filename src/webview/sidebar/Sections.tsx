import { useEffect, useRef, useState } from 'preact/hooks';
import type { SectionId } from '../../shared/catalog';
import type { StudioState } from '../../shared/model';
import { ScopeCompact } from '../scope/ScopeCompact';
import { useStore } from '../state/context';
import { allSections, filterActive, issuesFor, type SectionRows } from '../state/settings';
import { IconButton, LinkButton } from '../ui/Button';
import { Collapsible } from '../ui/Collapsible';
import { Icon } from '../ui/Icon';
import { useTip } from '../ui/Tooltip';
import { SettingRow } from './SettingRow';

export function FilterBar({ found }: { found: number }) {
  const store = useStore();
  const ui = store.ui.value;
  const input = useRef<HTMLInputElement>(null);
  const changedTip = useTip('Show only settings that differ from the default');
  useEffect(() => {
    if (ui.filterOpen) input.current?.focus();
  }, [ui.filterOpen]);
  const close = () => store.setUi({ filterOpen: false, filter: '', changedOnly: false });
  const active = filterActive({ query: ui.filter, changedOnly: ui.changedOnly });
  return (
    <div class="rs-filter" role="search">
      <div class="rs-filter-box">
        <Icon name="search" class="rs-filter-icon" />
        <input
          ref={input}
          type="text"
          class="rs-filter-input"
          placeholder="Filter settings"
          aria-label="Filter settings"
          spellcheck={false}
          value={ui.filter}
          onInput={(e) => store.setUi({ filter: e.currentTarget.value })}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              if (ui.filter) store.setUi({ filter: '' });
              else close();
            }
          }}
        />
        {active && (
          <span class="rs-filter-count" aria-live="polite">
            {found === 0 ? 'None' : `${found} found`}
          </span>
        )}
        <button
          type="button"
          class={`rs-filter-option${ui.changedOnly ? ' is-active' : ''}`}
          aria-pressed={ui.changedOnly}
          onClick={() => store.setUi({ changedOnly: !ui.changedOnly })}
          {...changedTip}
        >
          Changed
        </button>
      </div>
      <IconButton icon="close" label="Close filter" onClick={close} />
    </div>
  );
}

function ChangedDot({ count }: { count: number }) {
  const tip = useTip(`${count} ${count === 1 ? 'setting differs' : 'settings differ'} from the default`);
  if (count === 0) return null;
  return (
    <span class="rs-changed" {...tip}>
      <span class="rs-changed-dot" aria-hidden="true" />
      <span class="rs-changed-count">
        {count}
        <span class="rs-visually-hidden"> changed</span>
      </span>
    </span>
  );
}

function Section({
  rows,
  open,
  onToggle,
  filtering,
  state,
}: {
  rows: SectionRows;
  open: boolean;
  onToggle: (open: boolean) => void;
  filtering: boolean;
  state: StudioState;
}) {
  const store = useStore();
  const config = store.config.value;
  const { def } = rows;
  const showCompact = def.id === 'scope' && (!filtering || rows.rows.some((r) => r.control === 'scope'));
  const visibleRows = rows.rows.filter((r) => r.control !== 'scope');
  const expanded = store.ui.value.more.includes(def.id);
  const advancedShown = rows.rows.some((r) => r.tier === 'advanced');
  return (
    <Collapsible
      id={`section-${def.id}`}
      class="rs-section"
      open={open}
      onToggle={onToggle}
      header={
        <span class="rs-section-header">
          <span class="rs-section-title">{def.title}</span>
          <span class="rs-section-summary">{def.summary(config)}</span>
          <ChangedDot count={rows.changed} />
        </span>
      }
    >
      <div class="rs-section-body">
        {showCompact && <ScopeCompact />}
        {visibleRows.map((r) => (
          <SettingRow key={r.path} def={r} config={config} issues={issuesFor(state.issues, r.path)} />
        ))}
        {!filtering && rows.folded.length > 0 && (
          <LinkButton class="rs-more" onClick={() => store.setUi({ more: [...store.ui.value.more, def.id] })}>
            Show {rows.folded.length} more
          </LinkButton>
        )}
        {!filtering && expanded && rows.folded.length === 0 && advancedShown && !state.prefs.showAdvanced && (
          <LinkButton
            class="rs-more"
            onClick={() => store.setUi({ more: store.ui.value.more.filter((x) => x !== def.id) })}
          >
            Show fewer
          </LinkButton>
        )}
      </div>
    </Collapsible>
  );
}

export function Sections() {
  const store = useStore();
  const state = store.state.value as StudioState;
  const ui = store.ui.value;
  const config = store.config.value;
  const filter = { query: ui.filterOpen ? ui.filter : '', changedOnly: ui.filterOpen && ui.changedOnly };
  const filtering = filterActive(filter);
  // While filtering every matching section is open; folding one only lasts until the filter changes.
  const [foldedWhileFiltering, setFolded] = useState<ReadonlySet<string>>(new Set());
  const filterKey = `${filter.query}\u0000${filter.changedOnly}`;
  const lastKey = useRef(filterKey);
  if (lastKey.current !== filterKey) {
    lastKey.current = filterKey;
    if (foldedWhileFiltering.size > 0) setFolded(new Set());
  }

  const sections = allSections(config, filter, state.prefs.showAdvanced, ui.more);
  const visible = sections.filter((s) => s.visible);
  const found = visible.reduce((n, s) => n + s.rows.length, 0);

  return (
    <div class="rs-settings">
      {ui.filterOpen && <FilterBar found={found} />}
      <div class="rs-sections">
        {visible.map((rows) => {
          const id = rows.def.id as SectionId;
          const open = filtering ? !foldedWhileFiltering.has(id) : ui.open.includes(id);
          return (
            <Section
              key={id}
              rows={rows}
              state={state}
              filtering={filtering}
              open={open}
              onToggle={(next) => {
                if (filtering) {
                  const set = new Set(foldedWhileFiltering);
                  if (next) set.delete(id);
                  else set.add(id);
                  setFolded(set);
                } else {
                  store.toggleSection(id, next);
                }
              }}
            />
          );
        })}
        {filtering && visible.length === 0 && (
          <div class="rs-empty">
            <p>
              {filter.query.trim()
                ? `No settings match "${filter.query.trim()}"${filter.changedOnly ? ' among the changed ones' : ''}.`
                : 'Every setting has its default value.'}
            </p>
            <LinkButton onClick={() => store.setUi({ filter: '', changedOnly: false })}>Clear filter</LinkButton>
          </div>
        )}
      </div>
    </div>
  );
}
