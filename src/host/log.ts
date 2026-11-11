import * as vscode from 'vscode';
import type { Logger } from './emitter';

/** The "Repomix Studio" log channel. */
export function createLog(): vscode.LogOutputChannel & Logger {
  return vscode.window.createOutputChannel('Repomix Studio', { log: true });
}
