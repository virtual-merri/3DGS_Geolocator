import { createRequire } from 'module';
import { writeFileSync } from 'fs';
import { matrices, Cam } from '../src/renderer';
import { UP_MATRIX } from '../src/transform';
import { mv, mm, rotZ, V3 } from '../src/math';
import { makeCrs, unproject, mercX, mercY } from '../src/geo';
const { chromium } = createRequire(import.meta.url)('/opt/npm-tools/node_modules/playwright');
(async () => {
  const b = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  const page = await b.newPage({ viewport: { width: 1600, height: 1000 }, acceptDownloads: true });
  const errors: string[] = [];
  page.on('pageerror', (e: any) => errors.push(e.message));
  page.on('console', (m: any) => m.type() === 'error' && !/ERR_|Failed to load/.test(m.text()) && errors.push(m.text()));
  await page.goto('file://' + process.cwd() + '/dist/splat-georeferencer.html');
    await page.getByRole('button', { name: 'Get started' }).click();
  await page.setInputFiles('header input[accept*=".ply"]', 'tests/out/sample_yup.ply');
  await page.waitForSelector('.info', { timeout: 120000 });
  await page.getByRole('button', { name: 'Top view' }).click();
  await page.waitForTimeout(8000);
  await page.screenshot({ path: 'tests/out/loaded.png' });

  // Ground truth: scene rotated 33 deg and placed near 260 Sydney Road (approximate).
  const crs = makeCrs(7855)!, R = mm(rotZ(33 * Math.PI / 180), UP_MATRIX['+Y']), T = [320530, 5817990, 45];
  const feats: V3[] = [[-15, 6, -11], [16, 6, -9], [13, 6, 11], [-14, 6, 9]];
  const world = feats.map(f => mv(R, f).map((v, i) => v + T[i]));
  const centre = unproject(T[0], T[1], crs);
  await page.getByLabel('Go to latitude, longitude').fill(`${centre[0]}, ${centre[1]}`);
  await page.getByLabel('Go to latitude, longitude').press('Enter');
  await page.waitForTimeout(500);

  const box = (await page.locator('.viewer canvas').boundingBox())!;
  const map = (await page.locator('.map').boundingBox())!;
  const z = 18.5;
  // find the camera (same construction as the app) by projecting; robust bounds are refined from a pick
  const picks: number[][] = [];
  const project = (p: V3, cam: Cam) => { const M = matrices(cam, UP_MATRIX['+Y'], box.width, box.height).mvp; const w = M[3] * p[0] + M[7] * p[1] + M[11] * p[2] + M[15]; return [box.x + ((M[0] * p[0] + M[4] * p[1] + M[8] * p[2] + M[12]) / w + 1) / 2 * box.width, box.y + (1 - (M[1] * p[0] + M[5] * p[1] + M[9] * p[2] + M[13]) / w) / 2 * box.height]; };
  const cam: Cam = JSON.parse(process.env.CAM || 'null') ?? (await (async () => {
    // reproduce robust 2-98% bounds from the file
    const { readFileSync } = await import('fs');
    const { parsePly, reader } = await import('../src/ply');
    const buf = readFileSync('tests/out/sample_yup.ply'); const p = parsePly(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length));
    const dv = new DataView(p.data.buffer, p.data.byteOffset), step = Math.max(1, Math.floor(p.count / 100000));
    const ax = [0, 1, 2].map(k => { const a: number[] = []; for (let i = 0; i < p.count; i += step) a.push(reader('float')(dv, i * p.stride + 4 * k)); return a.sort((u, v) => u - v); });
    const q = (k: number, f: number) => ax[k][Math.floor(f * (ax[k].length - 1))];
    const cs = [...Array(8)].map((_, i) => mv(UP_MATRIX['+Y'], [q(0, i & 1 ? .98 : .02), q(1, i & 2 ? .98 : .02), q(2, i & 4 ? .98 : .02)]));
    const lo = [0, 1, 2].map(k => Math.min(...cs.map(c => c[k]))), hi = [0, 1, 2].map(k => Math.max(...cs.map(c => c[k])));
    return { target: [0, 1, 2].map(k => (lo[k] + hi[k]) / 2) as V3, yaw: -Math.PI / 2, pitch: 1.55, dist: Math.hypot(hi[0] - lo[0], hi[1] - lo[1]) * 0.95 };
  })());
  for (let i = 0; i < 4; i++) {
    const [sx, sy] = project(feats[i], cam);
    await page.mouse.click(sx, sy);
    await page.waitForFunction((n: number) => document.querySelectorAll('.points tbody tr').length === n, i + 1, { timeout: 20000 });
    picks.push(await Promise.all(['X', 'Y', 'Z'].map(async k => +(await page.getByLabel(`CP${i + 1} local ${k}`).inputValue()))));
    const [lat, lon] = unproject(world[i][0], world[i][1], crs);
    const x = map.x + map.width / 2 + mercX(lon, z) - mercX(centre[1], z), y = map.y + map.height / 2 + mercY(lat, z) - mercY(centre[0], z);
    await page.mouse.click(x, y);
    await page.waitForTimeout(300);
  }
  console.log('pick errors (m):', picks.map((p, i) => Math.hypot(...p.map((v, k) => v - feats[i][k])).toFixed(2)).join(' '));
  console.log('status after map clicks:', await page.locator('.status').innerText(), '| residuals:', (await page.locator('.points tbody tr td:nth-last-child(2)').allInnerTexts()).join(' '));
  // Replace screen-pixel map clicks with exact coordinates, add heights, make CP4 a check point.
  for (let i = 0; i < 4; i++) {
    const enter = async (label: string, v: string) => { await page.getByLabel(label).fill(v); await page.getByLabel(label).press('Enter'); await page.waitForTimeout(80); };
    const w = mv(R, picks[i]).map((v, k) => v + T[k]);
    await enter(`CP${i + 1} easting`, w[0].toFixed(3)); await enter(`CP${i + 1} northing`, w[1].toFixed(3)); await enter(`CP${i + 1} height`, w[2].toFixed(3));
  }
  await page.locator('.points tbody tr').nth(3).locator('select').selectOption('check');
  await page.waitForTimeout(6000);
  console.log('quality:', (await page.locator('.quality').innerText()).replace(/\n+/g, ' | '));
  await page.screenshot({ path: 'tests/out/solved.png' });
  // undo / redo
  await page.getByRole('button', { name: 'Undo' }).click(); const u = await page.locator('.points tbody tr').nth(3).locator('select').inputValue();
  await page.getByRole('button', { name: 'Redo' }).click(); console.log('undo/redo role:', u, '->', await page.locator('.points tbody tr').nth(3).locator('select').inputValue());
  const grab = async (button: string, n: number) => {
    const got: any[] = []; const h = (d: any) => got.push(d); page.on('download', h);
    await page.getByRole('button', { name: button, exact: true }).click();
    for (let i = 0; i < 600 && got.length < n; i++) await page.waitForTimeout(200);
    page.off('download', h);
    for (const d of got) await d.saveAs('tests/out/' + d.suggestedFilename());
    console.log(button, '->', got.map(d => d.suggestedFilename()).join(', '));
  };
  await grab('Export georeferenced PLY', 2);
  await grab('Export ArcGIS Pro package', 1);
  await grab('Save project', 1);
  await grab('Export CSV', 1);
  console.log('checks:', (await page.locator('.report').innerText()).replace(/\n+/g, ' | '));
  // reload project + CSV in a fresh page
  await page.evaluate(() => localStorage.clear()); await page.reload();
  await page.getByRole('button', { name: 'Get started' }).click();
  await page.setInputFiles('header input[accept=".json"]', 'tests/out/georef_project.json');
  await page.waitForTimeout(500);
  console.log('project restored rows:', await page.locator('.points tbody tr').count());
  await page.setInputFiles('.bar input[accept=".csv"]', 'tests/out/control_points.csv');
  await page.waitForTimeout(300);
  console.log('csv imported rows:', await page.locator('.points tbody tr').count());
  // exported PLY reloads
  await page.setInputFiles('header input[accept*=".ply"]', 'tests/out/sample_yup_EPSG7855.ply');
  await page.waitForSelector('.info', { timeout: 120000 });
  console.log('exported PLY reloaded:', await page.locator('.info').innerText());
  writeFileSync('tests/out/truth.json', JSON.stringify({ R, T }));
  console.log('page errors:', errors.length ? errors : 'none');
  await b.close();
})();
