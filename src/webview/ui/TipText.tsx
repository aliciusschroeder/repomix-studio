import type { ComponentChildren } from 'preact';
import { type TipContent, useTip } from './Tooltip';

export interface TipTextProps {
  /** Without a tip the text renders as a plain span. */
  tip: TipContent | undefined;
  children: ComponentChildren;
  class?: string;
  ariaLabel?: string;
}

/**
 * Plain text that explains itself in a tooltip. It is a button only so keyboard users can reach the
 * tooltip; it does nothing when pressed.
 */
export function TipText({ tip, children, class: cls, ariaLabel }: TipTextProps) {
  const props = useTip(tip);
  if (tip === undefined) return <span class={cls}>{children}</span>;
  return (
    <button type="button" class={`rs-tiptext${cls ? ` ${cls}` : ''}`} aria-label={ariaLabel} {...props}>
      {children}
    </button>
  );
}
