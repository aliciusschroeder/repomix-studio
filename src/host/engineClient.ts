// The engine child process (DESIGN §2, §5.6): fork, typed RPC, events, restart on crash, idle shutdown.
// No `vscode` import; the script path and `fork` are injectable for tests.
import type { ChildProcess, ForkOptions } from 'node:child_process';
import { existsSync } from 'node:fs';
import type { Readable } from 'node:stream';
import type { EngineEvent, EngineMethod, EngineMethods, EngineRequest, EngineResponse } from '../shared/engineProtocol';
import { type Disposable, Emitter, type Event, type Logger } from './emitter';

export type ForkFn = (modulePath: string, args: readonly string[], options: ForkOptions) => ChildProcess;

export type EngineParams<M extends EngineMethod> = Parameters<EngineMethods[M]>[0];
export type EngineResult<M extends EngineMethod> = ReturnType<EngineMethods[M]>;

export interface EngineStopped {
  /** True when the host stopped the engine (idle, root change, dispose). */
  expected: boolean;
  /** True when a restart follows right away. */
  restarting: boolean;
  /** Why the engine is not running, in words, when it is not coming back. */
  error?: string;
}

/** What the controller needs from an engine. The test seam: tests pass a fake with this shape. */
export interface EngineLike extends Disposable {
  readonly running: boolean;
  start(): void;
  stop(): void;
  request<M extends EngineMethod>(method: M, params: EngineParams<M>): Promise<EngineResult<M>>;
  readonly onEvent: Event<EngineEvent>;
  /** Fires after every (re)start, before any request; the controller sends `init` from here. */
  readonly onStarted: Event<void>;
  readonly onStopped: Event<EngineStopped>;
  /** Stop the process after `idleMs` unless `cancelIdle` comes first. */
  scheduleIdleStop(): void;
  cancelIdle(): void;
}

export interface EngineClientOptions {
  script: string;
  log: Logger;
  fork: ForkFn;
  maxRestarts?: number;
  restartWindowMs?: number;
  idleMs?: number;
}

/** Fork options shared by the engine and the pack runner. */
export const childForkOptions = (): ForkOptions => ({
  serialization: 'advanced',
  env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
  stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
});

/** Forwards a child's output to the log line by line. */
export function pipeToLog(stream: Readable | null | undefined, write: (line: string) => void, prefix: string): void {
  if (!stream) return;
  let buffer = '';
  stream.setEncoding('utf8');
  stream.on('data', (chunk: string) => {
    buffer += chunk;
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? '';
    for (const line of lines) if (line.trim() !== '') write(`${prefix}${line}`);
  });
  stream.on('end', () => {
    if (buffer.trim() !== '') write(`${prefix}${buffer}`);
    buffer = '';
  });
}

interface Pending {
  method: string;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

const isResponse = (m: unknown): m is EngineResponse =>
  typeof m === 'object' && m !== null && typeof (m as EngineResponse).id === 'number' && 'ok' in m;

const isEvent = (m: unknown): m is EngineEvent =>
  typeof m === 'object' && m !== null && typeof (m as EngineEvent).event === 'string';

export class EngineClient implements EngineLike {
  private child: ChildProcess | undefined;
  private readonly expectedExits = new WeakSet<ChildProcess>();
  private readonly pending = new Map<number, Pending>();
  private nextId = 1;
  private crashes: number[] = [];
  private idleTimer: ReturnType<typeof setTimeout> | undefined;
  private disposed = false;

  private readonly eventEmitter = new Emitter<EngineEvent>();
  private readonly startedEmitter = new Emitter<void>();
  private readonly stoppedEmitter = new Emitter<EngineStopped>();
  readonly onEvent = this.eventEmitter.event;
  readonly onStarted = this.startedEmitter.event;
  readonly onStopped = this.stoppedEmitter.event;

  private readonly maxRestarts: number;
  private readonly restartWindowMs: number;
  private readonly idleMs: number;

  constructor(private readonly options: EngineClientOptions) {
    this.maxRestarts = options.maxRestarts ?? 3;
    this.restartWindowMs = options.restartWindowMs ?? 60_000;
    this.idleMs = options.idleMs ?? 10 * 60_000;
  }

  get running(): boolean {
    return this.child !== undefined;
  }

  start(): void {
    if (this.disposed || this.child) return;
    // A start from the outside (a view opened, Restart Engine) gets a fresh set of automatic restarts.
    this.crashes = [];
    this.spawn();
  }

  private spawn(): void {
    const { script, log } = this.options;
    if (!existsSync(script)) {
      const error = `The scope engine is missing (${script}). Reinstall the extension or rebuild it with "node esbuild.mjs".`;
      log.error(error);
      this.stoppedEmitter.fire({ expected: false, restarting: false, error });
      return;
    }
    let child: ChildProcess;
    try {
      child = this.options.fork(script, [], childForkOptions());
    } catch (error) {
      const message = `Could not start the scope engine: ${(error as Error).message}`;
      log.error(message);
      this.stoppedEmitter.fire({ expected: false, restarting: false, error: message });
      return;
    }
    this.child = child;
    log.info(`Engine started (pid ${child.pid ?? '?'})`);
    pipeToLog(child.stdout, (line) => log.info(line), '[engine] ');
    pipeToLog(child.stderr, (line) => log.warn(line), '[engine] ');
    child.on('message', (message: unknown) => this.handleMessage(message));
    child.on('error', (error) => log.error(`Engine process error: ${error.message}`));
    child.on('exit', (code, signal) => this.handleExit(child, code, signal));
    this.startedEmitter.fire();
  }

  stop(): void {
    this.cancelIdle();
    const child = this.child;
    if (!child) return;
    this.expectedExits.add(child);
    this.child = undefined;
    this.rejectAll('The scope engine was stopped.');
    child.kill();
    this.stoppedEmitter.fire({ expected: true, restarting: false });
  }

  request<M extends EngineMethod>(method: M, params: EngineParams<M>): Promise<EngineResult<M>> {
    const child = this.child;
    if (!child?.connected) return Promise.reject(new Error('The scope engine is not running.'));
    const id = this.nextId++;
    return new Promise<EngineResult<M>>((resolve, reject) => {
      this.pending.set(id, { method, resolve: resolve as (value: unknown) => void, reject });
      const message: EngineRequest<M> = { id, method, params };
      child.send(message, (error) => {
        if (!error) return;
        this.pending.delete(id);
        reject(error);
      });
    });
  }

  scheduleIdleStop(): void {
    this.cancelIdle();
    if (!this.child) return;
    this.idleTimer = setTimeout(() => {
      this.idleTimer = undefined;
      this.options.log.info('Engine stopped after ten minutes without an open view');
      this.stop();
    }, this.idleMs);
  }

  cancelIdle(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
  }

  dispose(): void {
    this.stop();
    this.disposed = true;
    this.eventEmitter.dispose();
    this.startedEmitter.dispose();
    this.stoppedEmitter.dispose();
  }

  private handleMessage(message: unknown): void {
    if (isResponse(message)) {
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      if (message.ok) pending.resolve(message.result);
      else pending.reject(new Error(message.error));
      return;
    }
    if (isEvent(message)) {
      if (message.event === 'log') this.logEvent(message.level, message.message);
      this.eventEmitter.fire(message);
    }
  }

  private logEvent(level: 'debug' | 'info' | 'warn' | 'error', text: string): void {
    this.options.log[level](`[engine] ${text}`);
  }

  private handleExit(child: ChildProcess, code: number | null, signal: NodeJS.Signals | null): void {
    if (this.expectedExits.has(child)) return;
    if (this.child !== child) return;
    this.child = undefined;
    this.rejectAll('The scope engine stopped unexpectedly.');
    const { log } = this.options;
    log.error(`Engine exited unexpectedly (code ${code ?? 'none'}, signal ${signal ?? 'none'})`);
    if (this.disposed) return;
    const now = Date.now();
    this.crashes = this.crashes.filter((at) => now - at < this.restartWindowMs);
    this.crashes.push(now);
    if (this.crashes.length > this.maxRestarts) {
      const error = 'The scope engine stopped several times in a row. Check the log, then restart the engine.';
      this.stoppedEmitter.fire({ expected: false, restarting: false, error });
      return;
    }
    this.stoppedEmitter.fire({ expected: false, restarting: true });
    this.spawn();
  }

  private rejectAll(reason: string): void {
    for (const pending of this.pending.values()) pending.reject(new Error(reason));
    this.pending.clear();
  }
}
