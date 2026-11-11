import { formatCount, formatDelta } from '../../shared/format';
import { useStore } from '../state/context';
import { IconButton, LinkButton } from './Button';
import { Icon } from './Icon';

const ICONS = { info: 'info', success: 'pass', warning: 'warning', error: 'error' } as const;

export function Toasts() {
  const store = useStore();
  const toasts = store.toasts.value;
  return (
    <div class="rs-toasts" role="status" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} class={`rs-toast is-${t.kind}`}>
          <Icon name={ICONS[t.kind]} class="rs-toast-icon" />
          <div class="rs-toast-text">
            <span>{t.message}</span>
            {t.delta && (
              <span class="rs-toast-delta">
                <span class={t.delta.files >= 0 ? 'rs-gain' : 'rs-loss'}>
                  {t.delta.files >= 0 ? '+' : '−'}
                  {formatCount(Math.abs(t.delta.files))} files
                </span>
                <span class={t.delta.tokens >= 0 ? 'rs-gain' : 'rs-loss'}>{formatDelta(t.delta.tokens)} tokens</span>
              </span>
            )}
          </div>
          {t.undo && <LinkButton onClick={() => store.undoToast(t.id)}>Undo</LinkButton>}
          <IconButton icon="close" label="Dismiss" onClick={() => store.dismissToast(t.id)} />
        </div>
      ))}
    </div>
  );
}
