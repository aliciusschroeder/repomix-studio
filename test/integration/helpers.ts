// Shared helpers for the integration tests (they run inside the VS Code extension host).
import { readFileSync } from 'node:fs';
import * as vscode from 'vscode';
import type { TestApi } from '../../src/host/extension';

export const EXTENSION_ID = 'aliciusschroeder.repomix-studio';

export async function activate(): Promise<TestApi> {
  const extension = vscode.extensions.getExtension<TestApi>(EXTENSION_ID);
  if (!extension) throw new Error(`Extension ${EXTENSION_ID} is not installed`);
  return extension.activate();
}

/** Polls until `check` returns a truthy value. */
export async function waitFor<T>(
  check: () => T | Promise<T>,
  what: string,
  timeoutMs = 10_000,
): Promise<NonNullable<T>> {
  const started = Date.now();
  for (;;) {
    const value = await check();
    if (value) return value as NonNullable<T>;
    if (Date.now() - started > timeoutMs) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

export const workspaceRoot = (index = 0): string => {
  const folder = vscode.workspace.workspaceFolders?.[index];
  if (!folder) throw new Error('No workspace folder is open');
  return folder.uri.fsPath;
};

export const readText = (file: string): string => readFileSync(file, 'utf8');

/** Sets a `repomixStudio.*` setting for the workspace and waits until the extension has seen it. */
export async function setSetting(key: string, value: unknown): Promise<void> {
  const changed = new Promise<void>((resolve) => {
    const subscription = vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration(`repomixStudio.${key}`)) {
        subscription.dispose();
        resolve();
      }
    });
  });
  await vscode.workspace.getConfiguration('repomixStudio').update(key, value, vscode.ConfigurationTarget.Workspace);
  await changed;
}
