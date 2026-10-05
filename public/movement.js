// Quake 3 style player movement (bg_pmove.c) on the floor of a constant-
// curvature space.
//
// Horizontal velocity (me.vx, me.vz) is a tangent vector in the player's local
// frame me.M, in curvature units/s. Each step moves the frame by the geodesic
// translation M·transl(v·dt), which parallel-transports the frame along that
// geodesic, so the local coordinates of a coasting velocity never change.
// Turning rotates the frame, so the velocity's local coordinates counter-rotate
// (sync): velocity belongs to the world, not the camera. Vertical motion is
// me.y / me.vy above the floor; the ground under the player is the floor or
// the highest prop top within a step (geom.js propSpan): crates, platforms,
// ramps, bridges. Walking off an edge falls; walking into a prop's side slides.
// me.ground says whether the player stood on something after the last step.
//
// Movement styles (me.style, client-side, the server trusts movement anyway;
// bots never set it, so they move vq3):
//   vq3  Quake 3 as shipped (the default)
//   cpm  CPMA-style air control: forward-only in the air turns the velocity
//        toward the view without losing speed; strafe-only air accel is
//        strong but capped at 30 qu/s wish speed; airaccel 2.5 against your
//        velocity; a fresh jump within 0.4 s of landing adds 100 qu/s (double jump).
// Both: crouch (cmd.crouch) lowers the eye and the hitbox and slows walking;
// landing crouched at speed starts a slide: SLIDE.time s of low friction.

import { ORIGIN, mul, mulInto, pos, posInto, walkable, propSpan, STEP_UP, PLAYER_TALL } from './geom.js';
import { QU, PAD, PLAYER, CROUCH } from './shared.js';
import { hop, blocked } from './portalgeo.js';

// Q3 cvars, in Quake units (× QU → player units, × world.scale → curvature units)
export const PM = { friction: 6, stopspeed: 100, accel: 10, airaccel: 1 };
export const CPM = { aircontrol: 150, airstop: 2.5, strafeaccel: 70, strafewish: 30, dbljump: 100, dblwindow: 0.4 };
export const SLIDE = { min: 300, time: 0.6, friction: 0.08 }; // min landing speed (qu/s), duration, friction factor
export const STYLES = ['vq3', 'cpm'];
const STEP = 0.04;   // max substep (player units): thinner than any pillar, so no tunnelling
const PROBE = 0.03;  // wall-normal probe radius (player units)
const BUMPS = 4;     // wall clips per frame (Q3 uses 4)
const SKIN = 0.002;  // stand-off from a wall after a clip (player units)
const DIRS = Array.from({ length: 16 }, (_, i) => [Math.cos((i * Math.PI) / 8), Math.sin((i * Math.PI) / 8)]);

// stepTo(.., o): into o (a probe), else a new frame
const sT = new Float64Array(16), sV = [0, 0, 0], fP = [0, 0, 0, 0], probe = new Float64Array(16);
function stepTo(sp, M, dx, dz, o = new Float64Array(16)) {
  sV[0] = dx; sV[1] = 0; sV[2] = dz;
  return sp.planeFix(mulInto(o, M, sp.translInto(sT, sV)));
}
const free = (view, M, y) => walkable(view.sp, view.T, posInto(fP, M), view.W.scale, y) && !blocked(view, fP);

// Re-express the velocity in the current frame. If the frame only turned since
// the last step (mouse, arrow keys), rotate the velocity the other way; if it
// jumped somewhere else (spawn, menu world change) the velocity is meaningless: drop it.
function sync(view, me) {
  const sp = view.sp, F = me.vf;
  if (!F || me.vw !== me.w || !Number.isFinite(me.vx)) me.vx = me.vz = 0;
  else {
    const R = mul(sp.inv(F), me.M);
    if (sp.dist(pos(R), ORIGIN) > 1e-4 * view.W.scale) me.vx = me.vz = 0;
    else {
      const v = sp.apply(sp.inv(R), [me.vx, 0, me.vz, 0]);
      me.vx = v[0]; me.vz = v[2];
    }
  }
  me.vf = me.M.slice();
  me.vw = me.w;
}

function friction(me, dt, u, f = 1) {
  const speed = Math.hypot(me.vx, me.vz);
  if (speed < u) { me.vx = me.vz = 0; return; }
  const drop = Math.max(speed, PM.stopspeed * u) * PM.friction * f * dt;
  const k = Math.max(0, speed - drop) / speed;
  me.vx *= k; me.vz *= k;
}

// PM_Accelerate: only the component along wishdir is capped at wishspeed, so
// accelerating at an angle to the current velocity adds speed (strafe-jumping).
function accelerate(me, wx, wz, wishspeed, accel, dt) {
  const add = wishspeed - (me.vx * wx + me.vz * wz);
  if (add <= 0) return;
  const a = Math.min(accel * dt * wishspeed, add);
  me.vx += a * wx; me.vz += a * wz;
}

// CPM_PM_Aircontrol: with forward only held, bend the velocity toward the wish
// direction, keeping its length (u: one qu/s in curvature units).
function airControl(me, wx, wz, dt, u) {
  const speed = Math.hypot(me.vx, me.vz);
  if (speed < 1e-9) return;
  const nx = me.vx / speed, nz = me.vz / speed, dot = nx * wx + nz * wz;
  if (dot <= 0) return;
  const k = 32 * CPM.aircontrol * dot * dot * dt * u;
  const ax = nx * speed + wx * k, az = nz * speed + wz * k, n = Math.hypot(ax, az);
  me.vx = (ax / n) * speed; me.vz = (az / n) * speed;
}

// Unit vector (local x, z) pointing away from scenery near frame M, or null if boxed in.
function wallNormal(view, M, y) {
  const sp = view.sp, r = PROBE * view.W.scale;
  let nx = 0, nz = 0, hits = 0;
  for (const [c, s] of DIRS)
    if (!free(view, stepTo(sp, M, c * r, s * r, probe), y)) { nx -= c; nz -= s; hits++; }
  const n = Math.hypot(nx, nz);
  if (hits === DIRS.length || n < 1e-6) return null;
  return [nx / n, nz / n];
}

// Move along the velocity for dt in substeps. On contact: advance to the wall
// (bisection), clip the velocity against the estimated wall normal and spend
// the remaining time sliding (PM_SlideMove, with a probed normal instead of a trace).
// A grounded player follows the ground each substep: up steps and ramps, down
// ramps, and off the edge of anything taller than a step.
const followS = { g: 0, ceil: Infinity, block: false };
function slide(view, me, dt) {
  const sp = view.sp, sc = view.W.scale;
  let left = dt, bumps = 0;
  const follow = () => {
    if (!me.ground) return;
    const g = propSpan(sp, view.T, posInto(fP, me.M), me.y, sc, undefined, followS).g;
    if (g >= me.y - STEP_UP * sc) me.y = g; else me.ground = false;
  };
  // already inside scenery (e.g. a portal exit overlapping a pillar): move freely to get out
  if (!free(view, me.M, me.y)) { me.M = stepTo(sp, me.M, me.vx * dt, me.vz * dt); follow(); return; }
  while (left > 1e-7) {
    const speed = Math.hypot(me.vx, me.vz);
    if (speed < 1e-9) return;
    const h = Math.min(left, (STEP * sc) / speed);
    const N = stepTo(sp, me.M, me.vx * h, me.vz * h);
    if (free(view, N, me.y)) { me.M = N; left -= h; follow(); continue; }
    let lo = 0, hi = 1;
    for (let i = 0; i < 6; i++) {
      const f = (lo + hi) / 2;
      if (free(view, stepTo(sp, me.M, me.vx * h * f, me.vz * h * f, probe), me.y)) lo = f; else hi = f;
    }
    if (lo > 0) { me.M = stepTo(sp, me.M, me.vx * h * lo, me.vz * h * lo); follow(); }
    left -= h * lo;
    const n = bumps++ < BUMPS && wallNormal(view, me.M, me.y);
    if (!n) { me.vx = me.vz = 0; return; }
    const into = me.vx * n[0] + me.vz * n[1];
    if (into < 0) { me.vx -= n[0] * into * 1.001; me.vz -= n[1] * into * 1.001; }
    // stand off the wall a hair so the slide isn't re-blocked by the contact itself
    const off = stepTo(sp, me.M, n[0] * SKIN * sc, n[1] * SKIN * sc);
    if (free(view, off, me.y)) me.M = off;
  }
}

// The jump pad under a grounded player, if any.
function padAt(view, me) {
  const sp = view.sp, here = pos(me.M), r = PAD.radius * view.W.scale;
  return (view.L.pads || []).find((p) => sp.dist(pos(p.M), here) < r);
}

// Eye height above the feet (curvature units), easing between standing and crouched.
export const eyeHeight = (view, me) => (me.eyeH ?? PLAYER.eye) * view.W.scale;

// One movement tick. cmd = {fwd, side, jump, crouch} (each -1..1 / bool) or null for no input.
// Returns {hop, pad, jump}: hop is portals.js hop()'s result (already applied to
// the velocity and height; the caller switches worlds to hop.dest / hop.M).
export function pmove(view, me, dt, cmd) {
  sync(view, me);
  const sp = view.sp, sc = view.W.scale, d = view.dim, u = QU * sc;
  const ev = { hop: null, pad: false, jump: false, slide: false, dbl: false };
  const cpm = me.style === 'cpm';
  const span = propSpan(sp, view.T, pos(me.M), me.y, sc);
  let ground = me.y <= span.g + 1e-6 && me.vy <= 0;
  if (ground) me.y = span.g;
  me.crouch = !!cmd?.crouch;
  me.eyeH = (me.eyeH ?? PLAYER.eye) + ((me.crouch ? CROUCH.eye : PLAYER.eye) - (me.eyeH ?? PLAYER.eye)) * Math.min(1, dt * 16);
  if (!me.crouch || !ground) me.slideT = 0;
  const fresh = !!cmd?.jump && !me.jumpHeld; // a new press, not a held auto-hop
  me.jumpHeld = !!cmd?.jump;

  const pad = ground && padAt(view, me);
  if (pad) {
    // trigger_push: set the velocity outright, the pad's forward carried into my frame
    const v = sp.apply(mul(sp.inv(me.M), pad.M), [pad.launch[0] * sc, 0, pad.launch[2] * sc, 0]);
    me.vx = v[0]; me.vz = v[2]; me.vy = pad.launch[1] * sc;
    ground = false; ev.pad = true;
  } else if (ground && cmd?.jump) {
    // auto-bunnyhop: holding jump re-jumps on the landing frame, skipping its friction
    me.vy = d.jump;
    // cpm double jump: pressed again soon after landing
    if (cpm && fresh && me.landT > 0 && me.landT <= CPM.dblwindow) { me.vy += CPM.dbljump * u; ev.dbl = true; }
    ground = false; ev.jump = true; me.slideT = 0;
  }

  let wx = cmd ? cmd.side : 0, wz = cmd ? -cmd.fwd : 0;
  const wl = Math.hypot(wx, wz);
  if (wl) { wx /= wl; wz /= wl; }
  if (ground) {
    // sliding: low friction and no acceleration, so the momentum carries
    if (me.slideT > 0) { me.slideT -= dt; friction(me, dt, u, SLIDE.friction); }
    else {
      friction(me, dt, u);
      if (wl) accelerate(me, wx, wz, d.speed * (me.crouch ? CROUCH.speed : 1), PM.accel, dt);
    }
  } else if (wl) {
    if (!cpm) accelerate(me, wx, wz, d.speed, PM.airaccel, dt);
    else {
      const side = cmd.side && !cmd.fwd, against = me.vx * wx + me.vz * wz < 0;
      accelerate(me, wx, wz, side ? Math.min(d.speed, CPM.strafewish * u) : d.speed, side ? CPM.strafeaccel : against ? CPM.airstop : PM.airaccel, dt);
      if (cmd.fwd && !cmd.side) airControl(me, wx, wz, dt, u);
    }
  }

  if (!ground) {
    // exact for constant gravity, so jump height is v²/2g at any frame rate
    const v0 = me.vy;
    me.vy -= d.grav * dt;
    me.y += ((v0 + me.vy) / 2) * dt;
    const head = (me.crouch ? CROUCH.top : PLAYER_TALL) * sc;
    if (me.vy > 0 && me.y + head > span.ceil) { me.y = Math.max(span.g, span.ceil - head); me.vy = 0; } // bonk
    if (me.y <= span.g) {
      me.y = span.g; me.vy = 0; ground = true; me.landT = 0;
      // landing crouched at speed: slide
      if (me.crouch && Math.hypot(me.vx, me.vz) >= SLIDE.min * u) { me.slideT = SLIDE.time; ev.slide = true; }
    }
  } else me.landT = (me.landT ?? 1) + dt;
  me.ground = ground && me.vy <= 0;

  const from = pos(me.M);
  slide(view, me, dt);
  const h = hop(view, from, me.M);
  if (h) {
    me.y *= h.k; me.vy *= h.k; me.vx *= h.k; me.vz *= h.k;
    me.vf = h.M.slice(); me.vw = h.dest;
    ev.hop = h;
  } else {
    me.vf = me.M.slice();
  }
  return ev;
}

// Push the player away from world point `from` with `strength` player units/s
// (rocket jumps): horizontal part into the local velocity, vertical into vy.
export function applyKnock(view, me, from, strength) {
  sync(view, me);
  const sp = view.sp, sc = view.W.scale;
  const C = mul(me.M, sp.trans(1, me.y + view.dim.body));
  const q = sp.log(sp.apply(sp.inv(C), from)), n = Math.hypot(q[0], q[1], q[2]);
  const k = (strength * sc) / Math.max(n, 1e-9), dir = n > 1e-9 ? q.map((x) => -x * k) : [0, strength * sc, 0];
  me.vx += dir[0]; me.vz += dir[2]; me.vy += dir[1];
}

// Horizontal speed in Quake units/s (for the speedometer and tests).
export const speedQu = (view, me) => Math.hypot(me.vx || 0, me.vz || 0) / (QU * view.W.scale);
