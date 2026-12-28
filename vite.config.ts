import { defineConfig } from 'vite';

// Relative base: the app is served from /navigation-app/ on GitHub Pages and from / locally.
export default defineConfig({
  base: './',
  worker: { format: 'es' },
  build: { chunkSizeWarningLimit: 1500 },
});
