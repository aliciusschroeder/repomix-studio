import type { ChildProcess, ForkOptions } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Logger } from '../../../src/host/emitter';
import { EngineClient, type EngineStopped, type ForkFn } from '../../../src/host/engineClient';
import { PackRunError, startPackRun } from '../../../src/host/packRun';
import type { EngineEvent, EngineRequest, PackRunResult } from '../../../src/shared/engineProtocol';

/** Enough of a ChildProcess for the client: IPC messages, exit, kill and piped output. */
class FakeChild extends EventEmitter {
  connected = true;
  pid = 4242;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  stdout = new PassThrough();
  stderr = new PassThrough();
  sent: unknown[] = [];
  killed = false;

  send(message: unknown, callback?: (error: Error | null) => void): boolean {
    this.sent.push(message);
    callback?.(null);
    return true;
  }

  kill(): boolean {
    this.killed = true;
    this.exit(null, 'SIGTERM');
    return true;
  }

  exit(code: number | null, signal: NodeJS.Signals | null = null): void {
    if (!this.connected) return;
    this.connected = false;
    this.exitCode = code;
    this.signalCode = signal;
    this.emit('exit', code, signal);
  }

  reply(message: unknown): void {
    this.emit('message', message);
  }
}

const quietLog = (): Logger & { lines: string[] } => {
  const lines: string[] = [];
  const write = (line: string) => lines.push(line);
  return { lines, trace: write, debug: write, info: write, warn: write, error: write };
};

let script: string;

beforeEach(() => {
  const dir = mkdtempSync(path.join(tmpdir(), 'rs-engine-'));
  script = path.join(dir, 'engine.mjs');
  writeFileSync(script, '');
});

afterEach(() => {
  vi.useRealTimers();
});

function setup(options: { idleMs?: number } = {}) {
  const children: FakeChild[] = [];
  const calls: { args: readonly string[]; options: ForkOptions }[] = [];
  const fork: ForkFn = (_module, args, forkOptions) => {
    calls.push({ args, options: forkOptions });
    const child = new FakeChild();
    children.push(child);
    return child as unknown as ChildProcess;
  };
  const log = quietLog();
  const client = new EngineClient({ script, log, fork, ...options });
  const stopped: EngineStopped[] = [];
  const events: EngineEvent[] = [];
  let started = 0;
  client.onStopped((info) => stopped.push(info));
  client.onEvent((event) => events.push(event));
  client.onStarted(() => started++);
  return { client, children, calls, log, stopped, events, started: () => started };
}

describe('EngineClient', () => {
  it('forks with advanced serialization and ELECTRON_RUN_AS_NODE', () => {
    const { client, calls, started } = setup();
    client.start();
    expect(client.running).toBe(true);
    expect(started()).toBe(1);
    expect(calls[0]?.options.serialization).toBe('advanced');
    expect(calls[0]?.options.env?.ELECTRON_RUN_AS_NODE).toBe('1');
    expect(calls[0]?.options.stdio).toEqual(['ignore', 'pipe', 'pipe', 'ipc']);
    client.start();
    expect(calls).toHaveLength(1);
  });

  it('pairs responses with requests', async () => {
    const { client, children } = setup();
    client.start();
    const child = children[0] as FakeChild;
    const pending = client.request('explain', { path: 'a' });
    const second = client.request('rescan', {});
    const [first, next] = child.sent as EngineRequest[];
    expect(first).toMatchObject({ method: 'explain', params: { path: 'a' } });
    child.reply({ id: next?.id, ok: false, error: 'nope' });
    child.reply({ id: first?.id, ok: true, result: { path: 'a', found: true } });
    await expect(pending).resolves.toEqual({ path: 'a', found: true });
    await expect(second).rejects.toThrow('nope');
  });

  it('forwards events and logs engine log events', () => {
    const { client, children, events, log } = setup();
    client.start();
    const child = children[0] as FakeChild;
    child.reply({ event: 'log', level: 'warn', message: 'careful' });
    child.reply({ event: 'status', data: { phase: 'ready' } });
    expect(events.map((e) => e.event)).toEqual(['log', 'status']);
    expect(log.lines).toContain('[engine] careful');
  });

  it('forwards stdout and stderr to the log', async () => {
    const { client, children, log } = setup();
    client.start();
    const child = children[0] as FakeChild;
    child.stdout.write('hello\nwor');
    child.stdout.end('ld\n');
    child.stderr.end('oops');
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(log.lines).toEqual(expect.arrayContaining(['[engine] hello', '[engine] world', '[engine] oops']));
  });

  it('rejects requests when not running', async () => {
    const { client } = setup();
    await expect(client.request('rescan', {})).rejects.toThrow('not running');
  });

  it('restarts after a crash and rejects pending requests', async () => {
    const { client, children, stopped, started } = setup();
    client.start();
    const pending = client.request('rescan', {});
    (children[0] as FakeChild).exit(1);
    await expect(pending).rejects.toThrow('stopped unexpectedly');
    expect(stopped).toEqual([{ expected: false, restarting: true }]);
    expect(children).toHaveLength(2);
    expect(started()).toBe(2);
    expect(client.running).toBe(true);
  });

  it('gives up after three restarts within a minute', () => {
    const { client, children, stopped } = setup();
    client.start();
    for (let i = 0; i < 4; i++) (children[i] as FakeChild).exit(1);
    expect(children).toHaveLength(4);
    expect(stopped.at(-1)).toMatchObject({ expected: false, restarting: false });
    expect(stopped.at(-1)?.error).toMatch(/several times/);
    expect(client.running).toBe(false);
    client.start();
    expect(children).toHaveLength(5);
  });

  it('stops on request without restarting', () => {
    const { client, children, stopped } = setup();
    client.start();
    client.stop();
    expect((children[0] as FakeChild).killed).toBe(true);
    expect(stopped).toEqual([{ expected: true, restarting: false }]);
    expect(children).toHaveLength(1);
  });

  it('stops after the idle time unless cancelled', () => {
    vi.useFakeTimers();
    const { client, children } = setup({ idleMs: 1000 });
    client.start();
    client.scheduleIdleStop();
    vi.advanceTimersByTime(500);
    client.cancelIdle();
    vi.advanceTimersByTime(1000);
    expect(client.running).toBe(true);
    client.scheduleIdleStop();
    vi.advanceTimersByTime(1000);
    expect(client.running).toBe(false);
    expect((children[0] as FakeChild).killed).toBe(true);
  });

  it('reports a missing script as an error instead of throwing', () => {
    const { client, stopped, calls } = setup();
    const missing = new EngineClient({
      script: path.join(path.dirname(script), 'missing.mjs'),
      log: quietLog(),
      fork: () => {
        throw new Error('must not fork');
      },
    });
    const errors: EngineStopped[] = [];
    missing.onStopped((info) => errors.push(info));
    missing.start();
    expect(missing.running).toBe(false);
    expect(errors[0]?.error).toMatch(/missing/);
    expect(stopped).toEqual([]);
    expect(calls).toEqual([]);
    client.dispose();
  });

  it('kills the child on dispose', () => {
    const { client, children } = setup();
    client.start();
    client.dispose();
    expect((children[0] as FakeChild).killed).toBe(true);
    client.start();
    expect(children).toHaveLength(1);
  });
});

describe('startPackRun', () => {
  const result: PackRunResult = {
    durationMs: 5,
    outputFiles: ['/r/out.xml'],
    totalFiles: 2,
    totalTokens: 100,
    totalCharacters: 400,
    topFiles: [],
    suspicious: [],
    skipped: [],
    gitDiffTokens: 0,
    gitLogTokens: 0,
    wantsClipboard: false,
  };
  const request = { type: 'pack' as const, root: '/r', config: {}, enableFileProcessors: false };

  function run() {
    const children: FakeChild[] = [];
    const args: (readonly string[])[] = [];
    const progress: string[] = [];
    const handle = startPackRun({
      script,
      fork: (_m, forkArgs) => {
        args.push(forkArgs);
        const child = new FakeChild();
        children.push(child);
        return child as unknown as ChildProcess;
      },
      log: quietLog(),
      request,
      onProgress: (message) => progress.push(message),
    });
    return { handle, child: children[0] as FakeChild, args, progress };
  }

  it('sends the request, reports progress and resolves with the result', async () => {
    const { handle, child, args, progress } = run();
    expect(args[0]).toEqual(['pack']);
    expect(child.sent[0]).toEqual(request);
    child.reply({ type: 'progress', message: 'Searching for files' });
    child.reply({ type: 'done', result });
    await expect(handle.result).resolves.toEqual(result);
    expect(progress).toEqual(['Searching for files']);
    expect(child.killed).toBe(true);
  });

  it('rejects with validation issues', async () => {
    const { handle, child } = run();
    child.reply({
      type: 'error',
      message: 'Invalid config',
      issues: [{ path: 'output.style', message: 'bad', severity: 'error' }],
    });
    const error = await handle.result.catch((e: PackRunError) => e);
    expect(error).toBeInstanceOf(PackRunError);
    expect((error as PackRunError).issues).toHaveLength(1);
  });

  it('marks a cancelled run', async () => {
    const { handle, child } = run();
    handle.cancel();
    const error = (await handle.result.catch((e: PackRunError) => e)) as PackRunError;
    expect(error.cancelled).toBe(true);
    expect(child.killed).toBe(true);
  });

  it('explains an early exit', async () => {
    const { handle, child } = run();
    child.exit(3);
    await expect(handle.result).rejects.toThrow(/code 3/);
  });

  it('fails cleanly without the runner script', async () => {
    const handle = startPackRun({
      script: path.join(path.dirname(script), 'nope.mjs'),
      fork: () => {
        throw new Error('must not fork');
      },
      log: quietLog(),
      request,
      onProgress: () => {},
    });
    await expect(handle.result).rejects.toThrow(/missing/);
  });
});
