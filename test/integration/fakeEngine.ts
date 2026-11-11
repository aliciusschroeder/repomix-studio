// A stand-in for the engine process, injected through the controller's test seam. It knows a fixed file list,
// puts every file in scope and answers each method with a plausible result.
import { Emitter } from '../../src/host/emitter';
import type { EngineLike, EngineParams, EngineResult, EngineStopped } from '../../src/host/engineClient';
import type { EngineEvent, EngineMethod, ExplainRaw } from '../../src/shared/engineProtocol';
import { KIND_DIR, KIND_FILE, type RepomixConfig } from '../../src/shared/model';

export class FakeEngine implements EngineLike {
  running = false;
  readonly calls: { method: EngineMethod; params: unknown }[] = [];
  /** Config returned by `loadScriptConfig`. */
  scriptConfig: RepomixConfig = { include: ['x'] };
  private readonly events = new Emitter<EngineEvent>();
  private readonly started = new Emitter<void>();
  private readonly stopped = new Emitter<EngineStopped>();
  readonly onEvent = this.events.event;
  readonly onStarted = this.started.event;
  readonly onStopped = this.stopped.event;
  private root = '';

  constructor(private readonly paths: string[] = ['README.md', 'src', 'src/a.ts', 'src/b.ts']) {}

  start(): void {
    if (this.running) return;
    this.running = true;
    this.started.fire();
  }

  stop(): void {
    if (!this.running) return;
    this.running = false;
    this.stopped.fire({ expected: true, restarting: false });
  }

  scheduleIdleStop(): void {}

  cancelIdle(): void {}

  dispose(): void {
    this.stop();
  }

  private isDir(path: string): boolean {
    return this.paths.some((p) => p.startsWith(`${path}/`));
  }

  async request<M extends EngineMethod>(method: M, params: EngineParams<M>): Promise<EngineResult<M>> {
    this.calls.push({ method, params });
    return this.answer(method, params) as EngineResult<M>;
  }

  private answer(method: EngineMethod, params: unknown): unknown {
    switch (method) {
      case 'init':
        this.root = (params as EngineParams<'init'>).root;
        return { repomixVersion: '1.19.0', nodeVersion: process.version };
      case 'loadScriptConfig':
        return { config: this.scriptConfig };
      case 'configure': {
        const { rev } = params as EngineParams<'configure'>;
        // Emitted after the reply, like the real engine does.
        setTimeout(() => this.emitScope(rev), 0);
        return { issues: [] };
      }
      case 'explain': {
        const { path } = params as EngineParams<'explain'>;
        const raw: ExplainRaw = {
          path,
          found: this.paths.includes(path),
          isDir: this.isDir(path),
          flags: 0,
          tokenState: 2,
          tokens: 3,
          reasons: [],
          includedBy: [],
          siblings: {},
        };
        return raw;
      }
      case 'preview':
        return { universeRev: 1, sets: { match: new Uint8Array(1), effect: new Uint8Array(1) } };
      case 'processed':
        return { content: 'processed content\n', tokens: 2 };
      default:
        return undefined;
    }
  }

  private emitScope(configRev: number): void {
    if (!this.running) return;
    const n = this.paths.length;
    this.events.fire({
      event: 'universe',
      data: {
        rev: 1,
        root: this.root,
        paths: this.paths,
        kinds: Uint8Array.from(this.paths, (p) => (this.isDir(p) ? KIND_DIR : KIND_FILE)),
        sizes: new Float64Array(n),
        truncated: false,
      },
    });
    this.events.fire({
      event: 'scope',
      configRev,
      sources: [],
      data: {
        universeRev: 1,
        rev: configRev,
        flags: new Uint16Array(n),
        levels: new Uint8Array(n),
        rules: {},
        sources: {},
      },
    });
    this.events.fire({ event: 'status', data: { phase: 'ready', verify: 'ok' } });
  }
}
