// Applies a similarity transform to every Gaussian, preserving everything else byte for byte.
import { Ply, Prop, layout, reader, writer } from './ply';
import { M3, V3, Quat, mv, matToQuat, qmul, quatToMat, mm, transpose } from './math';
import { shRotation } from './sh';

export interface Xform { R: M3; scale: number; t: V3 }
export interface ExportOpts { origin: V3; absolute: boolean; comments: string[] }

export function transformPly(src: Ply, x: Xform, o: ExportOpts): { header: string; data: Uint8Array; tail: Uint8Array; props: Prop[]; stride: number } {
  const L = layout(src);
  // Absolute projected coordinates need double precision for x, y, z.
  let stride = 0;
  const props = src.props.map(p => {
    const type = o.absolute && (p.name === 'x' || p.name === 'y' || p.name === 'z') ? 'double' : p.type;
    const q = { name: p.name, type, offset: stride, size: type === 'double' ? 8 : p.size };
    stride += q.size; return q;
  });
  const data = new Uint8Array(src.count * stride);
  if (stride === src.stride) data.set(src.data);
  else for (let i = 0; i < src.count; i++) for (let k = 0; k < props.length; k++) {
    const a = src.props[k], b = props[k];
    if (a.type === b.type) data.set(src.data.subarray(i * src.stride + a.offset, i * src.stride + a.offset + a.size), i * stride + b.offset);
  }
  const sv = new DataView(src.data.buffer, src.data.byteOffset, src.data.byteLength), dv = new DataView(data.buffer);
  const at = (n: string) => { const a = src.props.find(p => p.name === n)!, b = props.find(p => p.name === n)!; return { so: a.offset, to: b.offset, r: reader(a.type), w: writer(b.type) }; };
  const pos = ['x', 'y', 'z'].map(at), rot = [0, 1, 2, 3].map(i => at(`rot_${i}`)), sc = [0, 1, 2].map(i => at(`scale_${i}`));
  const nrm = L.get('nx') && L.get('ny') && L.get('nz') ? ['nx', 'ny', 'nz'].map(at) : null;
  const rest = Array.from({ length: L.rest }, (_, i) => at(`f_rest_${i}`));
  const nc = L.rest / 3, D = shRotation(x.R, L.degree);
  const q = matToQuat(x.R), ls = Math.log(x.scale);
  const identity = x.R.every((v, i) => Math.abs(v - (i % 4 === 0 ? 1 : 0)) < 1e-12);
  const tmp = new Float64Array(16);
  for (let i = 0; i < src.count; i++) {
    const s = i * src.stride, d = i * stride;
    const p = pos.map(f => f.r(sv, s + f.so));
    const w = mv(x.R, p);
    for (let k = 0; k < 3; k++) pos[k].w(dv, d + pos[k].to, x.scale * w[k] + x.t[k] - (o.absolute ? 0 : o.origin[k]));
    if (ls !== 0) for (const f of sc) f.w(dv, d + f.to, f.r(sv, s + f.so) + ls);
    if (identity) continue;
    const nq = qmul(q, rot.map(f => f.r(sv, s + f.so)) as Quat); // stored order w,x,y,z
    for (let k = 0; k < 4; k++) rot[k].w(dv, d + rot[k].to, nq[k]);
    if (nrm) { const n = mv(x.R, nrm.map(f => f.r(sv, s + f.so))); for (let k = 0; k < 3; k++) nrm[k].w(dv, d + nrm[k].to, n[k]); }
    // f_rest is channel-major: all red coefficients, then green, then blue.
    for (let c = 0; c < 3 && L.degree; c++) {
      for (let k = 0; k < nc; k++) { const f = rest[c * nc + k]; tmp[k] = f.r(sv, s + f.so); }
      let base = 0;
      for (let l = 0; l < L.degree; l++) {
        const M = D[l], n = M.length;
        for (let a = 0; a < n; a++) { let v = 0; for (let b = 0; b < n; b++) v += M[a][b] * tmp[base + b]; const f = rest[c * nc + base + a]; f.w(dv, d + f.to, v); }
        base += n;
      }
    }
  }
  const header = ['ply', 'format binary_little_endian 1.0',
    ...src.header.filter(l => /^(comment|obj_info)\b/.test(l)),
    ...o.comments.map(c => `comment ${c}`)];
  let inVertex = false;
  for (const l of src.header) {
    const t = l.trim().split(/\s+/);
    if (t[0] === 'element') { inVertex = t[1] === 'vertex'; header.push(l); }
    else if (t[0] === 'property') header.push(inVertex && (t[2] === 'x' || t[2] === 'y' || t[2] === 'z') && o.absolute ? `property double ${t[2]}` : l);
  }
  header.push('end_header');
  return { header: header.join('\n') + '\n', data, tail: src.tail, props, stride };
}

export interface Check { name: string; pass: boolean; detail: string }
/** Independent read-back comparison of an exported PLY against its source. */
export function validate(src: Ply, out: Ply, x: Xform, o: ExportOpts): Check[] {
  const checks: Check[] = [];
  const add = (name: string, pass: boolean, detail: string) => checks.push({ name, pass, detail });
  add('Gaussian count', src.count === out.count, `${src.count} original, ${out.count} exported`);
  const a = src.props.map(p => p.name), b = out.props.map(p => p.name);
  add('Property names and order', a.join() === b.join(), `${a.length} original, ${b.length} exported`);
  const types = src.props.filter((p, i) => p.type !== out.props[i]?.type).map(p => p.name);
  add('Property types', o.absolute ? types.every(n => 'xyz'.includes(n)) : types.length === 0, types.length ? `changed: ${types.join(', ')}` : 'identical');
  if (src.count !== out.count || a.join() !== b.join()) return checks;
  const changed = /^(x|y|z|nx|ny|nz|rot_\d|scale_\d|f_rest_\d+)$/;
  const sv = new DataView(src.data.buffer, src.data.byteOffset), ov = new DataView(out.data.buffer, out.data.byteOffset);
  let diff = 0; const keep = src.props.map((p, i) => [p, out.props[i]] as const).filter(([p]) => !changed.test(p.name));
  for (let i = 0; i < src.count; i++) for (const [p, q] of keep) for (let k = 0; k < p.size; k++)
    if (src.data[i * src.stride + p.offset + k] !== out.data[i * out.stride + q.offset + k]) { diff++; break; }
  add('Unchanged attributes are byte-identical', diff === 0, `${keep.map(k => k[0].name).join(', ')}: ${diff} differing values`);
  // Geometry: position and covariance on a sample.
  const g = (v: DataView, p: Ply, i: number, n: string) => { const q = p.props.find(r => r.name === n)!; return reader(q.type)(v, i * p.stride + q.offset); };
  let ePos = 0, eCov = 0; const step = Math.max(1, Math.floor(src.count / 2000));
  const cov = (v: DataView, p: Ply, i: number) => {
    const R = quatToMat([0, 1, 2, 3].map(k => g(v, p, i, `rot_${k}`)) as Quat), s = [0, 1, 2].map(k => Math.exp(2 * g(v, p, i, `scale_${k}`)));
    return mm(mm(R, [s[0], 0, 0, 0, s[1], 0, 0, 0, s[2]]), transpose(R));
  };
  for (let i = 0; i < src.count; i += step) {
    const w = mv(x.R, ['x', 'y', 'z'].map(n => g(sv, src, i, n)));
    ['x', 'y', 'z'].forEach((n, k) => { ePos = Math.max(ePos, Math.abs(g(ov, out, i, n) + (o.absolute ? 0 : o.origin[k]) - (x.scale * w[k] + x.t[k]))); });
    const want = mm(mm(x.R, cov(sv, src, i)), transpose(x.R)).map(v => v * x.scale ** 2), got = cov(ov, out, i);
    const norm = Math.max(...want.map(Math.abs)) || 1;
    eCov = Math.max(eCov, ...want.map((v, k) => Math.abs(v - got[k]) / norm));
  }
  add('Positions match the transformation', ePos < 0.002, `maximum error ${(ePos * 1000).toFixed(4)} mm (sampled)`);
  add('Gaussian shape and orientation (covariance)', eCov < 1e-3, `maximum relative error ${eCov.toExponential(2)} (sampled)`);
  return checks;
}
