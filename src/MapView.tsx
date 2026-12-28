import React, { useEffect, useRef, useState } from 'react';
import { mercX, mercY, mercLat, mercLon } from './geo';

export interface Marker { id: string; lat: number; lon: number; color: string; check: boolean }
export interface Overlay { img: HTMLCanvasElement; corners: [number, number][] /* lat,lon of image TL, TR, BL */ }
export type Basemap = 'esri' | 'google' | 'osm';

export function MapView(p: { view: { lat: number; lon: number; z: number }; setView: (v: { lat: number; lon: number; z: number }) => void; basemap: Basemap; googleKey: string; markers: Marker[]; pending: { lat: number; lon: number } | null; overlay: Overlay | null; opacity: number; onClick: (lat: number, lon: number) => void; picking: boolean }) {
  const host = useRef<HTMLDivElement>(null), tiles = useRef<HTMLDivElement>(null), canvas = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: 600, h: 400 });
  const [google, setGoogle] = useState<string | null>(null);
  const [err, setErr] = useState('');
  const cache = useRef(new Map<string, HTMLImageElement>());
  const state = useRef(p.view); state.current = p.view;

  useEffect(() => { const o = new ResizeObserver(() => host.current && setSize({ w: host.current.clientWidth, h: host.current.clientHeight })); o.observe(host.current!); return () => o.disconnect(); }, []);
  useEffect(() => {
    setGoogle(null); setErr('');
    if (p.basemap !== 'google') return;
    if (!p.googleKey) { setErr('No Google Maps API key set, so Esri imagery is shown. Add a key in Settings.'); return; }
    fetch(`https://tile.googleapis.com/v1/createSession?key=${encodeURIComponent(p.googleKey)}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mapType: 'satellite', language: 'en-AU', region: 'AU' }) })
      .then(r => r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`)))
      .then(j => setGoogle(j.session))
      .catch(e => setErr(`Google Maps session failed (${e.message}), so Esri imagery is shown. Check the key and that Map Tiles API is enabled.`));
  }, [p.basemap, p.googleKey]);

  const source = p.basemap === 'google' && google ? 'google' : p.basemap === 'osm' ? 'osm' : 'esri';
  const toPx = (lat: number, lon: number) => { const v = state.current; return [mercX(lon, v.z) - mercX(v.lon, v.z) + size.w / 2, mercY(lat, v.z) - mercY(v.lat, v.z) + size.h / 2]; };

  useEffect(() => {
    const v = p.view, maxNative = source === 'google' ? 21 : 19, tz = Math.max(2, Math.min(maxNative, Math.round(v.z))), k = 2 ** (v.z - tz);
    const cx = mercX(v.lon, tz), cy = mercY(v.lat, tz), n = 2 ** tz, keep = new Set<string>();
    for (let x = Math.floor((cx - size.w / 2 / k) / 256); x <= Math.floor((cx + size.w / 2 / k) / 256); x++)
      for (let y = Math.floor((cy - size.h / 2 / k) / 256); y <= Math.floor((cy + size.h / 2 / k) / 256); y++) {
        if (y < 0 || y >= n) continue;
        const xx = ((x % n) + n) % n, key = `${source}/${tz}/${x}/${y}`; keep.add(key);
        let img = cache.current.get(key);
        if (!img) {
          img = new Image(); img.draggable = false; img.alt = '';
          img.onerror = () => { img!.style.visibility = 'hidden'; setErr('Some map tiles could not be loaded. Check the internet connection.'); };
          img.src = source === 'google' ? `https://tile.googleapis.com/v1/2dtiles/${tz}/${xx}/${y}?session=${google}&key=${encodeURIComponent(p.googleKey)}`
            : source === 'osm' ? `https://tile.openstreetmap.org/${tz}/${xx}/${y}.png`
              : `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${tz}/${y}/${xx}`;
          cache.current.set(key, img); tiles.current!.appendChild(img);
        }
        Object.assign(img.style, { position: 'absolute', display: 'block', left: `${(x * 256 - cx) * k + size.w / 2}px`, top: `${(y * 256 - cy) * k + size.h / 2}px`, width: `${256 * k + 0.5}px`, height: `${256 * k + 0.5}px` });
      }
    cache.current.forEach((img, key) => { if (!keep.has(key)) { img.remove(); cache.current.delete(key); } });
  }, [p.view, size, source, google]);

  useEffect(() => {
    const c = canvas.current!, g = c.getContext('2d')!; c.width = size.w; c.height = size.h;
    if (!p.overlay) return;
    const [tl, tr, bl] = p.overlay.corners.map(([a, b]) => toPx(a, b)), { width: w, height: h } = p.overlay.img;
    g.globalAlpha = p.opacity;
    g.setTransform((tr[0] - tl[0]) / w, (tr[1] - tl[1]) / w, (bl[0] - tl[0]) / h, (bl[1] - tl[1]) / h, tl[0], tl[1]);
    g.drawImage(p.overlay.img, 0, 0);
  }, [p.view, size, p.overlay, p.opacity]);

  const zoomAt = (mx: number, my: number, dz: number) => {
    const v = state.current, z = Math.max(3, Math.min(22, v.z + dz));
    const lon = mercLon(mercX(v.lon, v.z) + mx - size.w / 2, v.z), lat = mercLat(mercY(v.lat, v.z) + my - size.h / 2, v.z);
    p.setView({ z, lon: mercLon(mercX(lon, z) - mx + size.w / 2, z), lat: mercLat(mercY(lat, z) - my + size.h / 2, z) });
  };
  useEffect(() => {
    const el = host.current!;
    const wheel = (e: WheelEvent) => { e.preventDefault(); const r = el.getBoundingClientRect(); zoomAt(e.clientX - r.left, e.clientY - r.top, -Math.sign(e.deltaY) * Math.min(0.5, Math.abs(e.deltaY) / 200)); };
    el.addEventListener('wheel', wheel, { passive: false }); return () => el.removeEventListener('wheel', wheel);
  });
  const down = (e: React.PointerEvent) => {
    if ((e.target as HTMLElement).closest('.mapbtn')) return;
    const el = host.current!, r = el.getBoundingClientRect(), start = { x: e.clientX, y: e.clientY, v: state.current }; let moved = false;
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - start.x, dy = ev.clientY - start.y; if (Math.hypot(dx, dy) > 4) moved = true;
      if (moved) p.setView({ z: start.v.z, lon: mercLon(mercX(start.v.lon, start.v.z) - dx, start.v.z), lat: mercLat(mercY(start.v.lat, start.v.z) - dy, start.v.z) });
    };
    const up = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up);
      if (!moved) { const v = state.current; p.onClick(mercLat(mercY(v.lat, v.z) + ev.clientY - r.top - size.h / 2, v.z), mercLon(mercX(v.lon, v.z) + ev.clientX - r.left - size.w / 2, v.z)); }
    };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
  };
  const mark = (lat: number, lon: number, color: string, label: string, check: boolean, key: string) => { const [x, y] = toPx(lat, lon); return <div key={key} className={'pin' + (check ? ' check' : '')} style={{ left: x, top: y, borderColor: color }}><span style={{ background: color }}>{label}</span></div>; };
  return (
    <div ref={host} className={'map' + (p.picking ? ' picking' : '')} onPointerDown={down}>
      <div ref={tiles} />
      <canvas ref={canvas} />
      {p.markers.map(m => mark(m.lat, m.lon, m.color, m.id, m.check, m.id))}
      {p.pending && mark(p.pending.lat, p.pending.lon, '#ffffff', 'new', false, '_')}
      <div className="zoom mapbtn"><button onClick={() => zoomAt(size.w / 2, size.h / 2, 1)}>+</button><button onClick={() => zoomAt(size.w / 2, size.h / 2, -1)}>−</button></div>
      {err && <div className="maperr">{err}</div>}
      <div className="attr">{source === 'google' ? 'Imagery © Google' : source === 'osm' ? '© OpenStreetMap contributors' : 'Imagery: Esri, Maxar, Earthstar Geographics, and the GIS User Community'}</div>
    </div>
  );
}
