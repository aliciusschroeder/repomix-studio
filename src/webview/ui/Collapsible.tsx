import type { ComponentChildren } from 'preact';
import { useId } from 'preact/hooks';
import { Icon } from './Icon';

export interface CollapsibleProps {
  open: boolean;
  onToggle: (open: boolean) => void;
  /** Header content after the chevron. */
  header: ComponentChildren;
  /** Content right of the header button (outside it, so it may hold its own controls). */
  aside?: ComponentChildren;
  children?: ComponentChildren;
  class?: string;
  headerClass?: string;
  id?: string;
}

/** A header button with `aria-expanded` that shows or hides its body. No animation: folding is instant. */
export function Collapsible({
  open,
  onToggle,
  header,
  aside,
  children,
  class: cls,
  headerClass,
  id,
}: CollapsibleProps) {
  const bodyId = useId();
  return (
    <div id={id} class={`rs-collapsible${open ? ' is-open' : ''}${cls ? ` ${cls}` : ''}`}>
      <div class={`rs-collapsible-head${headerClass ? ` ${headerClass}` : ''}`}>
        <button
          type="button"
          class="rs-collapsible-button"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={() => onToggle(!open)}
        >
          <Icon name={open ? 'chevron-down' : 'chevron-right'} class="rs-chevron" />
          {header}
        </button>
        {aside}
      </div>
      <div id={bodyId} class="rs-collapsible-body" hidden={!open}>
        {open && children}
      </div>
    </div>
  );
}
