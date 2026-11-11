// Scope actions (DESIGN §5.3): what the user can do about one file or folder, derived from the engine's
// explanation. Pure: actions are described as edits that the controller applies in one undoable step.
import { DEFAULT_IGNORE_PATTERNS } from '../shared/defaultIgnore';
import type { ExplainRaw } from '../shared/engineProtocol';
import {
  EXCLUDE_MASK,
  type FileLevel,
  R_CUSTOM,
  R_DEFAULT,
  R_DOTIGNORE,
  R_GIT_EXCLUDE,
  R_GITIGNORE,
  R_INCLUDE_MISS,
  R_REPOMIXIGNORE,
  type ReasonDetail,
  type ScopeAction,
  type SourceId,
} from '../shared/model';
import {
  extensionOf,
  extensionPattern,
  ignorePatternFor,
  includeNeedsEscaping,
  includePatternFor,
  levelPatternFor,
  nameAnywherePattern,
  repomixignoreLineFor,
} from '../shared/patterns';
import type { ConfigOp } from './configEdit';
import type { Translate } from './l10n';
import type { IgnoreFileEdit } from './repomixignore';
import type { RuleMemory, RuleOp } from './rules';

/** One step of a change. The controller applies all steps of a plan as one undoable change. */
export type StudioEdit =
  | { kind: 'rule'; op: RuleOp }
  | { kind: 'config'; ops: ConfigOp[] }
  /** `file` is root-relative, e.g. `.repomixignore` or `packages/a/.repomixignore`. */
  | { kind: 'ignoreFile'; file: string; edits: IgnoreFileEdit[] }
  | { kind: 'open'; file: string; line?: number };

export interface ActionPlan {
  /** What the change does, for Undo and toasts. */
  label: string;
  edits: StudioEdit[];
}

export interface ScopeContext {
  /** Remembered rule lines (reconciled with the effective config). */
  rules: RuleMemory;
  excludeTarget: 'customPatterns' | 'repomixignore';
  t: Translate;
}

interface Candidate {
  action: ScopeAction;
  plan: ActionPlan;
  /** A narrow fix changes this entry (and nothing broader); only such fixes may be primary. */
  narrow?: boolean;
}

export const ROOT_IGNORE_FILE = '.repomixignore';

const SOURCE_KEY: Partial<Record<SourceId, string>> = {
  gitignore: 'ignore.useGitignore',
  dotignore: 'ignore.useDotIgnore',
  defaults: 'ignore.useDefaultPatterns',
};

export const sourceConfigKey = (id: SourceId): string | undefined => SOURCE_KEY[id];

export const isIncluded = (raw: ExplainRaw): boolean => (raw.flags & EXCLUDE_MASK) === 0;

const baseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

const parentFolders = (path: string): string[] => {
  const parts = path.split('/');
  return parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join('/'));
};

/**
 * `.repomixignore` lines that bring an entry back. When an ancestor folder is ignored, gitignore semantics
 * require re-including every folder on the way down and ignoring its other contents again.
 */
export function reincludeLines(path: string, isDir: boolean, via?: string): string[] {
  const lines: string[] = [];
  if (via && via !== path && path.startsWith(`${via}/`)) {
    for (const folder of parentFolders(path).filter((f) => f === via || f.startsWith(`${via}/`))) {
      lines.push(repomixignoreLineFor(folder, true, true), `${repomixignoreLineFor(folder, true)}*`);
    }
  }
  lines.push(repomixignoreLineFor(path, isDir, true));
  return lines;
}

/** True when an ignore-file line names exactly this entry (relative to the folder of the ignore file). */
const lineNamesEntry = (reason: ReasonDetail, path: string): boolean => {
  if (!reason.file || reason.pattern === undefined || reason.via) return false;
  const folder = reason.file.includes('/') ? reason.file.slice(0, reason.file.lastIndexOf('/') + 1) : '';
  if (folder.startsWith('../') || !path.startsWith(folder)) return false;
  const relative = path.slice(folder.length);
  const body = reason.pattern.trim().replace(/^\//, '').replace(/\/$/, '');
  return body === relative;
};

const blockersOf = (raw: ExplainRaw): ReasonDetail[] => {
  const seen = new Set<string>();
  return raw.reasons.filter((reason) => {
    if ((reason.flag & EXCLUDE_MASK) === 0) return false;
    const key = `${reason.flag}|${reason.ruleId ?? ''}|${reason.file ?? ''}|${reason.line ?? ''}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

const levelCandidates = (raw: ExplainRaw, t: Translate): Candidate[] => {
  const pattern = levelPatternFor(raw.path, raw.isDir);
  const make = (id: string, label: string, level: FileLevel): Candidate => ({
    action: { id, label, detail: pattern },
    plan: {
      label: t('{0}: {1}', label, raw.path),
      edits: [{ kind: 'rule', op: { op: 'add', list: 'level', pattern, level, index: 0 } }],
    },
  });
  return [
    make('level.treeOnly', t('List in tree only'), 'treeOnly'),
    make('level.compress', t('Compress'), 'compress'),
  ];
};

function excludeCandidates(raw: ExplainRaw, ctx: ScopeContext): Candidate[] {
  const { t } = ctx;
  const out: Candidate[] = [];
  const ownInclude = includePatternFor(raw.path, raw.isDir);
  const includeRule = ctx.rules.include.find((r) => r.enabled && r.pattern === ownInclude);
  const otherIncludes = raw.includedBy.filter((p) => p !== ownInclude);
  if (includeRule && otherIncludes.length === 0) {
    out.push({
      action: { id: `include.remove:${includeRule.id}`, label: t('Remove include pattern'), detail: ownInclude },
      plan: {
        label: t('Remove "{0}"', ownInclude),
        edits: [{ kind: 'rule', op: { op: 'remove', id: includeRule.id } }],
      },
      narrow: true,
    });
  }

  const ignorePattern = ignorePatternFor(raw.path, raw.isDir);
  const switchedOff = ctx.rules.ignore.find((r) => !r.enabled && r.pattern === ignorePattern);
  const custom: Candidate = {
    action: { id: 'exclude.custom', label: t('Add ignore pattern'), detail: ignorePattern },
    plan: {
      label: t('Exclude {0}', raw.path),
      edits: [
        {
          kind: 'rule',
          op: switchedOff
            ? { op: 'toggle', id: switchedOff.id, enabled: true }
            : { op: 'add', list: 'ignore', pattern: ignorePattern },
        },
      ],
    },
    narrow: true,
  };
  const line = repomixignoreLineFor(raw.path, raw.isDir);
  const ignoreFile: Candidate = {
    action: { id: 'exclude.repomixignore', label: t('Add to .repomixignore'), detail: line },
    plan: {
      label: t('Exclude {0}', raw.path),
      edits: [{ kind: 'ignoreFile', file: ROOT_IGNORE_FILE, edits: [{ kind: 'append', lines: [line] }] }],
    },
    narrow: true,
  };
  out.push(...(ctx.excludeTarget === 'repomixignore' ? [ignoreFile, custom] : [custom, ignoreFile]));

  if (!raw.isDir) {
    const extension = extensionOf(raw.path);
    if (extension) {
      const pattern = extensionPattern(extension);
      out.push({
        action: { id: 'exclude.extension', label: t('Ignore every *.{0} file', extension), detail: pattern },
        plan: { label: t('Add "{0}"', pattern), edits: [{ kind: 'rule', op: { op: 'add', list: 'ignore', pattern } }] },
      });
    }
  }
  const namePattern = nameAnywherePattern(baseName(raw.path));
  out.push({
    action: { id: 'exclude.name', label: t('Ignore this name in every folder'), detail: namePattern },
    plan: {
      label: t('Add "{0}"', namePattern),
      edits: [{ kind: 'rule', op: { op: 'add', list: 'ignore', pattern: namePattern } }],
    },
  });
  out.push(...levelCandidates(raw, t));
  return out;
}

const sourceOff = (id: SourceId, label: string): Candidate => ({
  action: { id: `source.off:${id}`, label },
  plan: { label, edits: [{ kind: 'config', ops: [{ op: 'set', path: SOURCE_KEY[id] as string, value: false }] }] },
});

function includeCandidates(raw: ExplainRaw, ctx: ScopeContext): Candidate[] {
  const { t } = ctx;
  const out: Candidate[] = [];
  const seen = new Set<string>();
  const push = (candidate: Candidate) => {
    if (seen.has(candidate.action.id)) return;
    seen.add(candidate.action.id);
    out.push(candidate);
  };

  for (const reason of blockersOf(raw)) {
    switch (reason.flag) {
      case R_CUSTOM: {
        const rule = ctx.rules.ignore.find((r) => r.id === reason.ruleId);
        if (!rule) break;
        if (!reason.via && rule.pattern === ignorePatternFor(raw.path, raw.isDir)) {
          push({
            action: { id: `custom.remove:${rule.id}`, label: t('Remove ignore pattern'), detail: rule.pattern },
            plan: {
              label: t('Remove "{0}"', rule.pattern),
              edits: [{ kind: 'rule', op: { op: 'remove', id: rule.id } }],
            },
            narrow: true,
          });
        } else {
          const others = raw.siblings[rule.id] ?? 0;
          push({
            action: {
              id: `custom.off:${rule.id}`,
              label: t('Switch off "{0}"', rule.pattern),
              ...(others > 0
                ? {
                    detail:
                      others === 1 ? t('Also brings back 1 other file') : t('Also brings back {0} other files', others),
                  }
                : {}),
            },
            plan: {
              label: t('Switch off "{0}"', rule.pattern),
              edits: [{ kind: 'rule', op: { op: 'toggle', id: rule.id, enabled: false } }],
            },
          });
        }
        break;
      }
      case R_INCLUDE_MISS: {
        if (includeNeedsEscaping(raw.path)) break;
        const pattern = includePatternFor(raw.path, raw.isDir);
        const switchedOff = ctx.rules.include.find((r) => !r.enabled && r.pattern === pattern);
        push({
          action: { id: 'include.add', label: t('Add include pattern'), detail: pattern },
          plan: {
            label: t('Include {0}', raw.path),
            edits: [
              {
                kind: 'rule',
                op: switchedOff
                  ? { op: 'toggle', id: switchedOff.id, enabled: true }
                  : { op: 'add', list: 'include', pattern },
              },
            ],
          },
          narrow: true,
        });
        break;
      }
      case R_GITIGNORE:
      case R_DOTIGNORE: {
        const vias = blockersOf(raw)
          .filter((r) => r.flag === R_GITIGNORE || r.flag === R_DOTIGNORE)
          .map((r) => r.via)
          .filter((v): v is string => !!v)
          .sort((a, b) => a.length - b.length);
        const lines = reincludeLines(raw.path, raw.isDir, vias[0]);
        push({
          action: { id: 'reinclude', label: t('Re-include in .repomixignore'), detail: lines.join('\n') },
          plan: {
            label: t('Include {0}', raw.path),
            edits: [{ kind: 'ignoreFile', file: ROOT_IGNORE_FILE, edits: [{ kind: 'append', lines }] }],
          },
          narrow: true,
        });
        push(
          reason.flag === R_GITIGNORE
            ? sourceOff('gitignore', t('Switch off .gitignore rules'))
            : sourceOff('dotignore', t('Switch off .ignore rules')),
        );
        break;
      }
      case R_GIT_EXCLUDE:
        push(sourceOff('gitignore', t('Switch off .gitignore rules')));
        push({
          action: { id: 'open:.git/info/exclude', label: t('Open .git/info/exclude') },
          plan: { label: '', edits: [{ kind: 'open', file: '.git/info/exclude', line: reason.line }] },
        });
        break;
      case R_REPOMIXIGNORE: {
        const file = reason.file ?? ROOT_IGNORE_FILE;
        if (lineNamesEntry(reason, raw.path) && reason.pattern !== undefined) {
          push({
            action: { id: `rxi.remove:${file}:${reason.line ?? 0}`, label: t('Remove line'), detail: reason.pattern },
            plan: {
              label: t('Include {0}', raw.path),
              edits: [
                { kind: 'ignoreFile', file, edits: [{ kind: 'remove', line: reason.line, text: reason.pattern }] },
              ],
            },
            narrow: true,
          });
        } else {
          push({
            action: {
              id: `open:${file}`,
              label: t('Open {0}', baseName(file)),
              ...(reason.pattern ? { detail: reason.pattern } : {}),
            },
            plan: { label: '', edits: [{ kind: 'open', file, line: reason.line }] },
          });
        }
        break;
      }
      case R_DEFAULT: {
        push(sourceOff('defaults', t('Switch off default patterns')));
        const keep = DEFAULT_IGNORE_PATTERNS.filter(
          (p) => p !== reason.pattern && !ctx.rules.ignore.some((r) => r.enabled && r.pattern === p),
        );
        push({
          action: {
            id: 'defaults.customize',
            label: t('Customize default patterns'),
            detail: t('Switches them off and copies the other {0} into the ignore list', keep.length),
          },
          plan: {
            label: t('Customize default patterns'),
            edits: [
              { kind: 'config', ops: [{ op: 'set', path: 'ignore.useDefaultPatterns', value: false }] },
              ...keep.map((pattern): StudioEdit => ({ kind: 'rule', op: { op: 'add', list: 'ignore', pattern } })),
            ],
          },
        });
        break;
      }
      default:
        // Symbolic links, special files and the output file: Repomix never packs them, so there is nothing to offer.
        break;
    }
  }
  return out;
}

function candidates(raw: ExplainRaw, ctx: ScopeContext): Candidate[] {
  if (!raw.found) return [];
  if (isIncluded(raw)) {
    const list = excludeCandidates(raw, ctx);
    const first = list[0];
    if (first) first.action.primary = true;
    return list;
  }
  const list = includeCandidates(raw, ctx);
  const blockers = blockersOf(raw);
  if (blockers.length === 1) {
    const narrow = list.find((c) => c.narrow);
    if (narrow) narrow.action.primary = true;
  }
  return list;
}

export const buildScopeActions = (raw: ExplainRaw, ctx: ScopeContext): ScopeAction[] =>
  candidates(raw, ctx).map((c) => c.action);

export const planScopeAction = (raw: ExplainRaw, actionId: string, ctx: ScopeContext): ActionPlan | undefined =>
  candidates(raw, ctx).find((c) => c.action.id === actionId)?.plan;

/** The action a tree tick applies directly, when there is exactly one obvious change. */
export const primaryAction = (
  raw: ExplainRaw,
  ctx: ScopeContext,
): { action: ScopeAction; plan: ActionPlan } | undefined => candidates(raw, ctx).find((c) => c.action.primary);

/**
 * Edits that give one path a detail level: the rule for exactly this path is updated (and switched on), or a
 * new rule goes first, since the first matching pattern wins. Nothing when the path already has that level.
 */
export function levelEdits(
  rules: RuleMemory,
  path: string,
  isDir: boolean,
  level: FileLevel,
  currentLevel: FileLevel | undefined,
): StudioEdit[] {
  const pattern = levelPatternFor(path, isDir);
  const existing = rules.level.find((r) => r.pattern === pattern);
  if (!existing) {
    return currentLevel === level ? [] : [{ kind: 'rule', op: { op: 'add', list: 'level', pattern, level, index: 0 } }];
  }
  const edits: StudioEdit[] = [];
  if (existing.level !== level) edits.push({ kind: 'rule', op: { op: 'update', id: existing.id, level } });
  if (!existing.enabled) edits.push({ kind: 'rule', op: { op: 'toggle', id: existing.id, enabled: true } });
  return edits;
}
