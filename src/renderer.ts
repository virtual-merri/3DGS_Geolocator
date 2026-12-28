import { M3, V3, mv, transpose } from './math';
const VS = `#version 300 es
precision highp float; precision highp int;
uniform highp sampler2D uData; uniform highp sampler2D uSH;
uniform mat4 uView, uProj; uniform vec2 uViewport; uniform float uFocal, uCut; uniform bool uOrtho; uniform int uDegree; uniform vec3 uCam, uUp;
in uint aIndex; in vec2 aCorner; out vec4 vColor; out vec2 vPos;
vec3 sh(int i,int k){ int t=i*16+k; return texelFetch(uSH,ivec2(t%4096,t/4096),0).rgb; }
void main(){
  int i=int(aIndex); ivec2 p=ivec2((i%1024)*4,i/1024);
  vec4 a=texelFetch(uData,p,0), b=texelFetch(uData,p+ivec2(1,0),0), c=texelFetch(uData,p+ivec2(2,0),0), d=texelFetch(uData,p+ivec2(3,0),0);
  gl_Position=vec4(0,0,2,1);
  if(dot(uUp,a.xyz)>uCut) return;
  vec4 v=uView*vec4(a.xyz,1); vec4 clip=uProj*v;
  if(clip.w<=0.0 || (!uOrtho && -v.z<0.05) || abs(clip.x)>1.3*clip.w || abs(clip.y)>1.3*clip.w) return;
  mat3 S=mat3(b.x,b.y,b.z, b.y,b.w,c.x, b.z,c.x,c.y);
  mat3 V=mat3(uView); mat3 C=V*S*transpose(V);
  float z=-v.z;
  vec3 j1=uOrtho?vec3(uFocal,0,0):vec3(uFocal/z,0,uFocal*v.x/(z*z));
  vec3 j2=uOrtho?vec3(0,uFocal,0):vec3(0,uFocal/z,uFocal*v.y/(z*z));
  float A=dot(j1,C*j1)+0.3, B=dot(j1,C*j2), D=dot(j2,C*j2)+0.3;
  float m=(A+D)*0.5, r=length(vec2((A-D)*0.5,B)), l1=m+r, l2=max(m-r,0.1);
  vec2 e=abs(B)>1e-6?normalize(vec2(B,l1-A)):(A>=D?vec2(1,0):vec2(0,1));
  vec2 ax=min(3.0*sqrt(l1),1024.0)*e, ay=min(3.0*sqrt(l2),1024.0)*vec2(-e.y,e.x);
  vec3 col=0.5+0.28209479177387814*vec3(c.z,c.w,d.x);
  if(uDegree>0){
    vec3 q=normalize(a.xyz-uCam); float x=q.x,y=q.y,w=q.z;
    col+=0.4886025119029199*(-y*sh(i,0)+w*sh(i,1)-x*sh(i,2));
    if(uDegree>1) col+=1.0925484305920792*x*y*sh(i,3)-1.0925484305920792*y*w*sh(i,4)+0.31539156525252005*(2.0*w*w-x*x-y*y)*sh(i,5)-1.0925484305920792*x*w*sh(i,6)+0.5462742152960396*(x*x-y*y)*sh(i,7);
    if(uDegree>2) col+=-0.5900435899266435*y*(3.0*x*x-y*y)*sh(i,8)+2.890611442640554*x*y*w*sh(i,9)-0.4570457994644658*y*(4.0*w*w-x*x-y*y)*sh(i,10)+0.3731763325901154*w*(2.0*w*w-3.0*x*x-3.0*y*y)*sh(i,11)-0.4570457994644658*x*(4.0*w*w-x*x-y*y)*sh(i,12)+1.445305721320277*w*(x*x-y*y)*sh(i,13)-0.5900435899266435*x*(x*x-3.0*y*y)*sh(i,14);
  }
  vColor=vec4(clamp(col,0.0,1.0),a.w); vPos=aCorner;
  gl_Position=vec4(clip.xy/clip.w+(aCorner.x*ax+aCorner.y*ay)*2.0/uViewport,0,1);
}`;
const FS = `#version 300 es
precision highp float; in vec4 vColor; in vec2 vPos; out vec4 o;
void main(){ float r=dot(vPos,vPos); if(r>1.0) discard; float a=vColor.a*exp(-4.5*r); if(a<1.0/255.0) discard; o=vec4(vColor.rgb*a,a); }`;

export interface Cam { target: V3; yaw: number; pitch: number; dist: number }
export const FOV = 55 * Math.PI / 180;
const mul4 = (a: number[], b: number[]) => { const o = new Array(16).fill(0); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k]; return o; };
export function cameraBasis(c: Cam) {
  const f: V3 = [-Math.cos(c.pitch) * Math.cos(c.yaw), -Math.cos(c.pitch) * Math.sin(c.yaw), -Math.sin(c.pitch)];
  const s: V3 = [-Math.sin(c.yaw), Math.cos(c.yaw), 0]; // screen right = forward x up
  const u: V3 = [s[1] * f[2] - s[2] * f[1], s[2] * f[0] - s[0] * f[2], s[0] * f[1] - s[1] * f[0]];
  return { f, s, u, eye: c.target.map((v, i) => v - f[i] * c.dist) as V3 };
}
/** view (model space -> eye space) and projection, both column-major. `level` maps model -> Z-up. */
export function matrices(c: Cam, level: M3, w: number, h: number) {
  const { f, s, u, eye } = cameraBasis(c), Lt = transpose(level);
  const rs = mv(Lt, s), ru = mv(Lt, u), rb = mv(Lt, f.map(v => -v) as V3);
  const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const view = [rs[0], ru[0], rb[0], 0, rs[1], ru[1], rb[1], 0, rs[2], ru[2], rb[2], 0, -dot(s, eye), -dot(u, eye), dot(f, eye), 1];
  const t = 1 / Math.tan(FOV / 2), near = 0.05, far = 5000;
  const proj = [t * h / w, 0, 0, 0, 0, t, 0, 0, 0, 0, (far + near) / (near - far), -1, 0, 0, 2 * far * near / (near - far), 0];
  return { view, proj, mvp: mul4(proj, view), eyeModel: mv(Lt, eye), focal: t * h / 2 };
}

export class SplatRenderer {
  gl: WebGL2RenderingContext; canvas: HTMLCanvasElement; count = 0; degree = 0; showSH = true;
  private prog: WebGLProgram; private vao: WebGLVertexArrayObject; private index: WebGLBuffer; private tex: WebGLTexture[] = [];
  private sorter: Worker; private sorting = false; private sortedRow = ''; private ready = false; private tag = 0;
  level: M3 = [1, 0, 0, 0, 1, 0, 0, 0, 1]; cut = 1e9; onSorted = () => {};
  private waiting: (() => void)[] = [];
  constructor(canvas: HTMLCanvasElement, sorter: Worker) {
    this.canvas = canvas; this.sorter = sorter;
    const gl = canvas.getContext('webgl2', { antialias: false, preserveDrawingBuffer: true, alpha: true });
    if (!gl) throw new Error('WebGL2 is not available in this browser.');
    this.gl = gl;
    const sh = (type: number, src: string) => { const s = gl.createShader(type)!; gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)!); return s; };
    const p = gl.createProgram()!; gl.attachShader(p, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, FS)); gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p)!);
    this.prog = p; this.vao = gl.createVertexArray()!; gl.bindVertexArray(this.vao);
    const quad = gl.createBuffer()!; gl.bindBuffer(gl.ARRAY_BUFFER, quad); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const ac = gl.getAttribLocation(p, 'aCorner'); gl.enableVertexAttribArray(ac); gl.vertexAttribPointer(ac, 2, gl.FLOAT, false, 0, 0);
    this.index = gl.createBuffer()!; gl.bindBuffer(gl.ARRAY_BUFFER, this.index);
    const ai = gl.getAttribLocation(p, 'aIndex'); gl.enableVertexAttribArray(ai); gl.vertexAttribIPointer(ai, 1, gl.UNSIGNED_INT, 0, 0); gl.vertexAttribDivisor(ai, 1);
    sorter.onmessage = e => {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.index); gl.bufferData(gl.ARRAY_BUFFER, e.data.order, gl.DYNAMIC_DRAW);
      this.sorting = false; this.ready = true; this.onSorted(); this.waiting.splice(0).forEach(f => f());
    };
  }
  setData(d: { count: number; splats: Float32Array; sh: Uint16Array | null; shownDegree: number; centers: Float32Array }) {
    const gl = this.gl;
    if (Math.ceil(d.count / 1024) > gl.getParameter(gl.MAX_TEXTURE_SIZE)) throw new Error('Too many Gaussians for this GPU.');
    this.tex.forEach(t => gl.deleteTexture(t));
    const tex = (unit: number, data: ArrayBufferView, internal: number, type: number) => {
      const t = gl.createTexture()!; gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texImage2D(gl.TEXTURE_2D, 0, internal, 4096, (data as any).length / 16384, 0, gl.RGBA, type, data);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST); return t;
    };
    this.tex = [tex(0, d.splats, gl.RGBA32F, gl.FLOAT)];
    const fits = d.sh && Math.ceil(d.count / 256) <= gl.getParameter(gl.MAX_TEXTURE_SIZE);
    this.tex.push(tex(1, fits ? d.sh! : new Uint16Array(16384), gl.RGBA16F, gl.HALF_FLOAT));
    this.degree = fits ? d.shownDegree : 0; this.count = d.count; this.ready = false; this.sorting = false; this.sortedRow = '';
    this.sorter.postMessage({ centers: d.centers }, [d.centers.buffer]);
  }
  private sort(view: number[]) {
    const row = [view[2], view[6], view[10]], key = row.map(v => v.toFixed(3)).join();
    if (this.sorting || key === this.sortedRow) return;
    this.sorting = true; this.sortedRow = key; this.sorter.postMessage({ row, tag: ++this.tag });
  }
  private draw(view: number[], proj: number[], eye: number[], focal: number, ortho: boolean, w: number, h: number) {
    const gl = this.gl;
    gl.viewport(0, 0, w, h); gl.clearColor(0.07, 0.08, 0.1, 1); if (ortho) gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    if (!this.ready) return;
    gl.useProgram(this.prog); gl.bindVertexArray(this.vao);
    const u = (n: string) => gl.getUniformLocation(this.prog, n);
    gl.uniform1i(u('uData'), 0); gl.uniform1i(u('uSH'), 1);
    this.tex.forEach((t, i) => { gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, t); });
    gl.uniformMatrix4fv(u('uView'), false, view); gl.uniformMatrix4fv(u('uProj'), false, proj);
    gl.uniform2f(u('uViewport'), w, h); gl.uniform1f(u('uFocal'), focal); gl.uniform1f(u('uCut'), this.cut); gl.uniform1i(u('uOrtho'), +ortho);
    gl.uniform1i(u('uDegree'), this.showSH && !ortho ? this.degree : 0); gl.uniform3fv(u('uCam'), eye); gl.uniform3f(u('uUp'), this.level[6], this.level[7], this.level[8]);
    gl.disable(gl.DEPTH_TEST); gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.count);
  }
  render(cam: Cam) {
    const c = this.canvas, m = matrices(cam, this.level, c.width, c.height);
    this.sort(m.view); this.draw(m.view, m.proj, m.eyeModel, m.focal, false, c.width, c.height);
  }
  /** Orthographic plan view of the levelled model, returned as a canvas with its model-XY bounds. */
  topDown(bounds: { x0: number; y0: number; x1: number; y1: number }, done: (img: HTMLCanvasElement) => void) {
    const k = 1024 / Math.max(bounds.x1 - bounds.x0, bounds.y1 - bounds.y0);
    const w = Math.max(1, Math.round((bounds.x1 - bounds.x0) * k)), h = Math.max(1, Math.round((bounds.y1 - bounds.y0) * k));
    const Lt = transpose(this.level), ex = mv(Lt, [1, 0, 0]), ey = mv(Lt, [0, 1, 0]), ez = mv(Lt, [0, 0, 1]);
    const cx = (bounds.x0 + bounds.x1) / 2, cy = (bounds.y0 + bounds.y1) / 2;
    const view = [ex[0], ey[0], ez[0], 0, ex[1], ey[1], ez[1], 0, ex[2], ey[2], ez[2], 0, -cx, -cy, -5000, 1];
    const proj = [2 / (bounds.x1 - bounds.x0), 0, 0, 0, 0, 2 / (bounds.y1 - bounds.y0), 0, 0, 0, 0, -1 / 10000, 0, 0, 0, 0, 1];
    const run = () => {
      if (this.sorting) { this.waiting.push(run); return; }
      this.sortedRow = ''; this.sort(view);
      this.waiting.push(() => {
        const c = this.canvas, pw = c.width, ph = c.height; c.width = w; c.height = h;
        this.draw(view, proj, [0, 0, 0], k, true, w, h);
        const out = document.createElement('canvas'); out.width = w; out.height = h; out.getContext('2d')!.drawImage(c, 0, 0);
        c.width = pw; c.height = ph; this.sortedRow = ''; done(out);
      });
    };
    run();
  }
}
