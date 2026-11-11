import type { ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useRef } from 'preact/hooks';

export type PopoverAnchor = HTMLElement | { x: number; y: number } | undefined;

export interface PopoverProps {
  /** Element or point to open at; without one the popover opens near the top centre. */
  anchor?: PopoverAnchor;
  onClose: () => void;
  ariaLabelledBy?: string;
  ariaLabel?: string;
  children: ComponentChildren;
  class?: string;
  /** Element that gets focus back on close; defaults to whatever had focus when the popover opened. */
  returnFocus?: HTMLElement | null;
}

const MARGIN = 6;
const FOCUSABLE =
  'button:not(:disabled), [href], input:not(:disabled), select, textarea, [tabindex]:not([tabindex="-1"])';

/**
 * A small non-modal dialog anchored to a row or a point. Focus moves into it, Tab stays inside, Escape or a
 * click outside closes it, and focus returns to where it came from.
 */
export function Popover({
  anchor,
  onClose,
  ariaLabelledBy,
  ariaLabel,
  children,
  class: cls,
  returnFocus,
}: PopoverProps) {
  const ref = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useLayoutEffect(() => {
    opener.current = returnFocus ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    const el = ref.current;
    if (!el) return;
    const vw = document.documentElement.clientWidth;
    const vh = window.innerHeight;
    el.style.maxWidth = `${Math.max(200, Math.min(440, vw - 2 * MARGIN))}px`;
    el.style.maxHeight = `${Math.max(120, vh - 2 * MARGIN)}px`;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    let x: number;
    let top: number;
    let bottom: number;
    if (anchor instanceof HTMLElement) {
      const r = anchor.getBoundingClientRect();
      x = r.left;
      top = r.top;
      bottom = r.bottom;
    } else if (anchor) {
      x = anchor.x;
      top = anchor.y;
      bottom = anchor.y;
    } else {
      x = (vw - w) / 2;
      top = 40;
      bottom = 40;
    }
    let y = bottom + 4;
    if (y + h > vh - MARGIN && top - 4 - h >= MARGIN) y = top - 4 - h;
    y = Math.max(MARGIN, Math.min(y, vh - h - MARGIN));
    const left = Math.max(MARGIN, Math.min(x, vw - w - MARGIN));
    el.style.left = `${Math.round(left)}px`;
    el.style.top = `${Math.round(y)}px`;
    const first = el.querySelector<HTMLElement>('[data-autofocus]') ?? el.querySelector<HTMLElement>(FOCUSABLE);
    (first ?? el).focus();
    return () => {
      const back = opener.current;
      // Rows of a virtual list may have been replaced; only refocus elements that are still on the page.
      if (back?.isConnected) back.focus();
    };
  }, [anchor, returnFocus]);

  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      if (ref.current?.contains(e.target as Node)) return;
      closeRef.current();
    };
    const onBlur = () => closeRef.current();
    document.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('blur', onBlur);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('blur', onBlur);
    };
  }, []);

  return (
    <div
      ref={ref}
      role="dialog"
      aria-labelledby={ariaLabelledBy}
      aria-label={ariaLabel}
      tabIndex={-1}
      class={`rs-popover${cls ? ` ${cls}` : ''}`}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          closeRef.current();
          return;
        }
        if (e.key !== 'Tab') return;
        const items = [...(ref.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])];
        if (items.length === 0) return;
        const firstItem = items[0] as HTMLElement;
        const lastItem = items[items.length - 1] as HTMLElement;
        if (e.shiftKey && document.activeElement === firstItem) {
          e.preventDefault();
          lastItem.focus();
        } else if (!e.shiftKey && document.activeElement === lastItem) {
          e.preventDefault();
          firstItem.focus();
        }
      }}
    >
      {children}
    </div>
  );
}
