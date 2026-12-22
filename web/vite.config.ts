import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  server: { proxy: { '/api': 'http://localhost:8080', '/mcp': 'http://localhost:8080' } },
  plugins: [
    react(),
    VitePWA({
      registerType: 'prompt',
      includeAssets: ['favicon.svg', 'favicon.ico', 'apple-touch-icon.png'],
      manifest: {
        name: 'Storehouse',
        short_name: 'Storehouse',
        description: 'Know what you’ve got, where it is, and what to eat first.',
        display: 'standalone',
        orientation: 'portrait',
        start_url: '/',
        background_color: '#eceeec',
        theme_color: '#eceeec',
        icons: [
          { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: '/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        importScripts: ['push.js'],
        globPatterns: ['**/*.{js,css,html,wasm,woff2,svg,png}'],
        maximumFileSizeToCacheInBytes: 4_000_000,
        // The server answers these itself, including /oauth/authorize, which other apps open in the browser.
        navigateFallbackDenylist: [/^\/api\//, /^\/mcp/, /^\/oauth\//, /^\/\.well-known\//],
        runtimeCaching: [
          {
            urlPattern: ({ url, sameOrigin }) => sameOrigin && /^\/api\/photos\/[^/]+$/.test(url.pathname),
            handler: 'CacheFirst',
            options: { cacheName: 'photos', cacheableResponse: { statuses: [200] }, expiration: { maxEntries: 3000 } },
          },
        ],
      },
    }),
  ],
});
