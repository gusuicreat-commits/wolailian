import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  build: { outDir: '../dist', emptyOutDir: true },
  server: { host: '127.0.0.1', port: 5180, strictPort: true, proxy: { '/api': { target: `http://127.0.0.1:${process.env.PORT ?? 8787}`, ws: true } } },
});
