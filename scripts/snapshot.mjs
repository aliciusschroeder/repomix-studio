// Captures what the real engine reports for a folder, as a harness scenario for UI work:
//   node scripts/snapshot.mjs <root> <state.json from the host> <out.json>
// `state.json` is a StudioState dumped from a running extension (test/ui/vscodeRunner.cjs writes one).
import { fork } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const [root, stateFile, outFile] = process.argv.slice(2);
const engineScript = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../dist/engine.mjs');
const state = JSON.parse(await readFile(stateFile, 'utf8'));
const b64 = (view) => Buffer.from(view.buffer, view.byteOffset, view.byteLength).toString('base64');

const child = fork(engineScript, [], { serialization: 'advanced', stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
let nextId = 1;
const pending = new Map();
const latest = { transforms: {} };
let countingDone = () => {};
child.on('message', (message) => {
  if ('id' in message) {
    pending.get(message.id)?.(message);
    pending.delete(message.id);
    return;
  }
  if (message.event === 'universe') latest.universe = message.data;
  if (message.event === 'scope') {
    latest.scope = message.data;
    latest.sources = message.sources;
  }
  if (message.event === 'tokens') latest.tokens = message.data;
  if (message.event === 'transform') latest.transforms[message.data.id] = message.data;
  if (message.event === 'status') {
    latest.status = { ...latest.status, ...message.data };
    if (message.data.phase === 'ready' && !message.data.counting && latest.tokens) countingDone();
  }
});
const call = (method, params) =>
  new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, (m) => (m.ok ? resolve(m.result) : reject(new Error(m.error))));
    child.send({ id, method, params });
  });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const init = await call('init', {
  root: path.resolve(root),
  options: { maxFiles: 50_000, countExcluded: 'exact', verify: false, autoMeasureMaxFiles: 0 },
});
const rules = state.rules.map(({ id, list, pattern, enabled, level }) => ({ id, list, pattern, enabled, level }));
const configured = await call('configure', { rev: 1, config: state.config, rules });
await new Promise((resolve) => {
  countingDone = resolve;
  setTimeout(resolve, 120_000);
});
// Files outside the scope are counted after the ones inside it; wait for those too.
for (let i = 0; i < 600 && latest.tokens.states.includes(1); i++) await sleep(200);
await call('measure', { transform: 'all' });
for (let i = 0; i < 600; i++) {
  const all = ['compress', 'removeComments', 'removeEmptyLines', 'truncateBase64', 'showLineNumbers'];
  if (all.every((id) => latest.transforms[id]?.state === 'done' || latest.transforms[id]?.state === 'error')) break;
  await sleep(200);
}
child.kill();

const sets = (s) => ({ match: b64(s.match), effect: b64(s.effect), frontier: s.frontier });
const out = {
  capturedWith: `repomix ${init.repomixVersion}`,
  issues: configured.issues,
  state: { ...state, sources: latest.sources, transforms: latest.transforms },
  universe: { ...latest.universe, kinds: b64(latest.universe.kinds), sizes: b64(latest.universe.sizes) },
  scope: {
    ...latest.scope,
    flags: b64(latest.scope.flags),
    levels: b64(latest.scope.levels),
    rules: Object.fromEntries(Object.entries(latest.scope.rules).map(([id, s]) => [id, sets(s)])),
    sources: Object.fromEntries(Object.entries(latest.scope.sources).map(([id, s]) => [id, sets(s)])),
  },
  tokens: { ...latest.tokens, tokens: b64(latest.tokens.tokens), states: b64(latest.tokens.states) },
};
await writeFile(outFile, JSON.stringify(out));
console.log(
  `entries ${latest.universe.paths.length}, rules ${rules.length}, transforms ${Object.keys(latest.transforms).length}`,
);
