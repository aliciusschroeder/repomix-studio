// Runs inside the extension host of the VS Code instance started by vscode-shots.mjs.
const cp = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const vscode = require('vscode');

const out = process.env.RS_SHOTS_OUT;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const shot = (name) => {
  try {
    cp.execFileSync('import', ['-window', 'root', path.join(out, `${name}.png`)], { stdio: 'ignore' });
  } catch (error) {
    fs.appendFileSync(path.join(out, 'errors.log'), `shot ${name}: ${String(error)}\n`);
  }
};

async function waitReady(api, timeoutMs = 90_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const engine = api.state().engine;
    if (engine.phase === 'error') return engine;
    if (engine.phase === 'ready' && !engine.counting) return engine;
    await sleep(250);
  }
  return api.state().engine;
}

exports.run = async () => {
  const steps = (process.env.RS_SHOTS_STEPS ?? '').split(',');
  const extension = vscode.extensions.all.find((e) => e.packageJSON.name === 'repomix-studio');
  const api = await extension.activate();
  const log = (name, value) => fs.writeFileSync(path.join(out, `${name}.json`), JSON.stringify(value, null, 1));
  try {
    await vscode.commands.executeCommand('repomixStudio.panel.focus');
    await sleep(1500);
    const engine = await waitReady(api);
    await sleep(1200);
    log('state', api.state());
    log('engine', engine);
    if (steps.includes('sidebar')) shot('sidebar');
    if (steps.includes('editor')) {
      await vscode.commands.executeCommand('repomixStudio.openScopeEditor');
      await sleep(2500);
      shot('editor');
    }
    if (steps.includes('pack')) {
      await vscode.commands.executeCommand('repomixStudio.pack');
      const start = Date.now();
      while (Date.now() - start < 120_000) {
        const pack = api.state().pack;
        if (!pack.running && (pack.last || pack.error)) break;
        await sleep(300);
      }
      await sleep(800);
      log('pack', api.state().pack);
      shot('packed');
    }
  } catch (error) {
    fs.appendFileSync(path.join(out, 'errors.log'), `${error?.stack ?? error}\n`);
  }
};
