// Small helpers for files the user opens or Repomix Studio reads and writes.
import * as vscode from 'vscode';

/** Opens a file in an editor, optionally beside the current one and at a 1-based line. */
export async function showFile(uri: vscode.Uri, options: { toSide?: boolean; line?: number } = {}): Promise<void> {
  const line = options.line && options.line > 0 ? options.line - 1 : undefined;
  await vscode.window.showTextDocument(uri, {
    preview: true,
    ...(options.toSide ? { viewColumn: vscode.ViewColumn.Beside } : {}),
    ...(line !== undefined ? { selection: new vscode.Range(line, 0, line, 0) } : {}),
  });
}

/** The file's text, or undefined when it does not exist or cannot be read. */
export async function readOptional(uri: vscode.Uri): Promise<string | undefined> {
  try {
    return new TextDecoder('utf-8').decode(await vscode.workspace.fs.readFile(uri));
  } catch {
    return undefined;
  }
}
