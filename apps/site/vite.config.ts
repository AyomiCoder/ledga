import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// The landing page has its own fixed ports, next to the web app's (5180).
export default defineConfig({
  plugins: [react()],
  server: { port: 5181, strictPort: true },
  preview: { port: 4181, strictPort: true },
});
