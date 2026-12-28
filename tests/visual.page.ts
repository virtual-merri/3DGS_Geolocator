import { SplatRenderer } from '../src/renderer';
declare const DATA_WORKER: string, SORT_WORKER: string;
const spawn = (s: string) => new Worker(URL.createObjectURL(new Blob([s])));
let r: SplatRenderer; const data = spawn(DATA_WORKER), sort = spawn(SORT_WORKER);
(window as any).shot = (level: number[], cam: any) => new Promise<string>(res => {
  const c = document.querySelector('canvas')!;
  const input = document.querySelector('input')!;
  data.onmessage = e => {
    if (e.data.type !== 'loaded') return;
    r = r || new SplatRenderer(c, sort); r.level = level; r.setData(e.data);
    let n = 0; r.onSorted = () => { r.render(cam); if (++n === 1) res(c.toDataURL()); }; r.render(cam);
  };
  data.postMessage({ type: 'load', file: input.files![0] });
});
