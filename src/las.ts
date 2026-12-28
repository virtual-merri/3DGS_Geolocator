// LAS 1.0-1.4 reading and georeferenced writing. Streams the file, so size is not limited by one buffer.
import { M3, V3, mv } from './math';

const STD_LENGTH = [20, 28, 26, 34, 57, 63, 30, 36, 38, 59, 67];
const RGB_AT: Record<number, number> = { 2: 20, 3: 28, 5: 28, 7: 30, 8: 30, 10: 30 };
const WAVE_FORMATS = [4, 5, 9, 10];
const CHUNK_POINTS = 200_000;

export interface Vlr { user: string; id: number; bytes: Uint8Array }
export interface LasHeader {
  major: number; minor: number; headerSize: number; pointOffset: number; format: number; recordLength: number; count: number;
  scale: V3; offset: V3; min: V3; max: V3; head: Uint8Array; vlrs: Vlr[]; gap: Uint8Array; evlrStart: number; evlrCount: number; waveStart: number;
}
const LAZ_HELP = 'LAZ (compressed LAS) is not supported yet. Convert it to LAS first (LAStools "laszip -i file.laz -o file.las", CloudCompare, or ArcGIS Pro "Convert LAS"), then load the .las.';
const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);
const read = async (f: Blob, a: number, b: number) => new Uint8Array(await f.slice(a, b).arrayBuffer());
const text = (b: Uint8Array) => new TextDecoder('latin1').decode(b).replace(/\0.*$/s, '');
const u64 = (v: DataView, o: number) => Number(v.getBigUint64(o, true));

export async function readLasHeader(file: Blob): Promise<LasHeader> {
  const first = await read(file, 0, 375);
  if (first.length < 227 || text(first.subarray(0, 4)) !== 'LASF') throw new Error('Not a LAS file (missing LASF signature).');
  const v = view(first), major = first[24], minor = first[25], headerSize = v.getUint16(94, true), pointOffset = v.getUint32(96, true), nv = v.getUint32(100, true);
  if (major !== 1 || minor > 4) throw new Error(`Unsupported LAS version ${major}.${minor}.`);
  if (first[104] & 0xc0) throw new Error(LAZ_HELP);
  const format = first[104], recordLength = v.getUint16(105, true);
  if (format > 10 || recordLength < STD_LENGTH[format]) throw new Error(`Unsupported LAS point format ${format} (record length ${recordLength}).`);
  const count = (minor >= 4 && u64(v, 247)) || v.getUint32(107, true);
  const v3 = (o: number, step = 8) => [0, 1, 2].map(k => v.getFloat64(o + k * step, true)) as V3;
  if (pointOffset + count * recordLength > file.size) throw new Error('LAS file is truncated: fewer point bytes than the header declares.');
  const block = await read(file, 0, pointOffset), bv = view(block), vlrs: Vlr[] = [];
  let p = headerSize;
  for (let i = 0; i < nv; i++) {
    if (p + 54 > pointOffset) throw new Error('LAS variable length records are damaged.');
    const len = bv.getUint16(p + 20, true), bytes = block.slice(p, p + 54 + len);
    vlrs.push({ user: text(bytes.subarray(2, 18)), id: bv.getUint16(p + 18, true), bytes });
    p += 54 + len;
  }
  return {
    major, minor, headerSize, pointOffset, format, recordLength, count, scale: v3(131), offset: v3(155), max: v3(179, 16), min: v3(187, 16),
    head: block.slice(0, headerSize), vlrs, gap: block.slice(p), evlrStart: minor >= 4 ? u64(v, 235) : 0, evlrCount: minor >= 4 ? v.getUint32(243, true) : 0, waveStart: minor >= 3 && headerSize >= 235 ? u64(v, 227) : 0,
  };
}

/** Calls fn with successive blocks of whole point records. */
async function records(file: Blob, h: LasHeader, fn: (bytes: Uint8Array, first: number, n: number) => void, progress?: (f: number) => void) {
  for (let i = 0; i < h.count; i += CHUNK_POINTS) {
    const n = Math.min(CHUNK_POINTS, h.count - i), a = h.pointOffset + i * h.recordLength;
    fn(await read(file, a, a + n * h.recordLength), i, n);
    progress?.((i + n) / h.count);
  }
}

export interface Cloud {
  header: LasHeader; step: number; count: number; shift: V3;
  xyz: Float32Array; rgb: Float32Array; intensity: Uint16Array; classification: Uint8Array; colourSource: 'RGB' | 'intensity';
}
/** Reads a display sample (every step-th point). Coordinates are file coordinates minus `shift`. */
export async function loadCloud(file: Blob, maxShown = 3_000_000, progress?: (f: number) => void): Promise<Cloud> {
  const h = await readLasHeader(file);
  if (!h.count) throw new Error('The LAS file contains no points.');
  const step = Math.max(1, Math.ceil(h.count / maxShown)), count = Math.ceil(h.count / step);
  const large = [...h.min, ...h.max].some(x => Math.abs(x) > 10000);
  const shift = (large ? h.min.map(x => Math.floor(x / 100) * 100) : [0, 0, 0]) as V3;
  const xyz = new Float32Array(count * 3), rgb = new Float32Array(count * 3), intensity = new Uint16Array(count), classification = new Uint8Array(count);
  const rgbAt = RGB_AT[h.format]; let out = 0, rgbMax = 0, iMax = 0;
  await records(file, h, (b, first, n) => {
    const v = view(b);
    for (let j = (step - (first % step)) % step; j < n; j += step) {
      const o = j * h.recordLength;
      for (let k = 0; k < 3; k++) xyz[out * 3 + k] = v.getInt32(o + k * 4, true) * h.scale[k] + h.offset[k] - shift[k];
      intensity[out] = v.getUint16(o + 12, true); if (intensity[out] > iMax) iMax = intensity[out];
      classification[out] = h.format < 6 ? b[o + 15] & 31 : b[o + 16];
      if (rgbAt) for (let k = 0; k < 3; k++) { const c = v.getUint16(o + rgbAt + k * 2, true); rgb[out * 3 + k] = c; if (c > rgbMax) rgbMax = c; }
      out++;
    }
  }, progress);
  const useRgb = !!rgbAt && rgbMax > 0;
  if (useRgb) { const d = rgbMax > 255 ? 65535 : 255; for (let i = 0; i < rgb.length; i++) rgb[i] /= d; }
  else {
    const s = Array.from(intensity.filter((_, i) => i % Math.max(1, Math.floor(count / 20000)) === 0)).sort((a, b) => a - b), top = s[Math.floor(s.length * 0.98)] || iMax || 1;
    for (let i = 0; i < count; i++) { const g = iMax ? 0.15 + 0.85 * Math.min(1, intensity[i] / top) : 0.75; rgb[i * 3] = rgb[i * 3 + 1] = rgb[i * 3 + 2] = g; }
  }
  return { header: h, step, count, shift, xyz, rgb, intensity, classification, colourSource: useRgb ? 'RGB' : 'intensity' };
}

export interface LasTarget { R: M3; scale: number; t: V3; shift: V3; epsg: number; wkt: string; verticalEpsg: number | null }
export interface LasResult { blob: Blob; checks: { name: string; pass: boolean; detail: string }[]; min: V3; max: V3 }

function makeVlr(user: string, id: number, data: Uint8Array, description: string): Uint8Array {
  const b = new Uint8Array(54 + data.length), v = view(b), enc = new TextEncoder();
  b.set(enc.encode(user), 2); v.setUint16(18, id, true); v.setUint16(20, data.length, true); b.set(enc.encode(description.slice(0, 31)), 22); b.set(data, 54);
  return b;
}
/** CRS record: WKT for LAS 1.4, GeoTIFF keys for earlier versions. */
function crsVlr(h: LasHeader, to: LasTarget): Uint8Array {
  if (h.minor >= 4) {
    const wkt = to.wkt.replace(/\]$/, `,AUTHORITY["EPSG","${to.epsg}"]]`);
    return makeVlr('LASF_Projection', 2112, new TextEncoder().encode(wkt + '\0'), 'OGC coordinate system WKT');
  }
  const keys = [[1024, 1], [3072, to.epsg], [3076, 9001], ...(to.verticalEpsg ? [[4096, to.verticalEpsg], [4099, 9001]] : [])];
  const d = new Uint8Array(8 + keys.length * 8), v = view(d);
  [1, 1, 0, keys.length].forEach((x, i) => v.setUint16(i * 2, x, true));
  keys.forEach(([k, val], i) => [k, 0, 1, val].forEach((x, j) => v.setUint16(8 + i * 8 + j * 2, x, true)));
  return makeVlr('LASF_Projection', 34735, d, 'GeoTIFF keys');
}

export async function writeGeoreferenced(file: Blob, to: LasTarget, progress?: (f: number) => void): Promise<LasResult> {
  const h = await readLasHeader(file);
  const world = (x: number, y: number, z: number): V3 => { const w = mv(to.R, [x - to.shift[0], y - to.shift[1], z - to.shift[2]]); return [to.scale * w[0] + to.t[0], to.scale * w[1] + to.t[1], to.scale * w[2] + to.t[2]]; };
  // New offset and scale from the transformed corners of the original bounds.
  const corners = [...Array(8)].map((_, i) => world(i & 1 ? h.max[0] : h.min[0], i & 2 ? h.max[1] : h.min[1], i & 4 ? h.max[2] : h.min[2]));
  const offset = [0, 1, 2].map(k => Math.floor(Math.min(...corners.map(c => c[k])))) as V3;
  const extent = Math.max(...[0, 1, 2].map(k => Math.max(...corners.map(c => c[k])) - offset[k]));
  let res = Math.max(0.00001, Math.min(...h.scale.map(Math.abs)) || 0.001);
  while (extent / res > 2_000_000_000) res *= 10;
  const min: V3 = [Infinity, Infinity, Infinity], max: V3 = [-Infinity, -Infinity, -Infinity];
  const parts: Uint8Array[] = [], wave = WAVE_FORMATS.includes(h.format) ? STD_LENGTH[h.format] - 12 : 0;
  await records(file, h, (b, _first, n) => {
    const v = view(b);
    for (let j = 0; j < n; j++) {
      const o = j * h.recordLength;
      const w = world(v.getInt32(o, true) * h.scale[0] + h.offset[0], v.getInt32(o + 4, true) * h.scale[1] + h.offset[1], v.getInt32(o + 8, true) * h.scale[2] + h.offset[2]);
      for (let k = 0; k < 3; k++) {
        const q = Math.round((w[k] - offset[k]) / res); v.setInt32(o + k * 4, q, true);
        const stored = q * res + offset[k]; if (stored < min[k]) min[k] = stored; if (stored > max[k]) max[k] = stored;
      }
      if (wave) { const d = mv(to.R, [0, 1, 2].map(k => v.getFloat32(o + wave + k * 4, true))); for (let k = 0; k < 3; k++) v.setFloat32(o + wave + k * 4, d[k] * to.scale, true); }
    }
    parts.push(b);
  }, progress);

  const kept = h.vlrs.filter(r => r.user !== 'LASF_Projection').map(r => r.bytes), vlrs = [...kept, crsVlr(h, to)];
  const pointOffset = h.headerSize + vlrs.reduce((s, r) => s + r.length, 0) + h.gap.length;
  const pointsEnd = pointOffset + h.count * h.recordLength, delta = pointsEnd - (h.pointOffset + h.count * h.recordLength);
  // Trailing data (EVLRs, internal waveforms): keep everything except old CRS records.
  const tail: Uint8Array[] = []; let evlrs = 0, evlrStart = 0;
  const rest = await read(file, h.pointOffset + h.count * h.recordLength, file.size);
  if (h.evlrCount) {
    let p = h.evlrStart - (h.pointOffset + h.count * h.recordLength);
    tail.push(rest.subarray(0, p)); evlrStart = pointsEnd + p;
    for (let i = 0; i < h.evlrCount; i++) {
      const ev = view(rest), size = 60 + u64(ev, p + 20);
      if (text(rest.subarray(p + 2, p + 18)) !== 'LASF_Projection') { tail.push(rest.subarray(p, p + size)); evlrs++; }
      p += size;
    }
  } else tail.push(rest);
  const head = h.head.slice(), hv = view(head);
  hv.setUint32(96, pointOffset, true); hv.setUint32(100, vlrs.length, true);
  if (h.minor >= 4) hv.setUint16(6, hv.getUint16(6, true) | 0x10, true); else if (h.minor >= 2) hv.setUint16(6, hv.getUint16(6, true) & ~0x10, true);
  for (let k = 0; k < 3; k++) {
    hv.setFloat64(131 + k * 8, res, true); hv.setFloat64(155 + k * 8, offset[k], true);
    hv.setFloat64(179 + k * 16, max[k], true); hv.setFloat64(187 + k * 16, min[k], true);
  }
  if (h.waveStart) hv.setBigUint64(227, BigInt(h.waveStart + delta), true);
  if (h.minor >= 4) { hv.setBigUint64(235, BigInt(evlrs ? evlrStart : 0), true); hv.setUint32(243, evlrs, true); }
  const blob = new Blob([head, ...vlrs, h.gap, ...parts, ...tail] as BlobPart[]);

  // Read the result back and compare a sample with the source.
  const out = await readLasHeader(blob), step = Math.max(1, Math.floor(h.count / 2000));
  let err = 0, differing = 0;
  for (let i = 0; i < h.count; i += step) {
    const a = await read(file, h.pointOffset + i * h.recordLength, h.pointOffset + (i + 1) * h.recordLength);
    const b = await read(blob, out.pointOffset + i * out.recordLength, out.pointOffset + (i + 1) * out.recordLength);
    const av = view(a), bv = view(b), w = world(...[0, 1, 2].map(k => av.getInt32(k * 4, true) * h.scale[k] + h.offset[k]) as V3);
    for (let k = 0; k < 3; k++) err = Math.max(err, Math.abs(bv.getInt32(k * 4, true) * out.scale[k] + out.offset[k] - w[k]));
    for (let k = 12; k < h.recordLength; k++) if (!(wave && k >= wave && k < wave + 12) && a[k] !== b[k]) { differing++; break; }
  }
  return {
    blob, min, max, checks: [
      { name: 'Point count', pass: out.count === h.count, detail: `${h.count} original, ${out.count} exported` },
      { name: 'Point format and record length', pass: out.format === h.format && out.recordLength === h.recordLength, detail: `format ${out.format}, ${out.recordLength} bytes` },
      { name: 'Unchanged attributes are byte-identical', pass: differing === 0, detail: `${differing} differing records (sampled)` },
      { name: 'Positions match the transformation', pass: err <= res / 2 + 1e-6, detail: `maximum error ${(err * 1000).toFixed(3)} mm at ${res} m resolution (sampled)` },
    ],
  };
}
