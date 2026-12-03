import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { DEV_SECURITY_HEADERS } from './devSecurityHeaders';

// Dev/preview security headers live in `devSecurityHeaders.ts` (SECURITY M3 +
// P3-BUG-6: dev `img-src` admits the :3000 API origin; production stays 'self').

export default defineConfig({
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    headers: DEV_SECURITY_HEADERS,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:3000',
        changeOrigin: false,
      },
    },
  },
  preview: {
    host: '127.0.0.1',
    port: 5173,
    headers: DEV_SECURITY_HEADERS,
  },
  build: {
    target: 'es2022',
    sourcemap: false,
  },
  test: {
    environment: 'jsdom',
    environmentOptions: {
      jsdom: { url: 'http://localhost/' },
    },
    globals: true,
    setupFiles: ['./src/test/setup.ts'],
    css: false,
    include: ['src/**/*.test.{ts,tsx}'],
    testTimeout: 20000,
  },
});
