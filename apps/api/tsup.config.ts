import { defineConfig } from 'tsup';
export default defineConfig({
  entry: ['apps/api/src/main.ts'], outDir: 'apps/api/dist', format: ['esm'],
  target: 'node24', sourcemap: true, clean: true,
  noExternal: ['@salon/business', '@salon/db', '@salon/contracts'],
});
