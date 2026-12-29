import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';

const CONTENT_SECURITY_POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  // The chart library writes inline styles.
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self'",
  "img-src 'self' data:",
  'connect-src https://api.binance.com https://data-api.binance.vision https://fapi.binance.com https://dapi.binance.com',
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

/** Build only: the dev server needs inline scripts and a WebSocket. */
const contentSecurityPolicy = (): Plugin => ({
  name: 'content-security-policy',
  apply: 'build',
  transformIndexHtml: () => [
    {
      tag: 'meta',
      attrs: {
        'http-equiv': 'Content-Security-Policy',
        content: CONTENT_SECURITY_POLICY,
      },
      injectTo: 'head-prepend',
    },
  ],
});

export default defineConfig({
  // Relative, to work on the custom domain and under maxgfr.github.io/binance-historical/.
  base: './',
  plugins: [react(), tailwindcss(), contentSecurityPolicy()],
  resolve: {
    alias: { '@core': fileURLToPath(new URL('../src', import.meta.url)) },
    // The shared sources import axios from outside this folder.
    dedupe: ['axios'],
  },
  server: { fs: { allow: ['..'] } },
  // React and the chart library, about 165 kB compressed.
  build: { target: 'es2022', chunkSizeWarningLimit: 600 },
  test: { include: ['src/**/*.test.{ts,tsx}'], maxWorkers: 2 },
});
