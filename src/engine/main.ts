// Engine process entry (dist/engine.mjs). Forked by the host with IPC and `serialization: 'advanced'`.
//   engine.mjs        long-lived engine for one root (engineProtocol.ts: EngineRequest → EngineResponse + events)
//   engine.mjs pack   one pack run (PackRequest → PackRunnerMessage), then exit
import type {
  EngineEvent,
  EngineMethod,
  EngineMethods,
  EngineRequest,
  EngineResponse,
  PackRequest,
  PackRunnerMessage,
} from '../shared/engineProtocol';
import { runPack } from './packRunner';
import { Session } from './session';
import { errorMessage } from './util';

type Outgoing = EngineResponse | EngineEvent | PackRunnerMessage;

let unflushed = 0;
let drainWaiters: (() => void)[] = [];

const send = (message: Outgoing, then?: () => void): void => {
  if (!process.connected || !process.send) {
    then?.();
    return;
  }
  unflushed++;
  // A send can fail when the host is gone; the disconnect handler ends the process then.
  process.send(message, undefined, undefined, () => {
    unflushed--;
    if (unflushed === 0) {
      const waiters = drainWaiters;
      drainWaiters = [];
      for (const w of waiters) w();
    }
    then?.();
  });
};

/**
 * Resolves once every message sent so far has been written to the IPC pipe. A large message is written one pipe
 * buffer per event-loop turn, so heavy work right after it would hold back everything queued behind it.
 */
const drain = (): Promise<void> =>
  unflushed === 0 ? Promise.resolve() : new Promise((resolve) => drainWaiters.push(resolve));

const log = (level: 'warn' | 'error', message: string) => send({ event: 'log', level, message });

function runEngine(): void {
  const session = new Session(send, { workerUrl: new URL('./metricsWorker.mjs', import.meta.url), drain });
  type Handlers = { [M in EngineMethod]: (params: Parameters<EngineMethods[M]>[0]) => unknown };
  const handlers: Handlers = {
    init: (p) => session.init(p),
    loadScriptConfig: (p) => session.loadScriptConfig(p),
    configure: (p) => session.configure(p),
    rescan: (p) => session.rescan(p),
    preview: (p) => session.preview(p),
    explain: (p) => session.explain(p),
    processed: (p) => session.processed(p),
    measure: (p) => session.measure(p),
    setOptions: (p) => session.setOptions(p),
  };

  process.on('message', (request: EngineRequest) => {
    const handler = handlers[request.method] as ((params: unknown) => unknown) | undefined;
    if (!handler) {
      send({ id: request.id, ok: false, error: `Unknown method: ${String(request.method)}` });
      return;
    }
    Promise.resolve()
      .then(() => handler(request.params))
      .then(
        (result) => send({ id: request.id, ok: true, result: result ?? null }),
        (error: unknown) => send({ id: request.id, ok: false, error: errorMessage(error) }),
      );
  });

  process.on('disconnect', () => {
    session.flushCacheSync();
    process.exit(0);
  });
}

function runPackProcess(): void {
  process.once('message', (request: PackRequest) => {
    void runPack(request, (message) => {
      if (message.type === 'progress') send(message);
      else send(message, () => process.exit(message.type === 'done' ? 0 : 1));
    });
  });
  process.on('disconnect', () => process.exit(1));
}

if (!process.send) {
  // Not forked with an IPC channel: there is nobody to talk to.
  process.exit(1);
}

// Errors that escape a handler are reported, never fatal: the host would otherwise lose the whole session.
process.on('uncaughtException', (error) => log('error', `Uncaught exception: ${error.stack ?? errorMessage(error)}`));
process.on('unhandledRejection', (reason) => log('error', `Unhandled rejection: ${errorMessage(reason)}`));

if (process.argv[2] === 'pack') runPackProcess();
else runEngine();
