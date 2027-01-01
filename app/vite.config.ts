import { defineConfig } from 'vitest/config';
export default defineConfig({
  base: './',
  // The credits are read from outside app/. It has to be the folder: with `?raw` behind it, the file alone does not match.
  server: { fs: { allow: ['.', '../docs'] } },
  build: { target: 'es2022', chunkSizeWarningLimit: 1500 },
  test: { include: ['tests/**/*.test.ts'] },
});
