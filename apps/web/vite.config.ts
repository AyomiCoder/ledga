import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import { loadEnv } from 'vite';
import { defineConfig } from 'vitest/config';

export default defineConfig(({ mode }) => {
// In dev and preview the API is reached through this proxy, so there is no CORS to set up.
// In production, VITE_API_URL points at the API (see src/api.ts). Both live in .env.
const env = loadEnv(mode, process.cwd(), '');
const apiProxy = { '/v1': { target: env.API_PROXY_TARGET || 'http://localhost:8080', changeOrigin: true } };

return {
  // Fixed ports so Ledjah never drifts onto another project's port.
  server: { port: 5180, strictPort: true, proxy: apiProxy },
  preview: { port: 4180, strictPort: true, proxy: apiProxy },
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['icon.svg', 'apple-touch-icon.png'],
      manifest: {
        name: 'Ledjah',
        short_name: 'Ledjah',
        description: 'Your POS book, always balanced.',
        theme_color: '#0F1A14',
        background_color: '#F6F7F3',
        display: 'standalone',
        start_url: '/',
        // PNGs for the home screen (Android launchers and iOS don't use SVG); the maskable one fills the shape the phone cuts.
        icons: [
          { src: 'icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          { src: 'icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
          { src: 'icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
        ],
      },
      workbox: {
        navigateFallback: '/index.html',
        navigateFallbackDenylist: [/^\/v1\//],
        runtimeCaching: [
          {
            urlPattern: /^https:\/\/fonts\.(googleapis|gstatic)\.com\/.*/,
            handler: 'StaleWhileRevalidate',
            options: { cacheName: 'fonts', expiration: { maxEntries: 20, maxAgeSeconds: 60 * 60 * 24 * 365 } },
          },
        ],
      },
    }),
  ],
  test: {
    environment: 'node',
    setupFiles: ['fake-indexeddb/auto'],
  },
};
});
