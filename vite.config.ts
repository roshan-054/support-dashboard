import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Static site for GitHub Pages. BASE_PATH is the repository name, e.g. /support-dashboard/.
export default defineConfig({
  root: 'web',
  base: process.env.BASE_PATH ?? '/',
  envDir: '..',
  plugins: [react()],
  build: { outDir: '../dist', emptyOutDir: true, chunkSizeWarningLimit: 900 },
  server: { fs: { allow: ['..'] } },
});
