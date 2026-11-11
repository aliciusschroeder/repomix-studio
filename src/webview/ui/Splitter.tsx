import { useRef } from 'preact/hooks';

export interface SplitterProps {
  /** Width of the pane the splitter resizes, in pixels. */
  value: number;
  min: number;
  max: number;
  /** `1` when dragging right grows the pane (pane on the left), `-1` when the pane is on the right. */
  direction: 1 | -1;
  /** Called while dragging and on every key press. */
  onChange: (value: number) => void;
  /** Called when a drag ends or after a key press: the moment to persist. */
  onCommit?: (value: number) => void;
  /** Double click restores this width. */
  defaultValue?: number;
  /** Accessible name, e.g. `Resize rules`. */
  label: string;
  /** Id of the pane it resizes. */
  controls?: string;
}

const STEP = 16;

/** A vertical sash between two columns: drag, arrow keys (Shift for bigger steps), Home/End, double click. */
export function Splitter({
  value,
  min,
  max,
  direction,
  onChange,
  onCommit,
  defaultValue,
  label,
  controls,
}: SplitterProps) {
  const drag = useRef<{ x: number; start: number; pointer: number } | null>(null);
  const clamp = (v: number) => Math.round(Math.max(min, Math.min(max, v)));
  const set = (v: number, commit: boolean) => {
    const next = clamp(v);
    onChange(next);
    if (commit) onCommit?.(next);
  };
  return (
    <div
      class="rs-splitter"
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-controls={controls}
      aria-valuenow={Math.round(value)}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture?.(e.pointerId);
        drag.current = { x: e.clientX, start: value, pointer: e.pointerId };
        document.body.classList.add('rs-resizing');
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d || d.pointer !== e.pointerId) return;
        set(d.start + (e.clientX - d.x) * direction, false);
      }}
      onPointerUp={(e) => {
        const d = drag.current;
        if (!d) return;
        drag.current = null;
        document.body.classList.remove('rs-resizing');
        set(d.start + (e.clientX - d.x) * direction, true);
      }}
      onPointerCancel={() => {
        drag.current = null;
        document.body.classList.remove('rs-resizing');
      }}
      onDblClick={() => {
        if (defaultValue !== undefined) set(defaultValue, true);
      }}
      onKeyDown={(e) => {
        const step = e.shiftKey ? STEP * 4 : STEP;
        let next: number | undefined;
        if (e.key === 'ArrowLeft') next = value - step * direction;
        else if (e.key === 'ArrowRight') next = value + step * direction;
        else if (e.key === 'Home') next = min;
        else if (e.key === 'End') next = max;
        if (next === undefined) return;
        e.preventDefault();
        set(next, true);
      }}
    />
  );
}
