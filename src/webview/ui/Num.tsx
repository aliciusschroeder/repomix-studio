import { useLayoutEffect, useRef } from 'preact/hooks';

export interface NumProps {
  value: number;
  format: (n: number) => string;
  /** Count to a new value in 150 ms. The first render never animates. */
  animate?: boolean;
  class?: string;
}

const DURATION = 150;

/** A tabular number that counts to its new value when it changes (and only then). */
export function Num({ value, format, animate = false, class: cls }: NumProps) {
  const ref = useRef<HTMLSpanElement>(null);
  const shown = useRef(value);
  const frame = useRef(0);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    cancelAnimationFrame(frame.current);
    const from = shown.current;
    if (!animate || from === value || typeof requestAnimationFrame === 'undefined') {
      shown.current = value;
      el.textContent = format(value);
      return;
    }
    const start = performance.now();
    const tick = (t: number) => {
      // A frame timestamp can predate `start`; clamping keeps the eased value between the two numbers.
      const p = Math.max(0, Math.min(1, (t - start) / DURATION));
      const eased = 1 - (1 - p) ** 3;
      const current = p >= 1 ? value : from + (value - from) * eased;
      shown.current = current;
      el.textContent = format(current);
      if (p < 1) frame.current = requestAnimationFrame(tick);
    };
    frame.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame.current);
  }, [value, animate, format]);

  return (
    // The text is written by the effect, so Preact never fights the animation over the text node.
    <span ref={ref} class={`rs-num${cls ? ` ${cls}` : ''}`} />
  );
}
