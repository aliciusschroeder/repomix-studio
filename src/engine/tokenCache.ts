// Persistent token counts per file, keyed by (path, size, mtime, processing signature) (DESIGN §4.4).
import fs from 'node:fs';
import path from 'node:path';

const VERSION = 1;
const MAX_ENTRIES = 200_000;

export interface CachedCount {
  tokens: number;
  /** T_* state. */
  state: number;
}

interface CacheFile {
  version: number;
  entries: [string, number, number][];
}

export const cacheKey = (relPath: string, size: number, mtimeMs: number, signature: string): string =>
  `${relPath}\u0000${size}\u0000${mtimeMs}\u0000${signature}`;

interface Entry extends CachedCount {
  /** Recency stamp; eviction drops the smallest. */
  used: number;
}

/**
 * In-memory map with least-recently-used eviction, written to disk atomically (temp file + rename) a while after
 * the last change. A missing, foreign or corrupt file simply starts an empty cache.
 */
export class TokenCache {
  private readonly map = new Map<string, Entry>();
  private clock = 0;
  private timer: NodeJS.Timeout | undefined;
  private dirty = false;

  constructor(
    private readonly file: string | undefined,
    private readonly maxEntries = MAX_ENTRIES,
    private readonly debounceMs = 2000,
    private readonly onError: (message: string) => void = () => {},
  ) {}

  async load(): Promise<void> {
    if (!this.file) return;
    let text: string;
    try {
      text = await fs.promises.readFile(this.file, 'utf8');
    } catch {
      return;
    }
    try {
      const parsed = JSON.parse(text) as CacheFile;
      if (parsed?.version !== VERSION || !Array.isArray(parsed.entries)) return;
      // Entries are stored oldest first, so their order restores the recency stamps.
      for (const entry of parsed.entries) {
        if (!Array.isArray(entry) || typeof entry[0] !== 'string') continue;
        const [key, tokens, state] = entry;
        if (Number.isFinite(tokens) && Number.isFinite(state)) this.map.set(key, { tokens, state, used: ++this.clock });
      }
      this.evict();
    } catch {
      this.onError(`Ignoring unreadable token cache ${this.file}`);
    }
  }

  /** A hit only refreshes a stamp: reordering the Map on every hit costs too much for a whole universe. */
  get(key: string): CachedCount | undefined {
    const hit = this.map.get(key);
    if (hit) hit.used = ++this.clock;
    return hit;
  }

  set(key: string, value: CachedCount): void {
    this.map.set(key, { tokens: value.tokens, state: value.state, used: ++this.clock });
    this.evict();
    this.dirty = true;
    this.schedule();
  }

  /** Drops the least recently used tenth once the cap is exceeded, so eviction runs rarely. */
  private evict(): void {
    if (this.map.size <= this.maxEntries) return;
    const target = Math.floor(this.maxEntries * 0.9);
    const byAge = [...this.map].sort((a, b) => a[1].used - b[1].used);
    for (let i = 0; i < byAge.length - target; i++) this.map.delete((byAge[i] as [string, Entry])[0]);
  }

  private schedule(): void {
    if (!this.file || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.flush();
    }, this.debounceMs);
    this.timer.unref();
  }

  private serialize(): string {
    const entries: [string, number, number][] = [...this.map]
      .sort((a, b) => a[1].used - b[1].used)
      .map(([key, v]) => [key, v.tokens, v.state]);
    return JSON.stringify({ version: VERSION, entries } satisfies CacheFile);
  }

  /** Writes the cache now (temp file + rename, so a crash never leaves half a file). */
  async flush(): Promise<void> {
    if (!this.file || !this.dirty) return;
    this.dirty = false;
    const temp = `${this.file}.${process.pid}.tmp`;
    try {
      await fs.promises.mkdir(path.dirname(this.file), { recursive: true });
      await fs.promises.writeFile(temp, this.serialize());
      await fs.promises.rename(temp, this.file);
    } catch (error) {
      this.dirty = true;
      this.onError(`Could not write token cache: ${error instanceof Error ? error.message : String(error)}`);
      await fs.promises.rm(temp, { force: true }).catch(() => {});
    }
  }

  /** Synchronous flush for process exit, when no further turn of the event loop is guaranteed. */
  flushSync(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    if (!this.file || !this.dirty) return;
    this.dirty = false;
    const temp = `${this.file}.${process.pid}.tmp`;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(temp, this.serialize());
      fs.renameSync(temp, this.file);
    } catch {
      fs.rmSync(temp, { force: true });
    }
  }

  dispose(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }
}
