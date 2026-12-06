// Bundles apps-script/src/*.ts into apps-script/app.js, which the Code.gs loader downloads from GitHub.
// Commit app.js after every change (npm run build:gas); the deploy check fails if you forget.
import { build } from 'esbuild';
import { writeFileSync } from 'node:fs';

const r = await build({
  entryPoints: ['apps-script/src/main.ts'], bundle: true, format: 'iife', globalName: 'App',
  target: 'es2019', write: false, charset: 'utf8', legalComments: 'none',
});
const header = `// SUPPORT_DASHBOARD_BACKEND: the dashboard server app, loaded by apps-script/Code.gs.
// Built from apps-script/src by "npm run build:gas". Do not edit here.
`;
writeFileSync('apps-script/app.js', header + r.outputFiles[0].text);
console.log(`apps-script/app.js: ${(r.outputFiles[0].text.length / 1024).toFixed(0)} KB`);
