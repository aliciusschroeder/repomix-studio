import * as assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { TestApi } from '../../src/host/extension';
import { REPOMIX_SCHEMA_URL } from '../../src/shared/model';
import { FakeEngine } from './fakeEngine';
import { activate, readText, setSetting, waitFor, workspaceRoot } from './helpers';

suite('Workspace without a config file', () => {
  let api: TestApi;
  let configFile: string;

  suiteSetup(async () => {
    api = await activate();
    api.setEngine(() => new FakeEngine());
    configFile = path.join(workspaceRoot(), 'repomix.config.json');
    await waitFor(() => api.state().workspace.root, 'the root');
  });

  test('reports that there is no config', () => {
    const state = api.state();
    assert.equal(state.source.kind, 'none');
    assert.equal(state.pending.mode, 'session');
    assert.deepEqual(state.config, {});
  });

  test('with createFile "never", changes stay in the session', async () => {
    await setSetting('config.createFile', 'never');
    await api.send({ type: 'set', path: 'output.style', value: 'markdown' });
    assert.equal(existsSync(configFile), false);
    assert.deepEqual(api.state().pending, { mode: 'session', count: 1 });
    assert.equal(api.state().config.output?.style, 'markdown');
  });

  test('creating the config file keeps the session changes, and Undo removes the file', async () => {
    await api.send({ type: 'config', action: 'create' });
    await waitFor(() => existsSync(configFile), 'the new file');
    const created = JSON.parse(readText(configFile));
    assert.equal(created.$schema, REPOMIX_SCHEMA_URL);
    assert.equal(created.output.style, 'markdown');
    assert.equal(api.state().source.kind, 'file');
    assert.equal(api.state().pending.count, 0);

    await api.send({ type: 'config', action: 'undo' });
    assert.equal(existsSync(configFile), false);
    assert.equal(api.state().source.kind, 'none');
    assert.deepEqual(api.state().pending, { mode: 'session', count: 1 });
    await api.send({ type: 'config', action: 'discard' });
    assert.equal(api.state().pending.count, 0);
  });

  test('with createFile "always", the first change creates the file', async () => {
    await setSetting('config.createFile', 'always');
    await api.send({ type: 'set', path: 'output.compress', value: true });
    await waitFor(() => existsSync(configFile), 'the new file');
    assert.deepEqual(JSON.parse(readText(configFile)), {
      $schema: REPOMIX_SCHEMA_URL,
      output: { compress: true },
    });
    assert.equal(api.state().source.kind, 'file');
    assert.equal(api.state().pending.mode, 'auto');
  });

  test('budget.set writes and removes output.tokenBudget', async () => {
    await api.send({ type: 'budget.set', limit: 128000 });
    assert.equal(JSON.parse(readText(configFile)).output.tokenBudget, 128000);
    assert.deepEqual(api.state().budget, { limit: 128000, source: 'config', warnAt: 0.8 });
    await api.send({ type: 'budget.set', limit: 0 });
    assert.equal(JSON.parse(readText(configFile)).output.tokenBudget, undefined);
    await setSetting('budget.fallbackLimit', 5000);
    assert.deepEqual(api.state().budget, { limit: 5000, source: 'setting', warnAt: 0.8 });
  });

  // Regression for #6. The file is deleted and created again while an editor has it open, then written straight
  // away. Writes used to save the editor's document whenever its text matched the disk, but VS Code can hold that
  // text with the modification time of an earlier write, and then refused the save with "File Modified Since". The
  // failed save also left the edit behind as unsaved changes that later writes built on. Whether VS Code falls behind
  // depends on timing, so the pause before the writes varies; the save count checks the cause deterministically.
  test('writes right after the file was deleted and created again are saved', async () => {
    let saves = 0;
    const listener = vscode.workspace.onWillSaveTextDocument((event) => {
      if (event.document.uri.fsPath === vscode.Uri.file(configFile).fsPath) saves++;
    });
    /** Sends `message`, then checks that no error was shown and what the file holds (`false`: no file). */
    const expect = async (message: unknown, file: object | false | undefined, what: string) => {
      const posted = await api.send(message);
      const errors = posted.filter((m) => m.type === 'toast' && m.toast.kind === 'error');
      assert.deepEqual(errors, [], `${what}: no error`);
      if (file === false) assert.equal(existsSync(configFile), false, what);
      else if (file) assert.deepEqual(JSON.parse(readText(configFile)), file, what);
    };
    // createFile is still "always" from the tests above.
    try {
      for (let round = 1; round <= 40; round++) {
        await vscode.window.showTextDocument(vscode.Uri.file(configFile), { preview: true });
        const output = { topFilesLength: 100 + round };
        // Undo the two budget writes, then the change that created the file, which deletes it again.
        for (let i = 0; i < 2; i++) await expect({ type: 'config', action: 'undo' }, undefined, `round ${round}: undo`);
        await expect({ type: 'config', action: 'undo' }, false, `round ${round}: undo removes the file`);
        await expect(
          { type: 'set', path: 'output.topFilesLength', value: output.topFilesLength },
          { $schema: REPOMIX_SCHEMA_URL, output },
          `round ${round}: create`,
        );
        await new Promise((resolve) => setTimeout(resolve, (round % 20) * 10));
        await expect(
          { type: 'budget.set', limit: 1000 + round },
          { $schema: REPOMIX_SCHEMA_URL, output: { ...output, tokenBudget: 1000 + round } },
          `round ${round}: first write`,
        );
        await expect(
          { type: 'budget.set', limit: 0 },
          { $schema: REPOMIX_SCHEMA_URL, output },
          `round ${round}: second write`,
        );
      }
    } finally {
      listener.dispose();
    }
    assert.equal(saves, 0, 'an editor without unsaved changes is not saved; the file is written directly');
  });

  test('a write keeps unsaved changes in an open editor and saves them with it', async () => {
    const editor = await vscode.window.showTextDocument(vscode.Uri.file(configFile));
    const document = editor.document;
    // Waits for VS Code to reload the editor from the last direct write, so the save below cannot conflict.
    await waitFor(() => document.getText() === readText(configFile), 'the editor to load the file');
    await editor.edit((edit) => edit.insert(document.positionAt(document.getText().lastIndexOf('}')), '  // mine\n'));
    assert.equal(document.isDirty, true);
    await api.send({ type: 'budget.set', limit: 2000 });
    assert.equal(document.isDirty, false);
    const text = readText(configFile);
    assert.match(text, /\/\/ mine/);
    assert.match(text, /"tokenBudget": 2000/);
  });
});
