import { readFileSync } from 'fs';
import { parsePly } from '../src/ply';
import { transformPly, validate } from '../src/apply';
import { rotZ, mm } from '../src/math';
import { UP_MATRIX } from '../src/transform';
let fails = 0; const ok = (n: string, c: boolean, d = '') => { console.log(`${c ? 'PASS' : 'FAIL'}  ${n} ${d}`); if (!c) fails++; };
const ab = (b: Buffer) => b.buffer.slice(b.byteOffset, b.byteOffset + b.length) as ArrayBuffer;
const src = parsePly(ab(readFileSync('tests/out/sample_yup.ply')));
const x = { R: mm(rotZ(0.6), UP_MATRIX['+Y']), scale: 1.015, t: [320530, 5817990, 45] as [number, number, number] };
const out = (t: ReturnType<typeof transformPly>) => parsePly(ab(Buffer.concat([Buffer.from(t.header), t.data, t.tail])));
for (const absolute of [true, false]) {
  const o = { origin: [320530, 5817990, 48] as [number, number, number], absolute, comments: ['t'] };
  const c = validate(src, out(transformPly(src, x, o)), x, o);
  ok(`${absolute ? 'absolute double' : 'local offset'} export with scale 1.015`, c.every(k => k.pass), c.filter(k => !k.pass).map(k => k.name + ' ' + k.detail).join(';'));
}
// ASCII input
const names = src.props.map(p => `property ${p.type} ${p.name}`).join('\n');
const dv = new DataView(src.data.buffer, src.data.byteOffset);
const rows = [...Array(50)].map((_, i) => src.props.map(p => p.type === 'float' ? dv.getFloat32(i * src.stride + p.offset, true) : dv.getUint8(i * src.stride + p.offset)).join(' ')).join('\r\n');
const asc = parsePly(ab(Buffer.from(`ply\r\nformat ascii 1.0\r\nelement vertex 50\r\n${names.replace(/\n/g, '\r\n')}\r\nend_header\r\n${rows}\r\n`)));
ok('ASCII (CRLF) PLY parses to identical bytes', Buffer.from(asc.data).equals(Buffer.from(src.data.subarray(0, 50 * src.stride))));
let msg = ''; try { parsePly(ab(readFileSync('tests/out/sample_yup.ply').subarray(0, 100000))); } catch (e: any) { msg = e.message; } ok('truncated file rejected', /truncated/.test(msg));
// timing at 1 million Gaussians
const n = 1_000_000, data = new Uint8Array(n * src.stride); for (let i = 0; i < n; i += src.count) data.set(src.data.subarray(0, Math.min(src.count, n - i) * src.stride), i * src.stride);
const t0 = Date.now(); transformPly({ ...src, count: n, data }, x, { origin: [320530, 5817990, 48], absolute: false, comments: [] });
console.log(`transform of 1,000,000 Gaussians (SH3): ${((Date.now() - t0) / 1000).toFixed(1)} s`);
process.exit(fails ? 1 : 0);
