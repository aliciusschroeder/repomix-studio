// File watching (DESIGN §5.6): one watcher on the root, events coalesced for 400 ms. Changes to the config file
// itself are reported separately so the config can be reloaded.
import * as path from 'node:path';
import * as vscode from 'vscode';
import { CONFIG_FILE_NAMES } from '../shared/model';
import { relativeInside } from './paths';

const COALESCE_MS = 400;
/** Above this many changed paths a full rescan is cheaper than invalidating each one. */
export const MAX_PATHS = 500;

export interface WatchEvents {
  /** Absolute paths that changed, or undefined for "too many, rescan everything". */
  files(paths: string[] | undefined): void;
  configFile(): void;
}

const CONFIG_NAMES = new Set<string>(CONFIG_FILE_NAMES);

/** Inside `.git`, only `info/exclude` affects the scope; everything else there is churn from Git itself. */
const isRelevant = (relative: string): boolean =>
  !(relative === '.git' || relative.startsWith('.git/')) || relative === '.git/info/exclude';

export class RootWatcher implements vscode.Disposable {
  private readonly disposables: vscode.Disposable[] = [];
  private pending = new Set<string>();
  private overflow = false;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly root: string,
    watchFiles: boolean,
    private readonly events: WatchEvents,
  ) {
    const configWatcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(vscode.Uri.file(root), 'repomix.config.*'),
    );
    const onConfig = (uri: vscode.Uri) => {
      if (CONFIG_NAMES.has(path.basename(uri.fsPath))) this.events.configFile();
    };
    this.disposables.push(
      configWatcher,
      configWatcher.onDidChange(onConfig),
      configWatcher.onDidCreate(onConfig),
      configWatcher.onDidDelete(onConfig),
    );
    if (watchFiles) {
      const watcher = vscode.workspace.createFileSystemWatcher(
        new vscode.RelativePattern(vscode.Uri.file(root), '**/*'),
      );
      const onFile = (uri: vscode.Uri) => this.add(uri.fsPath);
      this.disposables.push(
        watcher,
        watcher.onDidChange(onFile),
        watcher.onDidCreate(onFile),
        watcher.onDidDelete(onFile),
      );
    }
  }

  private add(file: string): void {
    const relative = relativeInside(this.root, file);
    if (relative === undefined || !isRelevant(relative)) return;
    if (this.pending.size >= MAX_PATHS) this.overflow = true;
    else this.pending.add(file);
    this.timer ??= setTimeout(() => this.flush(), COALESCE_MS);
  }

  private flush(): void {
    this.timer = undefined;
    const paths = this.overflow ? undefined : [...this.pending];
    this.pending = new Set();
    this.overflow = false;
    this.events.files(paths);
  }

  dispose(): void {
    if (this.timer) clearTimeout(this.timer);
    for (const d of this.disposables) d.dispose();
  }
}
