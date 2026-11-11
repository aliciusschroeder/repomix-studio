// The top block of the sidebar: source line, scale, actions, pack result, pending bar and banner.
import { useRef, useState } from 'preact/hooks';
import { formatCount, formatPercent, formatTokens, plural } from '../../shared/format';
import type { ConfigSource, PackResultSummary, StudioState } from '../../shared/model';
import type { WebToHost } from '../../shared/protocol';
import { useStore } from '../state/context';
import { budgetUse } from '../state/derive';
import { Button, IconButton, LinkButton } from '../ui/Button';
import { Icon } from '../ui/Icon';
import { Menu, type MenuItem } from '../ui/Menu';
import { Num } from '../ui/Num';
import { TipText } from '../ui/TipText';
import { useTip } from '../ui/Tooltip';
import { WeightStrip } from '../ui/WeightStrip';

// ── 1. Source line ────────────────────────────────────────────────────────────────────────

const READONLY_TEXT: Record<NonNullable<ConfigSource['readonlyReason']>, string> = {
  script: 'Script configs cannot be edited here. Changes apply to this session only.',
  json5: 'This JSON5 file cannot be edited in place. Changes apply to this session only.',
  global: 'Using your global config. Changes apply to this session only.',
  untrusted: 'Script configs load once you trust this folder.',
  invalid: 'The config file has errors. Changes apply to this session only.',
};

export function SourceLine() {
  const store = useStore();
  const s = store.state.value as StudioState;
  const { workspace, source } = s;
  const root = workspace.root;
  const canPick = workspace.candidates.length > 0;
  const rootTip = useTip(
    root ? (
      <div>
        <div class="rs-mono">{root.path}</div>
        {canPick && <div class="rs-muted">Choose another folder to pack</div>}
      </div>
    ) : undefined,
  );
  const fileTip = useTip(source.path ? <span class="rs-mono">{source.path}</span> : undefined);
  const rootLabel = root?.label ?? 'No folder';
  return (
    <div class="rs-source">
      <div class="rs-source-line">
        {canPick ? (
          <button
            type="button"
            class="rs-root is-picker"
            aria-label={`Root folder ${rootLabel}. Choose another folder`}
            onClick={() => store.post({ type: 'config', action: 'selectRoot' })}
            {...rootTip}
          >
            <span class="rs-ellipsis">{rootLabel}</span>
            <Icon name="chevron-down" />
          </button>
        ) : (
          <span class="rs-root" {...rootTip}>
            <span class="rs-ellipsis">{rootLabel}</span>
          </span>
        )}
        {source.kind === 'none' ? (
          <span class="rs-config is-none">
            <span class="rs-muted">No config file</span>
            <LinkButton onClick={() => store.post({ type: 'config', action: 'create' })}>Create</LinkButton>
          </span>
        ) : (
          <button
            type="button"
            class="rs-config rs-link"
            onClick={() => store.post({ type: 'open', target: { what: 'configFile' } })}
            {...fileTip}
          >
            {source.kind === 'readonly' && <Icon name="lock" />}
            <span class="rs-ellipsis">{source.fileName ?? 'Config'}</span>
          </button>
        )}
      </div>
      {source.kind === 'readonly' && source.readonlyReason && !source.error && (
        <p class="rs-source-note">{READONLY_TEXT[source.readonlyReason]}</p>
      )}
      {source.shadowed && source.shadowed.length > 0 && (
        <p class="rs-source-note">
          Repomix ignores {source.shadowed.length === 1 ? '' : 'these here: '}
          {source.shadowed.map((name, i) => (
            <span key={name}>
              {i > 0 && ', '}
              <span class="rs-mono">{name}</span>
            </span>
          ))}
          {source.shadowed.length === 1 ? ` here because ${source.fileName ?? 'the file above'} comes first.` : '.'}
        </p>
      )}
    </div>
  );
}

// ── 2. Scale ──────────────────────────────────────────────────────────────────────────────

export function Scale() {
  const store = useStore();
  const s = store.state.value as StudioState;
  const totals = store.totals.value;
  const segments = store.segments.value;
  const animate = store.animate.value;
  const mode = s.prefs.numberFormat;
  const { engine } = s;
  const scanning =
    !totals.ready && (engine.phase === 'scanning' || engine.phase === 'starting' || engine.phase === 'off');
  const budget = budgetUse(totals.tokens, s.budget.limit, s.budget.warnAt);
  const approximate = totals.approximate || !!engine.counting;
  const encoding = s.config.tokenCount?.encoding ?? 'o200k_base';

  const filesTip =
    totals.skipped > 0
      ? `${plural(totals.skipped, 'file is', 'files are')} listed in the tree without content (binary or too large).`
      : undefined;
  const approxTip = engine.counting
    ? `Counting tokens: ${formatCount(engine.counting.done)} of ${formatCount(engine.counting.total)} files`
    : totals.estimated > 0
      ? `${plural(totals.estimated, 'file is', 'files are')} estimated from their size.`
      : 'Some files are still being counted.';

  let caption: preact.ComponentChildren;
  let captionClass = '';
  if (scanning) {
    caption = (
      <>
        <Icon name="loading" spin />
        <span>Scanning the folder</span>
      </>
    );
  } else if (engine.phase === 'error' && !totals.ready) {
    caption = <span>No numbers until the scan runs again</span>;
  } else if (budget) {
    captionClass = budget.level === 'ok' ? '' : ` is-${budget.level}`;
    caption =
      budget.level === 'over' ? (
        <span>
          {formatPercent(budget.ratio)} of {formatCount(budget.limit)}, {formatCount(budget.over)} over
        </span>
      ) : (
        <span>
          {approximate ? '≈' : ''}
          {formatPercent(budget.ratio)} of {formatCount(budget.limit)}
        </span>
      );
  } else if (engine.counting) {
    caption = (
      <span>
        Counting {formatCount(engine.counting.done)} of {formatCount(engine.counting.total)} files
      </span>
    );
  } else {
    caption = (
      <TipText class="rs-mono-soft" tip="Tokenizer behind every count. Change it in Tokens.">
        {encoding}
      </TipText>
    );
  }

  return (
    <section class="rs-scale" aria-label="Scope size">
      <div class={`rs-figures${totals.ready ? '' : ' is-empty'}`}>
        {totals.ready ? (
          <span class="rs-total" aria-live="polite">
            {approximate && (
              <TipText class="rs-approx" ariaLabel="About" tip={approxTip}>
                ≈
              </TipText>
            )}
            <Num value={totals.tokens} format={(n) => formatTokens(n, mode)} animate={animate} />
            <span class="rs-total-unit">tokens</span>
          </span>
        ) : null}
        {totals.ready && (
          <TipText class="rs-files" tip={filesTip}>
            <Num value={totals.files - totals.skipped} format={formatCount} animate={animate} />{' '}
            {totals.files - totals.skipped === 1 ? 'file' : 'files'}
          </TipText>
        )}
      </div>
      <WeightStrip
        segments={totals.ready ? segments : []}
        total={totals.tokens}
        budget={budget}
        animate={animate}
        onReveal={(seg) =>
          store.post({
            type: 'open',
            target: seg.other || !seg.path ? { what: 'scopeEditor' } : { what: 'scopeEditor', revealPath: seg.path },
          })
        }
      />
      <div class={`rs-caption${captionClass}`}>{caption}</div>
    </section>
  );
}

// ── 3. Actions ────────────────────────────────────────────────────────────────────────────

const PACK_ITEMS: MenuItem[] = [
  { id: 'file', label: 'Pack to file', icon: 'file' },
  { id: 'clipboard', label: 'Pack to clipboard', icon: 'clippy' },
  { id: 'both', label: 'Pack to file and clipboard', icon: 'files' },
  { id: 'terminal', label: 'Pack in terminal', icon: 'terminal' },
];

export const packMessage = (id: string): WebToHost =>
  id === 'terminal'
    ? { type: 'pack', mode: 'file', runner: 'terminal' }
    : { type: 'pack', mode: id as 'file' | 'clipboard' | 'both' };

export function Actions() {
  const store = useStore();
  const s = store.state.value as StudioState;
  const [menuOpen, setMenuOpen] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const running = s.pack.running;
  const trusted = s.workspace.trusted;
  const ui = store.ui.value;
  const packTip = useTip(
    trusted
      ? PACK_ITEMS.find((item) => item.id === s.prefs.packMode)?.label
      : 'Packing is off in Restricted Mode. Trust this folder to pack.',
  );
  return (
    <div class="rs-actions-wrap">
      <div class="rs-actions">
        <div class={`rs-split${running ? ' is-running' : ''}`}>
          {running ? (
            <Button variant="secondary" class="rs-split-main" onClick={() => store.post({ type: 'pack.cancel' })}>
              Cancel
            </Button>
          ) : (
            <Button
              variant="primary"
              class="rs-split-main"
              aria-disabled={!trusted || undefined}
              onClick={() => trusted && store.post({ type: 'pack', mode: s.prefs.packMode })}
              {...packTip}
            >
              Pack
            </Button>
          )}
          {!running && (
            <button
              type="button"
              ref={toggle}
              class="rs-button rs-button-primary rs-split-toggle"
              aria-label="More ways to pack"
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              disabled={!trusted}
              onClick={() => setMenuOpen((o) => !o)}
              onKeyDown={(e) => {
                if (e.key === 'ArrowDown' && !menuOpen) {
                  e.preventDefault();
                  setMenuOpen(true);
                }
              }}
            >
              <Icon name="chevron-down" />
            </button>
          )}
        </div>
        <Button
          variant="secondary"
          class="rs-editor-button"
          onClick={() => store.post({ type: 'open', target: { what: 'scopeEditor' } })}
        >
          Scope editor
        </Button>
        <IconButton
          icon="search"
          label="Filter settings"
          tip="Filter settings (Ctrl+F)"
          active={ui.filterOpen}
          aria-pressed={ui.filterOpen}
          onClick={() => {
            if (ui.filterOpen) store.setUi({ filterOpen: false, filter: '', changedOnly: false });
            else store.setUi({ filterOpen: true });
          }}
        />
      </div>
      {running && (
        <div class="rs-pack-stage" role="status">
          <Icon name="loading" spin />
          <span class="rs-ellipsis">{s.pack.stage ?? 'Packing'}</span>
        </div>
      )}
      {menuOpen && toggle.current && (
        <Menu
          anchor={toggle.current.parentElement ?? toggle.current}
          items={PACK_ITEMS}
          ariaLabel="Pack"
          onClose={() => {
            setMenuOpen(false);
            toggle.current?.focus();
          }}
          onSelect={(id) => store.post(packMessage(id))}
        />
      )}
    </div>
  );
}

// ── 4. Pack result ────────────────────────────────────────────────────────────────────────

function SuspiciousFile({ path, messages }: { path: string; messages: string[] }) {
  const store = useStore();
  const tip = useTip(
    <div>
      <div class="rs-mono">{path}</div>
      {messages.map((m) => (
        <div key={m} class="rs-muted">
          {m}
        </div>
      ))}
    </div>,
  );
  return (
    <button
      type="button"
      class="rs-link rs-result-file"
      onClick={() => store.post({ type: 'open', target: { what: 'file', path } })}
      {...tip}
    >
      <span class="rs-mono rs-ellipsis">{path}</span>
    </button>
  );
}

function SuspiciousLine({ last }: { last: PackResultSummary }) {
  const [open, setOpen] = useState(false);
  const n = last.suspicious.length;
  return (
    <div class="rs-result-line is-warning">
      <Icon name="shield" />
      <div class="rs-result-text">
        <span>
          {plural(n, 'file', 'files')} left out by the secret scan.{' '}
          <LinkButton aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? 'Hide' : 'Show'}
          </LinkButton>
        </span>
        {open && (
          <ul class="rs-result-list">
            {last.suspicious.map((f) => (
              <li key={f.path}>
                <SuspiciousFile path={f.path} messages={f.messages} />
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

export function PackResult() {
  const store = useStore();
  const s = store.state.value as StudioState;
  const { last, error, running } = s.pack;
  if (running) return null;
  if (error) {
    return (
      <div class="rs-result is-error" role="alert">
        <div class="rs-result-line is-error">
          <Icon name="error" />
          <div class="rs-result-text">
            <span>Pack failed: {error}</span>
            <span class="rs-result-actions">
              <LinkButton onClick={() => store.post({ type: 'open', target: { what: 'log' } })}>Show log</LinkButton>
              <LinkButton onClick={() => store.post({ type: 'pack', mode: last?.mode ?? 'file' })}>
                Pack again
              </LinkButton>
            </span>
          </div>
        </div>
      </div>
    );
  }
  if (!last) return null;
  const toFile = last.outputFiles.length > 0;
  return (
    <div class={`rs-result${last.stale ? ' is-stale' : ''}`}>
      <div class="rs-result-head">
        <Icon name="pass" class="rs-result-ok" />
        <div class="rs-result-text">
          <span>
            Packed {formatCount(last.totalTokens)} tokens{' '}
            {toFile ? (
              <>
                into <span class="rs-mono rs-result-name">{last.outputLabel}</span>
              </>
            ) : (
              'to the clipboard'
            )}
          </span>
          <span class="rs-result-actions">
            {toFile && (
              <LinkButton onClick={() => store.post({ type: 'open', target: { what: 'output' } })}>Open</LinkButton>
            )}
            <LinkButton onClick={() => store.post({ type: 'pack.copyLast' })}>Copy</LinkButton>
            {toFile && (
              <LinkButton
                onClick={() =>
                  store.post({ type: 'open', target: { what: 'explorer', path: last.outputFiles[0] as string } })
                }
              >
                Reveal
              </LinkButton>
            )}
          </span>
        </div>
      </div>
      {last.suspicious.length > 0 && <SuspiciousLine last={last} />}
      {last.overBudget && (
        <div class="rs-result-line is-error">
          <Icon name="error" />
          <div class="rs-result-text">
            <span>
              {formatCount(last.overBudget.total - last.overBudget.budget)} tokens over the budget of{' '}
              {formatCount(last.overBudget.budget)}.
            </span>
          </div>
        </div>
      )}
      {last.stale && (
        <div class="rs-result-line is-info">
          <Icon name="history" />
          <div class="rs-result-text">
            <span>
              Settings or files changed since this pack.{' '}
              <LinkButton onClick={() => store.post({ type: 'pack', mode: last.mode })}>Pack again</LinkButton>
            </span>
          </div>
        </div>
      )}
    </div>
  );
}

// ── 5. Pending bar ────────────────────────────────────────────────────────────────────────

export function PendingBar() {
  const store = useStore();
  const s = store.state.value as StudioState;
  const { pending, source } = s;
  if (pending.count <= 0 || pending.mode === 'auto') return null;
  const config = (action: 'save' | 'discard' | 'create' | 'copyAsJson') => store.post({ type: 'config', action });
  if (pending.mode === 'manual') {
    return (
      <div class="rs-pending" role="status">
        <span class="rs-pending-text">{plural(pending.count, 'unsaved change', 'unsaved changes')}</span>
        <span class="rs-pending-actions">
          <Button variant="primary" onClick={() => config('save')}>
            Save
          </Button>
          <Button variant="secondary" onClick={() => config('discard')}>
            Discard
          </Button>
        </span>
      </div>
    );
  }
  return (
    <div class="rs-pending" role="status">
      <span class="rs-pending-text">
        {pending.count === 1 ? '1 change applies' : `${formatCount(pending.count)} changes apply`} to this session only
      </span>
      <span class="rs-pending-actions">
        {source.kind === 'none' ? (
          <Button variant="secondary" onClick={() => config('create')}>
            Create config file
          </Button>
        ) : (
          <Button variant="secondary" onClick={() => config('copyAsJson')}>
            Copy as JSON
          </Button>
        )}
        <Button variant="secondary" onClick={() => config('discard')}>
          Discard
        </Button>
      </span>
    </div>
  );
}

// ── 6. Banner ─────────────────────────────────────────────────────────────────────────────

interface BannerSpec {
  id: string;
  kind: 'info' | 'warning' | 'error';
  message: preact.ComponentChildren;
  detail?: preact.ComponentChildren;
  actions: { label: string; message: WebToHost }[];
}

/** The single banner to show, by priority: no folder, config error, engine error, limit, mismatch, trust. */
export function pickBanner(s: StudioState): BannerSpec | undefined {
  if (!s.workspace.hasFolder) {
    return {
      id: 'no-folder',
      kind: 'info',
      message: 'Open a folder to choose what Repomix packs.',
      actions: [{ label: 'Get started', message: { type: 'open', target: { what: 'walkthrough' } } }],
    };
  }
  if (s.source.error) {
    return {
      id: 'config-error',
      kind: 'error',
      message: `${s.source.fileName ?? 'The config file'} could not be read. Showing Repomix's defaults until it is fixed.`,
      detail: s.source.error,
      actions: [{ label: 'Open file', message: { type: 'open', target: { what: 'configFile' } } }],
    };
  }
  if (s.engine.phase === 'error') {
    return {
      id: 'engine-error',
      kind: 'error',
      message: 'The scan stopped with an error. Restart it, or check the log for details.',
      detail: s.engine.error,
      actions: [
        { label: 'Restart', message: { type: 'config', action: 'restartEngine' } },
        { label: 'Show log', message: { type: 'open', target: { what: 'log' } } },
      ],
    };
  }
  if (s.engine.limitHit) {
    return {
      id: 'limit',
      kind: 'warning',
      message: `The scan stopped at ${formatCount(s.engine.limitHit)} files, so the numbers cover part of the folder. Ignore large folders or raise the limit.`,
      actions: [
        {
          label: 'Change limit',
          message: { type: 'open', target: { what: 'extensionSettings', query: 'repomixStudio.scan.maxFiles' } },
        },
      ],
    };
  }
  if (s.engine.verify === 'mismatch') {
    const d = s.engine.verifyDetail;
    const missing = d?.missing.length ?? 0;
    const extra = d?.extra.length ?? 0;
    const parts = [
      missing > 0 ? `${plural(missing, 'file', 'files')} Repomix packs ${missing === 1 ? 'is' : 'are'} not shown` : '',
      extra > 0 ? `${plural(extra, 'file', 'files')} shown ${extra === 1 ? 'is' : 'are'} not packed` : '',
    ].filter(Boolean);
    return {
      id: 'mismatch',
      kind: 'warning',
      message: `The preview differs from Repomix's own search${parts.length ? `: ${parts.join(', ')}` : ''}. Refresh to scan again.`,
      detail:
        d && (d.missing.length > 0 || d.extra.length > 0) ? (
          <MismatchList missing={d.missing} extra={d.extra} />
        ) : undefined,
      actions: [
        { label: 'Refresh', message: { type: 'config', action: 'refresh' } },
        { label: 'Show log', message: { type: 'open', target: { what: 'log' } } },
      ],
    };
  }
  if (!s.workspace.trusted) {
    return {
      id: 'untrusted',
      kind: 'info',
      message:
        'Restricted Mode: you can edit the scope, but packing and script configs stay off until you trust this folder.',
      actions: [{ label: 'Manage trust', message: { type: 'config', action: 'manageTrust' } }],
    };
  }
  return undefined;
}

function MismatchList({ missing, extra }: { missing: string[]; extra: string[] }) {
  return (
    <ul class="rs-banner-list">
      {missing.slice(0, 5).map((p) => (
        <li key={`m${p}`}>
          <span class="rs-banner-tag">Missing</span>
          <span class="rs-mono rs-ellipsis" title={p}>
            {p}
          </span>
        </li>
      ))}
      {extra.slice(0, 5).map((p) => (
        <li key={`e${p}`}>
          <span class="rs-banner-tag">Extra</span>
          <span class="rs-mono rs-ellipsis" title={p}>
            {p}
          </span>
        </li>
      ))}
    </ul>
  );
}

const BANNER_ICONS = { info: 'info', warning: 'warning', error: 'error' } as const;

export function Banner() {
  const store = useStore();
  const s = store.state.value as StudioState;
  const [showDetail, setShowDetail] = useState(false);
  const banner = pickBanner(s);
  if (!banner) return null;
  const detailIsText = typeof banner.detail === 'string';
  return (
    <div
      class={`rs-banner is-${banner.kind}`}
      role={banner.kind === 'error' ? 'alert' : 'status'}
      data-banner={banner.id}
    >
      <Icon name={BANNER_ICONS[banner.kind]} class="rs-banner-icon" />
      <div class="rs-banner-body">
        <p class="rs-banner-message">{banner.message}</p>
        {banner.detail && detailIsText && <p class="rs-banner-detail rs-mono">{banner.detail}</p>}
        {banner.detail && !detailIsText && showDetail && banner.detail}
        <div class="rs-banner-actions">
          {banner.actions.map((a) => (
            <LinkButton key={a.label} onClick={() => store.post(a.message)}>
              {a.label}
            </LinkButton>
          ))}
          {banner.detail && !detailIsText && (
            <LinkButton aria-expanded={showDetail} onClick={() => setShowDetail(!showDetail)}>
              {showDetail ? 'Hide files' : 'Show files'}
            </LinkButton>
          )}
        </div>
      </div>
    </div>
  );
}
