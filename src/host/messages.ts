// Shape validation for messages from webviews. Anything that does not match is dropped before use. Pure.
import {
  type FileLevel,
  type PackMode,
  type RuleList,
  SOURCE_IDS,
  type SourceId,
  TRANSFORM_IDS,
} from '../shared/model';
import type { ConfigAction, OpenTarget, ViewKind, WebToHost } from '../shared/protocol';

type Dict = Record<string, unknown>;

const isDict = (v: unknown): v is Dict => typeof v === 'object' && v !== null && !Array.isArray(v);
const isStr = (v: unknown, max = 4096): v is string => typeof v === 'string' && v.length <= max;
const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);
const isBool = (v: unknown): v is boolean => typeof v === 'boolean';
const oneOf = <T extends string>(values: readonly T[], v: unknown): v is T =>
  typeof v === 'string' && (values as readonly string[]).includes(v);

const VIEWS: readonly ViewKind[] = ['sidebar', 'editor'];
const LISTS: readonly RuleList[] = ['include', 'ignore', 'level'];
const LEVELS: readonly FileLevel[] = ['full', 'compress', 'treeOnly'];
const PACK_MODES: readonly PackMode[] = ['file', 'clipboard', 'both'];
const INSIGHTS = ['largest', 'types', 'processing', 'changes', 'notes'] as const;
const CONFIG_ACTIONS: readonly ConfigAction[] = [
  'create',
  'save',
  'discard',
  'undo',
  'redo',
  'selectRoot',
  'refresh',
  'manageTrust',
  'copyAsJson',
  'restartEngine',
];

/** Dotted Repomix config paths: plain identifiers only, so nothing like `__proto__` slips through. */
export const isConfigPath = (v: unknown): v is string =>
  isStr(v, 200) &&
  v.split('.').every((key) => /^[A-Za-z$][A-Za-z0-9_$]*$/.test(key) && key !== '__proto__' && key !== 'constructor');

/** Values that survive a round trip through JSON and are not absurdly large. */
function isJsonValue(v: unknown, depth = 0): boolean {
  if (depth > 8) return false;
  if (v === null || typeof v === 'string' || typeof v === 'boolean') return true;
  if (typeof v === 'number') return Number.isFinite(v);
  if (Array.isArray(v)) return v.length <= 10_000 && v.every((item) => isJsonValue(item, depth + 1));
  if (isDict(v)) return Object.keys(v).length <= 1000 && Object.values(v).every((item) => isJsonValue(item, depth + 1));
  return false;
}

const optional = <T>(v: unknown, check: (v: unknown) => v is T): boolean => v === undefined || check(v);

function isOpenTarget(v: unknown): v is OpenTarget {
  if (!isDict(v)) return false;
  switch (v.what) {
    case 'file':
      return isStr(v.path) && optional(v.toSide, isBool);
    case 'ignoreFile':
      return isStr(v.path) && optional(v.line, isInt);
    case 'explorer':
      return isStr(v.path);
    case 'scopeEditor':
      return (
        optional(v.revealPath, isStr) &&
        optional(v.ruleId, isStr) &&
        optional(v.insight, (i: unknown): i is string => oneOf(INSIGHTS, i))
      );
    case 'extensionSettings':
      return optional(v.query, isStr);
    case 'docs':
      return optional(v.anchor, (a: unknown): a is string => isStr(a, 200) && /^[\w#/.-]*$/.test(a));
    case 'configFile':
    case 'output':
    case 'log':
    case 'walkthrough':
      return true;
    default:
      return false;
  }
}

/** Returns the message when it matches its declared type, otherwise undefined. */
export function validateMessage(raw: unknown): WebToHost | undefined {
  if (!isDict(raw) || typeof raw.type !== 'string') return undefined;
  const m = raw;
  const ok = (() => {
    switch (m.type) {
      case 'ready':
        return oneOf(VIEWS, m.view);
      case 'set':
        return isConfigPath(m.path) && (m.value === undefined || isJsonValue(m.value));
      case 'rule.add':
        return (
          oneOf(LISTS, m.list) &&
          isStr(m.pattern) &&
          optional(m.level, (v): v is FileLevel => oneOf(LEVELS, v)) &&
          optional(m.index, isInt)
        );
      case 'rule.update':
        return (
          isStr(m.id, 64) && optional(m.pattern, isStr) && optional(m.level, (v): v is FileLevel => oneOf(LEVELS, v))
        );
      case 'rule.toggle':
        return isStr(m.id, 64) && isBool(m.enabled);
      case 'rule.remove':
        return isStr(m.id, 64);
      case 'rule.move':
        return isStr(m.id, 64) && isInt(m.toIndex);
      case 'hint.dismiss':
      case 'rule.fix':
        return isStr(m.id, 64) && isStr(m.hintCode, 64);
      case 'source.toggle':
        return oneOf<SourceId>(SOURCE_IDS, m.id) && isBool(m.enabled);
      case 'tree.toggle':
        return isInt(m.reqId) && isStr(m.path) && isBool(m.isDir) && isBool(m.include);
      case 'level.set':
        return isStr(m.path) && isBool(m.isDir) && oneOf(LEVELS, m.level);
      case 'explain':
        return isInt(m.reqId) && isStr(m.path);
      case 'action':
        return isStr(m.path) && isStr(m.actionId, 512);
      case 'preview':
        return isInt(m.reqId) && oneOf(LISTS, m.list) && isStr(m.pattern) && optional(m.replaceId, isStr);
      case 'open':
        return isOpenTarget(m.target);
      case 'diff':
        return isStr(m.path) && (m.transform === 'current' || oneOf(TRANSFORM_IDS, m.transform));
      case 'measure':
        return m.transform === 'all' || oneOf(TRANSFORM_IDS, m.transform);
      case 'pack':
        return oneOf(PACK_MODES, m.mode) && optional(m.runner, (v): v is string => oneOf(['builtin', 'terminal'], v));
      case 'pack.cancel':
      case 'pack.copyLast':
        return true;
      case 'config':
        return oneOf(CONFIG_ACTIONS, m.action);
      case 'budget.set':
        return m.limit === 'prompt' || (typeof m.limit === 'number' && Number.isFinite(m.limit) && m.limit >= 0);
      case 'copy':
        return isStr(m.text, 1_000_000);
      case 'toast.undo':
        return isInt(m.id);
      default:
        return false;
    }
  })();
  return ok ? (m as unknown as WebToHost) : undefined;
}
