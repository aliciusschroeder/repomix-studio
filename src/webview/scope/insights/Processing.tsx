// Processing: one row per transform with a switch, its measured effect, and the files it changes most.
import { useState } from 'preact/hooks';
import { SETTINGS, type SettingDef } from '../../../shared/catalog';
import { getAt } from '../../../shared/configOps';
import { formatCount, formatDelta, formatPercent, plural } from '../../../shared/format';
import { TRANSFORM_IDS, type TransformId, type TransformMeasure } from '../../../shared/model';
import { useStore } from '../../state/context';
import { getInsights } from '../../state/insights';
import { LinkButton } from '../../ui/Button';
import { Collapsible } from '../../ui/Collapsible';
import { Icon } from '../../ui/Icon';
import { Switch } from '../../ui/Switch';
import { useTip } from '../../ui/Tooltip';
import { colorOf, PathLabel, RowList, useTokens, WeightBar } from './common';

const DEF_BY_TRANSFORM = new Map<TransformId, SettingDef>();
for (const def of SETTINGS) if (def.transform) DEF_BY_TRANSFORM.set(def.transform, def);

/** "Saves 120k" / "Adds 81.2k" / "No change", with the relative change; undefined until measured. */
export function describeChange(
  m: TransformMeasure | undefined,
  fmt: (n: number) => string,
): { verb: string; amount: string; percent: string; sign: -1 | 0 | 1 } | undefined {
  if (m?.state !== 'done') return undefined;
  const diff = m.onTokens - m.offTokens;
  if (diff === 0 || m.files === 0) return { verb: 'No change', amount: '', percent: '', sign: 0 };
  const percent = m.offTokens > 0 ? formatPercent(Math.abs(diff) / m.offTokens) : '';
  return { verb: diff < 0 ? 'Saves' : 'Adds', amount: fmt(Math.abs(diff)), percent, sign: diff < 0 ? -1 : 1 };
}

function Figure({ id, m }: { id: TransformId; m: TransformMeasure | undefined }) {
  const store = useStore();
  const fmt = useTokens();
  const measure = () => store.post({ type: 'measure', transform: id });
  const tip = useTip(
    m?.state === 'done' ? (
      <div class="rs-ins-tip">
        <div>
          {formatCount(m.offTokens)} tokens with the option off, {formatCount(m.onTokens)} with it on
        </div>
        <div class="rs-muted">{plural(m.files, 'file changes', 'files change')}</div>
      </div>
    ) : (
      'Count the files in scope with this option on and off.'
    ),
  );
  if (!m || m.state === 'unknown' || m.state === 'error') {
    return (
      <LinkButton class="rs-ins-measure" {...tip} onClick={measure}>
        Measure
      </LinkButton>
    );
  }
  if (m.state === 'measuring') {
    return (
      <span class="rs-ins-measuring" role="status">
        <Icon name="loading" spin />
        {m.progress && m.progress.total > 0
          ? `Measuring ${formatPercent(m.progress.done / m.progress.total)}`
          : 'Measuring'}
      </span>
    );
  }
  const c = describeChange(m, fmt);
  if (!c) return null;
  return (
    <button type="button" class={`rs-tiptext rs-ins-figure${c.sign > 0 ? ' is-adds' : ''}`} {...tip}>
      <span>{c.verb}</span>
      {c.amount && <span class="rs-num">{c.amount}</span>}
      {c.percent && <span class="rs-ins-figure-pct rs-num">{c.percent}</span>}
    </button>
  );
}

function AffectedFiles({ id, m }: { id: TransformId; m: TransformMeasure }) {
  const store = useStore();
  const fmt = useTokens();
  const index = getInsights(store).structure.value?.pathIndex;
  const max = m.top.reduce((a, f) => Math.max(a, Math.abs(f.on - f.off)), 0);
  const diff = (path: string) => store.post({ type: 'diff', path, transform: id });
  return (
    <div class="rs-ins-affected">
      <div class="rs-ins-head is-affected" aria-hidden="true">
        <span class="rs-ins-main">File</span>
        <span class="rs-ins-num">Off</span>
        <span class="rs-ins-num">On</span>
        <span class="rs-ins-num">Change</span>
        <span />
      </div>
      <RowList
        items={m.top}
        label={`Files that ${DEF_BY_TRANSFORM.get(id)?.label.toLowerCase() ?? id} changes most`}
        keyOf={(f) => f.path}
        onActivate={(f) => diff(f.path)}
        render={(f) => (
          <div class="rs-ins-cells is-affected" onClick={() => diff(f.path)}>
            <span class="rs-ins-main">
              <PathLabel path={f.path} />
            </span>
            <span class="rs-ins-num rs-muted">{fmt(f.off)}</span>
            <span class="rs-ins-num rs-muted">{fmt(f.on)}</span>
            <span class="rs-ins-num">{formatDelta(f.on - f.off, store.state.value?.prefs.numberFormat)}</span>
            <WeightBar
              ratio={max > 0 ? Math.abs(f.on - f.off) / max : 0}
              color={colorOf(store, index?.get(f.path) ?? -1)}
            />
          </div>
        )}
      />
      <p class="rs-ins-note">Select a file to compare its content with the option off and on.</p>
    </div>
  );
}

function TransformRow({ id }: { id: TransformId }) {
  const store = useStore();
  const def = DEF_BY_TRANSFORM.get(id);
  const [open, setOpen] = useState(false);
  const m = store.state.value?.transforms[id];
  if (!def) return null;
  const on = getAt(store.config.value, def.path) === true;
  const labelId = `rs-ins-t-${id}`;
  return (
    <section class="rs-ins-transform" aria-labelledby={labelId}>
      <div class="rs-ins-transform-head">
        <Switch checked={on} label={def.label} onChange={(v) => store.set(def.path, v)} />
        <span id={labelId} class="rs-ins-transform-label" onClick={() => store.set(def.path, !on)}>
          {def.label}
        </span>
        <Figure id={id} m={m} />
      </div>
      <p class="rs-ins-help">{def.help}</p>
      {m?.state === 'error' && (
        <p class="rs-ins-error" role="alert">
          Could not measure: {m.error ?? 'the engine gave no reason'}. Measure again, or show the log.
          <LinkButton onClick={() => store.post({ type: 'open', target: { what: 'log' } })}>Show log</LinkButton>
        </p>
      )}
      {m?.state === 'done' && m.top.length > 0 && (
        <Collapsible
          class="rs-ins-unfold"
          open={open}
          onToggle={setOpen}
          header={
            <span class="rs-ins-unfold-label">
              Most affected files <span class="rs-muted">{plural(m.files, 'file changes', 'files change')}</span>
            </span>
          }
        >
          <AffectedFiles id={id} m={m} />
        </Collapsible>
      )}
    </section>
  );
}

export function Processing() {
  const store = useStore();
  const transforms = store.state.value?.transforms ?? {};
  const unmeasured = TRANSFORM_IDS.filter((id) => {
    const s = transforms[id]?.state;
    return !s || s === 'unknown' || s === 'error';
  });
  return (
    <div class="rs-ins-processing">
      <div class="rs-ins-toolbar">
        <span class="rs-ins-caption">Effect on the tokens of the files in scope</span>
        {unmeasured.length > 1 && (
          <LinkButton onClick={() => store.post({ type: 'measure', transform: 'all' })}>Measure all</LinkButton>
        )}
      </div>
      {TRANSFORM_IDS.map((id) => (
        <TransformRow key={id} id={id} />
      ))}
      <p class="rs-ins-note is-footer">
        To compress only some paths, add them under Detail levels in the rules instead of switching on Compress code for
        everything.
      </p>
    </div>
  );
}
