// Ignore sources that are not config lines: ignore files, Repomix's default patterns and the output file.
import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import { DEFAULT_IGNORE_PATTERNS } from '../../../shared/defaultIgnore';
import { formatCount, formatTokens, plural } from '../../../shared/format';
import type { SourceId, SourceInfo, StudioState } from '../../../shared/model';
import { OUTPUT_FILE_BY_STYLE } from '../../../shared/model';
import { useStore } from '../../state/context';
import { LinkButton } from '../../ui/Button';
import { Switch } from '../../ui/Switch';
import { SOURCE_LABEL } from '../files/reasons';
import { sourceFigures } from './figures';

function Figures({ id }: { id: SourceId }) {
  const store = useStore();
  const sets = store.scope.value?.sources[id];
  const f = sourceFigures(sets, store.universe.value, store.scope.value, store.tokens.value);
  const mode = store.state.value?.prefs.numberFormat ?? 'compact';
  if (!f) return null;
  if (f.hides === 0 && f.hidesUnscanned === 0) return <span class="rs-src-fig rs-muted">Hides nothing</span>;
  const unread = f.hidesUnscanned > 0 ? ` and ${plural(f.hidesUnscanned, 'unread folder', 'unread folders')}` : '';
  return (
    <span class="rs-src-fig">
      <span>
        Hides {plural(f.hides, 'file', 'files')}
        {unread}
      </span>
      {f.alone > 0 && (
        <span class="rs-muted">
          {formatCount(f.alone)} only by this
          {f.aloneTokens > 0 ? `, ${formatTokens(f.aloneTokens, mode)} tokens` : ''}
        </span>
      )}
    </span>
  );
}

function Files({ info }: { info: SourceInfo }) {
  const store = useStore();
  if (info.files.length === 0) return null;
  return (
    <ul class="rs-src-files">
      {info.files.map((f) => (
        <li key={f.path}>
          <button
            type="button"
            class="rs-src-file"
            onClick={() => store.post({ type: 'open', target: { what: 'ignoreFile', path: f.path } })}
          >
            <span class="rs-mono rs-ellipsis">{f.path}</span>
            <span class="rs-muted">{plural(f.rules, 'rule', 'rules')}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

function SourceRow({
  info,
  title,
  note,
  control,
  children,
}: {
  info: SourceInfo | undefined;
  title: string;
  note?: ComponentChildren;
  control?: ComponentChildren;
  children?: ComponentChildren;
}) {
  if (!info) return null;
  return (
    <div class={`rs-src${info.enabled ? '' : ' is-off'}`} data-source={info.id}>
      <div class="rs-src-head">
        <span class="rs-src-control">{control}</span>
        <span class={`rs-src-title${info.id === 'defaults' ? '' : ' rs-mono'}`}>{title}</span>
        <Figures id={info.id} />
      </div>
      {note && <p class="rs-src-note">{note}</p>}
      {children}
    </div>
  );
}

export function Sources() {
  const store = useStore();
  const state = store.state.value as StudioState;
  const [showDefaults, setShowDefaults] = useState(false);
  const by = (id: SourceId) => state.sources.find((s) => s.id === id);
  const toggle = (id: SourceId) => (enabled: boolean) => store.post({ type: 'source.toggle', id, enabled });
  const rxi = by('repomixignore');
  const rootRxi = rxi?.files.some((f) => f.path === '.repomixignore');
  const gitExclude = by('gitExclude');
  const excludeRules = gitExclude?.ruleCount ?? 0;
  const out = state.config.output;
  const outputName = out?.filePath ?? OUTPUT_FILE_BY_STYLE[out?.style ?? 'xml'];
  const defaults = by('defaults');
  return (
    <section class="rs-sources" aria-labelledby="rs-sources-title">
      <div class="rs-rlist-head">
        <h3 id="rs-sources-title" class="rs-rlist-title">
          Sources
        </h3>
      </div>
      <p class="rs-rlist-note">
        Ignore files and built-in patterns. Nothing can bring back what they exclude, except a ! line in .repomixignore.
      </p>
      {(['gitignore', 'dotignore'] as const).map((id) => {
        const info = by(id);
        return (
          <SourceRow
            key={id}
            info={info}
            title={SOURCE_LABEL[id]}
            control={
              <Switch
                checked={!!info?.enabled}
                label={`${info?.enabled ? 'Switch off' : 'Switch on'} ${SOURCE_LABEL[id]} rules`}
                onChange={toggle(id)}
              />
            }
            note={info && info.files.length === 0 ? `No ${SOURCE_LABEL[id]} files found.` : undefined}
          >
            {info && <Files info={info} />}
          </SourceRow>
        );
      })}
      <SourceRow
        info={rxi}
        title=".repomixignore"
        note={
          <>
            {rootRxi
              ? `${plural(rxi?.files.find((f) => f.path === '.repomixignore')?.rules ?? 0, 'rule', 'rules')}, always applied.`
              : 'None in the root folder.'}{' '}
            <LinkButton
              onClick={() => store.post({ type: 'open', target: { what: 'ignoreFile', path: '.repomixignore' } })}
            >
              {rootRxi ? 'Open' : 'Create'}
            </LinkButton>
          </>
        }
      >
        {rxi && <Files info={{ ...rxi, files: rxi.files.filter((f) => f.path !== '.repomixignore') }} />}
      </SourceRow>
      <SourceRow
        info={defaults}
        title="Default patterns"
        control={
          <Switch
            checked={!!defaults?.enabled}
            label={`${defaults?.enabled ? 'Switch off' : 'Switch on'} default patterns`}
            onChange={toggle('defaults')}
          />
        }
        note={
          <LinkButton onClick={() => setShowDefaults(!showDefaults)} aria-expanded={showDefaults}>
            {showDefaults ? 'Hide the list' : `Show the ${DEFAULT_IGNORE_PATTERNS.length} patterns`}
          </LinkButton>
        }
      >
        {showDefaults && (
          <ul class="rs-src-defaults" aria-label="Default patterns">
            {DEFAULT_IGNORE_PATTERNS.map((p) => (
              <li key={p} class="rs-mono">
                {p}
              </li>
            ))}
          </ul>
        )}
      </SourceRow>
      <SourceRow
        info={gitExclude}
        title=".git/info/exclude"
        note={
          gitExclude?.enabled
            ? `${excludeRules === 0 ? 'No rules' : plural(excludeRules, 'rule', 'rules')}. Follows the .gitignore switch.`
            : 'Off with .gitignore.'
        }
      />
      <SourceRow info={by('outputFile')} title={outputName} note="The output file is never packed." />
    </section>
  );
}
