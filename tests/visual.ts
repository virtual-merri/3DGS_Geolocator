import { createRequire } from 'module';
import { readFileSync, writeFileSync } from 'fs';
import { parsePly } from '../src/ply';
import { transformPly } from '../src/apply';
import { UP_MATRIX } from '../src/transform';
import { mv, mm, rotZ, V3 } from '../src/math';
const require = createRequire(import.meta.url);
const { chromium } = require('/opt/npm-tools/node_modules/playwright'), esbuild = require('/opt/npm-tools/node_modules/esbuild'), sharp = require('/opt/npm-tools/node_modules/sharp');
(async () => {
  const bundle = async (e: string, define = {}) => (await esbuild.build({ entryPoints: [e], bundle: true, write: false, format: 'iife', define })).outputFiles[0].text;
  const js = await bundle('tests/visual.page.ts', { DATA_WORKER: JSON.stringify(await bundle('src/data.worker.ts')), SORT_WORKER: JSON.stringify(await bundle('src/sort.worker.ts')) });
  writeFileSync('tests/out/visual.html', `<input type=file><canvas width=900 height=650></canvas><script>${js.replace(/<\/script/g, '<\\/script')}</script>`);
  const exported = 'tests/out/sample_yup_EPSG7855.ply';
  const O: V3 = JSON.parse(readFileSync('tests/out/sample_yup_EPSG7855.metadata.json', 'utf8')).dataOrigin ? Object.values(JSON.parse(readFileSync('tests/out/sample_yup_EPSG7855.metadata.json', 'utf8')).dataOrigin) as V3 : [0, 0, 0];
  // Negative control: same export with spherical harmonics left unrotated.
  const meta = JSON.parse(readFileSync('tests/out/sample_yup_EPSG7855.metadata.json', 'utf8'));
  const R = meta.transformation.R_rowMajor, T = meta.transformation.t;
  const orig = readFileSync('tests/out/sample_yup.ply'), src = parsePly(orig.buffer.slice(orig.byteOffset, orig.byteOffset + orig.length));
  const good = readFileSync(exported), g = parsePly(good.buffer.slice(good.byteOffset, good.byteOffset + good.length));
  const bad = new Uint8Array(g.data);
  for (const p of g.props.filter(p => p.name.startsWith('f_rest_'))) for (let i = 0; i < g.count; i++) bad.set(src.data.subarray(i * src.stride + p.offset, i * src.stride + p.offset + 4), i * g.stride + p.offset);
  writeFileSync('tests/out/sh_not_rotated.ply', Buffer.concat([Buffer.from(g.header.join('\n') + '\n'), Buffer.from(bad)]));

  const b = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  const heading = Math.atan2(mm(R, [1, 0, 0, 0, 0, 1, 0, -1, 0])[3], mm(R, [1, 0, 0, 0, 0, 1, 0, -1, 0])[0]);
  const target: V3 = [-2, 1, -2], cam = { target: mv(UP_MATRIX['+Y'], target), yaw: -1.1, pitch: 0.5, dist: 32 };
  const tW = mv(R, target).map((v, i) => v + T[i] - O[i]) as V3;
  const cam2 = { target: tW, yaw: cam.yaw + heading, pitch: cam.pitch, dist: cam.dist };
  const shot = async (file: string, level: number[], c: any, png: string) => {
    const p = await b.newPage(); await p.goto('file://' + process.cwd() + '/tests/out/visual.html'); await p.setInputFiles('input', file);
    const url: string = await p.evaluate(([l, c]: any) => (window as any).shot(l, c), [level, c]); await p.close();
    writeFileSync('tests/out/' + png, Buffer.from(url.split(',')[1], 'base64'));
    return sharp('tests/out/' + png).raw().toBuffer() as Promise<Buffer>;
  };
  const A = await shot('tests/out/sample_yup.ply', UP_MATRIX['+Y'], cam, 'render_original.png');
  const B = await shot(exported, UP_MATRIX['+Z'], cam2, 'render_exported.png');
  const C = await shot('tests/out/sh_not_rotated.ply', UP_MATRIX['+Z'], cam2, 'render_sh_wrong.png');
  const diff = (x: Buffer, y: Buffer) => { let s = 0, over = 0; for (let i = 0; i < x.length; i++) { const d = Math.abs(x[i] - y[i]); s += d; if (d > 8) over++; } return `mean ${(s / x.length).toFixed(3)} / 255, ${(100 * over / x.length).toFixed(3)}% of channels differ by > 8`; };
  console.log('original vs exported      :', diff(A, B));
  console.log('original vs SH-not-rotated:', diff(A, C));
  await b.close();
})();
