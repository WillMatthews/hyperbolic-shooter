// Weapons: switching, firing, rockets and splash, the rail lance, the
// first-person view model and the weapon bar. game.js hands us its live
// state through initWeapons(ctx); everything here reads it via G.
//
// Hits follow the game's trust model: victims test themselves, shooters test
// drones. Rockets are detonated by their shooter ('boom'); each client then
// works out its own splash. The lance is hitscan ('rail'); each victim tests
// its distance to the ray.

import { ident, mul, pos, solidAt, insideArena, WALL_H } from './geom.js';
import { WEAPONS, WEAPON_ORDER, DRONE } from './shared.js';
import { gl, Builder, beginPass, draw } from './render.js';
import { getWorld } from './world.js';
import { sfx, spatial } from './audio.js';

const WHITE = [1, 1, 1];
const IDENT = ident();
const TAU = 2 * Math.PI;
const hexRGB = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);

const SWITCH_T = 0.2;   // weapon raise time
const BEAM_LIFE = 0.4;
const BOOM_LIFE = 0.45;
const SELF_SPLASH = 0.5; // own rockets hurt half as much (rocket jumps)
const SEG = 0.25;        // lance tube segment length, player units

// per-weapon look: gun colour, accent, muzzle z (player units, -z is forward)
const LOOK = {
  rifle: { body: [0.36, 0.35, 0.42], acc: [1, 0.78, 0.3], tip: 0.18, fx: [1, 0.85, 0.45] },
  scatter: { body: [0.44, 0.32, 0.27], acc: [1, 0.45, 0.25], tip: 0.152, fx: [1, 0.55, 0.25] },
  rocket: { body: [0.32, 0.4, 0.3], acc: [1, 0.3, 0.2], tip: 0.177, fx: [1, 0.4, 0.15] },
  rail: { body: [0.26, 0.29, 0.38], acc: [0.35, 0.95, 1], tip: 0.245, fx: [0.5, 0.95, 1] },
};
// where the view model sits (camera space, player units) and its yaw toward the crosshair
const HOLD = { x: 0.078, y: -0.08, z: -0.2, yaw: -0.05 };
const GS = 0.55; // view models are modelled big and shrunk to this scale

let G = null;
let seq = 0, lastWep = 'scatter', kick = 0, flashT = 0, swapT = 0, wheelT = 0;
let bobPh = 0, walk = 0, swayX = 0, swayY = 0, lastPos = null, glowT = 0;
const cd = Object.fromEntries(WEAPON_ORDER.map((k) => [k, 0]));
let beams = []; // {w, frames, age, rgb}
let booms = []; // {w, M, age, rgb}

export function initWeapons(ctx) {
  G = ctx;
  const bar = document.getElementById('weapons');
  bar.innerHTML = WEAPON_ORDER.map((k) => `<div class="slot" data-k="${k}"><b>${WEAPONS[k].slot}</b> ${WEAPONS[k].name}<div class="cd"><i></i></div></div>`).join('');
  addEventListener('keydown', (e) => {
    if (!G.playing || e.repeat || document.activeElement?.tagName === 'INPUT') return;
    const n = /^Digit([1-9])$/.exec(e.code);
    if (n && WEAPON_ORDER[n[1] - 1]) selectWeapon(WEAPON_ORDER[n[1] - 1]);
    else if (e.code === 'KeyQ') selectWeapon(lastWep);
  });
  addEventListener('wheel', (e) => {
    const now = performance.now();
    if (!G.playing || !e.deltaY || now - wheelT < 120) return;
    wheelT = now;
    const n = WEAPON_ORDER.length, i = WEAPON_ORDER.indexOf(G.me.wep);
    selectWeapon(WEAPON_ORDER[(i + Math.sign(e.deltaY) + n) % n]);
  }, { passive: true });
  // the gun lags behind the mouse a little
  addEventListener('mousemove', (e) => {
    if (!G.playing || !document.pointerLockElement) return;
    swayX = Math.max(-1, Math.min(1, swayX + e.movementX * 0.012));
    swayY = Math.max(-1, Math.min(1, swayY + e.movementY * 0.012));
  });
}

// crosshair bloom: 1 just after firing, decaying to 0
export const recoil = () => kick;

export function selectWeapon(key) {
  const me = G.me;
  if (!me || !WEAPONS[key] || key === me.wep) return;
  lastWep = me.wep;
  me.wep = key;
  me.fireT = Math.max(cd[key], SWITCH_T);
  swapT = SWITCH_T;
  kick = 0;
  sfx('swap', 0.5);
}

// ---------------------------------------------------------------- firing

const myCenter = () => G.centerOf(G.view, G.me.M, G.me.y);
const rgbOf = (id) => (id === G.myId ? hexRGB(G.myColor) : G.remotes.get(id)?.rgb || WHITE);

function muzzle() {
  const sp = G.view.sp, sc = G.view.W.scale;
  return sp.renorm(mul(mul(mul(G.camera(), sp.trans(0, 0.05 * sc)), sp.trans(1, -0.045 * sc)), sp.trans(2, -0.12 * sc)));
}

export function fireWeapon() {
  const me = G.me, key = me.wep, wep = WEAPONS[key], v = G.view, sp = v.sp;
  if (cd[key] > 0) return;
  cd[key] = me.fireT = wep.cooldown;
  kick = 1;
  flashT = 0.07;
  const B = muzzle(), bid = `${G.myId}:${seq++}`;
  if (wep.hitscan) return fireLance(v, B, bid);
  // cone: pellet 0 on axis, the rest on a jittered ring (yaw/pitch offsets of the muzzle frame)
  const frames = [];
  for (let i = 0; i < wep.pellets; i++) {
    let yaw = (Math.random() - 0.5) * wep.spread, pitch = (Math.random() - 0.5) * wep.spread;
    if (i > 0) {
      const a = (TAU * (i - 1)) / (wep.pellets - 1) + Math.random() * 0.3, r = wep.spread * (0.7 + 0.3 * Math.random());
      yaw = r * Math.cos(a); pitch = r * Math.sin(a);
    }
    frames.push(sp.renorm(mul(mul(B, sp.rot(0, 2, yaw)), sp.rot(1, 2, pitch))));
  }
  const rgb = hexRGB(G.myColor);
  frames.forEach((F, i) => G.bullets.push({ w: me.w, B: F, age: 0, owner: G.myId, bid: `${bid}.${i}`, wep: key, rgb }));
  G.net({ t: 'shot', w: me.w, wep: key, frames: frames.map((F) => Array.from(F)), bid });
  sfx(key);
}

// ---------------------------------------------------------------- rockets

// Advance one rocket. Only its owner decides when it goes off.
export function stepRocket(b, dt) {
  const v = getWorld(b.w), sp = v.sp, sc = v.W.scale, wep = WEAPONS.rocket;
  const prev = pos(b.B);
  b.B = sp.renorm(mul(b.B, sp.trans(2, -wep.speed * sc * dt)));
  b.age += dt;
  const bp = pos(b.B), solid = solidAt(sp, v.T, bp, sc);
  if (b.owner !== G.myId) { if (solid) b.dead = true; return; }
  const near = (c, r) => sp.dist(bp, c) < r + 0.06 * sc;
  let at = solid ? prev : b.age >= wep.life ? bp : null;
  if (!at) for (const dr of G.worldDrones(b.w).values()) if (near(sp.lift(pos(dr.M), DRONE.height * sc), DRONE.radius * sc)) { at = bp; break; }
  if (!at) for (const r of G.remotes.values())
    if (r.M && r.w === b.w && !r.dead && near(G.centerOf(v, r.M, r.y), v.dim.hitR)) { at = bp; break; }
  if (!at && b.w === G.me.w && b.age > 0.4 && near(myCenter(), v.dim.hitR)) at = bp;
  if (!at) return;
  b.dead = true;
  const msg = { t: 'boom', w: b.w, p: Array.from(at), bid: b.bid, wep: 'rocket' };
  G.net(msg);
  onBoom({ ...msg, id: G.myId });
}

function onBoom(msg) {
  const v = getWorld(msg.w), sp = v.sp, sc = v.W.scale, p = sp.norm(msg.p), me = G.me;
  const R = WEAPONS.rocket.splash * sc, rgb = rgbOf(msg.id), mine = msg.id === G.myId;
  for (const b of G.bullets) if (b.bid === msg.bid) b.dead = true;
  const M = sp.transl(sp.log(p));
  booms.push({ w: msg.w, M, age: 0, rgb });
  for (let i = 0; i < 26; i++) {
    const S = mul(mul(M, sp.rot(0, 2, Math.random() * TAU)), sp.rot(1, 2, Math.random() * 3 - 1.5));
    G.sparks.push({ w: msg.w, B: S, age: 0, life: 0.3 + Math.random() * 0.3, v: (1 + Math.random() * 2) * sc, rgb: Math.random() < 0.5 ? rgb : [1, 0.6, 0.2] });
  }
  if (msg.w !== me.w) return;
  const c = myCenter(), d = sp.dist(p, c);
  const { vol, pan } = spatial(sp.apply(sp.inv(G.camera()), p), d / sc, 0.4);
  sfx('boom', Math.min(1, vol * 1.4), pan);
  if (d < R && !me.dead) {
    const f = 1 - d / R;
    G.takeHit({ t: 'hit', by: msg.id, wep: 'rocket', dmg: Math.round(WEAPONS.rocket.dmg * f * (mine ? SELF_SPLASH : 1)), bid: `${msg.bid}:${G.myId}` }, p, 0.3 + 0.5 * f);
    if (mine) me.vy = Math.max(0, me.vy) + 2.4 * v.dim.jump * f;
  }
  if (mine)
    for (const [id, dr] of G.worldDrones(msg.w)) {
      const dd = sp.dist(p, sp.lift(pos(dr.M), DRONE.height * sc));
      if (dd >= R + DRONE.radius * sc) continue;
      G.hitMark();
      G.net({ t: 'npc', kind: 'drone', id, w: msg.w, wep: 'rocket', dmg: Math.round(WEAPONS.rocket.dmg * Math.min(1, 1 - (dd - DRONE.radius * sc) / R)), bid: `${msg.bid}:d${id}` });
    }
  // bots live on the server and can't take splash themselves: their victims' shooter reports it
  if (mine)
    for (const [id, r] of G.remotes) {
      if (!r.bot || r.dead || !r.M || r.w !== msg.w) continue;
      const dd = sp.dist(p, G.centerOf(v, r.M, r.y));
      if (dd >= R) continue;
      G.hitMark();
      G.net({ t: 'npc', kind: 'bot', id, w: msg.w, wep: 'rocket', dmg: Math.round(WEAPONS.rocket.dmg * (1 - dd / R)), bid: `${msg.bid}:b${id}` });
    }
}

// ---------------------------------------------------------------- lance

const rayPoint = (sp, B, t) => sp.apply(B, [0, 0, -sp.S(t), sp.C(t)]);

// Max lance length in curvature units: range, stopped by the floor (K<=0) and
// arena walls; in spherical space just short of a full lap so it misses its owner.
function lanceRange(W) {
  const r = WEAPONS.rail.range * W.scale;
  return W.K > 0 ? Math.min(r, TAU - 0.35 * W.scale) : r;
}
function lanceLength(v, B) {
  const sp = v.sp, sc = v.W.scale, len = lanceRange(v.W);
  if (v.W.K > 0) return len;
  for (let t = 0.03 * sc; t < len; t += 0.03 * sc) {
    const p = rayPoint(sp, B, t), h = sp.height(p);
    if (h < 0 || (h < WALL_H * sc && !insideArena(sp, v.T, sp.foot(p)))) return t;
  }
  return len;
}

// Is point c within r of the ray from frame B (length len)? In the ray's frame
// q = inv(B)·c the ray is the -z axis: sqrt(q0²+q1²) is sinh/sin/plain of the
// perpendicular distance and (q2, q3) locates the foot along the ray.
function onRay(sp, B, len, c, r) {
  const q = sp.apply(sp.inv(B), c);
  let perp, along;
  if (sp.K === 0) { perp = Math.hypot(q[0], q[1]) / q[3]; along = -q[2] / q[3]; }
  else if (sp.K < 0) { perp = Math.asinh(Math.hypot(q[0], q[1])); along = Math.atanh(-q[2] / q[3]); }
  else { perp = Math.asin(Math.min(1, Math.hypot(q[0], q[1]))); along = (Math.atan2(-q[2], q[3]) + TAU) % TAU; }
  return perp < r && along > 0 && along < len;
}

function fireLance(v, B, bid) {
  const len = lanceLength(v, B);
  G.net({ t: 'rail', w: v.key, b: Array.from(B), len, bid });
  onRail({ id: G.myId, w: v.key, b: B, len, bid });
}

function onRail(msg) {
  const v = getWorld(msg.w), sp = v.sp, sc = v.W.scale, me = G.me;
  const B = Float64Array.from(msg.b), len = Math.max(0, Math.min(+msg.len || 0, lanceRange(v.W)));
  const n = Math.ceil(len / (SEG * sc)), frames = [];
  for (let k = 0; k < n; k++) frames.push(mul(B, sp.trans(2, -k * SEG * sc)));
  beams.push({ w: msg.w, frames, age: 0, rgb: rgbOf(msg.id) });
  if (msg.w === me.w) {
    const { vol, pan } = spatial(sp.apply(sp.inv(G.camera()), pos(B)), sp.dist(pos(B), pos(me.M)) / sc);
    sfx('rail', vol, pan);
  }
  if (msg.id === G.myId) {
    for (const [id, dr] of G.worldDrones(msg.w))
      if (onRay(sp, B, len, sp.lift(pos(dr.M), DRONE.height * sc), DRONE.radius * sc)) {
        G.hitMark();
        G.net({ t: 'npc', kind: 'drone', id, w: msg.w, wep: 'rail', dmg: WEAPONS.rail.dmg, bid: `${msg.bid}:d${id}` });
        G.explode(msg.w, dr.M, [0.6, 0.95, 1], 8);
      }
    for (const [id, r] of G.remotes)
      if (r.bot && !r.dead && r.M && r.w === msg.w && onRay(sp, B, len, G.centerOf(v, r.M, r.y), v.dim.hitR)) {
        G.hitMark();
        G.net({ t: 'npc', kind: 'bot', id, w: msg.w, wep: 'rail', dmg: WEAPONS.rail.dmg, bid: `${msg.bid}:b${id}` });
      }
  } else if (msg.w === me.w && onRay(sp, B, len, myCenter(), v.dim.hitR)) {
    G.takeHit({ t: 'hit', by: msg.id, wep: 'rail', dmg: WEAPONS.rail.dmg, bid: `${msg.bid}:${G.myId}` }, pos(B), 0.8);
  }
}

export function onWeaponMsg(msg) {
  if (msg.t === 'boom') onBoom(msg);
  else if (msg.t === 'rail') onRail(msg);
}

export function updateWeapons(dt) {
  for (const k of WEAPON_ORDER) cd[k] = Math.max(0, cd[k] - dt);
  kick = Math.max(0, kick - dt * 5);
  flashT -= dt;
  glowT += dt;
  // walk bob: how fast the feet are moving along the floor (ignores portal jumps)
  const me = G.me, sc = G.view.W.scale, p = pos(me.M);
  const speed = lastPos && lastPos.w === me.w && dt > 0 ? G.view.sp.dist(lastPos.p, p) / sc / dt : 0;
  lastPos = { w: me.w, p };
  const moving = speed > 0.3 && speed < 5 && me.y === 0 && !me.dead ? 1 : 0;
  walk += (moving - walk) * Math.min(1, dt * 8);
  bobPh += dt * 9.5 * walk;
  const k = Math.exp(-dt * 7);
  swayX *= k; swayY *= k;
  swapT = Math.max(0, swapT - dt);
  for (const b of beams) b.age += dt;
  for (const b of booms) b.age += dt;
  beams = beams.filter((b) => b.age < BEAM_LIFE);
  booms = booms.filter((b) => b.age < BOOM_LIFE);
}

// ---------------------------------------------------------------- meshes

const meshCache = new Map();
function fxMeshes(v) {
  if (meshCache.has(v.key)) return meshCache.get(v.key);
  const sp = v.sp, sc = v.W.scale;

  // tube segment along -z, radius rr, length SEG (lance beams)
  const tube = (rr) => {
    const b = new Builder(sp), sides = 6, rings = 3, L = SEG * sc, sr = sp.S(rr), cr = sp.C(rr);
    const P = (i, j) => { const a = (TAU * i) / sides, t = (L * j) / rings; return [sr * Math.cos(a), sr * Math.sin(a), -sp.S(t) * cr, sp.C(t) * cr]; };
    for (let i = 0; i < sides; i++)
      for (let j = 0; j < rings; j++)
        for (const [a, c] of [[i, j], [i + 1, j], [i + 1, j + 1], [i, j], [i + 1, j + 1], [i, j + 1]]) b.push(P(a, c), WHITE, 1);
    return b.mesh();
  };
  // geodesic sphere of radius r about the origin (explosion shells)
  const sphere = (r) => {
    const b = new Builder(sp), nu = 16, nv = 9, s = sp.S(r), c = sp.C(r);
    const P = (i, j) => { const th = (TAU * i) / nu, ph = (Math.PI * j) / nv; return [s * Math.sin(ph) * Math.cos(th), s * Math.cos(ph), s * Math.sin(ph) * Math.sin(th), c]; };
    for (let i = 0; i < nu; i++)
      for (let j = 0; j < nv; j++)
        for (const [a, cc] of [[i, j], [i + 1, j], [i + 1, j + 1], [i, j], [i + 1, j + 1], [i, j + 1]]) b.push(P(a, cc), WHITE, 1);
    return b.mesh();
  };
  const R = WEAPONS.rocket.splash * sc;

  const rocket = new Builder(sp, sc);
  rocket.box(-0.028, 0.028, -0.028, 0.028, -0.07, 0.07, WHITE, 1, { unlit: true });
  const flash = new Builder(sp, sc);
  flash.box(-0.016, 0.016, -0.016, 0.016, -0.03, 0.005, WHITE, 1, { unlit: true });

  // view models, modelled around the grip (origin); muzzle at z = -LOOK.tip.
  // Two meshes per gun: the lit body and its unlit glowing accents.
  const gun = (k) => {
    const g = new Builder(sp, sc * GS), e = new Builder(sp, sc * GS), { body, acc } = LOOK[k];
    const dark = body.map((x) => x * 0.55), mid = body.map((x) => x * 0.8);
    const box = (b, x0, x1, y0, y1, z0, z1, col) => b.box(x0, x1, y0, y1, z0, z1, col, 1, b === e ? { unlit: true } : undefined);
    // octagonal cylinder along z
    const cyl = (b, cx, cy, r, z0, z1, col, n = 8) => {
      const P = (i, z) => [cx + r * Math.cos((TAU * (i + 0.5)) / n), cy + r * Math.sin((TAU * (i + 0.5)) / n), z];
      const cen = [cx, cy, (z0 + z1) / 2], opts = b === e ? { unlit: true } : undefined;
      for (let i = 0; i < n; i++) {
        b.flatTri(P(i, z0), P(i + 1, z0), P(i + 1, z1), col, cen, 1, opts);
        b.flatTri(P(i, z0), P(i + 1, z1), P(i, z1), col, cen, 1, opts);
        b.flatTri([cx, cy, z0], P(i, z0), P(i + 1, z0), col, cen, 1, opts);
        b.flatTri([cx, cy, z1], P(i, z1), P(i + 1, z1), col, cen, 1, opts);
      }
    };
    if (k === 'rifle') {
      box(g, -0.014, 0.014, -0.012, 0.016, -0.07, 0.045, body);           // receiver
      box(g, -0.006, 0.006, 0.016, 0.021, -0.065, 0.03, dark);            // top rail
      box(g, -0.004, 0.004, 0.021, 0.031, -0.02, -0.006, dark);           // rear sight
      box(e, -0.0015, 0.0015, 0.026, 0.029, -0.0065, -0.004, acc);
      cyl(g, 0, 0.004, 0.011, -0.135, -0.07, mid);                         // handguard
      for (const x of [-0.0112, 0.0112]) box(e, x - 0.0008, x + 0.0008, 0.001, 0.007, -0.128, -0.078, acc);
      cyl(g, 0, 0.004, 0.0045, -0.172, -0.135, dark, 6);                   // barrel
      cyl(e, 0, 0.004, 0.0068, -0.18, -0.172, acc);                        // muzzle ring
      box(g, -0.008, 0.008, -0.052, -0.012, -0.05, -0.028, dark);         // magazine
      box(g, -0.0085, 0.0085, -0.056, -0.012, 0.006, 0.03, dark);         // grip
      box(g, -0.009, 0.009, -0.022, 0.01, 0.045, 0.06, mid);              // stock
      box(e, -0.0144, 0.0144, 0.004, 0.006, -0.06, 0.032, acc);           // side strip
    } else if (k === 'scatter') {
      box(g, -0.022, 0.022, -0.016, 0.015, -0.055, 0.04, body);           // breech
      for (const x of [-0.0095, 0.0095]) {
        cyl(g, x, 0.005, 0.0085, -0.148, -0.055, dark);                    // barrels
        cyl(e, x, 0.005, 0.0098, -0.152, -0.144, acc);                     // muzzle bands
      }
      box(g, -0.018, 0.018, -0.018, -0.004, -0.13, -0.07, mid);           // pump
      for (let i = 0; i < 4; i++) box(g, -0.0185, 0.0185, -0.0165, -0.0145, -0.124 + i * 0.014, -0.118 + i * 0.014, dark);
      for (let i = 0; i < 3; i++) box(e, -0.0265, -0.022, -0.009, 0.005, -0.04 + i * 0.017, -0.03 + i * 0.017, acc); // shells
      box(e, -0.004, 0.004, 0.015, 0.018, -0.05, 0.03, acc);              // top rib
      box(g, -0.009, 0.009, -0.062, -0.016, 0.008, 0.034, dark);          // grip
      box(g, -0.012, 0.012, -0.026, 0.008, 0.04, 0.055, mid);             // stock stub
    } else if (k === 'rocket') {
      cyl(g, 0, 0.008, 0.021, -0.155, 0.03, body, 10);                    // tube
      cyl(g, 0, 0.008, 0.027, -0.172, -0.152, dark, 10);                   // flared mouth
      cyl(e, 0, 0.008, 0.016, -0.1745, -0.17, acc, 10);                    // warhead glow
      cyl(e, 0, 0.008, 0.0222, -0.065, -0.058, acc, 10);                   // bands
      cyl(e, 0, 0.008, 0.0222, -0.012, -0.005, acc, 10);
      cyl(g, 0, 0.008, 0.025, 0.03, 0.04, dark, 10);                     // exhaust ring
      box(g, -0.0075, 0.0075, -0.072, -0.018, -0.008, 0.016, dark);       // grip
      box(g, -0.007, 0.007, -0.06, -0.018, -0.1, -0.082, dark);           // fore grip
      box(g, -0.006, 0.006, 0.028, 0.041, -0.075, -0.025, dark);          // scope
      box(e, -0.004, 0.004, 0.03, 0.039, -0.0765, -0.074, acc);
    } else {
      box(g, -0.012, 0.012, -0.016, 0.012, -0.06, 0.045, body);           // body
      box(g, -0.005, 0.005, 0.012, 0.02, -0.07, 0.04, dark);              // spine
      box(g, -0.002, 0.002, 0.009, 0.013, -0.21, -0.07, dark);            // rail over the coils
      cyl(e, 0, -0.002, 0.0078, -0.235, -0.06, acc, 6);                    // charged core
      for (let z = -0.205; z < -0.07; z += 0.03) cyl(g, 0, -0.002, 0.011, z, z + 0.006, mid);  // coils
      for (const x of [-0.009, 0.009]) box(g, x - 0.0025, x + 0.0025, -0.006, 0.003, -0.25, -0.205, dark); // prongs
      box(e, -0.0175, -0.012, -0.01, 0.006, -0.035, 0.03, acc);           // energy cell
      box(g, -0.0075, 0.0075, -0.056, -0.016, 0.015, 0.04, dark);         // grip
    }
    return { body: g.mesh(), glow: e.mesh() };
  };

  const m = {
    core: tube(0.005 * sc), halo: tube(0.014 * sc),
    shells: [0.2, 0.4, 0.6, 0.8, 1].map((f) => sphere(f * R)),
    rocket: rocket.mesh(), flash: flash.mesh(),
    guns: Object.fromEntries(WEAPON_ORDER.map((k) => [k, gun(k)])),
  };
  meshCache.set(v.key, m);
  return m;
}

// ---------------------------------------------------------------- drawing

// Transparent weapon effects in world v (call at the end of a world pass).
export function drawWeaponFx(v) {
  const m = fxMeshes(v), sc = v.W.scale;
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  gl.depthMask(false);
  for (const b of G.bullets) if (b.w === v.key && b.wep === 'rocket') draw(m.rocket, b.B, [1, 0.55, 0.2], { glow: 1, alpha: 0.6 });
  for (const b of beams) {
    if (b.w !== v.key) continue;
    const a = 1 - b.age / BEAM_LIFE;
    for (const [i, F] of b.frames.entries()) {
      if (i) draw(m.halo, F, b.rgb, { glow: 1, alpha: 0.35 * a, cull: SEG * sc });
      draw(m.core, F, WHITE, { glow: 1, alpha: a, cull: SEG * sc });
    }
  }
  for (const b of booms) {
    if (b.w !== v.key) continue;
    const f = b.age / BOOM_LIFE, shell = m.shells[Math.min(m.shells.length - 1, Math.floor(f * 1.6 * m.shells.length))];
    draw(shell, b.M, [1, 0.6, 0.25], { glow: 1, alpha: 0.55 * (1 - f) });
    draw(m.shells[0], b.M, [1, 0.95, 0.7], { glow: 1, alpha: Math.max(0, 1 - 3 * f) });
  }
  gl.depthMask(true);
  gl.disable(gl.BLEND);
}

// First-person gun (camera space, over a cleared depth buffer) and the weapon bar.
export function drawWeapons() {
  const me = G.me, v = G.view, sp = v.sp, sc = v.W.scale, m = fxMeshes(v), look = LOOK[me.wep];
  for (const el of document.querySelectorAll('#weapons .slot')) {
    const key = el.dataset.k;
    el.classList.toggle('on', key === me.wep);
    el.lastChild.firstChild.style.width = `${100 * (1 - cd[key] / WEAPONS[key].cooldown)}%`;
  }
  if (me.dead) return;
  gl.clear(gl.DEPTH_BUFFER_BIT);
  beginPass(v, IDENT, 1);
  const k = kick * kick, bx = Math.sin(bobPh) * 0.005 * walk, by = -Math.abs(Math.cos(bobPh)) * 0.006 * walk;
  const x = HOLD.x + bx - swayX * 0.008, y = HOLD.y + by + swayY * 0.006 - 0.1 * swapT / SWITCH_T, z = HOLD.z + 0.028 * k;
  const O = mul(mul(mul(mul(sp.trans(0, x * sc), sp.trans(1, y * sc)), sp.trans(2, z * sc)),
    sp.rot(0, 2, HOLD.yaw + swayX * 0.06 + bx * 2)), sp.rot(1, 2, 0.16 * k - swayY * 0.05));
  const gm = m.guns[me.wep], pulse = 0.8 + 0.2 * Math.sin(glowT * 3) + 0.6 * k;
  draw(gm.body, O, WHITE);
  draw(gm.glow, O, [pulse, pulse, pulse], { glow: 1 });
  if (flashT > 0) {
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
    draw(m.flash, mul(mul(O, sp.trans(2, -look.tip * GS * sc)), sp.rot(0, 1, Math.random() * TAU)), look.fx, { glow: 1, alpha: Math.min(1, flashT / 0.04) });
    gl.disable(gl.BLEND);
  }
}
