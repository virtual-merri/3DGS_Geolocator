import { createRequire } from 'module';
import { readFileSync } from 'fs';
import { parsePly, reader, Ply } from '../src/ply';
const { chromium } = createRequire(import.meta.url)('/opt/npm-tools/node_modules/playwright');
const ab = (b: Buffer) => b.buffer.slice(b.byteOffset, b.byteOffset + b.length) as ArrayBuffer;
(async () => {
  const b = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  const src = parsePly(ab(readFileSync('tests/out/sample_yup.ply')));
  const get = (p: Ply, i: number, n: string) => { const q = p.props.find(r => r.name === n)!; return reader(q.type)(new DataView(p.data.buffer, p.data.byteOffset), i * p.stride + q.offset); };
  let fails = 0;
  for (const kind of ['spz', 'sog2', 'sog3']) {
    const page = await b.newPage({ viewport: { width: 1600, height: 1000 }, acceptDownloads: true });
    const errors: string[] = []; page.on('pageerror', (e: any) => errors.push(e.message));
    await page.goto('file://' + process.cwd() + '/dist/splat-georeferencer.html');
    await page.getByRole('button', { name: 'Get started' }).click();
    await page.setInputFiles('header input[webkitdirectory]', `tests/out/lcc2_${kind}/scene`);
    await page.waitForSelector('.info, .error', { timeout: 120000 });
    if (await page.locator('.error').count()) { console.log(kind, 'FAIL', await page.locator('.error').innerText()); fails++; continue; }
    console.log(kind, '|', (await page.locator('.info').innerText()).slice(0, 110));
    // identity-like control points (scene is Y-up) so the package can be exported
    await page.locator('.toolbar select').selectOption('+Y');
    await page.setInputFiles('.bar input[accept=".csv"]', { name: 'c.csv', mimeType: 'text/csv', buffer: Buffer.from('id,local_x,local_y,local_z,easting,northing,elevation\nCP1,0,0,0,320500,5818000,40\nCP2,10,0,0,320510,5818000,40\nCP3,0,0,-10,320500,5818010,40\n') });
    await page.waitForTimeout(500);
    const dl = page.waitForEvent('download', { timeout: 200000 });
    await page.getByRole('button', { name: 'Export ArcGIS Pro package' }).click();
    const file = `tests/out/${kind}.zip`; await (await dl).saveAs(file);
    // package is a store-only zip: the PLY is the first entry
    const z = readFileSync(file), size = z.readUInt32LE(18), start = 30 + z.readUInt16LE(26);
    const out = parsePly(ab(z.subarray(start, start + size)));
    // identity horizontal fit: x'=x, y'=-z, z'=y, offset by the data origin
    const O = JSON.parse(z.toString('utf8', z.indexOf('"dataOrigin"') + 13, z.indexOf('}', z.indexOf('"dataOrigin"')) + 1));
    let e = { pos: 0, scale: 0, dc: 0, alpha: 0, rot: 0 };
    const sig = (v: number) => 1 / (1 + Math.exp(-v)), h = Math.SQRT1_2;
    for (let i = 0; i < src.count; i += 97) {
      const w = [get(out, i, 'x') + O.x - 320500, get(out, i, 'y') + O.y - 5818000, get(out, i, 'z') + O.z - 40];
      const s = [get(src, i, 'x'), -get(src, i, 'z'), get(src, i, 'y')];
      e.pos = Math.max(e.pos, ...w.map((v, k) => Math.abs(v - s[k])));
      for (let k = 0; k < 3; k++) { e.scale = Math.max(e.scale, Math.abs(get(out, i, `scale_${k}`) - get(src, i, `scale_${k}`))); e.dc = Math.max(e.dc, Math.abs(get(out, i, `f_dc_${k}`) - get(src, i, `f_dc_${k}`))); }
      e.alpha = Math.max(e.alpha, Math.abs(sig(get(out, i, 'opacity')) - sig(get(src, i, 'opacity'))));
      const a = [0, 1, 2, 3].map(k => get(src, i, `rot_${k}`)), n = Math.hypot(...a), [W, X, Y, Z] = a.map(v => v / n);
      const want = [h * (W - X), h * (X + W), h * (Y - Z), h * (Z + Y)]; // +90 deg about X, composed on the left
      const dot = want.reduce((s, v, k) => s + v * get(out, i, `rot_${k}`), 0);
      e.rot = Math.max(e.rot, 1 - Math.abs(dot));
    }
    const good = e.pos < 0.01 && e.scale < 0.04 && e.dc < 0.03 && e.alpha < 0.01 && e.rot < 1e-3 && out.count === src.count && out.props.length === 62 && !errors.length;
    if (!good) fails++;
    console.log(kind, good ? 'PASS' : 'FAIL', `count ${out.count}/${src.count}, ${out.props.length} properties, max error: position ${(e.pos * 1000).toFixed(1)} mm, log-scale ${e.scale.toFixed(3)}, colour ${e.dc.toFixed(3)}, opacity ${e.alpha.toFixed(3)}, rotation ${e.rot.toExponential(1)}`, errors.join());
    if (kind === 'spz') { await page.getByRole('button', { name: 'Top view' }).click(); await page.waitForTimeout(6000); await page.screenshot({ path: 'tests/out/lcc2.png' }); }
    await page.close();
  }
  await b.close(); process.exit(fails ? 1 : 0);
})();
