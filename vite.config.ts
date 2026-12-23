import { defineConfig } from 'vite';

const local = { host: '127.0.0.1', port: 5213, strictPort: true, open: false } as const;

// base './' keeps every asset path relative, so the build runs from any subpath.
export default defineConfig({
  base: './',
  server: local,
  preview: local,
  build: { target: 'es2022', sourcemap: false, chunkSizeWarningLimit: 900 },
});
