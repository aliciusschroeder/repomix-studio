import * as assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import * as path from 'node:path';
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
});
