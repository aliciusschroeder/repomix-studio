// The scope in the sidebar's Scope section: the rule lists in compact form, the five largest files with an
// Exclude button, and the way into the Scope Editor. Source switches follow as catalog rows.
import { formatTokens } from '../../shared/format';
import type { StudioState } from '../../shared/model';
import { useStore } from '../state/context';
import { paletteColor, topFiles } from '../state/derive';
import { Button, IconButton } from '../ui/Button';
import { toggleEntry } from './contracts';
import { ExplainLayer } from './ExplainPopover';
import { RuleLists } from './rules/RuleLists';

function Largest() {
  const store = useStore();
  const state = store.state.value as StudioState;
  const top = topFiles(store.universe.value, store.scope.value, store.tokens.value, 5);
  if (top.length === 0) return null;
  const mode = state.prefs.numberFormat;
  const max = top[0]?.tokens ?? 1;
  const index = store.index.value;
  return (
    <section class="rs-rlist is-compact rs-largest" aria-labelledby="rs-largest-title">
      <div class="rs-rlist-head">
        <h3 id="rs-largest-title" class="rs-rlist-title">
          Largest files
        </h3>
      </div>
      <ul class="rs-largest-rows">
        {top.map((f) => {
          const slash = f.path.lastIndexOf('/');
          const slot = index ? (index.slotOf[f.index] ?? -1) : -1;
          const color = paletteColor(slot >= 0 ? (index?.slots[slot]?.colorIndex ?? -1) : -1);
          return (
            <li
              key={f.path}
              class="rs-largest-row"
              data-path={f.path}
              data-vscode-context={JSON.stringify({
                webviewSection: 'rsFile',
                preventDefaultContextMenuItems: true,
                rsPath: f.path,
                rsIncluded: true,
                rsHasExt: f.path.slice(slash + 1).includes('.'),
              })}
            >
              <button
                type="button"
                class="rs-largest-name"
                aria-label={`Open ${f.path}`}
                onClick={() => store.post({ type: 'open', target: { what: 'file', path: f.path } })}
              >
                <span class="rs-largest-file">{f.path.slice(slash + 1)}</span>
                {slash > 0 && <span class="rs-largest-folder">{f.path.slice(0, slash)}</span>}
              </button>
              <span class="rs-largest-tokens">{formatTokens(f.tokens, mode)}</span>
              <span class="rs-largest-bar" aria-hidden="true">
                <span style={{ width: `${Math.max(4, (f.tokens / max) * 100)}%`, background: color }} />
              </span>
              <IconButton
                icon="circle-slash"
                label={`Exclude ${f.path}`}
                class="rs-largest-exclude"
                onClick={(e) => {
                  const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
                  void toggleEntry(store, f.path, false, false, { x: Math.max(8, r.left - 200), y: r.bottom });
                }}
              />
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function ScopeCompact() {
  const store = useStore();
  return (
    <div class="rs-compact">
      <RuleLists compact />
      <Largest />
      <Button
        variant="secondary"
        class="rs-compact-open"
        onClick={() => store.post({ type: 'open', target: { what: 'scopeEditor' } })}
      >
        Open scope editor
      </Button>
      <ExplainLayer />
    </div>
  );
}
