import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { Icon } from './Icon';

export interface MenuItem {
  id: string;
  label: string;
  icon?: string;
  disabled?: boolean;
}

export interface MenuProps {
  /** Element the menu opens from; focus returns to it on close. */
  anchor: HTMLElement;
  items: readonly MenuItem[];
  onSelect: (id: string) => void;
  onClose: () => void;
  ariaLabel: string;
  id?: string;
}

/**
 * A popup menu (`role="menu"`): arrows and Home/End move, Enter and Space activate, Escape and Tab close,
 * typing a letter jumps to the next item that starts with it.
 */
export function Menu({ anchor, items, onSelect, onClose, ariaLabel, id }: MenuProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(() =>
    Math.max(
      0,
      items.findIndex((i) => !i.disabled),
    ),
  );

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = anchor.getBoundingClientRect();
    const vw = document.documentElement.clientWidth;
    const vh = window.innerHeight;
    el.style.minWidth = `${Math.round(Math.min(r.width, vw - 8))}px`;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    let top = r.bottom + 2;
    if (top + h > vh - 4 && r.top - 2 - h >= 4) top = r.top - 2 - h;
    const left = Math.max(4, Math.min(r.left, vw - w - 4));
    el.style.top = `${Math.round(top)}px`;
    el.style.left = `${Math.round(left)}px`;
  }, [anchor]);

  // Layout effect: the menu takes focus before the next key press can reach the button it opened from.
  useLayoutEffect(() => {
    ref.current?.querySelectorAll<HTMLElement>('[role="menuitem"]')[active]?.focus();
  }, [active]);

  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (ref.current?.contains(t) || anchor.contains(t)) return;
      onClose();
    };
    const onBlurWindow = () => onClose();
    document.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('blur', onBlurWindow);
    window.addEventListener('resize', onBlurWindow);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('blur', onBlurWindow);
      window.removeEventListener('resize', onBlurWindow);
    };
  }, [anchor, onClose]);

  const move = (from: number, step: number) => {
    for (let k = 1; k <= items.length; k++) {
      const i = (from + step * k + items.length * k) % items.length;
      if (!items[i]?.disabled) return i;
    }
    return from;
  };
  const close = (refocus: boolean) => {
    onClose();
    if (refocus) anchor.focus();
  };
  const choose = (i: number) => {
    const item = items[i];
    if (!item || item.disabled) return;
    close(true);
    onSelect(item.id);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    switch (e.key) {
      case 'ArrowDown':
        setActive((a) => move(a, 1));
        break;
      case 'ArrowUp':
        setActive((a) => move(a, -1));
        break;
      case 'Home':
        setActive(move(-1, 1));
        break;
      case 'End':
        setActive(move(items.length, -1));
        break;
      case 'Enter':
      case ' ':
        choose(active);
        break;
      case 'Escape':
        close(true);
        break;
      case 'Tab':
        close(true);
        break;
      default: {
        if (e.key.length === 1 && /\S/.test(e.key)) {
          const key = e.key.toLowerCase();
          for (let k = 1; k <= items.length; k++) {
            const i = (active + k) % items.length;
            const item = items[i];
            if (item && !item.disabled && item.label.toLowerCase().startsWith(key)) {
              setActive(i);
              break;
            }
          }
          break;
        }
        return;
      }
    }
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <div id={id} ref={ref} role="menu" aria-label={ariaLabel} class="rs-menu" onKeyDown={onKeyDown}>
      {items.map((item, i) => (
        <div
          key={item.id}
          role="menuitem"
          tabIndex={i === active ? 0 : -1}
          aria-disabled={item.disabled || undefined}
          class={`rs-menu-item${i === active ? ' is-active' : ''}`}
          onPointerMove={() => {
            if (!item.disabled && i !== active) setActive(i);
          }}
          onClick={() => choose(i)}
        >
          <span class="rs-menu-icon">{item.icon && <Icon name={item.icon} />}</span>
          <span class="rs-menu-label">{item.label}</span>
        </div>
      ))}
    </div>
  );
}
