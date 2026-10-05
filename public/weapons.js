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
  rifle: { body: [0.35, 0.33, 0.42], acc: [1, 0.78, 0.3], tip: 0.155, fx: [1, 0.85, 0.45] },
  scatter: { body: [0.42, 0.3, 0.26], acc: [1, 0.45, 0.25], tip: 0.125, fx: [1, 0.55, 0.25] },
  rocket: { body: [0.3, 0.38, 0.28], acc: [1, 0.3, 0.2], tip: 0.165, fx: [1, 0.4, 0.15] },
  rail: { body: [0.25, 0.28, 0.36], acc: [0.35, 0.95, 1], tip: 0.215, fx: [0.5, 0.95, 1] },
};

let G = null;
let seq = 0, lastWep = 'scatter', kick = 0, flashT = 0, swapT = 0, wheelT = 0;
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
}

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
  if (d < R) {
    const f = 1 - d / R;
    G.net({ t: 'hit', by: msg.id, wep: 'rocket', dmg: Math.round(WEAPONS.rocket.dmg * f * (mine ? SELF_SPLASH : 1)), bid: `${msg.bid}:${G.myId}` });
    if (mine) me.vy = Math.max(0, me.vy) + 2.4 * v.dim.jump * f;
    G.flash(0.3 + 0.5 * f);
  }
  if (mine)
    for (const [id, dr] of G.worldDrones(msg.w)) {
      const dd = sp.dist(p, sp.lift(pos(dr.M), DRONE.height * sc));
      if (dd < R + DRONE.radius * sc)
        G.net({ t: 'npc', kind: 'drone', id, w: msg.w, wep: 'rocket', dmg: Math.round(WEAPONS.rocket.dmg * Math.min(1, 1 - (dd - DRONE.radius * sc) / R)), bid: `${msg.bid}:d${id}` });
    }
  // bots live on the server and can't take splash themselves: their victims' shooter reports it
  if (mine)
    for (const [id, r] of G.remotes) {
      if (!r.bot || r.dead || !r.M || r.w !== msg.w) continue;
      const dd = sp.dist(p, G.centerOf(v, r.M, r.y));
      if (dd < R) G.net({ t: 'npc', kind: 'bot', id, w: msg.w, wep: 'rocket', dmg: Math.round(WEAPONS.rocket.dmg * (1 - dd / R)), bid: `${msg.bid}:b${id}` });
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
        G.net({ t: 'npc', kind: 'drone', id, w: msg.w, wep: 'rail', dmg: WEAPONS.rail.dmg, bid: `${msg.bid}:d${id}` });
        G.explode(msg.w, dr.M, [0.6, 0.95, 1], 8);
      }
    for (const [id, r] of G.remotes)
      if (r.bot && !r.dead && r.M && r.w === msg.w && onRay(sp, B, len, G.centerOf(v, r.M, r.y), v.dim.hitR))
        G.net({ t: 'npc', kind: 'bot', id, w: msg.w, wep: 'rail', dmg: WEAPONS.rail.dmg, bid: `${msg.bid}:b${id}` });
  } else if (msg.w === me.w && onRay(sp, B, len, myCenter(), v.dim.hitR)) {
    G.net({ t: 'hit', by: msg.id, wep: 'rail', dmg: WEAPONS.rail.dmg, bid: `${msg.bid}:${G.myId}` });
    G.flash(0.8);
    sfx('hurt');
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

  // view models, modelled around the grip; muzzle at z = -LOOK.tip
  const gun = (k) => {
    const g = new Builder(sp, sc), { body, acc } = LOOK[k], dark = body.map((x) => x * 0.6);
    if (k === 'rifle') {
      g.box(-0.013, 0.013, -0.02, 0.012, -0.09, 0.04, body);
      g.box(-0.006, 0.006, -0.01, 0.003, -0.155, -0.09, dark);
      g.box(-0.004, 0.004, 0.012, 0.016, -0.08, 0.02, acc, 1, { unlit: true });
      g.box(-0.008, 0.008, -0.05, -0.02, 0.0, 0.025, dark);
    } else if (k === 'scatter') {
      g.box(-0.024, 0.024, -0.024, 0.014, -0.06, 0.04, body);
      for (const x of [-0.012, 0.012]) g.box(x - 0.009, x + 0.009, -0.016, 0.004, -0.125, -0.06, dark);
      g.box(-0.026, 0.026, -0.03, -0.024, -0.05, 0.0, acc, 1, { unlit: true });
      g.box(-0.009, 0.009, -0.06, -0.024, 0.005, 0.03, dark);
    } else if (k === 'rocket') {
      g.box(-0.024, 0.024, -0.02, 0.028, -0.14, 0.02, body, 2);
      g.box(-0.032, 0.032, -0.028, 0.036, -0.165, -0.14, dark);
      g.box(-0.012, 0.012, -0.004, 0.004, -0.166, -0.16, acc, 1, { unlit: true });
      g.box(-0.008, 0.008, -0.06, -0.022, -0.01, 0.015, dark);
    } else {
      g.box(-0.011, 0.011, -0.018, 0.008, -0.07, 0.05, body);
      g.box(-0.004, 0.004, -0.008, 0.0, -0.215, -0.07, dark);
      for (let z = -0.2; z < -0.07; z += 0.035) g.box(-0.009, 0.009, -0.013, 0.005, z, z + 0.008, acc, 1, { unlit: true });
      g.box(-0.007, 0.007, -0.05, -0.018, 0.01, 0.035, dark);
    }
    return g.mesh();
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
  gl.clear(gl.DEPTH_BUFFER_BIT);
  beginPass(v, IDENT, 1);
  const k = kick * kick;
  const O = mul(mul(mul(sp.trans(0, 0.06 * sc), sp.trans(1, (-0.07 - 0.1 * swapT / SWITCH_T) * sc)), sp.trans(2, (-0.13 + 0.03 * k) * sc)), sp.rot(1, 2, 0.18 * k));
  draw(m.guns[me.wep], O, WHITE);
  if (flashT > 0) {
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
    draw(m.flash, mul(mul(O, sp.trans(2, -look.tip * sc)), sp.rot(0, 1, Math.random() * TAU)), look.fx, { glow: 1, alpha: Math.min(1, flashT / 0.04) });
    gl.disable(gl.BLEND);
  }
  for (const el of document.querySelectorAll('#weapons .slot')) {
    const key = el.dataset.k;
    el.classList.toggle('on', key === me.wep);
    el.lastChild.firstChild.style.width = `${100 * (1 - cd[key] / WEAPONS[key].cooldown)}%`;
  }
}
