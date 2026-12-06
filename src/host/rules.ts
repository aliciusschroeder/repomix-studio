// Scope rules (DESIGN §5.2). The config holds only the enabled lines of each list; the panel also shows lines the
// user switched off. `RuleMemory` is the display order of every line with a stable id, and this module keeps it
// in line with the config and turns rule operations into config operations. Pure: no `vscode` import.
import { effectiveAt, getAt } from '../shared/configOps';
import type { EngineRule } from '../shared/engineProtocol';
import type { FileLevel, OutputPattern, PatternHint, RepomixConfig, Rule, RuleList } from '../shared/model';
import { lintPattern, splitPatternList } from '../shared/patterns';
import type { ConfigOp } from './configEdit';
import type { Translate } from './l10n';
import type { IgnoreFileEdit } from './repomixignore';

export interface RuleEntry {
  id: string;
  pattern: string;
  enabled: boolean;
  level?: FileLevel;
}

export interface RuleMemory {
  include: RuleEntry[];
  ignore: RuleEntry[];
  level: RuleEntry[];
  nextId: number;
}

export const RULE_LISTS: readonly RuleList[] = ['include', 'ignore', 'level'];

/** Config key behind each list. */
export const LIST_PATH: Record<RuleList, string> = {
  include: 'include',
  ignore: 'ignore.customPatterns',
  level: 'output.patterns',
};

export const emptyMemory = (): RuleMemory => ({ include: [], ignore: [], level: [], nextId: 1 });

/** A valid line of a config list, with its real index in the config array. */
interface ConfigItem {
  index: number;
  pattern: string;
  level?: FileLevel;
}

export const levelOf = (entry: OutputPattern): FileLevel =>
  entry.directoryStructureOnly ? 'treeOnly' : entry.compress ? 'compress' : 'full';

export const levelValue = (pattern: string, level: FileLevel): OutputPattern =>
  level === 'treeOnly'
    ? { pattern, directoryStructureOnly: true }
    : level === 'compress'
      ? { pattern, compress: true }
      : { pattern };

/** Lines of a list as the config has them. Entries of the wrong type are skipped but keep their index. */
function configItems(config: RepomixConfig, list: RuleList): ConfigItem[] {
  const raw = getAt(config, LIST_PATH[list]);
  if (!Array.isArray(raw)) return [];
  const items: ConfigItem[] = [];
  raw.forEach((value: unknown, index) => {
    if (list === 'level') {
      const entry = value as OutputPattern | null;
      if (entry && typeof entry === 'object' && typeof entry.pattern === 'string') {
        items.push({ index, pattern: entry.pattern, level: levelOf(entry) });
      }
    } else if (typeof value === 'string') {
      items.push({ index, pattern: value });
    }
  });
  return items;
}

const configLength = (config: RepomixConfig, list: RuleList): number => {
  const raw = getAt(config, LIST_PATH[list]);
  return Array.isArray(raw) ? raw.length : 0;
};

const keyOf = (entry: { pattern: string; level?: FileLevel }) => `${entry.level ?? ''}\u0000${entry.pattern}`;

function reconcileList(previous: RuleEntry[], items: ConfigItem[], newId: () => string): RuleEntry[] {
  const before = previous.filter((entry) => entry.enabled);
  const ids: (string | undefined)[] = items.map(() => undefined);
  const used = new Set<string>();

  // Unchanged lines keep their id, matched in order.
  const byKey = new Map<string, RuleEntry[]>();
  for (const entry of before) {
    const queue = byKey.get(keyOf(entry)) ?? [];
    queue.push(entry);
    byKey.set(keyOf(entry), queue);
  }
  items.forEach((item, i) => {
    const match = byKey.get(keyOf(item))?.shift();
    if (match) {
      ids[i] = match.id;
      used.add(match.id);
    }
  });

  // Lines edited in place (as many lines changed as were replaced) keep the id of the line they replace,
  // so the panel does not lose its place when a pattern is edited in the file.
  const freeItems = items.map((_, i) => i).filter((i) => ids[i] === undefined);
  const freeBefore = before.filter((entry) => !used.has(entry.id));
  if (freeItems.length === freeBefore.length) {
    freeItems.forEach((itemIndex, k) => {
      ids[itemIndex] = (freeBefore[k] as RuleEntry).id;
    });
  }

  const enabled: RuleEntry[] = items.map((item, i) => ({
    id: ids[i] ?? newId(),
    pattern: item.pattern,
    enabled: true,
    ...(item.level ? { level: item.level } : {}),
  }));

  // Switched-off lines stay after the enabled line they followed.
  const surviving = new Set(enabled.map((entry) => entry.id));
  const enabledKeys = new Set(enabled.map(keyOf));
  const anchored = new Map<string | null, RuleEntry[]>();
  let anchor: string | null = null;
  for (const entry of previous) {
    if (entry.enabled) {
      if (surviving.has(entry.id)) anchor = entry.id;
      continue;
    }
    // A switched-off line that is back in the config (edited by hand) is not shown twice.
    if (enabledKeys.has(keyOf(entry))) continue;
    const group = anchored.get(anchor) ?? [];
    group.push(entry);
    anchored.set(anchor, group);
  }
  const result: RuleEntry[] = [...(anchored.get(null) ?? [])];
  for (const entry of enabled) result.push(entry, ...(anchored.get(entry.id) ?? []));
  return result;
}

/** Brings the remembered display order in line with the config, keeping ids wherever a line survived. */
export function reconcile(memory: RuleMemory, config: RepomixConfig): RuleMemory {
  let nextId = memory.nextId;
  const newId = () => `r${nextId++}`;
  const include = reconcileList(memory.include, configItems(config, 'include'), newId);
  const ignore = reconcileList(memory.ignore, configItems(config, 'ignore'), newId);
  const level = reconcileList(memory.level, configItems(config, 'level'), newId);
  return { include, ignore, level, nextId };
}

/** Only the switched-off lines and their order need persisting; enabled lines come back from the config. */
export const sanitizeMemory = (value: unknown): RuleMemory => {
  const memory = emptyMemory();
  if (!value || typeof value !== 'object') return memory;
  const source = value as Partial<Record<keyof RuleMemory, unknown>>;
  for (const list of RULE_LISTS) {
    const entries = source[list];
    if (!Array.isArray(entries)) continue;
    memory[list] = entries.filter(
      (entry): entry is RuleEntry =>
        !!entry &&
        typeof entry === 'object' &&
        typeof (entry as RuleEntry).id === 'string' &&
        typeof (entry as RuleEntry).pattern === 'string' &&
        typeof (entry as RuleEntry).enabled === 'boolean',
    );
  }
  const numericIds = RULE_LISTS.flatMap((list) => memory[list]).map((e) => Number(e.id.slice(1)) || 0);
  memory.nextId = Math.max(typeof source.nextId === 'number' ? source.nextId : 1, ...numericIds.map((n) => n + 1));
  return memory;
};

const useDefaults = (config: RepomixConfig): boolean => effectiveAt(config, 'ignore.useDefaultPatterns') !== false;

const hintsFor = (list: RuleList, entry: RuleEntry, entries: RuleEntry[], config: RepomixConfig) =>
  lintPattern(list, entry.pattern, {
    others: entries.filter((other) => other !== entry && other.enabled).map((other) => other.pattern),
    useDefaultPatterns: useDefaults(config),
  });

/** Which hints of a rule the UI shows; by default all of them. */
export type HintFilter = (hints: PatternHint[], list: RuleList, pattern: string) => PatternHint[];

/** `Rule[]` for the UI, in display order: include, ignore, then detail levels. */
export function deriveRules(memory: RuleMemory, config: RepomixConfig, filter?: HintFilter): Rule[] {
  return RULE_LISTS.flatMap((list) =>
    memory[list].map((entry) => {
      const hints = hintsFor(list, entry, memory[list], config);
      return {
        id: entry.id,
        list,
        pattern: entry.pattern,
        enabled: entry.enabled,
        ...(list === 'level' ? { level: entry.level ?? 'full' } : {}),
        hints: filter ? filter(hints, list, entry.pattern) : hints,
      };
    }),
  );
}

/** The rule's current hint with this code, dismissed or hidden ones included. */
export function ruleHint(
  memory: RuleMemory,
  config: RepomixConfig,
  id: string,
  code: string,
): { list: RuleList; pattern: string; hint: PatternHint } | undefined {
  const found = findRule(memory, id);
  if (!found) return undefined;
  const hint = hintsFor(found.list, found.entry, memory[found.list], config).find((h) => h.code === code);
  return hint && { list: found.list, pattern: found.entry.pattern, hint };
}

export const toEngineRules = (memory: RuleMemory): EngineRule[] =>
  RULE_LISTS.flatMap((list) =>
    memory[list].map((entry) => ({
      id: entry.id,
      list,
      pattern: entry.pattern,
      enabled: entry.enabled,
      ...(list === 'level' ? { level: entry.level ?? 'full' } : {}),
    })),
  );

export function findRule(
  memory: RuleMemory,
  id: string,
): { list: RuleList; index: number; entry: RuleEntry } | undefined {
  for (const list of RULE_LISTS) {
    const index = memory[list].findIndex((entry) => entry.id === id);
    if (index >= 0) return { list, index, entry: memory[list][index] as RuleEntry };
  }
  return undefined;
}

// ───────────────────────────── Operations ─────────────────────────────

export type RuleOp =
  | { op: 'add'; list: RuleList; pattern: string; level?: FileLevel; index?: number }
  | { op: 'update'; id: string; pattern?: string; level?: FileLevel }
  | { op: 'toggle'; id: string; enabled: boolean }
  | { op: 'remove'; id: string }
  | { op: 'move'; id: string; toIndex: number }
  | { op: 'fix'; id: string; hintCode: string };

export interface RuleOpResult {
  memory: RuleMemory;
  configOps: ConfigOp[];
  /** Lines to add to or remove from the root `.repomixignore`. */
  ignoreFile: IgnoreFileEdit[];
  /** What changed, for Undo and toasts. Empty when nothing changed. */
  label: string;
}

const cloneMemory = (memory: RuleMemory): RuleMemory => ({
  include: memory.include.map((e) => ({ ...e })),
  ignore: memory.ignore.map((e) => ({ ...e })),
  level: memory.level.map((e) => ({ ...e })),
  nextId: memory.nextId,
});

const valueFor = (list: RuleList, entry: { pattern: string; level?: FileLevel }): unknown =>
  list === 'level' ? levelValue(entry.pattern, entry.level ?? 'full') : entry.pattern;

/** Real config index of the enabled line that comes `rank`-th in display order (or the array end). */
const configIndexOfRank = (config: RepomixConfig, list: RuleList, rank: number): number =>
  configItems(config, list)[rank]?.index ?? configLength(config, list);

const enabledRank = (entries: RuleEntry[], displayIndex: number): number =>
  entries.slice(0, displayIndex).filter((entry) => entry.enabled).length;

/** Anchored `.repomixignore` line with the meaning of a Repomix ignore glob (globs are root-relative). */
export const globToIgnoreLine = (pattern: string): string => {
  const negated = pattern.startsWith('!');
  const body = negated ? pattern.slice(1) : pattern;
  const line = body.startsWith('**/') || body.startsWith('/') ? body : `/${body}`;
  return `${negated ? '!' : ''}${line}`;
};

const nothing = (memory: RuleMemory): RuleOpResult => ({ memory, configOps: [], ignoreFile: [], label: '' });

/**
 * Applies a rule operation. `memory` must be reconciled with `config` (the effective config) beforehand.
 */
export function applyRuleOp(memory: RuleMemory, config: RepomixConfig, op: RuleOp, t: Translate): RuleOpResult {
  const next = cloneMemory(memory);
  if (op.op === 'add') {
    const pattern = op.pattern.trim();
    if (pattern === '') return nothing(memory);
    const entries = next[op.list];
    const displayIndex =
      op.index === undefined ? entries.length : Math.max(0, Math.min(Math.trunc(op.index), entries.length));
    const level = op.list === 'level' ? (op.level ?? 'compress') : undefined;
    const entry: RuleEntry = { id: `r${next.nextId++}`, pattern, enabled: true, ...(level ? { level } : {}) };
    const rank = enabledRank(entries, displayIndex);
    entries.splice(displayIndex, 0, entry);
    return {
      memory: next,
      configOps: [
        {
          op: 'arrayInsert',
          path: LIST_PATH[op.list],
          index: configIndexOfRank(config, op.list, rank),
          value: valueFor(op.list, entry),
        },
      ],
      ignoreFile: [],
      label: t('Add "{0}"', pattern),
    };
  }

  const found = findRule(next, op.id);
  if (!found) return nothing(memory);
  const { list, index, entry } = found;
  const entries = next[list];
  const path = LIST_PATH[list];
  const rank = enabledRank(entries, index);

  switch (op.op) {
    case 'update': {
      const pattern = op.pattern === undefined ? entry.pattern : op.pattern.trim();
      const level = list === 'level' ? (op.level ?? entry.level) : undefined;
      if (pattern === '' || (pattern === entry.pattern && level === entry.level)) return nothing(memory);
      const old = entry.pattern;
      entry.pattern = pattern;
      if (level) entry.level = level;
      const label =
        pattern === old ? t('Change detail level of "{0}"', pattern) : t('Change "{0}" to "{1}"', old, pattern);
      if (!entry.enabled) return { memory: next, configOps: [], ignoreFile: [], label };
      return {
        memory: next,
        configOps: [
          { op: 'arrayReplace', path, index: configIndexOfRank(config, list, rank), value: valueFor(list, entry) },
        ],
        ignoreFile: [],
        label,
      };
    }
    case 'toggle': {
      if (entry.enabled === op.enabled) return nothing(memory);
      entry.enabled = op.enabled;
      const configOps: ConfigOp[] = op.enabled
        ? [{ op: 'arrayInsert', path, index: configIndexOfRank(config, list, rank), value: valueFor(list, entry) }]
        : [{ op: 'arrayRemove', path, index: configIndexOfRank(config, list, rank) }];
      return {
        memory: next,
        configOps,
        ignoreFile: [],
        label: op.enabled ? t('Switch on "{0}"', entry.pattern) : t('Switch off "{0}"', entry.pattern),
      };
    }
    case 'remove': {
      entries.splice(index, 1);
      return {
        memory: next,
        configOps: entry.enabled ? [{ op: 'arrayRemove', path, index: configIndexOfRank(config, list, rank) }] : [],
        ignoreFile: [],
        label: t('Remove "{0}"', entry.pattern),
      };
    }
    case 'move': {
      const target = Math.max(0, Math.min(Math.trunc(op.toIndex), entries.length - 1));
      if (Number.isNaN(target) || target === index) return nothing(memory);
      entries.splice(index, 1);
      entries.splice(target, 0, entry);
      const label = t('Move "{0}"', entry.pattern);
      const newRank = enabledRank(entries, target);
      if (!entry.enabled || newRank === rank) return { memory: next, configOps: [], ignoreFile: [], label };
      return {
        memory: next,
        configOps: [
          {
            op: 'arrayMove',
            path,
            from: configIndexOfRank(config, list, rank),
            to: moveTarget(config, list, rank, newRank),
          },
        ],
        ignoreFile: [],
        label,
      };
    }
    case 'fix':
      return applyFix(memory, config, list, entry, op.hintCode, t);
  }
}

/** Index in the array after removing the line at `fromRank` where the line must go to end up `toRank`-th. */
function moveTarget(config: RepomixConfig, list: RuleList, fromRank: number, toRank: number): number {
  const indices = configItems(config, list).map((item) => item.index);
  const from = indices[fromRank] as number;
  const remaining = indices.filter((_, i) => i !== fromRank).map((index) => (index > from ? index - 1 : index));
  return remaining[toRank] ?? configLength(config, list) - 1;
}

function applyFix(
  memory: RuleMemory,
  config: RepomixConfig,
  list: RuleList,
  entry: RuleEntry,
  hintCode: string,
  t: Translate,
): RuleOpResult {
  const hint = hintsFor(list, entry, memory[list], config).find((h) => h.code === hintCode);
  const fix = hint?.fix;
  if (!fix) return nothing(memory);
  if (fix.pattern !== undefined) {
    return applyRuleOp(memory, config, { op: 'update', id: entry.id, pattern: fix.pattern }, t);
  }
  switch (fix.action) {
    case 'remove':
      return applyRuleOp(memory, config, { op: 'remove', id: entry.id }, t);
    case 'moveToRepomixignore': {
      const removed = applyRuleOp(memory, config, { op: 'remove', id: entry.id }, t);
      return {
        ...removed,
        ignoreFile: [{ kind: 'append', lines: [globToIgnoreLine(entry.pattern)] }],
        label: t('Move "{0}" to .repomixignore', entry.pattern),
      };
    }
    case 'split':
      return splitRule(memory, config, list, entry, t);
    default:
      return nothing(memory);
  }
}

/** Replaces a comma-separated line by one line per pattern, in place. */
function splitRule(memory: RuleMemory, config: RepomixConfig, list: RuleList, entry: RuleEntry, t: Translate) {
  const parts = splitPatternList(entry.pattern);
  if (parts.length < 2) return nothing(memory);
  const next = cloneMemory(memory);
  const entries = next[list];
  const index = entries.findIndex((e) => e.id === entry.id);
  const target = entries[index] as RuleEntry;
  target.pattern = parts[0] as string;
  const added: RuleEntry[] = parts.slice(1).map((pattern) => ({
    id: `r${next.nextId++}`,
    pattern,
    enabled: target.enabled,
    ...(target.level ? { level: target.level } : {}),
  }));
  entries.splice(index + 1, 0, ...added);
  const configOps: ConfigOp[] = [];
  if (target.enabled) {
    const path = LIST_PATH[list];
    const at = configIndexOfRank(config, list, enabledRank(memory[list], index));
    configOps.push({ op: 'arrayReplace', path, index: at, value: valueFor(list, target) });
    added.forEach((e, k) => {
      configOps.push({ op: 'arrayInsert', path, index: at + 1 + k, value: valueFor(list, e) });
    });
  }
  return { memory: next, configOps, ignoreFile: [], label: t('Split "{0}"', entry.pattern) };
}
