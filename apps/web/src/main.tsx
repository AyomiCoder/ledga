import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { startSync } from './sync';
import './styles.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// Ask the browser to keep IndexedDB even when storage is low: the book must never be evicted.
void navigator.storage?.persist?.();

// Back up to the server in the background whenever there is a signed-in account and a network.
startSync();
