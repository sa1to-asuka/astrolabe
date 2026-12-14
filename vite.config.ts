import { defineConfig } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath, URL } from 'node:url';

export default defineConfig({
  base: './',
  plugins: [tailwindcss(), svelte()],
  resolve: { alias: { $lib: fileURLToPath(new URL('./src/lib', import.meta.url)) } },
  cacheDir: process.env.ASTROLABE_VITE_CACHE_DIR || 'node_modules/.vite',
  server: { port: 1420, strictPort: true },
  clearScreen: false,
  build: {
    target: 'es2022',
    rollupOptions: {
      output: { inlineDynamicImports: true }
    }
  }
});
