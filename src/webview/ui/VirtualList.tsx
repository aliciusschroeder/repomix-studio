import type { ComponentChildren, HTMLAttributes, Ref } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';

export interface ScrollRequest {
  index: number;
  /** Changes with every request, so asking for the same row twice still scrolls. */
  seq: number;
  /** `center` puts the row in the middle (reveal); `nearest` scrolls as little as possible (keyboard). */
  align?: 'nearest' | 'center';
}

export interface VirtualListProps extends Omit<HTMLAttributes<HTMLDivElement>, 'ref' | 'children' | 'class'> {
  class?: string;
  count: number;
  rowHeight: number;
  renderRow: (index: number) => ComponentChildren;
  /** A row that is rendered even when it is scrolled out of view (the focused row keeps its DOM focus). */
  pinned?: number;
  scrollTo?: ScrollRequest;
  overscan?: number;
  listRef?: Ref<HTMLDivElement>;
}

/**
 * A scroll container that renders only the rows in view. Rows have a fixed height and are positioned
 * absolutely, so 40,000 rows cost as much as the 40 that are visible.
 */
export function VirtualList({
  count,
  rowHeight,
  renderRow,
  pinned,
  scrollTo,
  overscan = 8,
  listRef,
  class: cls,
  ...rest
}: VirtualListProps) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [view, setView] = useState({ top: 0, height: 600 });
  const lastSeq = useRef(-1);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setView({ top: el.scrollTop, height: el.clientHeight || 600 });
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !scrollTo || scrollTo.seq === lastSeq.current) return;
    lastSeq.current = scrollTo.seq;
    const top = scrollTo.index * rowHeight;
    const h = el.clientHeight;
    let next = el.scrollTop;
    if (scrollTo.align === 'center') next = top - Math.max(0, (h - rowHeight) / 2);
    else if (top < el.scrollTop) next = top;
    else if (top + rowHeight > el.scrollTop + h) next = top + rowHeight - h;
    next = Math.max(0, Math.min(next, count * rowHeight - h));
    if (next !== el.scrollTop) {
      el.scrollTop = next;
      setView({ top: el.scrollTop, height: h || 600 });
    }
  }, [scrollTo, rowHeight, count]);

  const first = Math.max(0, Math.floor(view.top / rowHeight) - overscan);
  const last = Math.min(count, Math.ceil((view.top + view.height) / rowHeight) + overscan);
  const items: ComponentChildren[] = [];
  if (pinned !== undefined && pinned >= 0 && pinned < count && (pinned < first || pinned >= last)) {
    items.push(
      <div key={`r${pinned}`} class="rs-vrow" role="none" style={{ top: `${pinned * rowHeight}px` }}>
        {renderRow(pinned)}
      </div>,
    );
  }
  for (let i = first; i < last; i++) {
    items.push(
      <div key={`r${i}`} class="rs-vrow" role="none" style={{ top: `${i * rowHeight}px` }}>
        {renderRow(i)}
      </div>,
    );
  }
  return (
    <div
      {...rest}
      ref={(el) => {
        ref.current = el;
        if (typeof listRef === 'function') listRef(el);
        else if (listRef) listRef.current = el;
      }}
      class={`rs-vlist${cls ? ` ${cls}` : ''}`}
      onScroll={(e) => {
        const el = e.currentTarget;
        setView({ top: el.scrollTop, height: el.clientHeight || 600 });
      }}
    >
      <div class="rs-vspace" role="none" style={{ height: `${count * rowHeight}px` }}>
        {items}
      </div>
    </div>
  );
}
