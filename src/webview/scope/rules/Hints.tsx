import type { PatternHint } from '../../../shared/model';
import { IconButton, LinkButton } from '../../ui/Button';
import { Icon } from '../../ui/Icon';

const ICON = { info: 'info', warning: 'warning', error: 'error' } as const;

/** One pattern hint with its one-click fix and, on a saved rule, a button that dismisses it for that rule. */
export function HintLine({
  hint,
  onFix,
  onDismiss,
}: {
  hint: PatternHint;
  onFix?: () => void;
  onDismiss?: () => void;
}) {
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
      {onDismiss && (
        <IconButton
          class="rs-hint-dismiss"
          icon="close"
          label="Dismiss this hint"
          tip="Dismiss this hint for this pattern. Repomix Studio: Show Dismissed Hints Again brings it back."
          onClick={onDismiss}
        />
      )}
    </p>
  );
}
