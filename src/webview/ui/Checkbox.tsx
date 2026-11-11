import type { ComponentChildren } from 'preact';
import { Icon } from './Icon';

export interface CheckboxProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  children?: ComponentChildren;
  disabled?: boolean;
  id?: string;
  /** Accessible name when there is no visible label. */
  ariaLabel?: string;
  class?: string;
}

/** A native checkbox drawn like VS Code's: the input stays in the tree for keyboard and screen readers. */
export function Checkbox({ checked, onChange, children, disabled, id, ariaLabel, class: cls }: CheckboxProps) {
  return (
    <label class={`rs-check${disabled ? ' is-disabled' : ''}${cls ? ` ${cls}` : ''}`}>
      <input
        id={id}
        type="checkbox"
        class="rs-check-input"
        checked={checked}
        disabled={disabled}
        aria-label={ariaLabel}
        onChange={(e) => onChange(e.currentTarget.checked)}
      />
      <span class="rs-check-box" aria-hidden="true">
        {checked && <Icon name="check" />}
      </span>
      {children !== undefined && <span class="rs-check-label">{children}</span>}
    </label>
  );
}
