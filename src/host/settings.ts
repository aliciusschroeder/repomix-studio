// Typed access to the `repomixStudio.*` settings with a change event.
import * as vscode from 'vscode';
import type { EngineOptions } from '../shared/engineProtocol';
import type { UiPrefs } from '../shared/model';
import { engineOptionsOf, readSettings, type StudioSettings, uiPrefsOf } from './settingsModel';

export class Settings implements vscode.Disposable {
  private current: StudioSettings;
  private readonly changed = new vscode.EventEmitter<StudioSettings>();
  /** Fires with the new values when any `repomixStudio.*` setting changes. */
  readonly onDidChange = this.changed.event;
  private readonly subscription: vscode.Disposable;

  constructor() {
    this.current = Settings.read();
    this.subscription = vscode.workspace.onDidChangeConfiguration((event) => {
      if (!event.affectsConfiguration('repomixStudio')) return;
      this.current = Settings.read();
      this.changed.fire(this.current);
    });
  }

  private static read(): StudioSettings {
    const config = vscode.workspace.getConfiguration('repomixStudio');
    return readSettings((key) => config.get(key));
  }

  get values(): StudioSettings {
    return this.current;
  }

  get prefs(): UiPrefs {
    return uiPrefsOf(this.current);
  }

  get engineOptions(): EngineOptions {
    return engineOptionsOf(this.current);
  }

  dispose(): void {
    this.subscription.dispose();
    this.changed.dispose();
  }
}
