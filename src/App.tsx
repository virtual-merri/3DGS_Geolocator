import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { makeCrs, project, unproject, wkt } from './geo';
import { solve, Settings, Solution, UP_MATRIX, levelFromPoints, Up } from './transform';
import { SplatRenderer, Cam, matrices, cameraBasis } from './renderer';
import { MapView, Basemap, Overlay } from './MapView';
import { Point, toCsv, fromCsv, documents, lasDocuments } from './handoff';
import { mv, M3, V3 } from './math';
import { zip } from './zip';
declare const DATA_WORKER: string, SORT_WORKER: string, APP_VERSION: string, APP_BUILD: number, BUILD_DATE: string;
const BUILD = `Version ${APP_VERSION} · build ${APP_BUILD} · ${new Date(BUILD_DATE + 'T00:00:00').toLocaleDateString('en-AU', { day: 'numeric', month: 'long', year: 'numeric' })}`;

const COLORS = ['#ff5a5f', '#3ecf8e', '#4ea8ff', '#ffc53d', '#c084fc', '#22d3ee', '#fb923c', '#f472b6'];
const DEFAULT: Settings = { mode: '2d', level: UP_MATRIX['+Y'], lockScale: true, vertical: 'points', groundElevation: null, groundLocalZ: 0, verticalOffset: 0, nudgeE: 0, nudgeN: 0, nudgeRot: 0, tolerance: 1 };
const VCRS = ['AHD height (EPSG:5711)', 'GDA2020 ellipsoidal height', 'Unknown / local height datum'];
const spawn = (src: string) => new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
const dataWorker = spawn(DATA_WORKER), sortWorker = spawn(SORT_WORKER);
const pending = new Map<number, [(v: any) => void, (e: Error) => void]>(); let rid = 0;
const call = (msg: any) => new Promise<any>((res, rej) => { pending.set(++rid, [res, rej]); dataWorker.postMessage({ ...msg, id: rid }); });
const download = (name: string, data: Blob | string) => { const a = document.createElement('a'); a.href = URL.createObjectURL(typeof data === 'string' ? new Blob([data]) : data); a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000); };
const stored = (k: string, d: any) => { try { const v = localStorage.getItem('splatgeo.' + k); return v ? JSON.parse(v) : d; } catch { return d; } };
const store = (k: string, v: any) => { try { localStorage.setItem('splatgeo.' + k, JSON.stringify(v)); } catch { /* storage unavailable */ } };

/** Number / text input that commits on blur or Enter. */
function Field(p: { value: string; onCommit: (v: string) => void; w?: number; disabled?: boolean; label?: string }) {
  const [v, setV] = useState(p.value); useEffect(() => setV(p.value), [p.value]);
  return <input aria-label={p.label} disabled={p.disabled} style={{ width: p.w ?? 90 }} value={v} onChange={e => setV(e.target.value)} onBlur={() => v !== p.value && p.onCommit(v)} onKeyDown={e => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} />;
}

function App() {
  const [model, setModel] = useState<any>(null);
  const [splash, setSplash] = useState(true);
  const isCloud = model?.kind === 'las';
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [hist, setHist] = useState<{ past: Point[][]; now: Point[]; future: Point[][] }>({ past: [], now: [], future: [] });
  const points = hist.now;
  const commit = (next: Point[]) => setHist(h => ({ past: [...h.past.slice(-99), h.now], now: next, future: [] }));
  const undo = () => setHist(h => h.past.length ? { past: h.past.slice(0, -1), now: h.past[h.past.length - 1], future: [h.now, ...h.future] } : h);
  const redo = () => setHist(h => h.future.length ? { past: [...h.past, h.now], now: h.future[0], future: h.future.slice(1) } : h);
  const [active, setActive] = useState<string | null>(null);
  const [cfg, setCfg] = useState<Settings>(DEFAULT);
  const set = (patch: Partial<Settings>) => setCfg(c => ({ ...c, ...patch }));
  const [up, setUp] = useState<Up>('+Y');
  const [epsg, setEpsg] = useState(7855);
  const crs = makeCrs(epsg)!;
  const [vcrs, setVcrs] = useState(VCRS[0]);
  const [absolute, setAbsolute] = useState(false);
  const [basemap, setBasemap] = useState<Basemap>(stored('basemap', 'esri'));
  const [gkey, setGkey] = useState<string>(stored('gkey', ''));
  const [view, setView] = useState({ lat: -37.7718, lon: 144.9612, z: 18.5 });
  const [showSettings, setShowSettings] = useState(false);
  const [picked, setPicked] = useState<any>(null);
  const [mapSel, setMapSel] = useState<{ lat: number; lon: number } | null>(null);
  const [levelPicks, setLevelPicks] = useState<V3[] | null>(null);
  const [groundPick, setGroundPick] = useState(false);
  const [cut, setCut] = useState(100);
  const [useSH, setUseSH] = useState(true);
  const [preview, setPreview] = useState(true);
  const [opacity, setOpacity] = useState(0.8);
  const [plan, setPlan] = useState<{ img: HTMLCanvasElement; b: any } | null>(null);
  const [accept, setAccept] = useState(false);
  const [lastReport, setLastReport] = useState<any>(null);
  const canvas = useRef<HTMLCanvasElement>(null), markers = useRef<HTMLDivElement>(null);
  const renderer = useRef<SplatRenderer | null>(null);
  const cam = useRef<Cam>({ target: [0, 0, 0], yaw: -Math.PI / 2, pitch: 0.6, dist: 20 });
  const dirty = useRef(true);
  const file = useRef<File | null>(null);
  const live = useRef<any>({}); live.current = { points, active, level: cfg.level, model };

  // ---- model bounds in the levelled frame
  const bounds = useMemo(() => {
    if (!model) return null;
    const corners: V3[] = [];
    for (let i = 0; i < 8; i++) corners.push(mv(cfg.level, [(i & 1 ? model.hi : model.lo)[0], (i & 2 ? model.hi : model.lo)[1], (i & 4 ? model.hi : model.lo)[2]]));
    const lo = [0, 1, 2].map(k => Math.min(...corners.map(c => c[k]))), hi = [0, 1, 2].map(k => Math.max(...corners.map(c => c[k])));
    return { lo, hi, size: Math.hypot(hi[0] - lo[0], hi[1] - lo[1]) || 1 };
  }, [model, cfg.level]);
  const cutZ = bounds && cut < 100 ? bounds.lo[2] + (bounds.hi[2] - bounds.lo[2]) * cut / 100 : 1e9;
  const resetCamera = () => { if (!bounds) return; cam.current = { target: [0, 1, 2].map(k => (bounds.lo[k] + bounds.hi[k]) / 2) as V3, yaw: -Math.PI / 2, pitch: 0.65, dist: bounds.size * 0.95 }; dirty.current = true; };
  useEffect(resetCamera, [bounds]);

  // ---- solution
  const ready = points.filter(p => p.local && p.lat !== null);
  const sol = useMemo(() => {
    if (crs.geographic) return { error: 'Choose a projected coordinate system (metres). Splats cannot be transformed into degrees.' };
    return solve(ready.map(p => { const [e, n] = project(p.lat!, p.lon!, crs); return { id: p.id, local: p.local!, e, n, h: p.h, role: p.role }; }), cfg, bounds?.size ?? 0);
  }, [points, cfg, epsg, bounds]);
  const s: Solution | null = 'error' in sol ? null : sol;
  useEffect(() => setAccept(false), [sol]);

  // ---- workers
  useEffect(() => {
    dataWorker.onmessage = e => {
      const m = e.data;
      if (m.type === 'progress') setBusy(m.text);
      else if (m.type === 'result') { pending.get(m.id)?.[0](m.value); pending.delete(m.id); }
      else if (m.type === 'error') { if (m.id) { pending.get(m.id)?.[1](new Error(m.message)); pending.delete(m.id); } else { setError(m.message); setBusy(''); } }
      else if (m.type === 'loaded') {
        try {
          if (!renderer.current) renderer.current = new SplatRenderer(canvas.current!, sortWorker);
          renderer.current.onSorted = () => { dirty.current = true; };
          renderer.current.setData(m);
          const { splats, sh, centers, ...info } = m; setModel(info); setPlan(null); setPicked(null); setBusy('');
        } catch (err: any) { setError(err.message); setBusy(''); }
      }
    };
    let raf = 0;
    const frame = () => {
      raf = requestAnimationFrame(frame);
      const c = canvas.current, r = renderer.current; if (!c) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2), w = Math.round(c.clientWidth * dpr), h = Math.round(c.clientHeight * dpr);
      if (c.width !== w || c.height !== h) { c.width = w; c.height = h; dirty.current = true; }
      if (!r || !dirty.current) return; dirty.current = false;
      r.render(cam.current);
      // control point markers
      const { points, level, active } = live.current, M = matrices(cam.current, level, w, h).mvp;
      const host = markers.current!; host.textContent = '';
      for (const p of points as Point[]) {
        if (!p.local) continue;
        const [x, y, z] = p.local, q = M[3] * x + M[7] * y + M[11] * z + M[15]; if (q <= 0) continue;
        const el = document.createElement('div'); el.className = 'pin' + (p.role === 'check' ? ' check' : '') + (p.id === active ? ' active' : '');
        el.style.left = `${((M[0] * x + M[4] * y + M[8] * z + M[12]) / q + 1) / 2 * c.clientWidth}px`;
        el.style.top = `${(1 - (M[1] * x + M[5] * y + M[9] * z + M[13]) / q) / 2 * c.clientHeight}px`;
        el.style.borderColor = p.color; const t = document.createElement('span'); t.style.background = p.color; t.textContent = p.id; el.appendChild(t); host.appendChild(el);
      }
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, []);
  useEffect(() => { const r = renderer.current; if (r) { r.level = cfg.level; r.cut = cutZ; r.showSH = useSH; } dirty.current = true; }, [cfg.level, cutZ, useSH, model, points, active]);

  // ---- plan view for the map preview
  useEffect(() => {
    if (!model || !bounds || !renderer.current) return;
    const b = { x0: bounds.lo[0], y0: bounds.lo[1], x1: bounds.hi[0], y1: bounds.hi[1] };
    const t = setTimeout(() => { renderer.current!.level = cfg.level; renderer.current!.cut = cutZ; renderer.current!.topDown(b, img => { setPlan({ img, b }); dirty.current = true; }); }, 250);
    return () => clearTimeout(t);
  }, [model, bounds, cfg.level, cutZ]);
  const overlay: Overlay | null = useMemo(() => {
    if (!preview || !s || !plan) return null;
    // map the levelled plan view through the horizontal part of the solution
    const Lt: M3 = [cfg.level[0], cfg.level[3], cfg.level[6], cfg.level[1], cfg.level[4], cfg.level[7], cfg.level[2], cfg.level[5], cfg.level[8]];
    const at = (x: number, y: number) => { const w = mv(s.R, mv(Lt, [x, y, 0])); return unproject(s.scale * w[0] + s.t[0], s.scale * w[1] + s.t[1], crs); };
    const { x0, y0, x1, y1 } = plan.b;
    return { img: plan.img, corners: [at(x0, y1), at(x1, y1), at(x0, y0)] };
  }, [preview, s, plan, epsg]);

  // ---- point handling
  const nextId = (list: Point[]) => { let n = 1; while (list.some(p => p.id === `CP${n}`)) n++; return n; };
  const blank = (list: Point[]): Point => { const n = nextId(list); return { id: `CP${n}`, name: '', local: null, lat: null, lon: null, h: null, role: 'control', color: COLORS[(n - 1) % COLORS.length] }; };
  const update = (id: string, patch: Partial<Point>) => commit(points.map(p => p.id === id ? { ...p, ...patch } : p));
  /** Fill the active point, or the first one missing this half, or start a new one. */
  const assign = (patch: Partial<Point>, missing: 'local' | 'lat') => {
    const cur = live.current.points as Point[], a = live.current.active;
    const target = cur.find(p => p.id === a) ?? cur.find(p => p[missing] === null);
    const p = target ?? blank(cur);
    const next = { ...p, ...patch };
    commit(target ? cur.map(q => q.id === p.id ? next : q) : [...cur, next]);
    setActive(next.local && next.lat !== null ? null : next.id);
  };
  const onMapClick = (lat: number, lon: number) => { setMapSel({ lat, lon }); assign({ lat, lon }, 'lat'); };

  const onPick = async (ev: { clientX: number; clientY: number }) => {
    const c = canvas.current!, rect = c.getBoundingClientRect(), k = c.width / c.clientWidth;
    const hit = await call({ type: 'pick', mvp: matrices(cam.current, cfg.level, c.width, c.height).mvp, x: (ev.clientX - rect.left) * k, y: (ev.clientY - rect.top) * k, w: c.width, h: c.height, up: [cfg.level[6], cfg.level[7], cfg.level[8]], cut: cutZ });
    if (!hit) return;
    setPicked(hit);
    if (levelPicks) {
      const next = [...levelPicks, hit.local as V3];
      if (next.length < 3) return setLevelPicks(next);
      const m = levelFromPoints(next[0], next[1], next[2], [cfg.level[6], cfg.level[7], cfg.level[8]]);
      setLevelPicks(null);
      if (!m) return setError('Those three points are nearly in a line. Pick a wider triangle on flat ground.');
      set({ level: m }); setUp('custom'); return;
    }
    if (groundPick) { setGroundPick(false); set({ groundLocalZ: mv(cfg.level, hit.local)[2], vertical: 'ground' }); return; }
    assign({ local: hit.local }, 'local');
  };

  const pointerDown = (e: React.PointerEvent) => {
    if (!model) return;
    const c = cam.current, start = { x: e.clientX, y: e.clientY }; let last = start, moved = false; const panning = e.button !== 0 || e.shiftKey;
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - last.x, dy = ev.clientY - last.y; last = { x: ev.clientX, y: ev.clientY };
      if (Math.hypot(ev.clientX - start.x, ev.clientY - start.y) > 4) moved = true;
      if (!moved) return;
      if (panning) { const { s, u } = cameraBasis(c), k = c.dist * 1.04 / canvas.current!.clientHeight; c.target = c.target.map((v, i) => v - s[i] * dx * k + u[i] * dy * k) as V3; }
      else { c.yaw -= dx * 0.006; c.pitch = Math.max(-1.55, Math.min(1.55, c.pitch + dy * 0.006)); }
      dirty.current = true;
    };
    const upf = (ev: PointerEvent) => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', upf); if (!moved && ev.button === 0) onPick(ev).catch(err => setError(err.message)); };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', upf);
  };
  useEffect(() => {
    const c = canvas.current!;
    const wheel = (e: WheelEvent) => { e.preventDefault(); cam.current.dist = Math.max(0.2, cam.current.dist * Math.exp(e.deltaY * 0.001)); dirty.current = true; };
    c.addEventListener('wheel', wheel, { passive: false }); return () => c.removeEventListener('wheel', wheel);
  }, []);
  const topView = () => { cam.current.pitch = 1.55; cam.current.yaw = -Math.PI / 2; dirty.current = true; };

  const openPly = (f?: File) => { if (!f) return; if (!savedName.current) { const u: Up = /\.la[sz]$/i.test(f.name) ? '+Z' : '+Y'; setUp(u); set({ level: UP_MATRIX[u] }); } if (model && f.name !== model.name && f.name !== savedName.current && points.length) { commit([]); setActive(null); set({ groundLocalZ: 0, nudgeE: 0, nudgeN: 0, nudgeRot: 0, verticalOffset: 0 }); setError('A different PLY was loaded, so the previous control points were cleared (Undo brings them back).'); return load(f); } setError(''); load(f); };
  const load = (f: File) => { setLastReport(null); file.current = f; setBusy('Loading…'); dataWorker.postMessage({ type: 'load', file: f }); };
  const openLcc2 = (list: FileList) => {
    const folder = Array.from(list).map(f => ({ path: (f as any).webkitRelativePath || f.name, file: f }));
    const meta = folder.find(f => /\.lcc2$/i.test(f.path));
    // Points picked on another model do not apply to this one.
    if (model && points.length && meta && !meta.path.endsWith('/' + model.name)) { commit([]); setActive(null); set({ groundLocalZ: 0, nudgeE: 0, nudgeN: 0, nudgeRot: 0, verticalOffset: 0 }); }
    if (!savedName.current) { setUp('+Z'); set({ level: UP_MATRIX['+Z'] }); }
    setError(''); setLastReport(null); setBusy('Reading LCC2 folder…'); dataWorker.postMessage({ type: 'load', folder });
  };
  const folderButton = (cls = '') => <label className={'btn ' + cls}>Load LCC2 folder<input type="file" hidden {...{ webkitdirectory: '' } as any} onChange={e => { if (e.target.files?.length) openLcc2(e.target.files); e.target.value = ''; }} /></label>;

  // ---- project files
  const projectJson = () => ({ app: 'splatgeo', version: 1, ply: model?.name ?? savedName.current, count: model?.count, epsg, verticalCrs: vcrs, up, settings: cfg, points, export: { absolute }, transformation: s && { scale: s.scale, R: s.R, t: s.t } });
  const savedName = useRef('');
  const restore = (j: any) => {
    if (j.app !== 'splatgeo' || !Array.isArray(j.points) || !makeCrs(j.epsg)) throw new Error('Not a valid project or settings file.');
    setEpsg(j.epsg); setVcrs(j.verticalCrs ?? VCRS[0]); setUp(j.up ?? '+Y'); setCfg({ ...DEFAULT, ...j.settings }); setAbsolute(!!j.export?.absolute);
    if (j.points.length || !j.settingsOnly) commit(j.points);
    savedName.current = j.ply ?? '';
    const first = j.points.find((p: Point) => p.lat !== null); if (first) setView({ lat: first.lat, lon: first.lon, z: 19 });
  };
  const openText = (f: File | undefined, fn: (t: string) => void) => { if (f) f.text().then(t => { try { setError(''); fn(t); } catch (e: any) { setError(e.message); } }); };
  const importCsv = (t: string) => { const rows = fromCsv(t, crs); commit(rows.map((r, i) => ({ ...r, color: COLORS[i % COLORS.length] }) as Point)); };
  useEffect(() => { if (points.length) store('autosave', projectJson()); }, [points, cfg, epsg, vcrs, up, absolute]);
  const autosave = useRef(stored('autosave', null));

  // ---- export
  const canExport = !!model && !!s && (s.status !== 'bad' || accept);
  const doExport = async (kind: 'ply' | 'package') => {
    if (!s || !model) return;
    setError(''); setBusy('Exporting…');
    try {
      if (isCloud) { await exportCloud(kind); setBusy(''); return; }
      const Lt = cfg.level, c = mv(s.R, [0, 1, 2].map(k => (model.lo[k] + model.hi[k]) / 2));
      const origin: V3 = [Math.round(c[0] * s.scale + s.t[0]), Math.round(c[1] * s.scale + s.t[1]), Math.round(c[2] * s.scale + s.t[2])];
      const comments = [`georeferenced EPSG:${epsg} (${crs.name}); vertical ${vcrs}`, absolute ? 'coordinates are absolute projected metres' : `add data origin ${origin.join(' ')} to x y z`];
      const r = await call({ type: 'export', xform: { R: s.R, scale: s.scale, t: s.t }, opts: { origin, absolute, comments }, standard: kind === 'package' });
      const base = model.name.replace(/\.(ply|lcc2)$/i, '').replace(/[^\p{L}\p{N} ._-]+/gu, ' '), name = `${base}_EPSG${epsg}.ply`;
      const d = documents({ file: name, source: model.name, crs, vcrs, absolute, origin, sol: s, settings: cfg, min: r.min, max: r.max, accepted: accept }, r.checks, r.sample, model.count);
      setLastReport({ checks: r.checks, origin: absolute ? [0, 0, 0] : origin });
      if (r.checks.some((x: any) => !x.pass)) throw new Error('Read-back verification failed, so nothing was saved: ' + r.checks.filter((x: any) => !x.pass).map((x: any) => x.name).join(', '));
      if (kind === 'ply') { download(name, r.blob); download(`${name.slice(0, -4)}.metadata.json`, JSON.stringify(d.meta, null, 2)); }
      else {
        const bytes = new Uint8Array(await r.blob.arrayBuffer());
        download(`${base}_ArcGIS_handoff.zip`, zip([
          { name, parts: [bytes] }, { name: name.replace(/ply$/, 'prj'), parts: [wkt(crs)] }, { name: 'metadata.json', parts: [JSON.stringify(d.meta, null, 2)] },
          { name: 'control_points.csv', parts: [toCsv(points, crs, (a, b) => project(a, b, crs))] }, { name: 'arcgis_settings.txt', parts: [d.settings] },
          { name: 'import_guide.txt', parts: [d.guide] }, { name: 'validation_report.md', parts: [d.report] }]));
      }
    } catch (e: any) { setError(e.message); }
    setBusy('');
  };

  const exportCloud = async (kind: 'ply' | 'package') => {
    const sl = s!, base = model.name.replace(/\.la[sz]$/i, '').replace(/[^\p{L}\p{N} ._-]+/gu, ' '), name = `${base}_EPSG${epsg}.las`;
    const r = await call({ type: 'exportLas', target: { R: sl.R, scale: sl.scale, t: sl.t, epsg, wkt: wkt(crs), verticalEpsg: vcrs === VCRS[0] ? 5711 : null } });
    setLastReport({ checks: r.checks, origin: null });
    if (r.checks.some((x: any) => !x.pass)) throw new Error('Read-back verification failed, so nothing was saved: ' + r.checks.filter((x: any) => !x.pass).map((x: any) => x.name).join(', '));
    const d = lasDocuments({ file: name, source: model.name, crs, vcrs, absolute: true, origin: [0, 0, 0], sol: sl, settings: cfg, min: r.min, max: r.max, accepted: accept, build: BUILD, count: model.count }, r.checks);
    if (kind === 'ply') { download(name, r.blob); download(name.replace(/las$/, 'prj'), d.prj); }
    else download(`${base}_ArcGIS_handoff.zip`, zip([
      { name, parts: [new Uint8Array(await r.blob.arrayBuffer())] }, { name: name.replace(/las$/, 'prj'), parts: [d.prj] }, { name: 'metadata.json', parts: [JSON.stringify(d.meta, null, 2)] },
      { name: 'control_points.csv', parts: [toCsv(points, crs, (a, b) => project(a, b, crs))] }, { name: 'import_guide.txt', parts: [d.guide] }, { name: 'validation_report.md', parts: [d.report] }]));
  };

  const step = !model ? 1 : ready.filter(p => p.role === 'control').length < 2 ? 2 : !s ? 3 : lastReport ? 5 : 4;
  const num = (v: string) => v.trim() === '' || !Number.isFinite(+v) ? null : +v;
  const fileButton = (label: string, accept_: string, fn: (f?: File) => void, cls = '') => <label className={'btn ' + cls}>{label}<input type="file" accept={accept_} hidden onChange={e => { fn(e.target.files?.[0]); e.target.value = ''; }} /></label>;
  const resOf = (id: string) => s?.residuals.find(r => r.id === id);
  const hint = levelPicks ? `Levelling: click ground point ${levelPicks.length + 1} of 3 (wide triangle).` : groundPick ? 'Click a point on the ground in the 3D view.' :
    !model ? 'Load a splat or point cloud to begin.' : active ? `${active}: ${points.find(p => p.id === active)?.local ? 'now click the same feature on the map' : 'now click the same feature in the 3D view'}.` : 'Click a recognisable feature in the 3D view or on the map to start a control point.';
  const selEN = mapSel && !crs.geographic ? project(mapSel.lat, mapSel.lon, crs) : null;

  return <div className="app" onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); openPly(e.dataTransfer.files[0]); }}>
    {splash && <div className="splash" role="dialog" aria-label="About Splat Georeferencer">
      <div>
        <h1>Splat Georeferencer</h1>
        <p>Places 3D Gaussian Splats and point clouds in real-world coordinates. Click features in the 3D view, match them on the map, then export for ArcGIS Pro.</p>
        <p><b>Opens:</b> Gaussian Splat PLY, XGRIDS LCC2 folders, LAS point clouds.<br /><b>Exports:</b> georeferenced PLY or LAS, default GDA2020 / MGA Zone 55.</p>
        <p className="dim">Your files stay on this computer. ArcGIS Pro import has not yet been verified.</p>
        <button className="primary" autoFocus onClick={() => setSplash(false)}>Get started</button>
        <p className="dim build">{BUILD}</p>
      </div>
    </div>}
    <header>
      <b>Splat Georeferencer</b><button title={BUILD} onClick={() => setSplash(true)}>About · v{APP_VERSION}</button>
      <ol>{['Load data', 'Match points', 'Calculate', 'Review', 'Export'].map((t, i) => <li key={t} className={step === i + 1 ? 'on' : step > i + 1 ? 'done' : ''}>{i + 1}. {t}</li>)}</ol>
      {fileButton('Load PLY / LAS', '.ply,.las,.laz', openPly, 'primary')}
      {folderButton('primary')}
      <button onClick={() => download('georef_project.json', JSON.stringify(projectJson(), null, 2))}>Save project</button>
      {fileButton('Open project', '.json', f => openText(f, t => restore(JSON.parse(t))))}
      <button onClick={() => setShowSettings(!showSettings)}>Settings</button>
    </header>
    {error && <div className="error">{error}<button onClick={() => setError('')}>Dismiss</button></div>}
    <main>
      <section className="viewer">
        <canvas ref={canvas} onPointerDown={pointerDown} onContextMenu={e => e.preventDefault()} />
        <div ref={markers} className="markers" />
        <div className="toolbar">
          <button onClick={resetCamera} disabled={!model}>Reset view</button><button onClick={topView} disabled={!model}>Top view</button>
          <label>Up axis <select value={up} onChange={e => { const u = e.target.value as Up; setUp(u); if (u !== 'custom') set({ level: UP_MATRIX[u] }); }}>{['+Y', '-Y', '+Z', '-Z', 'custom'].map(u => <option key={u} disabled={u === 'custom'}>{u}</option>)}</select></label>
          <button disabled={!model} className={levelPicks ? 'on' : ''} onClick={() => setLevelPicks(levelPicks ? null : [])}>Level from 3 points</button>
          <label>Cut top <input type="range" min="1" max="100" value={cut} onChange={e => setCut(+e.target.value)} /></label>
          {model?.shownDegree > 0 && <label><input type="checkbox" checked={useSH} onChange={e => setUseSH(e.target.checked)} /> SH</label>}
        </div>
        {!model && !busy && <div className="empty"><p>Drop a Gaussian Splat <code>.ply</code> or point cloud <code>.las</code> here, or choose an LCC2 folder</p>{fileButton('Choose PLY / LAS', '.ply,.las,.laz', openPly, 'primary')}{folderButton('primary')}<p className="dim">Files stay on this computer.</p>{savedName.current && <p>Project expects <b>{savedName.current}</b></p>}</div>}
        {busy && <div className="empty"><p>{busy}</p></div>}
        {model && <div className="info">{model.name} · {model.count.toLocaleString()} {isCloud ? <>points (LAS {model.las}, coloured by {model.colour}){model.shown < model.count && `, ${model.shown.toLocaleString()} shown, all exported`}{model.shift.some((v: number) => v) && ` · local = file coordinates minus ${model.shift.join(', ')}`}</> : <>Gaussians · SH degree {model.degree}</>} · drag to orbit, right-drag to pan, wheel to zoom
          {model.lcc2 && <> · LCC2 ({model.lcc2.splatType || 'chunks'}), check it is upright{model.lcc2.epsg ? ` · file says EPSG:${model.lcc2.epsg}, not applied` : ''}{model.lcc2.notes.map((n: string) => ` · ${n}`)}</>}
          {savedName.current && savedName.current !== model.name && <b className="warn"> · project was saved with {savedName.current}</b>}</div>}
        {picked && <details className="picked"><summary>{isCloud ? 'Point' : 'Gaussian'} #{picked.index}: {picked.local.map((v: number) => v.toFixed(3)).join(', ')}</summary><table><tbody>{picked.attributes.map(([n, v]: [string, number]) => <tr key={n}><td>{n}</td><td>{+v.toFixed(6)}</td></tr>)}</tbody></table></details>}
      </section>
      <section className="right">
        <MapView view={view} setView={setView} basemap={basemap} googleKey={gkey} picking={!!active}
          markers={points.filter(p => p.lat !== null).map(p => ({ id: p.id, lat: p.lat!, lon: p.lon!, color: p.color, check: p.role === 'check' }))}
          pending={null} overlay={overlay} opacity={opacity} onClick={onMapClick} />
        <div className="mapbar">
          <select value={basemap} onChange={e => { setBasemap(e.target.value as Basemap); store('basemap', e.target.value); }}><option value="esri">Esri World Imagery</option><option value="google">Google Satellite</option><option value="osm">OpenStreetMap</option></select>
          <Field label="Go to latitude, longitude" w={170} value={`${view.lat.toFixed(5)}, ${view.lon.toFixed(5)}`} onCommit={v => { const [a, b] = v.split(/[,\s]+/).map(Number); if (Number.isFinite(a) && Number.isFinite(b) && Math.abs(a) < 85) setView({ lat: a, lon: b, z: Math.max(view.z, 18) }); }} />
          <label><input type="checkbox" checked={preview} onChange={e => setPreview(e.target.checked)} /> Preview splat</label>
          <input type="range" min="0.1" max="1" step="0.05" value={opacity} onChange={e => setOpacity(+e.target.value)} />
        </div>
        {mapSel && <div className="sel">Map: {mapSel.lat.toFixed(7)}, {mapSel.lon.toFixed(7)}{selEN && ` · E ${selEN[0].toFixed(2)} · N ${selEN[1].toFixed(2)}`}</div>}
      </section>
      {showSettings && <aside>
        <h3>Coordinate systems</h3>
        <label>Horizontal (EPSG)<select value={epsg} onChange={e => setEpsg(+e.target.value)}>{[7855, 28355, 4326, 7849, 7850, 7851, 7852, 7853, 7854, 7856, 28354, 28356, 32754, 32755, 32756].map(c => <option key={c} value={c}>{c} · {makeCrs(c)!.name}</option>)}{![7855, 28355, 4326, 7849, 7850, 7851, 7852, 7853, 7854, 7856, 28354, 28356, 32754, 32755, 32756].includes(epsg) && <option value={epsg}>{epsg} · {crs.name}</option>}</select></label>
        <label>Other EPSG (MGA or UTM)<Field value={String(epsg)} onCommit={v => makeCrs(+v) ? setEpsg(+v) : setError(`EPSG:${v} is not supported. Use GDA2020 MGA, GDA94 MGA, WGS 84 UTM or 4326.`)} /></label>
        <label>Vertical datum (label only)<select value={vcrs} onChange={e => setVcrs(e.target.value)}>{VCRS.map(v => <option key={v}>{v}</option>)}</select></label>
        <p className="dim">No geoid conversion is applied. Enter heights already in the chosen datum. Map imagery is treated as GDA2020.</p>
        <h3>Transformation</h3>
        <label>Method<select value={cfg.mode} onChange={e => set({ mode: e.target.value as any })}><option value="2d">Horizontal similarity + vertical shift</option><option value="3d">Full 3D (needs 3+ heights)</option></select></label>
        <label className="row"><input type="checkbox" checked={cfg.lockScale} onChange={e => set({ lockScale: e.target.checked })} /> Lock scale to 1 (LiDAR-scaled capture)</label>
        <label>Residual tolerance (m)<Field value={String(cfg.tolerance)} onCommit={v => { const n = num(v); if (n && n > 0) set({ tolerance: n }); }} /></label>
        <h3>Vertical</h3>
        <label>Height source<select value={cfg.vertical} disabled={cfg.mode === '3d'} onChange={e => set({ vertical: e.target.value as any })}><option value="points">Heights on control points</option><option value="ground">Known ground elevation</option><option value="none">Vertical offset only</option></select></label>
        <label>Ground elevation (m)<Field value={cfg.groundElevation === null ? '' : String(cfg.groundElevation)} onCommit={v => set({ groundElevation: num(v), vertical: 'ground' })} /></label>
        <label>Model ground level (levelled Z)<Field value={cfg.groundLocalZ.toFixed(3)} onCommit={v => set({ groundLocalZ: num(v) ?? 0 })} /></label>
        <button disabled={!model} onClick={() => setGroundPick(true)}>Pick ground point</button>
        <label>Vertical offset (m)<Field value={String(cfg.verticalOffset)} onCommit={v => set({ verticalOffset: num(v) ?? 0 })} /></label>
        <h3>Adjust</h3>
        <label>East (m)<Field value={String(cfg.nudgeE)} onCommit={v => set({ nudgeE: num(v) ?? 0 })} /></label>
        <label>North (m)<Field value={String(cfg.nudgeN)} onCommit={v => set({ nudgeN: num(v) ?? 0 })} /></label>
        <label>Rotation (° anticlockwise)<Field value={String(cfg.nudgeRot)} onCommit={v => set({ nudgeRot: num(v) ?? 0 })} /></label>
        <button onClick={() => { setCfg({ ...DEFAULT }); setUp('+Y'); }}>Reset transformation</button>
        <button onClick={() => download('georef_settings.json', JSON.stringify({ ...projectJson(), points: [], settingsOnly: true }, null, 2))}>Save settings</button>
        <h3>Export</h3>
        <label>Coordinates in PLY<select value={absolute ? 'a' : 'o'} onChange={e => setAbsolute(e.target.value === 'a')}><option value="o">Local offsets + data origin (recommended)</option><option value="a">Absolute, double precision</option></select></label>
        <h3>Google Maps</h3>
        <label>API key (stored in this browser)<input type="password" value={gkey} onChange={e => { setGkey(e.target.value); store('gkey', e.target.value); }} /></label>
      </aside>}
    </main>
    <footer>
      <div className="points">
        <div className="bar">
          <b>Control points</b><span className="hint">{hint}</span>
          <button onClick={() => { const p = blank(points); commit([...points, p]); setActive(p.id); }}>Add</button>
          <button onClick={undo} disabled={!hist.past.length}>Undo</button><button onClick={redo} disabled={!hist.future.length}>Redo</button>
          {fileButton('Import CSV', '.csv', f => openText(f, importCsv))}
          <button disabled={!points.length} onClick={() => download('control_points.csv', toCsv(points, crs, (a, b) => project(a, b, crs)))}>Export CSV</button>
          {!points.length && autosave.current && <button onClick={() => { try { restore(autosave.current); } catch (e: any) { setError(e.message); } }}>Restore last session</button>}
        </div>
        <div className="scroll"><table>
          <thead><tr>{['ID', 'Name', 'Use', 'Local X', 'Local Y', 'Local Z', 'Latitude', 'Longitude', 'Easting', 'Northing', 'Height', 'Resid. (m)', ''].map((h, i) => <th key={i}>{h}</th>)}</tr></thead>
          <tbody>{points.map(p => {
            const en = p.lat !== null && !crs.geographic ? project(p.lat, p.lon!, crs) : null, r = resOf(p.id);
            const loc = (k: number) => <td key={k}><Field w={66} label={`${p.id} local ${'XYZ'[k]}`} value={p.local ? p.local[k].toFixed(3) : ''} onCommit={v => { const n = num(v); if (n === null) return; const l = [...(p.local ?? [0, 0, 0])] as V3; l[k] = n; update(p.id, { local: l }); }} /></td>;
            const geo = (k: 'lat' | 'lon') => <td><Field w={92} label={`${p.id} ${k}`} value={p[k] === null ? '' : p[k]!.toFixed(7)} onCommit={v => { const n = num(v); if (n !== null) update(p.id, { lat: p.lat ?? view.lat, lon: p.lon ?? view.lon, [k]: n }); }} /></td>;
            const proj = (k: 0 | 1) => <td><Field w={92} disabled={crs.geographic} label={`${p.id} ${k ? 'northing' : 'easting'}`} value={en ? en[k].toFixed(3) : ''} onCommit={v => { const n = num(v); if (n === null) return; const cur = en ?? project(view.lat, view.lon, crs); const next: [number, number] = [cur[0], cur[1]]; next[k] = n; const [lat, lon] = unproject(next[0], next[1], crs); update(p.id, { lat, lon }); }} /></td>;
            return <tr key={p.id} className={p.id === active ? 'active' : ''}>
              <td><button className="chip" style={{ background: p.color }} title="Select to re-pick" onClick={() => setActive(p.id === active ? null : p.id)}>{p.id}</button></td>
              <td><Field w={100} label={`${p.id} name`} value={p.name} onCommit={v => update(p.id, { name: v })} /></td>
              <td><select value={p.role} onChange={e => update(p.id, { role: e.target.value as any })}><option value="control">Control</option><option value="check">Check</option></select></td>
              {[0, 1, 2].map(loc)}{geo('lat')}{geo('lon')}{proj(0)}{proj(1)}
              <td><Field w={60} label={`${p.id} height`} value={p.h === null ? '' : String(p.h)} onCommit={v => update(p.id, { h: num(v) })} /></td>
              <td className={r && r.h > cfg.tolerance ? 'bad' : ''}>{r ? r.h.toFixed(2) : '–'}{r?.dZ != null && <small> z {r.dZ.toFixed(2)}</small>}</td>
              <td><button title="Delete" onClick={() => { commit(points.filter(q => q.id !== p.id)); if (active === p.id) setActive(null); }}>✕</button></td>
            </tr>;
          })}</tbody>
        </table></div>
      </div>
      <div className="quality">
        <div className={'status ' + (s?.status ?? '')}>{s ? { good: 'Geometry OK', weak: 'Usable with caution', bad: 'Not reliable' }[s.status] : 'Not solved'}</div>
        {!s && <p className="dim">{(sol as any).error}</p>}
        {s && <>
          <dl><dt>Rotation</dt><dd>{s.heading.toFixed(3)}°</dd><dt>Scale</dt><dd>{s.scale.toFixed(5)}{cfg.lockScale && <small> (free fit {s.freeScale.toFixed(4)})</small>}</dd>
            <dt>Easting offset</dt><dd>{s.t[0].toFixed(3)}</dd><dt>Northing offset</dt><dd>{s.t[1].toFixed(3)}</dd><dt>Elevation offset</dt><dd>{s.t[2].toFixed(3)}</dd>
            <dt>RMS control</dt><dd>{s.rmsControl.toFixed(3)} m</dd><dt>RMS check</dt><dd>{s.rmsCheck === null ? '–' : s.rmsCheck.toFixed(3) + ' m'}</dd><dt>Height from</dt><dd>{s.heightSource}</dd></dl>
          {s.messages.map(m => <p key={m} className="warn">{m}</p>)}
          {s.status === 'bad' && <label className="row"><input type="checkbox" checked={accept} onChange={e => setAccept(e.target.checked)} /> Export anyway; I accept these errors</label>}
        </>}
        <button className="primary" disabled={!canExport || !!busy} onClick={() => doExport('ply')}>Export georeferenced {isCloud ? 'LAS' : 'PLY'}</button>
        <button className="primary" disabled={!canExport || !!busy} onClick={() => doExport('package')}>Export ArcGIS Pro package</button>
        {lastReport && <div className="report">{lastReport.checks.map((c: any) => <div key={c.name}>{c.pass ? '✓' : '✗'} {c.name}</div>)}{lastReport.origin && <div>Data Origin: <code>{lastReport.origin.join(', ')}</code></div>}</div>}
      </div>
    </footer>
  </div>;
}
createRoot(document.getElementById('root')!).render(<App />);
