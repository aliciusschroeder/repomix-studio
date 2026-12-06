// One line of a rule list: switch it on or off, edit it in place, see what it does, fix its hints, reorder it.
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { FileLevel, Rule } from '../../../shared/model';
import { useStore } from '../../state/context';
import { scopeMatches } from '../../state/derive';
import { IconButton } from '../../ui/Button';
import { Checkbox } from '../../ui/Checkbox';
import { Icon } from '../../ui/Icon';
import { Select } from '../../ui/Select';
import { useTip } from '../../ui/Tooltip';
import { focusedRule, hoveredRule } from '../contracts';
import { LEVEL_OPTIONS, lintFor, previewText, usePatternPreview } from './AddRule';
import { draftMatch } from './draft';
import { ruleFigures } from './figures';
import { HintLine } from './Hints';
import { figureWords } from './words';

export interface RuleRowProps {
  rule: Rule;
  /** Position in its list (switched-off rules included), for reordering. */
  index: number;
  count: number;
  compact?: boolean;
  dragging?: string;
  onDragState?: (id: string | undefined) => void;
}

function PatternEditor({ rule, onDone }: { rule: Rule; onDone: () => void }) {
  const store = useStore();
  const [text, setText] = useState(rule.pattern);
  const ref = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  const changed = text.trim() !== rule.pattern && text.trim() !== '';
  const preview = usePatternPreview(store, rule.list, changed ? text : '', rule.id);
  const sentence = changed ? previewText(store, rule.list, preview) : undefined;
  const hints = changed ? lintFor(store, rule.list, text, rule.id) : [];
  useLayoutEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  const finish = (commit: boolean) => {
    if (done.current) return;
    done.current = true;
    const pattern = text.trim();
    if (commit && pattern && pattern !== rule.pattern) store.post({ type: 'rule.update', id: rule.id, pattern });
    draftMatch.value = undefined;
    onDone();
  };
  return (
    <div class="rs-redit">
      <input
        ref={ref}
        type="text"
        class="rs-input is-mono rs-redit-input"
        value={text}
        aria-label={`Edit pattern ${rule.pattern}`}
        spellcheck={false}
        autocomplete="off"
        onInput={(e) => setText(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            finish(true);
          } else if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            finish(false);
          }
        }}
        onBlur={() => finish(true)}
      />
      {(sentence || hints.length > 0) && (
        <div class="rs-radd-info" aria-live="polite">
          {sentence && <p class="rs-radd-preview">{sentence}</p>}
          {hints.map((h) => (
            <HintLine key={h.code} hint={h} />
          ))}
        </div>
      )}
    </div>
  );
}

export function RuleRow({ rule, index, count, compact, dragging, onDragState }: RuleRowProps) {
  const store = useStore();
  const [editing, setEditing] = useState(false);
  const [drop, setDrop] = useState<'before' | 'after' | undefined>();
  const [armed, setArmed] = useState(false);
  const rowRef = useRef<HTMLDivElement>(null);
  const sets = store.scope.value?.rules[rule.id];
  const numberFormat = store.state.value?.prefs.numberFormat ?? 'compact';
  const figures = ruleFigures(
    sets,
    store.universe.value,
    store.scope.value,
    store.tokens.value,
    rule.enabled,
    rule.list === 'level',
  );
  const fresh = figureWords(figures, rule.list, rule.enabled, numberFormat, sets?.frontier);
  // During a rescan the sets briefly belong to another universe; keep the last figures instead of "Matches nothing".
  const valid = scopeMatches(store.universe.value, store.scope.value) && !!sets;
  const lastWords = useRef(fresh);
  if (valid) lastWords.current = fresh;
  const words = valid ? fresh : lastWords.current;
  const focused = focusedRule.value === rule.id;
  const tip = useTip(words.meta);
  const move = (to: number) => {
    if (to < 0 || to >= count || to === index) return;
    store.post({ type: 'rule.move', id: rule.id, toIndex: to });
  };
  const context = JSON.stringify({
    webviewSection: 'rsRule',
    preventDefaultContextMenuItems: true,
    rsRuleId: rule.id,
    rsRuleList: rule.list,
  });

  useLayoutEffect(() => {
    if (focused) rowRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [focused]);

  const fixHint = (code: string) => store.post({ type: 'rule.fix', id: rule.id, hintCode: code });
  const dismissHint = (code: string) => store.post({ type: 'hint.dismiss', id: rule.id, hintCode: code });
  const hover = (on: boolean) => {
    if (on) hoveredRule.value = rule.id;
    else if (hoveredRule.peek() === rule.id) hoveredRule.value = undefined;
  };

  return (
    <div
      ref={rowRef}
      class={`rs-rule${rule.enabled ? '' : ' is-off'}${focused ? ' is-focused' : ''}${words.empty ? ' is-empty' : ''}${dragging === rule.id ? ' is-dragging' : ''}${drop ? ` is-drop-${drop}` : ''}${compact ? ' is-compact' : ''}`}
      data-rule={rule.id}
      data-vscode-context={context}
      draggable={armed && !editing}
      onPointerEnter={() => hover(true)}
      onPointerLeave={() => hover(false)}
      onFocusIn={() => hover(true)}
      onFocusOut={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) hover(false);
      }}
      onKeyDown={(e) => {
        if (editing) return;
        if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
          e.preventDefault();
          move(index + (e.key === 'ArrowUp' ? -1 : 1));
        } else if (e.key === 'F2') {
          e.preventDefault();
          setEditing(true);
        } else if (e.key === 'Delete' && (e.target as HTMLElement).classList.contains('rs-rpattern')) {
          e.preventDefault();
          store.post({ type: 'rule.remove', id: rule.id });
        }
      }}
      onDragStart={(e) => {
        e.dataTransfer?.setData('text/x-rs-rule', `${rule.list}:${rule.id}:${index}`);
        if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
        onDragState?.(rule.id);
      }}
      onDragEnd={() => {
        setArmed(false);
        onDragState?.(undefined);
      }}
      onDragOver={(e) => {
        if (!dragging || dragging === rule.id) return;
        e.preventDefault();
        const r = e.currentTarget.getBoundingClientRect();
        setDrop(e.clientY < r.top + r.height / 2 ? 'before' : 'after');
      }}
      onDragLeave={() => setDrop(undefined)}
      onDrop={(e) => {
        const data = e.dataTransfer?.getData('text/x-rs-rule') ?? '';
        const [list, id, from] = data.split(':');
        setDrop(undefined);
        if (list !== rule.list || !id || id === rule.id) return;
        e.preventDefault();
        const fromIndex = Number(from);
        const after = drop === 'after';
        // The host takes the final position in the list.
        const to = fromIndex < index ? (after ? index : index - 1) : after ? index + 1 : index;
        store.post({ type: 'rule.move', id, toIndex: Math.max(0, Math.min(count - 1, to)) });
      }}
    >
      <div class="rs-rule-main">
        {!compact && (
          <span
            class="rs-rgrip"
            aria-hidden="true"
            title="Drag to reorder (Alt+Up / Alt+Down)"
            onPointerDown={() => setArmed(true)}
            onPointerUp={() => setArmed(false)}
          >
            <Icon name="gripper" />
          </span>
        )}
        <Checkbox
          class="rs-rcheck"
          checked={rule.enabled}
          ariaLabel={`${rule.enabled ? 'Switch off' : 'Switch on'} ${rule.pattern}`}
          onChange={(enabled) => store.post({ type: 'rule.toggle', id: rule.id, enabled })}
        />
        {editing ? (
          <PatternEditor rule={rule} onDone={() => setEditing(false)} />
        ) : (
          <button
            type="button"
            class="rs-rpattern"
            aria-label={`${rule.pattern}. ${words.meta}. Press F2 or Enter to edit`}
            {...tip}
            onClick={() => setEditing(true)}
          >
            {rule.pattern}
          </button>
        )}
        {!editing && rule.list === 'level' && !compact && (
          <Select
            class="rs-rlevel"
            value={rule.level ?? 'compress'}
            options={LEVEL_OPTIONS}
            ariaLabel={`Detail level for ${rule.pattern}`}
            onChange={(v) => store.post({ type: 'rule.update', id: rule.id, level: v as FileLevel })}
          />
        )}
        {!editing && rule.list === 'level' && compact && (
          <span class="rs-tbadge" aria-hidden="true">
            {rule.level === 'treeOnly' ? 'T' : rule.level === 'full' ? 'F' : 'C'}
          </span>
        )}
        {!editing && (
          <span class={`rs-rfig is-${words.tone}`} aria-hidden="true">
            {words.tokens}
          </span>
        )}
        {!editing && (
          <span class="rs-rtools">
            {!compact && (
              <IconButton
                icon="filter"
                label={focused ? 'Show all files again' : 'Show only files this pattern matches'}
                active={focused}
                onClick={() => (focusedRule.value = focused ? undefined : rule.id)}
              />
            )}
            <IconButton
              icon="close"
              label={`Remove ${rule.pattern}`}
              onClick={() => store.post({ type: 'rule.remove', id: rule.id })}
            />
          </span>
        )}
      </div>
      {!editing && !compact && <p class={`rs-rmeta${words.empty ? ' is-empty' : ''}`}>{words.meta}</p>}
      {!editing && compact && words.empty && <p class="rs-rmeta is-empty">{words.meta}</p>}
      {!editing &&
        rule.hints.map((h) => (
          <HintLine
            key={h.code}
            hint={h}
            onFix={h.fix ? () => fixHint(h.code) : undefined}
            onDismiss={() => dismissHint(h.code)}
          />
        ))}
    </div>
  );
}
