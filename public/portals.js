// Portals between worlds. A portal frame P has its opening in the plane
// local z = 0 (x ∈ ±PORTAL.w, y ∈ [0, PORTAL.h], player units). Walking
// through glues the source frame onto the destination frame (offsets scaled by
// the ratio of world scales, so player units are preserved): you come out on
// the far side of the destination portal, and looking through a portal shows
// what lies on the far side of its partner.

import { ORIGIN, mul, pos, transfer, fmtK } from './geom.js';
import { PORTAL } from './shared.js';
import { gl, program, beginPass, draw, R } from './render.js';
import { getWorld } from './world.js';

const WHITE = [1, 1, 1];
const POST_X = PORTAL.w + 0.03, POST_R = 0.09;
const css = (c) => `rgb(${c.map((x) => Math.round(x * 255)).join(',')})`;

// Fullscreen triangle at the far plane, for filling an opening with sky.
const FILL = gl && program(`#version 300 es
void main() { gl_Position = vec4(float((gl_VertexID & 1) * 4 - 1), float((gl_VertexID >> 1) * 4 - 1), 1.0, 1.0); }`,
`#version 300 es
precision mediump float;
uniform vec3 uCol;
out vec4 o;
void main() { o = vec4(uCol, 1.0); }`, ['uCol']);

export function destOf(p) {
  const v = getWorld(p.dest);
  return [v, v.L.portals[p.destSlot]];
}

const tanS = (sp, d) => sp.S(d) / sp.C(d);

// Did a point moving a → b (4-vectors in world v) pass through p's opening?
// Local w > 0 keeps spherical antipodes out; q0/q3 is tan(Fermi x) in the plane.
// Ending on the plane counts; starting on it doesn't, so an arrival exactly on
// the partner's plane can't bounce straight back.
function crossed(v, p, a, b) {
  const sp = v.sp, sc = v.W.scale;
  const qa = sp.apply(p.Pinv, a), qb = sp.apply(p.Pinv, b);
  const side = (z) => (z > 1e-7 ? 1 : z < -1e-7 ? -1 : 0), sa = side(qa[2]);
  if (qa[3] <= 0 || qb[3] <= 0 || !sa || side(qb[2]) === sa) return false;
  const h = sp.height(qb);
  return Math.abs(qb[0] / qb[3]) < tanS(sp, PORTAL.w * sc) && h > -0.01 * sc && h < PORTAL.h * sc;
}

// Carry frame M through portal p of world v.
function carry(v, p, M) {
  const [dv, dp] = destOf(p);
  const k = dv.W.scale / v.W.scale;
  return { dest: p.dest, k, M: transfer(v.sp, p.Pinv, dv.sp, dp.P, M, k) };
}

// The player moved from point a to frame M: did they step through a portal?
export function hop(v, a, M) {
  for (const p of v.L.portals) {
    if (!crossed(v, p, a, pos(M))) continue;
    const h = carry(v, p, M);
    getWorld(h.dest).sp.planeFix(h.M);
    return h;
  }
  return null;
}

// Move bullet b (which was at point a) into the next world if it crossed an opening.
export function bulletHop(b, a) {
  const v = getWorld(b.w);
  for (const p of v.L.portals) {
    if (!crossed(v, p, a, pos(b.B))) continue;
    const h = carry(v, p, b.B);
    b.w = h.dest; b.B = h.M;
    return true;
  }
  return false;
}

// Are the portal posts in the way of a player standing at floor point pt?
export function blocked(v, pt) {
  const sp = v.sp, sc = v.W.scale;
  for (const p of v.L.portals) {
    p.posts ||= [-1, 1].map((s) => sp.apply(p.P, sp.fermi(s * POST_X * sc, 0, 0)));
    for (const q of p.posts) if (sp.dist(q, pt) < POST_R * sc) return true;
  }
  return false;
}

const SAMPLES = [[-1, 0], [1, 0], [-1, 1], [1, 1], [0, 0.5]];

// After the current world is drawn: for each portal in view, stencil its
// opening, wipe it to the destination's sky at far depth, draw the
// destination world inside it (clipped to the far side of the partner
// portal), then put the opening's own depth back. No recursion.
// C is the camera frame, V = inv(C); renderWorld(v, V, sign, clip) draws a world.
export function renderPortals(v, C, V, renderWorld) {
  const sp = v.sp, sc = v.W.scale, m = v.meshes;
  for (const p of v.L.portals) {
    const PV = mul(V, p.P);
    const front = SAMPLES.some(([x, y]) => sp.apply(PV, sp.fermi(x * PORTAL.w * sc, y * PORTAL.h * sc, 0))[2] < 0.1 * sc);
    if (!front) continue;
    if (sp.dist(pos(PV), ORIGIN) > v.W.cull) {
      beginPass(v, V, 1);
      draw(m.opening, p.P, p.film, { glow: 1 });
      continue;
    }
    const [dv, dp] = destOf(p);

    gl.enable(gl.STENCIL_TEST);
    gl.stencilFunc(gl.ALWAYS, 1, 0xff);
    gl.stencilOp(gl.KEEP, gl.KEEP, gl.REPLACE);
    gl.colorMask(false, false, false, false);
    gl.depthMask(false);
    beginPass(v, V, 1);
    draw(m.opening, p.P, WHITE);

    gl.stencilFunc(gl.EQUAL, 1, 0xff);
    gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);
    gl.colorMask(true, true, true, true);
    gl.depthMask(true);
    gl.depthFunc(gl.ALWAYS);
    gl.useProgram(FILL.p);
    gl.uniform3fv(FILL.U.uCol, dv.W.sky);
    gl.bindVertexArray(null);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.depthFunc(gl.LESS);

    const C2 = transfer(sp, p.Pinv, dv.sp, dp.P, C, dv.W.scale / sc);
    // row 2 of (partner frame)⁻¹·camera' is the partner's local z in camera
    // coords; keep the side opposite the camera
    const Q = mul(dp.Pinv, C2), s = Q[14] > 0 ? -1 : 1;
    const clip = [Q[2] * s, Q[6] * s, Q[10] * s, Q[14] * s];
    R.skip = dp;
    for (const sign of dv.W.K > 0 ? [1, -1] : [1]) renderWorld(dv, dv.sp.inv(C2), sign, clip);
    R.skip = null;

    gl.colorMask(false, false, false, false);
    gl.depthFunc(gl.ALWAYS);
    beginPass(v, V, 1);
    draw(m.opening, p.P, WHITE);
    gl.depthFunc(gl.LESS);
    gl.colorMask(true, true, true, true);
    gl.clear(gl.STENCIL_BUFFER_BIT);
    gl.disable(gl.STENCIL_TEST);
  }
}

export const portalTitle = (W) => `${W.name.toUpperCase()} · K = ${fmtK(W)}`;

// Floating "→ Deep Hyperbolic  K −4" above each arch.
export function portalTags(v, V, tag) {
  const sp = v.sp, sc = v.W.scale;
  for (const p of v.L.portals) {
    const q = sp.apply(mul(V, p.P), sp.fermi(0, (PORTAL.h + 0.2) * sc, 0));
    if (sp.dist(q, ORIGIN) > Math.min(v.W.cull * 0.8, 5 * sc)) continue;
    const W = getWorld(p.dest).W;
    tag(q, `→ ${W.name}  K ${fmtK(W)}`, css(p.glow));
  }
}

// Short coloured segments on the minimap; toS maps a world point to map px.
export function minimapPortals(ctx, v, toS) {
  const sp = v.sp, sc = v.W.scale;
  ctx.lineWidth = 3;
  for (const p of v.L.portals) {
    ctx.strokeStyle = css(p.glow);
    ctx.beginPath();
    let prev = null;
    for (let i = -2; i <= 2; i++) {
      const s = toS(sp.apply(p.P, sp.fermi((i / 2) * PORTAL.w * sc, 0, 0)));
      if (s && prev) { ctx.moveTo(prev[0], prev[1]); ctx.lineTo(s[0], s[1]); }
      prev = s;
    }
    ctx.stroke();
  }
}

// Screen flash tinted with the new world's sky, and its name fading out.
export function announce(v) {
  const f = document.getElementById('pflash'), t = document.getElementById('ptitle');
  f.style.transition = t.style.transition = 'none';
  f.style.background = css(v.W.sky);
  f.style.opacity = 0.8;
  t.textContent = portalTitle(v.W);
  t.style.opacity = 1;
  void f.offsetWidth;
  f.style.transition = 'opacity 0.5s';
  t.style.transition = 'opacity 1.6s ease-in 1s';
  f.style.opacity = 0;
  t.style.opacity = 0;
}
