import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The Python server (port 8000) owns /api and /ws; in development Vite proxies them.
const backend = process.env.PIANALYTICS_BACKEND ?? 'http://127.0.0.1:8000';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api': backend,
      '/ws': { target: backend.replace(/^http/, 'ws'), ws: true },
    },
  },
  build: { outDir: 'dist', sourcemap: true, cssTarget: 'chrome61' },
  test: { environment: 'jsdom', include: ['src/**/*.test.ts', 'src/**/*.test.tsx'] },
});
