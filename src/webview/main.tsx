import { effect } from '@preact/signals';
import { render } from 'preact';
import type { ViewKind } from '../shared/protocol';
import { App } from './App';
import { createStore } from './state/store';
import './styles/tokens.css';
import './styles/base.css';
import './styles/controls.css';
import './styles/sidebar.css';
import './styles/scope.css';
import './styles/insights.css';

const view: ViewKind = document.body.dataset.view === 'editor' ? 'editor' : 'sidebar';
const store = createStore(view, acquireVsCodeApi());
const root = document.getElementById('root') ?? document.body.appendChild(document.createElement('div'));

// Motion is a body class so CSS transitions and the counting numbers follow the same switch.
effect(() => {
  document.body.classList.toggle('rs-motion', store.animate.value);
  // The screenshot script waits for this before it captures.
  if (store.state.value) document.body.dataset.rsReady = '1';
});

render(<App store={store} />, root);
store.connect(window);
