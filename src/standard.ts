// The standard (INRIA) 3DGS PLY layout: the safest thing to hand to third-party importers.
import { Ply, Prop, layout, reader } from './ply';
export const STANDARD = ['x', 'y', 'z', 'nx', 'ny', 'nz', 'f_dc_0', 'f_dc_1', 'f_dc_2', ...Array.from({ length: 45 }, (_, i) => `f_rest_${i}`), 'opacity', 'scale_0', 'scale_1', 'scale_2', 'rot_0', 'rot_1', 'rot_2', 'rot_3'];
export const STRIDE = STANDARD.length * 4;
export function emptyStandard(count: number): Ply {
  const props: Prop[] = STANDARD.map((name, i) => ({ name, type: 'float', offset: i * 4, size: 4 }));
  return { format: 'binary_little_endian', header: ['ply', 'format binary_little_endian 1.0', `element vertex ${count}`, ...STANDARD.map(n => `property float ${n}`), 'end_header'], count, props, stride: STRIDE, data: new Uint8Array(count * STRIDE), tail: new Uint8Array(0) };
}
/** Reorders to the standard layout as float32, drops extra properties and comments, pads missing normals/SH with zero. */
export function toStandard(src: Ply): Ply {
  const L = layout(src), out = emptyStandard(src.count), nc = L.rest / 3;
  const sv = new DataView(src.data.buffer, src.data.byteOffset, src.data.byteLength), dv = new DataView(out.data.buffer);
  STANDARD.forEach((name, k) => {
    const m = name.match(/^f_rest_(\d+)$/);
    let from = name;
    if (m) { const c = Math.floor(+m[1] / 15), j = +m[1] % 15; from = j < nc ? `f_rest_${c * nc + j}` : ''; }
    const p = L.get(from); if (!p) return;
    const r = reader(p.type);
    for (let i = 0; i < src.count; i++) dv.setFloat32(i * STRIDE + k * 4, r(sv, i * src.stride + p.offset), true);
  });
  return out;
}
