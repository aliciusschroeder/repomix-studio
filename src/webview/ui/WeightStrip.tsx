import { useRef, useState } from 'preact/hooks';
import { formatCount, formatPercent, plural } from '../../shared/format';
import { type BudgetUse, paletteColor, type StripSegment } from '../state/derive';
import { useTip } from './Tooltip';

export interface WeightStripProps {
  segments: readonly StripSegment[];
  /** Tokens in scope. */
  total: number;
  budget?: BudgetUse;
  animate?: boolean;
  /** Click on a segment: reveal that folder (path) or the whole scope (undefined). */
  onReveal?: (segment: StripSegment) => void;
  class?: string;
}

const segmentColor = (s: StripSegment) => (s.other ? 'var(--rs-strip-other)' : paletteColor(s.colorIndex));

function SegmentTip({ segment, total, budget }: { segment: StripSegment; total: number; budget?: BudgetUse }) {
  return (
    <div class="rs-strip-tip">
      <div class="rs-strip-tip-name">
        <span class="rs-strip-tip-swatch" style={{ background: segmentColor(segment) }} />
        <span class={segment.other || segment.path === '' ? '' : 'rs-mono'}>
          {segment.other ? `${segment.members} smaller folders and files` : segment.name}
        </span>
      </div>
      <div class="rs-strip-tip-figures">
        <span>{formatCount(segment.tokens)} tokens</span>
        <span>{formatPercent(segment.share)} of the scope</span>
        <span>{plural(segment.files, 'file', 'files')}</span>
        {budget && <span>{formatPercent(segment.tokens / budget.limit)} of the budget</span>}
      </div>
      {total > 0 && !segment.other && segment.path !== '' && (
        <div class="rs-strip-tip-hint">Click to show it in the scope editor</div>
      )}
    </div>
  );
}

function Segment({
  segment,
  total,
  budget,
  tabbable,
  onReveal,
  onFocusSelf,
}: {
  segment: StripSegment;
  total: number;
  budget?: BudgetUse;
  tabbable: boolean;
  onReveal?: (s: StripSegment) => void;
  onFocusSelf: () => void;
}) {
  const tip = useTip(() => <SegmentTip segment={segment} total={total} budget={budget} />);
  const label = `${segment.other ? `${segment.members} smaller folders and files` : segment.name}, ${formatCount(segment.tokens)} tokens, ${formatPercent(segment.share)}`;
  return (
    <button
      type="button"
      class="rs-seg"
      tabIndex={tabbable ? 0 : -1}
      aria-label={label}
      style={{ flexGrow: segment.tokens, '--rs-seg-color': segmentColor(segment) }}
      {...tip}
      onFocus={(e) => {
        onFocusSelf();
        tip.onFocus(e);
      }}
      onClick={() => onReveal?.(segment)}
    />
  );
}

/**
 * The weight bar: tokens in scope split by top-level folder. Against a budget the filled part is the share
 * of the budget; over budget the bar is full and an error cap shows the overflow.
 */
export function WeightStrip({ segments, total, budget, animate, onReveal, class: cls }: WeightStripProps) {
  const [focus, setFocus] = useState(0);
  const group = useRef<HTMLDivElement>(null);
  const active = Math.min(focus, Math.max(0, segments.length - 1));
  let fill = 1;
  let over = 0;
  if (budget) {
    if (budget.level === 'over') over = total > 0 ? budget.over / total : 0;
    else fill = Math.min(1, budget.ratio);
  }
  const onKeyDown = (e: KeyboardEvent) => {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    const jump = e.key === 'Home' ? 0 : e.key === 'End' ? segments.length - 1 : -1;
    if (step === 0 && jump < 0) return;
    e.preventDefault();
    const next = jump >= 0 ? jump : Math.max(0, Math.min(segments.length - 1, active + step));
    setFocus(next);
    group.current?.querySelectorAll<HTMLButtonElement>('.rs-seg')[next]?.focus();
  };
  const level = budget?.level ?? 'none';
  return (
    <div
      ref={group}
      class={`rs-strip is-${level}${animate ? ' is-animated' : ''}${cls ? ` ${cls}` : ''}`}
      role="group"
      aria-label="Tokens by top-level folder"
      onKeyDown={onKeyDown}
    >
      <div class="rs-strip-track">
        <div class="rs-strip-fill" style={{ width: `${(fill - over) * 100}%` }}>
          {segments.map((s, i) => (
            <Segment
              key={s.key}
              segment={s}
              total={total}
              budget={budget}
              tabbable={i === active}
              onReveal={onReveal}
              onFocusSelf={() => setFocus(i)}
            />
          ))}
        </div>
        {over > 0 && <div class="rs-strip-over" style={{ width: `${over * 100}%` }} />}
      </div>
    </div>
  );
}
