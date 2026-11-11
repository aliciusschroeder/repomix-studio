import type { ComponentChildren } from 'preact';
import { Icon } from './Icon';
import { closeTip, openTip, tipState, useTip } from './Tooltip';

export interface InfoFact {
  label: string;
  value: ComponentChildren;
  /** Render the value in the editor font (keys, flags). */
  code?: boolean;
}

export interface InfoTipProps {
  /** What the tip is about, used for the button's accessible name. */
  subject: string;
  help: ComponentChildren;
  facts?: InfoFact[];
  docs?: string;
  class?: string;
}

export function InfoTipBody({ help, facts, docs }: Pick<InfoTipProps, 'help' | 'facts' | 'docs'>) {
  return (
    <div class="rs-info">
      <p class="rs-info-help">{help}</p>
      {facts && facts.length > 0 && (
        <dl class="rs-info-facts">
          {facts.map((f) => (
            <div class="rs-info-fact" key={f.label}>
              <dt>{f.label}</dt>
              <dd>{f.code ? <code>{f.value}</code> : f.value}</dd>
            </div>
          ))}
        </dl>
      )}
      {docs && (
        <a class="rs-info-docs" href={docs}>
          Documentation
        </a>
      )}
    </div>
  );
}

/**
 * The small info icon at the end of a row. Hover or focus shows the help; click or Enter pins it so the
 * documentation link can be reached (Tab moves into the tip, Escape returns).
 */
export function InfoTip({ subject, help, facts, docs, class: cls }: InfoTipProps) {
  const body = () => <InfoTipBody help={help} facts={facts} docs={docs} />;
  const tip = useTip(body, { interactive: true });
  const pin = (anchor: HTMLElement, focusInside: boolean) => {
    const s = tipState.peek();
    if (s?.anchor === anchor && s.pinned) {
      closeTip(anchor);
      return;
    }
    openTip(anchor, body, { delay: 0, interactive: true, pinned: true, focusInside: focusInside && !!docs });
  };
  return (
    <button
      type="button"
      class={`rs-infotip${cls ? ` ${cls}` : ''}`}
      aria-label={`About ${subject}`}
      {...tip}
      onClick={(e) => pin(e.currentTarget, e.detail === 0)}
    >
      <Icon name="info" />
    </button>
  );
}
