import { Crs, wkt, gridConvergence, unproject } from './geo';
import { Solution, Settings } from './transform';
import { Check } from './apply';

export interface Point { id: string; name: string; local: [number, number, number] | null; lat: number | null; lon: number | null; h: number | null; role: 'control' | 'check'; color: string }
const q = (s: string) => /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
export const CSV_HEAD = 'id,name,role,local_x,local_y,local_z,latitude,longitude,easting,northing,elevation,epsg';
export function toCsv(points: Point[], crs: Crs, project: (lat: number, lon: number) => [number, number]) {
  return [CSV_HEAD, ...points.map(p => {
    const en = p.lat !== null ? project(p.lat, p.lon!) : null;
    return [p.id, q(p.name), p.role, ...(p.local ?? ['', '', '']), p.lat ?? '', p.lon ?? '', en ? en[0].toFixed(4) : '', en ? en[1].toFixed(4) : '', p.h ?? '', crs.code].join(',');
  })].join('\n') + '\n';
}
export function fromCsv(text: string, crs: Crs): Omit<Point, 'color'>[] {
  const rows = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter(l => l.trim()).map(l => (l.match(/("([^"]|"")*"|[^,]*)(,|$)/g) || []).map(c => c.replace(/,$/, '').replace(/^"(.*)"$/, '$1').replace(/""/g, '"')));
  const head = rows.shift()!.map(h => h.trim().toLowerCase()), col = (r: string[], n: string) => r[head.indexOf(n)]?.trim() ?? '';
  if (!head.includes('local_x') && !head.includes('easting') && !head.includes('latitude')) throw new Error(`CSV header not recognised. Expected: ${CSV_HEAD}`);
  const num = (s: string) => s === '' ? null : Number.isFinite(+s) ? +s : (() => { throw new Error(`Invalid number "${s}" in CSV.`); })();
  return rows.map((r, i) => {
    const x = num(col(r, 'local_x')), y = num(col(r, 'local_y')), z = num(col(r, 'local_z'));
    let lat = num(col(r, 'latitude')), lon = num(col(r, 'longitude'));
    const e = num(col(r, 'easting')), n = num(col(r, 'northing'));
    if ((lat === null || lon === null) && e !== null && n !== null) {
      const epsg = num(col(r, 'epsg'));
      if (epsg !== null && epsg !== crs.code) throw new Error(`CSV is in EPSG:${epsg} but the project uses EPSG:${crs.code}.`);
      [lat, lon] = unproject(e, n, crs);
    }
    return { id: col(r, 'id') || `CP${i + 1}`, name: col(r, 'name'), role: col(r, 'role') === 'check' ? 'check' : 'control', local: x === null || y === null || z === null ? null : [x, y, z], lat, lon, h: num(col(r, 'elevation')) };
  });
}

export interface ExportInfo {
  file: string; source: string; crs: Crs; vcrs: string; absolute: boolean; origin: [number, number, number];
  sol: Solution; settings: Settings; min: number[]; max: number[]; accepted: boolean;
}
export function documents(i: ExportInfo, checks: Check[], sample: any[], count: number) {
  const { crs, origin: o, sol } = i, f = (v: number, d = 4) => v.toFixed(d);
  const data = i.absolute ? [0, 0, 0] : o;
  const conv = gridConvergence(o[0], o[1], crs);
  const meta = {
    file: i.file, sourceFile: i.source, created: new Date().toISOString(),
    horizontalCrs: { epsg: crs.code, name: crs.name, wkt: wkt(crs) }, verticalCrs: i.vcrs, units: 'metre',
    axes: { x: 'easting (grid east)', y: 'northing (grid north)', z: 'up' },
    coordinateStorage: i.absolute ? 'absolute projected coordinates, x/y/z stored as double' : 'offset from dataOrigin, x/y/z stored in the source type',
    dataOrigin: { x: data[0], y: data[1], z: data[2] },
    boundsProjected: { min: i.min, max: i.max }, gridConvergenceDeg: conv,
    transformation: { formula: 'projected = scale * R * source + t', scale: sol.scale, R_rowMajor: sol.R, t: sol.t, mode: i.settings.mode, heightSource: sol.heightSource, manualAdjustment: { east: i.settings.nudgeE, north: i.settings.nudgeN, rotationDeg: i.settings.nudgeRot, verticalOffset: i.settings.verticalOffset } },
    quality: { status: sol.status, rmsControlM: sol.rmsControl, rmsCheckM: sol.rmsCheck, rmsVerticalM: sol.rmsZ, warnings: sol.messages, warningsAcceptedByUser: i.accepted },
  };
  const settings = `ArcGIS Pro - Create Gaussian Splat Layer Content (Data Management tools)
================================================================
NOT YET VERIFIED IN ARCGIS PRO. Check the result against your basemap before relying on it.

Input Gaussian splats     : ${i.file}
Input Coordinate System   : ${crs.name}  (EPSG:${crs.code})
  Vertical                : ${i.vcrs}
Data Origin X             : ${f(data[0], 3)}
Data Origin Y             : ${f(data[1], 3)}
Data Origin Z             : ${f(data[2], 3)}

${i.absolute ? 'The PLY holds full projected coordinates, so the data origin is zero.\nSome tools read PLY coordinates as 32-bit floats, which is only accurate to about 0.5 m\nat MGA northings. If the layer looks jittery or offset, export again with local offsets.'
      : 'The PLY holds small local coordinates. The Data Origin above places them in the real world.\nLeaving the origin at 0,0,0 will put the layer in the wrong place.'}

PLY axes                  : +X east, +Y north, +Z up, metres (already rotated; do not rotate again)
Grid convergence at site  : ${f(conv, 3)} deg
`;
  const guide = `Import guide
============
1. Unzip this package to a local folder.
2. In ArcGIS Pro open a Local Scene (or Global Scene) with an imagery basemap.
3. Open the geoprocessing tool "Create Gaussian Splat Layer Content".
4. Input Gaussian splats: ${i.file}
5. Enter the coordinate system and Data Origin values from arcgis_settings.txt.
6. Run, then add the output layer to the scene.
7. Check horizontal position and ROTATION against known features at BOTH ends of the site.
   A constant shift means the origin is wrong. A twist of about ${f(Math.abs(conv), 2)} deg means the
   tool is treating +Y as true north instead of grid north: in that case apply a manual
   rotation of that amount in the app (Settings > Adjust > rotation), export again and re-check.
8. Check elevation against the ground surface. Imagery clicks carry no height.

The PLY in this package uses the standard 3DGS layout: extra properties and comments are removed and
missing spherical harmonics are zero. If the tool still fails, record the exact message from the
geoprocessing "View Details" window.

The .prj file holds the same horizontal CRS as WKT for reference; PLY itself stores no CRS.
`;
  const report = `# Validation report

Source: ${i.source}
Export: ${i.file}
Gaussians: ${count.toLocaleString()}

## Read-back checks
${checks.map(c => `- ${c.pass ? 'PASS' : 'FAIL'}: ${c.name} (${c.detail})`).join('\n')}

## Transformation
- CRS: EPSG:${crs.code} ${crs.name}; vertical: ${i.vcrs}
- Mode: ${i.settings.mode}; scale ${f(sol.scale, 6)} (free best fit ${f(sol.freeScale, 6)}); rotation ${f(sol.heading, 4)} deg anticlockwise
- Translation E ${f(sol.t[0], 3)}, N ${f(sol.t[1], 3)}, Z ${f(sol.t[2], 3)}
- Elevation source: ${sol.heightSource}
- RMS control ${f(sol.rmsControl, 3)} m${sol.rmsCheck === null ? '' : `; RMS check ${f(sol.rmsCheck, 3)} m`}
${sol.messages.map(m => `- Warning: ${m}`).join('\n')}

## Control point residuals (m)
| Point | Role | dE | dN | dZ | Horizontal |
|---|---|---|---|---|---|
${sol.residuals.map(r => `| ${r.id} | ${r.role} | ${f(r.dE, 3)} | ${f(r.dN, 3)} | ${r.dZ === null ? '-' : f(r.dZ, 3)} | ${f(r.h, 3)} |`).join('\n')}

## Sample attribute values
${sample.map(s => `### Gaussian ${s.index}\n| Property | Original | Exported |\n|---|---|---|\n${s.names.map((n: string, k: number) => `| ${n} | ${s.original[k]} | ${s.exported[k]} |`).join('\n')}`).join('\n\n')}

## Not covered
ArcGIS Pro import has not been tested.
`;
  return { meta, settings, guide, report };
}

export function lasDocuments(i: ExportInfo & { build: string; count: number }, checks: Check[]) {
  const { crs, sol } = i, f = (v: number, d = 4) => v.toFixed(d), prj = wkt(crs);
  const meta = {
    file: i.file, sourceFile: i.source, created: new Date().toISOString(), application: i.build,
    horizontalCrs: { epsg: crs.code, name: crs.name, wkt: prj }, verticalCrs: i.vcrs, units: 'metre', boundsProjected: { min: i.min, max: i.max },
    transformation: { formula: 'projected = scale * R * local + t', scale: sol.scale, R_rowMajor: sol.R, t: sol.t, mode: i.settings.mode, heightSource: sol.heightSource },
    quality: { status: sol.status, rmsControlM: sol.rmsControl, rmsCheckM: sol.rmsCheck, warnings: sol.messages, warningsAcceptedByUser: i.accepted },
  };
  const guide = `Point cloud in ArcGIS Pro
=========================
NOT YET VERIFIED IN ARCGIS PRO. Check the result against your basemap before relying on it.

File               : ${i.file}
Coordinate system  : ${crs.name} (EPSG:${crs.code}), stored in the LAS header; a matching .prj is included
Vertical           : ${i.vcrs}

1. Unzip to a local folder.
2. In ArcGIS Pro add the .las file to a Local or Global Scene (or run Create LAS Dataset first).
3. Coordinates are already in projected metres. Do not enter any data origin or offset.
4. Check position and rotation at both ends of the site, and elevation against the ground.
`;
  const report = `# Validation report

Source: ${i.source}
Export: ${i.file}
Points: ${i.count.toLocaleString()}
Application: ${i.build}

## Read-back checks
${checks.map(c => `- ${c.pass ? 'PASS' : 'FAIL'}: ${c.name} (${c.detail})`).join('\n')}

## Transformation
- CRS: EPSG:${crs.code}; vertical: ${i.vcrs}
- Scale ${f(sol.scale, 6)}; rotation ${f(sol.heading)} deg anticlockwise
- RMS control ${f(sol.rmsControl, 3)} m${sol.rmsCheck === null ? '' : `; RMS check ${f(sol.rmsCheck, 3)} m`}
${sol.messages.map(m => `- Warning: ${m}`).join('\n')}

## Control point residuals (m)
| Point | Role | dE | dN | Horizontal |
|---|---|---|---|---|
${sol.residuals.map(r => `| ${r.id} | ${r.role} | ${f(r.dE, 3)} | ${f(r.dN, 3)} | ${f(r.h, 3)} |`).join('\n')}

## Not covered
ArcGIS Pro import has not been tested.
`;
  return { meta, prj, guide, report };
}
