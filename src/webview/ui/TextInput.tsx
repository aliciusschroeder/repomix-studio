import type { Ref, TargetedKeyboardEvent } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';

/** Keeps a local draft while the user types and follows outside changes when the field is not being edited. */
export function useDraft(value: string): [string, (v: string) => void, boolean, () => void] {
  const [draft, setDraft] = useState(value);
  const [dirty, setDirty] = useState(false);
  useEffect(() => {
    if (!dirty) setDraft(value);
  }, [value, dirty]);
  const update = (v: string) => {
    setDraft(v);
    setDirty(true);
  };
  const reset = () => {
    setDraft(value);
    setDirty(false);
  };
  return [draft, update, dirty, reset];
}

export interface TextInputProps {
  value: string;
  /** Called on Enter and on blur when the text changed. */
  onCommit: (value: string) => void;
  /** Called on every keystroke (for live validation or suggestions). */
  onDraft?: (value: string) => void;
  placeholder?: string;
  /** Editor font, for paths and patterns. */
  mono?: boolean;
  id?: string;
  ariaLabel?: string;
  ariaDescribedBy?: string;
  invalid?: boolean;
  inputMode?: 'text' | 'numeric' | 'decimal';
  class?: string;
  inputRef?: Ref<HTMLInputElement>;
  /** Extra key handling (runs first; call preventDefault to skip the default Enter/Escape behaviour). */
  onKeyDown?: (e: TargetedKeyboardEvent<HTMLInputElement>) => void;
  onBlur?: () => void;
}

export function TextInput(props: TextInputProps) {
  const [draft, setDraft, dirty, reset] = useDraft(props.value);
  const commit = (text: string) => {
    reset();
    if (text !== props.value) props.onCommit(text);
  };
  return (
    <input
      ref={props.inputRef}
      id={props.id}
      type="text"
      spellcheck={false}
      autocomplete="off"
      class={`rs-input${props.mono ? ' is-mono' : ''}${props.invalid ? ' is-invalid' : ''}${props.class ? ` ${props.class}` : ''}`}
      value={draft}
      placeholder={props.placeholder}
      aria-label={props.ariaLabel}
      aria-describedby={props.ariaDescribedBy}
      aria-invalid={props.invalid || undefined}
      inputMode={props.inputMode}
      onInput={(e) => {
        setDraft(e.currentTarget.value);
        props.onDraft?.(e.currentTarget.value);
      }}
      onKeyDown={(e) => {
        props.onKeyDown?.(e);
        if (e.defaultPrevented) return;
        if (e.key === 'Enter') {
          e.preventDefault();
          commit(e.currentTarget.value);
        } else if (e.key === 'Escape' && dirty) {
          e.preventDefault();
          e.stopPropagation();
          reset();
          props.onDraft?.(props.value);
        }
      }}
      onBlur={(e) => {
        if (dirty) commit(e.currentTarget.value);
        props.onBlur?.();
      }}
    />
  );
}

export interface TextAreaProps {
  value: string;
  onCommit: (value: string) => void;
  placeholder?: string;
  id?: string;
  ariaLabel?: string;
  ariaDescribedBy?: string;
  /** Visible lines before the field starts to scroll. */
  maxRows?: number;
}

/** Grows with its content; commits on blur (and on Ctrl/Cmd+Enter). Escape reverts. */
export function TextArea({
  value,
  onCommit,
  placeholder,
  id,
  ariaLabel,
  ariaDescribedBy,
  maxRows = 12,
}: TextAreaProps) {
  const [draft, setDraft, dirty, reset] = useDraft(value);
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    const line = Number.parseFloat(getComputedStyle(el).lineHeight) || 18;
    const max = line * maxRows + 8;
    el.style.height = `${Math.min(el.scrollHeight + 2, max)}px`;
  }, [draft, maxRows]);
  const commit = (text: string) => {
    reset();
    if (text !== value) onCommit(text);
  };
  return (
    <textarea
      ref={ref}
      id={id}
      rows={1}
      spellcheck={false}
      class="rs-textarea"
      value={draft}
      placeholder={placeholder}
      aria-label={ariaLabel}
      aria-describedby={ariaDescribedBy}
      onInput={(e) => setDraft(e.currentTarget.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          commit(e.currentTarget.value);
        } else if (e.key === 'Escape' && dirty) {
          e.preventDefault();
          e.stopPropagation();
          reset();
        }
      }}
      onBlur={(e) => {
        if (dirty) commit(e.currentTarget.value);
      }}
    />
  );
}
