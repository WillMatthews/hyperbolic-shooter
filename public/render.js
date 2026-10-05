// WebGL2 renderer for constant-curvature spaces.
//
// Every vertex is a 4D point. After the model-view isometry the camera sits
// at the origin looking down -z, and a point's visual direction is just its
// xyz part — geodesics through the eye are straight lines in that projection
// for all three geometries. Depth is the true geodesic distance.
// In spherical space light also reaches you the long way round, so callers
// draw the scene a second pass with uSign = -1 (direction flipped, distance 2π - d).

// bloom (settings) renders through post.js; without it the canvas keeps its own MSAA
let saved = {};
try { saved = JSON.parse(localStorage.getItem('hypo-settings') || '{}'); } catch { /* storage blocked */ }
export const canvas = document.getElementById('gl');
export const gl = canvas.getContext('webgl2', { antialias: saved.bloom === 0, stencil: true });

// Vertex: aPos (4D point), aCol + aE (tile edge barycentric), aLoc (model-local
// flat coords in curvature units: the pattern coordinate, stable on the mesh),
// aNrm (local outward normal; zero = unlit, colour used as is), aFace (box
// faces: u, v along the face and its width, height; floor tiles: wedge index,
// unused, two corner barycentrics).
const VS = `#version 300 es
layout(location=0) in vec4 aPos;
layout(location=1) in vec4 aColE;
layout(location=2) in vec3 aLoc;
layout(location=3) in vec3 aNrm;
layout(location=4) in vec4 aFace;
uniform mat4 uMV;
uniform float uK, uSign, uDepthMax, uHull;
uniform vec3 uHullC;
uniform vec2 uProj;
uniform vec4 uClip;
out vec3 vCol; out float vE; out float vDist; out float vClip;
out vec3 vLoc; out vec3 vNrm; out vec4 vFace; out vec3 vP;
float Sk(float d) { return uK < -0.5 ? sinh(d) : uK > 0.5 ? sin(d) : d; }
float Ck(float d) { return uK < -0.5 ? cosh(d) : uK > 0.5 ? cos(d) : 1.0; }
void main() {
  vec4 a = aPos;
  if (uHull > 0.0) {
    // outline hull: push the local point away from the model's centre, re-map through Fermi coords
    vec3 q = aLoc + normalize(aLoc - uHullC) * uHull;
    float r = length(q.xz), k = r < 1e-6 ? 1.0 : Sk(r) / r, cy = Ck(q.y);
    a = vec4(q.x * k * cy, Sk(q.y), q.z * k * cy, Ck(r) * cy);
  }
  vec4 p = uMV * a;
  vClip = dot(uClip, p);
  float r = length(p.xyz);
  float d = uK < -0.5 ? asinh(r) : uK > 0.5 ? atan(r, p.w) : r / p.w;
  vec3 dir = p.xyz;
  if (uSign < 0.0) { dir = -dir; d = 6.2831853 - d; }
  vDist = d; vCol = aColE.rgb; vE = aColE.a;
  vLoc = aLoc; vNrm = aNrm; vFace = aFace;
  vP = normalize(dir) * d;
  d += 2.5 * uHull; // the hull sits just behind the body it outlines
  float t = clamp(d / uDepthMax, 0.0, 1.0);
  float cw = -dir.z;
  gl_Position = vec4(dir.x * uProj.x, dir.y * uProj.y, (2.0 * t - 1.0) * cw, cw);
}`;

// Materials (uMat): 0 plain, 1 floor, 2 stone, 3 metal, 4 crate, 5 concrete,
// 6 hazard, 7 avatar, 8 outline hull. Patterns are in player units on vLoc /
// vFace, so they stick to the mesh; every line is widened by fwidth and noise
// fades to its mean once a cell gets under a couple of pixels.
const FS = `#version 300 es
precision highp float;
precision highp int;
in vec3 vCol; in float vE; in float vDist; in float vClip;
in vec3 vLoc; in vec3 vNrm; in vec4 vFace; in vec3 vP;
uniform vec3 uTint, uSky, uHemiUp, uHemiDn, uLight;
uniform float uFog, uLines, uGlow, uAlpha, uClipOn, uBoost, uPat, uInR, uTower;
uniform vec2 uTile; // floor: sides, circumradius (player units)
uniform int uMat, uWall;
out vec4 o;

float h21(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float vn(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(h21(i), h21(i + vec2(1, 0)), f.x), mix(h21(i + vec2(0, 1)), h21(i + vec2(1, 1)), f.x), f.y);
}
// value noise at frequency k, faded to its mean before it can shimmer
float nz(vec2 p, float k) { float fw = length(fwidth(p)) * k; return mix(vn(p * k), 0.5, smoothstep(0.3, 0.8, fw)); }
// 1 on the integer lines of x (half-width w, in cells), anti-aliased; fades to its coverage when dense
float seam(float x, float w) {
  float fw = max(fwidth(x), 1e-5), d = abs(fract(x + 0.5) - 0.5);
  return mix(1.0 - smoothstep(w - 0.7 * fw, w + 0.7 * fw, d), 2.0 * w, smoothstep(0.15, 0.45, fw));
}
// soft dot of radius r (player units) at distance d, faded out when sub-pixel
float dotAA(float d, float r) { float fw = max(fwidth(d), 1e-5); return (1.0 - smoothstep(r - fw, r + fw, d)) * (1.0 - smoothstep(0.4 * r, r, fw)); }
float lum(vec3 c) { return dot(c, vec3(0.3, 0.59, 0.11)); }

vec3 floorMat(vec3 c, vec3 P, inout float ao) {
  vec2 q = P.xz;
  c *= 0.92 + 0.15 * nz(q + 3.7, 1.6);                        // wear: broad light/dark blotches
  c *= 0.94 + 0.12 * nz(q, 26.0);                            // grain
  c *= 1.0 - 0.06 * smoothstep(0.62, 0.85, nz(q * vec2(1.0, 5.0) + 9.1, 4.0)); // scuffs
  // panels: wedge seams out to the corners and a ring half way out
  float s = max(max(seam(vFace.z, 0.006), seam(vFace.w, 0.006)) * smoothstep(0.25, 0.35, vE), seam(vE * 2.0 - 0.24, 0.015));
  c *= 1.0 - 0.14 * s;
  int k = int(vFace.x + 0.5);
  if (((uWall >> k) & 1) == 1) ao *= mix(0.5, 1.0, smoothstep(0.0, 0.3, vE * uInR));  // walls
  // corner pillars: this wedge's two corners, at the circumradius in the tile's log coords
  float a0 = (float(k) - 0.5) * 6.2831853 / uTile.x, a1 = a0 + 6.2831853 / uTile.x;
  float dc = min(length(q - uTile.y * vec2(cos(a0), sin(a0))), length(q - uTile.y * vec2(cos(a1), sin(a1))));
  ao *= mix(0.55, 1.0, smoothstep(0.035, 0.2, dc));
  if (uTower > 0.5) ao *= mix(0.45, 1.0, smoothstep(0.09, 0.42, length(q)));           // tower base
  return c;
}

vec3 stoneMat(vec3 c, vec2 uv) {
  float rows = uv.y / 0.105, row = floor(rows);
  float x = uv.x / 0.24 + 0.5 * mod(row, 2.0);
  c *= 0.84 + 0.22 * h21(vec2(floor(x), row));
  c *= 0.88 + 0.24 * nz(uv, 9.0) * (0.7 + 0.3 * nz(uv, 31.0));
  float m = max(seam(rows, 0.04), seam(x, 0.018) * (1.0 - seam(rows, 0.04)));
  return c * (1.0 - 0.42 * m);
}

vec3 metalMat(vec3 c, vec2 uv, vec2 sz) {
  float py = uv.y / 0.2;
  c *= 0.9 + 0.12 * nz(uv * vec2(1.0, 14.0), 8.0);             // brushed
  c *= mod(floor(py), 4.0) == 3.0 ? 0.78 : 1.0;                 // banding
  float s = max(seam(py, 0.03), seam(uv.x / 0.24 - 0.5, 0.012));
  // rivets a little inside each panel seam
  float ry = mod(uv.y, 0.2), rx = (fract(uv.x / 0.05) - 0.5) * 0.05;
  float rv = max(dotAA(length(vec2(rx, ry - 0.022)), 0.0065), dotAA(length(vec2(rx, ry - 0.178)), 0.0065));
  float e = min(min(uv.x, sz.x - uv.x), min(uv.y, sz.y - uv.y));
  float bevel = 1.0 - smoothstep(0.0, 0.012 + fwidth(e), e);
  return c * (1.0 - 0.4 * s) * (1.0 + 0.3 * rv) * (1.0 + 0.15 * bevel);
}

vec3 crateMat(vec3 c, vec2 uv, vec2 sz) {
  float pl = uv.y / 0.065, id = floor(pl);
  c *= 0.82 + 0.28 * h21(vec2(id, 7.0));
  c *= 0.85 + 0.3 * nz(vec2(uv.x * 1.5, uv.y * 30.0) + id * 3.1, 3.0);  // grain along the planks
  c *= 1.0 - 0.45 * seam(pl, 0.05);
  float e = min(min(uv.x, sz.x - uv.x), min(uv.y, sz.y - uv.y)), fw = fwidth(e);
  float frame = 1.0 - smoothstep(0.028 - fw, 0.028 + fw, e);
  float brace = 1.0 - smoothstep(0.018 - fw, 0.018 + fw, abs(uv.x / sz.x - uv.y / sz.y) * min(sz.x, sz.y));
  float f = max(frame, brace * step(0.06, min(sz.x, sz.y)));
  vec3 fc = c * 0.72 * (0.9 + 0.2 * nz(uv * vec2(18.0, 3.0), 2.0));
  c = mix(c, fc, f);
  c *= 1.0 - 0.5 * (1.0 - smoothstep(0.0, 0.004 + fw, abs(e - 0.028))) * step(0.06, min(sz.x, sz.y)); // frame shadow line
  vec2 cn = vec2(min(uv.x, sz.x - uv.x), min(uv.y, sz.y - uv.y));
  return c + 0.35 * dotAA(length(cn - 0.014), 0.005);                      // nails in the corners
}

vec3 concreteMat(vec3 c, vec2 uv) {
  c *= 0.86 + 0.18 * nz(uv, 2.5);
  c *= 0.93 + 0.14 * nz(uv + 4.2, 19.0);
  vec2 g = uv * 70.0, id = floor(g);
  float pore = h21(id) > 0.93 ? dotAA(length(fract(g) - 0.5) / 70.0, 0.0025) : 0.0;
  float s = max(seam(uv.y / 0.36, 0.01), seam(uv.x / 0.6, 0.006));
  vec2 t = vec2(fract(uv.x / 0.3) - 0.5, fract(uv.y / 0.36 + 0.5) - 0.5) * vec2(0.3, 0.36);
  float tie = dotAA(length(t), 0.008);
  return c * (1.0 - 0.35 * pore) * (1.0 - 0.3 * s) * (1.0 - 0.45 * tie);
}

vec3 hazardMat(vec3 c, vec2 uv) {
  vec3 y = min(c.r, min(c.g, c.b)) > 0.75 ? vec3(0.98, 0.74, 0.08) : c;
  float x = (uv.x + uv.y) / 0.1, fw = max(fwidth(x), 1e-5);
  float st = smoothstep(0.25 - fw, 0.25 + fw, abs(fract(x) - 0.5));
  st = mix(st, 0.5, smoothstep(0.3, 0.6, fw));
  c = mix(y, vec3(0.06, 0.055, 0.05), st);
  float wear = smoothstep(0.62, 0.8, nz(uv + 1.3, 7.0));
  return mix(c, vec3(0.45, 0.43, 0.4), 0.45 * wear) * (0.92 + 0.14 * nz(uv, 30.0));
}

vec3 light(vec3 n, float ao) {
  float up = 0.5 + 0.5 * n.y;
  vec3 hemi = mix(uHemiDn, uHemiUp, up);
  float key = max(dot(n, uLight), 0.0);
  return hemi * (0.5 + 0.22 * up) * ao + vec3(1.0, 0.95, 0.86) * key * 0.36 * mix(1.0, ao, 0.6);
}

void main() {
  if (uClipOn > 0.5 && vClip < 0.0) discard;
  float f = 1.0 - exp(-vDist * uFog);
  vec3 c = vCol * uTint;
  if (uMat == 8) { o = vec4(mix(uTint * uBoost, uSky, f * 0.3), uAlpha); return; }
  float lit = dot(vNrm, vNrm);
  vec3 n = lit > 0.25 ? normalize(vNrm) : vec3(0.0, 1.0, 0.0);
  vec3 P = vLoc * uPat;
  vec3 an = abs(n);
  bool face = vFace.z > 0.0 && uMat != 1;
  vec2 uv = face ? vFace.xy * uPat : an.y > max(an.x, an.z) ? P.xz : an.x > an.z ? P.zy : P.xy;
  vec2 sz = face ? vFace.zw * uPat : vec2(1e3);
  float ao = 1.0, fogk = 1.0 - 0.6 * uGlow;
  vec3 emit = vec3(0.0);
  if (uMat == 1) c = floorMat(c, P, ao);
  else if (uMat == 2) c = stoneMat(c, uv);
  else if (uMat == 3) c = metalMat(c, uv, sz);
  else if (uMat == 4) c = crateMat(c, uv, sz);
  else if (uMat == 5) c = concreteMat(c, uv);
  else if (uMat == 6) c = hazardMat(c, uv);
  else if (uMat == 7) {
    // a band round the torso and the visor glow in the player's colour
    float l = lum(vCol);
    float band = l > 0.5 ? (1.0 - smoothstep(0.012, 0.012 + fwidth(P.y), abs(P.y - 0.13))) : 0.0;
    float visor = l < 0.15 && P.y > 0.2 ? 1.0 : 0.0;
    emit = uTint * (1.7 * band + 1.3 * visor) * uBoost;
    c *= 0.7;
    fogk = 0.5;
  }
  if (uLines > 0.5) {
    float w = fwidth(vE);
    c *= mix(0.22, 1.0, smoothstep(0.018, 0.018 + 1.5 * w, vE));
    c *= mix(0.78, 1.0, smoothstep(0.0, 1.5 * w, abs(vE - 0.24) - 0.006));
  }
  if (uGlow > 0.5) c *= uBoost;
  else if (lit > 0.25) {
    if (uMat >= 2) ao *= mix(0.6, 1.0, smoothstep(0.0, 0.16, P.y));  // contact shadow on the floor
    c *= light(n, ao);
    // rim: grazing faces catch the horizon colour (players: their own colour)
    vec3 nc = normalize(cross(dFdx(vP), dFdy(vP)));
    float rim = pow(1.0 - abs(dot(nc, normalize(vP))), 3.0) * (1.0 - smoothstep(0.5, 0.9, abs(n.y)));
    c += uMat == 7 ? uTint * rim * 0.9 * uBoost : uSky * rim * 0.25;
  }
  c += emit;
  o = vec4(mix(c, uSky, f * fogk), uAlpha);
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

export const main = gl && program(VS, FS, ['uMV', 'uK', 'uSign', 'uDepthMax', 'uProj', 'uTint', 'uSky', 'uFog', 'uLines', 'uGlow', 'uAlpha', 'uClip', 'uClipOn',
  'uHull', 'uHullC', 'uHemiUp', 'uHemiDn', 'uLight', 'uBoost', 'uPat', 'uInR', 'uTile', 'uTower', 'uMat', 'uWall']);

export const MAT = { plain: 0, floor: 1, stone: 2, metal: 3, crate: 4, concrete: 5, hazard: 6, avatar: 7, outline: 8 };
const STRIDE = 18; // floats per vertex: pos 4, col 3, e 1, loc 3, nrm 3, face 4

export class Mesh {
  constructor(data) {
    this.n = data.length / STRIDE;
    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STATIC_DRAW);
    let off = 0;
    for (const [loc, size] of [[0, 4], [1, 4], [2, 3], [3, 3], [4, 4]]) {
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, STRIDE * 4, off);
      off += size * 4;
    }
    gl.bindVertexArray(null);
  }
}

const sub3 = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit3 = (a) => { const n = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / n, a[1] / n, a[2] / n]; };
const Z3 = [0, 0, 0], Z4 = [0, 0, 0, 0], UP = [0, 1, 0];

// Accumulates triangles for one Mesh. Two ways to make geometry:
//  geoTri  — a true geodesic triangle between 4D points
//  flatTri / box — modelled in local flat coords (player units), mapped
//                   through Fermi coordinates so verticals stay vertical
// Lighting is done in the shader from each vertex's local normal; push()
// without one (and flatTri with unlit) keeps the colour as is.
export class Builder {
  constructor(sp, scale = 1) { this.sp = sp; this.scale = scale; this.v = []; }
  // p: 4D point, c: colour, e: edge weight; l: local flat coords (curvature
  // units), n: local normal (zero = unlit), f: face coords (see the vertex layout)
  push(p, c, e, l = Z3, n = Z3, f = Z4) {
    this.v.push(p[0], p[1], p[2], p[3], c[0], c[1], c[2], e, l[0], l[1], l[2], n[0], n[1], n[2], f[0], f[1], f[2], f[3]);
  }

  // face(p, a, u, v) → aFace for each vertex (barycentrics a, u, v of A, B, C)
  geoTri(A, B, C, col, n, face = null) {
    const sp = this.sp;
    const P = (i, j) => {
      const u = i / n, v = j / n, a = 1 - u - v;
      return [sp.norm([0, 1, 2, 3].map((k) => A[k] * a + B[k] * u + C[k] * v)), a, u, v];
    };
    for (let i = 0; i < n; i++)
      for (let j = 0; j < n - i; j++) {
        const tri = [[i, j], [i + 1, j], [i, j + 1]];
        if (i + j < n - 1) tri.push([i + 1, j], [i + 1, j + 1], [i, j + 1]);
        for (const [x, y] of tri) {
          const [p, a, u, v] = P(x, y), l = sp.log(p);
          this.push(p, col, a, [l[0], sp.height(p), l[2]], UP, face ? face(p, a, u, v) : Z4);
        }
      }
  }

  // opts: unlit; face {o, u, v, w, h}: origin and unit axes of the face's
  // pattern coords in model units (box() fills it in)
  flatTri(a, b, c, col, center, n = 1, { unlit = false, face = null } = {}) {
    let nrm = unit3(cross(sub3(b, a), sub3(c, a)));
    const cen = [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3];
    if (dot3(nrm, sub3(cen, center)) < 0) nrm = nrm.map((x) => -x);
    if (unlit) nrm = Z3;
    const s = this.scale;
    const P = (i, j) => {
      const u = i / n, v = j / n;
      const m = [0, 1, 2].map((k) => a[k] + (b[k] - a[k]) * u + (c[k] - a[k]) * v);
      const q = m.map((x) => x * s);
      const d = face && sub3(m, face.o);
      return [this.sp.fermi(q[0], q[1], q[2]), q, face ? [dot3(d, face.u) * s, dot3(d, face.v) * s, face.w * s, face.h * s] : Z4];
    };
    for (let i = 0; i < n; i++)
      for (let j = 0; j < n - i; j++) {
        const tri = [[i, j], [i + 1, j], [i, j + 1]];
        if (i + j < n - 1) tri.push([i + 1, j], [i + 1, j + 1], [i, j + 1]);
        for (const [x, y] of tri) { const [p, q, f] = P(x, y); this.push(p, col, 1, q, nrm, f); }
      }
  }

  box(x0, x1, y0, y1, z0, z1, col, n = 1, opts = {}) {
    const C = (i, j, k) => [i ? x1 : x0, j ? y1 : y0, k ? z1 : z0];
    const cen = [(x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2];
    const faces = [
      [[0, 0, 0], [0, 1, 0], [0, 1, 1], [0, 0, 1]], [[1, 0, 0], [1, 1, 0], [1, 1, 1], [1, 0, 1]],
      [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]], [[0, 1, 0], [1, 1, 0], [1, 1, 1], [0, 1, 1]],
      [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]], [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]],
    ];
    for (const f of faces) {
      const [a, b, c, d] = f.map((ijk) => C(...ijk));
      // pattern axes: v runs up the side faces
      let e1 = sub3(b, a), e2 = sub3(d, a);
      if (Math.abs(e1[1]) > Math.abs(e2[1])) [e1, e2] = [e2, e1];
      const face = { o: a, u: unit3(e1), v: unit3(e2), w: Math.hypot(...e1), h: Math.hypot(...e2) };
      this.flatTri(a, b, c, col, cen, n, { ...opts, face });
      this.flatTri(a, c, d, col, cen, n, { ...opts, face });
    }
  }

  mesh() { return new Mesh(this.v); }
}

// ---- per-pass draw state

// skip: a portal whose film must not be drawn (the one being looked through)
// boost: emissive gain (> 1 with bloom, so glows rise over the bright-pass threshold)
export const R = { V: null, view: null, proj: [1, 1], clip: null, sign: 1, skip: null, boost: 1 };
const f32 = new Float32Array(16), MV = new Float64Array(16);
const NO_CLIP = [0, 0, 0, 0];
const LIGHT = unit3([0.45, 0.8, 0.35]);

// A × B into o (no allocation: draw() runs ~1000 times a frame)
export function mulTo(o, A, B) {
  for (let c = 0; c < 4; c++) {
    const b0 = B[c * 4], b1 = B[c * 4 + 1], b2 = B[c * 4 + 2], b3 = B[c * 4 + 3];
    for (let r = 0; r < 4; r++) o[c * 4 + r] = A[r] * b0 + A[4 + r] * b1 + A[8 + r] * b2 + A[12 + r] * b3;
  }
  return o;
}

// hemisphere light: white tinted towards the sky above and the ground below
const hemiCache = new Map();
function hemi(W) {
  if (!hemiCache.has(W)) {
    const tint = (c, k) => { const m = Math.max(...c) || 1; return c.map((x) => 1 - k + (k * x) / m); };
    hemiCache.set(W, [tint(W.sky, 0.22), tint(W.ground, 0.3).map((x) => x * 0.8)]);
  }
  return hemiCache.get(W);
}

// last values of per-draw uniforms (they persist in the program between passes)
const lastTint = new Float64Array([NaN, NaN, NaN]), tintF = new Float32Array(3);
const last = { lines: NaN, glow: NaN, mat: NaN, wall: NaN, tower: NaN, hull: 0 };

// Set up the main program for drawing world `view` from view matrix V.
export function beginPass(view, V, sign, clip = null) {
  const { U } = main, W = view.W, [hu, hd] = hemi(W);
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
  gl.uniform3fv(U.uHemiUp, hu);
  gl.uniform3fv(U.uHemiDn, hd);
  gl.uniform3fv(U.uLight, LIGHT);
  gl.uniform1f(U.uBoost, R.boost);
  gl.uniform1f(U.uPat, 1 / W.scale);
  gl.uniform1f(U.uInR, view.T ? view.T.h / W.scale : 1);
  gl.uniform2f(U.uTile, view.T ? view.T.p : 4, view.T ? view.T.r / W.scale : 1);
}

// draw() options, made once and reused: opts({cull: 1, mat: 'metal'}). A fixed
// shape whose number fields are tagged (they start out null). draw() is called
// from many sites with many option shapes, and reading a double-valued field
// through a megamorphic load allocates a box per read: with plain literals such
// as {cull: T.r} that was most of the per-frame garbage.
export class DrawOpts {
  constructor({ lines = 0, glow = 0, cull = 0, alpha = 1, mat = 'plain', ao = null, hull = 0, hullC = null } = {}) {
    this.lines = this.glow = this.cull = this.alpha = this.hull = null;
    this.lines = lines; this.glow = glow; this.cull = cull; this.alpha = alpha;
    this.mat = mat; this.ao = ao; this.hull = hull; this.hullC = hullC;
  }
}
export const opts = (o) => new DrawOpts(o);
const NO_OPTS = opts();

// Draw mesh with model isometry M. cull > 0 skips it when farther than the
// world's cull distance + cull (an object radius in curvature units).
// mat: a MAT name; ao: {wall, tower} for floor tiles (wall-edge mask, tower on the tile);
// hull: outline width (curvature units), pushed out from hullC (local coords).
export function draw(mesh, M, tint, { lines = 0, glow = 0, cull = 0, alpha = 1, mat = 'plain', ao = null, hull = 0, hullC = null } = NO_OPTS) {
  const { U } = main, view = R.view, K = view.W.K;
  mulTo(MV, R.V, M);
  if (cull && K <= 0) {
    const d = K < 0 ? Math.acosh(Math.max(1, MV[15])) : Math.sqrt(MV[12] * MV[12] + MV[13] * MV[13] + MV[14] * MV[14]) / MV[15];
    if (d > view.W.cull + cull) return;
  }
  f32.set(MV);
  gl.uniformMatrix4fv(U.uMV, false, f32);
  // (typed arrays, not uniform3f: passing doubles to the GL binding boxes them)
  if (lastTint[0] !== tint[0] || lastTint[1] !== tint[1] || lastTint[2] !== tint[2]) {
    lastTint[0] = tintF[0] = tint[0]; lastTint[1] = tintF[1] = tint[1]; lastTint[2] = tintF[2] = tint[2];
    gl.uniform3fv(U.uTint, tintF);
  }
  // (inline compares, not closures: this runs ~1000 times a frame)
  if (last.lines !== lines) { last.lines = lines; gl.uniform1f(U.uLines, lines); }
  if (last.glow !== glow) { last.glow = glow; gl.uniform1f(U.uGlow, glow); }
  const mi = MAT[mat] ?? 0;
  if (last.mat !== mi) { last.mat = mi; gl.uniform1i(U.uMat, mi); }
  if (ao) {
    const wl = ao.wall | 0, tw = ao.tower ? 1 : 0;
    if (last.wall !== wl) { last.wall = wl; gl.uniform1i(U.uWall, wl); }
    if (last.tower !== tw) { last.tower = tw; gl.uniform1f(U.uTower, tw); }
  }
  if (hull) { gl.uniform1f(U.uHull, hull); gl.uniform3fv(U.uHullC, hullC); }
  if (alpha !== 1) gl.uniform1f(U.uAlpha, alpha);
  gl.bindVertexArray(mesh.vao);
  gl.drawArrays(gl.TRIANGLES, 0, mesh.n);
  if (alpha !== 1) gl.uniform1f(U.uAlpha, 1);
  if (hull) gl.uniform1f(U.uHull, 0);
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
