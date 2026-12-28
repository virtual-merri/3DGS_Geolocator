// Spherical harmonic rotation using the same real basis as the original 3DGS code.
import { M3 } from './math';
export function shBasis([x, y, z]: number[], l: number): number[] {
  if (l === 1) { const c = 0.4886025119029199; return [-c * y, c * z, -c * x]; }
  if (l === 2) return [1.0925484305920792 * x * y, -1.0925484305920792 * y * z, 0.31539156525252005 * (2 * z * z - x * x - y * y), -1.0925484305920792 * x * z, 0.5462742152960396 * (x * x - y * y)];
  return [-0.5900435899266435 * y * (3 * x * x - y * y), 2.890611442640554 * x * y * z, -0.4570457994644658 * y * (4 * z * z - x * x - y * y),
    0.3731763325901154 * z * (2 * z * z - 3 * x * x - 3 * y * y), -0.4570457994644658 * x * (4 * z * z - x * x - y * y),
    1.445305721320277 * z * (x * x - y * y), -0.5900435899266435 * x * (x * x - 3 * y * y)];
}
function solve(A: number[][], B: number[][]): number[][] {
  const n = A.length, M = A.map((r, i) => [...r, ...B[i]]);
  for (let c = 0; c < n; c++) {
    let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < n; r++) if (r !== c) { const f = M[r][c] / M[c][c]; for (let k = c; k < M[r].length; k++) M[r][k] -= f * M[c][k]; }
  }
  return M.map((r, i) => r.slice(n).map(v => v / r[i]));
}
/** Per-band matrices D so that new = D * old when the scene is rotated by R. */
export function shRotation(R: M3, degree: number): number[][][] {
  const dirs: number[][] = [];
  for (let i = 0; i < 64; i++) { const z = 1 - (2 * i + 1) / 64, r = Math.sqrt(1 - z * z), a = i * 2.399963229728653; dirs.push([r * Math.cos(a), r * Math.sin(a), z]); }
  const out: number[][][] = [];
  for (let l = 1; l <= degree; l++) {
    const Y = dirs.map(d => shBasis(d, l));
    const Yr = dirs.map(([x, y, z]) => shBasis([R[0] * x + R[3] * y + R[6] * z, R[1] * x + R[4] * y + R[7] * z, R[2] * x + R[5] * y + R[8] * z], l)); // R^T d
    const n = 2 * l + 1;
    const AtA = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => Y.reduce((s, r) => s + r[i] * r[j], 0)));
    const AtB = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => Y.reduce((s, r, k) => s + r[i] * Yr[k][j], 0)));
    out.push(solve(AtA, AtB));
  }
  return out;
}
