// package.json promises commands, menus, strings and an activation event that the host code must keep. These
// checks catch the drift that review tends to miss: a renamed command, a menu entry for a removed one, a `%key%`
// without a string, or a string nothing uses anymore.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

// Only the parts of the API that `registerCommands` and the view hub touch while loading and registering.
const registered = vi.hoisted(() => [] as string[]);
vi.mock('vscode', () => ({
  l10n: { t: (message: string) => message },
  commands: {
    registerCommand: (id: string) => {
      registered.push(id);
      return { dispose() {} };
    },
  },
  Uri: class {},
}));

const { registerCommands } = await import('../../../src/host/commands');
const { PANEL_VIEW_ID, SCOPE_EDITOR_ID } = await import('../../../src/host/views');

const ROOT = path.resolve(__dirname, '../../..');
const readJson = (file: string) => JSON.parse(fs.readFileSync(path.join(ROOT, file), 'utf8'));

interface MenuItem {
  command?: string;
  submenu?: string;
  alt?: string;
}
interface Manifest {
  activationEvents: string[];
  capabilities: { untrustedWorkspaces: { restrictedConfigurations: string[] } };
  contributes: {
    commands: { command: string }[];
    submenus: { id: string }[];
    menus: Record<string, MenuItem[]>;
    views: Record<string, { id: string }[]>;
    configuration: { properties: Record<string, unknown> }[];
    walkthroughs: { steps: { completionEvents?: string[] }[] }[];
  };
}

const pkg = readJson('package.json') as Manifest;
const nls = readJson('package.nls.json') as Record<string, string>;
const declared = pkg.contributes.commands.map((c) => c.command);
const submenus = pkg.contributes.submenus.map((s) => s.id);
const viewIds = Object.values(pkg.contributes.views).flatMap((views) => views.map((v) => v.id));
const settings = pkg.contributes.configuration.flatMap((category) => Object.keys(category.properties));

/** Every string value in the manifest, depth first. */
function strings(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(strings);
  if (value && typeof value === 'object') return Object.values(value).flatMap(strings);
  return [];
}

/** All `.ts`/`.tsx` files under a folder. */
function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sources(full);
    return /\.tsx?$/.test(entry.name) ? [full] : [];
  });
}

describe('package.json', () => {
  it('declares exactly the commands the host registers', () => {
    const deps = { studio: {}, hub: {}, log: {}, extensionId: 'test.repomix-studio' };
    registerCommands(deps as unknown as Parameters<typeof registerCommands>[0]);
    expect(new Set(declared).size).toBe(declared.length);
    expect(new Set(registered).size).toBe(registered.length);
    expect([...registered].sort()).toEqual([...declared].sort());
  });

  it('registers commands in one place only', () => {
    // The check above sees `registerCommands` alone; a registration elsewhere would escape it.
    const elsewhere = sources(path.join(ROOT, 'src'))
      .filter((file) => fs.readFileSync(file, 'utf8').includes('registerCommand('))
      .map((file) => path.relative(ROOT, file).replaceAll('\\', '/'));
    expect(elsewhere).toEqual(['src/host/commands.ts']);
  });

  it('runs only declared commands of its own', () => {
    const own = sources(path.join(ROOT, 'src')).flatMap((file) =>
      [...fs.readFileSync(file, 'utf8').matchAll(/executeCommand\(\s*'(repomixStudio\.[\w.]+)'/g)].map(
        (m) => m[1] as string,
      ),
    );
    expect(own.length).toBeGreaterThan(0);
    for (const id of own) expect(declared, id).toContain(id);
  });

  it('puts only declared commands and submenus into menus', () => {
    const items = Object.values(pkg.contributes.menus).flat();
    for (const item of items) {
      if (item.command !== undefined) expect(declared, item.command).toContain(item.command);
      if (item.alt !== undefined) expect(declared, item.alt).toContain(item.alt);
      if (item.submenu !== undefined) expect(submenus, item.submenu).toContain(item.submenu);
    }
    const shown = items.map((item) => item.submenu);
    for (const id of submenus) {
      expect(shown, `${id} is shown somewhere`).toContain(id);
      expect(pkg.contributes.menus[id]?.length ?? 0, `${id} has entries`).toBeGreaterThan(0);
    }
  });

  it('has a string in package.nls.json for every %key% and no unused strings', () => {
    const keys = strings(pkg).flatMap((s) => /^%(.+)%$/.exec(s)?.[1] ?? []);
    expect(keys.length).toBeGreaterThan(0);
    const missing = [...new Set(keys)].filter((key) => !(key in nls));
    const unused = Object.keys(nls).filter((key) => !keys.includes(key));
    expect({ missing, unused }).toEqual({ missing: [], unused: [] });
  });

  it('activates for the webview views the host registers', () => {
    const panels = pkg.activationEvents.filter((e) => e.startsWith('onWebviewPanel:'));
    expect(panels).toEqual([`onWebviewPanel:${SCOPE_EDITOR_ID}`]);
    expect(viewIds).toContain(PANEL_VIEW_ID);
  });

  it('completes walkthrough steps with declared commands and views', () => {
    const events = pkg.contributes.walkthroughs.flatMap((w) => w.steps.flatMap((s) => s.completionEvents ?? []));
    expect(events.length).toBeGreaterThan(0);
    for (const event of events) {
      const [kind, id = ''] = event.split(/:(.*)/);
      if (kind === 'onCommand') expect(declared, event).toContain(id);
      else if (kind === 'onView') expect(viewIds, event).toContain(id);
    }
  });

  it('restricts only settings that exist', () => {
    const restricted = pkg.capabilities.untrustedWorkspaces.restrictedConfigurations;
    expect(restricted.length).toBeGreaterThan(0);
    for (const id of restricted) expect(settings, id).toContain(id);
  });
});
