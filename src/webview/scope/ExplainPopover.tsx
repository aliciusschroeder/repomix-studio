// "Why is this in or out?": the reasons for one entry in plain words, with the changes the host offers.
import { useSignalEffect } from '@preact/signals';
import { useId } from 'preact/hooks';
import {
  type ExplainResult,
  R_CUSTOM,
  R_DEFAULT,
  R_DOTIGNORE,
  R_GIT_EXCLUDE,
  R_GITIGNORE,
  R_INCLUDE_MISS,
  R_OUTPUT_FILE,
  R_REPOMIXIGNORE,
  R_SPECIAL,
  R_SYMLINK,
  type ReasonDetail,
  type ScopeAction,
} from '../../shared/model';
import { useStore } from '../state/context';
import type { Store } from '../state/store';
import { IconButton } from '../ui/Button';
import { Icon } from '../ui/Icon';
import { Popover } from '../ui/Popover';
import { explainRequest, focusedRule } from './contracts';
import { skipSentence } from './files/reasons';

/** Asks the host why an entry is in or out and shows the answer. */
export async function explainPath(store: Store, path: string, anchor?: { x: number; y: number }): Promise<void> {
  const result = await store.explain(path);
  explainRequest.value = { result, anchor };
}

const IGNORE_FILE_BITS = R_GITIGNORE | R_DOTIGNORE | R_REPOMIXIGNORE | R_GIT_EXCLUDE;

const FILE_LABEL: Record<number, string> = {
  [R_GITIGNORE]: '.gitignore',
  [R_DOTIGNORE]: '.ignore',
  [R_REPOMIXIGNORE]: '.repomixignore',
  [R_GIT_EXCLUDE]: '.git/info/exclude',
};

interface ReasonLine {
  key: string;
  icon: string;
  text: string;
  pattern?: string;
  via?: string;
  onClick?: () => void;
  actionLabel?: string;
}

function reasonLines(store: Store, result: ExplainResult, close: () => void): ReasonLine[] {
  const lines: ReasonLine[] = [];
  const seen = new Set<string>();
  const add = (line: ReasonLine) => {
    if (seen.has(line.key)) return;
    seen.add(line.key);
    lines.push(line);
  };
  for (const r of result.reasons) {
    const key = `${r.flag}|${r.ruleId ?? ''}|${r.file ?? ''}|${r.line ?? ''}|${r.pattern ?? ''}`;
    add(lineFor(store, r, key, close));
  }
  return lines;
}

function lineFor(store: Store, r: ReasonDetail, key: string, close: () => void): ReasonLine {
  const via = r.via ? r.via : undefined;
  if (r.flag === R_CUSTOM) {
    const ruleId = r.ruleId;
    return {
      key,
      icon: 'circle-slash',
      text: 'Ignore pattern',
      pattern: r.pattern,
      via,
      actionLabel: 'Show rule',
      onClick: ruleId
        ? () => {
            focusedRule.value = ruleId;
            close();
          }
        : undefined,
    };
  }
  if (r.flag & IGNORE_FILE_BITS) {
    const bit = r.flag & IGNORE_FILE_BITS;
    const file = r.file ?? FILE_LABEL[bit] ?? '';
    const where = r.line ? `${file}, line ${r.line}` : file;
    return {
      key,
      icon: 'file',
      text: where,
      pattern: r.pattern,
      via,
      actionLabel: 'Open',
      onClick: file
        ? () => {
            store.post({
              type: 'open',
              target: { what: 'ignoreFile', path: file, ...(r.line ? { line: r.line } : {}) },
            });
            close();
          }
        : undefined,
    };
  }
  switch (r.flag) {
    case R_DEFAULT:
      return { key, icon: 'library', text: 'Default pattern', pattern: r.pattern, via };
    case R_INCLUDE_MISS:
      return { key, icon: 'filter', text: 'No include pattern matches' };
    case R_SYMLINK:
      return { key, icon: 'file-symlink-file', text: 'Symbolic link. Repomix never follows or packs links.' };
    case R_SPECIAL:
      return { key, icon: 'question', text: 'Not a regular file. Repomix packs only files.' };
    case R_OUTPUT_FILE:
      return { key, icon: 'package', text: "Repomix's own output file. It is never packed." };
    default:
      return r.pattern
        ? { key, icon: 'pass', text: 'Included by', pattern: r.pattern }
        : { key, icon: 'info', text: 'In scope' };
  }
}

function ActionButton({ action, first, onRun }: { action: ScopeAction; first: boolean; onRun: () => void }) {
  const detail = action.detail;
  const code = !!detail && !/\s/.test(detail.trim());
  return (
    <button
      type="button"
      class={`rs-explain-action${action.primary ? ' is-primary' : ''}`}
      data-action={action.id}
      data-autofocus={first || undefined}
      onClick={onRun}
    >
      <span class="rs-explain-action-label">{action.label}</span>
      {detail && (
        <span class={`rs-explain-action-detail${code ? ' rs-mono' : ''}`}>
          {detail.split('\n').map((line, k) => (
            <span key={k}>{line}</span>
          ))}
        </span>
      )}
    </button>
  );
}

export function ExplainBody({ result, onClose }: { result: ExplainResult; onClose: () => void }) {
  const store = useStore();
  const titleId = useId();
  const lines = reasonLines(store, result, onClose);
  const includedBy = result.included
    ? result.includedBy.filter((p) => !lines.some((l) => l.text === 'Included by' && l.pattern === p))
    : [];
  const skipped = result.included ? skipSentence(result.tokenState) : undefined;
  const actions = [...result.actions].sort((a, b) => Number(!!b.primary) - Number(!!a.primary));
  const slash = result.path.lastIndexOf('/');
  return (
    <div class="rs-explain">
      <div class="rs-explain-head">
        <Icon name={result.isDir ? 'folder' : 'file'} class="rs-explain-kind" />
        <div class="rs-explain-title" id={titleId}>
          <span class="rs-explain-name rs-mono">{result.path.slice(slash + 1) || result.path}</span>
          {slash > 0 && <span class="rs-explain-folder rs-mono">{result.path.slice(0, slash)}</span>}
        </div>
        <IconButton icon="close" label="Close" onClick={onClose} />
      </div>
      <p class={`rs-explain-state ${result.included ? 'is-in' : 'is-out'}`}>
        <Icon name={result.included ? 'pass' : 'circle-slash'} />
        {result.included ? 'In scope' : 'Out of scope'}
      </p>
      {(lines.length > 0 || includedBy.length > 0 || skipped) && (
        <ul class="rs-explain-reasons">
          {lines.map((l) => (
            <li key={l.key} class="rs-explain-reason">
              <Icon name={l.icon} />
              <span class="rs-explain-reason-text">
                <span>{l.text}</span>
                {l.pattern && <code class="rs-explain-pattern">{l.pattern}</code>}
                {l.via && (
                  <span class="rs-explain-via">
                    through the folder <code>{l.via}</code>
                  </span>
                )}
              </span>
              {l.onClick && (
                <button type="button" class="rs-link rs-explain-reason-link" onClick={l.onClick}>
                  {l.actionLabel}
                </button>
              )}
            </li>
          ))}
          {includedBy.map((p) => (
            <li key={`inc|${p}`} class="rs-explain-reason">
              <Icon name="pass" />
              <span class="rs-explain-reason-text">
                <span>Include pattern</span>
                <code class="rs-explain-pattern">{p}</code>
              </span>
            </li>
          ))}
          {skipped && (
            <li class="rs-explain-reason is-note">
              <Icon name="info" />
              <span class="rs-explain-reason-text">
                <span>{skipped}</span>
              </span>
            </li>
          )}
        </ul>
      )}
      {actions.length > 0 && (
        <div class="rs-explain-actions">
          {actions.map((a, k) => (
            <ActionButton
              key={a.id}
              action={a}
              first={k === 0}
              onRun={() => {
                store.post({ type: 'action', path: result.path, actionId: a.id });
                onClose();
              }}
            />
          ))}
        </div>
      )}
      {actions.length === 0 && !result.included && (
        <p class="rs-explain-none">Repomix never packs this, so there is nothing to change.</p>
      )}
    </div>
  );
}

/** Renders the explanation in `explainRequest`. Mount once per view. */
export function ExplainLayer() {
  const store = useStore();
  useSignalEffect(() => {
    const late = store.lateExplain.value;
    if (!late) return;
    store.lateExplain.value = undefined;
    explainRequest.value = { result: late };
  });
  const request = explainRequest.value;
  if (!request) return null;
  const close = () => {
    explainRequest.value = undefined;
  };
  return (
    <Popover
      anchor={request.anchor}
      onClose={close}
      ariaLabel={`Why ${request.result.path} is in or out of scope`}
      class="rs-explain-pop"
    >
      <ExplainBody result={request.result} onClose={close} />
    </Popover>
  );
}
