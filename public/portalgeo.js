// Portal geometry shared by client and server (no DOM, no GL): crossing
// tests, carrying frames through an opening, and continuing hitscan rays into
// the destination world. A world view here is anything with {sp, W, L, T}
// (client WorldView, or the server's world records); worldOf(key) resolves
// destination keys and is set once per process with setWorldLookup.

import { mul, posInto, transfer } from './geom.js';
import { PORTAL } from './shared.js';

let worldOf = () => null;
export const setWorldLookup = (fn) => { worldOf = fn; };

const POST_X = PORTAL.w + 0.03, POST_R = 0.09;
const MAX_HOPS = 3;

export function destOf(p) {
  const v = worldOf(p.dest);
  return [v, v.L.portals[p.destSlot]];
}

const tanS = (sp, d) => sp.S(d) / sp.C(d);

// Is local point q (portal frame coords) inside the opening's rectangle?
function inOpening(v, q) {
  const sp = v.sp, sc = v.W.scale, h = sp.height(q);
  return q[3] > 0 && Math.abs(q[0] / q[3]) < tanS(sp, PORTAL.w * sc) && h > -0.01 * sc && h < PORTAL.h * sc;
}

// Did a point moving a → b (4-vectors in world v) pass through p's opening?
// Local w > 0 keeps spherical antipodes out; q0/q3 is tan(Fermi x) in the plane.
// Ending on the plane counts; starting on it doesn't, so an arrival exactly on
// the partner's plane can't bounce straight back.
const cA = [0, 0, 0, 0], cB = [0, 0, 0, 0], cP = [0, 0, 0, 0];
const side = (z) => (z > 1e-7 ? 1 : z < -1e-7 ? -1 : 0);
export function crossed(v, p, a, b) {
  const sp = v.sp;
  const qa = sp.applyInto(cA, p.Pinv, a), qb = sp.applyInto(cB, p.Pinv, b), sa = side(qa[2]);
  if (qa[3] <= 0 || qb[3] <= 0 || !sa || side(qb[2]) === sa) return false;
  return inOpening(v, qb);
}

// Carry frame M through portal p of world v.
export function carry(v, p, M) {
  const [dv, dp] = destOf(p);
  const k = dv.W.scale / v.W.scale;
  return { dest: p.dest, k, M: transfer(v.sp, p.Pinv, dv.sp, dp.P, M, k) };
}

// The player moved from point a to frame M: did they step through a portal?
export function hop(v, a, M) {
  for (const p of v.L.portals) {
    if (!crossed(v, p, a, posInto(cP, M))) continue;
    const h = carry(v, p, M);
    worldOf(h.dest).sp.planeFix(h.M);
    return h;
  }
  return null;
}

// Move bullet b (which was at point a) into the next world if it crossed an opening.
export function bulletHop(b, a) {
  const v = worldOf(b.w);
  for (const p of v.L.portals) {
    if (!crossed(v, p, a, posInto(cP, b.B))) continue;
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

// First portal opening the ray from frame B (along -z) passes through within
// (0, max]: {t, p} or null. In the portal frame the ray is q(t) = C(t)·o − S(t)·u
// (o, u: columns 3 and 2 of P⁻¹B), so the opening plane z = 0 is met where
// S/C = o₂/u₂ — t = r, atanh r or atan r (+ kπ on the sphere).
export function rayPortal(v, B, max) {
  const sp = v.sp;
  let best = null;
  for (const p of v.L.portals) {
    const Q = sp.apply(p.Pinv, [B[8], B[9], B[10], B[11]]), O = sp.apply(p.Pinv, [B[12], B[13], B[14], B[15]]);
    if (Math.abs(Q[2]) < 1e-12) continue;
    const r = O[2] / Q[2];
    const ts = sp.K === 0 ? [r] : sp.K < 0 ? (Math.abs(r) < 1 ? [Math.atanh(r)] : []) : [0, 1, 2].map((k) => Math.atan(r) + k * Math.PI);
    for (const t of ts) {
      if (!(t > 1e-6) || t > max || (best && t >= best.t)) continue;
      const c = sp.C(t), s = sp.S(t), q = [c * O[0] - s * Q[0], c * O[1] - s * Q[1], 0, c * O[3] - s * Q[3]];
      if (inOpening(v, q)) { best = { t, p }; break; }
    }
  }
  return best;
}

// Split a hitscan ray into per-world segments. stop(v, B, max) → how far it
// gets in world v before something (scenery, a body) stops it. range is in
// player units. Returns [{w, v, B, len}], the first segment starting at B.
// Each crossing carries the frame at the opening into the destination and the
// remaining length on (scaled, so player units are kept).
export function raySegments(v, B, range, stop, cap = () => Infinity) {
  const segs = [];
  let left = range;
  for (let i = 0; i <= MAX_HOPS && v && left > 1e-6; i++) {
    const sc = v.W.scale, max = Math.min(left * sc, cap(v));
    const len = stop(v, B, max), cross = i < MAX_HOPS && rayPortal(v, B, len);
    segs.push({ w: v.key, v, B, len: cross ? cross.t : len });
    if (!cross) break;
    left -= cross.t / sc;
    ({ v, B } = through(v, cross.p, B, cross.t));
  }
  return segs;
}

// The ray from B carried through portal p at distance t: {v, B} in the destination.
function through(v, p, B, t) {
  const h = carry(v, p, v.sp.renorm(mul(B, v.sp.trans(2, -t))));
  const dv = worldOf(h.dest);
  return { v: dv, B: dv.sp.renorm(h.M) };
}

// Server check of a claimed continuation: does the ray from B end (at len,
// within tol) in a portal opening? Then {v, B} where it carries on, else null.
export function portalEnd(v, B, len, tol) {
  const c = rayPortal(v, B, len + tol);
  return c && Math.abs(c.t - len) <= tol ? through(v, c.p, B, c.t) : null;
}

