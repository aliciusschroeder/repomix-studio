// Worker thread (dist/metricsWorker.mjs): reads, processes and tokenizes files with Repomix's own functions, and
// runs the plain `searchFiles` for verification, so none of this blocks the engine's main thread.
import { parentPort, workerData } from 'node:worker_threads';
import { LEVEL_COMPRESS, LEVEL_TREE_ONLY, T_EXACT, T_SKIP_BINARY, T_SKIP_ENCODING, T_SKIP_SIZE } from '../shared/model';
import { loadRepomix, type MergedConfig, type RepomixApi, type RepomixLevel } from './repomixAdapter';
import { errorMessage } from './util';
import type { CountFile, CountResult, ProcessedReply, WorkerData, WorkerReply, WorkerRequest } from './workerProtocol';

const LEVEL_NAME = (level: number): RepomixLevel =>
  level === LEVEL_TREE_ONLY ? 'directory-only' : level === LEVEL_COMPRESS ? 'compress' : 'full';

const SKIP_STATE: Record<string, number> = {
  'binary-extension': T_SKIP_BINARY,
  'binary-content': T_SKIP_BINARY,
  'size-limit': T_SKIP_SIZE,
  'encoding-error': T_SKIP_ENCODING,
};

const { repomixEntry } = workerData as WorkerData;
const repomix: Promise<RepomixApi> = loadRepomix(repomixEntry);
const counters = new Map<string, Promise<InstanceType<RepomixApi['TokenCounter']>>>();

const counterFor = async (encoding: string) => {
  let counter = counters.get(encoding);
  if (!counter) {
    counter = repomix.then(async (rx) => {
      const c = new rx.TokenCounter(encoding);
      await c.init();
      return c;
    });
    counters.set(encoding, counter);
  }
  return counter;
};

/** collectFiles → processFiles → countTokens, exactly the per-file path `pack()` takes. */
async function count(root: string, config: MergedConfig, files: CountFile[]): Promise<CountResult[]> {
  const rx = await repomix;
  const results: CountResult[] = [];
  const levels = new Map<string, number>();
  const toRead: string[] = [];
  for (const f of files) {
    if (f.level === LEVEL_TREE_ONLY) results.push({ path: f.path, tokens: 0, state: T_EXACT });
    else {
      levels.set(f.path, f.level);
      toRead.push(f.path);
    }
  }
  if (toRead.length === 0) return results;
  const { rawFiles, skippedFiles } = await rx.collectFiles(toRead, root, config);
  for (const s of skippedFiles)
    results.push({ path: s.path, tokens: 0, state: SKIP_STATE[s.reason] ?? T_SKIP_ENCODING });
  const leveled = rawFiles.map((r) => ({ ...r, level: LEVEL_NAME(levels.get(r.path) ?? 0) }));
  const processed = await rx.processFiles(leveled, config, () => {});
  const counter = await counterFor(config.tokenCount.encoding);
  for (const p of processed)
    results.push({ path: p.path, tokens: counter.countTokens(p.content, p.path), state: T_EXACT });
  return results;
}

async function processed(root: string, config: MergedConfig, file: CountFile): Promise<ProcessedReply> {
  if (file.level === LEVEL_TREE_ONLY) return { skipped: 'tree-only', tokens: 0 };
  const rx = await repomix;
  const { rawFiles, skippedFiles } = await rx.collectFiles([file.path], root, config);
  const raw = rawFiles[0];
  if (!raw) return { skipped: skippedFiles[0]?.reason ?? 'unreadable' };
  const [out] = await rx.processFiles([{ ...raw, level: LEVEL_NAME(file.level) }], config, () => {});
  const content = out?.content ?? '';
  const counter = await counterFor(config.tokenCount.encoding);
  return { content, tokens: counter.countTokens(content, file.path) };
}

async function handle(request: WorkerRequest): Promise<unknown> {
  switch (request.type) {
    case 'count':
      return count(request.root, request.config, request.files);
    case 'processed':
      return processed(request.root, request.config, request.file);
    case 'search': {
      const rx = await repomix;
      return (await rx.searchFiles(request.root, request.config)).filePaths;
    }
  }
}

parentPort?.on('message', (request: WorkerRequest) => {
  handle(request).then(
    (result) => parentPort?.postMessage({ id: request.id, ok: true, result } satisfies WorkerReply),
    (error: unknown) =>
      parentPort?.postMessage({ id: request.id, ok: false, error: errorMessage(error) } satisfies WorkerReply),
  );
});
