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
const backend = process.env.DAWN_CAD_STUDIO_DEV_BACKEND ?? 'http://127.0.0.1:8765';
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
    rolldownOptions: {
      output: {
        // The app shell, React, and the 3D view are each independently large.
        // Named groups keep every emitted chunk below the default warning
        // limit without raising it; Three.js stays a deferred dependency of
        // the 3D tabs and the playground.
        codeSplitting: {
          groups: [
            {
              name: 'three-module',
              test: /node_modules[\\/]three[\\/]build[\\/]three\.module\.js/,
              priority: 40,
              includeDependenciesRecursively: false,
            },
            {
              name: 'three-core',
              test: /node_modules[\\/]three[\\/]build[\\/]three\.core\.js/,
              priority: 39,
              includeDependenciesRecursively: false,
            },
            {
              name: 'react-dom',
              test: /node_modules[\\/]react-dom[\\/]/,
              priority: 30,
              includeDependenciesRecursively: false,
            },
            {
              name: 'react',
              test: /node_modules[\\/](react|scheduler)[\\/]/,
              priority: 29,
              includeDependenciesRecursively: false,
            },
            {
              name: 'radix',
              test: /node_modules[\\/]@radix-ui[\\/]/,
              priority: 20,
            },
            {
              name: 'vendor',
              test: /node_modules[\\/]/,
              priority: 1,
              maxSize: 400_000,
            },
          ],
        },
      },
    },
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
