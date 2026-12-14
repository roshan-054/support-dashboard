import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Static site for GitHub Pages. BASE_PATH is the repository name, e.g. /support-dashboard/.
// The site holds no keys: the Supabase address and publishable key come from the team link (#connect=...).
// Shown in the sidebar footer, like the VMS app: build date (India time) and commit.
const parts = Object.fromEntries(
  new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date()).map((p) => [p.type, p.value]),
);
const built = `${parts.day}-${parts.month}-${parts.year} ${parts.hour}:${parts.minute}`;
const version = `${built} · ${(process.env.GITHUB_SHA ?? 'local').slice(0, 7)}`;

export default defineConfig({
  root: 'web',
  define: { __APP_VERSION__: JSON.stringify(version) },
  base: process.env.BASE_PATH ?? '/',
  plugins: [react()],
  build: {
    outDir: '../dist',
    emptyOutDir: true,
    // libraries in their own files: they rarely change, so browsers keep them cached across our frequent deploys
    rollupOptions: {
      output: {
        manualChunks(id: string) {
          if (/node_modules\/(react|react-dom|scheduler)\//.test(id)) return 'react';
          if (/node_modules\/@supabase\//.test(id)) return 'supabase';
          if (id.includes('node_modules')) return 'vendor';
        },
      },
    },
  },
});
