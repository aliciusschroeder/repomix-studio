// One floating tooltip layer for the whole webview. Triggers spread the props from `useTip()`.
import { signal } from '@preact/signals';
import type { ComponentChildren, TargetedKeyboardEvent } from 'preact';
import { useEffect, useLayoutEffect, useRef } from 'preact/hooks';

export const TOOLTIP_ID = 'rs-tooltip';

export type TipContent = ComponentChildren | (() => ComponentChildren);

interface TipState {
  anchor: HTMLElement;
  content: TipContent;
  /** The pointer may move into the tooltip (it holds a link). */
  interactive: boolean;
  /** Opened by click or Enter: stays until Escape, a click outside, or focus leaving it. */
  pinned: boolean;
  /** Move focus into the tooltip once it renders (keyboard-pinned). */
  focusInside: boolean;
}

export const tipState = signal<TipState | null>(null);

const SHOW_DELAY = 450;
/** After a tooltip closed, the next one opens without delay for this long. */
const WARM_MS = 400;
const HIDE_GRACE = 150;
const GAP = 4;
const MARGIN = 4;

let showTimer: ReturnType<typeof setTimeout> | undefined;
let hideTimer: ReturnType<typeof setTimeout> | undefined;
let lastClosedAt = -Infinity;

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

export interface OpenOptions {
  delay?: number;
  interactive?: boolean;
  pinned?: boolean;
  focusInside?: boolean;
}

export function openTip(anchor: HTMLElement, content: TipContent, opts: OpenOptions = {}): void {
  clearTimeout(showTimer);
  clearTimeout(hideTimer);
  const warm = tipState.peek() !== null || now() - lastClosedAt < WARM_MS;
  const delay = opts.delay ?? (warm ? 0 : SHOW_DELAY);
  const show = () => {
    const prev = tipState.peek();
    if (prev && prev.anchor !== anchor) prev.anchor.removeAttribute('aria-describedby');
    anchor.setAttribute('aria-describedby', TOOLTIP_ID);
    tipState.value = {
      anchor,
      content,
      interactive: !!opts.interactive,
      pinned: !!opts.pinned,
      focusInside: !!opts.focusInside,
    };
  };
  if (delay <= 0) show();
  else showTimer = setTimeout(show, delay);
}

/** Closes the tooltip if it belongs to `anchor` (or any tooltip without an anchor). */
export function closeTip(anchor?: HTMLElement, grace = 0): void {
  clearTimeout(showTimer);
  clearTimeout(hideTimer);
  const current = tipState.peek();
  if (!current || (anchor && current.anchor !== anchor)) return;
  const close = () => {
    if (tipState.peek() !== current) return;
    current.anchor.removeAttribute('aria-describedby');
    tipState.value = null;
    lastClosedAt = now();
  };
  if (grace > 0) hideTimer = setTimeout(close, grace);
  else close();
}

const isOpenFor = (anchor: EventTarget | null) => tipState.peek()?.anchor === anchor;

const focusVisible = (el: Element): boolean => {
  try {
    return el.matches(':focus-visible');
  } catch {
    return true;
  }
};

export interface TipProps {
  onPointerEnter: (e: PointerEvent) => void;
  onPointerLeave: (e: PointerEvent) => void;
  onFocus: (e: FocusEvent) => void;
  onBlur: (e: FocusEvent) => void;
  onKeyDown: (e: KeyboardEvent) => void;
}

export interface UseTipOptions {
  interactive?: boolean;
  /** Called for key presses the tooltip does not handle. */
  onKeyDown?: (e: KeyboardEvent) => void;
}

/**
 * Props for an element that shows a tooltip on hover (after a short delay) and on keyboard focus,
 * and hides it on Escape, blur and pointer leave. `aria-describedby` is set while it is open.
 */
export function useTip(content: TipContent | undefined, opts: UseTipOptions = {}): TipProps {
  const ref = useRef({ content, opts });
  ref.current = { content, opts };
  return {
    onPointerEnter: (e) => {
      const c = ref.current.content;
      if (e.pointerType === 'touch' || c === undefined || c === null || c === '') return;
      openTip(e.currentTarget as HTMLElement, c, { interactive: ref.current.opts.interactive });
    },
    onPointerLeave: (e) => {
      const state = tipState.peek();
      if (state?.pinned && state.anchor === e.currentTarget) return;
      closeTip(e.currentTarget as HTMLElement, ref.current.opts.interactive ? HIDE_GRACE : 0);
    },
    onFocus: (e) => {
      const c = ref.current.content;
      const el = e.currentTarget as HTMLElement;
      if (c === undefined || c === null || c === '' || !focusVisible(el)) return;
      openTip(el, c, { delay: 0, interactive: ref.current.opts.interactive });
    },
    onBlur: (e) => {
      const next = e.relatedTarget as Node | null;
      if (next && document.getElementById(TOOLTIP_ID)?.contains(next)) return;
      closeTip(e.currentTarget as HTMLElement);
    },
    onKeyDown: (e) => {
      if (e.key === 'Escape' && isOpenFor(e.currentTarget)) {
        e.stopPropagation();
        e.preventDefault();
        closeTip(e.currentTarget as HTMLElement);
        return;
      }
      ref.current.opts.onKeyDown?.(e);
    },
  };
}

/** Renders the open tooltip next to its anchor, kept inside the viewport. Mount once per webview. */
export function TooltipLayer() {
  const state = tipState.value;
  const layer = useRef<HTMLDivElement>(null);
  const focused = useRef<TipState | null>(null);

  useLayoutEffect(() => {
    const el = layer.current;
    if (!state || !el) return;
    const place = () => {
      if (!state.anchor.isConnected) {
        closeTip(state.anchor);
        return;
      }
      const r = state.anchor.getBoundingClientRect();
      const vw = document.documentElement.clientWidth;
      const vh = window.innerHeight;
      el.style.maxWidth = `${Math.max(120, Math.min(320, vw - 2 * MARGIN))}px`;
      const w = el.offsetWidth;
      const h = el.offsetHeight;
      let top = r.bottom + GAP;
      if (top + h > vh - MARGIN && r.top - GAP - h >= MARGIN) top = r.top - GAP - h;
      top = Math.max(MARGIN, Math.min(top, vh - h - MARGIN));
      const left = Math.max(MARGIN, Math.min(r.left + r.width / 2 - w / 2, vw - w - MARGIN));
      el.style.top = `${Math.round(top)}px`;
      el.style.left = `${Math.round(left)}px`;
    };
    place();
    if (state.focusInside && focused.current !== state) {
      focused.current = state;
      el.querySelector<HTMLElement>('a[href], button, [tabindex="0"]')?.focus();
    }
  });

  useEffect(() => {
    if (!state) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const wasInside = layer.current?.contains(document.activeElement);
      closeTip();
      if (wasInside || state.pinned) state.anchor.focus();
    };
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (layer.current?.contains(target) || state.anchor.contains(target)) return;
      closeTip();
    };
    const onScroll = () => closeTip();
    // A webview is an iframe: when the pointer or the focus leaves it for the rest of VS Code, the anchor does
    // not always get its own leave event, so a hover tip would stay open. Pinned tips stay until dismissed.
    const onLeaveView = () => {
      if (!state.pinned) closeTip();
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onPointerDown, true);
    document.documentElement.addEventListener('pointerleave', onLeaveView);
    window.addEventListener('blur', onLeaveView);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onScroll);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.documentElement.removeEventListener('pointerleave', onLeaveView);
      window.removeEventListener('blur', onLeaveView);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onScroll);
    };
  }, [state]);

  if (!state) return null;
  const content = typeof state.content === 'function' ? state.content() : state.content;
  const onKeyDown = (e: TargetedKeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Tab') {
      // The layer lives at the end of the page; send focus back to where it came from.
      e.preventDefault();
      closeTip();
      state.anchor.focus();
    }
  };
  return (
    <div
      id={TOOLTIP_ID}
      role="tooltip"
      ref={layer}
      class={`rs-tooltip${state.interactive ? ' is-interactive' : ''}`}
      onPointerEnter={() => clearTimeout(hideTimer)}
      onPointerLeave={() => {
        if (state.interactive && !state.pinned) closeTip(undefined, HIDE_GRACE);
      }}
      onFocusOut={(e) => {
        const next = e.relatedTarget as Node | null;
        if (next && (layer.current?.contains(next) || next === state.anchor)) return;
        closeTip();
      }}
      onKeyDown={onKeyDown}
    >
      {content}
    </div>
  );
}
