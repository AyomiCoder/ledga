import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './styles.css';
import { hideSplash } from './splash';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// Fade the loader once the page and its fonts are ready, so nothing pops in half-drawn.
const loaded = document.readyState === 'complete' ? Promise.resolve() : new Promise((r) => window.addEventListener('load', r, { once: true }));
void Promise.all([loaded, document.fonts.ready]).then(hideSplash);
