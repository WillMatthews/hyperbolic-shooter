import { WORLDS, ORIGIN, walkable, solidAt, mul, pos, fmtK } from './geom.js';
import { WEAPONS, DRONE } from './shared.js';
import { gl, canvas, main, beginPass, draw, resize, setFov, toScreen } from './render.js';
import { getWorld } from './world.js';
import { sfx, sfxAt, spatial, setVolume, setAmbience, feet, droneHum } from './audio.js';
import { initWeapons, fireWeapon as fire, selectWeapon, stepRocket, onWeaponMsg, updateWeapons, drawWeaponFx, drawWeapons, recoil } from './weapons.js';
import { hop, bulletHop, blocked, renderPortals, portalTags, minimapPortals, announce } from './portals.js';
import { drawSky } from './sky.js';
import * as hud from './hud.js';
import { initSettings, refreshMenu } from './menu.js';

const $ = (id) => document.getElementById(id);
const WHITE = [1, 1, 1];
const hexRGB = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);

// ---------------------------------------------------------------- state
//
// One match spans every world. Everything that lives in a world carries its
// key in `w`; `view` is the WorldView the local player is standing in.

let view = null;
let me = null;
let myId = 0, myColor = '#ffcc33', myName = 'anon';
const remotes = new Map();                  // id → remote player (human or bot)
const drones = new Map();                   // world key → Map(id → drone)
let bullets = [];                           // {w, B, age, owner, bid, rgb, wep}
let sparks = [];                            // {w, B, age, life, v, rgb}
let pickups = {};                           // world key → [available, …]
let pickT = 0;                              // throttles pickup requests
let ws = null, playing = false, wantPlay = false;
const settings = { sens: 1, fov: 75, vol: 0.8 };
const DEATH_T = 2.5, SPAWN_PROT = 1;
let death = null;                           // death cam: {M, y, by, yaw, pitch}
let protT = 0;                              // spawn protection left
let localHitT = 0;                          // last local hit marker (dedupes the server's 'hc')

const worldDrones = (key) => drones.get(key) || drones.set(key, new Map()).get(key);

function enterWorld(key, M) {
  view = getWorld(key);
  me.w = key;
  me.M = M || view.randomSpawn();
  me.hurt.clear();
  $('world-label').innerHTML = `<b>${view.W.name}</b> &nbsp; K = ${fmtK(view.W)}`;
  document.body.style.background = `rgb(${view.W.sky.map((x) => x * 255).join(',')})`;
  setAmbience(key);
  net({ t: 'world', w: key });
}

function newPlayer(key) {
  me = { w: key, M: null, pitch: 0, y: 0, vy: 0, hp: 100, score: 0, kills: 0, deaths: 0, fireT: 0, wep: 'rifle', hurt: new Set(), dead: false, deadT: 0 };
  bullets = []; sparks = [];
  enterWorld(key);
}

function respawn() {
  me.M = view.randomSpawn();
  me.y = 0; me.vy = 0; me.pitch = 0;
  me.dead = false; death = null;
  protT = SPAWN_PROT;
  hud.hideDeath();
  hud.clearHurts();
}

// Killed: freeze, explode, and hand the camera to the death cam for DEATH_T.
function die(msg) {
  explode(me.w, me.M, hexRGB(myColor));
  flash(1);
  sfx('die');
  me.dead = true; me.deadT = DEATH_T; firing = false;
  const r = remotes.get(msg.by);
  death = { M: me.M.slice(), y: me.y, by: msg.by, yaw: 0, pitch: 0.6, back: 0 };
  const self = msg.by === myId, drone = msg.wep === 'drone';
  hud.showDeath(drone ? 'RAMMED BY A DRONE' : self ? 'YOU FRAGGED YOURSELF' : `FRAGGED BY ${(r?.name || msg.byName || '?').toUpperCase()}`,
    drone ? '' : `— ${hud.wepName(msg.wep)} —`);
}

// Report damage to myself (victims self-report). from: world point it came
// from, used when the attacker isn't standing in my world (or for splash).
function takeHit(msg, from, amount = 0.6) {
  if (me.dead || protT > 0) return false;
  net(msg);
  flash(amount);
  sfx('hurt');
  const r = remotes.get(msg.by);
  const src = msg.wep !== 'rocket' && r?.M && r.w === me.w && !r.dead ? centerOf(view, r.M, r.y) : from;
  if (src) hud.hurtFrom(me.w, src);
  return true;
}
function hitMark(kill = false) {
  hud.hitMarker(kill);
  if (!kill) { localHitT = performance.now(); sfx('hit'); }
  return true;
}

// ---------------------------------------------------------------- networking

function connect() {
  if (ws) { ws.onclose = null; ws.close(); }
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  ws = new WebSocket(`${proto}://${location.host}/ws`);
  $('status').textContent = 'connecting…';
  ws.onopen = () => {
    ws.send(JSON.stringify({ t: 'join', name: myName, w: me.w }));
    $('status').textContent = 'online';
  };
  ws.onclose = () => { $('status').textContent = 'disconnected — reload to rejoin'; };
  ws.onmessage = (e) => onMsg(JSON.parse(e.data));
}
const net = (msg) => ws && ws.readyState === 1 && ws.send(JSON.stringify(msg));

function onMsg(msg) {
  switch (msg.t) {
    case 'welcome':
      myId = msg.id; myColor = msg.color;
      break;
    case 'snap': {
      const seen = new Set();
      for (const p of msg.p) {
        if (p.id === myId) { me.hp = p.hp; me.score = p.score; me.kills = p.kills || 0; me.deaths = p.deaths; continue; }
        seen.add(p.id);
        let r = remotes.get(p.id);
        if (!r) remotes.set(p.id, (r = { M: null, target: null }));
        if (r.w !== p.w) { // changed world: snap, don't interpolate
          if (r.w && r.M) hear('portal', r.w, pos(r.M), 0.8);
          if (r.w && p.m) hear('portal', p.w, pos(p.m), 0.8);
          r.M = null;
        }
        if (p.dead && !r.dead && r.M && r.w === p.w) explode(r.w, r.M, r.rgb);
        Object.assign(r, { w: p.w, name: p.name, color: p.color, rgb: hexRGB(p.color), pitch: p.pitch, y: p.y, hp: p.hp, score: p.score, kills: p.kills || 0, deaths: p.deaths, bot: p.bot, dead: p.dead, wep: p.wep });
        r.target = p.m ? Float64Array.from(p.m) : null;
        if (!r.M && r.target) r.M = r.target.slice();
      }
      for (const id of remotes.keys()) if (!seen.has(id)) remotes.delete(id);
      for (const [key, list] of Object.entries(msg.d)) {
        const map = worldDrones(key), dseen = new Set();
        for (const d of list) {
          dseen.add(d.id);
          let o = map.get(d.id);
          if (!o) map.set(d.id, (o = { M: Float64Array.from(d.m), spin: Math.random() * 6 }));
          o.target = Float64Array.from(d.m);
        }
        for (const id of map.keys()) if (!dseen.has(id)) map.delete(id);
      }
      for (const key of drones.keys()) if (!(key in msg.d)) drones.delete(key);
      const had = pickups[me.w];
      pickups = msg.k || {};
      had?.forEach((up, i) => up && pickups[me.w]?.[i] === false && hear('pickup', me.w, pos(view.L.pickups[i].M), 0.7));
      break;
    }
    case 'shot': {
      const r = remotes.get(msg.id);
      msg.frames.forEach((b, i) =>
        bullets.push({ w: msg.w, B: Float64Array.from(b), age: 0, owner: msg.id, bid: `${msg.bid}.${i}`, wep: msg.wep, rgb: r ? r.rgb : WHITE }));
      if (msg.frames.length) hear(WEAPONS[msg.wep] ? msg.wep : 'shot', msg.w, pos(msg.frames[0]), 0.8);
      break;
    }
    case 'boom':
    case 'rail':
      onWeaponMsg(msg);
      break;
    case 'gone':
      bullets = bullets.filter((b) => b.bid !== msg.bid);
      break;
    case 'pop':
      explode(msg.w, Float64Array.from(msg.m), [1, 0.4, 0.5]);
      hear('pop', msg.w, getWorld(msg.w).sp.lift(pos(msg.m), DRONE.height * getWorld(msg.w).W.scale));
      break;
    case 'died':
      die(msg);
      break;
    case 'hc':
      // the server confirms a hit; local npc hits already showed one
      if (msg.kill || performance.now() - localHitT > 250) hitMark(!!msg.kill);
      if (msg.kill) sfx('hit', 1.2);
      break;
    case 'feed':
      hud.addFeed(msg);
      break;
    case 'leave':
      remotes.delete(msg.id);
      break;
    case 'picked':
      me.hp = msg.hp;
      if (pickups[msg.w]) pickups[msg.w][msg.id] = false;
      flash(0.7, '#5cff8a');
      sfx('pickup');
      break;
  }
}

// ---------------------------------------------------------------- input

const keys = new Set();
let firing = false;
addEventListener('keydown', (e) => {
  if (e.code === 'Tab') e.preventDefault();
  if (document.activeElement?.tagName === 'INPUT') return;
  keys.add(e.code);
});
addEventListener('keyup', (e) => keys.delete(e.code));
addEventListener('blur', () => { keys.clear(); firing = false; });
canvas.addEventListener('mousedown', (e) => {
  if (e.button !== 0 || !playing || me.dead) return;
  firing = true;
  if (me.fireT <= 0) fire();
});
addEventListener('mouseup', () => (firing = false));
addEventListener('mousemove', (e) => {
  if (!playing || me.dead || document.pointerLockElement !== canvas) return;
  const s = 0.0022 * settings.sens;
  me.M = mul(me.M, view.sp.rot(0, 2, e.movementX * s));
  me.pitch = Math.max(-1.5, Math.min(1.5, me.pitch - e.movementY * s));
});

// ---------------------------------------------------------------- simulation

function camera() {
  const sp = view.sp;
  if (death) return deathCamera();
  return mul(mul(me.M, sp.trans(1, view.dim.eye + me.y)), sp.rot(1, 2, me.pitch));
}

// Up and back from where I died, looking down at the spot — or toward the
// killer when they're in this world. Eases out from the eye over ~0.8 s.
function deathCamera() {
  const sp = view.sp, sc = view.W.scale, D = death;
  const e = 1 - (1 - Math.min(1, (DEATH_T - me.deadT) / 0.8)) ** 3;
  const h = view.dim.eye + D.y + 0.75 * sc * e;
  return mul(mul(mul(mul(D.M, sp.rot(0, 2, D.yaw)), sp.trans(2, D.back * e)), sp.trans(1, h)), sp.rot(1, 2, -D.pitch * e));
}

// steer the death cam: face the killer if visible here, else drift round the spot
function updateDeathCam(dt) {
  const sp = view.sp, sc = view.W.scale, D = death, k = remotes.get(D.by);
  let yaw = D.yaw + dt * 0.35, pitch = 0.85;
  if (k?.M && k.w === me.w && !k.dead && D.by !== myId) {
    const q = sp.apply(sp.inv(D.M), pos(k.M));
    yaw = Math.atan2(q[0], -q[2]);
    pitch = 0.6;
  }
  const dy = Math.atan2(Math.sin(yaw - D.yaw), Math.cos(yaw - D.yaw));
  D.yaw += dy * Math.min(1, dt * 5);
  D.pitch += (pitch - D.pitch) * Math.min(1, dt * 4);
  // back off as far as 1 unit, but not into scenery
  let back = 1 * sc;
  const F = mul(D.M, sp.rot(0, 2, D.yaw));
  while (back > 0.1 * sc && solidAt(sp, view.T, sp.lift(pos(mul(F, sp.trans(2, back))), 0.05 * sc), sc)) back -= 0.1 * sc;
  D.back = back;
}

// play a sound at world point p, if it is in the listener's world
function hear(kind, w, p, vol = 1) {
  if (w === me.w) sfxAt(kind, view.sp, view.sp.inv(camera()), p, view.W.scale, vol);
}
const centerOf = (v, M, y = 0) => v.sp.lift(pos(M), y + v.dim.body);

function explode(w, M, rgb, n = 18) {
  const v = getWorld(w), sp = v.sp;
  for (let i = 0; i < n; i++) {
    const S = mul(mul(mul(M, sp.trans(1, DRONE.height * v.W.scale)), sp.rot(0, 2, Math.random() * 6.3)), sp.rot(1, 2, Math.random() * 3 - 1.5));
    sparks.push({ w, B: S, age: 0, life: 0.4 + Math.random() * 0.4, v: (1 + Math.random() * 2) * v.W.scale, rgb });
  }
}

function approach(sp, obj, rate, scale) {
  if (!obj.target) return;
  if (sp.dist(pos(obj.M), pos(obj.target)) > 1.5 * scale) { obj.M = obj.target.slice(); return; }
  const a = Math.min(1, rate);
  for (let i = 0; i < 16; i++) obj.M[i] += (obj.target[i] - obj.M[i]) * a;
  sp.planeFix(obj.M);
}

function move(dt) {
  const sp = view.sp, d = view.dim, from = pos(me.M);
  const fwd = (keys.has('KeyW') || keys.has('ArrowUp') ? 1 : 0) - (keys.has('KeyS') || keys.has('ArrowDown') ? 1 : 0);
  const side = (keys.has('KeyD') ? 1 : 0) - (keys.has('KeyA') ? 1 : 0);
  const turn = (keys.has('ArrowRight') ? 1 : 0) - (keys.has('ArrowLeft') ? 1 : 0);
  if (turn) me.M = mul(me.M, sp.rot(0, 2, turn * 2.2 * dt));
  if (fwd || side) {
    const step = (d.speed * dt) / Math.hypot(fwd, side);
    const tryMove = (sx, sz) => {
      const N = sp.planeFix(mul(mul(me.M, sp.trans(0, sx)), sp.trans(2, -sz)));
      if (!walkable(sp, view.T, pos(N), view.W.scale) || blocked(view, pos(N))) return false;
      me.M = N;
      return true;
    };
    if (!tryMove(side * step, fwd * step)) tryMove(side * step, 0) || tryMove(0, fwd * step);
    const h = hop(view, from, me.M);
    if (h) {
      me.y *= h.k; me.vy *= h.k;
      enterWorld(h.dest, h.M);
      announce(view);
      sfx('portal');
    }
  }
  if (keys.has('Space') && me.y === 0) me.vy = d.jump;
}

function update(dt) {
  const w0 = me.w, p0 = pos(me.M);
  if (me.dead) {
    me.deadT -= dt;
    updateDeathCam(dt);
    hud.deathCountdown(me.deadT);
    if (me.deadT <= 0) respawn();
  } else if (playing) {
    move(dt);
    if (firing && me.fireT <= 0) fire();
  }
  protT = Math.max(0, protT - dt);
  hud.shield(protT > 0 ? 0.35 + 0.65 * protT / SPAWN_PROT : 0);
  me.fireT -= dt;
  updateWeapons(dt);
  const sp = view.sp, d = view.dim;
  sp.planeFix(me.M);
  if (!me.dead) {
    me.vy -= d.grav * dt;
    me.y = Math.max(0, me.y + me.vy * dt);
    if (me.y === 0) me.vy = Math.max(0, me.vy);
  }
  feet(me.w === w0 && !me.dead ? sp.dist(p0, pos(me.M)) / view.W.scale : 0, me.y, me.vy);
  updateHum();

  for (const r of remotes.values()) if (r.M) approach(getWorld(r.w).sp, r, dt * 12, getWorld(r.w).W.scale);
  for (const [key, map] of drones) {
    const v = getWorld(key);
    for (const dr of map.values()) { approach(v.sp, dr, dt * 10, v.W.scale); dr.spin += dt * 2; }
  }

  const myC = centerOf(view, me.M, me.y);
  for (const b of bullets) {
    const v = getWorld(b.w), bsp = v.sp, sc = v.W.scale, wep = WEAPONS[b.wep] || WEAPONS.rifle, b0 = pos(b.B);
    if (wep.splash) { stepRocket(b, dt); if (!b.dead) bulletHop(b, b0); continue; }
    b.B = bsp.renorm(mul(b.B, bsp.trans(2, -wep.speed * sc * dt)));
    b.age += dt;
    if (bulletHop(b, b0)) continue;
    const bp = pos(b.B);
    if (solidAt(bsp, v.T, bp, sc)) {
      b.dead = true;
      sparks.push({ w: b.w, B: b.B, age: 0, life: 0.15, v: 0, rgb: b.rgb });
      continue;
    }
    if (b.owner === myId) {
      for (const [id, dr] of worldDrones(b.w))
        if (bsp.dist(bp, bsp.lift(pos(dr.M), DRONE.height * sc)) < DRONE.radius * sc) {
          net({ t: 'npc', kind: 'drone', id, w: b.w, wep: b.wep, dmg: wep.dmg, bid: b.bid });
          b.dead = true;
          explode(b.w, dr.M, [1, 0.9, 0.5], 6);
          hitMark();
          break;
        }
      if (!b.dead)
        for (const [id, r] of remotes)
          if (r.bot && !r.dead && r.M && r.w === b.w && bsp.dist(bp, centerOf(v, r.M, r.y)) < v.dim.hitR) {
            net({ t: 'npc', kind: 'bot', id, w: b.w, wep: b.wep, dmg: wep.dmg, bid: b.bid });
            b.dead = true;
            hitMark();
            break;
          }
    }
    if (!b.dead && b.w === me.w && (b.owner !== myId || b.age > 0.4) && sp.dist(bp, myC) < d.hitR &&
        takeHit({ t: 'hit', by: b.owner, wep: b.wep, dmg: wep.dmg, bid: b.bid }, pos(mul(b.B, bsp.trans(2, 0.4 * sc)))))
      b.dead = true;
  }
  bullets = bullets.filter((b) => !b.dead && b.age < (WEAPONS[b.wep] || WEAPONS.rifle).life);

  for (const [id, dr] of worldDrones(me.w))
    if (!me.hurt.has(id) && sp.dist(sp.lift(pos(dr.M), DRONE.height * view.W.scale), myC) < (DRONE.radius + 0.05) * view.W.scale &&
        takeHit({ t: 'hit', wep: 'drone', drone: id, w: me.w }, pos(dr.M), 0.8))
      me.hurt.add(id);

  pickT -= dt;
  const pk = me.hp < 100 && pickT <= 0 && !me.dead ? view.pickupNear(pickups[me.w], me.M) : -1;
  if (pk >= 0) { net({ t: 'pickup', w: me.w, id: pk }); pickT = 0.4; }

  for (const s of sparks) { s.B = mul(s.B, getWorld(s.w).sp.trans(2, -s.v * dt)); s.age += dt; }
  sparks = sparks.filter((s) => s.age < s.life);

  hudDt += dt;
  netT -= dt;
  if (netT <= 0) {
    netT = 0.05;
    net({ t: 's', m: Array.from(me.M), pitch: me.pitch, y: me.y, wep: me.wep, dead: me.dead });
  }
}
let netT = 0;

// drone hum follows the nearest drone (curvature-aware falloff, see audio.js)
function updateHum() {
  const sp = view.sp, Vc = sp.inv(camera());
  let best = null;
  for (const dr of worldDrones(me.w).values()) {
    const s = spatial(sp, Vc, sp.lift(pos(dr.M), DRONE.height * view.W.scale), view.W.scale);
    if (!best || s.vol > best.vol) best = s;
  }
  droneHum(best ? best.vol : 0, best?.pan);
}

// ---------------------------------------------------------------- draw

// Draw everything in world v as seen through view matrix V.
// sign = -1 is the spherical long-way-round pass; clip limits drawing to one
// side of a plane (used for portal views).
function renderWorld(v, V, sign, clip = null) {
  beginPass(v, V, sign, clip);
  v.drawStatic();
  const m = v.meshes, sp = v.sp, sc = v.W.scale;
  for (const r of remotes.values())
    if (r.M && r.w === v.key && !r.dead) draw(m.avatar, mul(r.M, sp.trans(1, r.y)), r.rgb);
  if (sign < 0 && v === view && !clip && !me.dead) draw(m.avatar, mul(me.M, sp.trans(1, me.y)), hexRGB(myColor));
  for (const d of worldDrones(v.key).values()) {
    const bob = Math.sin(d.spin * 1.7) * 0.02 * sc;
    draw(m.drone, mul(mul(d.M, sp.trans(1, DRONE.height * sc + bob)), sp.rot(0, 2, d.spin)), WHITE);
  }
  v.drawPickups(pickups[v.key], performance.now() / 1000);
  for (const b of bullets) if (b.w === v.key) draw(m.bullet, b.B, b.rgb, { glow: 1 });
  for (const s of sparks) if (s.w === v.key) draw(m.bullet, s.B, s.rgb, { glow: 1 });
  drawWeaponFx(v);
}

let V = null;
function render() {
  const [w, h] = resize();
  setFov(settings.fov, w, h);
  const W = view.W;
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);
  gl.enable(gl.DEPTH_TEST);
  const C = camera();
  V = view.sp.inv(C);
  drawSky(view, C, V);
  for (const sign of W.K > 0 ? [1, -1] : [1]) renderWorld(view, V, sign);
  renderPortals(view, C, V, renderWorld);
  drawWeapons();
  drawHUD(C);
}

// ---------------------------------------------------------------- HUD

const mm = $('minimap').getContext('2d');
function mapXY(p) {
  // Poincaré disk (H), stereographic (S), scaled plane (E); forward is up
  const W = view.W;
  if (W.K === 0) return [p[0] / W.mapR, p[2] / W.mapR];
  const k = W.K > 0 ? 0.42 : 1;
  const d = 1 + p[3];
  if (d < 0.05) return null;
  return [(p[0] / d) * k, (p[2] / d) * k];
}

function drawMinimap() {
  const S = 190, Rr = S / 2 - 4, sp = view.sp, W = view.W;
  mm.setTransform(2, 0, 0, 2, 0, 0);
  mm.clearRect(0, 0, S, S);
  mm.save();
  mm.beginPath();
  mm.arc(S / 2, S / 2, Rr, 0, 2 * Math.PI);
  mm.fillStyle = 'rgba(15,8,25,0.55)';
  mm.fill();
  mm.clip();
  const Vp = sp.inv(me.M), here = pos(me.M);
  const toS = (pt) => { const m = mapXY(sp.apply(Vp, pt)); return m && [S / 2 + m[0] * Rr, S / 2 + m[1] * Rr]; };
  mm.strokeStyle = 'rgba(255,244,220,0.45)';
  mm.lineWidth = 0.8;
  mm.beginPath();
  for (const t of view.T.tiles) {
    if (sp.dist(pos(t.M), here) > W.mapR) continue;
    for (const seg of t.edges) {
      let prev = null;
      for (const pt of seg) {
        const s = toS(pt);
        if (s && prev) { mm.moveTo(prev[0], prev[1]); mm.lineTo(s[0], s[1]); }
        prev = s;
      }
    }
  }
  mm.stroke();
  minimapPortals(mm, view, toS);
  const dot = (pt, col, r) => { const s = toS(pt); if (!s) return; mm.fillStyle = col; mm.beginPath(); mm.arc(s[0], s[1], r, 0, 7); mm.fill(); };
  for (const s of view.L.pickups) if (pickups[me.w]?.[s.id]) dot(pos(s.M), '#5cff8a', 3.5);
  for (const d of worldDrones(me.w).values()) dot(pos(d.M), '#ff4d6d', 3);
  for (const r of remotes.values()) if (r.M && r.w === me.w && !r.dead) dot(pos(r.M), r.color, 4);
  mm.restore();
  mm.fillStyle = myColor;
  mm.beginPath();
  mm.moveTo(S / 2, S / 2 - 7); mm.lineTo(S / 2 - 5, S / 2 + 5); mm.lineTo(S / 2 + 5, S / 2 + 5);
  mm.fill();
}

// Floating HTML labels: call tag() per label each frame, then flushTags().
// Labels behind scenery are hidden (hud.labelHidden samples the sight line).
let tagN = 0, tagC = null;
function tag(p, text, color, key = text) {
  const s = toScreen(p);
  if (!s || hud.labelHidden(key, view, tagC, p)) return;
  const box = $('tags');
  if (box.children.length <= tagN) { const d = document.createElement('div'); d.className = 'tag hud'; box.append(d); }
  const el = box.children[tagN++];
  el.style.display = 'block';
  el.style.left = `${s[0]}px`;
  el.style.top = `${s[1]}px`;
  el.style.color = color;
  el.textContent = text;
}
function flushTags() {
  const box = $('tags');
  for (let i = tagN; i < box.children.length; i++) box.children[i].style.display = 'none';
  tagN = 0;
}

let hudDt = 0; // sim time since the last HUD draw (advanced in update)
function drawHUD(C) {
  drawMinimap();
  hud.drawStats(me, myName);
  hud.drawOverlay(hudDt, me, view.sp, recoil(), me.dead);
  hudDt = 0;

  const sp = view.sp, sc = view.W.scale;
  tagC = C;
  for (const [id, r] of remotes) {
    if (!r.M || r.w !== me.w || r.dead) continue;
    const p = sp.apply(mul(V, r.M), sp.fermi(0, 0.4 * sc + r.y, 0));
    if (sp.dist(p, ORIGIN) > Math.min(view.W.cull * 0.7, 7 * sc)) continue;
    tag(p, `${r.name} ${'▮'.repeat(Math.max(0, Math.ceil(r.hp / 25)))}`, r.color, `p${id}`);
  }
  portalTags(view, V, tag);
  flushTags();

  const show = keys.has('Tab');
  hud.drawScores(show, show ? [{ name: myName, color: myColor, score: me.score, kills: me.kills, deaths: me.deaths, w: me.w, me: true }, ...remotes.values()] : []);
}

let flashT = 0;
function flash(a, col = '#ff2a2a') { $('flash').style.background = `radial-gradient(transparent 40%, ${col})`; $('flash').style.opacity = a; clearTimeout(flashT); flashT = setTimeout(() => ($('flash').style.opacity = 0), 120); }

// ---------------------------------------------------------------- menu & loop

try { myName = localStorage.getItem('hypo-name') || ''; } catch { /* storage blocked */ }
$('name').value = myName;

function start(key) {
  myName = $('name').value.trim().slice(0, 16) || 'anon';
  try { localStorage.setItem('hypo-name', myName); } catch { /* storage blocked */ }
  if (!me) { newPlayer(key); connect(); }
  else if (me.w !== key) enterWorld(key);
  resume();
}
const lock = () => { try { canvas.requestPointerLock?.()?.catch?.(() => {}); } catch { /* needs a gesture */ } };
function resume() {
  wantPlay = true;
  $('menu').style.display = 'none';
  document.body.classList.add('playing');
  playing = true;
  lock();
}
$('resume').onclick = resume;
canvas.addEventListener('click', () => { if (playing && document.pointerLockElement !== canvas) lock(); });
document.addEventListener('pointerlockchange', () => {
  if (document.pointerLockElement === canvas) return;
  if (wantPlay) { playing = false; wantPlay = false; firing = false; $('resume').style.display = 'inline-block'; $('menu').style.display = 'flex'; document.body.classList.remove('playing'); refreshMenu(start); }
});

let last = performance.now();
function frame(now) {
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  if (me) { update(dt); render(); }
  requestAnimationFrame(frame);
}

if (!gl || !main) $('menu-error').textContent = 'This game needs WebGL2.';
else {
  initSettings(settings, (s) => setVolume(s.vol));
  initWeapons({
    get me() { return me; }, get view() { return view; }, get myId() { return myId; }, get myColor() { return myColor; },
    get playing() { return playing; }, get bullets() { return bullets; }, get sparks() { return sparks; },
    remotes, worldDrones, net, camera, centerOf, flash, explode, takeHit, hitMark,
  });
  refreshMenu(start);
  const auto = new URLSearchParams(location.search).get('world');
  if (auto && WORLDS[auto]) start(auto);
  requestAnimationFrame(frame);
}

// console debugging: hypo.me, hypo.view, …
window.hypo = { get me() { return me; }, get view() { return view; }, get bullets() { return bullets; }, get pickups() { return pickups; }, get myId() { return myId; }, drones, remotes, keys, net, onMsg, settings, enterWorld, getWorld, mul, pos, fire, selectWeapon,
  step(dt = 1 / 60, n = 1) { for (let i = 0; i < n; i++) update(dt); render(); } };
