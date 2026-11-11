import { useRef } from 'preact/hooks';
import { useTip } from './Tooltip';

export interface SegmentOption {
  value: string;
  label: string;
  help?: string;
}

export interface SegmentedProps {
  value: string;
  options: readonly SegmentOption[];
  onChange: (value: string) => void;
  ariaLabel?: string;
  ariaLabelledBy?: string;
  id?: string;
}

function Segment({
  option,
  selected,
  tabbable,
  onSelect,
}: {
  option: SegmentOption;
  selected: boolean;
  tabbable: boolean;
  onSelect: () => void;
}) {
  const tip = useTip(option.help);
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      tabIndex={tabbable ? 0 : -1}
      class={`rs-segment${selected ? ' is-selected' : ''}`}
      data-value={option.value}
      onClick={onSelect}
      {...tip}
    >
      {option.label}
    </button>
  );
}

/** A radio group drawn as joined buttons. Arrow keys move and select, like native radios. */
export function Segmented({ value, options, onChange, ariaLabel, ariaLabelledBy, id }: SegmentedProps) {
  const group = useRef<HTMLDivElement>(null);
  const current = Math.max(
    0,
    options.findIndex((o) => o.value === value),
  );
  const onKeyDown = (e: KeyboardEvent) => {
    const step =
      e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
    const jump = e.key === 'Home' ? 0 : e.key === 'End' ? options.length - 1 : -1;
    if (step === 0 && jump < 0) return;
    e.preventDefault();
    const next = jump >= 0 ? jump : (current + step + options.length) % options.length;
    const option = options[next];
    if (!option) return;
    onChange(option.value);
    group.current?.querySelectorAll<HTMLButtonElement>('[role="radio"]')[next]?.focus();
  };
  return (
    <div
      id={id}
      ref={group}
      role="radiogroup"
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
      class="rs-segmented"
      onKeyDown={onKeyDown}
    >
      {options.map((o, i) => (
        <Segment
          key={o.value}
          option={o}
          selected={i === current && o.value === value}
          tabbable={i === current}
          onSelect={() => onChange(o.value)}
        />
      ))}
    </div>
  );
}
