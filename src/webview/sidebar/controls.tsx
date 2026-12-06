// One control per `ControlKind`. Every control commits through `onCommit(value)`; `undefined` resets.
import { useMemo, useRef, useState } from 'preact/hooks';
import { BUDGET_PRESETS, type SettingDef } from '../../shared/catalog';
import { defaultAt, getAt } from '../../shared/configOps';
import { formatCompact, formatCount } from '../../shared/format';
import { type FileProcessor, KIND_FILE, type RepomixConfig, type UniverseData } from '../../shared/model';
import { IconButton, LinkButton } from '../ui/Button';
import { Icon } from '../ui/Icon';
import { BytesInput, NumberInput } from '../ui/NumberInput';
import { Segmented } from '../ui/Segmented';
import { Select } from '../ui/Select';
import { TextArea, TextInput } from '../ui/TextInput';

export interface ControlProps {
  def: SettingDef;
  config: RepomixConfig;
  /** Commits a new value for `def.path`; `undefined` removes the key (Repomix's default applies). */
  onCommit: (value: unknown) => void;
  /** Id of the visible label, for `aria-labelledby`. */
  labelId: string;
  /** Id for the focusable element so the label can point at it. */
  inputId: string;
  universe?: UniverseData;
}

/** A setting value as text: primitives and arrays as String() shows them, objects as JSON, not "[object Object]". */
export function str(v: unknown): string {
  if (typeof v === 'string') return v;
  if (v === undefined || v === null) return '';
  if (typeof v === 'number' || typeof v === 'boolean' || typeof v === 'bigint') return String(v);
  if (Array.isArray(v)) return v.map(str).join(',');
  return JSON.stringify(v) ?? '';
}
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

export function SegmentedControl({ def, config, onCommit, labelId, inputId }: ControlProps) {
  const value = str(getAt(config, def.path) ?? defaultAt(def.path, config));
  return (
    <Segmented
      id={inputId}
      value={value}
      options={def.options ?? []}
      ariaLabelledBy={labelId}
      onChange={(v) => onCommit(v)}
    />
  );
}

export function SelectControl({ def, config, onCommit, inputId }: ControlProps) {
  const value = str(getAt(config, def.path) ?? defaultAt(def.path, config));
  return <Select id={inputId} value={value} options={def.options ?? []} onChange={(v) => onCommit(v)} />;
}

const isPathLike = (def: SettingDef) => /path/i.test(def.path);

export function TextControl({ def, config, onCommit, inputId }: ControlProps) {
  return (
    <TextInput
      id={inputId}
      value={str(getAt(config, def.path))}
      placeholder={def.placeholder?.(config)}
      mono={isPathLike(def)}
      onCommit={(v) => onCommit(v.trim() === '' ? undefined : v)}
    />
  );
}

export function MultilineControl({ def, config, onCommit, inputId }: ControlProps) {
  return (
    <TextArea
      id={inputId}
      value={str(getAt(config, def.path))}
      placeholder={def.placeholder?.(config) ?? 'Not set'}
      onCommit={(v) => onCommit(v.trim() === '' ? undefined : v)}
    />
  );
}

export function NumberControl({ def, config, onCommit, inputId }: ControlProps) {
  const fallback = num(defaultAt(def.path, config));
  return (
    <NumberInput
      id={inputId}
      value={num(getAt(config, def.path))}
      min={def.min}
      max={def.max}
      unit={def.unit}
      placeholder={fallback !== undefined ? formatCount(fallback) : undefined}
      onCommit={(v) => onCommit(v)}
    />
  );
}

export function BytesControl({ def, config, onCommit, inputId }: ControlProps) {
  return (
    <BytesInput
      id={inputId}
      value={num(getAt(config, def.path))}
      placeholderBytes={num(defaultAt(def.path, config))}
      min={def.min}
      onCommit={(v) => onCommit(v)}
    />
  );
}

// ── Path with suggestions ─────────────────────────────────────────────────────────────────

const lowerCache = new WeakMap<UniverseData, string[]>();

/** Up to `n` file paths for what was typed: path prefix first, then name prefix, then anywhere. */
export function suggestPaths(universe: UniverseData | undefined, query: string, n = 8): string[] {
  const q = query.trim().toLowerCase();
  if (!universe || q === '') return [];
  let lower = lowerCache.get(universe);
  if (!lower) {
    lower = universe.paths.map((p) => p.toLowerCase());
    lowerCache.set(universe, lower);
  }
  const prefix: number[] = [];
  const name: number[] = [];
  const anywhere: number[] = [];
  const kinds = universe.kinds;
  for (let i = 0; i < lower.length && prefix.length < n; i++) {
    if (kinds[i] !== KIND_FILE) continue;
    const p = lower[i] as string;
    const at = p.indexOf(q);
    if (at < 0) continue;
    if (at === 0) prefix.push(i);
    else if (p[at - 1] === '/' && name.length < n) name.push(i);
    else if (anywhere.length < n) anywhere.push(i);
  }
  return [...prefix, ...name, ...anywhere].slice(0, n).map((i) => universe.paths[i] as string);
}

export function PathControl({ def, config, onCommit, inputId, universe }: ControlProps) {
  const value = str(getAt(config, def.path));
  const [draft, setDraft] = useState<string | undefined>(undefined);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const input = useRef<HTMLInputElement>(null);
  const text = draft ?? value;
  const suggestions = useMemo(
    () => (open && draft !== undefined ? suggestPaths(universe, draft).filter((p) => p !== draft) : []),
    [open, draft, universe],
  );
  const listId = `${inputId}-list`;
  const commit = (v: string) => {
    setDraft(undefined);
    setOpen(false);
    setActive(-1);
    if (v !== value) onCommit(v.trim() === '' ? undefined : v.trim());
  };
  const showList = open && suggestions.length > 0;
  return (
    <div class="rs-combo">
      <input
        ref={input}
        id={inputId}
        type="text"
        spellcheck={false}
        autocomplete="off"
        class="rs-input is-mono"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={showList}
        aria-controls={listId}
        aria-activedescendant={showList && active >= 0 ? `${listId}-${active}` : undefined}
        value={text}
        placeholder={def.placeholder?.(config)}
        onInput={(e) => {
          setDraft(e.currentTarget.value);
          setOpen(true);
          setActive(-1);
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            if (!showList) {
              setOpen(true);
              if (draft === undefined) setDraft(text);
              return;
            }
            e.preventDefault();
            const step = e.key === 'ArrowDown' ? 1 : -1;
            // -1 is the text field itself, so arrowing past either end returns to what was typed.
            setActive((a) => {
              const next = a + step;
              if (next >= suggestions.length) return -1;
              if (next < -1) return suggestions.length - 1;
              return next;
            });
          } else if (e.key === 'Enter') {
            e.preventDefault();
            commit(showList && active >= 0 ? (suggestions[active] as string) : e.currentTarget.value);
          } else if (e.key === 'Escape') {
            if (showList) {
              e.preventDefault();
              e.stopPropagation();
              setOpen(false);
            } else if (draft !== undefined) {
              e.preventDefault();
              e.stopPropagation();
              setDraft(undefined);
            }
          }
        }}
        onBlur={(e) => {
          if (draft !== undefined) commit(e.currentTarget.value);
          else setOpen(false);
        }}
      />
      {showList && (
        <ul id={listId} role="listbox" class="rs-combo-list" aria-label="Matching files">
          {suggestions.map((p, i) => (
            <li
              key={p}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === active}
              class={`rs-combo-option${i === active ? ' is-active' : ''}`}
              title={p}
              onPointerDown={(e) => e.preventDefault()}
              onClick={() => commit(p)}
            >
              <Icon name="file" />
              <span class="rs-combo-text">{p}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ── Budget ────────────────────────────────────────────────────────────────────────────────

export function BudgetControl({ def, config, onCommit, inputId }: ControlProps) {
  const value = num(getAt(config, def.path));
  return (
    <div class="rs-budget">
      <NumberInput
        id={inputId}
        value={value}
        grouped
        min={def.min ?? 1}
        placeholder="No budget"
        onCommit={(v) => onCommit(v)}
      />
      <div class="rs-chips" role="group" aria-label="Budget presets">
        {BUDGET_PRESETS.map((p) => (
          <button
            type="button"
            key={p}
            class={`rs-chip${value === p ? ' is-selected' : ''}`}
            aria-pressed={value === p}
            aria-label={`${formatCount(p)} tokens`}
            onClick={() => onCommit(p)}
          >
            {formatCompact(p)}
          </button>
        ))}
        {value !== undefined && (
          <LinkButton class="rs-chips-clear" onClick={() => onCommit(undefined)}>
            Clear
          </LinkButton>
        )}
      </div>
    </div>
  );
}

// ── Token tree ────────────────────────────────────────────────────────────────────────────

export type TokenTreeMode = 'off' | 'on' | 'min';

export function tokenTreeMode(value: unknown): { mode: TokenTreeMode; min?: number } {
  if (value === true) return { mode: 'on' };
  if (typeof value === 'number' && value > 0) return { mode: 'min', min: value };
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) return { mode: 'min', min: Number(value) };
  if (typeof value === 'string' && value.trim() !== '') return { mode: 'on' };
  return { mode: 'off' };
}

const TREE_OPTIONS = [
  { value: 'off', label: 'Off' },
  { value: 'on', label: 'On', help: 'Every file and folder with its token count.' },
  { value: 'min', label: 'Minimum', help: 'Hide entries below a number of tokens.' },
];

export const DEFAULT_TREE_MIN = 100;

export function TokenTreeControl({ def, config, onCommit, labelId, inputId }: ControlProps) {
  const current = tokenTreeMode(getAt(config, def.path));
  return (
    <div class="rs-stack">
      <Segmented
        id={inputId}
        value={current.mode}
        options={TREE_OPTIONS}
        ariaLabelledBy={labelId}
        onChange={(m) => {
          if (m === 'off') onCommit(false);
          else if (m === 'on') onCommit(true);
          else onCommit(current.min ?? DEFAULT_TREE_MIN);
        }}
      />
      {current.mode === 'min' && (
        <NumberInput
          value={current.min}
          min={1}
          unit="tokens"
          ariaLabel="Minimum tokens"
          onCommit={(v) => onCommit(v ?? true)}
        />
      )}
    </div>
  );
}

// ── File processors ───────────────────────────────────────────────────────────────────────

const ON_ERROR = [
  { value: 'fail', label: 'Stop the pack' },
  { value: 'skip', label: 'Skip the file' },
];

function ProcessorFields({
  value,
  onChange,
  index,
  onRemove,
}: {
  value: FileProcessor;
  onChange: (next: FileProcessor) => void;
  index: number;
  onRemove: () => void;
}) {
  const n = index + 1;
  return (
    <div class="rs-processor" role="group" aria-label={`Processor ${n}`}>
      <div class="rs-processor-row">
        <TextInput
          mono
          value={value.pattern}
          placeholder="**/*.ipynb"
          ariaLabel={`Processor ${n} pattern`}
          onCommit={(pattern) => onChange({ ...value, pattern })}
        />
        <IconButton icon="trash" label={`Remove processor ${n}`} onClick={onRemove} />
      </div>
      <TextInput
        mono
        value={value.command}
        placeholder="jupyter nbconvert --to script --stdout {file}"
        ariaLabel={`Processor ${n} command`}
        onCommit={(command) => onChange({ ...value, command })}
      />
      <div class="rs-processor-row">
        <NumberInput
          class="rs-processor-timeout"
          value={value.timeout}
          min={1}
          unit="ms"
          placeholder="Timeout"
          ariaLabel={`Processor ${n} timeout in milliseconds`}
          onCommit={(timeout) => {
            const next = { ...value };
            if (timeout === undefined) delete next.timeout;
            else next.timeout = timeout;
            onChange(next);
          }}
        />
        <Select
          value={value.onError ?? 'fail'}
          options={ON_ERROR}
          ariaLabel={`Processor ${n}: when the command fails`}
          onChange={(v) => onChange({ ...value, onError: v as 'fail' | 'skip' })}
        />
      </div>
    </div>
  );
}

export function ProcessorsControl({ def, config, onCommit }: ControlProps) {
  const raw = getAt(config, def.path);
  const list: FileProcessor[] = Array.isArray(raw) ? (raw as FileProcessor[]) : [];
  const [draft, setDraft] = useState<FileProcessor | undefined>(undefined);
  const commitList = (next: FileProcessor[]) => onCommit(next.length === 0 ? undefined : next);
  return (
    <div class="rs-processors">
      {list.length === 0 && !draft && <div class="rs-muted">No processors. Files are packed as they are.</div>}
      {list.map((p, i) => (
        <ProcessorFields
          key={i}
          index={i}
          value={p}
          onChange={(next) => commitList(list.map((x, k) => (k === i ? next : x)))}
          onRemove={() => commitList(list.filter((_, k) => k !== i))}
        />
      ))}
      {draft && (
        <ProcessorFields
          index={list.length}
          value={draft}
          onChange={(next) => {
            if (next.pattern.trim() && next.command.trim()) {
              setDraft(undefined);
              commitList([...list, next]);
            } else {
              setDraft(next);
            }
          }}
          onRemove={() => setDraft(undefined)}
        />
      )}
      {draft ? (
        <div class="rs-muted">Enter a pattern and a command to add it.</div>
      ) : (
        <LinkButton class="rs-add" onClick={() => setDraft({ pattern: '', command: '' })}>
          <Icon name="add" />
          Add processor
        </LinkButton>
      )}
    </div>
  );
}
