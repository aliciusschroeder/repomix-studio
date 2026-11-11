// Runs the webview bundle in a plain browser: theme, view and scenario come from the query string
// (`?view=sidebar|editor&theme=dark|light|hc-dark|hc-light&scenario=<name>&motion=reduce`).
import type { HostToWeb, WebToHost } from '../../shared/protocol';
import { DEFAULT_UI, type UiState } from '../state/store';
import { MockHost } from './mockHost';
import { SCENARIO_NAMES, SCENARIOS } from './scenarios';
import themes from './themes/themes.json';

type ThemeName = keyof typeof themes;

const params = new URLSearchParams(location.search);
const themeName = (params.get('theme') ?? 'dark') as ThemeName;
const theme = themes[themeName] ?? themes.dark;
const view = params.get('view') === 'editor' ? 'editor' : 'sidebar';
const scenarioName = params.get('scenario') ?? 'default';
const build = SCENARIOS[scenarioName];
if (!build) console.warn(`Unknown scenario "${scenarioName}". Known: ${SCENARIO_NAMES.join(', ')}`);

const link = document.createElement('link');
link.rel = 'stylesheet';
link.href = `themes/${themes[themeName] ? themeName : 'dark'}.css`;
document.head.prepend(link);

const body = document.body;
body.dataset.view = view;
// `?part=insights|map` shows one part of the scope editor on its own (see scope/Part.tsx).
const part = params.get('part');
if (part) body.dataset.part = part;
for (const cls of theme.bodyClass.split(' ')) body.classList.add(cls);
body.dataset.vscodeThemeKind = theme.themeKind;
body.dataset.vscodeThemeId = theme.themeId;
if (params.get('motion') === 'reduce') body.classList.add('vscode-reduce-motion');
document.title = `${scenarioName} (${themeName}, ${view})`;

const setup = (build ?? SCENARIOS.default)!();
const send = (message: HostToWeb) =>
  window.dispatchEvent(new MessageEvent('message', { data: structuredClone(message) }));
const host = new MockHost(setup.state, setup.repo, send);
setup.after?.(host);

let uiState: unknown = setup.ui ? ({ ...DEFAULT_UI, ...setup.ui } satisfies UiState) : undefined;

// The webview bundle calls this once, exactly like inside VS Code.
(window as unknown as { acquireVsCodeApi: () => unknown }).acquireVsCodeApi = () => ({
  postMessage: (message: WebToHost) => {
    if (params.has('debug')) console.debug('[web→host]', message);
    host.receive(structuredClone(message));
  },
  getState: () => uiState,
  setState: (next: unknown) => {
    uiState = next;
    return next;
  },
});

(window as unknown as { harness: unknown }).harness = { host, scenario: scenarioName, scenarios: SCENARIO_NAMES };
