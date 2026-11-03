import { fileURLToPath, URL } from 'node:url';

import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

/**
 * Development only (SPEC §10.4 D, WAVE D2).
 *
 * The backend refuses a request whose `Origin` is not exactly its own
 * authority. Vite on :5173 therefore proxies `/api` and rewrites `Origin` to
 * the backend origin. This proxy is never part of a production build.
 */
const backend = process.env.KALA_STUDIO_DEV_BACKEND ?? 'http://127.0.0.1:8765';
const backendOrigin = new URL(backend).origin;

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': {
        target: backend,
        changeOrigin: true,
        configure(proxy) {
          proxy.on('proxyReq', (proxyRequest) => {
            proxyRequest.setHeader('origin', backendOrigin);
          });
        },
      },
    },
  },
  build: {
    target: 'es2022',
    // SPEC §10.3: `font-src 'self'` forbids `data:` fonts, so never inline an
    // asset as a data URI.
    assetsInlineLimit: 0,
    sourcemap: false,
  },
  test: {
    environment: 'happy-dom',
    include: ['src/**/*.test.{ts,tsx}'],
    setupFiles: ['./src/test/setup.ts'],
    restoreMocks: true,
    css: false,
    globals: true,
  },
});
