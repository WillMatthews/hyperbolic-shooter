import { WORLDS, ORIGIN, solidAt, mul, pos, fmtK } from './geom.js';
import { ARSENAL, ITEMS, newKit, useful } from './shared.js';
import { gl, canvas, main, beginPass, draw, resize, setFov, toScreen, R } from './render.js';
import { postBegin, postEnd, postInfo } from './post.js';
import { clearFx, gibs } from './fx.js';
import { getWorld } from './world.js';
import { sfx, sfxAt, setVolume, setAmbience, feet } from './audio.js';
import { initWeapons, fireWeapon as fire, selectWeapon, stepRocket, onWeaponMsg, updateWeapons, drawWeaponFx, drawWeapons, recoil, onInventory, itemGun } from './weapons.js';
import { hop, bulletHop, blocked, renderPortals, portalTags, minimapPortals, announce } from './portals.js';
import { drawSky } from './sky.js';
import * as hud from './hud.js';
import { initSettings, refreshMenu } from './menu.js';
import { initAnnouncer, onAnnounce, setAnnouncer, joined, announcerDebug } from './announcer.js';
import { pmove, applyKnock, speedQu } from './movement.js';
import { createClock, sample, trim, lean, r6 } from './netcode.js';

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
let bullets = [];                           // {w, B, age, owner, bid, rgb, wep}
let pickups = {};                           // world key → [available, …] per layout item site
let pickT = 0;                              // throttles pickup requests
let ws = null, playing = false, wantPlay = false;
const settings = { sens: 1, fov: 100, vol: 0.8, dmgnums: 1, announcer: 1, bloom: 1 };
const DEATH_T = 2.5, SPAWN_PROT = 1;
let death = null;                           // death cam: {M, y, by, yaw, pitch}
let protT = 0;                              // spawn protection left
let localHitT = 0;                          // last local hit marker (dedupes the server's 'hc')
const clock = createClock();                // server clock estimate; remotes render at clock.renderTime()
let hurtT = 0;                              // throttles feedback for server-resolved damage


function enterWorld(key, M) {
  view = getWorld(key);
  me.w = key;
  me.M = M || view.randomSpawn();
  $('world-label').innerHTML = `<b>${view.W.name}</b> &nbsp; K = ${fmtK(view.W)}`;
  document.body.style.background = `rgb(${view.W.sky.map((x) => x * 255).join(',')})`;
  setAmbience(key);
  net({ t: 'world', w: key });
}

function newPlayer(key) {
  me = { w: key, M: null, pitch: 0, y: 0, vy: 0, vx: 0, vz: 0, score: 0, kills: 0, deaths: 0, fireT: 0, wep: 'mg', dead: false, deadT: 0, ...newKit() };
  bullets = []; clearFx();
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
  explode(me.w, me.M, hexRGB(myColor), me.y);
  flash(1);
  sfx('die');
  me.dead = true; me.deadT = DEATH_T; firing = false;
  const r = remotes.get(msg.by);
  death = { M: me.M.slice(), y: me.y, by: msg.by, yaw: 0, pitch: 0.6, back: 0 };
  const self = msg.by === myId;
  hud.showDeath(self ? 'YOU FRAGGED YOURSELF' : `FRAGGED BY ${(r?.name || msg.byName || '?').toUpperCase()}`, `— ${hud.wepName(msg.wep)} —`);
}

// Report damage to myself (victims self-report). from: world point it came
// from, used when the attacker isn't standing in my world (or for splash).
function takeHit(msg, from, amount = 0.6) {
  if (me.dead || protT > 0) return false;
  net(msg);
  hurt(msg.by, msg.wep, amount, from);
  return true;
}
// pain feedback: red flash, grunt, and an arc pointing at the source
function hurt(by, wep, amount, from) {
  flash(amount);
  sfx('hurt');
  const r = remotes.get(by);
  const src = wep !== 'rl' && r?.M && r.w === me.w && !r.dead ? centerOf(view, r.M, r.y) : from;
  if (src) hud.hurtFrom(me.w, src);
}
// My shot hit player `id` for dmg at world point p (in my world): marker, beep
// pitched by damage, floating number. The server's 'hc' for it is then skipped.
function confirmHit(id, dmg, p) {
  hud.hitMarker(false);
  localHitT = performance.now();
  sfx('hit', 1, 0, dmg);
  if (settings.dmgnums && p) hud.damageNumber(id, me.w, p, dmg);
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
// hitscan claims carry the render time they were judged at, for lag compensation
const net = (msg) => {
  if (msg.t === 'fire' && msg.rt == null) msg.rt = Math.round(clock.renderTime());
  return ws && ws.readyState === 1 && ws.send(JSON.stringify(msg));
};
const geoOf = (w) => WORLDS[w] && { sp: getWorld(w).sp, sc: WORLDS[w].scale };

function onMsg(msg) {
  switch (msg.t) {
    case 'welcome':
      myId = msg.id; myColor = msg.color;
      joined();
      break;
    case 'snap': {
      // spatial state goes into a per-player buffer, rendered interpolated (see interpolate())
      clock.onSnap(msg.ts);
      const seen = new Set();
      for (const p of msg.p) {
        if (p.id === myId) { me.hp = p.hp; me.score = p.score; me.kills = p.kills || 0; me.deaths = p.deaths; continue; }
        seen.add(p.id);
        let r = remotes.get(p.id);
        if (!r) remotes.set(p.id, (r = { buf: [], M: null, w: null, dead: false }));
        Object.assign(r, { name: p.name, color: p.color, rgb: hexRGB(p.color), hp: p.hp, score: p.score, kills: p.kills || 0, deaths: p.deaths, bot: p.bot, wep: p.wep });
        if (r.buf.length && r.buf.at(-1).ts >= msg.ts) r.buf.length = 0;
        const g = geoOf(p.w);
        r.buf.push({ ts: msg.ts, m: g && p.m ? g.sp.planeFix(Float64Array.from(p.m)) : null, y: +p.y || 0, pitch: +p.pitch || 0, w: p.w, dead: !!p.dead });
        if (!r.w) interpolate(r, msg.ts);
      }
      for (const id of remotes.keys()) if (!seen.has(id)) remotes.delete(id);
      const had = pickups[me.w];
      pickups = msg.k || {};
      had?.forEach((up, i) => up && pickups[me.w]?.[i] === false && hear(itemSound(view.L.pickups[i].kind), me.w, pos(view.L.pickups[i].M), 0.7));
      break;
    }
    case 'shot': {
      const r = remotes.get(msg.id);
      msg.frames.forEach((b, i) =>
        bullets.push({ w: msg.w, B: Float64Array.from(b), age: 0, owner: msg.id, bid: `${msg.bid}.${i}`, wep: msg.wep, rgb: r ? r.rgb : WHITE }));
      if (msg.frames.length) hear(msg.wep === 'rl' ? 'rl' : 'shot', msg.w, pos(msg.frames[0]), 0.8);
      break;
    }
    case 'boom':
    case 'fire':
      onWeaponMsg(msg);
      break;
    case 'gone':
      bullets = bullets.filter((b) => b.bid !== msg.bid);
      break;
    case 'died':
      die(msg);
      break;
    case 'pong':
      clock.onPong(msg.c, msg.ts);
      break;
    case 'hurt': {
      // damage the server resolved (bot hitscan, lag-compensated claims): feedback only, hp comes in the snapshot
      if (me.dead) break;
      const now = performance.now();
      if (now - hurtT > 150) { hurtT = now; flash(Math.min(0.8, 0.25 + msg.dmg / 80)); sfx('hurt'); }
      const r = remotes.get(msg.by);
      const src = r?.M && r.w === me.w && !r.dead ? centerOf(view, r.M, r.y) : msg.w === me.w && msg.p;
      if (src) hud.hurtFrom(me.w, src);
      break;
    }
    case 'hc': {
      // the server confirms a hit; my own hitscan/splash-on-bot hits already showed one
      const r = remotes.get(msg.id);
      if (msg.kill) { hud.hitMarker(true); sfx('kill'); }
      else if (performance.now() - localHitT > 250)
        confirmHit(msg.id, msg.dmg, r?.M && r.w === me.w ? centerOf(view, r.M, r.y) : null);
      break;
    }
    case 'feed':
      hud.addFeed(msg);
      break;
    case 'announce':
      onAnnounce(msg);
      break;
    case 'leave':
      remotes.delete(msg.id);
      break;
    case 'picked': {
      if (pickups[msg.w]) pickups[msg.w][msg.id] = false;
      const it = ITEMS[msg.kind];
      flash(0.5, it?.type === 'armor' ? (msg.kind === 'ra' ? '#ff4a3a' : '#ffd23a') : msg.kind === 'mh' ? '#4a8cff' : it?.type === 'health' ? '#5cff8a' : '#fff2c0');
      sfx(itemSound(msg.kind));
      break;
    }
    case 'inv': {
      // my inventory, from the server: on pickups, armour damage, respawn, rejected shots
      const had = me.has;
      me.hp = msg.hp; me.armor = msg.armor; me.ammo = msg.ammo;
      me.has = Object.fromEntries(msg.has.map((k) => [k, true]));
      onInventory(had);
      break;
    }
  }
}

// ---------------------------------------------------------------- input

const keys = new Set();
let firing = false;
addEventListener('keydown', (e) => {
  if (e.code === 'Tab') e.preventDefault();
  if (document.activeElement?.tagName === 'INPUT') return;
  if (e.code === 'Backquote' && !e.repeat) hud.toggleSpeedo();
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

const itemSound = (kind) => (kind === 'mh' ? 'mega' : ITEMS[kind]?.type || 'health');

// play a sound at world point p, if it is in the listener's world
function hear(kind, w, p, vol = 1) {
  if (w === me.w) sfxAt(kind, view.sp, view.sp.inv(camera()), p, view.W.scale, vol);
}
const centerOf = (v, M, y = 0) => v.sp.lift(pos(M), y + v.dim.body);

// death effect (fx.js): sparks, a burst of the player's colour, small gibs
function explode(w, M, rgb, y = 0) {
  const v = getWorld(w);
  gibs(w, mul(M, v.sp.trans(1, y)), rgb, v.dim.body);
}

// Show remote r as it was at server time t: geodesic interpolation between
// the bracketing snapshots, snapping across portals and respawns.
function interpolate(r, t) {
  trim(r.buf, t, 1000);
  const s = sample(r.buf, t, geoOf);
  if (!s) return;
  if (s.w !== r.w && r.w) { // changed world
    if (r.M) hear('portal', r.w, pos(r.M), 0.8);
    if (s.M) hear('portal', s.w, pos(s.M), 0.8);
  }
  if (s.dead && !r.dead && r.M && r.w === s.w) explode(r.w, r.M, r.rgb, r.y);
  Object.assign(r, s);
}

// Input → movement.js (Q3 pmove). Runs without input while the menu is up so
// you still fall and slide to a stop.
function move(dt) {
  const sp = view.sp, on = (k) => playing && keys.has(k);
  const turn = (on('ArrowRight') ? 1 : 0) - (on('ArrowLeft') ? 1 : 0);
  if (turn) me.M = mul(me.M, sp.rot(0, 2, turn * 2.2 * dt));
  const cmd = playing && {
    fwd: (on('KeyW') || on('ArrowUp') ? 1 : 0) - (on('KeyS') || on('ArrowDown') ? 1 : 0),
    side: (on('KeyD') ? 1 : 0) - (on('KeyA') ? 1 : 0),
    jump: on('Space'),
  };
  const ev = pmove(view, me, dt, cmd || null);
  if (ev.pad) sfx('pad');
  if (ev.hop) {
    enterWorld(ev.hop.dest, ev.hop.M);
    announce(view);
    sfx('portal');
  }
}

function update(dt) {
  const w0 = me.w, p0 = pos(me.M);
  if (me.dead) {
    me.deadT -= dt;
    updateDeathCam(dt);
    hud.deathCountdown(me.deadT);
    if (me.deadT <= 0) respawn();
  } else {
    move(dt);
    if (playing && firing && me.fireT <= 0) fire();
  }
  protT = Math.max(0, protT - dt);
  hud.shield(protT > 0 ? 0.35 + 0.65 * protT / SPAWN_PROT : 0);
  me.fireT -= dt;
  updateWeapons(dt);
  const sp = view.sp, d = view.dim;
  sp.planeFix(me.M);
  feet(me.w === w0 && !me.dead ? sp.dist(p0, pos(me.M)) / view.W.scale : 0, me.y, me.vy);

  clock.tick(dt);
  const rt = clock.renderTime();
  for (const r of remotes.values()) interpolate(r, rt);

  // projectiles: rockets only now (anyone's, bots' included); hitscan has no bullets
  for (const b of bullets) {
    const b0 = pos(b.B);
    stepRocket(b, dt);
    if (!b.dead) bulletHop(b, b0);
  }
  bullets = bullets.filter((b) => !b.dead && b.age < ARSENAL.rl.life);

  hudDt += dt;
  sendState(dt);

  // after the state, so the server judges the pickup from where we are now
  pickT -= dt;
  const pk = pickT <= 0 && !me.dead ? view.pickupNear(pickups[me.w], me.M, (kind) => useful(me, kind)) : -1;
  if (pk >= 0) { net({ t: 'pickup', w: me.w, id: pk }); pickT = 0.25; }
}

// State goes out every frame up to 60 Hz when it changed, and at 10 Hz regardless.
let sendT = 0, lastSent = '', pingT = 0, pings = 0;
function sendState(dt) {
  if (!ws || ws.readyState !== 1) return;
  sendT += dt;
  const s = JSON.stringify({ t: 's', w: me.w, m: lean(me.M), pitch: r6(me.pitch), y: r6(me.y), wep: me.wep, dead: me.dead });
  if (sendT >= 0.1 || (s !== lastSent && sendT >= 1 / 60 - 0.002)) { ws.send(s); lastSent = s; sendT = 0; }
  // clock sync: a burst of pings at first, then one every 2 s
  if ((pingT -= dt) <= 0) { pingT = pings++ < 6 ? 0.25 : 2; net({ t: 'ping', c: performance.now() }); }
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
    if (r.M && r.w === v.key && !r.dead) v.drawAvatar(mul(r.M, sp.trans(1, r.y)), r.rgb);
  if (sign < 0 && v === view && !clip && !me.dead) v.drawAvatar(mul(me.M, sp.trans(1, me.y)), hexRGB(myColor));
  v.drawPickups(pickups[v.key], performance.now() / 1000, itemGun);
  for (const b of bullets) if (b.w === v.key) draw(m.bullet, b.B, b.rgb, { glow: 1 });
  drawWeaponFx(v);
}

let V = null, postSamples = 0; // 0: FXAA in the composite, 4: MSAA + resolve, -1: no post (hypo.postSamples)
// frame timing (hypo.perf()): per-frame ms for update, render sections
const PF = { on: false, rows: [], t: 0, q: [] };
// GPU time per frame from timer queries, filled in when the results arrive
const tq = gl?.getExtension('EXT_disjoint_timer_query_webgl2');
const gpuPoll = () => {
  PF.q = PF.q.filter(([q, r]) => {
    if (!gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) return true;
    if (!gl.getParameter(tq.GPU_DISJOINT_EXT)) r.gpu = gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6;
    gl.deleteQuery(q);
    return false;
  });
};
function gpuBegin(row) {
  if (!tq) return;
  gpuPoll();
  const q = gl.createQuery();
  gl.beginQuery(tq.TIME_ELAPSED_EXT, q);
  PF.q.push([q, row]);
}
const gpuEnd = () => tq && gl.endQuery(tq.TIME_ELAPSED_EXT);
const mark = (k) => { if (!PF.on) return; const n = performance.now(); PF.cur[k] = (PF.cur[k] || 0) + n - PF.t; PF.t = n; };
function render() {
  if (PF.on) PF.t = performance.now();
  const [w, h] = resize();
  setFov(settings.fov, w, h);
  const W = view.W;
  // bloom on: through post.js; off: straight to the canvas (its own MSAA) when
  // the page loaded that way, else post.js with AA only
  const post = postSamples >= 0 && (settings.bloom || !gl.getContextAttributes().antialias) && postBegin(w, h, postSamples);
  R.boost = post && settings.bloom ? 1.7 : 1;
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);
  gl.enable(gl.DEPTH_TEST);
  const C = camera();
  V = view.sp.inv(C);
  drawSky(view, C, V);
  for (const sign of W.K > 0 ? [1, -1] : [1]) renderWorld(view, V, sign);
  mark('world');
  renderPortals(view, C, V, renderWorld);
  mark('portals');
  drawWeapons();
  mark('weapons');
  if (post) postEnd(settings.bloom ? 0.85 : 0);
  mark('post');
  drawHUD(C);
  mark('hud');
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

let mmT = 0;
function drawMinimap() {
  // ~20 Hz is plenty, and the tile-edge loop below allocates nothing
  const now = performance.now();
  if (now - mmT < 50) return;
  mmT = now;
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
  const k = W.K > 0 ? 0.42 : 1;
  for (const t of view.T.tiles) {
    if (sp.dist(pos(t.M), here) > W.mapR) continue;
    for (const seg of t.edges) {
      let px = 0, py = 0, prev = false;
      for (const pt of seg) {
        // mapXY(Vp·pt) inlined
        const x = Vp[0] * pt[0] + Vp[4] * pt[1] + Vp[8] * pt[2] + Vp[12] * pt[3];
        const z = Vp[2] * pt[0] + Vp[6] * pt[1] + Vp[10] * pt[2] + Vp[14] * pt[3];
        const w = Vp[3] * pt[0] + Vp[7] * pt[1] + Vp[11] * pt[2] + Vp[15] * pt[3];
        let mx, my, ok = true;
        if (W.K === 0) { mx = x / w / W.mapR; my = z / w / W.mapR; }
        else { const d = 1 + w; ok = d >= 0.05; mx = (x / d) * k; my = (z / d) * k; }
        if (!ok) { prev = false; continue; }
        const sx = S / 2 + mx * Rr, sy = S / 2 + my * Rr;
        if (prev) { mm.moveTo(px, py); mm.lineTo(sx, sy); }
        px = sx; py = sy; prev = true;
      }
    }
  }
  mm.stroke();
  minimapPortals(mm, view, toS);
  const dot = (pt, col, r) => { const s = toS(pt); if (!s) return; mm.fillStyle = col; mm.beginPath(); mm.arc(s[0], s[1], r, 0, 7); mm.fill(); };
  for (const s of view.L.pickups) if (pickups[me.w]?.[s.id]) { const q = toS(pos(s.M)); if (q) hud.itemIcon(mm, q, s.kind); }
  for (const p of view.L.pads) dot(pos(p.M), '#ff9a30', 3);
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
  hud.speedo(speedQu(view, me));
  hud.drawOverlay(hudDt, me, view.sp, recoil(), me.dead);
  const sp = view.sp, sc = view.W.scale;
  hud.drawDamageNumbers(hudDt, me.w, (p) => toScreen(sp.apply(V, p)));
  hudDt = 0;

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

function tick(dt) {
  const t0 = performance.now();
  if (PF.on) { PF.cur = { gap: t0 - (PF.last || t0) }; PF.last = t0; PF.t = t0; gpuBegin(PF.cur); }
  update(dt);
  mark('update');
  render();
  if (PF.on) { PF.cur.total = performance.now() - t0; PF.rows.push(PF.cur); gpuEnd(); }
}

let last = performance.now();
function frame(now) {
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  if (me) tick(dt);
  requestAnimationFrame(frame);
}

if (!gl || !main) $('menu-error').textContent = 'This game needs WebGL2.';
else {
  initAnnouncer(() => myId);
  initSettings(settings, (s) => { setVolume(s.vol); setAnnouncer(s.announcer); });
  initWeapons({
    get me() { return me; }, get view() { return view; }, get myId() { return myId; }, get myColor() { return myColor; },
    get playing() { return playing; }, get bullets() { return bullets; },
    remotes, net, camera, centerOf, flash, explode, takeHit, confirmHit,
    knock: (from, strength) => applyKnock(view, me, from, strength),
    serverNow: () => clock.serverNow(), renderTime: () => clock.renderTime(),
  });
  refreshMenu(start);
  const auto = new URLSearchParams(location.search).get('world');
  if (auto && WORLDS[auto]) start(auto);
  requestAnimationFrame(frame);
}

// console debugging: hypo.me, hypo.view, …
window.hypo = { clock, serverNow: () => clock.serverNow(), renderTime: () => clock.renderTime(), get me() { return me; }, get view() { return view; }, get bullets() { return bullets; }, get pickups() { return pickups; }, get myId() { return myId; }, remotes, keys, net, onMsg, announcer: announcerDebug, settings, enterWorld, getWorld, mul, pos, fire, selectWeapon,
  vel: () => ({ vx: me.vx, vz: me.vz, vy: me.vy, y: me.y, qu: speedQu(view, me) }),
  knock: (from, strength) => applyKnock(view, me, from, strength),
  step(dt = 1 / 60, n = 1) { for (let i = 1; i < n; i++) update(dt); tick(dt); },
  // hypo.perf(true) starts recording; hypo.perf() stops and returns p50/p90/p99/max ms per section (gpu from timer queries)
  get pf() { return PF; }, postInfo, set postSamples(n) { postSamples = n; },
  perf(start) {
    if (start) { PF.on = true; PF.rows = []; PF.last = 0; PF.heap = performance.memory?.usedJSHeapSize; return 'recording'; }
    PF.on = false;
    if (tq) gpuPoll();
    const out = {}, q = (a, f) => +a[Math.min(a.length - 1, Math.floor(a.length * f))].toFixed(2);
    for (const k of new Set(PF.rows.flatMap(Object.keys))) {
      const a = PF.rows.filter((r) => k in r || k !== 'gpu').map((r) => r[k] || 0).sort((x, y) => x - y);
      out[k] = { p50: q(a, 0.5), p90: q(a, 0.9), p99: q(a, 0.99), max: q(a, 1) };
    }
    return { n: PF.rows.length, ...out };
  } };
