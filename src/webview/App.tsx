import { Part } from './scope/Part';
import { ScopeEditor } from './scope/ScopeEditor';
import { Sidebar } from './sidebar/Sidebar';
import { StoreContext } from './state/context';
import type { Store } from './state/store';
import { Toasts } from './ui/Toasts';
import { TooltipLayer } from './ui/Tooltip';

export function App({ store }: { store: Store }) {
  // Harness only: `data-part` renders a single part of the scope editor so it can be built and checked alone.
  const part = document.body.dataset.part;
  return (
    <StoreContext.Provider value={store}>
      {part ? <Part name={part} /> : store.view === 'editor' ? <ScopeEditor /> : <Sidebar />}
      <Toasts />
      <TooltipLayer />
    </StoreContext.Provider>
  );
}
