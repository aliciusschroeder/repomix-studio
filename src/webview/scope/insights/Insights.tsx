// Insights column of the Scope Editor: Largest, Types, Processing, Changes, Notes.
import { useEffect, useRef } from 'preact/hooks';
import { getBaseline } from '../../state/baseline';
import { useStore } from '../../state/context';
import { INSIGHT_TABS, type InsightTab } from '../contracts';
import { Changes } from './Changes';
import { editorValue, setEditorValue } from './common';
import { Largest } from './Largest';
import { Notes } from './Notes';
import { Processing } from './Processing';
import { Types } from './Types';

export const TAB_KEY = 'insightsTab';

const LABELS: Record<InsightTab, string> = {
  largest: 'Largest',
  types: 'Types',
  processing: 'Processing',
  changes: 'Changes',
  notes: 'Notes',
};

const isTab = (v: unknown): v is InsightTab => typeof v === 'string' && (INSIGHT_TABS as readonly string[]).includes(v);

export function Insights() {
  const store = useStore();
  const tab = editorValue<InsightTab>(store, TAB_KEY, 'largest', isTab);
  const strip = useRef<HTMLDivElement>(null);
  const baseline = getBaseline(store);
  const changed = baseline.delta.value !== undefined;
  const engine = store.state.value?.engine;
  const warn = engine?.verify === 'mismatch' || !!engine?.limitHit;

  const select = (next: InsightTab) => {
    if (next !== tab) setEditorValue(store, TAB_KEY, next);
  };

  // The host can ask for a tab, for example from the sidebar's Preview link.
  const reveal = store.reveal.value;
  useEffect(() => {
    if (reveal?.section && isTab(reveal.section)) select(reveal.section);
    // Only a new request (seq) should switch tabs, not a re-render.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [reveal?.seq]);

  const onKeyDown = (e: KeyboardEvent) => {
    const i = INSIGHT_TABS.indexOf(tab);
    let next = -1;
    if (e.key === 'ArrowRight') next = (i + 1) % INSIGHT_TABS.length;
    else if (e.key === 'ArrowLeft') next = (i - 1 + INSIGHT_TABS.length) % INSIGHT_TABS.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = INSIGHT_TABS.length - 1;
    if (next < 0) return;
    e.preventDefault();
    select(INSIGHT_TABS[next] as InsightTab);
    strip.current?.querySelectorAll<HTMLElement>('[role="tab"]')[next]?.focus();
  };

  return (
    <div class="rs-insights">
      <div ref={strip} class="rs-ins-tabs" role="tablist" aria-label="Insights" onKeyDown={onKeyDown}>
        {INSIGHT_TABS.map((id) => {
          const dot = id === 'changes' ? changed : id === 'notes' ? warn : false;
          return (
            <button
              key={id}
              type="button"
              role="tab"
              id={`rs-ins-tab-${id}`}
              aria-selected={id === tab}
              aria-controls="rs-ins-panel"
              tabIndex={id === tab ? 0 : -1}
              class={`rs-ins-tab${id === tab ? ' is-selected' : ''}`}
              onClick={() => select(id)}
            >
              {LABELS[id]}
              {dot && (
                <span
                  class={`rs-ins-dot${id === 'notes' ? ' is-warning' : ''}`}
                  role="img"
                  aria-label={id === 'notes' ? 'needs attention' : 'changed since the baseline'}
                />
              )}
            </button>
          );
        })}
      </div>
      <div id="rs-ins-panel" class="rs-ins-panel" role="tabpanel" aria-labelledby={`rs-ins-tab-${tab}`}>
        {tab === 'largest' && <Largest />}
        {tab === 'types' && <Types />}
        {tab === 'processing' && <Processing />}
        {tab === 'changes' && <Changes />}
        {tab === 'notes' && <Notes />}
      </div>
    </div>
  );
}
