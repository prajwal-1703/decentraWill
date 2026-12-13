import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const shared = {
  port: Number(process.env.PORT ?? 3000),
  host: true,
  allowedHosts: true as const,
  proxy: {
    '/api': { target: process.env.API_PROXY_TARGET ?? 'http://localhost:4000', changeOrigin: true },
    '/health': { target: process.env.API_PROXY_TARGET ?? 'http://localhost:4000', changeOrigin: true },
  },
};

// Serves both `npm run dev` and `npm run preview` with /api and /health proxied to the backend.
export default defineConfig({
  plugins: [react()],
  server: shared,
  preview: shared,
});
