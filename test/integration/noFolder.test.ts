import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import type { TestApi } from '../../src/host/extension';
import { activate } from './helpers';

suite('Window without a folder', () => {
  let api: TestApi;

  suiteSetup(async () => {
    api = await activate();
    await api.idle();
  });

  test('reports that no folder is open', () => {
    const state = api.state();
    assert.equal(state.workspace.hasFolder, false);
    assert.equal(state.workspace.root, undefined);
    assert.deepEqual(state.workspace.candidates, []);
    assert.equal(state.source.kind, 'none');
    assert.equal(state.engine.phase, 'off');
  });

  test('commands do not throw', async () => {
    for (const command of [
      'repomixStudio.refresh',
      'repomixStudio.undo',
      'repomixStudio.redo',
      'repomixStudio.restartEngine',
      'repomixStudio.cancelPack',
    ]) {
      await vscode.commands.executeCommand(command);
    }
    assert.equal(api.state().engine.phase, 'off');
  });

  test('messages that need a folder answer with an error toast', async () => {
    const posted = await api.send({ type: 'set', path: 'output.compress', value: true });
    assert.equal(posted[0]?.type, 'toast');
  });

  test('the sidebar view still resolves', async () => {
    await vscode.commands.executeCommand('repomixStudio.panel.focus');
    const deadline = Date.now() + 10_000;
    while (!api.viewHtml('sidebar') && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
    assert.ok(api.viewHtml('sidebar')?.includes('data-view="sidebar"'));
  });
});
