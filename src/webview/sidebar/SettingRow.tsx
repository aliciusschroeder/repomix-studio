import { useId } from 'preact/hooks';
import type { SettingDef } from '../../shared/catalog';
import { defaultAt, effectiveAt } from '../../shared/configOps';
import { formatBytes, formatCount, formatPercent, plural } from '../../shared/format';
import type { ConfigIssue, RepomixConfig, TransformMeasure } from '../../shared/model';
import { useStore } from '../state/context';
import { isChanged } from '../state/settings';
import { IconButton, LinkButton } from '../ui/Button';
import { Checkbox } from '../ui/Checkbox';
import { Icon } from '../ui/Icon';
import { type InfoFact, InfoTip } from '../ui/InfoTip';
import { TipText } from '../ui/TipText';
import { useTip } from '../ui/Tooltip';
import {
  BudgetControl,
  BytesControl,
  type ControlProps,
  MultilineControl,
  NumberControl,
  PathControl,
  ProcessorsControl,
  SegmentedControl,
  SelectControl,
  str,
  TextControl,
  TokenTreeControl,
  tokenTreeMode,
} from './controls';

/** The default as the tooltip states it. */
export function describeDefault(def: SettingDef, config: RepomixConfig): string {
  const value = defaultAt(def.path, config);
  switch (def.control) {
    case 'toggle':
      return value ? 'On' : 'Off';
    case 'segmented':
    case 'select':
      return (
        def.options?.find((o) => o.value === value)?.label ??
        (value === undefined || value === null ? 'Not set' : str(value))
      );
    case 'bytes':
      return typeof value === 'number' ? formatBytes(value) : 'None';
    case 'number':
      return typeof value === 'number' ? formatCount(value) : 'Not set';
    case 'budget':
      return 'None';
    case 'tokenTree':
      return tokenTreeMode(value).mode === 'off' ? 'Off' : 'On';
    case 'processors':
    case 'scope':
      return Array.isArray(value) && value.length === 0 ? 'Empty' : 'None';
    default:
      return typeof value === 'string' && value !== '' ? value : 'Not set';
  }
}

export function settingFacts(def: SettingDef, config: RepomixConfig): InfoFact[] {
  const facts: InfoFact[] = [{ label: 'Default', value: describeDefault(def, config) }];
  facts.push({ label: 'Key', value: def.path, code: true });
  if (def.cli) facts.push({ label: 'CLI', value: def.cli, code: true });
  if (def.since) facts.push({ label: 'Since', value: `Repomix ${def.since}` });
  return facts;
}

/** Relative token change of switching a transform on, e.g. `−38%`. Uses a real minus sign. */
export function savingText(m: TransformMeasure): string {
  if (m.offTokens <= 0 || m.files === 0 || m.onTokens === m.offTokens) return '0%';
  const change = (m.onTokens - m.offTokens) / m.offTokens;
  const text = formatPercent(Math.abs(change));
  return `${change < 0 ? '−' : '+'}${text}`;
}

function Saving({ def }: { def: SettingDef }) {
  const store = useStore();
  const id = def.transform;
  const m = id ? store.state.value?.transforms[id] : undefined;
  const measureTip = useTip(
    m?.state === 'error'
      ? `Could not measure: ${m.error ?? 'unknown error'}`
      : 'Count the files in scope with this option on and off.',
  );
  const doneTip = () =>
    m ? (
      <div class="rs-saving-tip">
        <div>
          {formatCount(m.offTokens)} tokens off, {formatCount(m.onTokens)} on
        </div>
        <div class="rs-muted">{plural(m.files, 'file changes', 'files change')}</div>
      </div>
    ) : null;
  const progressTip = useTip(
    m?.progress ? `${formatCount(m.progress.done)} of ${formatCount(m.progress.total)} files` : undefined,
  );
  if (!id) return null;
  if (!m || m.state === 'unknown' || m.state === 'error') {
    return (
      <LinkButton class="rs-saving-link" {...measureTip} onClick={() => store.post({ type: 'measure', transform: id })}>
        Measure
      </LinkButton>
    );
  }
  if (m.state === 'measuring') {
    return (
      <span class="rs-saving is-measuring" {...progressTip}>
        <Icon name="loading" spin />
        Measuring
      </span>
    );
  }
  const text = savingText(m);
  return (
    <TipText class="rs-saving" tip={doneTip} ariaLabel={`${text} tokens`}>
      {text}
    </TipText>
  );
}

export interface SettingRowProps {
  def: SettingDef;
  config: RepomixConfig;
  issues: readonly ConfigIssue[];
}

const CONTROLS: Partial<Record<SettingDef['control'], (p: ControlProps) => preact.JSX.Element>> = {
  segmented: SegmentedControl,
  select: SelectControl,
  text: TextControl,
  multiline: MultilineControl,
  number: NumberControl,
  bytes: BytesControl,
  path: PathControl,
  budget: BudgetControl,
  tokenTree: TokenTreeControl,
  processors: ProcessorsControl,
};

export function SettingRow({ def, config, issues }: SettingRowProps) {
  const store = useStore();
  const base = useId();
  const labelId = `${base}-label`;
  const inputId = `${base}-input`;
  const changed = isChanged(config, def);
  const note = def.note?.(config);
  const commit = (value: unknown) => store.set(def.path, value);
  const isToggle = def.control === 'toggle';
  const Control = CONTROLS[def.control];
  const noteId = note || issues.length > 0 ? `${base}-note` : undefined;

  return (
    <div class={`rs-setting${changed ? ' is-changed' : ''}${isToggle ? ' is-toggle' : ''}`} data-path={def.path}>
      <div class="rs-setting-head">
        {isToggle ? (
          <Checkbox
            id={inputId}
            checked={effectiveAt(config, def.path) === true}
            onChange={(checked) => commit(checked)}
            class="rs-setting-check"
          >
            <span id={labelId} class="rs-setting-label">
              {def.label}
            </span>
          </Checkbox>
        ) : (
          <label id={labelId} for={inputId} class="rs-setting-label">
            {def.label}
          </label>
        )}
        {def.transform && <Saving def={def} />}
        {changed && (
          <span class="rs-setting-tools">
            <IconButton
              icon="discard"
              label={`Reset ${def.label} to the default`}
              tip="Reset to the default"
              onClick={() => commit(undefined)}
            />
          </span>
        )}
        <span class="rs-hover-tools">
          {def.transform && (
            <LinkButton
              onClick={() => store.post({ type: 'open', target: { what: 'scopeEditor', insight: 'processing' } })}
            >
              Preview
            </LinkButton>
          )}
          <InfoTip subject={def.label} help={def.help} facts={settingFacts(def, config)} docs={def.docs} />
        </span>
      </div>
      {Control && (
        <div class="rs-setting-control">
          <Control
            def={def}
            config={config}
            onCommit={commit}
            labelId={labelId}
            inputId={inputId}
            universe={store.universe.value}
          />
        </div>
      )}
      {noteId && (
        <div id={noteId} class="rs-setting-notes">
          {note && (
            <div class="rs-note">
              <Icon name="info" />
              <span>{note}</span>
            </div>
          )}
          {issues.map((issue, i) => (
            <div key={i} class={`rs-note is-${issue.severity}`} role={issue.severity === 'error' ? 'alert' : undefined}>
              <Icon name={issue.severity === 'error' ? 'error' : 'warning'} />
              <span>{issue.message}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
