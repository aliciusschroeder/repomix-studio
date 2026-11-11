import { useId, useState } from 'preact/hooks';
import { formatCount } from '../../shared/format';
import { Select } from './Select';
import { TextInput } from './TextInput';

/** Parses user input: digits with optional group separators, `k`/`m` suffixes (`128k`). */
export function parseNumberText(text: string): number | undefined {
  const t = text
    .trim()
    .toLowerCase()
    .replace(/[,_\s]/g, '');
  if (t === '') return undefined;
  const m = /^(\d+(?:\.\d+)?)([km]?)$/.exec(t);
  if (!m) return Number.NaN;
  const base = Number.parseFloat(m[1] as string);
  const factor = m[2] === 'k' ? 1e3 : m[2] === 'm' ? 1e6 : 1;
  return base * factor;
}

export interface NumberInputProps {
  value: number | undefined;
  /** `undefined` when the field was cleared. */
  onCommit: (value: number | undefined) => void;
  min?: number;
  max?: number;
  /** Show the value with group separators (token counts). */
  grouped?: boolean;
  placeholder?: string;
  id?: string;
  ariaLabel?: string;
  ariaDescribedBy?: string;
  /** Text right of the field, e.g. `ms`. */
  unit?: string;
  class?: string;
}

export function validateNumber(n: number | undefined, min?: number, max?: number): string | undefined {
  if (n === undefined) return undefined;
  if (!Number.isFinite(n) || !Number.isInteger(n)) return 'Enter a whole number.';
  if (min !== undefined && n < min) return `Enter ${formatCount(min)} or more.`;
  if (max !== undefined && n > max) return `Enter ${formatCount(max)} or less.`;
  return undefined;
}

export function NumberInput(props: NumberInputProps) {
  const errorId = useId();
  const [error, setError] = useState<string | undefined>();
  const text = props.value === undefined ? '' : props.grouped ? formatCount(props.value) : String(props.value);
  const describedBy = [error ? errorId : undefined, props.ariaDescribedBy].filter(Boolean).join(' ') || undefined;
  return (
    <div class={`rs-number${props.class ? ` ${props.class}` : ''}`}>
      <div class="rs-number-row">
        <TextInput
          id={props.id}
          value={text}
          inputMode="numeric"
          placeholder={props.placeholder}
          ariaLabel={props.ariaLabel}
          ariaDescribedBy={describedBy}
          invalid={!!error}
          onDraft={(t) => {
            if (error) setError(validateNumber(parseNumberText(t), props.min, props.max));
          }}
          onCommit={(t) => {
            const n = parseNumberText(t);
            const problem = validateNumber(n, props.min, props.max);
            setError(problem);
            if (!problem) props.onCommit(n);
          }}
        />
        {props.unit && <span class="rs-number-unit">{props.unit}</span>}
      </div>
      {error && (
        <div id={errorId} class="rs-field-error" role="alert">
          {error}
        </div>
      )}
    </div>
  );
}

const KB = 1024;
const MB = 1024 * 1024;
const UNITS = [
  { value: 'KB', label: 'KB' },
  { value: 'MB', label: 'MB' },
] as const;

/**
 * Picks the unit that shows a stored byte count most naturally. The text is rounded to two decimals, so
 * 50,000,000 bytes reads as 47.68 MB; the stored value only changes when the user edits the field.
 */
export function bytesToField(bytes: number | undefined): { text: string; unit: 'KB' | 'MB' } {
  if (bytes === undefined) return { text: '', unit: 'MB' };
  return bytes >= MB ? { text: trim(bytes / MB), unit: 'MB' } : { text: trim(bytes / KB), unit: 'KB' };
}

const trim = (n: number) => String(Math.round(n * 100) / 100);

export const fieldToBytes = (n: number, unit: 'KB' | 'MB'): number => Math.round(n * (unit === 'MB' ? MB : KB));

export interface BytesInputProps {
  value: number | undefined;
  onCommit: (bytes: number | undefined) => void;
  /** Shown in the empty field, in bytes. */
  placeholderBytes?: number;
  id?: string;
  ariaLabel?: string;
  ariaDescribedBy?: string;
  min?: number;
}

/** A number plus a KB/MB unit; stores bytes. */
export function BytesInput(props: BytesInputProps) {
  const field = bytesToField(props.value);
  const [unit, setUnit] = useState<'KB' | 'MB'>(field.unit);
  const [error, setError] = useState<string | undefined>();
  const errorId = useId();
  const shownUnit = props.value === undefined ? unit : field.unit;
  const text = props.value === undefined ? '' : field.text;
  // The placeholder shows the default in the unit the field is set to.
  const placeholder =
    props.placeholderBytes !== undefined ? trim(props.placeholderBytes / (shownUnit === 'MB' ? MB : KB)) : undefined;
  const commitText = (t: string, u: 'KB' | 'MB') => {
    // Leaving the field untouched must not replace an exact byte count with its rounded display value.
    if (props.value !== undefined && u === field.unit && t.trim() === field.text) return;
    const raw = t.trim() === '' ? undefined : Number(t.trim().replace(',', '.'));
    if (raw === undefined) {
      setError(undefined);
      props.onCommit(undefined);
      return;
    }
    if (!Number.isFinite(raw) || raw <= 0) {
      setError('Enter a size above 0.');
      return;
    }
    setError(undefined);
    props.onCommit(fieldToBytes(raw, u));
  };
  return (
    <div class="rs-number">
      <div class="rs-number-row">
        <TextInput
          id={props.id}
          value={text}
          inputMode="decimal"
          placeholder={placeholder}
          ariaLabel={props.ariaLabel}
          ariaDescribedBy={[error ? errorId : undefined, props.ariaDescribedBy].filter(Boolean).join(' ') || undefined}
          invalid={!!error}
          onCommit={(t) => commitText(t, shownUnit)}
        />
        <Select
          class="rs-unit-select"
          value={shownUnit}
          options={UNITS}
          ariaLabel="Unit"
          onChange={(u) => {
            const next = u as 'KB' | 'MB';
            setUnit(next);
            // Changing the unit keeps the number and changes the size, like typing it again.
            if (props.value !== undefined) commitText(field.text, next);
          }}
        />
      </div>
      {error && (
        <div id={errorId} class="rs-field-error" role="alert">
          {error}
        </div>
      )}
    </div>
  );
}
