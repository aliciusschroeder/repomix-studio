// Small helpers shared by the engine modules.
import path from 'node:path';

/** Lets pending I/O and IPC messages run before the next chunk of synchronous work. */
export const yieldToLoop = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/**
 * Runs `fn` for 0..count-1 and yields to the event loop whenever a slice took longer than `budgetMs`, so long
 * loops over a large universe never stall IPC for long.
 */
export async function forEachChunked(count: number, fn: (index: number) => void, budgetMs = 30): Promise<void> {
  let sliceStart = performance.now();
  for (let i = 0; i < count; i++) {
    fn(i);
    if ((i & 255) === 255 && performance.now() - sliceStart > budgetMs) {
      await yieldToLoop();
      sliceStart = performance.now();
    }
  }
}

/** Root-relative POSIX path of an absolute path (no leading `./`). */
export const toRel = (root: string, abs: string): string => path.relative(root, abs).split(path.sep).join('/');

/** True when `abs` is `root` or inside it. Both must be normalized absolute paths. */
export const isInside = (root: string, abs: string): boolean => {
  if (abs === root) return true;
  const prefix = root.endsWith(path.sep) ? root : root + path.sep;
  return process.platform === 'win32' ? abs.toLowerCase().startsWith(prefix.toLowerCase()) : abs.startsWith(prefix);
};

export const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** Removes ANSI colour and cursor sequences (Repomix colours its progress messages with picocolors). */
// biome-ignore lint/suspicious/noControlCharactersInRegex: matching the ESC character is the point
export const stripAnsi = (text: string): string => text.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '');
