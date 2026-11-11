import { Icon } from './Icon';

export interface SelectOption {
  value: string;
  label: string;
}

export interface SelectProps {
  value: string;
  options: readonly SelectOption[];
  onChange: (value: string) => void;
  id?: string;
  ariaLabel?: string;
  disabled?: boolean;
  class?: string;
}

/** A native select (keyboard and screen-reader behaviour for free) drawn like VS Code's dropdown. */
export function Select({ value, options, onChange, id, ariaLabel, disabled, class: cls }: SelectProps) {
  const known = options.some((o) => o.value === value);
  return (
    <span class={`rs-select-wrap${cls ? ` ${cls}` : ''}`}>
      <select
        id={id}
        class="rs-select"
        value={value}
        aria-label={ariaLabel}
        disabled={disabled}
        onChange={(e) => onChange(e.currentTarget.value)}
      >
        {!known && <option value={value}>{value}</option>}
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      <Icon name="chevron-down" class="rs-select-chevron" />
    </span>
  );
}
