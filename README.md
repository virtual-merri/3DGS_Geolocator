# Splat Georeferencer

Current release: see the splash page or `version.json`. Earlier releases are in `Archive/`.

Download `splat-georeferencer.html` and open it in a current desktop Chrome or Edge. There is nothing to install.
An internet connection is needed only for map imagery. Splat files are not uploaded anywhere.

## Workflow

1. **Load PLY** (or drop it on the window), or **Load LCC2 folder** and choose the folder holding the
   `.lcc2` file and its `data` folder. The browser may call this an "upload"; files stay on your computer.
2. Check the model is upright. If not, change **Up axis**, or use **Level from 3 points** on flat ground.
   **Cut top** hides ceilings and tree canopy.
3. Click a feature in the 3D view, then the same feature on the map. Repeat for three or more points
   spread widely. Mark extra points as **Check** to test accuracy independently.
4. Enter heights (Height column, or Settings > Vertical). Map clicks give no elevation.
5. Review rotation, scale, residuals and the plan preview on the map.
6. **Export ArcGIS Pro package**, then follow `import_guide.txt` inside it.

The default export keeps small local coordinates (+X east, +Y north, +Z up) and gives you the
Data Origin X, Y, Z to type into ArcGIS Pro. Absolute double-precision coordinates are an option.

## First ArcGIS Pro test (not yet done)

- Does the layer land in the right place using the Data Origin?
- Is it rotated by about 1.2 degrees? At Brunswick, MGA grid north differs from true north by that much.
  Whether the tool treats +Y as grid north or true north is not confirmed.
- Are colour and Gaussian shape correct?
- Does the tool accept the extra properties and comments in your PLY?

## What was tested

On a synthetic 116,084-Gaussian, Y-up, degree-3 SH scene (not a PortalCam capture), in headless Chrome:

| Test | Result |
|---|---|
| Load, render, pick four features | picked within 2 cm |
| Solve against a known transformation | 33.000 degrees, scale 1, millimetre residuals |
| Export, read back | count, names and types unchanged; untouched attributes byte-identical |
| Independent numpy position check of the package | maximum error about 0.001 mm |
| Render original vs exported from the same relative camera | mean difference 0.002 / 255 |
| Same comparison with SH deliberately left unrotated | 2.3 / 255, so the test does detect SH errors |
| Project reload, CSV import, undo/redo | pass |
| MGA projection (Flinders Peak), GDA94 to GDA2020 (ICSM Alice Springs) | match published values |
| Transform 1,000,000 Gaussians (Node, no browser) | 2.8 s |

**Not tested:** ArcGIS Pro, a real PortalCam file, live map imagery (blocked in the build
environment), the Google Maps key path, GPU performance on multi-million splats.

## LCC2 and the ArcGIS package

Esri lists `.ply` and `.lcc` as inputs to Create Gaussian Splat Layer Content, not `.lcc2`. The app
therefore converts LCC2 and exports PLY. The PLY inside the **ArcGIS Pro package** uses the standard
62-property 3DGS layout: extra properties and comments are removed and missing SH values are zero.
(**Export georeferenced PLY** keeps everything.) The cause of the earlier ArcGIS import error is not
known, so this may or may not fix it.

LCC2 was tested only on synthetic scenes built from the published format descriptions
(SPZ, SOG 2 and SOG 3: all Gaussians read, positions within 1 mm). No real XGRIDS LCC2 has been tried.

The LCC2 reader follows the XGRIDS LCC2 white paper (https://github.com/xgrids/LCC2Whitepaper).
Section 5 of that document has licence conditions, including attribution; read it before
distributing this tool.

## Point clouds (LAS)

LAS 1.0 to 1.4, point formats 0 to 10. The file is streamed; up to 3,000,000 points are displayed and
**all** points are exported. Only X, Y, Z (and waveform direction vectors) change; every other attribute
is preserved. The CRS is written into the LAS (WKT for 1.4, GeoTIFF keys for earlier) plus a `.prj`.
Old CRS records are replaced. **LAZ is not supported yet**: convert to LAS first. Very large exports are
limited by browser memory, and the ArcGIS ZIP by the 4 GB ZIP limit.

## Releasing

`node release.mjs [version]` archives the current app, raises the build number, sets the build date
and rebuilds.

## Limits

- Coordinate systems: GDA2020 MGA, GDA94 MGA, WGS 84 UTM; 4326 for display only.
- No geoid conversion. The vertical datum is a label; enter heights already in that datum.
- Map imagery is treated as GDA2020. Imagery position error is often larger than the datum difference.
- Uniform scale only. Scale is locked to 1 by default (untick to solve for it).
- SH is not displayed above 4,000,000 Gaussians (it is still exported and rotated).
- Very large files (roughly 1 GB and up) may exceed browser memory.
- Compressed PLY and LCC (version 1) input are not supported.
- LCC2: only the full-detail level is read (up to 6,000,000 Gaussians). Environment (sky) splats are left out.
  SPZ (versions 2 and 3), SOG (versions 2 and 3) and PLY chunks are read; SPZ version 4 is not.
  The file's EPSG code and reserved offset/shift/scale fields are not applied.
- SPZ and SOG are compressed formats, so an LCC2 export cannot recover detail lost in that compression.
- ASCII PLY input is written out as binary.

## Differences from the brief

Three.js, Vite, proj4js, Leaflet and a third-party PLY library were not available in the build
environment. The renderer, parser, projection maths and map are written here; React is the only
library in the app. Autosave uses browser storage, with downloadable project files.

## Source

`src/` holds one module per job: `ply` (load), `renderer`, `data.worker` (picking and export),
`lcc2` and `standard` (LCC2 reader, ArcGIS layout), `MapView`, `transform` (solver), `apply` and `sh` (attribute transforms), `geo` (CRS),
`handoff` (CSV and ArcGIS package). `node build.mjs` rebuilds (needs `esbuild`, `react`, `react-dom`).
Tests are in `tests/`; the browser tests expect Chrome and Playwright at the paths of the machine they were written on, so adjust those first.
