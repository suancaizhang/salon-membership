import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';

export const ownerProxyPath = '^/api/(meta|auth/merchant/(development|logout)|merchant/owner/.*)$';
export default defineConfig({
  root: resolve('apps/owner-web'), plugins: [react()],
  server: { host: '127.0.0.1', port: 5174, strictPort: true, proxy: { [ownerProxyPath]: 'http://127.0.0.1:3100' } },
  build: { outDir: 'dist', emptyOutDir: true },
});
