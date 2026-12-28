import { tmForward, tmInverse, makeCrs, helmert94to2020, project, unproject } from '../src/geo';
import { solve, Settings, UP_MATRIX } from '../src/transform';
import { shRotation, shBasis } from '../src/sh';
import { mv, mm, rotZ, quatToMat, matToQuat } from '../src/math';
import { cameraBasis } from '../src/renderer';
let fails = 0;
const ok = (n: string, c: boolean, d = '') => { console.log(`${c ? 'PASS' : 'FAIL'}  ${n} ${d}`); if (!c) fails++; };
const g94 = makeCrs(28355)!, g20 = makeCrs(7855)!;
const [E, N] = tmForward(-(37 + 57 / 60 + 3.7203 / 3600), 144 + 25 / 60 + 29.5244 / 3600, g94);
ok('Flinders Peak MGA94 z55', Math.abs(E - 273741.297) < 0.002 && Math.abs(N - 5796489.777) < 0.002, `${E.toFixed(3)} ${N.toFixed(3)}`);
const al = helmert94to2020([-4052051.7643, 4212836.2017, -2545106.0245]);
ok('ICSM Alice Springs GDA94->GDA2020', al.every((v, i) => Math.abs(v - [-4052052.7379, 4212835.9897, -2545104.5898][i]) < 0.0002), al.map(v => v.toFixed(4)).join(' '));
const ll = tmInverse(E, N, g94), rt = tmForward(ll[0], ll[1], g94);
ok('TM round trip', Math.hypot(rt[0] - E, rt[1] - N) < 1e-6);
const a = project(-37.772, 144.961, g20), b = project(-37.772, 144.961, g94);
ok('GDA2020 sits ~1.7 m NNE of GDA94 in Brunswick', a[0] - b[0] > 0.4 && a[0] - b[0] < 1.2 && a[1] - b[1] > 1.2 && a[1] - b[1] < 1.8, `dE ${(a[0] - b[0]).toFixed(3)} dN ${(a[1] - b[1]).toFixed(3)}`);
const u = unproject(b[0], b[1], g94); ok('GDA94 unproject', Math.abs(u[0] + 37.772) < 1e-8 && Math.abs(u[1] - 144.961) < 1e-8);

const q = [0.3, -0.5, 0.7, 0.4], R = quatToMat(q as any);
const D = shRotation(R, 3); let err = 0;
for (let l = 1; l <= 3; l++) {
  const c = Array.from({ length: 2 * l + 1 }, (_, i) => Math.sin(i * 3 + l));
  const c2 = D[l - 1].map(r => r.reduce((s, v, i) => s + v * c[i], 0));
  for (const d of [[1, 0, 0], [0.48, 0.6, 0.64], [-0.36, 0.48, -0.8]]) {
    const f = (co: number[], dir: number[]) => shBasis(dir, l).reduce((s, v, i) => s + v * co[i], 0);
    err = Math.max(err, Math.abs(f(c2, mv(R, d)) - f(c, d)));
  }
}
ok('SH degree 1-3 rotation invariance', err < 1e-10, err.toExponential(1));
ok('quaternion round trip', quatToMat(matToQuat(R)).every((v, i) => Math.abs(v - R[i]) < 1e-12));

const cfg: Settings = { mode: '2d', level: UP_MATRIX['+Y'], lockScale: false, vertical: 'points', groundElevation: null, groundLocalZ: 0, verticalOffset: 0, nudgeE: 0, nudgeN: 0, nudgeRot: 0, tolerance: 0.5 };
const truth = { s: 1.02, R: mm(rotZ(2.4), UP_MATRIX['+Y']), t: [320100, 5818200, 43] };
const make = (p: [number, number, number], i: number, R2 = truth.R) => { const w = mv(R2, p).map((v, k) => v * truth.s + truth.t[k]); return { id: `CP${i}`, local: p, e: w[0], n: w[1], h: w[2], role: 'control' as const }; };
const locals: [number, number, number][] = [[0, 0, 0], [12, 1, 2], [3, 0.5, -15], [-8, 4, -6]];
const s2 = solve(locals.map((p, i) => make(p, i)), cfg) as any;
ok('2D solve recovers scale/rotation/offset', Math.abs(s2.scale - 1.02) < 1e-9 && s2.rmsControl < 1e-6 && s2.rmsZ < 1e-6 && Math.abs(s2.heading - 2.4 * 180 / Math.PI) < 1e-6, `rms ${s2.rmsControl.toExponential(1)} heading ${s2.heading.toFixed(3)}`);
const tilted = mm(quatToMat([0.99, 0.05, 0.1, 0]), truth.R);
const s3 = solve(locals.map((p, i) => make(p, i, tilted)), { ...cfg, mode: '3d' }) as any;
ok('3D solve recovers tilted pose', s3.rmsControl < 1e-5 && s3.rmsZ < 1e-5 && s3.R.every((v: number, i: number) => Math.abs(v - tilted[i]) < 1e-8));
const line = solve([[0, 0, 0], [5, 0, 0], [10, 0, 0]].map((p, i) => make(p as any, i)), cfg) as any;
ok('collinear points flagged', line.status !== 'good' && line.messages.some((m: string) => /straight line/.test(m)));
const badPts = locals.map((p, i) => make(p, i)); badPts[2].e += 4;
ok('contradictory points flagged', (solve(badPts, cfg) as any).status === 'bad');
ok('mirrored axis flagged', (solve(locals.map((p, i) => make(p, i)), { ...cfg, level: UP_MATRIX['-Y'] }) as any).messages.some((m: string) => /mirror/.test(m)));
ok('one point rejected', 'error' in solve([make(locals[0], 0)], cfg));
for (const pitch of [0, 0.7, 1.55]) { const b = cameraBasis({ target: [0, 0, 0], yaw: -Math.PI / 2, pitch, dist: 10 }); ok(`camera upright, east to the right (pitch ${pitch})`, b.s[0] > 0.99 && b.u[2] + b.u[1] > 0.9 && b.u[2] >= 0); }
process.exit(fails ? 1 : 0);
