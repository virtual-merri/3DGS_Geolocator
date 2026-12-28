// Bundles everything into one self-contained HTML file: dist/splat-georeferencer.html
import { createRequire } from 'module';
import { readFileSync, writeFileSync, mkdirSync } from 'fs';
const require = createRequire(import.meta.url);
let esbuild; try { esbuild = require('esbuild'); } catch { esbuild = require('/opt/npm-tools/node_modules/esbuild'); }
const extra = ['/opt/npm-tools/node_modules'];
const bundle = async (entry, define = {}) => (await esbuild.build({ entryPoints: [entry], bundle: true, minify: true, write: false, format: 'iife', target: 'es2020', jsx: 'transform', nodePaths: extra, define: { 'process.env.NODE_ENV': '"production"', ...define } })).outputFiles[0].text;
const V = JSON.parse(readFileSync('version.json', 'utf8'));
const DATA = await bundle('src/data.worker.ts'), SORT = await bundle('src/sort.worker.ts');
const app = await bundle('src/App.tsx', { DATA_WORKER: JSON.stringify(DATA), SORT_WORKER: JSON.stringify(SORT), APP_VERSION: JSON.stringify(V.version), APP_BUILD: String(V.build), BUILD_DATE: JSON.stringify(V.date) });
mkdirSync('dist', { recursive: true });
writeFileSync('dist/splat-georeferencer.html', `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Splat Georeferencer</title><style>${readFileSync('src/styles.css', 'utf8')}</style></head><body><div id="root"></div><script>${app.replace(/<\/script/g, '<\\/script')}</script></body></html>`);
console.log('built dist/splat-georeferencer.html');
