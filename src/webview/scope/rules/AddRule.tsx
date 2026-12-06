// The add field under each rule list: hints and the engine's preview while typing, Enter adds, a pasted list
// of lines adds one rule per line.
import { useEffect, useId, useRef, useState } from 'preact/hooks';
import type { FileLevel, PatternHint, RuleList, RuleSets } from '../../../shared/model';
import { lintPattern, splitPatternList, withoutHidden } from '../../../shared/patterns';
import { useStore } from '../../state/context';
import type { Store } from '../../state/store';
import { Select } from '../../ui/Select';
import { draftMatch } from './draft';
import { ruleFigures } from './figures';
import { HintLine } from './Hints';
import { previewSentence } from './words';

export const LEVEL_OPTIONS: { value: FileLevel; label: string }[] = [
  { value: 'compress', label: 'Compress' },
  { value: 'treeOnly', label: 'Tree only' },
  { value: 'full', label: 'Full' },
];

const PLACEHOLDER: Record<RuleList, string> = {
  include: 'Add include pattern, e.g. src/**',
  ignore: 'Add ignore pattern, e.g. **/*.log',
  level: 'Add pattern, e.g. **/*.test.ts',
};

const LABEL: Record<RuleList, string> = {
  include: 'Add include pattern',
  ignore: 'Add ignore pattern',
  level: 'Add detail level pattern',
};

export interface PreviewState {
  text: string;
  sets?: RuleSets;
  error?: string;
}

/** Debounced engine preview of a pattern; also lights up the matching rows in the tree. */
export function usePatternPreview(
  store: Store,
  list: RuleList,
  text: string,
  replaceId?: string,
): PreviewState | undefined {
  const [preview, setPreview] = useState<PreviewState | undefined>();
  useEffect(() => {
    const pattern = text.trim();
    if (!pattern) {
      setPreview(undefined);
      return;
    }
    let live = true;
    const timer = setTimeout(() => {
      void store.preview(list, pattern, replaceId).then((result) => {
        if (!live || !result) return;
        setPreview({ text: pattern, sets: result.sets, error: result.error });
        draftMatch.value = result.sets?.match;
      });
    }, 120);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [store, list, text, replaceId]);
  useEffect(
    () => () => {
      draftMatch.value = undefined;
    },
    [],
  );
  return preview && preview.text === text.trim() ? preview : undefined;
}

export function previewText(store: Store, list: RuleList, preview: PreviewState | undefined): string | undefined {
  if (!preview) return undefined;
  if (preview.error) return preview.error;
  if (!preview.sets) return undefined;
  const f = ruleFigures(
    preview.sets,
    store.universe.peek(),
    store.scope.peek(),
    store.tokens.peek(),
    false,
    list === 'level',
  );
  return previewSentence(f, list, store.state.peek()?.prefs.numberFormat ?? 'compact');
}

export function lintFor(store: Store, list: RuleList, text: string, exceptId?: string): PatternHint[] {
  const state = store.state.peek();
  if (!text.trim()) return [];
  const others = (state?.rules ?? []).filter((r) => r.list === list && r.id !== exceptId).map((r) => r.pattern);
  const hints = lintPattern(list, text, {
    others,
    useDefaultPatterns: store.config.peek().ignore?.useDefaultPatterns !== false,
  }).filter((h) => h.code !== 'empty');
  return withoutHidden(hints, state?.prefs.hiddenHints ?? []);
}

export function AddRule({ list, compact, onDone }: { list: RuleList; compact?: boolean; onDone?: () => void }) {
  const store = useStore();
  const [text, setText] = useState('');
  const [level, setLevel] = useState<FileLevel>('compress');
  const ref = useRef<HTMLInputElement>(null);
  const describe = useId();
  const preview = usePatternPreview(store, list, text);
  const hints = lintFor(store, list, text);
  const sentence = previewText(store, list, preview);

  const add = (patterns: string[]) => {
    for (const pattern of patterns)
      store.post({ type: 'rule.add', list, pattern, ...(list === 'level' ? { level } : {}) });
    setText('');
    draftMatch.value = undefined;
  };

  return (
    <div class={`rs-radd${compact ? ' is-compact' : ''}`}>
      <div class="rs-radd-row">
        <input
          ref={ref}
          type="text"
          class="rs-input is-mono rs-radd-input"
          value={text}
          placeholder={PLACEHOLDER[list]}
          aria-label={LABEL[list]}
          aria-describedby={text ? describe : undefined}
          spellcheck={false}
          autocomplete="off"
          data-list={list}
          onInput={(e) => setText(e.currentTarget.value)}
          onPaste={(e) => {
            const pasted = e.clipboardData?.getData('text') ?? '';
            if (!/[\r\n]/.test(pasted.trim())) return;
            e.preventDefault();
            add(splitPatternList(pasted));
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              const pattern = text.trim();
              if (pattern) add([pattern]);
            } else if (e.key === 'Escape') {
              if (text) {
                e.preventDefault();
                e.stopPropagation();
                setText('');
                draftMatch.value = undefined;
              } else onDone?.();
            }
          }}
          onBlur={() => {
            if (!text) onDone?.();
          }}
        />
        {list === 'level' && (
          <Select
            class="rs-radd-level"
            value={level}
            options={LEVEL_OPTIONS}
            ariaLabel="Detail level for the new pattern"
            onChange={(v) => setLevel(v as FileLevel)}
          />
        )}
      </div>
      {text.trim() !== '' && (
        <div id={describe} class="rs-radd-info" aria-live="polite">
          {sentence && <p class="rs-radd-preview">{sentence}</p>}
          {hints.map((h) => (
            <HintLine
              key={h.code}
              hint={h}
              onFix={
                h.fix?.pattern
                  ? () => {
                      setText(h.fix?.pattern ?? text);
                      ref.current?.focus();
                    }
                  : h.fix?.action === 'split'
                    ? () => add(splitPatternList(text))
                    : undefined
              }
            />
          ))}
        </div>
      )}
    </div>
  );
}
