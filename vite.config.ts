import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';

const coreDir = resolve(__dirname, 'src/core');

export default defineConfig({
  root: resolve(__dirname, 'web'),
  plugins: [react()],
  resolve: {
    alias: {
      '@core': coreDir,
    },
  },
  build: {
    outDir: resolve(__dirname, 'dist/web'),
    emptyOutDir: true,
    sourcemap: false,
  },
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://127.0.0.1:4310',
      '/r': 'http://127.0.0.1:4310',
      '/demo-site': 'http://127.0.0.1:4310',
      '/sample': 'http://127.0.0.1:4310',
      '/sample-report.html': 'http://127.0.0.1:4310',
      '/preview-report.png': 'http://127.0.0.1:4310',
      '/favicon.svg': 'http://127.0.0.1:4310',
    },
  },
});
