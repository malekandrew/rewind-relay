import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

// The dashboard (PLAN §2, §7a). Built to dist/web and served by the service.
// `npm run dev:web` proxies the API to a service on RR_DEV_API (default http://127.0.0.1:8080).
const api = process.env.RR_DEV_API ?? 'http://127.0.0.1:8080';

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  plugins: [react()],
  build: { outDir: fileURLToPath(new URL('../dist/web', import.meta.url)), emptyOutDir: true },
  server: {
    proxy: {
      '/api': { target: api, changeOrigin: false },
      '/novnc': { target: api },
      '/websockify': { target: api, ws: true },
    },
  },
});
