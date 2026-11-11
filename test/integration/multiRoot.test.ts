import * as assert from 'node:assert/strict';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { TestApi } from '../../src/host/extension';
import { FakeEngine } from './fakeEngine';
import { activate, waitFor, workspaceRoot } from './helpers';

suite('Workspace with two folders', () => {
  let api: TestApi;

  suiteSetup(async () => {
    api = await activate();
    api.setEngine(() => new FakeEngine());
    await waitFor(() => api.state().workspace.candidates.length >= 3, 'the root candidates');
  });

  test('offers both folders and the nested config folder, not node_modules', () => {
    const { candidates, root } = api.state().workspace;
    assert.deepEqual(
      candidates.map((c) => [c.label, c.configFile]),
      [
        ['alpha', undefined],
        ['beta', undefined],
        ['beta/packages/api', 'repomix.config.json'],
      ],
    );
    assert.equal(root?.path, workspaceRoot(0));
  });

  test('switches the root and remembers it', async () => {
    const nested = path.join(workspaceRoot(1), 'packages', 'api');
    await vscode.commands.executeCommand('repomixStudio.useFolderAsRoot', vscode.Uri.file(nested));
    await waitFor(() => api.state().workspace.root?.path === nested, 'the new root');
    await waitFor(() => api.state().source.kind === 'file', 'the nested config');
    assert.equal(api.state().source.path, path.join(nested, 'repomix.config.json'));
  });

  test('a resource outside the root is not changed', async () => {
    const outside = vscode.Uri.file(path.join(workspaceRoot(0), 'src', 'a.ts'));
    const before = JSON.stringify(api.state().config);
    // The command answers with a non-modal message offering to switch the root; nothing is edited.
    await vscode.commands.executeCommand('repomixStudio.excludePath', outside, [outside]);
    assert.equal(JSON.stringify(api.state().config), before);
  });
});
