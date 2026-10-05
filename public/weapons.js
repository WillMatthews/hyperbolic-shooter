// Weapons: the Quake arsenal (mg/sg/rl/lg/rg), switching, hitscan tracing,
// rockets and splash, the first-person view models and the weapon bar.
// game.js hands us its live state through initWeapons(ctx); everything here
// reads it via G. Visual effects live in fx.js.
//
// Trust model: hitscan is shooter-side. The shooter traces each pellet's
// geodesic (on through any portal it crosses) against the scenery and every
// player it can see, and sends one
// 'fire' naming who it hit; the server validates, applies the damage and
// relays the rays to everyone else for visuals. Rockets are detonated by their
// shooter ('boom'); each client then works out its own splash and knockback.

import { ident, mul, mulInto, pos, posInto, solidAt, propNear, TOWER_H } from './geom.js';
import { ARSENAL, ARSENAL_ORDER, BARREL, HEAD, spreadOffsets, headY } from './shared.js';
import { gl, Builder, beginPass, draw, opts as drawOpts } from './render.js';
import { getWorld } from './world.js';
import { sfx, sfxAt, loop } from './audio.js';
import * as fx from './fx.js';
import { raySegments } from './portalgeo.js';

const WHITE = [1, 1, 1];
const IDENT = ident();
const TAU = 2 * Math.PI;
const hexRGB = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);

const SWITCH_T = 0.2;    // weapon raise time
const BOOM_LIFE = 0.45;
const SELF_SPLASH = 0.5; // own rockets hurt half as much (rocket jumps)
const MUZ = [0.05, -0.045, -0.12];  // muzzle offset from the eye, player units
const LG_RGB = [0.45, 0.65, 1];
// per-frame scratch (view model, rockets, effects)
const wT = new Float64Array(16), wO = new Float64Array(16), wF = new Float64Array(16), wP = [0, 0, 0, 0], wQ = [0, 0, 0, 0], wPrev = [0, 0, 0, 0];
const BOOM_RGB = [1, 0.6, 0.25], SMOKE_RGB = [0.45, 0.43, 0.42], EXH_CORE = [1, 0.95, 0.8], EXH_HALO = [1, 0.45, 0.1];
const O_GLOW = drawOpts({ glow: 1 }), O_BOOM = drawOpts({ glow: 1 }), O_FLASH = drawOpts({ glow: 1 }), gunTint = [0, 0, 0];

// per-weapon look: gun colour, accent, muzzle z (player units, -z is forward),
// muzzle-flash colour/size/time, view kick
const LOOK = {
  mg: { body: [0.36, 0.35, 0.42], acc: [1, 0.78, 0.3], tip: 0.18, fx: [1, 0.85, 0.45], fs: 1, ft: 0.05, kick: 0.45 },
  sg: { body: [0.44, 0.32, 0.27], acc: [1, 0.45, 0.25], tip: 0.152, fx: [1, 0.6, 0.25], fs: 1.8, ft: 0.08, kick: 1 },
  rl: { body: [0.32, 0.4, 0.3], acc: [1, 0.3, 0.2], tip: 0.177, fx: [1, 0.45, 0.15], fs: 1.4, ft: 0.08, kick: 0.8 },
  lg: { body: [0.3, 0.32, 0.4], acc: [0.55, 0.75, 1], tip: 0.17, fx: [0.6, 0.8, 1], fs: 0.8, ft: 0.06, kick: 0.12 },
  rg: { body: [0.26, 0.29, 0.38], acc: [0.35, 0.95, 1], tip: 0.245, fx: [0.5, 0.95, 1], fs: 1.3, ft: 0.08, kick: 1 },
};
// where the view model sits (camera space, player units) and its yaw toward the crosshair
const HOLD = { x: 0.078, y: -0.08, z: -0.2, yaw: -0.05 };
const GS = 0.55; // view models are modelled big and shrunk to this scale

let G = null;
let seq = 0, lastWep = 'sg', kick = 0, flashT = 0, swapT = 0, wheelT = 0, lgT = 0, lgLen = 0, punchT = 0;
const PUNCH_T = 0.14; // kill confirm: the view model jolts (the aim never moves)
let bobPh = 0, walk = 0, swayX = 0, swayY = 0, lastPos = null, glowT = 0;
const cd = Object.fromEntries(ARSENAL_ORDER.map((k) => [k, 0]));
let booms = []; // {w, M, age}

export function initWeapons(ctx) {
  G = ctx;
  const bar = document.getElementById('weapons');
  bar.innerHTML = ARSENAL_ORDER.map((k) => `<div class="slot" data-k="${k}"><b>${ARSENAL[k].slot}</b> ${ARSENAL[k].name} <span class="am"></span><div class="cd"><i></i></div></div>`).join('');
  addEventListener('keydown', (e) => {
    if (!G.playing || e.repeat || document.activeElement?.tagName === 'INPUT') return;
    const n = /^Digit([1-9])$/.exec(e.code);
    if (n && ARSENAL_ORDER[n[1] - 1]) selectWeapon(ARSENAL_ORDER[n[1] - 1]);
    else if (e.code === 'KeyQ') selectWeapon(lastWep);
  });
  addEventListener('wheel', (e) => {
    const now = performance.now();
    if (!G.playing || !e.deltaY || now - wheelT < 90) return;
    wheelT = now;
    const n = ARSENAL_ORDER.length, i = ARSENAL_ORDER.indexOf(G.me.wep);
    for (let j = 1; j < n; j++) {
      const k = ARSENAL_ORDER[(i + j * Math.sign(e.deltaY) + n * n) % n];
      if (G.me.has[k]) return void selectWeapon(k);
    }
  }, { passive: true });
  // the gun lags behind the mouse a little
  addEventListener('mousemove', (e) => {
    if (!G.playing || !document.pointerLockElement) return;
    swayX = Math.max(-1, Math.min(1, swayX + e.movementX * 0.012));
    swayY = Math.max(-1, Math.min(1, swayY + e.movementY * 0.012));
  });
}

// crosshair bloom: just after firing, decaying to 0
export const recoil = () => kick * 0.6;
// a frag: a tiny hitstop-like jolt of the gun
export const killPunch = () => { punchT = PUNCH_T; };

export function selectWeapon(key) {
  const me = G.me;
  if (!me || !ARSENAL[key] || key === me.wep || !me.has[key]) return;
  lastWep = me.wep;
  me.wep = key;
  me.fireT = Math.max(cd[key], SWITCH_T);
  swapT = SWITCH_T;
  kick = 0;
  sfx('swap', 0.5);
}

// Q3-ish preference, worst to best: auto-switch on a better new weapon, and
// fall back to the best one with ammo when the current one runs dry.
const RANK = ['mg', 'sg', 'lg', 'rl', 'rg'];
const armed = (k) => G.me.has[k] && G.me.ammo[k] > 0;
const bestArmed = () => [...RANK].reverse().find(armed);

// The server sent my inventory; `had` is the previous has-set.
export function onInventory(had) {
  const me = G.me;
  const fresh = RANK.filter((k) => me.has[k] && !had?.[k]).at(-1);
  if (fresh && RANK.indexOf(fresh) > RANK.indexOf(me.wep)) selectWeapon(fresh);
  else if (!me.has[me.wep]) { me.wep = bestArmed() || 'mg'; swapT = SWITCH_T; } // respawned: back to the machinegun
}

// ---------------------------------------------------------------- rays

const rgbOf = (id) => (id === G.myId ? hexRGB(G.myColor) : G.remotes.get(id)?.rgb || WHITE);
const rayPoint = fx.rayPoint;

// Longest hitscan segment in a world, curvature units (the weapon's range
// caps the whole ray): no further than the fog in K<=0, and in spherical space
// just short of a full lap so it can't come round and hit its owner.
const rayCap = (v) => (v.W.K > 0 ? TAU - 0.35 * v.W.scale : v.W.depthMax);

// Distance along ray B to the first scenery (floor in K<=0, walls, towers,
// pillars), sampled then bisected. In K<=0 a ray that has climbed above the
// towers and is still climbing can't come back down.
function sceneryLength(v, B, max) {
  const sp = v.sp, sc = v.W.scale, dt = 0.035 * sc, top = TOWER_H * sc;
  const solid = (t) => {
    const p = rayPoint(sp, B, t), h = sp.height(p);
    return h < top && (h < 0 ? v.W.K <= 0 : solidAt(sp, v.T, p, sc));
  };
  let hPrev = -Infinity;
  for (let t = dt; t < max + dt; t += dt) {
    const tt = Math.min(t, max), h = sp.height(rayPoint(sp, B, tt));
    if (v.W.K <= 0 && h > top && h > hPrev) return max;
    hPrev = h;
    if (!solid(tt)) continue;
    let a = tt - dt, b = tt;
    for (let i = 0; i < 6; i++) { const m = (a + b) / 2; if (solid(m)) b = m; else a = m; }
    return a;
  }
  return max;
}

// Where does the ray from frame B first enter the sphere (c, r)? -1 if it
// misses. In the ray's frame q = inv(B)·c the ray is the -z axis:
// hypot(q0, q1) is sinh/sin/plain of the perpendicular distance and (q2, q3)
// locates its foot along the ray.
function enter(sp, Binv, c, r) {
  const q = sp.apply(Binv, c);
  let perp, along;
  if (sp.K === 0) { perp = Math.hypot(q[0], q[1]) / q[3]; along = -q[2] / q[3]; }
  else if (sp.K < 0) { perp = Math.asinh(Math.hypot(q[0], q[1])); along = Math.atanh(Math.max(-1, Math.min(1, -q[2] / q[3]))); }
  else { perp = Math.asin(Math.min(1, Math.hypot(q[0], q[1]))); along = (Math.atan2(-q[2], q[3]) + TAU) % TAU; }
  if (!(perp < r) || along <= 0) return -1;
  return Math.max(0, along - Math.sqrt(r * r - perp * perp));
}

// Trace one pellet, through portals: its segments [{w, v, B, len}] (cut at
// the first victim unless the weapon pierces) and the players it hits,
// nearest first, each with its segment's world and the hit point.
function trace(v0, B0, wep) {
  const segs = raySegments(v0, B0, wep.range, sceneryLength, rayCap);
  const hits = [];
  for (let i = 0; i < segs.length; i++) {
    const g = segs[i], v = g.v, sp = v.sp, sc = v.W.scale, Binv = sp.inv(g.B), found = [];
    for (const [id, r] of G.remotes) {
      if (!r.M || r.w !== g.w || r.dead) continue;
      const a = enter(sp, Binv, G.centerOf(v, r.M, r.y, r.crouch), v.dim.hitR), b = enter(sp, Binv, sp.lift(pos(r.M), r.y + headY(r.crouch) * sc), HEAD.r * sc);
      const t = a < 0 ? b : b < 0 ? a : Math.min(a, b);
      // head: the head sphere is what the ray met first
      if (t >= 0 && t < g.len) found.push({ id, t, w: g.w, p: rayPoint(sp, g.B, t), head: b >= 0 && b <= t });
    }
    found.sort((x, y) => x.t - y.t);
    if (!wep.pierce && found.length) { hits.push(found[0]); g.len = found[0].t; segs.length = i + 1; return { segs, hits }; }
    hits.push(...found);
  }
  // stopped by scenery: was it a barrel?
  const g = segs.at(-1), keg = propNear(g.v.sp, g.v.T, rayPoint(g.v.sp, g.B, g.len), 0.03 * g.v.W.scale, 'barrel');
  return { segs, hits, keg: keg && { barrel: keg.id, w: g.w } };
}

// The visible ray starts at the gun, not the eye: offset by MUZ and bent so it
// meets the true ray where that ends (or a little way out, in spherical space,
// where the long way round would confuse `log`).
function visualRay(sp, F, len, sc) {
  const M0 = mul(mul(mul(F, sp.trans(0, MUZ[0] * sc)), sp.trans(1, MUZ[1] * sc)), sp.trans(2, MUZ[2] * sc));
  const L0 = sp.K > 0 ? Math.min(len, 2.5) : len;
  if (L0 < 0.2 * sc) return { B: F, len };
  const d = sp.log(sp.apply(sp.inv(M0), rayPoint(sp, F, L0)));
  const yaw = Math.atan2(d[0], -d[2]), pitch = Math.atan2(d[1], Math.hypot(d[0], d[2]));
  const B = sp.renorm(mul(mul(M0, sp.rot(0, 2, yaw)), sp.rot(1, 2, pitch)));
  return { B, len: L0 === len ? Math.hypot(...d) : len + MUZ[2] * sc };
}

// ---------------------------------------------------------------- firing

const camFrame = () => G.view.sp.renorm(G.camera());

// Pellet frames around the view ray (spreadOffsets in shared.js).
const pellets = (B, wep, sp) => spreadOffsets(wep, Math.random, G.view.W).map(([yaw, pitch]) => sp.renorm(mul(mul(B, sp.rot(0, 2, yaw)), sp.rot(1, 2, pitch))));

export function fireWeapon() {
  const me = G.me, key = me.wep, wep = ARSENAL[key], v = G.view, sp = v.sp;
  if (cd[key] > 0 || me.dead) return;
  if (!armed(key)) {
    // empty: a dry click, then the best gun that still has ammo
    cd[key] = 0.5;
    me.fireT = 0.5;
    sfx('noammo');
    const b = bestArmed();
    if (b) selectWeapon(b);
    return;
  }
  me.ammo[key]--; // predicted; the server keeps the real count and corrects us via 'inv'
  cd[key] += wep.cooldown;
  me.fireT = cd[key];
  kick = Math.min(1, (key === 'mg' || key === 'lg' ? kick : 0) + LOOK[key].kick);
  flashT = LOOK[key].ft;
  if (!wep.hitscan) return fireRocket(v);
  const frames = pellets(camFrame(), wep, sp), lens = [], hops = [], hits = [], dmgBy = new Map();
  for (const F of frames) {
    const tr = trace(v, F, wep);
    lens.push(tr.segs[0].len);
    hops.push(tr.segs.slice(1).map((g) => ({ w: g.w, f: Array.from(g.B), len: g.len })));
    if (tr.keg) hits.push({ ...tr.keg, dmg: wep.dmg });
    for (const h of tr.hits) {
      if (G.immune(h.id)) continue; // a teammate (friendly fire off): it stops the ray, nothing more
      hits.push(h.head ? { id: h.id, dmg: wep.dmg, head: true } : { id: h.id, dmg: wep.dmg });
      const o = dmgBy.get(h.id);
      dmgBy.set(h.id, { dmg: (o?.dmg || 0) + wep.dmg, p: o?.p || h.p, w: o?.w || h.w, head: o?.head || !!h.head });
    }
  }
  const hopped = hops.some((h) => h.length) ? hops : undefined;
  G.net({ t: 'fire', w: me.w, wep: key, frames: frames.map((F) => Array.from(F)), lens, hits, hops: hopped });
  shotFx({ id: G.myId, w: me.w, wep: key, frames, lens, hops: hopped, mine: true, hitAt: [...dmgBy.values()] });
  for (const [id, h] of dmgBy) G.confirmHit(id, h.dmg, h.w === me.w ? h.p : null, h.head && (key === 'mg' || key === 'rg')); // the ding is for the precise guns (as the announcer's)
  if (key === 'lg') { lgT = 0.09; lgLen = lens[0]; }
  else sfx(key);
}

// Visuals (and sound, for others' shots) for one hitscan volley. A pellet
// that went through portals is drawn segment by segment, each in its own
// world (so it shows through the opening, and on the far side).
function shotFx({ id, w, wep, frames, lens, hops, mine, hitAt = [] }) {
  const rgb = rgbOf(id), look = LOOK[wep], W0 = ARSENAL[wep];
  frames.forEach((F, i) => {
    const chain = [{ w, B: F, len: lens[i] }, ...(Array.isArray(hops?.[i]) ? hops[i] : []).map((h) => ({ w: h.w, B: Float64Array.from(h.f), len: +h.len || 0 }))];
    let used = 0; // player units travelled, to tell "stopped by something" from "ran out of range"
    chain.forEach((g, k) => {
      const v = getWorld(g.w);
      if (!v || !(g.B?.length === 16)) return;
      const sp = v.sp, sc = v.W.scale, last = k === chain.length - 1;
      used += g.len / sc;
      const { B, len } = k ? { B: g.B, len: g.len } : visualRay(sp, g.B, g.len, sc), end = rayPoint(sp, B, len);
      const bodies = mine ? [] : [...G.remotes.values(), G.me].filter((r) => r.M && r.w === g.w && !r.dead).map((r) => G.centerOf(v, r.M, r.y, r.crouch));
      const flesh = (p) => hitAt.some((q) => q.w === g.w && sp.dist(p, q.p) < 0.05 * sc) || bodies.some((c) => sp.dist(p, c) < v.dim.hitR * 1.6);
      const struck = last && used < W0.range - 1e-3 && g.len < rayCap(v) - 1e-3, body = struck && flesh(end);
      if (wep === 'mg') {
        fx.tracer(g.w, B, len, [1, 0.85, 0.5]);
        if (body) { fx.flash(g.w, end, 0.05, [1, 0.25, 0.2], 0.12); fx.sparks(g.w, end, 3, [1, 0.3, 0.25], 1.4); }
        else if (struck) { fx.flash(g.w, end, 0.04, [1, 0.75, 0.4], 0.5); fx.sparks(g.w, end, 4, [1, 0.8, 0.45]); fx.puff(g.w, end, 0.03, undefined, 0.4, 0.3); }
      } else if (wep === 'sg') {
        fx.streak(g.w, B, len, [1, 0.8, 0.5]);
        if (body) fx.flash(g.w, end, 0.05, [1, 0.25, 0.2], 0.15);
        else if (struck) { fx.puff(g.w, end, 0.05, undefined, 0.6, 0.5); fx.sparks(g.w, end, 2, [1, 0.75, 0.4], 1.6); fx.flash(g.w, end, 0.03, [1, 0.7, 0.35], 0.35); }
      } else if (wep === 'rg') {
        fx.rail(g.w, B, len, rgb);
        if (struck) { fx.flash(g.w, end, 0.12, rgb, 0.3); fx.sparks(g.w, end, 10, [0.8, 1, 1], 2.4, 0.35); }
        if (!last) fx.flash(g.w, end, 0.09, rgb, 0.25); // the opening flares where the rail passes
      } else if (wep === 'lg') {
        fx.lightning(k ? `${id}:${k}` : id, g.w, B, len, LG_RGB, mine ? 0.09 : 0.07);
      }
      if (!mine && i === 0 && k === 0) fx.flash(g.w, pos(B), 0.06 * look.fs, look.fx, 0.06);
    });
  });
  const v = getWorld(w);
  if (!mine && w === G.me.w) sfxAt(wep === 'lg' ? 'lgzap' : wep, v.sp, v.sp.inv(G.camera()), pos(frames[0]), v.W.scale);
}

// Others' hitscan shots (players, and bots): visuals only.
function onFire(msg) {
  if (!ARSENAL[msg.wep]?.hitscan || !getWorld(msg.w) || !Array.isArray(msg.frames) || !msg.frames.length) return;
  const frames = msg.frames.map((f) => Float64Array.from(f)), lens = frames.map((_, i) => +msg.lens?.[i] || 0);
  shotFx({ id: msg.id, w: msg.w, wep: msg.wep, frames, lens, hops: Array.isArray(msg.hops) ? msg.hops : undefined, mine: false });
}

// ---------------------------------------------------------------- rockets

function fireRocket(v) {
  const me = G.me, sp = v.sp, sc = v.W.scale;
  const B = sp.renorm(mul(mul(mul(camFrame(), sp.trans(0, MUZ[0] * sc * 0.6)), sp.trans(1, MUZ[1] * sc * 0.6)), sp.trans(2, MUZ[2] * sc)));
  const bid = `${G.myId}:${seq++}`;
  G.bullets.push({ w: me.w, w0: me.w, B, age: 0, owner: G.myId, bid: `${bid}.0`, wep: 'rl', rgb: hexRGB(G.myColor) });
  G.net({ t: 'shot', w: me.w, wep: 'rl', frames: [Array.from(B)], bid });
  sfx('rl');
}

// Advance one rocket (anyone's) and puff its smoke trail. Only its owner
// decides when it goes off.
export function stepRocket(b, dt) {
  const v = getWorld(b.w), sp = v.sp, sc = v.W.scale, wep = ARSENAL.rl;
  const prev = posInto(wPrev, b.B);
  b.B = sp.renorm(mulInto(b.B, b.B, sp.transInto(wT, 2, -wep.speed * sc * dt)));
  b.age += dt;
  b.smokeT = (b.smokeT ?? 0) - dt;
  if (b.smokeT <= 0) {
    b.smokeT = 0.018;
    fx.puff(b.w, posInto(wP, mulInto(wF, b.B, sp.transInto(wT, 2, 0.08 * sc))), 0.04, SMOKE_RGB, 1, 0.5);
  }
  // sampled along the step too, so a fast rocket can't skip through a thin prop
  const n = Math.ceil((wep.speed * dt) / 0.04), bp = pos(b.B);
  let solid = false;
  for (let i = 1; i <= n && !solid; i++) {
    for (let k = 0; k < 4; k++) wQ[k] = prev[k] + ((bp[k] - prev[k]) * i) / n;
    solid = solidAt(sp, v.T, i === n ? bp : sp.normInto(wQ, wQ), sc);
  }
  if (b.owner !== G.myId) { if (solid) b.dead = true; return; }
  const near = (c, r) => sp.dist(bp, c) < r + 0.06 * sc;
  let at = solid ? prev : b.age >= wep.life ? bp : null;
  if (!at) for (const r of G.remotes.values())
    if (r.M && r.w === b.w && !r.dead && near(G.centerOf(v, r.M, r.y, r.crouch), v.dim.hitR)) { at = bp; break; }
  if (!at && b.w === G.me.w && b.age > 0.4 && near(G.centerOf(v, G.me.M, G.me.y, G.me.crouch), v.dim.hitR)) at = bp;
  if (!at) return;
  b.dead = true;
  // far/ported feed the announcer's round-the-world call
  const msg = { t: 'boom', w: b.w, p: Array.from(at), bid: b.bid, wep: 'rl', far: Math.round(b.age * wep.speed * sc * 1000) / 1000, ported: b.w !== b.w0 };
  G.net(msg);
  onBoom({ ...msg, id: G.myId });
}

// Splash: linear falloff from the body's surface (a direct hit is full damage).
const falloff = (d, v) => Math.max(0, 1 - Math.max(0, d - v.dim.hitR) / (ARSENAL.rl.splash * v.W.scale));

function onBoom(msg) {
  const v = getWorld(msg.w), sp = v.sp, sc = v.W.scale, p = sp.norm(msg.p), me = G.me, wep = ARSENAL.rl;
  const mine = msg.id === G.myId;
  for (const b of G.bullets) if (b.bid === msg.bid) b.dead = true;
  const M = sp.transl(sp.log(p));
  booms.push({ w: msg.w, M, age: 0 });
  fx.flash(msg.w, p, 0.8, [1, 0.85, 0.6], 0.25);
  fx.flash(msg.w, p, 0.35, [1, 0.45, 0.12], 0.5);
  fx.sparks(msg.w, p, 26, [1, 0.7, 0.3], 3.4, 0.45);
  for (let i = 0; i < 7; i++) {
    const q = sp.apply(mul(mul(M, sp.rot(0, 2, Math.random() * TAU)), sp.rot(1, 2, Math.random() * 3 - 1.5)), [0, 0, -sp.S(0.12 * sc), sp.C(0.12 * sc)]);
    fx.puff(msg.w, q, 0.15, [0.3, 0.28, 0.27], 1.3, 0.6);
  }
  if (msg.w !== me.w) return;
  sfxAt('boom', sp, sp.inv(G.camera()), p, sc, 1.3);
  const f = falloff(sp.dist(p, G.centerOf(v, me.M, me.y, me.crouch)), v);
  if (f > 0 && !me.dead) {
    G.takeHit({ t: 'hit', by: msg.id, wep: 'rl', dmg: Math.round(wep.dmg * f * (mine ? SELF_SPLASH : 1)), bid: `${msg.bid}:${G.myId}` }, p, 0.3 + 0.5 * f);
    G.knock(p, wep.knock * f);
  }
  // bots live on the server and can't take splash themselves: the shooter reports it
  if (mine)
    for (const [id, r] of G.remotes) {
      if (!r.bot || r.dead || !r.M || r.w !== msg.w || G.immune(id)) continue;
      const c = G.centerOf(v, r.M, r.y, r.crouch), fb = falloff(sp.dist(p, c), v);
      if (fb <= 0) continue;
      const dmg = Math.round(wep.dmg * fb);
      G.net({ t: 'npc', kind: 'bot', id, w: msg.w, wep: 'rl', dmg, bid: `${msg.bid}:b${id}` });
      G.confirmHit(id, dmg, c);
    }
}

// A barrel went off (server-side): a bigger blast, then my own splash and
// knockback like a rocket's, credited to whoever set it off. Bots are the server's.
function onBarrel(msg) {
  const v = getWorld(msg.w), sp = v.sp, sc = v.W.scale, me = G.me, p = sp.norm(msg.p);
  const P = v.L.props[msg.id];
  if (P?.kind === 'barrel') P.dead = true;
  booms.push({ w: msg.w, M: sp.transl(sp.log(p)), age: 0 });
  fx.flash(msg.w, p, 1.1, [1, 0.9, 0.65], 0.3);
  fx.flash(msg.w, p, 0.55, [1, 0.4, 0.1], 0.6);
  fx.sparks(msg.w, p, 40, [1, 0.6, 0.2], 4, 0.6);
  fx.gibs(msg.w, sp.transl(sp.log(sp.foot(p))), [0.78, 0.13, 0.1], 0.05 * sc);
  for (let i = 0; i < 10; i++) {
    const q = sp.apply(mul(mul(sp.transl(sp.log(p)), sp.rot(0, 2, Math.random() * TAU)), sp.rot(1, 2, Math.random() * 3 - 1.5)), [0, 0, -sp.S(0.15 * sc), sp.C(0.15 * sc)]);
    fx.puff(msg.w, q, 0.2, [0.22, 0.2, 0.2], 1.5, 0.8);
  }
  if (msg.w !== me.w) return;
  sfxAt('boom', sp, sp.inv(G.camera()), p, sc, 1.6);
  const d = sp.dist(p, G.centerOf(v, me.M, me.y, me.crouch)), f = Math.max(0, 1 - Math.max(0, d - v.dim.hitR) / (BARREL.splash * sc));
  if (f > 0 && !me.dead) {
    G.takeHit({ t: 'hit', by: msg.by, wep: 'barrel', dmg: Math.round(BARREL.dmg * f), bid: `${msg.bid}:${G.myId}` }, p, 0.3 + 0.5 * f);
    G.knock(p, BARREL.knock * f);
  }
}

export function onWeaponMsg(msg) {
  if (msg.t === 'barrel') onBarrel(msg);
  else if (msg.t === 'boom') onBoom(msg);
  else if (msg.t === 'fire') onFire(msg);
}

// ---------------------------------------------------------------- per frame

export function updateWeapons(dt) {
  // cooldowns may dip just below 0 so a held trigger keeps the exact fire rate
  for (const k of ARSENAL_ORDER) cd[k] = Math.max(-0.03, cd[k] - dt);
  kick = Math.max(0, kick - dt * 5);
  punchT = Math.max(0, punchT - dt);
  flashT -= dt;
  glowT += dt;
  const me = G.me, v = G.view, sp = v.sp, sc = v.W.scale, p = posInto(wP, me.M);
  // the lightning beam follows the gun every frame; the crackle loops while it's
  // live (each 50 ms tick refreshes it, so it dies right after the trigger is let go)
  lgT = me.wep === 'lg' && !me.dead ? lgT - dt : 0;
  if (lgT > 0) {
    const r = visualRay(sp, camFrame(), lgLen, sc);
    fx.lightning(G.myId, me.w, r.B, r.len, LG_RGB, lgT);
    kick = Math.max(kick, 0.08 + 0.06 * Math.random());
  } else fx.lightningOff(G.myId);
  loop('lg', lgT > 0);
  // walk bob: how fast the feet are moving along the floor (ignores portal jumps)
  const speed = lastPos && lastPos.w === me.w && dt > 0 ? sp.dist(lastPos.p, p) / sc / dt : 0;
  lastPos ||= { w: null, p: [0, 0, 0, 0] };
  lastPos.w = me.w; for (let i = 0; i < 4; i++) lastPos.p[i] = p[i];
  const moving = speed > 0.3 && speed < 5 && me.ground && !me.dead ? 1 : 0;
  walk += (moving - walk) * Math.min(1, dt * 8);
  bobPh += dt * 9.5 * walk;
  const k = Math.exp(-dt * 7);
  swayX *= k; swayY *= k;
  swapT = Math.max(0, swapT - dt);
  let nb = 0;
  for (const b of booms) { b.age += dt; if (b.age < BOOM_LIFE) booms[nb++] = b; }
  booms.length = nb;
  fx.updateFx(dt);
}

// ---------------------------------------------------------------- meshes

const meshCache = new Map();
function fxMeshes(v) {
  if (meshCache.has(v.key)) return meshCache.get(v.key);
  const sp = v.sp, sc = v.W.scale;

  // geodesic sphere of radius r about the origin (explosion shells)
  const sphere = (r) => {
    const b = new Builder(sp), nu = 16, nv = 9, s = sp.S(r), c = sp.C(r);
    const P = (i, j) => { const th = (TAU * i) / nu, ph = (Math.PI * j) / nv; return [s * Math.sin(ph) * Math.cos(th), s * Math.cos(ph), s * Math.sin(ph) * Math.sin(th), c]; };
    for (let i = 0; i < nu; i++)
      for (let j = 0; j < nv; j++)
        for (const [a, cc] of [[i, j], [i + 1, j], [i + 1, j + 1], [i, j], [i + 1, j + 1], [i, j + 1]]) b.push(P(a, cc), WHITE, 1);
    return b.mesh();
  };
  const R = ARSENAL.rl.splash * sc;

  const rocket = new Builder(sp, sc);
  rocket.box(-0.022, 0.022, -0.022, 0.022, -0.07, 0.05, [0.75, 0.75, 0.7], 1);
  rocket.box(-0.014, 0.014, -0.014, 0.014, -0.1, -0.07, [1, 0.5, 0.25], 1, { unlit: true });
  // muzzle flash: a short cone-ish block plus a cross of fins, sized per weapon
  const flash = (s) => {
    const f = new Builder(sp, sc);
    f.box(-0.016 * s, 0.016 * s, -0.016 * s, 0.016 * s, -0.03 * s, 0.005, WHITE, 1, { unlit: true });
    f.box(-0.03 * s, 0.03 * s, -0.004 * s, 0.004 * s, -0.012 * s, 0.002, WHITE, 1, { unlit: true });
    f.box(-0.004 * s, 0.004 * s, -0.03 * s, 0.03 * s, -0.012 * s, 0.002, WHITE, 1, { unlit: true });
    return f.mesh();
  };

  const m = {
    shells: [0.2, 0.4, 0.6, 0.8, 1].map((f) => sphere(f * R)),
    rocket: rocket.mesh(),
    flash: Object.fromEntries(ARSENAL_ORDER.map((k) => [k, flash(LOOK[k].fs)])),
    guns: Object.fromEntries(ARSENAL_ORDER.map((k) => [k, buildGun(sp, sc * GS, k)])),
  };
  meshCache.set(v.key, m);
  return m;
}

// view models, modelled around the grip (origin); muzzle at z = -LOOK.tip.
// Two meshes per gun: the lit body and its unlit glowing accents.
function buildGun(sp, scale, k) {
  const g = new Builder(sp, scale), e = new Builder(sp, scale), { body, acc } = LOOK[k];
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
  if (k === 'mg') {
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
  } else if (k === 'sg') {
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
  } else if (k === 'rl') {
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
  } else if (k === 'lg') {
    box(g, -0.017, 0.017, -0.018, 0.014, -0.05, 0.045, body);           // body
    cyl(g, 0, 0, 0.013, -0.125, -0.05, mid);                             // coil housing
    for (let z = -0.118; z < -0.055; z += 0.016) cyl(e, 0, 0, 0.0152, z, z + 0.005, acc); // glowing coils
    cyl(g, 0, 0, 0.005, -0.162, -0.125, dark, 6);                        // emitter rod
    for (const a of [0, 2.09, 4.19]) {                                   // prongs
      const px = Math.cos(a) * 0.011, py = Math.sin(a) * 0.011;
      box(g, px - 0.002, px + 0.002, py - 0.002, py + 0.002, -0.165, -0.125, dark);
    }
    cyl(e, 0, 0, 0.0075, -0.172, -0.162, acc);                           // tip
    box(e, 0.017, 0.0205, -0.01, 0.006, -0.04, 0.03, acc);              // cell
    box(g, -0.0085, 0.0085, -0.058, -0.018, 0.008, 0.034, dark);        // grip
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
}

// Weapon item models: the view model, bigger, centred on the gun (mid: how far
// to shift the frame along +z so it spins about its middle).
const ITEM_GS = 1.5, MID = { mg: 0.06, sg: 0.05, rl: 0.07, lg: 0.06, rg: 0.1 };
const itemCache = new Map();
export function itemGun(v, k) {
  const key = `${v.key}:${k}`;
  if (!itemCache.has(key)) itemCache.set(key, { ...buildGun(v.sp, v.W.scale * ITEM_GS, k), mid: MID[k] * ITEM_GS * v.W.scale });
  return itemCache.get(key);
}

// ---------------------------------------------------------------- drawing

// Rockets, blast shells and every fx.js effect in world v (call at the end of a world pass).
export function drawWeaponFx(v) {
  const m = fxMeshes(v), sp = v.sp, sc = v.W.scale;
  for (const b of G.bullets) if (b.w === v.key && b.wep === 'rl') draw(m.rocket, b.B, WHITE);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  gl.depthMask(false);
  for (const b of booms) {
    if (b.w !== v.key) continue;
    const f = b.age / BOOM_LIFE, shell = m.shells[Math.min(m.shells.length - 1, Math.floor(f * 1.6 * m.shells.length))];
    O_BOOM.alpha = 0.45 * (1 - f);
    draw(shell, b.M, BOOM_RGB, O_BOOM);
  }
  gl.depthMask(true);
  gl.disable(gl.BLEND);
  exhV = v;
  fx.drawFx(v, exhaust);
}
// rocket exhaust: a hot core and a flickering orange halo behind each rocket
let exhV = null;
function exhaust(e) {
  const v = exhV, sp = v.sp, sc = v.W.scale;
  for (const b of G.bullets) {
    if (b.w !== v.key || b.wep !== 'rl') continue;
    const tail = posInto(wP, mulInto(wF, b.B, sp.transInto(wT, 2, 0.1 * sc)));
    e.blob(e.glow, tail, 0.03 * sc, EXH_CORE, 1);
    e.blob(e.glow, tail, (0.07 + 0.03 * Math.random()) * sc, EXH_HALO, 0.7, Math.random() * TAU);
  }
}

// First-person gun (camera space, over a cleared depth buffer) and the weapon bar.
let slots = null;
export function drawWeapons() {
  const me = G.me, v = G.view, sp = v.sp, sc = v.W.scale, m = fxMeshes(v), look = LOOK[me.wep];
  // the bar: DOM writes only when something changed (style writes each frame cost layout time)
  slots ||= [...document.querySelectorAll('#weapons .slot')].map((el) => ({ el, am: el.querySelector('.am'), bar: el.lastChild.firstChild, st: '', w: '' }));
  for (const s of slots) {
    const key = s.el.dataset.k, n = me.has[key] ? (me.ammo[key] >= 999 ? '∞' : String(me.ammo[key] ?? 0)) : '';
    const st = `${key === me.wep}${!me.has[key]}${!!me.has[key] && !(me.ammo[key] > 0)}`;
    if (st !== s.st) {
      s.st = st;
      s.el.classList.toggle('on', key === me.wep);
      s.el.classList.toggle('no', !me.has[key]);
      s.el.classList.toggle('dry', !!me.has[key] && !(me.ammo[key] > 0));
    }
    if (s.am.textContent !== n) s.am.textContent = n;
    const w = `${Math.round(100 * (1 - Math.max(0, cd[key]) / ARSENAL[key].cooldown))}%`;
    if (w !== s.w) { s.w = w; s.bar.style.width = w; }
  }
  if (me.dead) return;
  gl.clear(gl.DEPTH_BUFFER_BIT);
  beginPass(v, IDENT, 1);
  const k = kick * kick, bx = Math.sin(bobPh) * 0.0022 * walk, by = -Math.abs(Math.cos(bobPh)) * 0.0025 * walk;
  // kill punch: snaps back and down at once, then eases home
  const pu = (punchT / PUNCH_T) ** 2;
  const x = HOLD.x + bx - swayX * 0.008, y = HOLD.y + by + swayY * 0.006 - 0.1 * swapT / SWITCH_T - 0.012 * pu, z = HOLD.z + 0.03 * k + 0.035 * pu;
  const O = sp.transInto(wO, 0, x * sc);
  mulInto(O, O, sp.transInto(wT, 1, y * sc));
  mulInto(O, O, sp.transInto(wT, 2, z * sc));
  mulInto(O, O, sp.rotInto(wT, 0, 2, HOLD.yaw + swayX * 0.06 + bx * 2 - 0.08 * pu));
  mulInto(O, O, sp.rotInto(wT, 1, 2, 0.16 * k - swayY * 0.05 + 0.22 * pu));
  const gm = m.guns[me.wep], pulse = 0.8 + 0.2 * Math.sin(glowT * 3) + 0.6 * k + (lgT > 0 ? 0.5 * Math.random() : 0);
  draw(gm.body, O, WHITE);
  gunTint[0] = gunTint[1] = gunTint[2] = pulse;
  draw(gm.glow, O, gunTint, O_GLOW);
  if (flashT > 0 || lgT > 0) {
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    const al = lgT > 0 ? 0.5 + 0.4 * Math.random() : Math.min(1, flashT / (look.ft * 0.6));
    mulInto(wF, O, sp.transInto(wT, 2, -look.tip * GS * sc));
    O_FLASH.alpha = al;
    draw(m.flash[me.wep], mulInto(wF, wF, sp.rotInto(wT, 0, 1, Math.random() * TAU)), look.fx, O_FLASH);
    gl.disable(gl.BLEND);
  }
}
