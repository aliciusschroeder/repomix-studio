// The Scope Editor tab: a header band with the totals, then three resizable columns (Rules, Files, Insights).
// Below 900px Insights moves under Files; below 640px the three become tabs.
import { useSignalEffect } from '@preact/signals';
import type { ComponentChildren } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { formatCount, formatDelta, formatPercent, formatTokens, plural } from '../../shared/format';
import type { StudioState } from '../../shared/model';
import { getBaseline } from '../state/baseline';
import { useStore } from '../state/context';
import { budgetUse } from '../state/derive';
import type { Store } from '../state/store';
import { IconButton, LinkButton } from '../ui/Button';
import { Icon } from '../ui/Icon';
import { Num } from '../ui/Num';
import { Splitter } from '../ui/Splitter';
import { TipText } from '../ui/TipText';
import { WeightStrip } from '../ui/WeightStrip';
import { focusedRule } from './contracts';
import { ExplainLayer, explainPath } from './ExplainPopover';
import { FilesColumn } from './files/FilesColumn';
import { getTreeState, setEditorUi } from './files/treeState';
import { Insights } from './insights/Insights';
import { RulesColumn } from './rules/RulesColumn';

type Layout = 'wide' | 'stacked' | 'tabs';
type Tab = 'rules' | 'files' | 'insights';

const WIDE = 900;
const NARROW = 640;
const RULES = { def: 340, min: 240, max: 600 };
const INSIGHTS = { def: 340, min: 260, max: 640 };

const num = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);

function EngineStatus({ state }: { state: StudioState }) {
  const store = useStore();
  const { engine } = state;
  if (engine.phase === 'error')
    return (
      <span class="rs-status is-error" role="status">
        <Icon name="error" />
        <span>Engine stopped</span>
        <LinkButton onClick={() => store.post({ type: 'config', action: 'restartEngine' })}>Restart</LinkButton>
      </span>
    );
  if (engine.phase === 'scanning' || engine.phase === 'starting')
    return (
      <span class="rs-status" role="status">
        <Icon name="loading" spin />
        <span>Scanning files…</span>
      </span>
    );
  if (engine.counting)
    return (
      <span class="rs-status" role="status">
        <Icon name="loading" spin />
        <span>
          Counting {formatCount(engine.counting.done)} of {formatCount(engine.counting.total)}
        </span>
      </span>
    );
  if (engine.verify === 'mismatch') {
    const d = engine.verifyDetail;
    const tip = (
      <div class="rs-status-tip">
        <p>Repomix's own file search returned a different list. The numbers here may be off.</p>
        {d && d.missing.length > 0 && (
          <p>
            Packed but not shown: <code>{d.missing.slice(0, 3).join(', ')}</code>
          </p>
        )}
        {d && d.extra.length > 0 && (
          <p>
            Shown but not packed: <code>{d.extra.slice(0, 3).join(', ')}</code>
          </p>
        )}
      </div>
    );
    return (
      <span class="rs-status is-warning" role="status">
        <Icon name="warning" />
        <TipText tip={tip}>Differs from Repomix</TipText>
        <LinkButton onClick={() => store.post({ type: 'config', action: 'refresh' })}>Rescan</LinkButton>
      </span>
    );
  }
  if (engine.verify === 'ok')
    return (
      <span class="rs-status is-ok" role="status">
        <Icon name="pass" />
        <TipText tip="Repomix's own file search returned exactly these files.">Matches Repomix</TipText>
      </span>
    );
  if (engine.verify === 'pending')
    return (
      <span class="rs-status" role="status">
        <span>Checking with Repomix…</span>
      </span>
    );
  return null;
}

function BaselineDelta() {
  const store = useStore();
  const baseline = getBaseline(store);
  const delta = baseline.delta.value;
  const mode = store.state.value?.prefs.numberFormat ?? 'compact';
  if (!delta || (delta.added === 0 && delta.removed === 0 && delta.tokens === 0)) return null;
  return (
    <span class="rs-baseline">
      <span class="rs-muted">Since baseline</span>
      {delta.added > 0 && <span class="rs-gain">+{formatCount(delta.added)}</span>}
      {delta.removed > 0 && <span class="rs-loss">−{formatCount(delta.removed)}</span>}
      <span class="rs-muted">{delta.added + delta.removed === 1 ? 'file' : 'files'}</span>
      <span class={delta.tokens > 0 ? 'rs-gain' : delta.tokens < 0 ? 'rs-loss' : 'rs-muted'}>
        {formatDelta(delta.tokens, mode)} tokens
      </span>
      <LinkButton onClick={() => baseline.reset()}>Set baseline</LinkButton>
    </span>
  );
}

function Header({ state }: { state: StudioState }) {
  const store = useStore();
  // Between a rescan's universe and its scope the totals are briefly unknown; keep the last ones meanwhile.
  const lastTotals = useRef(store.totals.peek());
  const live = store.totals.value;
  if (live.ready) lastTotals.current = live;
  const totals = live.ready ? live : lastTotals.current;
  const mode = state.prefs.numberFormat;
  const budget = budgetUse(totals.tokens, state.budget.limit, state.budget.warnAt);
  const { history } = state;
  const approximate = totals.approximate || !!state.engine.counting;
  const tree = getTreeState(store);
  return (
    <header class="rs-ehead">
      <div class="rs-ehead-row">
        <div class="rs-ehead-source">
          <span class="rs-ehead-root">{state.workspace.root?.label ?? 'No folder'}</span>
          {state.source.fileName ? (
            <LinkButton
              class="rs-ehead-config"
              onClick={() => store.post({ type: 'open', target: { what: 'configFile' } })}
            >
              {state.source.fileName}
            </LinkButton>
          ) : (
            <span class="rs-muted">No config file</span>
          )}
        </div>
        <div class="rs-ehead-tools">
          <EngineStatus state={state} />
          <IconButton
            icon="discard"
            label={history.undoLabel ? `Undo: ${history.undoLabel}` : 'Undo'}
            disabled={!history.canUndo}
            onClick={() => store.post({ type: 'config', action: 'undo' })}
          />
          <IconButton
            icon="redo"
            label={history.redoLabel ? `Redo: ${history.redoLabel}` : 'Redo'}
            disabled={!history.canRedo}
            onClick={() => store.post({ type: 'config', action: 'redo' })}
          />
        </div>
      </div>
      {totals.ready && (
        <div class="rs-ehead-figures">
          <span class="rs-etotal">
            {approximate && <span class="rs-approx">≈</span>}
            <Num value={totals.tokens} format={(n) => formatTokens(n, mode)} animate={store.animate.value} />
            <span class="rs-total-unit">tokens</span>
          </span>
          <span class="rs-efiles">
            {formatCount(totals.files)} of {plural(totals.files + totals.outFiles, 'file', 'files')}
          </span>
          {budget && (
            <span class={`rs-ebudget is-${budget.level}`}>
              {budget.level === 'over'
                ? `${formatTokens(budget.over, mode)} over the budget of ${formatCount(budget.limit)}`
                : `${formatPercent(budget.ratio)} of ${formatCount(budget.limit)}`}
            </span>
          )}
          <BaselineDelta />
        </div>
      )}
      {totals.ready && (
        <WeightStrip
          segments={store.segments.value}
          total={totals.tokens}
          budget={budget}
          animate={store.animate.value}
          onReveal={(s) => {
            if (s.path) {
              tree.mode.value = 'tree';
              tree.reveal(s.path);
            }
          }}
        />
      )}
    </header>
  );
}

/** Applies `reveal` requests (from the host, the insights, the strip) to the files column. */
function useReveal(store: Store, setTab: (t: Tab) => void) {
  const handled = useRef(-1);
  useSignalEffect(() => {
    const req = store.reveal.value;
    const tree = getTreeState(store);
    // The universe may arrive after the request; wait for it.
    const ready = !!tree.structure.value;
    if (!req || req.seq === handled.current || !ready) return;
    if (req.path === undefined && !req.ruleId) return;
    handled.current = req.seq;
    if (req.ruleId) focusedRule.value = req.ruleId;
    if (req.path !== undefined) {
      setTab('files');
      tree.mode.value = 'tree';
      if (req.path) tree.reveal(req.path);
      if (req.explain) {
        const path = req.path;
        setTimeout(() => {
          const el = document.querySelector<HTMLElement>(`.rs-trow[data-path="${CSS.escape(path)}"]`);
          const r = el?.getBoundingClientRect();
          el?.focus();
          void explainPath(store, path, r ? { x: r.left + 24, y: r.bottom } : undefined);
        }, 60);
      }
    } else setTab('files');
  });
}

export function ScopeEditor() {
  const store = useStore();
  const state = store.state.value as StudioState | undefined;
  const rootRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(1200);
  const editorUi = store.ui.value.editor;
  const [rulesW, setRulesW] = useState(() => num(editorUi.rulesWidth, RULES.def));
  const [insightsW, setInsightsW] = useState(() => num(editorUi.insightsWidth, INSIGHTS.def));
  const savedTab = editorUi.tab;
  const [tab, setTabState] = useState<Tab>(savedTab === 'rules' || savedTab === 'insights' ? savedTab : 'files');
  const setTab = (t: Tab) => {
    setTabState(t);
    setEditorUi(store, { tab: t });
  };
  useReveal(store, setTab);

  useLayoutEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const measure = () => setWidth(el.clientWidth || window.innerWidth);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
    // The root element mounts once state arrives; only that transition needs a new observer.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [!!state]);

  if (!state) return null;
  const layout: Layout = width < NARROW ? 'tabs' : width < WIDE ? 'stacked' : 'wide';
  // Keep the files column at least 320px wide whatever the saved widths are.
  const room = Math.max(0, width - 320 - 16);
  const rules = Math.min(rulesW, layout === 'wide' ? Math.max(RULES.min, room - insightsW) : Math.max(RULES.min, room));
  const insights = Math.min(insightsW, Math.max(INSIGHTS.min, room - rules));

  const rulesPane = (
    <div id="rs-pane-rules" class="rs-pane rs-pane-rules" role={layout === 'tabs' ? 'tabpanel' : undefined}>
      <RulesColumn />
    </div>
  );
  const filesPane = (
    <div id="rs-pane-files" class="rs-pane rs-pane-files" role={layout === 'tabs' ? 'tabpanel' : undefined}>
      <FilesColumn />
    </div>
  );
  const insightsPane = (
    <div id="rs-pane-insights" class="rs-pane rs-pane-insights" role={layout === 'tabs' ? 'tabpanel' : undefined}>
      <Insights />
    </div>
  );
  const rulesSplitter = (
    <Splitter
      value={rules}
      min={RULES.min}
      max={RULES.max}
      direction={1}
      label="Resize the rules column"
      controls="rs-pane-rules"
      defaultValue={RULES.def}
      onChange={setRulesW}
      onCommit={(v) => setEditorUi(store, { rulesWidth: v })}
    />
  );

  let body: ComponentChildren;
  if (layout === 'wide') {
    body = (
      <div
        class="rs-ebody is-wide"
        style={{ gridTemplateColumns: `${rules}px auto minmax(320px, 1fr) auto ${insights}px` }}
      >
        {rulesPane}
        {rulesSplitter}
        {filesPane}
        <Splitter
          value={insights}
          min={INSIGHTS.min}
          max={INSIGHTS.max}
          direction={-1}
          label="Resize the insights column"
          controls="rs-pane-insights"
          defaultValue={INSIGHTS.def}
          onChange={setInsightsW}
          onCommit={(v) => setEditorUi(store, { insightsWidth: v })}
        />
        {insightsPane}
      </div>
    );
  } else if (layout === 'stacked') {
    body = (
      <div class="rs-ebody is-stacked" style={{ gridTemplateColumns: `${rules}px auto minmax(0, 1fr)` }}>
        {rulesPane}
        {rulesSplitter}
        <div class="rs-stack">
          {filesPane}
          {insightsPane}
        </div>
      </div>
    );
  } else {
    const tabs: { id: Tab; label: string }[] = [
      { id: 'rules', label: 'Rules' },
      { id: 'files', label: 'Files' },
      { id: 'insights', label: 'Insights' },
    ];
    body = (
      <div class="rs-ebody is-tabs">
        <div
          class="rs-etabs"
          role="tablist"
          aria-label="Scope editor"
          onKeyDown={(e) => {
            const i = tabs.findIndex((t) => t.id === tab);
            const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
            if (!step) return;
            e.preventDefault();
            const next = tabs[(i + step + tabs.length) % tabs.length] as (typeof tabs)[number];
            setTab(next.id);
            (e.currentTarget.querySelector(`[data-tab="${next.id}"]`) as HTMLElement | null)?.focus();
          }}
        >
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              data-tab={t.id}
              aria-selected={tab === t.id}
              aria-controls={`rs-pane-${t.id}`}
              tabIndex={tab === t.id ? 0 : -1}
              class={`rs-etab${tab === t.id ? ' is-selected' : ''}`}
              onClick={() => setTab(t.id)}
            >
              {t.label}
            </button>
          ))}
        </div>
        {tab === 'rules' ? rulesPane : tab === 'files' ? filesPane : insightsPane}
      </div>
    );
  }

  return (
    <div ref={rootRef} class={`rs-editor is-${layout}`}>
      <Header state={state} />
      {body}
      <ExplainLayer />
    </div>
  );
}
