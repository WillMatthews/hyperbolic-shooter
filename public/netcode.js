// Netcode shared by client and server: lean number rounding, geodesic
// interpolation of player frames, timeline sampling (client snapshot buffers
// and the server's lag-compensation history), the hitscan ray test, and the
// client's estimate of the server clock.

import { mulInto, pos, posInto } from './geom.js';

export const SNAP_HZ = 30;
export const INTERP_MIN = 100;  // ms behind the snapshot stream we render remotes
export const EXTRAP_MAX = 100;  // ms we extrapolate past the newest snapshot
export const JUMP = 1.2;        // player units between samples that counts as a teleport (respawn)

// ~6 significant digits; tiny entries collapse to 0 so JSON stays short
export const r6 = (x) => (Math.abs(x) >= 1 ? +x.toPrecision(6) : Math.round(x * 1e6) / 1e6);
export const lean = (m) => Array.from(m, r6);

// Geodesic blend of two floor frames: D = A⁻¹B = transl(v)·rot_y(θ), so
// A·transl(t v)·rot_y(tθ) walks the geodesic at constant speed while turning
// at a constant rate. t outside [0,1] extrapolates.
const lD = new Float64Array(16), lR = new Float64Array(16), lT = new Float64Array(16), lP = [0, 0, 0, 0], lv = [0, 0, 0], lw = [0, 0, 0];
export function lerpFrame(sp, A, B, t, out = new Float64Array(16)) {
  const D = mulInto(lD, sp.invInto(lT, A), B);
  const v = sp.logInto(lv, posInto(lP, D));
  const R = mulInto(lR, sp.invInto(lT, sp.translInto(lT, v)), D);
  const th = Math.atan2(R[2], R[0]);
  lw[0] = v[0] * t; lw[1] = v[1] * t; lw[2] = v[2] * t;
  mulInto(out, A, sp.translInto(lT, lw));
  return sp.planeFix(mulInto(out, out, sp.rotInto(lT, 0, 2, th * t)));
}

const state = (s, M = s.m) => ({ M, y: s.y, pitch: s.pitch, w: s.w, dead: s.dead, crouch: !!s.crouch });

// Can we blend between two samples, or is it a portal hop / respawn / gap?
function joined(A, B, geo) {
  if (A.w !== B.w || !A.m || !B.m || A.dead !== B.dead) return false;
  const g = geo(A.w);
  return g && g.sp.dist(pos(A.m), pos(B.m)) < JUMP * g.sc;
}

// State at time t from a ts-sorted buffer of {ts, m, y, pitch, w, dead}.
// geo(w) → {sp, sc}. Discontinuities snap at the later sample's time; past
// the end we extrapolate at most EXTRAP_MAX ms, then hold.
export function sample(buf, t, geo, maxEx = EXTRAP_MAX) {
  const n = buf.length;
  if (!n) return null;
  if (t <= buf[0].ts) return state(buf[0]);
  let a = n - 1;
  while (a > 0 && buf[a].ts > t) a--;
  const A = buf[a];
  if (a === n - 1) {
    const P = buf[n - 2];
    if (!P || !joined(P, A, geo) || A.ts <= P.ts) return state(A);
    const f = 1 + Math.min(t - A.ts, maxEx) / (A.ts - P.ts);
    const s = state(A, lerpFrame(geo(A.w).sp, P.m, A.m, f));
    s.y = A.y; s.extrap = true;
    return s;
  }
  const B = buf[a + 1];
  if (!joined(A, B, geo)) return state(A);
  const f = (t - A.ts) / (B.ts - A.ts);
  return { M: lerpFrame(geo(A.w).sp, A.m, B.m, f), y: A.y + (B.y - A.y) * f, pitch: (A.pitch ?? 0) + ((B.pitch ?? 0) - (A.pitch ?? 0)) * f, w: A.w, dead: A.dead, crouch: !!(f < 0.5 ? A : B).crouch };
}

// drop samples older than keep ms before t, but always leave two
export function trim(buf, t, keep = 1000) {
  let k = 0;
  while (k < buf.length - 2 && buf[k + 1].ts < t - keep) k++;
  if (k) buf.splice(0, k);
}

// Is point c within r of the hitscan ray leaving frame B along -z (length len)?
// In the ray frame q = B⁻¹c: hypot(q0,q1) is sinh/plain/sin of the
// perpendicular distance, and (q2, q3) locate its foot along the ray.
// Returns the distance along the ray, or -1.
export function rayHit(sp, B, len, c, r) {
  const q = sp.apply(sp.inv(B), c);
  let perp, along;
  if (sp.K === 0) { perp = Math.hypot(q[0], q[1]) / q[3]; along = -q[2] / q[3]; }
  else if (sp.K < 0) { perp = Math.asinh(Math.hypot(q[0], q[1])); along = Math.atanh(Math.max(-1, Math.min(1, -q[2] / q[3]))); }
  else { perp = Math.asin(Math.min(1, Math.hypot(q[0], q[1]))); along = (Math.atan2(-q[2], q[3]) + 2 * Math.PI) % (2 * Math.PI); }
  return perp < r && along > 0 && along < len ? along : -1;
}

// Client estimate of the server clock (ms). Ping/pong samples feed a min-RTT
// filter: the fastest recent round trip has the least queueing, so its
// midpoint gives the best offset; that target is then smoothed. Snapshots
// measure how late the stream arrives, which sets the adaptive render delay.
export function createClock(now = () => performance.now()) {
  let offset = null, target = 0, lat = 0, dev = 0, last = 0, gap = 1000 / SNAP_HZ;
  const pings = []; // recent {rtt, off}
  return {
    serverNow: () => now() + (offset ?? 0),
    synced: () => pings.length > 0,
    rtt: () => (pings.length ? Math.min(...pings.map((p) => p.rtt)) : 0),
    onPong(c, ts) {
      const t = now(), rtt = t - c;
      if (!(rtt >= 0) || !Number.isFinite(ts)) return;
      pings.push({ rtt, off: ts + rtt / 2 - t });
      if (pings.length > 12) pings.shift();
      target = pings.reduce((a, b) => (b.rtt < a.rtt ? b : a)).off;
      if (pings.length === 1 || offset === null || Math.abs(target - offset) > 250) offset = target;
    },
    onSnap(ts) {
      const t = now();
      if (offset === null) offset = ts - t;
      if (last) gap += (Math.min(250, t - last) - gap) * 0.05;
      last = t;
      const l = t + offset - ts; // one-way latency + queueing, by our clock
      lat += (l - lat) * 0.1;
      dev += (Math.abs(l - lat) - dev) * 0.1;
    },
    // ease toward the min-RTT target (call per frame) so time never jumps
    tick(dt) { if (offset !== null && pings.length) offset += (target - offset) * Math.min(1, dt * 2); },
    // how far behind serverNow to render: the stream's lateness, one
    // snapshot gap and a jitter margin, never under INTERP_MIN
    delay: () => Math.min(400, Math.max(INTERP_MIN, lat + gap + 2.5 * dev + 10)),
    renderTime() { return this.serverNow() - this.delay(); },
    get stats() { return { offset, lat, dev, gap, rtt: this.rtt() }; },
  };
}
