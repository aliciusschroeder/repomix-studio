// The two webviews (DESIGN §5.4): the sidebar view `repomixStudio.panel` and the single Scope Editor tab.
// The hub tracks every connected webview, validates incoming messages and broadcasts outgoing ones.
import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';
import type { HostToWeb, ViewKind, WebToHost } from '../shared/protocol';
import type { Logger } from './emitter';
import { makeNonce, renderWebviewHtml } from './html';
import { validateMessage } from './messages';

export const PANEL_VIEW_ID = 'repomixStudio.panel';
export const SCOPE_EDITOR_ID = 'repomixStudio.scopeEditor';

export interface ViewClient {
  readonly kind: ViewKind;
  /** True between the webview's `ready` and the next time its document is destroyed. */
  ready: boolean;
  readonly visible: boolean;
  post(message: HostToWeb): void;
}

/** The controller side of the hub. */
export interface ViewSink {
  clientReady(client: ViewClient): void;
  message(message: WebToHost, client: ViewClient): void;
  /** A webview was shown, hidden or closed. */
  visibilityChanged(): void;
}

interface Host {
  readonly visible: boolean;
  readonly onDidChangeVisibility: vscode.Event<unknown>;
  readonly onDidDispose: vscode.Event<void>;
}

class Client implements ViewClient {
  ready = false;
  constructor(
    readonly kind: ViewKind,
    readonly webview: vscode.Webview,
    private readonly host: Host,
    private readonly log: Logger,
  ) {}

  get visible(): boolean {
    return this.host.visible;
  }

  post(message: HostToWeb): void {
    if (!this.ready) return;
    this.webview.postMessage(message).then(
      (delivered) => {
        if (!delivered) this.log.debug(`Message ${message.type} was not delivered to the ${this.kind} view`);
      },
      (error: Error) => this.log.warn(`Could not post ${message.type} to the ${this.kind} view: ${error.message}`),
    );
  }
}

export class ViewHub implements vscode.WebviewViewProvider, vscode.WebviewPanelSerializer, vscode.Disposable {
  private readonly clients = new Set<Client>();
  private sink: ViewSink | undefined;
  private panel: vscode.WebviewPanel | undefined;
  private readonly disposables: vscode.Disposable[] = [];
  /** The last HTML set per view kind (read by the integration tests). */
  readonly lastHtml = new Map<ViewKind, string>();

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly log: Logger,
    /** `repomixStudio.ui.scopeEditorLocation`, read each time the tab is created. */
    private readonly editorLocation: () => 'active' | 'beside' = () => 'active',
  ) {}

  setSink(sink: ViewSink): void {
    this.sink = sink;
  }

  private get distUri(): vscode.Uri {
    return vscode.Uri.joinPath(this.extensionUri, 'dist');
  }

  private webviewOptions(): vscode.WebviewOptions {
    return { enableScripts: true, localResourceRoots: [this.distUri] };
  }

  private renderHtml(webview: vscode.Webview, kind: ViewKind): string {
    const asset = (name: string) => webview.asWebviewUri(vscode.Uri.joinPath(this.distUri, name)).toString();
    const html = renderWebviewHtml(
      kind,
      {
        cspSource: webview.cspSource,
        nonce: makeNonce((size) => randomBytes(size)),
        codiconCss: asset('codicon.css'),
        webviewCss: asset('webview.css'),
        webviewJs: asset('webview.js'),
      },
      kind === 'editor' ? vscode.l10n.t('Scope Editor') : 'Repomix Studio',
    );
    this.lastHtml.set(kind, html);
    return html;
  }

  private attach(kind: ViewKind, webview: vscode.Webview, host: Host): void {
    const client = new Client(kind, webview, host, this.log);
    this.clients.add(client);
    const subscriptions: vscode.Disposable[] = [
      webview.onDidReceiveMessage((raw: unknown) => this.receive(client, raw)),
      host.onDidChangeVisibility(() => {
        // Without retainContextWhenHidden the document is destroyed while hidden; it sends `ready` again.
        if (!host.visible) client.ready = false;
        this.sink?.visibilityChanged();
      }),
    ];
    host.onDidDispose(() => {
      client.ready = false;
      this.clients.delete(client);
      for (const s of subscriptions) s.dispose();
      this.sink?.visibilityChanged();
    });
    webview.html = this.renderHtml(webview, kind);
    this.sink?.visibilityChanged();
  }

  private receive(client: Client, raw: unknown): void {
    const message = validateMessage(raw);
    if (!message) {
      const type = typeof raw === 'object' && raw !== null ? String((raw as { type?: unknown }).type) : typeof raw;
      this.log.warn(`Ignored an invalid message from the ${client.kind} view (type ${type})`);
      return;
    }
    if (message.type === 'ready') {
      client.ready = true;
      this.sink?.clientReady(client);
      return;
    }
    this.sink?.message(message, client);
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    view.webview.options = this.webviewOptions();
    this.attach('sidebar', view.webview, {
      get visible() {
        return view.visible;
      },
      onDidChangeVisibility: view.onDidChangeVisibility,
      onDidDispose: view.onDidDispose,
    });
  }

  async deserializeWebviewPanel(panel: vscode.WebviewPanel): Promise<void> {
    this.adoptPanel(panel);
  }

  /** Reveals the Scope Editor, creating it when needed. */
  openScopeEditor(): vscode.WebviewPanel {
    if (this.panel) {
      this.panel.reveal();
      return this.panel;
    }
    const panel = vscode.window.createWebviewPanel(
      SCOPE_EDITOR_ID,
      vscode.l10n.t('Scope Editor'),
      this.editorLocation() === 'beside' ? vscode.ViewColumn.Beside : vscode.ViewColumn.Active,
      {
        ...this.webviewOptions(),
        enableFindWidget: true,
      },
    );
    this.adoptPanel(panel);
    return panel;
  }

  private adoptPanel(panel: vscode.WebviewPanel): void {
    this.panel = panel;
    panel.webview.options = this.webviewOptions();
    panel.onDidDispose(() => {
      if (this.panel === panel) this.panel = undefined;
    });
    this.attach('editor', panel.webview, {
      get visible() {
        return panel.visible;
      },
      onDidChangeVisibility: panel.onDidChangeViewState,
      onDidDispose: panel.onDidDispose,
    });
  }

  get hasScopeEditor(): boolean {
    return this.panel !== undefined;
  }

  /** Sends a message to every webview that is ready. */
  broadcast(message: HostToWeb): void {
    for (const client of this.clients) client.post(message);
  }

  get readyClients(): ViewClient[] {
    return [...this.clients].filter((c) => c.ready);
  }

  get anyVisible(): boolean {
    return [...this.clients].some((c) => c.visible);
  }

  /** True when the sidebar view is on screen. */
  get sidebarVisible(): boolean {
    return [...this.clients].some((c) => c.kind === 'sidebar' && c.visible);
  }

  register(): void {
    this.disposables.push(
      vscode.window.registerWebviewViewProvider(PANEL_VIEW_ID, this),
      vscode.window.registerWebviewPanelSerializer(SCOPE_EDITOR_ID, this),
    );
  }

  dispose(): void {
    for (const d of this.disposables) d.dispose();
    this.panel?.dispose();
    this.clients.clear();
  }
}
