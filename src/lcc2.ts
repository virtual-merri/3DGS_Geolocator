// LCC2 format (c) XGRIDS. See https://github.com/xgrids/LCC2Whitepaper for the specification and licence.
// Reads an XGRIDS LCC2 folder (white paper v0.0.3) with SPZ (v1-3), SOG (v2/v3) or PLY chunks.
import { Ply, parsePly } from './ply';
import { emptyStandard, toStandard, STRIDE } from './standard';

export interface Source { path: string; file: Blob }
interface Chunk { count: number; write: (i: number, dv: DataView, o: number) => void }
const logit = (a: number) => { const c = Math.min(1 - 1 / 510, Math.max(1 / 510, a)); return Math.log(c / (1 - c)); };
/** Writes one Gaussian into the standard layout. sh[k*3+c] is coefficient k, channel c. */
function put(dv: DataView, o: number, pos: number[], dc: number[], sh: ArrayLike<number>, opacity: number, scale: number[], q: number[]) {
  const f = (k: number, v: number) => dv.setFloat32(o + k * 4, v, true);
  for (let k = 0; k < 3; k++) { f(k, pos[k]); f(6 + k, dc[k]); f(55 + k, scale[k]); }
  for (let k = 0; k < sh.length / 3; k++) for (let c = 0; c < 3; c++) f(9 + c * 15 + k, sh[k * 3 + c]);
  f(54, opacity); for (let k = 0; k < 4; k++) f(58 + k, q[k]); // w,x,y,z
}

async function inflate(data: Blob, format: 'gzip' | 'deflate-raw'): Promise<ArrayBuffer> {
  return new Response(data.stream().pipeThrough(new (self as any).DecompressionStream(format))).arrayBuffer();
}
export async function decodeSpz(blob: Blob): Promise<Chunk> {
  const magic = new Uint8Array(await blob.slice(0, 4).arrayBuffer());
  if (magic[0] !== 0x1f || magic[1] !== 0x8b) throw new Error('This SPZ is a newer (version 4) file, which is not supported. In LCC Studio, convert the LCC2 again choosing SOG.');
  const b = new Uint8Array(await inflate(blob, 'gzip')), h = new DataView(b.buffer);
  const version = h.getUint32(4, true), n = h.getUint32(8, true), degree = b[12], frac = b[13];
  if (h.getUint32(0, true) !== 0x5053474e || version < 2 || version > 3) throw new Error(`Unsupported SPZ version ${version}. Convert the LCC2 again choosing SOG.`);
  const dim = [0, 3, 8, 15][degree]; if (dim === undefined) throw new Error(`Unsupported SPZ SH degree ${degree}.`);
  const rb = version === 3 ? 4 : 3;
  const P = 16, A = P + n * 9, C = A + n, S = C + n * 3, R = S + n * 3, H = R + n * rb;
  if (b.length < H + n * dim * 3) throw new Error('SPZ chunk is truncated.');
  const sh = new Float32Array(dim * 3);
  return {
    count: n, write(i, dv, o) {
      const pos = [0, 1, 2].map(k => { const j = P + i * 9 + k * 3; return (((b[j] | b[j + 1] << 8 | b[j + 2] << 16) << 8) >> 8) / (1 << frac); });
      let q: number[];
      if (version === 3) {
        let c = h.getUint32(R + i * 4, true); const big = c >>> 30, xyzw = [0, 0, 0, 0]; let sum = 0;
        for (let k = 3; k >= 0; k--) if (k !== big) { const v = Math.SQRT1_2 * (c & 511) / 511; xyzw[k] = (c >>> 9) & 1 ? -v : v; sum += v * v; c >>>= 10; }
        xyzw[big] = Math.sqrt(Math.max(0, 1 - sum)); q = [xyzw[3], xyzw[0], xyzw[1], xyzw[2]];
      } else {
        const x = b[R + i * 3] / 127.5 - 1, y = b[R + i * 3 + 1] / 127.5 - 1, z = b[R + i * 3 + 2] / 127.5 - 1;
        q = [Math.sqrt(Math.max(0, 1 - x * x - y * y - z * z)), x, y, z];
      }
      for (let k = 0; k < dim * 3; k++) sh[k] = (b[H + i * dim * 3 + k] - 128) / 128;
      put(dv, o, pos, [0, 1, 2].map(k => (b[C + i * 3 + k] / 255 - 0.5) / 0.15), sh, logit(b[A + i] / 255), [0, 1, 2].map(k => b[S + i * 3 + k] / 16 - 10), q);
    },
  };
}

export async function unzip(blob: Blob): Promise<Map<string, Blob>> {
  const tailStart = Math.max(0, blob.size - 65558), tail = new DataView(await blob.slice(tailStart).arrayBuffer());
  let e = tail.byteLength - 22; while (e >= 0 && tail.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw new Error('Damaged SOG archive.');
  const n = tail.getUint16(e + 10, true), size = tail.getUint32(e + 12, true), start = tail.getUint32(e + 16, true);
  const cd = new DataView(await blob.slice(start, start + size).arrayBuffer()), out = new Map<string, Blob>();
  for (let i = 0, p = 0; i < n; i++) {
    const method = cd.getUint16(p + 10, true), csize = cd.getUint32(p + 20, true), nl = cd.getUint16(p + 28, true), local = cd.getUint32(p + 42, true);
    const name = new TextDecoder().decode(new Uint8Array(cd.buffer, p + 46, nl));
    const lh = new DataView(await blob.slice(local, local + 30).arrayBuffer()), from = local + 30 + lh.getUint16(26, true) + lh.getUint16(28, true);
    const body = blob.slice(from, from + csize);
    if (method !== 0 && method !== 8) throw new Error('Unsupported compression inside SOG archive.');
    out.set(name, method === 0 ? body : new Blob([await inflate(body, 'deflate-raw')]));
    p += 46 + nl + cd.getUint16(p + 30, true) + cd.getUint16(p + 32, true);
  }
  return out;
}
/** Exact RGBA bytes of a lossless WebP (a 2D canvas would premultiply alpha and lose precision). */
async function pixels(blob: Blob): Promise<{ d: Uint8Array; w: number; h: number }> {
  const bmp = await createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
  const { width: w, height: h } = bmp, gl = new OffscreenCanvas(1, 1).getContext('webgl2')!;
  const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
  gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, bmp);
  gl.bindFramebuffer(gl.FRAMEBUFFER, gl.createFramebuffer()); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
  const d = new Uint8Array(w * h * 4); gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, d);
  bmp.close(); gl.getExtension('WEBGL_lose_context')?.loseContext();
  return { d, w, h };
}
export async function decodeSog(files: Map<string, Blob>): Promise<Chunk> {
  const metaBlob = files.get('meta.json'); if (!metaBlob) throw new Error('SOG chunk has no meta.json.');
  const m = JSON.parse(await metaBlob.text()), version = m.version ?? 1;
  if (version !== 2 && version !== 3) throw new Error(`Unsupported SOG version ${version}. Convert the LCC2 again choosing SPZ.`);
  const img = (name: string) => { const f = files.get(name); if (!f) throw new Error(`SOG chunk is missing ${name}.`); return pixels(f); };
  const [lo, hi] = [await img(m.means.files[0]), await img(m.means.files[1])], sc = await img(m.scales.files[0]), qt = await img(m.quats.files[0]), s0 = await img(m.sh0.files[0]);
  const bands = m.shN ? (m.shN.bands ?? Math.round(Math.sqrt(1 + [3, 8, 15, 24].find(v => v === m.shN.coeffs)! ) - 1)) : 0;
  const dim = [0, 3, 8, 15, 24][bands], cent = bands ? await img(m.shN.files.find((f: string) => /centroid/.test(f))) : null, lab = bands ? await img(m.shN.files.find((f: string) => /label/.test(f))) : null;
  const sh = new Float32Array(Math.min(dim, 15) * 3);
  return {
    count: m.count, write(i, dv, o) {
      const j = i * 4;
      const pos = [0, 1, 2].map(k => { const v = (lo.d[j + k] | hi.d[j + k] << 8) / 65535, n = m.means.mins[k] + v * (m.means.maxs[k] - m.means.mins[k]); return Math.sign(n) * (Math.exp(Math.abs(n)) - 1); });
      let q: number[];
      if (version === 3) {
        const p = [0, 1, 2].map(k => (qt.d[j + k] - 128) / 127), len = Math.hypot(...p), half = len * Math.PI / 2, s = len ? Math.sin(half) / len : 0;
        q = [Math.cos(half), p[0] * s, p[1] * s, p[2] * s];
      } else {
        const abc = [0, 1, 2].map(k => (qt.d[j + k] / 255 - 0.5) * Math.SQRT2), mode = qt.d[j + 3] - 252;
        q = [...abc]; q.splice(mode, 0, Math.sqrt(Math.max(0, 1 - abc.reduce((s, v) => s + v * v, 0))));
      }
      if (cent) {
        const label = lab!.d[j] | lab!.d[j + 1] << 8 | (version === 3 ? lab!.d[j + 2] << 16 : 0);
        for (let k = 0; k < sh.length / 3; k++) { const at = (Math.floor(label / 64) * cent.w + (label % 64) * dim + k) * 4; for (let c = 0; c < 3; c++) sh[k * 3 + c] = m.shN.codebook[cent.d[at + c]]; }
      }
      const a = version === 3 ? (s0.d[j + 3] / 204) ** 2 : s0.d[j + 3] / 255;
      put(dv, o, pos, [0, 1, 2].map(k => m.sh0.codebook[s0.d[j + k]]), sh, logit(a), [0, 1, 2].map(k => m.scales.codebook[sc.d[j + k]]), q);
    },
  };
}

export interface Lcc2Info { name: string; splats: number; epsg: number | string | null; splatType: string; files: number; notes: string[] }
interface Range { file: number | string; start: number; count: number; depth: number; leaf: boolean }

export async function loadLcc2(sources: Source[], progress: (s: string) => void): Promise<{ ply: Ply; info: Lcc2Info }> {
  const norm = (p: string) => p.replace(/\\/g, '/').replace(/^\.?\//, '');
  const metas = sources.filter(s => /\.lcc2$/i.test(s.path));
  if (metas.length !== 1) throw new Error(metas.length ? 'More than one .lcc2 file in that folder. Choose a single scene folder.' : 'No .lcc2 file found. Choose the folder that contains the .lcc2 file and its data folder.');
  let meta: any; try { meta = JSON.parse(await metas[0].file.text()); } catch { throw new Error('The .lcc2 file is not readable JSON.'); }
  const base = norm(metas[0].path).replace(/[^/]*$/, ''), byPath = new Map(sources.map(s => [norm(s.path), s.file]));
  const root = meta.root; if (!root) throw new Error('The .lcc2 file has no "root" tree.');
  const table: any[] = root.splatFiles ?? root.data?.splatFiles ?? meta.splatFiles; if (!Array.isArray(table)) throw new Error('The .lcc2 file has no splatFiles list.');

  const ranges: Range[] = [];
  (function walk(node: any, depth: number) {
    if (!node || typeof node !== 'object') return;
    const g = node.data?.['3dgs'];
    const kids: any[] = Array.isArray(node.child) ? node.child : node.child ? Object.values(node.child) : [];
    if (g && g.count > 0) ranges.push({ file: g.name, start: g.start ?? 0, count: g.count, depth, leaf: !kids.length });
    kids.forEach(k => walk(k, depth + 1));
  })(root, 0);
  if (!ranges.length) throw new Error('No Gaussian data found in the LCC2 tree.');

  // Use one level of detail only: the finest. Mixing levels would duplicate geometry.
  const sum = (r: Range[]) => r.reduce((s, x) => s + x.count, 0);
  const finest: number | null = Array.isArray(meta.lodSplats) && meta.lodSplats.length ? Math.max(...meta.lodSplats) : null;
  let use = ranges.filter(r => r.leaf);
  if (finest !== null && sum(use) !== finest) {
    const depths = [...new Set(ranges.map(r => r.depth))].map(d => ranges.filter(r => r.depth === d));
    const match = depths.find(r => sum(r) === finest);
    if (!match) throw new Error(`Could not identify the full-detail level: lodSplats says ${finest.toLocaleString()} Gaussians, leaf nodes hold ${sum(use).toLocaleString()}. Please send this .lcc2 file so the reader can be corrected.`);
    use = match;
  }
  const total = sum(use);
  if (total > 6_000_000) throw new Error(`This scene has ${total.toLocaleString()} Gaussians at full detail, too many for the browser (limit 6,000,000). Crop it in LCC Model Editor or export it in sections.`);

  const ply = emptyStandard(total), dv = new DataView(ply.data.buffer);
  const byFile = new Map<number | string, Range[]>();
  for (const r of use) { if (!byFile.has(r.file)) byFile.set(r.file, []); byFile.get(r.file)!.push(r); }
  let at = 0, done = 0;
  for (const [key, list] of byFile) {
    const entry = typeof key === 'number' || /^\d+$/.test(String(key)) ? table[+key] : key;
    const rel = norm(typeof entry === 'string' ? entry : entry?.path ?? entry?.name ?? '');
    const found = [base + rel, base + 'data/3dgs/' + rel].find(p => byPath.has(p));
    if (!rel || !found) throw new Error(`The LCC2 refers to "${rel || key}", which is not in the chosen folder.`);
    progress(`Decoding LCC2 chunk ${++done} of ${byFile.size}…`);
    const file = byPath.get(found)!, lower = found.toLowerCase();
    let chunk: Chunk;
    if (lower.endsWith('.spz')) chunk = await decodeSpz(file);
    else if (lower.endsWith('.sog')) chunk = await decodeSog(await unzip(file));
    else if (lower.endsWith('meta.json')) { const dir = found.replace(/[^/]*$/, ''); chunk = await decodeSog(new Map([...byPath].filter(([p]) => p.startsWith(dir)).map(([p, f]) => [p.slice(dir.length), f]))); }
    else if (lower.endsWith('.ply')) { const p = toStandard(parsePly(await file.arrayBuffer())); chunk = { count: p.count, write: (i, d, o) => new Uint8Array(d.buffer).set(p.data.subarray(i * STRIDE, (i + 1) * STRIDE), o) }; }
    else throw new Error(`Unsupported chunk type: ${found}`);
    for (const r of list) {
      if (r.start < 0 || r.start + r.count > chunk.count) throw new Error(`Node range ${r.start}+${r.count} is outside "${rel}" (${chunk.count} Gaussians). This LCC2 layout differs from the white paper reading; please send a sample.`);
      for (let i = r.start; i < r.start + r.count; i++) chunk.write(i, dv, at++ * STRIDE);
    }
  }
  const notes: string[] = [];
  if (meta.env) notes.push('environment (sky) splats were left out');
  const identity = (a: any, v: number) => !Array.isArray(a) || a.every(x => x === v);
  if (!identity(meta.offset, 0) || !identity(meta.shift, 0) || !identity(meta.scale, 1)) notes.push('the file has non-default offset/shift/scale values, which the white paper marks as reserved; they were not applied');
  return { ply, info: { name: meta.name || metas[0].path.split('/').pop()!.replace(/\.lcc2$/i, ''), splats: total, epsg: meta.epsg || null, splatType: meta.splatType ?? '', files: byFile.size, notes } };
}
