import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Relative base so the built game works from any folder or static host.
  base: './',
  server: { port: 5173, open: true },
  // Bundled code goes to dist/build/ so it never mixes with public/assets/.
  build: { target: 'es2022', chunkSizeWarningLimit: 5000, assetsDir: 'build' },
  test: { environment: 'node', include: ['tests/**/*.test.ts'] },
});
