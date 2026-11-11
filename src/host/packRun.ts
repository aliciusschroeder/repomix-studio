// One run of the pack runner (`engine.mjs pack`, DESIGN §4.5): fork, send the request, collect progress and the
// result. Cancelling kills the process. No `vscode` import.
import { existsSync } from 'node:fs';
import type { PackRequest, PackRunnerMessage, PackRunResult } from '../shared/engineProtocol';
import type { ConfigIssue } from '../shared/model';
import type { Logger } from './emitter';
import { childForkOptions, type ForkFn, pipeToLog } from './engineClient';

export class PackRunError extends Error {
  constructor(
    message: string,
    readonly issues: ConfigIssue[] = [],
    readonly cancelled = false,
  ) {
    super(message);
  }
}

export interface PackRunOptions {
  script: string;
  fork: ForkFn;
  log: Logger;
  request: PackRequest;
  onProgress: (message: string) => void;
}

export interface PackRun {
  result: Promise<PackRunResult>;
  cancel(): void;
}

const isRunnerMessage = (m: unknown): m is PackRunnerMessage =>
  typeof m === 'object' && m !== null && typeof (m as PackRunnerMessage).type === 'string';

export function startPackRun(options: PackRunOptions): PackRun {
  const { script, log } = options;
  if (!existsSync(script)) {
    return {
      result: Promise.reject(new PackRunError(`The pack runner is missing (${script}). Reinstall the extension.`)),
      cancel: () => {},
    };
  }
  const child = options.fork(script, ['pack'], childForkOptions());
  let settled = false;
  let cancelled = false;
  pipeToLog(child.stdout, (line) => log.info(line), '[pack] ');
  pipeToLog(child.stderr, (line) => log.warn(line), '[pack] ');

  const result = new Promise<PackRunResult>((resolve, reject) => {
    const finish = (action: () => void) => {
      if (settled) return;
      settled = true;
      action();
      if (child.exitCode === null && child.signalCode === null) child.kill();
    };
    child.on('message', (message: unknown) => {
      if (!isRunnerMessage(message)) return;
      if (message.type === 'progress') options.onProgress(message.message);
      else if (message.type === 'done') finish(() => resolve(message.result));
      else if (message.type === 'error') finish(() => reject(new PackRunError(message.message, message.issues ?? [])));
    });
    child.on('error', (error) => finish(() => reject(new PackRunError(error.message))));
    child.on('exit', (code, signal) =>
      finish(() =>
        reject(
          cancelled
            ? new PackRunError('Packing was cancelled.', [], true)
            : new PackRunError(
                `The pack process stopped before it finished (code ${code ?? 'none'}, signal ${signal ?? 'none'}). See the log for details.`,
              ),
        ),
      ),
    );
    child.send(options.request, (error) => {
      if (error) finish(() => reject(new PackRunError(`Could not start packing: ${error.message}`)));
    });
  });

  return {
    result,
    cancel: () => {
      if (settled) return;
      cancelled = true;
      child.kill();
    },
  };
}
