import { useEffect } from 'preact/hooks';
import type { StudioState } from '../../shared/model';
import { useStore } from '../state/context';
import { looseIssues } from '../state/settings';
import { Icon } from '../ui/Icon';
import { Sections } from './Sections';
import { Actions, Banner, PackResult, PendingBar, Scale, SourceLine } from './Top';

function LooseIssues({ state }: { state: StudioState }) {
  const issues = looseIssues(state.issues);
  if (issues.length === 0) return null;
  return (
    <div class="rs-issues">
      {issues.map((issue, i) => (
        <div key={i} class={`rs-note is-${issue.severity}`}>
          <Icon name={issue.severity === 'error' ? 'error' : 'warning'} />
          <span>
            {issue.path && <span class="rs-mono">{issue.path}: </span>}
            {issue.message}
          </span>
        </div>
      ))}
    </div>
  );
}

export function Sidebar() {
  const store = useStore();
  const state = store.state.value;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        if (!store.ui.value.filterOpen) store.setUi({ filterOpen: true });
        else document.querySelector<HTMLInputElement>('.rs-filter-input')?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [store]);

  useEffect(() => {
    const section = store.reveal.value?.section;
    if (section) document.getElementById(`section-${section}`)?.scrollIntoView({ block: 'nearest' });
  }, [store.reveal.value]);

  if (!state) return null;
  if (!state.workspace.hasFolder) {
    return (
      <div class="rs-sidebar is-empty">
        <Banner />
      </div>
    );
  }
  return (
    <div class="rs-sidebar">
      <div class="rs-top">
        <SourceLine />
        <Scale />
        <Actions />
        <PackResult />
        <PendingBar />
        <Banner />
        <LooseIssues state={state} />
      </div>
      <Sections />
    </div>
  );
}
