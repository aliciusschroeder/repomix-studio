import * as assert from 'node:assert/strict';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { EngineClient } from '../../src/host/engineClient';
import type { TestApi } from '../../src/host/extension';
import { FakeEngine } from './fakeEngine';
import { activate, EXTENSION_ID, readText, setSetting, waitFor, workspaceRoot } from './helpers';

suite('Workspace with repomix.config.json', () => {
  let api: TestApi;
  let configFile: string;
  let original: string;
  const engine = new FakeEngine();

  suiteSetup(async () => {
    api = await activate();
    configFile = path.join(workspaceRoot(), 'repomix.config.json');
    original = readText(configFile);
    await waitFor(() => api.state().source.kind === 'file', 'the config to load');
  });

  test('activates and reads the config', () => {
    const state = api.state();
    assert.equal(state.workspace.hasFolder, true);
    assert.equal(state.workspace.root?.path, workspaceRoot());
    assert.equal(state.source.fileName, 'repomix.config.json');
    assert.equal(state.source.format, 'json');
    assert.deepEqual(state.config.include, ['src/**', 'README.md']);
    assert.deepEqual(
      state.rules.map((r) => [r.list, r.pattern, r.enabled]),
      [
        ['include', 'src/**', true],
        ['include', 'README.md', true],
      ],
    );
    assert.equal(state.pending.mode, 'auto');
    assert.equal(state.budget.source, 'none');
  });

  test('registers every contributed command', async () => {
    const extension = vscode.extensions.getExtension(EXTENSION_ID);
    assert.ok(extension);
    const contributed = (extension.packageJSON.contributes.commands as { command: string }[]).map((c) => c.command);
    const registered = new Set(await vscode.commands.getCommands(true));
    const missing = contributed.filter((command) => !registered.has(command));
    assert.deepEqual(missing, []);
    assert.ok(contributed.length > 30);
  });

  test('resolves the sidebar view with CSP, nonce and the three assets', async () => {
    await vscode.commands.executeCommand('repomixStudio.panel.focus');
    const html = await waitFor(() => api.viewHtml('sidebar'), 'the sidebar view');
    const csp = /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/.exec(html)?.[1] ?? '';
    const nonce = /script-src 'nonce-([A-Za-z0-9]+)'/.exec(csp)?.[1];
    assert.ok(nonce, 'CSP carries a nonce');
    assert.match(csp, /default-src 'none'/);
    assert.match(csp, /style-src [^;]+; font-src [^;]+; img-src [^;]+ data:/);
    assert.ok(html.includes(`<script nonce="${nonce}"`), 'script tag uses the nonce');
    for (const asset of ['dist/codicon.css', 'dist/webview.css', 'dist/webview.js']) {
      assert.ok(html.includes(asset), `loads ${asset}`);
    }
    assert.ok(html.includes('<body data-view="sidebar">'));
  });

  test('opens the Scope Editor tab', async () => {
    await vscode.commands.executeCommand('repomixStudio.openScopeEditor');
    const html = await waitFor(() => api.viewHtml('editor'), 'the scope editor');
    assert.ok(html.includes('<body data-view="editor">'));
  });

  test('a missing engine script is a clean error state', async () => {
    api.setEngine(
      () =>
        new EngineClient({
          script: path.join(workspaceRoot(), 'no-such-engine.mjs'),
          log: { trace() {}, debug() {}, info() {}, warn() {}, error() {} },
          fork: () => {
            throw new Error('must not fork');
          },
        }),
    );
    const state = await waitFor(() => (api.state().engine.phase === 'error' ? api.state() : undefined), 'the error');
    assert.match(state.engine.error ?? '', /missing/);
    const posted = await api.send({ type: 'preview', reqId: 1, list: 'ignore', pattern: '*.log' });
    assert.equal(posted[0]?.type, 'preview');
  });

  test('config edits keep comments and can be undone', async () => {
    api.setEngine(() => engine);
    await waitFor(() => api.state().engine.phase === 'ready', 'the fake engine');
    await api.send({ type: 'set', path: 'output.compress', value: true });
    const edited = readText(configFile);
    assert.ok(edited.includes('// Files to pack'));
    assert.ok(edited.includes('// keep XML'));
    assert.match(edited, /"compress": true/);
    assert.equal(api.state().config.output?.compress, true);
    assert.equal(api.state().history.canUndo, true);
    assert.ok(engine.calls.some((c) => c.method === 'configure'));

    await api.send({ type: 'config', action: 'undo' });
    assert.equal(readText(configFile), original);
    assert.equal(api.state().history.canRedo, true);
    await api.send({ type: 'config', action: 'redo' });
    assert.match(readText(configFile), /"compress": true/);
    await api.send({ type: 'config', action: 'undo' });
    assert.equal(readText(configFile), original);
  });

  test('switching a rule off removes it from the file and keeps it in the panel', async () => {
    const rule = api.state().rules.find((r) => r.pattern === 'src/**');
    assert.ok(rule);
    await api.send({ type: 'rule.toggle', id: rule.id, enabled: false });
    assert.ok(!readText(configFile).includes('"src/**"'));
    const off = api.state().rules.find((r) => r.id === rule.id);
    assert.equal(off?.enabled, false);
    await api.send({ type: 'rule.toggle', id: rule.id, enabled: true });
    assert.equal(readText(configFile), original);
    assert.equal(api.state().rules[0]?.id, rule.id);
  });

  test('hints can be dismissed on one rule, brought back, and hidden by kind', async () => {
    await api.send({ type: 'rule.add', list: 'include', pattern: '*.md' });
    const hintsOf = () =>
      api
        .state()
        .rules.find((r) => r.pattern === '*.md')
        ?.hints.map((h) => h.code);
    const rule = api.state().rules.find((r) => r.pattern === '*.md');
    assert.ok(rule);
    assert.deepEqual(hintsOf(), ['root-only']);
    try {
      await api.send({ type: 'hint.dismiss', id: rule.id, hintCode: 'root-only' });
      assert.deepEqual(hintsOf(), []);
      assert.match(readText(configFile), /"\*\.md"/, 'dismissing leaves the config alone');

      await vscode.commands.executeCommand('repomixStudio.showDismissedHints');
      assert.deepEqual(hintsOf(), ['root-only']);

      await setSetting('scope.hiddenHints', ['root-only']);
      assert.deepEqual(hintsOf(), []);
      assert.deepEqual(api.state().prefs.hiddenHints, ['root-only']);
    } finally {
      await setSetting('scope.hiddenHints', undefined);
      await api.send({ type: 'config', action: 'undo' });
    }
    assert.equal(readText(configFile), original);
  });

  test('a tree tick applies the primary action and can be undone', async () => {
    await api.send({ type: 'tree.toggle', reqId: 7, path: 'src/a.ts', isDir: false, include: false });
    assert.deepEqual(api.state().config.ignore?.customPatterns, ['src/a.ts']);
    assert.match(readText(configFile), /"customPatterns"/);
    assert.equal(api.state().history.undoLabel, 'Exclude src/a.ts');
    await api.send({ type: 'config', action: 'undo' });
    assert.equal(readText(configFile), original);
  });

  test('explain answers with actions', async () => {
    const posted = await api.send({ type: 'explain', reqId: 3, path: 'src/b.ts' });
    const reply = posted.find((m) => m.type === 'explain');
    assert.ok(reply && reply.type === 'explain');
    assert.equal(reply.reqId, 3);
    assert.equal(reply.result.included, true);
    assert.equal(reply.result.actions.find((a) => a.primary)?.id, 'exclude.custom');
  });

  test('paths outside the root are refused', async () => {
    const posted = await api.send({ type: 'open', target: { what: 'file', path: '../outside.txt' } });
    assert.equal(posted[0]?.type, 'toast');
    assert.equal(readText(configFile), original);
  });

  test('manual write mode stages changes until saved', async () => {
    await setSetting('config.writeMode', 'manual');
    try {
      await api.send({ type: 'set', path: 'output.removeComments', value: true });
      assert.equal(readText(configFile), original);
      assert.deepEqual(api.state().pending, { mode: 'manual', count: 1 });
      assert.equal(api.state().config.output?.removeComments, true);
      await api.send({ type: 'config', action: 'save' });
      assert.match(readText(configFile), /"removeComments": true/);
      assert.ok(readText(configFile).includes('// Files to pack'));
      assert.equal(api.state().pending.count, 0);
    } finally {
      await setSetting('config.writeMode', undefined);
      await vscode.workspace.fs.writeFile(vscode.Uri.file(configFile), new TextEncoder().encode(original));
      await waitFor(() => api.state().config.output?.removeComments === undefined, 'the restored config');
    }
  });

  test('an external edit reloads the config and clears the history', async () => {
    await api.send({ type: 'set', path: 'output.compress', value: true });
    assert.equal(api.state().history.canUndo, true);
    const external = original.replace('"xml"', '"markdown"');
    await vscode.workspace.fs.writeFile(vscode.Uri.file(configFile), new TextEncoder().encode(external));
    await waitFor(() => api.state().config.output?.style === 'markdown', 'the reload');
    assert.equal(api.state().history.canUndo, false);
    await vscode.workspace.fs.writeFile(vscode.Uri.file(configFile), new TextEncoder().encode(original));
    await waitFor(() => api.state().config.output?.style === 'xml', 'the second reload');
  });

  test('the diff preview shows processed content', async () => {
    await api.send({ type: 'diff', path: 'src/a.ts', transform: 'current' });
    const document = await waitFor(
      () => vscode.workspace.textDocuments.find((d) => d.uri.scheme === 'repomix-studio-preview'),
      'the preview document',
    );
    assert.equal(document.getText(), 'processed content\n');
    assert.equal(path.extname(document.uri.path), '.ts');
  });

  test('Restricted Mode blocks packing and script configs', async () => {
    await api.setTrusted(false);
    try {
      assert.equal(api.state().workspace.trusted, false);
      await vscode.commands.executeCommand('repomixStudio.pack');
      assert.equal(api.state().pack.running, false);
      assert.equal(api.state().pack.last, undefined);

      const scripted = path.join(workspaceRoot(), 'scripted');
      await vscode.commands.executeCommand('repomixStudio.useFolderAsRoot', vscode.Uri.file(scripted));
      await waitFor(() => api.state().source.readonlyReason === 'untrusted', 'the untrusted script config');
      assert.deepEqual(api.state().config, {});
      assert.ok(!engine.calls.some((c) => c.method === 'loadScriptConfig'));

      await api.setTrusted(true);
      await waitFor(() => api.state().source.readonlyReason === 'script', 'the trusted script config');
      await waitFor(() => api.state().config.include?.[0] === 'x', 'the script config to load');
      assert.ok(engine.calls.some((c) => c.method === 'loadScriptConfig'));
      assert.equal(api.state().pending.mode, 'session');
    } finally {
      await api.setTrusted(undefined);
      await vscode.commands.executeCommand('repomixStudio.useFolderAsRoot', vscode.Uri.file(workspaceRoot()));
      await waitFor(() => api.state().source.kind === 'file', 'the original root');
    }
  });
});
