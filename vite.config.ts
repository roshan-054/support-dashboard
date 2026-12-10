import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Static site for GitHub Pages. BASE_PATH is the repository name, e.g. /support-dashboard/.
// The site holds no keys: the Supabase address and publishable key come from the team link (#connect=...).
export default defineConfig({
  root: 'web',
  base: process.env.BASE_PATH ?? '/',
  plugins: [react()],
  build: { outDir: '../dist', emptyOutDir: true },
});
