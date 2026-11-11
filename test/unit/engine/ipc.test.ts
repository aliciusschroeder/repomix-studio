// End to end over IPC: the built dist/engine.mjs forked the way the host forks it, then the pack runner.
import { type ChildProcess, execFileSync, fork } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  EngineEvent,
  EngineMessage,
  EngineMethod,
  EngineMethods,
  ExplainRaw,
  PackRunnerMessage,
  PreviewResult,
  ProcessedResult,
} from '../../../src/shared/engineProtocol';
import { R_CUSTOM, T_PENDING } from '../../../src/shared/model';
import { makeFixture, removeFixture } from './fixture';
import { REPO, tempDir } from './helpers';

const ENGINE = path.join(REPO, 'dist/engine.mjs');

class Client {
  readonly child: ChildProcess;
  readonly events: EngineEvent[] = [];
  readonly output: string[] = [];
  private nextId = 1;
  private calls = new Map<number, { resolve(v: unknown): void; reject(e: Error): void }>();
  private listeners: (() => void)[] = [];

  constructor() {
    this.child = fork(ENGINE, [], { serialization: 'advanced', stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
    this.child.stdout?.on('data', (d: Buffer) => this.output.push(d.toString()));
    this.child.stderr?.on('data', (d: Buffer) => this.output.push(d.toString()));
    this.child.on('message', (m: EngineMessage) => {
      if ('id' in m) {
        const call = this.calls.get(m.id);
        this.calls.delete(m.id);
        if (m.ok) call?.resolve(m.result);
        else call?.reject(new Error(m.error));
        return;
      }
      this.events.push(m);
      for (const l of this.listeners) l();
    });
  }

  call<M extends EngineMethod>(method: M, params: Parameters<EngineMethods[M]>[0]): Promise<unknown> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.calls.set(id, { resolve, reject });
      this.child.send({ id, method, params });
    });
  }

  raw(message: unknown): Promise<unknown> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.calls.set(id, { resolve, reject });
      this.child.send({ ...(message as object), id });
    });
  }

  /** Resolves once no event has arrived for `ms` milliseconds. */
  async quiet(ms: number): Promise<void> {
    for (;;) {
      const count = this.events.length;
      await new Promise((resolve) => setTimeout(resolve, ms));
      if (this.events.length === count) return;
    }
  }

  waitFor<E extends EngineEvent>(test: (e: EngineEvent) => e is E, timeoutMs = 60_000): Promise<E> {
    return new Promise((resolve, reject) => {
      const check = () => {
        const hit = this.events.find(test);
        if (!hit) return false;
        clearTimeout(timer);
        this.listeners = this.listeners.filter((l) => l !== listener);
        resolve(hit);
        return true;
      };
      const listener = () => void check();
      const timer = setTimeout(() => reject(new Error('Timed out waiting for an engine event')), timeoutMs);
      if (!check()) this.listeners.push(listener);
    });
  }
}

type Ev<K extends EngineEvent['event']> = Extract<EngineEvent, { event: K }>;
const is =
  <K extends EngineEvent['event']>(kind: K, test: (e: Ev<K>) => boolean = () => true) =>
  (e: EngineEvent): e is Ev<K> =>
    e.event === kind && test(e as Ev<K>);

let fixture: { outer: string; proj: string };
let outDir: string;

beforeAll(() => {
  execFileSync(process.execPath, ['esbuild.mjs', '--only=engine'], { cwd: REPO, stdio: 'ignore' });
  fixture = makeFixture();
  outDir = tempDir('rs-ipc-out');
});
afterAll(() => {
  removeFixture(fixture.outer);
  fs.rmSync(outDir, { recursive: true, force: true });
});

describe('engine process', () => {
  let client: Client;
  beforeAll(() => {
    client = new Client();
  });
  afterAll(() => {
    if (client.child.connected) client.child.disconnect();
  });

  it('initializes', async () => {
    const result = (await client.call('init', {
      root: fixture.proj,
      cacheFile: path.join(outDir, 'cache.json'),
      options: { maxFiles: 100_000, countExcluded: 'exact', verify: true, autoMeasureMaxFiles: 0 },
    })) as { repomixVersion: string; nodeVersion: string };
    expect(result.repomixVersion).toBe('1.19.0');
    expect(result.nodeVersion).toBe(process.version);
  });

  it('configures and emits universe, scope and final tokens with typed arrays', async () => {
    const result = await client.call('configure', {
      rev: 7,
      config: { ignore: { customPatterns: ['docs'] }, security: { enableSecurityCheck: false } },
      rules: [
        { id: 'x0', list: 'ignore', pattern: 'docs', enabled: true },
        { id: 'x1', list: 'ignore', pattern: '**/*.ts', enabled: false },
      ],
    });
    expect(result).toEqual({ issues: [] });
    const universe = await client.waitFor(is('universe'));
    expect(universe.data.kinds).toBeInstanceOf(Uint8Array);
    expect(universe.data.sizes).toBeInstanceOf(Float64Array);
    expect(universe.data.paths).toContain('src/index.ts');
    const scope = await client.waitFor(is('scope', (e) => e.configRev === 7));
    expect(scope.data.flags).toBeInstanceOf(Uint16Array);
    expect(scope.data.levels).toBeInstanceOf(Uint8Array);
    expect(scope.data.rules.x0?.match).toBeInstanceOf(Uint8Array);
    expect(scope.data.rules.x1?.effect).toBeInstanceOf(Uint8Array);
    expect(scope.sources.map((s) => s.id).sort()).toEqual(
      ['defaults', 'dotignore', 'gitExclude', 'gitignore', 'outputFile', 'repomixignore'].sort(),
    );
    const tokens = await client.waitFor(
      is('tokens', (e) => e.data.rev === scope.data.rev && !e.data.states.includes(T_PENDING)),
    );
    expect(tokens.data.tokens).toBeInstanceOf(Uint32Array);
    expect(tokens.data.tokens[universe.data.paths.indexOf('src/index.ts')]).toBeGreaterThan(0);
    await client.waitFor(is('status', (e) => e.data.verify === 'ok'));
  });

  it('reports config issues and keeps the scope', async () => {
    const scopes = client.events.filter((e) => e.event === 'scope').length;
    const result = await client.call('configure', {
      rev: 8,
      config: { output: { style: 'yaml' as 'xml' } },
      rules: [],
    });
    expect(result).toEqual({ issues: [expect.objectContaining({ path: 'output.style', severity: 'error' })] });
    expect(client.events.filter((e) => e.event === 'scope').length).toBe(scopes);
  });

  it('previews, explains and processes', async () => {
    const preview = (await client.call('preview', { list: 'ignore', pattern: 'src/**' })) as PreviewResult;
    expect(preview.sets?.effect).toBeInstanceOf(Uint8Array);
    const explain = (await client.call('explain', { path: 'docs/guide.md' })) as ExplainRaw;
    expect(explain.reasons).toEqual([{ flag: R_CUSTOM, ruleId: 'x0', pattern: 'docs', via: 'docs' }]);
    const processed = (await client.call('processed', {
      path: 'src/index.ts',
      variant: { toggle: 'showLineNumbers' },
    })) as ProcessedResult;
    expect(processed.content).toBe('1: export const index = 1;');
    expect(processed.tokens).toBeGreaterThan(0);
  });

  it('measures a transform', async () => {
    await client.call('measure', { transform: 'showLineNumbers' });
    const done = await client.waitFor(
      is('transform', (e) => e.data.id === 'showLineNumbers' && e.data.state === 'done'),
    );
    expect(done.data.onTokens).toBeGreaterThan(done.data.offTokens);
  });

  it('loads script configs as plain objects, or reports the error', async () => {
    fs.writeFileSync(
      path.join(fixture.proj, 'repomix.config.ts'),
      "const style: string = 'markdown';\nexport default { output: { style }, ignore: { customPatterns: ['x'] } };\n",
    );
    fs.writeFileSync(path.join(fixture.proj, 'broken.config.ts'), 'export default {{;\n');
    expect(await client.call('loadScriptConfig', { file: 'repomix.config.ts' })).toEqual({
      config: { output: { style: 'markdown' }, ignore: { customPatterns: ['x'] } },
    });
    const broken = (await client.call('loadScriptConfig', { file: 'broken.config.ts' })) as { error?: string };
    expect(broken.error).toMatch(/broken\.config\.ts/);
  });

  it('answers unknown methods with an error and keeps running', async () => {
    await expect(client.raw({ method: 'nope', params: {} })).rejects.toThrow(/Unknown method/);
    await client.call('setOptions', { verify: false });
    await client.waitFor(is('status', (e) => e.data.verify === 'off'));
  });

  it('writes nothing to stdout or stderr', () => {
    expect(client.output.join('')).toBe('');
  });

  it('exits when the host disconnects and leaves the token cache behind', async () => {
    // Node never closes a channel that is disconnected while a message is half read (the deferred close waits
    // for a 'message' that is dropped), so the host must disconnect between messages or kill the process.
    await client.quiet(300);
    const exited = new Promise<number | null>((resolve) => client.child.once('exit', resolve));
    client.child.disconnect();
    expect(await exited).toBe(0);
    expect(JSON.parse(fs.readFileSync(path.join(outDir, 'cache.json'), 'utf8')).entries.length).toBeGreaterThan(0);
  });
});

describe('pack runner', () => {
  function pack(request: object): Promise<{ messages: PackRunnerMessage[]; code: number | null; output: string }> {
    const child = fork(ENGINE, ['pack'], { serialization: 'advanced', stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
    const messages: PackRunnerMessage[] = [];
    let output = '';
    child.stdout?.on('data', (d: Buffer) => (output += d.toString()));
    child.stderr?.on('data', (d: Buffer) => (output += d.toString()));
    child.on('message', (m: PackRunnerMessage) => messages.push(m));
    child.send({ type: 'pack', enableFileProcessors: false, ...request });
    return new Promise((resolve) => child.on('exit', (code) => resolve({ messages, code, output })));
  }

  it('packs and reports a result that matches the written file', { timeout: 120_000 }, async () => {
    const file = path.join(outDir, 'packed.xml');
    const { messages, code, output } = await pack({
      root: fixture.proj,
      config: { output: { copyToClipboard: true }, security: { enableSecurityCheck: false } },
      outputPathOverride: file,
    });
    expect(code).toBe(0);
    expect(output).toBe('');
    const progress = messages.filter((m) => m.type === 'progress');
    expect(progress.length).toBeGreaterThan(0);
    // biome-ignore lint/suspicious/noControlCharactersInRegex: checking that ANSI escapes were stripped
    expect(progress.some((m) => /\u001b\[/.test(m.message))).toBe(false);
    const done = messages.find((m) => m.type === 'done');
    if (done?.type !== 'done') throw new Error(JSON.stringify(messages.at(-1)));
    const text = fs.readFileSync(file, 'utf8');
    expect(done.result.outputFiles).toEqual([file]);
    expect(done.result.totalCharacters).toBe(text.length);
    expect(done.result.wantsClipboard).toBe(true);
    expect(done.result.totalFiles).toBeGreaterThan(10);
    const tops = done.result.topFiles.map((t) => t.tokens);
    expect(tops).toEqual([...tops].sort((a, b) => b - a));
    for (const top of done.result.topFiles) expect(text).toContain(`<file path="${top.path}">`);
  });

  it('lists every part of a split output', { timeout: 120_000 }, async () => {
    const { messages } = await pack({
      root: fixture.proj,
      config: { output: { filePath: path.join(outDir, 'split', 'part.xml'), splitOutput: 2500 } },
    });
    const done = messages.find((m) => m.type === 'done');
    if (done?.type !== 'done') throw new Error(JSON.stringify(messages.at(-1)));
    expect(done.result.outputFiles.length).toBeGreaterThan(1);
    for (const f of done.result.outputFiles) expect(fs.existsSync(f)).toBe(true);
  });

  it('reports config issues', async () => {
    const { messages, code } = await pack({ root: fixture.proj, config: { output: { splitOutput: -1 } } });
    expect(code).toBe(1);
    const error = messages.find((m) => m.type === 'error');
    expect(error).toMatchObject({ type: 'error', issues: [expect.objectContaining({ path: 'output.splitOutput' })] });
  });
});
