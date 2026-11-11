// Pack runner (DESIGN §4.5): one short-lived process per pack, started as `engine.mjs pack`. The host cancels a
// pack by killing the process.
import path from 'node:path';
import type { PackRequest, PackRunnerMessage, PackRunResult } from '../shared/engineProtocol';
import { configIssues } from './configIssues';
import { loadRepomix, type MergedConfig, type PackResultLike } from './repomixAdapter';
import { errorMessage, stripAnsi } from './util';

const TOP_FILES = 20;

export function summarize(
  root: string,
  merged: MergedConfig,
  result: PackResultLike,
  durationMs: number,
  wantsClipboard: boolean,
): PackRunResult {
  // `outputFiles` exists only for split output; a single output is the configured path.
  const outputFiles = (result.outputFiles ?? [merged.output.filePath]).map((f) => path.resolve(root, f));
  const topFiles = Object.entries(result.fileTokenCounts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, TOP_FILES)
    .map(([file, tokens]) => ({ path: file, tokens }));
  return {
    durationMs,
    outputFiles,
    totalFiles: result.totalFiles,
    totalTokens: result.totalTokens,
    totalCharacters: result.totalCharacters,
    topFiles,
    suspicious: (result.suspiciousFilesResults ?? []).map((s) => ({ path: s.filePath, messages: s.messages })),
    skipped: (result.skippedFiles ?? []).map((s) => ({ path: s.path, reason: s.reason })),
    gitDiffTokens: result.gitDiffTokenCount ?? 0,
    gitLogTokens: result.gitLogTokenCount ?? 0,
    wantsClipboard,
  };
}

/** Runs one pack and reports through `send`. Never throws. */
export async function runPack(request: PackRequest, send: (message: PackRunnerMessage) => void): Promise<void> {
  const started = performance.now();
  try {
    const rx = await loadRepomix();
    const { root } = request;
    let fromFile: MergedConfig;
    let merged: MergedConfig;
    try {
      fromFile = rx.mergeConfigs(root, request.config, {});
      merged = rx.mergeConfigs(root, request.config, {
        output: {
          // The host copies to the clipboard itself.
          copyToClipboard: false,
          ...(request.outputPathOverride ? { filePath: request.outputPathOverride } : {}),
        },
        ...(request.enableFileProcessors ? { enableFileProcessors: true } : {}),
      });
    } catch (error) {
      send({ type: 'error', message: errorMessage(error), issues: configIssues(error) });
      return;
    }
    const result = await rx.pack([root], merged, (message) => send({ type: 'progress', message: stripAnsi(message) }));
    const durationMs = Math.round(performance.now() - started);
    send({
      type: 'done',
      result: summarize(root, merged, result, durationMs, Boolean(fromFile.output.copyToClipboard)),
    });
  } catch (error) {
    send({ type: 'error', message: errorMessage(error) });
  }
}
