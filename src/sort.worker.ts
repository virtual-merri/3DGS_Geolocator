let c: Float32Array;
onmessage = (e: MessageEvent) => {
  if (e.data.centers) { c = e.data.centers; return; }
  const [a, b, d] = e.data.row as number[], n = c.length / 3, z = new Float32Array(n);
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < n; i++) { const v = a * c[i * 3] + b * c[i * 3 + 1] + d * c[i * 3 + 2]; z[i] = v; if (v < lo) lo = v; if (v > hi) hi = v; }
  const bins = 65536, k = (bins - 1) / (hi - lo || 1), key = new Uint16Array(n), count = new Uint32Array(bins), out = new Uint32Array(n);
  for (let i = 0; i < n; i++) { key[i] = (z[i] - lo) * k; count[key[i]]++; } // index by the truncated key
  for (let i = 1; i < bins; i++) count[i] += count[i - 1];
  for (let i = n - 1; i >= 0; i--) out[--count[key[i]]] = i; // view z ascending = farthest first
  (self as any).postMessage({ order: out, tag: e.data.tag }, [out.buffer]);
};
