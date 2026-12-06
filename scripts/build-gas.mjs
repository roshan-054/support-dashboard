// Bundles apps-script/src/*.ts into the single apps-script/Code.gs that the Apps Script project runs.
// The self-update pulls this file from GitHub, so commit it after every change (npm run build:gas).
import { build } from 'esbuild';
import { writeFileSync } from 'node:fs';

const GLOBALS = ['doPost', 'doGet', 'setup', 'authorize', 'autoUpdate', 'updateBackend'];
const ALIASES = { refreshData: 'refreshDataTrigger' };
const r = await build({
  entryPoints: ['apps-script/src/main.ts'], bundle: true, format: 'iife', globalName: 'App',
  target: 'es2019', write: false, charset: 'utf8', legalComments: 'none',
});
const header = `// SUPPORT_DASHBOARD_BACKEND: Apps Script web app for the support dashboard.
// Built from apps-script/src by "npm run build:gas". Do not edit here: change the .ts files and rebuild.
// No keys or sheet links are stored in this file; they live in Script properties and the dashboard's data sheet.
`;
const footer = '\n// Functions Google calls (and the ones you run from the editor).\n' +
  [...GLOBALS.map((f) => `function ${f}(e) { return App.${f}(e); }`), ...Object.entries(ALIASES).map(([f, g]) => `function ${f}(e) { return App.${g}(e); }`)].join('\n') + '\n';
writeFileSync('apps-script/Code.gs', header + r.outputFiles[0].text + footer);
console.log(`apps-script/Code.gs: ${(r.outputFiles[0].text.length / 1024).toFixed(0)} KB`);
