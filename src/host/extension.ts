// Entry point. Activation is cheap: providers, commands and the controller are created, nothing is scanned.
// The engine starts when a Repomix Studio webview becomes visible, or right away with `scan.onStartup`.
import { fork } from 'node:child_process';
import * as vscode from 'vscode';
import type { StudioState } from '../shared/model';
import type { HostToWeb, ViewKind } from '../shared/protocol';
import { registerCommands } from './commands';
import { EngineClient, type EngineLike } from './engineClient';
import { createLog } from './log';
import { validateMessage } from './messages';
import { PackService } from './packService';
import { PREVIEW_SCHEME, PreviewProvider } from './preview';
import { Roots } from './roots';
import { Settings } from './settings';
import { StatusBar } from './statusBar';
import { Studio } from './studio';
import { ViewHub } from './views';

/** What the integration tests use. Not a public API. */
export interface TestApi {
  /** Handles a webview message as if a ready sidebar view sent it; resolves with what was posted back to it. */
  send(message: unknown): Promise<HostToWeb[]>;
  state(): StudioState;
  /** Waits until queued config changes are done. */
  idle(): Promise<void>;
  setEngine(create: () => EngineLike): void;
  setTrusted(value: boolean | undefined): Promise<void>;
  viewHtml(kind: ViewKind): string | undefined;
}

let studio: Studio | undefined;
let shutdown: (() => void) | undefined;

export function activate(context: vscode.ExtensionContext): TestApi | undefined {
  const log = createLog();
  const settings = new Settings();
  const roots = new Roots(context.workspaceState);
  const hub = new ViewHub(context.extensionUri, log, () => settings.values.scopeEditorLocation);
  const statusBar = new StatusBar(context.workspaceState);
  const engineScript = vscode.Uri.joinPath(context.extensionUri, 'dist', 'engine.mjs').fsPath;

  const preview = new PreviewProvider((relative, variant) => {
    if (!studio) return Promise.reject(new Error('Repomix Studio is not active.'));
    return studio.processed(relative, variant);
  });
  const pack = new PackService({
    log,
    script: engineScript,
    fork: () => fork,
    storage: context.globalStorageUri,
    settings: () => settings.values,
    isTrusted: () => studio?.isTrusted() ?? vscode.workspace.isTrusted,
    context: () => studio?.packContext(),
    viewVisible: () => hub.anyVisible,
  });
  const controller = new Studio({
    context,
    log,
    settings,
    roots,
    hub,
    pack,
    preview,
    statusBar,
    createEngine: () => new EngineClient({ script: engineScript, log, fork }),
  });
  studio = controller;
  shutdown = () => {
    pack.dispose();
    controller.dispose();
  };
  hub.setSink(controller);
  hub.register();

  context.subscriptions.push(
    log,
    settings,
    roots,
    statusBar,
    preview,
    pack,
    controller,
    hub,
    vscode.workspace.registerTextDocumentContentProvider(PREVIEW_SCHEME, preview),
    ...registerCommands({ studio: controller, hub, log, extensionId: context.extension.id }),
  );

  controller.activate().catch((error: Error) => log.error(`Activation failed: ${error.message}`));

  // The hooks below exist for the integration tests only; a normal install exports nothing.
  if (context.extensionMode !== vscode.ExtensionMode.Test) return undefined;
  return {
    send: async (message) => {
      const valid = validateMessage(message);
      if (!valid) throw new Error('Invalid message');
      const posted: HostToWeb[] = [];
      await controller.handleMessage(valid, {
        kind: 'sidebar',
        ready: true,
        visible: true,
        post: (m) => posted.push(m),
      });
      await controller.idle();
      return posted;
    },
    state: () => controller.buildState(),
    idle: async () => {
      await controller.idle();
      await new Promise((resolve) => setTimeout(resolve, 0));
    },
    setEngine: (create) => controller.replaceEngine(create),
    setTrusted: (value) => controller.setTrustOverride(value),
    viewHtml: (kind) => hub.lastHtml.get(kind),
  };
}

/** Kills the engine and any pack process right away rather than waiting for subscription disposal. */
export function deactivate(): void {
  shutdown?.();
  shutdown = undefined;
  studio = undefined;
}
