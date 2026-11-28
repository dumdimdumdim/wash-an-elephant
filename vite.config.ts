import { defineConfig } from 'vite';
import { resolve } from 'node:path';

export default defineConfig({
  base: './',
  build: {
    target: 'es2022',
    outDir: 'dist-demo',
    rollupOptions: { input: { demo: resolve(import.meta.dirname, 'index.html'), game: resolve(import.meta.dirname, 'game.html') } },
  },
});
