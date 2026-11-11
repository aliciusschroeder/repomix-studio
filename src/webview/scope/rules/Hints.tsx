import type { PatternHint } from '../../../shared/model';
import { LinkButton } from '../../ui/Button';
import { Icon } from '../../ui/Icon';

const ICON = { info: 'info', warning: 'warning', error: 'error' } as const;

/** One pattern hint with its one-click fix. */
export function HintLine({ hint, onFix }: { hint: PatternHint; onFix?: () => void }) {
  return (
    <p class={`rs-hint is-${hint.severity}`} data-hint={hint.code}>
      <Icon name={ICON[hint.severity]} />
      <span class="rs-hint-text">
        {hint.message}
        {hint.fix && onFix && (
          <>
            {' '}
            <LinkButton class="rs-hint-fix" onClick={onFix}>
              {hint.fix.label}
            </LinkButton>
          </>
        )}
      </span>
    </p>
  );
}
