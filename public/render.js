// WebGL2 renderer for constant-curvature spaces.
//
// Every vertex is a 4D point. After the model-view isometry the camera sits
// at the origin looking down -z, and a point's visual direction is just its
// xyz part — geodesics through the eye are straight lines in that projection
// for all three geometries. Depth is the true geodesic distance.
// In spherical space light also reaches you the long way round, so callers
// draw the scene a second pass with uSign = -1 (direction flipped, distance 2π - d).

import { ORIGIN, mul, pos } from './geom.js';

export const canvas = document.getElementById('gl');
export const gl = canvas.getContext('webgl2', { antialias: true, stencil: true });

const VS = `#version 300 es
layout(location=0) in vec4 aPos;
layout(location=1) in vec3 aCol;
layout(location=2) in float aE;
uniform mat4 uMV;
uniform float uK, uSign, uDepthMax;
uniform vec2 uProj;
uniform vec4 uClip;
out vec3 vCol; out float vE; out float vDist; out float vClip;
void main() {
  vec4 p = uMV * aPos;
  vClip = dot(uClip, p);
  float r = length(p.xyz);
  float d = uK < -0.5 ? asinh(r) : uK > 0.5 ? atan(r, p.w) : r / p.w;
  vec3 dir = p.xyz;
  if (uSign < 0.0) { dir = -dir; d = 6.2831853 - d; }
  vDist = d; vCol = aCol; vE = aE;
  float t = clamp(d / uDepthMax, 0.0, 1.0);
  float cw = -dir.z;
  gl_Position = vec4(dir.x * uProj.x, dir.y * uProj.y, (2.0 * t - 1.0) * cw, cw);
}`;

const FS = `#version 300 es
precision highp float;
in vec3 vCol; in float vE; in float vDist; in float vClip;
uniform vec3 uTint, uSky;
uniform float uFog, uLines, uGlow, uAlpha, uClipOn;
out vec4 o;
void main() {
  if (uClipOn > 0.5 && vClip < 0.0) discard;
  vec3 c = vCol * uTint;
  if (uLines > 0.5) {
    float w = fwidth(vE);
    c *= mix(0.22, 1.0, smoothstep(0.018, 0.018 + 1.5 * w, vE));
    c *= mix(0.78, 1.0, smoothstep(0.0, 1.5 * w, abs(vE - 0.24) - 0.006));
  }
  float f = 1.0 - exp(-vDist * uFog);
  o = vec4(mix(c, uSky, f * (1.0 - 0.6 * uGlow)), uAlpha);
}`;

export function program(vs, fs, names) {
  const sh = (type, src) => {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    return s;
  };
  const p = gl.createProgram();
  gl.attachShader(p, sh(gl.VERTEX_SHADER, vs));
  gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
  const U = {};
  for (const n of names) U[n] = gl.getUniformLocation(p, n);
  return { p, U };
}

export const main = gl && program(VS, FS, ['uMV', 'uK', 'uSign', 'uDepthMax', 'uProj', 'uTint', 'uSky', 'uFog', 'uLines', 'uGlow', 'uAlpha', 'uClip', 'uClipOn']);

export class Mesh {
  constructor(data) {
    this.n = data.length / 8;
    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 32, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 32, 16);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 1, gl.FLOAT, false, 32, 28);
    gl.bindVertexArray(null);
  }
}

const LIGHT = (() => { const l = [0.45, 0.8, 0.35], n = Math.hypot(...l); return l.map((v) => v / n); })();
const sub3 = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

// Accumulates triangles for one Mesh. Two ways to make geometry:
//  geoTri  — a true geodesic triangle between 4D points
//  flatTri / box — modelled in local flat coords (player units), mapped
//                   through Fermi coordinates so verticals stay vertical
export class Builder {
  constructor(sp, scale = 1) { this.sp = sp; this.scale = scale; this.v = []; }
  push(p, c, e) { this.v.push(p[0], p[1], p[2], p[3], c[0], c[1], c[2], e); }

  geoTri(A, B, C, col, n) {
    const P = (i, j) => {
      const u = i / n, v = j / n, a = 1 - u - v;
      return [this.sp.norm([0, 1, 2, 3].map((k) => A[k] * a + B[k] * u + C[k] * v)), a];
    };
    for (let i = 0; i < n; i++)
      for (let j = 0; j < n - i; j++) {
        const tri = [[i, j], [i + 1, j], [i, j + 1]];
        if (i + j < n - 1) tri.push([i + 1, j], [i + 1, j + 1], [i, j + 1]);
        for (const [a, b] of tri) { const [p, e] = P(a, b); this.push(p, col, e); }
      }
  }

  flatTri(a, b, c, col, center, n = 1, { unlit = false } = {}) {
    let nrm = cross(sub3(b, a), sub3(c, a));
    const len = Math.hypot(...nrm) || 1;
    nrm = nrm.map((x) => x / len);
    const cen = [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3];
    if (dot3(nrm, sub3(cen, center)) < 0) nrm = nrm.map((x) => -x);
    const sh = unlit ? 1 : 0.5 + 0.5 * Math.max(0, dot3(nrm, LIGHT)) - (nrm[1] < -0.5 ? 0.15 : 0);
    const shaded = col.map((x) => x * sh);
    const s = this.scale;
    const P = (i, j) => {
      const u = i / n, v = j / n;
      const q = [0, 1, 2].map((k) => (a[k] + (b[k] - a[k]) * u + (c[k] - a[k]) * v) * s);
      return this.sp.fermi(q[0], q[1], q[2]);
    };
    for (let i = 0; i < n; i++)
      for (let j = 0; j < n - i; j++) {
        const tri = [[i, j], [i + 1, j], [i, j + 1]];
        if (i + j < n - 1) tri.push([i + 1, j], [i + 1, j + 1], [i, j + 1]);
        for (const [x, y] of tri) this.push(P(x, y), shaded, 1);
      }
  }

  box(x0, x1, y0, y1, z0, z1, col, n = 1, opts) {
    const C = (i, j, k) => [i ? x1 : x0, j ? y1 : y0, k ? z1 : z0];
    const cen = [(x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2];
    const faces = [
      [[0, 0, 0], [0, 1, 0], [0, 1, 1], [0, 0, 1]], [[1, 0, 0], [1, 1, 0], [1, 1, 1], [1, 0, 1]],
      [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]], [[0, 1, 0], [1, 1, 0], [1, 1, 1], [0, 1, 1]],
      [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]], [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]],
    ];
    for (const f of faces) {
      const [a, b, c, d] = f.map((ijk) => C(...ijk));
      this.flatTri(a, b, c, col, cen, n, opts);
      this.flatTri(a, c, d, col, cen, n, opts);
    }
  }

  mesh() { return new Mesh(this.v); }
}

// ---- per-pass draw state

// skip: a portal whose film must not be drawn (the one being looked through)
export const R = { V: null, view: null, proj: [1, 1], clip: null, sign: 1, skip: null };
const f32 = new Float32Array(16);
const NO_CLIP = [0, 0, 0, 0];

// Set up the main program for drawing world `view` from view matrix V.
export function beginPass(view, V, sign, clip = null) {
  const { U } = main, W = view.W;
  gl.useProgram(main.p);
  R.V = V; R.view = view; R.clip = clip; R.sign = sign;
  gl.uniform2fv(U.uProj, R.proj);
  gl.uniform1f(U.uK, W.K);
  gl.uniform1f(U.uDepthMax, W.depthMax);
  gl.uniform3fv(U.uSky, W.sky);
  gl.uniform1f(U.uFog, W.fog);
  gl.uniform1f(U.uSign, sign);
  gl.uniform4fv(U.uClip, clip || NO_CLIP);
  gl.uniform1f(U.uClipOn, clip ? 1 : 0);
  gl.uniform1f(U.uAlpha, 1);
}

// Draw mesh with model isometry M. cull > 0 skips it when farther than the
// world's cull distance + cull (an object radius in curvature units).
export function draw(mesh, M, tint, { lines = 0, glow = 0, cull = 0, alpha = 1 } = {}) {
  const { U } = main, view = R.view;
  const MV = mul(R.V, M);
  if (cull && view.W.K <= 0 && view.sp.dist(pos(MV), ORIGIN) > view.W.cull + cull) return;
  f32.set(MV);
  gl.uniformMatrix4fv(U.uMV, false, f32);
  gl.uniform3fv(U.uTint, tint);
  gl.uniform1f(U.uLines, lines);
  gl.uniform1f(U.uGlow, glow);
  if (alpha !== 1) gl.uniform1f(U.uAlpha, alpha);
  gl.bindVertexArray(mesh.vao);
  gl.drawArrays(gl.TRIANGLES, 0, mesh.n);
  if (alpha !== 1) gl.uniform1f(U.uAlpha, 1);
}

export function resize() {
  const dpr = Math.min(2, devicePixelRatio || 1);
  const w = Math.round(innerWidth * dpr), h = Math.round(innerHeight * dpr);
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  gl.viewport(0, 0, w, h);
  return [w, h];
}

export function setFov(deg, w, h) {
  const f = 1 / Math.tan((deg * Math.PI) / 360);
  R.proj[0] = f / (w / h);
  R.proj[1] = f;
}

// Screen position (CSS px) of a camera-space point, or null if behind.
export function toScreen(p) {
  if (p[2] >= 0) return null;
  const cw = -p[2];
  return [(0.5 + (p[0] * R.proj[0]) / cw / 2) * innerWidth, (0.5 - (p[1] * R.proj[1]) / cw / 2) * innerHeight];
}
