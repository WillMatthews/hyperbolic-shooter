// Transient weapon effects: soft camera-facing ribbons (tracers, rail cores and
// spirals, lightning) and billboards (sparks, puffs, smoke, flashes). Effects
// keep 4D world points; each pass takes them into camera space, builds the
// geometry there and draws it with a small shader that has per-vertex alpha.
//
// Offsetting a camera-space point q by s·w, with s ⟂ q.xyz a unit spatial
// vector, is exactly a tangent step in all three models: the offset point is
// C(w)·q + S(w)·(s, 0).

import { mul, mulInto } from './geom.js';
import { gl, program, main, R } from './render.js';
import { getWorld } from './world.js';

const TAU = 2 * Math.PI, NO_CLIP = [0, 0, 0, 0];

const VS = `#version 300 es
layout(location=0) in vec4 aPos;
layout(location=1) in vec4 aCol;
uniform float uK, uSign, uDepthMax;
uniform vec2 uProj;
uniform vec4 uClip;
out vec4 vCol; out float vDist; out float vClip;
void main() {
  vClip = dot(uClip, aPos);
  float r = length(aPos.xyz);
  float d = uK < -0.5 ? asinh(r) : uK > 0.5 ? atan(r, aPos.w) : r / aPos.w;
  vec3 dir = aPos.xyz;
  if (uSign < 0.0) { dir = -dir; d = 6.2831853 - d; }
  vDist = d; vCol = aCol;
  float t = clamp(d / uDepthMax, 0.0, 1.0);
  gl_Position = vec4(dir.x * uProj.x, dir.y * uProj.y, (2.0 * t - 1.0) * -dir.z, -dir.z);
}`;
const FS = `#version 300 es
precision highp float;
in vec4 vCol; in float vDist; in float vClip;
uniform vec3 uSky;
uniform float uFog, uAdd, uClipOn, uBoost;
out vec4 o;
void main() {
  if (uClipOn > 0.5 && vClip < 0.0) discard;
  float f = 1.0 - exp(-vDist * uFog);
  o = uAdd > 0.5 ? vec4(vCol.rgb * vCol.a * (1.0 - 0.7 * f) * uBoost, 1.0) : vec4(mix(vCol.rgb, uSky, f), vCol.a);
}`;

let prog = null;
// one buffer per batch, so a pass that reuses the batches needn't upload them again
function gpuBatch(B) {
  B.vao = gl.createVertexArray();
  gl.bindVertexArray(B.vao);
  B.vbo = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, B.vbo);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 32, 0);
  gl.enableVertexAttribArray(1);
  gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 32, 16);
  gl.bindVertexArray(null);
}
function setup() {
  prog = program(VS, FS, ['uK', 'uSign', 'uDepthMax', 'uProj', 'uClip', 'uSky', 'uFog', 'uAdd', 'uClipOn', 'uBoost']);
  gpuBatch(glowB);
  gpuBatch(smokeB);
}

// ---------------------------------------------------------------- geometry (camera space)

// Two vertex batches per pass: additive glow and alpha-blended smoke. Additive
// light vanishes against bright scenery (the euclidean floor is near white),
// so bright effects also lay a translucent coloured copy into the smoke batch.
class Batch {
  constructor() { this.a = new Float32Array(8 * 4096); this.n = 0; }
  v(p, c, a) {
    if (this.n * 8 + 8 > this.a.length) { const b = new Float32Array(this.a.length * 2); b.set(this.a); this.a = b; }
    this.a.set(p, this.n * 8);
    const o = this.n * 8 + 4;
    this.a[o] = c[0]; this.a[o + 1] = c[1]; this.a[o + 2] = c[2]; this.a[o + 3] = a;
    this.n++;
  }
  tri(p0, a0, p1, a1, p2, a2, c) { this.v(p0, c, a0); this.v(p1, c, a1); this.v(p2, c, a2); }
}
const glowB = new Batch(), smokeB = new Batch();

// Per-frame geometry is built in scratch (q per point, two rotating sets of
// edge points): Batch.v copies each vertex, so nothing here is kept.
function step(o, sp, q, s0, s1, s2, w) {
  const c = sp.C(w), k = sp.S(w);
  o[0] = q[0] * c + s0 * k; o[1] = q[1] * c + s1 * k; o[2] = q[2] * c + s2 * k; o[3] = q[3] * c;
  return o;
}

// Thin lines stay at least ~MIN_ANG wide on screen, like Quake's line beams.
// (capped: far off in hyperbolic space the needed width grows like e^d).
const MIN_ANG = 0.0025, O4 = [0, 0, 0, 1];
const widen = (sp, q, w) => Math.max(w, Math.min(0.5, MIN_ANG * Math.abs(sp.S(sp.dist(q, O4)))));

const qBuf = [];
const L = [[0, 0, 0, 0], [0, 0, 0, 0]], Rr = [[0, 0, 0, 0], [0, 0, 0, 0]];

// Soft ribbon through world points pts (the first n): bright along the middle,
// transparent at the edges. w: half-width (curvature units); col [r,g,b];
// alpha a number, or alpha(i) per point.
function ribbon(B, sp, pts, w, col, alpha, n = pts.length) {
  const V = R.V;
  while (qBuf.length < n) qBuf.push([0, 0, 0, 0]);
  for (let i = 0; i < n; i++) sp.applyInto(qBuf[i], V, pts[i]);
  const q = qBuf;
  let prev = -1, pAl = 0, pm = null;
  for (let i = 0; i < n; i++) {
    const a = q[Math.max(0, i - 1)], b = q[Math.min(n - 1, i + 1)], m = q[i];
    // s = unit(m × (b − a))
    const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
    let s0 = m[1] * dz - m[2] * dy, s1 = m[2] * dx - m[0] * dz, s2 = m[0] * dy - m[1] * dx;
    const sn = Math.sqrt(s0 * s0 + s1 * s1 + s2 * s2);
    if (!(sn > 1e-12)) { prev = -1; continue; }
    s0 /= sn; s1 /= sn; s2 /= sn;
    const ww = widen(sp, m, w), al = typeof alpha === 'function' ? alpha(i) : alpha;
    const k = i & 1, l = step(L[k], sp, m, s0, s1, s2, ww), r = step(Rr[k], sp, m, -s0, -s1, -s2, ww);
    if (prev >= 0) {
      const pl = L[k ^ 1], pr = Rr[k ^ 1];
      B.tri(pl, 0, pm, pAl, m, al, col);
      B.tri(pl, 0, m, al, l, 0, col);
      B.tri(pm, pAl, pr, 0, r, 0, col);
      B.tri(pm, pAl, r, 0, m, al, col);
    }
    prev = i; pAl = al; pm = m;
  }
}

// Soft round billboard (hexagon fan) at world point p, radius r.
const bq = [0, 0, 0, 0], bE = [[0, 0, 0, 0], [0, 0, 0, 0]];
function blob(B, sp, p, r, col, al, spin = 0) {
  const q = sp.applyInto(bq, R.V, p);
  // a = unit(q × up) or x; b = unit(q × a)
  let a0 = -q[2], a1 = 0, a2 = q[0];
  const an = Math.sqrt(a0 * a0 + a2 * a2);
  if (an > 1e-12) { a0 /= an; a2 /= an; } else { a0 = 1; a2 = 0; }
  let b0 = q[1] * a2 - q[2] * a1, b1 = q[2] * a0 - q[0] * a2, b2 = q[0] * a1 - q[1] * a0;
  const bn = Math.sqrt(b0 * b0 + b1 * b1 + b2 * b2);
  if (!(bn > 1e-12)) return;
  b0 /= bn; b1 /= bn; b2 /= bn;
  const rr = widen(sp, q, r);
  for (let k = 0; k <= 6; k++) {
    const t = spin + (TAU * k) / 6, c = Math.cos(t), s = Math.sin(t);
    const e = step(bE[k & 1], sp, q, a0 * c + b0 * s, a1 * c + b1 * s, a2 * c + b2 * s, rr);
    if (k) B.tri(q, al, bE[(k & 1) ^ 1], 0, e, 0, col);
  }
}

// ---------------------------------------------------------------- effects

let list = []; // {w, age, life, draw(e, f)} with f = age / life
const beams = new Map(); // shooter id → lightning {w, B, len, t, rgb}
const lp = [0, 0, 0, 0];
// B·trans_z(−t)·(x, y, 0, c) without building the translation: (x, y, −S(t)c, C(t)c)
const alongInto = (o, sp, B, t, x, y, c) => { lp[0] = x; lp[1] = y; lp[2] = -sp.S(t) * c; lp[3] = sp.C(t) * c; return sp.applyInto(o, B, lp); };
export const rayPointInto = (o, sp, B, t) => alongInto(o, sp, B, t, 0, 0, 1);
export const rayPoint = (sp, B, t) => rayPointInto([0, 0, 0, 0], sp, B, t);
const frameAt = (sp, p) => sp.transl(sp.log(p));
const randFrame = (sp, p) => mul(mul(frameAt(sp, p), sp.rot(0, 2, Math.random() * TAU)), sp.rot(1, 2, Math.random() * 3.2 - 1.6));
const pts4 = (n) => Array.from({ length: n }, () => [0, 0, 0, 0]);
const pathInto = (pts, sp, B, t0, t1, n) => { for (let i = 0; i <= n; i++) rayPointInto(pts[i], sp, B, t0 + ((t1 - t0) * i) / n); return pts; };
const path = (sp, B, t0, t1, n) => pathInto(pts4(n + 1), sp, B, t0, t1, n);
const fT = new Float64Array(16), fM = new Float64Array(16), fO = [0, 0, 0, 1], fF = [0, 0, 0, 0];
const TRACE_GLOW = (i) => 0.3 + 0.1 * i, TRACE_SMOKE = (i) => 0.2 + 0.1 * i, RAIL_CORE = [1, 1, 1], LG_CORE = [0.85, 0.95, 1];

function add(w, life, draw) { list.push({ w, age: 0, life, draw }); }

// n sparks flying out of p as short streaks
export function sparks(w, p, n, col, speed = 2.2, life = 0.28) {
  const sp = getWorld(w).sp, sc = getWorld(w).W.scale;
  for (let i = 0; i < n; i++) {
    const F = randFrame(sp, p), v = speed * sc * (0.5 + Math.random()), l = life * (0.6 + 0.8 * Math.random()), pts = pts4(2);
    add(w, l, (e, f) => {
      const d = v * f * l * (1 - 0.4 * f);
      rayPointInto(pts[0], sp, F, Math.max(0, d - 0.05 * sc));
      rayPointInto(pts[1], sp, F, d);
      ribbon(e.glow, sp, pts, 0.006 * sc, col, 1 - f);
      ribbon(e.smoke, sp, pts, 0.004 * sc, col, 0.8 * (1 - f));
    });
  }
}

// a glowing flash at p (muzzle flashes, impacts, blasts)
export function flash(w, p, r, col, life = 0.08) {
  const sp = getWorld(w).sp, sc = getWorld(w).W.scale, spin = Math.random() * TAU;
  add(w, life, (e, f) => {
    blob(e.glow, sp, p, r * sc * (0.7 + 0.5 * f), col, (1 - f) ** 1.5, spin);
    blob(e.smoke, sp, p, r * sc * (0.5 + 0.5 * f), col, 0.6 * (1 - f) ** 2, spin);
  });
}

// a smoke puff that swells, rises a little and fades (alpha-blended)
export function puff(w, p, r, col = [0.62, 0.6, 0.58], life = 0.7, al = 0.45) {
  const sp = getWorld(w).sp, sc = getWorld(w).W.scale, F = frameAt(sp, p), rise = (0.05 + 0.1 * Math.random()) * sc, spin = Math.random() * TAU;
  add(w, life, (e, f) => blob(e.smoke, sp, sp.applyInto(fF, mulInto(fM, F, sp.transInto(fT, 1, rise * f)), fO), r * sc * (0.5 + 1.2 * Math.sqrt(f)), col, al * (1 - f) * Math.min(1, f * 12), spin));
}

// Death: a flash and a puff of the player's colour, white-hot sparks, and a
// few small glowing gibs that arc under gravity (in the floor frame M, so
// "up" is the floor normal), skid to a stop and fade.
export function gibs(w, M, rgb, body, n = 7) {
  const v = getWorld(w), sp = v.sp, sc = v.W.scale, c = sp.apply(M, sp.fermi(0, body, 0));
  const hot = rgb.map((x) => 0.5 + 0.5 * x), dark = rgb.map((x) => x * 0.55);
  flash(w, c, 0.35, rgb, 0.3);
  flash(w, c, 0.16, [1, 1, 1], 0.12);
  sparks(w, c, 16, hot, 2.6, 0.4);
  for (let i = 0; i < 4; i++) puff(w, sp.apply(M, sp.fermi((Math.random() - 0.5) * 0.12 * sc, body + (Math.random() - 0.5) * 0.1 * sc, (Math.random() - 0.5) * 0.12 * sc)), 0.07, dark, 0.9, 0.5);
  const g = 4.85 * sc; // 800 qu/s²
  for (let i = 0; i < n; i++) {
    const a = Math.random() * TAU, h = (0.5 + Math.random()) * sc, vx = h * Math.cos(a), vz = h * Math.sin(a), vy = (1 + Math.random() * 1.2) * sc;
    const life = 0.9 + Math.random() * 0.5, r = (0.012 + Math.random() * 0.012) * sc, col = Math.random() < 0.5 ? rgb : dark;
    const pts = pts4(2), loc = [0, 0, 0, 0];
    const at = (o, t) => {
      const land = (2 * vy) / g, tt = Math.min(t, land), slide = Math.max(0, t - land); // after landing it skids a little
      const k = tt + 0.25 * slide * (1 - Math.min(1, slide * 2));
      return sp.applyInto(o, M, sp.fermiInto(loc, vx * k, Math.max(0.01 * sc, body * (1 - tt / land) + vy * tt - (g * tt * tt) / 2), vz * k));
    };
    add(w, life, (e, f) => {
      const t = f * life, al = f < 0.6 ? 1 : (1 - f) / 0.4;
      at(pts[0], Math.max(0, t - 0.05));
      const p = at(pts[1], t);
      ribbon(e.glow, sp, pts, r * 0.6, rgb, 0.5 * al);
      blob(e.smoke, sp, p, r, col, 0.9 * al);
      blob(e.glow, sp, p, r * 0.7, hot, 0.6 * al);
    });
  }
}

// MG tracer: a bright streak racing down the ray. Seen from the gun it is
// nearly end-on, so it is long and only its tail near the muzzle reads on screen.
export function tracer(w, B, len, col) {
  const sp = getWorld(w).sp, sc = getWorld(w).W.scale, v = 35 * sc, L = 2.2 * sc, pts = pts4(7);
  add(w, (len + L) / v, (e, f) => {
    const head = Math.min(len, f * (len + L)), tail = Math.max(0, head - L);
    if (head - tail < 1e-4) return;
    pathInto(pts, sp, B, tail, head, 6);
    ribbon(e.glow, sp, pts, 0.005 * sc, col, TRACE_GLOW);
    ribbon(e.smoke, sp, pts, 0.0035 * sc, col, TRACE_SMOKE);
  });
}

// faint full-length streak that vanishes almost at once (shotgun pellets)
export function streak(w, B, len, col, life = 0.07, al = 0.35) {
  const sp = getWorld(w).sp, sc = getWorld(w).W.scale, n = Math.max(2, Math.min(24, Math.ceil(len / (0.5 * sc))));
  const pts = path(sp, B, 0, len, n);
  add(w, life, (e, f) => { ribbon(e.glow, sp, pts, 0.003 * sc, col, al * (1 - f)); ribbon(e.smoke, sp, pts, 0.002 * sc, col, al * (1 - f)); });
}

// Q3 rail: a white-hot core plus a spiral of the shooter's colour round the
// geodesic, lingering and fading. The spiral is a helix in the ray's Fermi
// coordinates (frame transported along the geodesic), swelling as it fades.
export function rail(w, B, len, col) {
  const sp = getWorld(w).sp, sc = getWorld(w).W.scale, life = 0.6;
  const n = Math.max(2, Math.min(160, Math.ceil(len / (0.3 * sc))));
  const core = path(sp, B, 0, len, n);
  const ds = 0.02 * sc, m = Math.min(900, Math.ceil(len / ds)), twist = TAU / (0.18 * sc);
  const pts = pts4(m + 1);
  add(w, life, (e, f) => {
    const a = (1 - f) ** 1.3;
    ribbon(e.glow, sp, core, 0.007 * sc, RAIL_CORE, a);
    ribbon(e.glow, sp, core, 0.022 * sc, col, 0.5 * a);
    const r = (0.022 + 0.05 * f) * sc, s = sp.S(r), c = sp.C(r);
    for (let i = 0; i <= m; i++) alongInto(pts[i], sp, B, i * ds, s * Math.cos(i * ds * twist), s * Math.sin(i * ds * twist), c);
    ribbon(e.glow, sp, pts, 0.006 * sc, col, 0.9 * a);
    ribbon(e.smoke, sp, pts, 0.005 * sc, col, 0.7 * a);
    ribbon(e.smoke, sp, core, 0.004 * sc, col, 0.5 * a);
  });
}

// Lightning: one live beam per shooter, re-jittered every frame while it's held.
export function lightning(id, w, B, len, col, hold = 0.07) {
  const b = beams.get(id);
  if (b) { b.w = w; b.B = B; b.len = len; b.t = hold; b.col = col; }
  else beams.set(id, { w, B, len, t: hold, col, sparkT: 0, pts: [] });
}
export function lightningOff(id) { beams.delete(id); }

function drawBeam(e, sp, sc, b) {
  const seg = 0.11 * sc, n = Math.max(2, Math.ceil(b.len / seg)), pts = b.pts;
  while (pts.length < n + 1) pts.push([0, 0, 0, 0]);
  // jagged path: points along the ray pushed sideways in its Fermi frame
  for (let i = 0; i <= n; i++) {
    const t = (b.len * i) / n, j = i === 0 || i === n ? 0 : 0.025 * sc, a = Math.random() * TAU, r = j * Math.random();
    alongInto(pts[i], sp, b.B, t, sp.S(r) * Math.cos(a), sp.S(r) * Math.sin(a), sp.C(r));
  }
  ribbon(e.glow, sp, pts, 0.03 * sc, b.col, 0.35, n + 1);
  ribbon(e.smoke, sp, pts, 0.012 * sc, b.col, 0.5, n + 1);
  ribbon(e.glow, sp, pts, 0.008 * sc, LG_CORE, 1, n + 1);
  blob(e.glow, sp, pts[n], 0.06 * sc, b.col, 0.7, Math.random() * TAU);
}

export function updateFx(dt) {
  let k = 0;
  for (const x of list) { x.age += dt; if (x.age < x.life) list[k++] = x; }
  list.length = k;
  for (const [id, b] of beams) {
    b.t -= dt;
    if (b.t <= 0) { beams.delete(id); continue; }
    if ((b.sparkT -= dt) <= 0) {
      b.sparkT = 0.06;
      const sp = getWorld(b.w).sp;
      sparks(b.w, rayPoint(sp, b.B, b.len), 2, b.col, 1.6, 0.18);
    }
  }
}
export function clearFx() { list = []; beams.clear(); }

// Draw world v's effects; extra(e) may add per-pass items (e.blob, e.ribbon).
// Call at the end of a world pass, after beginPass. The geometry is built in
// camera space, so the spherical long-way pass (same view matrix) reuses the
// batches already uploaded for the short way instead of rebuilding them.
const built = { V: null, v: null };
// the per-pass handle effects draw through (sp: the pass's space)
const E = { glow: glowB, smoke: smokeB, sp: null, blob: (B, p, r, col, al, spin) => blob(B, E.sp, p, r, col, al, spin), ribbon: (B, pts, w, col, al) => ribbon(B, E.sp, pts, w, col, al) };
export function drawFx(v, extra) {
  if (!prog) setup();
  const sp = v.sp, sc = v.W.scale, reuse = built.V === R.V && built.v === v;
  if (!reuse) {
    glowB.n = smokeB.n = 0;
    E.sp = sp;
    for (const x of list) if (x.w === v.key) x.draw(E, x.age / x.life);
    for (const b of beams.values()) if (b.w === v.key) drawBeam(E, sp, sc, b);
    extra?.(E);
    built.V = R.V; built.v = v;
  }
  if (!glowB.n && !smokeB.n) return;
  const { U } = prog, W = v.W;
  gl.useProgram(prog.p);
  gl.uniform1f(U.uK, W.K);
  gl.uniform1f(U.uSign, R.sign);
  gl.uniform1f(U.uDepthMax, W.depthMax);
  gl.uniform2fv(U.uProj, R.proj);
  gl.uniform4fv(U.uClip, R.clip || NO_CLIP);
  gl.uniform1f(U.uClipOn, R.clip ? 1 : 0);
  gl.uniform3fv(U.uSky, W.sky);
  gl.uniform1f(U.uFog, W.fog);
  gl.uniform1f(U.uBoost, R.boost);
  gl.enable(gl.BLEND);
  gl.depthMask(false);
  for (const [B, add] of [[smokeB, 0], [glowB, 1]]) {
    if (!B.n) continue;
    gl.uniform1f(U.uAdd, add);
    if (add) gl.blendFunc(gl.ONE, gl.ONE);
    else gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.bindVertexArray(B.vao);
    if (!reuse) { gl.bindBuffer(gl.ARRAY_BUFFER, B.vbo); gl.bufferData(gl.ARRAY_BUFFER, B.a.subarray(0, B.n * 8), gl.STREAM_DRAW); }
    gl.drawArrays(gl.TRIANGLES, 0, B.n);
  }
  gl.depthMask(true);
  gl.disable(gl.BLEND);
  gl.bindVertexArray(null);
  gl.useProgram(main.p);
}
