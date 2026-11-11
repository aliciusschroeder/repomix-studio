// Shared wiring between the parts of the Scope Editor (rules, files, insights, map).
// Keep this file small: it is the only place where those parts know about each other.
import { signal } from '@preact/signals';
import type { ExplainResult } from '../../shared/model';
import type { Store } from '../state/store';

export type InsightTab = 'largest' | 'types' | 'processing' | 'changes' | 'notes';
export const INSIGHT_TABS: readonly InsightTab[] = ['largest', 'types', 'processing', 'changes', 'notes'];

/** Rule the pointer or keyboard focus is on. The tree and the map highlight what it matches. */
export const hoveredRule = signal<string | undefined>(undefined);

/** Rule the files column is narrowed to ("Show only files this pattern matches"). */
export const focusedRule = signal<string | undefined>(undefined);

/** An explanation waiting to be shown with its actions. Set by whoever ticked a row, rendered by the editor shell. */
export const explainRequest = signal<{ result: ExplainResult; anchor?: { x: number; y: number } } | undefined>(
  undefined,
);

let revealSeq = 1_000_000;

/** Asks the files column to show an entry: expand its parents, scroll to it, select it. */
export function revealInTree(store: Store, path: string, explain = false): void {
  store.reveal.value = { seq: ++revealSeq, path, explain };
}

/**
 * Ticks or unticks an entry from anywhere (largest files, map, types). Applies the change when the host can
 * decide on its own; otherwise hands the explanation to the editor shell, which shows the choices.
 */
export async function toggleEntry(
  store: Store,
  path: string,
  isDir: boolean,
  include: boolean,
  anchor?: { x: number; y: number },
): Promise<void> {
  const result = await store.treeToggle(path, isDir, include);
  if (result) explainRequest.value = { result, anchor };
}
