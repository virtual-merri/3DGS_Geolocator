export interface Prop { name: string; type: string; offset: number; size: number }
export interface Ply {
  format: 'binary_little_endian' | 'ascii';
  header: string[];          // original header lines
  count: number;
  props: Prop[];
  stride: number;
  data: Uint8Array;          // packed little-endian vertex records
  tail: Uint8Array;          // any bytes after the vertex element
}
const SIZES: Record<string, number> = { char: 1, uchar: 1, int8: 1, uint8: 1, short: 2, ushort: 2, int16: 2, uint16: 2, int: 4, uint: 4, int32: 4, uint32: 4, float: 4, float32: 4, double: 8, float64: 8 };
export const reader = (type: string): ((v: DataView, o: number) => number) => ({
  char: (v, o) => v.getInt8(o), int8: (v, o) => v.getInt8(o), uchar: (v, o) => v.getUint8(o), uint8: (v, o) => v.getUint8(o),
  short: (v, o) => v.getInt16(o, true), int16: (v, o) => v.getInt16(o, true), ushort: (v, o) => v.getUint16(o, true), uint16: (v, o) => v.getUint16(o, true),
  int: (v, o) => v.getInt32(o, true), int32: (v, o) => v.getInt32(o, true), uint: (v, o) => v.getUint32(o, true), uint32: (v, o) => v.getUint32(o, true),
  float: (v, o) => v.getFloat32(o, true), float32: (v, o) => v.getFloat32(o, true), double: (v, o) => v.getFloat64(o, true), float64: (v, o) => v.getFloat64(o, true),
} as Record<string, (v: DataView, o: number) => number>)[type];
export const writer = (type: string): ((v: DataView, o: number, x: number) => void) => ({
  char: (v, o, x) => v.setInt8(o, x), int8: (v, o, x) => v.setInt8(o, x), uchar: (v, o, x) => v.setUint8(o, x), uint8: (v, o, x) => v.setUint8(o, x),
  short: (v, o, x) => v.setInt16(o, x, true), int16: (v, o, x) => v.setInt16(o, x, true), ushort: (v, o, x) => v.setUint16(o, x, true), uint16: (v, o, x) => v.setUint16(o, x, true),
  int: (v, o, x) => v.setInt32(o, x, true), int32: (v, o, x) => v.setInt32(o, x, true), uint: (v, o, x) => v.setUint32(o, x, true), uint32: (v, o, x) => v.setUint32(o, x, true),
  float: (v, o, x) => v.setFloat32(o, x, true), float32: (v, o, x) => v.setFloat32(o, x, true), double: (v, o, x) => v.setFloat64(o, x, true), float64: (v, o, x) => v.setFloat64(o, x, true),
} as Record<string, (v: DataView, o: number, x: number) => void>)[type];

export function parsePly(buf: ArrayBuffer): Ply {
  const bytes = new Uint8Array(buf);
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, Math.min(bytes.length, 65536)));
  const m = head.match(/end_header\r?\n/);
  if (!head.startsWith('ply') || !m) throw new Error('Not a PLY file (header not found).');
  const start = m.index! + m[0].length;
  const header = head.slice(0, start).split('\n').filter(l => l.length).map(l => l.replace(/\r$/, ''));
  let format = '' as Ply['format'], count = -1, element = '', elements = 0, stride = 0;
  const props: Prop[] = [];
  for (const line of header) {
    const t = line.trim().split(/\s+/);
    if (t[0] === 'format') {
      if (t[1] !== 'binary_little_endian' && t[1] !== 'ascii') throw new Error(`Unsupported PLY format "${t[1]}".`);
      format = t[1];
    } else if (t[0] === 'element') {
      element = t[1]; elements++;
      if (element === 'vertex') { if (elements !== 1) throw new Error('The vertex element must come first.'); count = +t[2]; }
      if (element === 'chunk') throw new Error('This is a compressed PLY. Export a standard (uncompressed) 3DGS PLY.');
    } else if (t[0] === 'property' && element === 'vertex') {
      if (t[1] === 'list' || !SIZES[t[1]]) throw new Error(`Unsupported vertex property: ${line}`);
      props.push({ type: t[1], name: t[2], offset: stride, size: SIZES[t[1]] });
      stride += SIZES[t[1]];
    }
  }
  if (!format || count < 0) throw new Error('PLY header is missing the format or vertex count.');
  if (format === 'binary_little_endian') {
    if (start + count * stride > bytes.length) throw new Error('PLY file is truncated: fewer vertex bytes than the header declares.');
    return { format, header, count, props, stride, data: bytes.subarray(start, start + count * stride), tail: bytes.subarray(start + count * stride) };
  }
  if (elements > 1) throw new Error('ASCII PLY files with extra elements are not supported.');
  const data = new Uint8Array(count * stride), dv = new DataView(data.buffer), w = props.map(p => writer(p.type));
  const dec = new TextDecoder('latin1'); let pos = start;
  for (let i = 0; i < count; i++) {
    let end = bytes.indexOf(10, pos); if (end < 0) end = bytes.length;
    if (pos >= bytes.length) throw new Error('ASCII PLY is truncated.');
    const t = dec.decode(bytes.subarray(pos, end)).trim().split(/\s+/); pos = end + 1;
    if (t.length < props.length) throw new Error(`ASCII PLY row ${i + 1} has too few values.`);
    for (let k = 0; k < props.length; k++) w[k](dv, i * stride + props[k].offset, Number(t[k]));
  }
  return { format, header, count, props, stride, data, tail: new Uint8Array(0) };
}

export interface Layout { get: (name: string) => Prop | undefined; degree: number; rest: number }
export function layout(p: Ply): Layout {
  const map = new Map(p.props.map(q => [q.name, q]));
  const need = ['x', 'y', 'z', 'scale_0', 'scale_1', 'scale_2', 'rot_0', 'rot_1', 'rot_2', 'rot_3', 'opacity', 'f_dc_0', 'f_dc_1', 'f_dc_2'];
  const miss = need.filter(n => !map.has(n));
  if (miss.length) throw new Error(`Not a Gaussian Splat PLY. Missing properties: ${miss.join(', ')}`);
  let rest = 0; while (map.has(`f_rest_${rest}`)) rest++;
  const degree = ({ 0: 0, 9: 1, 24: 2, 45: 3 } as Record<number, number>)[rest];
  if (degree === undefined) throw new Error(`Unrecognised spherical harmonic layout (${rest} f_rest values). Refusing to load, because rotation could corrupt colour.`);
  return { get: n => map.get(n), degree, rest };
}
