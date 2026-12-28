import { writeFileSync, mkdirSync } from 'fs';
import { loadCloud, writeGeoreferenced, readLasHeader } from '../src/las';
import { rotZ } from '../src/math';
import { wkt, makeCrs } from '../src/geo';
let fails = 0; const ok = (n: string, c: boolean, d = '') => { console.log(`${c ? 'PASS' : 'FAIL'}  ${n} ${d}`); if (!c) fails++; };
/** Synthetic LAS: a 40 x 30 m ground grid with a box, plus one VLR and a stale CRS record. */
export function make(minor: number, format: number, base: number[]) {
  const len = [20, 28, 26, 34, 57, 63, 30, 36, 38, 59, 67][format] + 2, pts: number[][] = [];
  for (let x = 0; x <= 40; x += 0.2) for (let y = 0; y <= 30; y += 0.2) pts.push([x, y, x > 10 && x < 20 && y > 5 && y < 15 ? 4 : 0]);
  const hs = minor >= 4 ? 375 : minor === 3 ? 235 : 227;
  const vlr = (user: string, id: number, n: number) => { const b = Buffer.alloc(54 + n, 7); b.fill(0, 0, 54); b.write(user, 2); b.writeUInt16LE(id, 18); b.writeUInt16LE(n, 20); return b; };
  const vlrs = [vlr('keepme', 1, 10), vlr('LASF_Projection', minor >= 4 ? 2112 : 34735, 16)];
  const off = hs + vlrs.reduce((s, v) => s + v.length, 0), h = Buffer.alloc(hs);
  h.write('LASF'); h[24] = 1; h[25] = minor; h.writeUInt16LE(hs, 94); h.writeUInt32LE(off, 96); h.writeUInt32LE(2, 100); h[104] = format; h.writeUInt16LE(len, 105);
  if (format < 6) h.writeUInt32LE(pts.length, 107); if (minor >= 4) h.writeBigUInt64LE(BigInt(pts.length), 247);
  for (let k = 0; k < 3; k++) { h.writeDoubleLE(0.001, 131 + k * 8); h.writeDoubleLE(base[k], 155 + k * 8); h.writeDoubleLE(base[k] + [40, 30, 4][k], 179 + k * 16); h.writeDoubleLE(base[k], 187 + k * 16); }
  const body = Buffer.alloc(pts.length * len);
  pts.forEach((p, i) => { const o = i * len; for (let k = 12; k < len; k++) body[o + k] = (i + k) & 255; p.forEach((v, k) => body.writeInt32LE(Math.round(v * 1000), o + k * 4)); const rgb = ({ 2: 20, 3: 28, 5: 28, 7: 30, 8: 30, 10: 30 } as any)[format]; if (rgb) [p[2] ? 60000 : 20000, 30000, p[2] ? 5000 : 20000].forEach((c, k) => body.writeUInt16LE(c, o + rgb + k * 2)); });
  return Buffer.concat([h, ...vlrs, body]);
}
(async () => {
  mkdirSync('tests/out', { recursive: true });
  for (const [minor, format, base] of [[2, 3, [0, 0, 0]], [4, 7, [0, 0, 0]], [2, 1, [320000, 5818000, 40]], [3, 4, [0, 0, 0]]] as [number, number, number[]][]) {
    const file = new Blob([make(minor, format, base)]), tag = `LAS 1.${minor} format ${format}`;
    if (minor === 2 && format === 3) writeFileSync('tests/out/sample.las', make(minor, format, base));
    const c = await loadCloud(file, 1000);
    ok(`${tag} loads and decimates`, c.count <= 1000 && c.count > 900 && c.step === Math.ceil(c.header.count / 1000), `${c.header.count} points, ${c.count} shown, shift ${c.shift}`);
    const crs = makeCrs(7855)!, to = { R: rotZ(0.7), scale: 1, t: [320530, 5817990, 45] as [number, number, number], shift: c.shift, epsg: 7855, wkt: wkt(crs), verticalEpsg: 5711 };
    const r = await writeGeoreferenced(file, to), h = await readLasHeader(r.blob);
    ok(`${tag} export read-back`, r.checks.every(k => k.pass), r.checks.filter(k => !k.pass).map(k => k.name + ' ' + k.detail).join('; '));
    ok(`${tag} CRS record replaced, others kept`, h.vlrs.length === 2 && h.vlrs[0].user === 'keepme' && h.vlrs[1].id === (minor >= 4 ? 2112 : 34735) && h.min[0] > 320000 && h.min[1] > 5817000);
  }
  let msg = ''; const z = make(2, 3, [0, 0, 0]); z[104] |= 0x80; try { await readLasHeader(new Blob([z])); } catch (e: any) { msg = e.message; }
  ok('LAZ rejected with conversion advice', /LAZ/.test(msg));
  process.exit(fails ? 1 : 0);
})();
