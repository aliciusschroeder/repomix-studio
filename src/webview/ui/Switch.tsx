export interface SwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  disabled?: boolean;
}

export function Switch({ checked, onChange, label, disabled }: SwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      class={`rs-switch${checked ? ' is-on' : ''}`}
      onClick={() => onChange(!checked)}
    >
      <span class="rs-switch-thumb" aria-hidden="true" />
    </button>
  );
}
