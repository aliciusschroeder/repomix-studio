// Messages between the engine's main thread and the metrics worker thread.
import type { MergedConfig } from './repomixAdapter';

export interface WorkerData {
  /** Absolute path of Repomix's `lib/index.js`, so the worker loads the same package as the engine. */
  repomixEntry: string;
}

export interface CountFile {
  /** Root-relative POSIX path. */
  path: string;
  /** LEVEL_* code. */
  level: number;
}

export interface CountResult {
  path: string;
  tokens: number;
  /** T_* state. */
  state: number;
}

export interface ProcessedReply {
  content?: string;
  skipped?: string;
  tokens?: number;
}

export type WorkerRequest =
  | { id: number; type: 'count'; root: string; config: MergedConfig; files: CountFile[] }
  | { id: number; type: 'processed'; root: string; config: MergedConfig; file: CountFile }
  | { id: number; type: 'search'; root: string; config: MergedConfig };

export type WorkerReply = { id: number; ok: true; result: unknown } | { id: number; ok: false; error: string };
