import { parsePly, layout, reader, Ply } from './ply';
import { quatToMat, Quat, mv } from './math';
import { transformPly, validate, Xform, ExportOpts } from './apply';
import { loadLcc2, Source, Lcc2Info } from './lcc2';
import { toStandard } from './standard';
import { loadCloud, writeGeoreferenced, Cloud, LasTarget } from './las';

let ply: Ply;
let cloud: Cloud | null = null, cloudFile: File;
let centers: Float32Array, alpha: Float32Array;
const post = (m: any, t: Transferable[] = []) => (self as any).postMessage(m, t);
const sig = (x: number) => 1 / (1 + Math.exp(-x));
const toHalf = (() => { const f = new Float32Array(1), u = new Uint32Array(f.buffer); return (v: number) => { f[0] = v; const x = u[0], s = (x >>> 16) & 0x8000, e = ((x >>> 23) & 255) - 112, m = x & 0x7fffff; return e <= 0 ? s : e >= 31 ? s | 0x7bff : s | (e << 10) | (m >>> 13); }; })();

/** Point clouds are drawn as small opaque round splats, using the same renderer. */
async function loadPoints(file: File) {
  const c = await loadCloud(file, 3_000_000, f => post({ type: 'progress', text: `Reading points… ${Math.round(f * 100)}%` }));
  const n = c.count, h = c.header;
  cloud = c; cloudFile = file; centers = c.xyz; alpha = new Float32Array(n).fill(1);
  const min = [0, 1, 2].map(k => h.min[k] - c.shift[k]), max = [0, 1, 2].map(k => h.max[k] - c.shift[k]);
  const spacing = Math.sqrt(Math.max(1, (max[0] - min[0]) * (max[1] - min[1])) / n), r2 = Math.min(0.15, Math.max(0.005, spacing * 0.5)) ** 2;
  const splats = new Float32Array(4096 * Math.ceil(n / 1024) * 4);
  for (let i = 0; i < n; i++) splats.set([centers[i * 3], centers[i * 3 + 1], centers[i * 3 + 2], 1, r2, 0, 0, r2, 0, r2, ...[0, 1, 2].map(k => (c.rgb[i * 3 + k] - 0.5) / 0.28209479177387814), 0, 0, 0], i * 16);
  const step = Math.max(1, Math.floor(n / 100000)), axis = [0, 1, 2].map(k => { const a: number[] = []; for (let i = 0; i < n; i += step) a.push(centers[i * 3 + k]); return a.sort((u, v) => u - v); });
  const q = (k: number, f: number) => axis[k][Math.floor(f * (axis[k].length - 1))];
  const c2 = centers.slice();
  post({ type: 'loaded', kind: 'las', name: file.name, count: h.count, shown: n, degree: 0, shownDegree: 0, shift: c.shift, colour: c.colourSource, las: `${h.major}.${h.minor}, format ${h.format}`,
    min, max, lo: [q(0, .02), q(1, .02), q(2, .02)], hi: [q(0, .98), q(1, .98), q(2, .98)], splats, sh: null, centers: c2 }, [splats.buffer, c2.buffer]);
}

async function load(file: File | null, folder?: Source[]) {
  if (file && /\.la[sz]$/i.test(file.name)) return loadPoints(file);
  post({ type: 'progress', text: 'Reading file…' });
  let lcc2: Lcc2Info | null = null;
  if (folder) { const r = await loadLcc2(folder, text => post({ type: 'progress', text })); ply = r.ply; lcc2 = r.info; }
  else ply = parsePly(await file!.arrayBuffer());
  const name = lcc2 ? `${lcc2.name}.lcc2` : file!.name;
  cloud = null;
  const L = layout(ply), n = ply.count;
  if (!n) throw new Error('The PLY contains no Gaussians.');
  post({ type: 'progress', text: `Decoding ${n.toLocaleString()} Gaussians…` });
  const dv = new DataView(ply.data.buffer, ply.data.byteOffset, ply.data.byteLength);
  const col = (name: string) => { const p = L.get(name)!, r = reader(p.type); return (i: number) => r(dv, i * ply.stride + p.offset); };
  const xyz = ['x', 'y', 'z'].map(col), sc = [0, 1, 2].map(i => col(`scale_${i}`)), rt = [0, 1, 2, 3].map(i => col(`rot_${i}`)), dc = [0, 1, 2].map(i => col(`f_dc_${i}`)), op = col('opacity');
  centers = new Float32Array(n * 3); alpha = new Float32Array(n);
  const rows = Math.ceil(n / 1024), splats = new Float32Array(4096 * rows * 4);
  const degree = L.degree && n <= 4_000_000 ? L.degree : 0;
  const sh = degree ? new Uint16Array(4096 * Math.ceil(n / 256) * 4) : null;
  const rest = sh ? Array.from({ length: L.rest }, (_, i) => col(`f_rest_${i}`)) : [];
  const nc = L.rest / 3;
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < n; i++) {
    const p = [xyz[0](i), xyz[1](i), xyz[2](i)];
    for (let k = 0; k < 3; k++) { centers[i * 3 + k] = p[k]; if (p[k] < min[k]) min[k] = p[k]; if (p[k] > max[k]) max[k] = p[k]; }
    alpha[i] = sig(op(i));
    const R = quatToMat([rt[0](i), rt[1](i), rt[2](i), rt[3](i)] as Quat), s = [Math.exp(2 * sc[0](i)), Math.exp(2 * sc[1](i)), Math.exp(2 * sc[2](i))];
    const c = (a: number, b: number) => R[a * 3] * R[b * 3] * s[0] + R[a * 3 + 1] * R[b * 3 + 1] * s[1] + R[a * 3 + 2] * R[b * 3 + 2] * s[2];
    splats.set([p[0], p[1], p[2], alpha[i], c(0, 0), c(0, 1), c(0, 2), c(1, 1), c(1, 2), c(2, 2), dc[0](i), dc[1](i), dc[2](i), 0, 0, 0], i * 16);
    if (sh) for (let k = 0; k < nc; k++) for (let ch = 0; ch < 3; ch++) sh[(i * 16 + k) * 4 + ch] = toHalf(rest[ch * nc + k](i));
    if (i % 250000 === 249999) post({ type: 'progress', text: `Decoding… ${Math.round(i / n * 100)}%` });
  }
  // Robust extent (ignores floaters) from a sample.
  const step = Math.max(1, Math.floor(n / 100000)), axis = [0, 1, 2].map(k => { const a: number[] = []; for (let i = 0; i < n; i += step) a.push(centers[i * 3 + k]); return a.sort((u, v) => u - v); });
  const q = (k: number, f: number) => axis[k][Math.floor(f * (axis[k].length - 1))];
  const c2 = centers.slice();
  post({ type: 'loaded', name, lcc2, count: n, degree: L.degree, shownDegree: degree, format: ply.format, props: ply.props.map(p => `${p.type} ${p.name}`), comments: ply.header.filter(h => h.startsWith('comment')), min, max,
    lo: [q(0, .02), q(1, .02), q(2, .02)], hi: [q(0, .98), q(1, .98), q(2, .98)], splats, sh, centers: c2 }, [splats.buffer, c2.buffer, ...(sh ? [sh.buffer] : [])]);
}

function pick(m: { mvp: number[]; x: number; y: number; w: number; h: number; up: number[]; cut: number }) {
  const M = m.mvp, found: { i: number; d: number; r: number }[] = [];
  for (let radius = cloud ? 4 : 6; radius <= 24 && !found.length; radius *= 2) for (let i = 0; i < alpha.length; i++) {
    if (alpha[i] < 0.1) continue;
    const x = centers[i * 3], y = centers[i * 3 + 1], z = centers[i * 3 + 2];
    if (m.up[0] * x + m.up[1] * y + m.up[2] * z > m.cut) continue;
    const w = M[3] * x + M[7] * y + M[11] * z + M[15]; if (w <= 0.05) continue;
    const sx = ((M[0] * x + M[4] * y + M[8] * z + M[12]) / w + 1) / 2 * m.w, sy = (1 - (M[1] * x + M[5] * y + M[9] * z + M[13]) / w) / 2 * m.h;
    const r = Math.hypot(sx - m.x, sy - m.y); if (r <= radius) found.push({ i, d: w, r });
  }
  if (!found.length) return null;
  if (cloud) return found.reduce((a, b) => (b.d < a.d ? b : a)).i; // nearest point under the cursor
  found.sort((a, b) => a.d - b.d);
  let acc = 0, depth = found[0].d;
  for (const f of found) { acc += (1 - acc) * alpha[f.i] * Math.exp(-(f.r * f.r) / 32); depth = f.d; if (acc > 0.6) break; }
  const near = found.filter(f => Math.abs(f.d - depth) <= 0.02 * depth);
  return near.reduce((a, b) => (b.r < a.r ? b : a)).i;
}
function attributes(i: number) {
  if (cloud) return [['file x', centers[i * 3] + cloud.shift[0]], ['file y', centers[i * 3 + 1] + cloud.shift[1]], ['file z', centers[i * 3 + 2] + cloud.shift[2]], ['intensity', cloud.intensity[i]], ['classification', cloud.classification[i]]] as [string, number][];
  const dv = new DataView(ply.data.buffer, ply.data.byteOffset + i * ply.stride, ply.stride);
  return ply.props.map(p => [p.name, reader(p.type)(dv, p.offset)] as [string, number]);
}

function doExport(x: Xform, o: ExportOpts, standard: boolean) {
  post({ type: 'progress', text: 'Transforming Gaussians…' });
  // "standard" hands importers a plain INRIA-layout PLY: no extra properties, no comments.
  const src = standard ? toStandard(ply) : ply;
  if (standard) o = { ...o, comments: [] };
  const t = transformPly(src, x, o);
  const blob = new Blob([t.header, t.data as BlobPart, t.tail as BlobPart]);
  post({ type: 'progress', text: 'Verifying the exported file…' });
  return blob.arrayBuffer().then(buf => {
    const out = parsePly(buf);
    const checks = validate(src, out, x, o);
    const sample = [0, Math.floor(ply.count / 2), ply.count - 1].map(i => {
      const read = (p: Ply) => { const v = new DataView(p.data.buffer, p.data.byteOffset + i * p.stride, p.stride); return p.props.map(q => reader(q.type)(v, q.offset)); };
      return { index: i, names: src.props.map(p => p.name), original: read(src), exported: read(out) };
    });
    // Transformed bounds for the metadata.
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < ply.count; i++) { const w = mv(x.R, centers.subarray(i * 3, i * 3 + 3) as any); for (let k = 0; k < 3; k++) { const v = x.scale * w[k] + x.t[k]; if (v < min[k]) min[k] = v; if (v > max[k]) max[k] = v; } }
    return { blob, checks, sample, min, max, header: t.header };
  });
}

onmessage = async (e: MessageEvent) => {
  const m = e.data;
  try {
    if (m.type === 'load') await load(m.file, m.folder);
    else if (m.type === 'pick') { const i = pick(m); post({ type: 'result', id: m.id, value: i === null ? null : { index: i, local: [centers[i * 3], centers[i * 3 + 1], centers[i * 3 + 2]], attributes: attributes(i) } }); }
    else if (m.type === 'exportLas') {
      const to: LasTarget = { ...m.target, shift: cloud!.shift };
      post({ type: 'result', id: m.id, value: await writeGeoreferenced(cloudFile, to, f => post({ type: 'progress', text: `Transforming points… ${Math.round(f * 100)}%` })) });
    }
    else if (m.type === 'export') post({ type: 'result', id: m.id, value: await doExport(m.xform, m.opts, m.standard) });
  } catch (err: any) { post({ type: 'error', id: m.id, message: err?.message || String(err) }); }
};
