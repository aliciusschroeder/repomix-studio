// Messages between the extension host and the webview UI (sidebar view and Scope Editor tab).
// Typed arrays travel as ArrayBuffers (VS Code transfers those efficiently) and are wrapped again on arrival.
import type { ExplainResult, FileLevel, PackMode, RuleList, SourceId, StudioState, TransformId } from './model';

export type ViewKind = 'sidebar' | 'editor';

export interface WireUniverse {
  rev: number;
  root: string;
  paths: string[];
  kinds: ArrayBuffer; // Uint8Array
  sizes: ArrayBuffer; // Float64Array
  truncated: boolean;
}

export interface WireSets {
  match: ArrayBuffer; // bitset
  effect: ArrayBuffer; // bitset
  /** Unread folders the rule could reach into (see RuleSets.frontier). */
  frontier?: string[];
}

export interface WireScope {
  universeRev: number;
  rev: number;
  flags: ArrayBuffer; // Uint16Array
  levels: ArrayBuffer; // Uint8Array
  rules: Record<string, WireSets>;
  sources: Partial<Record<SourceId, WireSets>>;
}

export interface WireTokens {
  universeRev: number;
  rev: number;
  tokens: ArrayBuffer; // Uint32Array
  states: ArrayBuffer; // Uint8Array
}

export interface WirePreview {
  reqId: number;
  universeRev: number;
  /** Absent when the pattern could not be evaluated. */
  sets?: WireSets;
  error?: string;
}

/** A short confirmation with an optional Undo, shown where the change happened. */
export interface Toast {
  id: number;
  message: string;
  kind: 'info' | 'success' | 'warning' | 'error';
  undo?: boolean;
  /** Show the affected files/tokens delta next to the message. */
  delta?: { files: number; tokens: number };
}

export type HostToWeb =
  | {
      type: 'init';
      view: ViewKind;
      state: StudioState;
      universe?: WireUniverse;
      scope?: WireScope;
      tokens?: WireTokens;
    }
  | { type: 'state'; state: StudioState }
  | { type: 'universe'; data: WireUniverse }
  | { type: 'scope'; data: WireScope }
  | { type: 'tokens'; data: WireTokens }
  | { type: 'explain'; reqId: number; result: ExplainResult }
  | { type: 'preview'; data: WirePreview }
  | { type: 'toast'; toast: Toast }
  /** Ask the UI to show something: reveal a path in the tree, focus a rule, open a section or insight tab. */
  | { type: 'reveal'; path?: string; ruleId?: string; section?: string; explain?: boolean };

export type OpenTarget =
  | { what: 'file'; path: string; toSide?: boolean }
  | { what: 'configFile' }
  | { what: 'ignoreFile'; path: string; line?: number }
  | { what: 'output' }
  | {
      what: 'scopeEditor';
      revealPath?: string;
      ruleId?: string;
      /** Insight tab to show, e.g. `processing` from a Preview link in the sidebar. */
      insight?: 'largest' | 'types' | 'processing' | 'changes' | 'notes';
    }
  | { what: 'extensionSettings'; query?: string }
  | { what: 'docs'; anchor?: string }
  | { what: 'log' }
  | { what: 'explorer'; path: string }
  | { what: 'walkthrough' };

export type ConfigAction =
  | 'create'
  | 'save'
  | 'discard'
  | 'undo'
  | 'redo'
  | 'selectRoot'
  | 'refresh'
  | 'manageTrust'
  | 'copyAsJson'
  | 'restartEngine';

export type WebToHost =
  | { type: 'ready'; view: ViewKind }
  /** Set a Repomix config value by dotted path. `undefined` resets it to the default. */
  | { type: 'set'; path: string; value: unknown }
  | { type: 'rule.add'; list: RuleList; pattern: string; level?: FileLevel; index?: number }
  | { type: 'rule.update'; id: string; pattern?: string; level?: FileLevel }
  | { type: 'rule.toggle'; id: string; enabled: boolean }
  | { type: 'rule.remove'; id: string }
  | { type: 'rule.move'; id: string; toIndex: number }
  | { type: 'rule.fix'; id: string; hintCode: string }
  /** Hides one hint on one rule (kept per workspace on this machine). */
  | { type: 'hint.dismiss'; id: string; hintCode: string }
  | { type: 'source.toggle'; id: SourceId; enabled: boolean }
  /** Tick or untick a row in the tree. The host applies the obvious change or answers with an `explain`. */
  | { type: 'tree.toggle'; reqId: number; path: string; isDir: boolean; include: boolean }
  | { type: 'level.set'; path: string; isDir: boolean; level: FileLevel }
  | { type: 'explain'; reqId: number; path: string }
  | { type: 'action'; path: string; actionId: string }
  /** Evaluate a pattern that is being typed, without changing anything. */
  | { type: 'preview'; reqId: number; list: RuleList; pattern: string; replaceId?: string }
  | { type: 'open'; target: OpenTarget }
  | { type: 'diff'; path: string; transform: TransformId | 'current' }
  | { type: 'measure'; transform: TransformId | 'all' }
  /** `runner` overrides `repomixStudio.pack.runner` for this run (the Pack in terminal menu item). */
  | { type: 'pack'; mode: PackMode; runner?: 'builtin' | 'terminal' }
  | { type: 'pack.cancel' }
  | { type: 'pack.copyLast' }
  | { type: 'config'; action: ConfigAction }
  | { type: 'budget.set'; limit: number | 'prompt' }
  | { type: 'copy'; text: string }
  | { type: 'toast.undo'; id: number };
