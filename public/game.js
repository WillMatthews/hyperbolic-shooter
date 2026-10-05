import { WORLDS, ORIGIN, solidAt, mul, mulInto, pos, posInto, fmtK } from './geom.js';
import { ARSENAL, ITEMS, newKit, useful, propSig, bodyY, slotToward, ringDist } from './shared.js';
import { gl, canvas, main, beginPass, draw, opts, resize, setFov, toScreen, R } from './render.js';
import { postBegin, postEnd, postInfo } from './post.js';
import { clearFx, gibs } from './fx.js';
import { getWorld, builtWorlds } from './world.js';
import { sfx, sfxAt, setVolume, setAmbience, feet } from './audio.js';
import { initWeapons, fireWeapon as fire, selectWeapon, stepRocket, onWeaponMsg, updateWeapons, drawWeaponFx, drawWeapons, recoil, onInventory, itemGun, killPunch } from './weapons.js';
import { hop, bulletHop, blocked, renderPortals, portalTags, minimapPortals, announce } from './portals.js';
import { drawSky } from './sky.js';
import * as hud from './hud.js';
import * as marks from './marks.js';
import { initSettings, refreshMenu, setSetting } from './menu.js';
import { initCrosshair } from './crosshair.js';
import * as netgraph from './netgraph.js';
import * as lobby from './lobby.js';
import { initSpectate, resetSpectate, updateSpectate, spectateCamera, cycle as specCycle, toggleFree, S as spec, hiddenId, label as specLabel, target as specTarget } from './spectate.js';
import { applyRules, rulesOf, INF_AMMO, TEAM, enemyOf, teamsOn, baseOf } from './modes.js';
import { initAnnouncer, onAnnounce, setAnnouncer, joined, announcerDebug } from './announcer.js';
import { pmove, applyKnock, speedQu, eyeHeight, STYLES } from './movement.js';
import { createClock, sample, trim, lean, r6 } from './netcode.js';
import * as tut from './tutorial.js';

const TUT = tut.T;
const frozen = () => !TUT.on && lobby.frozen(); // the tutorial ignores the server's match phases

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
const settings = { sens: 1, fov: 100, vol: 0.8, dmgnums: 1, announcer: 1, feed: 0, netgraph: 0, move: 0, bloom: 1 };
const DEATH_T = 2.5, SPAWN_PROT = 1;
const FOLLOW_T = 2.5;                       // s after the death cam, watching, before respawning anyway
let death = null;                           // death cam: {M, y, by, yaw, pitch}
let protT = 0;                              // spawn protection left
let localHitT = 0;                          // last local hit marker (dedupes the server's 'hc')
const clock = createClock();                // server clock estimate; remotes render at clock.renderTime()
let hurtT = 0;                              // throttles feedback for server-resolved damage
let askT = 0;                               // when I last asked the server for a respawn point
let myTeam = null;                          // team modes: 'red' | 'blue'
let flags = null, flagT = 0;                // CTF: the snapshot's flags [{t, s, w, c?, m?, r?, F?}], when they came
let teamScore = null;                       // team modes: [red, blue]

const teamMode = () => lobby.M.phase !== 'lobby' && teamsOn(lobby.M.settings);
// the colour a player shows: their team's in team modes, else their own
const shownColor = (team, color) => (team && teamMode() ? TEAM[team].color : color);
const myRGB = () => (myTeam && teamMode() ? TEAM[myTeam].rgb : myAccent());
// a teammate's shots can't hurt me (and mine can't hurt them) with friendly fire off
const immune = (id) => { const r = remotes.get(id); return !!(myTeam && r?.team === myTeam && teamMode() && !lobby.M.settings.friendlyFire); };


function enterWorld(key, M) {
  view = getWorld(key);
  me.w = key;
  me.M = M || view.randomSpawn();
  $('world-label').innerHTML = `<b>${view.W.name}</b> &nbsp; K = ${fmtK(view.W)}`;
  document.body.style.background = `rgb(${view.W.sky.map((x) => x * 255).join(',')})`;
  setAmbience(key);
  net({ t: 'world', w: key });
}

function newPlayer(key, M) {
  me = { w: key, M: null, pitch: 0, y: 0, vy: 0, vx: 0, vz: 0, score: 0, kills: 0, deaths: 0, fireT: 0, wep: 'mg', dead: false, deadT: 0, ...newKit() };
  bullets = []; clearFx();
  enterWorld(key, M);
}

// M: the spawn frame the server picked (spawns.js); a local random one if it never answers
function respawn(M) {
  me.M = M || view.randomSpawn();
  askT = 0;
  me.y = 0; me.vy = 0; me.pitch = 0;
  me.dead = false; death = null;
  resetSpectate();
  protT = SPAWN_PROT;
  hud.hideDeath();
  hud.clearHurts();
}

function askRespawn() {
  const now = performance.now();
  if (!ws || ws.readyState !== 1 || (askT && now - askT > 1000)) return respawn();
  if (!askT) { askT = now; net({ t: 'respawn' }); }
}
const frameOf = (m) => m && view.sp.planeFix(Float64Array.from(m));

// Killed: freeze, explode, and hand the camera to the death cam for DEATH_T.
function die(msg) {
  explode(me.w, me.M, myRGB(), me.y);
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
  if (me.dead || protT > 0 || immune(msg.by)) return false;
  if (TUT.on) tut.tutDamage(me, msg.dmg);
  net(msg);
  hurt(msg.by, msg.wep, amount, from);
  return true;
}
// pain feedback: red flash, grunt, and an arc pointing at the source
function hurt(by, wep, amount, from) {
  flash(amount);
  sfx('hurt');
  const r = remotes.get(by);
  const src = wep !== 'rl' && wep !== 'barrel' && r?.M && r.w === me.w && !r.dead ? centerOf(view, r.M, r.y) : from;
  if (src) hud.hurtFrom(me.w, src);
}
// My shot hit player `id` for dmg at world point p (in my world): marker
// coloured by damage, beep pitched by it (plus a ding for a headshot), the
// victim flinches, floating number. The server's 'hc' for it is then skipped.
function confirmHit(id, dmg, p, head = false) {
  if (TUT.on) tut.tutHit(id, me.wep);
  marks.onHit(dmg, head);
  localHitT = performance.now();
  sfx('hit', 1, 0, dmg);
  if (head) sfx('ding', 0.9);
  flinch(id, myId);
  if (settings.dmgnums && p) hud.damageNumber(id, me.w, p, dmg);
}

// Hit flinch: the remote's avatar tilts away from whoever hit it and flashes
// white for FLINCH_T. My own hits flinch at once; everyone else's arrive as
// the server's 'fl' (mine come back too, and are skipped).
const FLINCH_T = 0.22;
function flinch(id, by, relayed = false) {
  const r = remotes.get(id), now = performance.now();
  if (!r?.M || (relayed && by === myId && now - (r.flinchAt || 0) < 300)) return;
  const a = by === myId ? me : remotes.get(by), v = getWorld(r.w);
  let phi = Math.random() * 2 * Math.PI; // unknown source: some direction
  if (a?.M && a.w === r.w && v) { const q = v.sp.apply(v.sp.inv(r.M), pos(a.M)); phi = Math.atan2(q[0], -q[2]); }
  Object.assign(r, { flinchAt: now, flinchBy: by, flinchPhi: phi });
}
// r's avatar frame and tint, flinching if it was just hit (into shared
// scratch: valid until the next call)
const pose = { F: new Float64Array(16), tint: null, glow: 0 }, poseTint = [0, 0, 0], poseT = new Float64Array(16);
function avatarPose(v, r) {
  const sp = v.sp, F = mulInto(pose.F, r.M, sp.transInto(poseT, 1, r.y)), e = r.flinchAt ? 1 - (performance.now() - r.flinchAt) / (FLINCH_T * 1000) : 0;
  if (e <= 0) { pose.glow = 0; pose.tint = r.rgb; return pose; }
  const k = e * e, phi = r.flinchPhi || 0, w = Math.min(1, 1.2 * e), t = (pose.tint = poseTint);
  mulInto(F, F, sp.rotInto(poseT, 0, 2, phi));
  mulInto(F, F, sp.transInto(poseT, 2, 0.035 * k * v.W.scale));
  mulInto(F, F, sp.rotInto(poseT, 1, 2, 0.32 * k));
  mulInto(F, F, sp.rotInto(poseT, 0, 2, -phi));
  for (let i = 0; i < 3; i++) t[i] = r.rgb[i] + (1 - r.rgb[i]) * w;
  pose.glow = e;
  return pose;
}

// ---------------------------------------------------------------- networking

function connect() {
  if (ws) { ws.onclose = null; ws.close(); }
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  ws = new WebSocket(`${proto}://${location.host}/ws`);
  $('status').textContent = 'connecting…';
  ws.onopen = () => {
    ws.send(JSON.stringify({ t: 'join', name: myName }));
    $('status').textContent = 'online';
  };
  ws.onclose = () => { $('status').textContent = 'disconnected — reload to rejoin'; };
  ws.onmessage = (e) => onMsg(JSON.parse(e.data));
}
// hitscan claims carry the render time they were judged at, for lag compensation
const net = (msg) => {
  if (TUT.on) return false; // the tutorial is offline
  if (msg.t === 'fire' && msg.rt == null) msg.rt = Math.round(clock.renderTime());
  return ws && ws.readyState === 1 && ws.send(JSON.stringify(msg));
};
const geoOf = (w) => WORLDS[w] && { sp: getWorld(w).sp, sc: WORLDS[w].scale };

// messages that make sense before I'm in the match
const LOBBY_MSGS = new Set(['welcome', 'lobby', 'spawn', 'spectate', 'chat', 'feed', 'pong']);
function onMsg(msg) {
  if ((!me || TUT.on) && !LOBBY_MSGS.has(msg.t)) return;
  // a match starting with me in it pulls me out of the tutorial
  if (TUT.on && (msg.t === 'spawn' || msg.t === 'spectate')) { if (msg.re) return; quitTutorial(); }
  switch (msg.t) {
    case 'welcome':
      myId = msg.id; myColor = msg.color;
      for (const v of builtWorlds()) // generation must match the server's (barrels go by id)
        if (msg.props?.[v.key] && propSig(v.L.props) !== msg.props[v.key]) console.warn(`hypo: props in ${v.key} differ from the server's`);
      lobby.refresh();
      break;
    case 'lobby': {
      const prev = lobby.onLobby(msg);
      myColor = lobby.M.clients.find((c) => c.id === myId)?.color || myColor;
      onPhase(prev);
      break;
    }
    case 'spawn':
      // a respawn may be in another world (CTF: back at the base)
      if (msg.re) { if (me?.dead && !me.spec) { if (msg.w !== me.w) enterWorld(msg.w); respawn(frameOf(msg.m)); } break; }
      myTeam = msg.team || null;
      applyRules(msg.settings);
      play(msg.w, msg.m);
      break;
    case 'spectate':
      spectate();
      break;
    case 'chat':
      lobby.onChat(msg);
      if (me && !msg.sys) hud.addFeed({ text: `${msg.name}: ${msg.text}`, kind: 'chat' });
      break;
    case 'snap': {
      // spatial state goes into a per-player buffer, rendered interpolated (see interpolate())
      clock.onSnap(msg.ts);
      netgraph.snap();
      const seen = new Set();
      for (const p of msg.p) {
        if (p.id === myId) { me.hp = p.hp; me.score = p.score; me.kills = p.kills || 0; me.deaths = p.deaths; myTeam = p.tm || null; continue; }
        seen.add(p.id);
        let r = remotes.get(p.id);
        if (!r) remotes.set(p.id, (r = { buf: [], M: null, w: null, dead: false }));
        const team = p.tm || null;
        // team modes: the body in the team's colour, a headband in the player's own
        if (r.color !== p.color || r.team !== team || !r.rgb) { r.rgb = hexRGB(team ? TEAM[team].color : p.color); r.accent = team ? hexRGB(p.color) : null; }
        Object.assign(r, { name: p.name, color: p.color, team, hp: p.hp, score: p.score, kills: p.kills || 0, deaths: p.deaths, bot: p.bot, wep: p.wep });
        if (r.buf.length && r.buf.at(-1).ts >= msg.ts) r.buf.length = 0;
        const g = geoOf(p.w);
        r.buf.push({ ts: msg.ts, m: g && p.m ? g.sp.planeFix(Float64Array.from(p.m)) : null, y: +p.y || 0, pitch: +p.pitch || 0, w: p.w, dead: !!p.dead, crouch: p.c === 1 });
        if (!r.w) interpolate(r, msg.ts);
      }
      for (const id of remotes.keys()) if (!seen.has(id)) remotes.delete(id);
      teamScore = msg.tsc || null;
      flags = msg.fg || null;
      flagT = performance.now();
      if (flags) for (const f of flags) if (f.m) f.F = getWorld(f.w).sp.planeFix(Float64Array.from(f.m)); // where it was dropped
      syncBarrels(msg.bd || {});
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
    case 'barrel':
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
      netgraph.pong(performance.now() - msg.c);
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
      if (msg.kill) { marks.onKill(); sfx('kill'); killPunch(); }
      else if (performance.now() - localHitT > 250)
        confirmHit(msg.id, msg.dmg, r?.M && r.w === me.w ? centerOf(view, r.M, r.y) : null);
      break;
    }
    case 'fl':
      flinch(msg.id, msg.by, true);
      break;
    case 'feed':
      hud.addFeed(msg);
      break;
    case 'announce':
      onAnnounce(msg);
      break;
    case 'leave':
      remotes.delete(msg.id);
      break;
    case 'picked':
      if (pickups[msg.w]) pickups[msg.w][msg.id] = false;
      onPicked(msg.kind);
      break;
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

// Barrels the server says are down (snapshot bd: {world: [ids]}); one coming
// back pops up out of the floor with a puff.
function syncBarrels(bd) {
  const now = performance.now();
  for (const v of builtWorlds()) {
    const dead = new Set(bd[v.key] || []);
    for (const P of v.L.props) {
      if (P.kind !== 'barrel') continue;
      const d = dead.has(P.id);
      if (P.dead && !d) { P.popAt = now; puffAt(v, P); }
      P.dead = d;
    }
  }
}
const puffAt = (v, P) => gibs(v.key, P.M, [1, 0.85, 0.4], 0.02 * v.W.scale, 0);

// ---------------------------------------------------------------- input

const keys = new Set();
let firing = false;
addEventListener('keydown', (e) => {
  if (e.code === 'Tab') e.preventDefault();
  if (document.activeElement?.tagName === 'INPUT') return;
  if (e.code === 'Backquote' && !e.repeat) hud.toggleSpeedo();
  if (e.code === 'KeyN' && !e.repeat) setSetting('netgraph', settings.netgraph ? 0 : 1);
  if (TUT.on && playing && e.code === 'KeyT' && !e.repeat) { const s = tut.warp(); if (s.w !== me.w) enterWorld(s.w, s.M); else me.M = s.M; me.vx = me.vz = me.vy = 0; me.y = 0; sfx('portal'); }
  if (me && playing && !e.repeat && (me.spec || (me.dead && me.deadT <= 0))) {
    if (e.code === 'Space') specCycle(1, !me.spec);
    if (me.spec && e.code === 'KeyV') toggleFree();
    if (e.code === 'KeyF') spec.eye = !spec.eye;
  }
  keys.add(e.code);
});
addEventListener('keyup', (e) => keys.delete(e.code));
addEventListener('blur', () => { keys.clear(); firing = false; });
canvas.addEventListener('mousedown', (e) => {
  if (e.button !== 0 || !playing || document.pointerLockElement !== canvas) return;
  if (me.spec) return void specCycle(1);
  if (me.dead) { if (me.deadT <= 0) askRespawn(); return; }
  if (frozen()) return;
  firing = true;
  if (me.fireT <= 0) fire();
});
addEventListener('mouseup', () => (firing = false));
addEventListener('mousemove', (e) => {
  if (!playing || me.dead || document.pointerLockElement !== canvas) return;
  const s = 0.0022 * settings.sens;
  me.M = mul(me.M, view.sp.rot(0, 2, e.movementX * s));
  me.turned = (me.turned || 0) + Math.abs(e.movementX * s); // the tutorial's walk-straight check
  me.pitch = Math.max(-1.5, Math.min(1.5, me.pitch - e.movementY * s));
});

// ---------------------------------------------------------------- simulation

function camera() {
  const sp = view.sp;
  if (me.spec || (me.dead && me.deadT <= 0)) { const C = spectateCamera(!me.spec); if (C) return C; }
  if (death) return deathCamera();
  return mul(mul(me.M, sp.trans(1, eyeHeight(view, me) + me.y)), sp.rot(1, 2, me.pitch));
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
function onPicked(kind) {
  const it = ITEMS[kind];
  flash(0.5, it?.type === 'armor' ? (kind === 'ra' ? '#ff4a3a' : '#ffd23a') : kind === 'mh' ? '#4a8cff' : it?.type === 'health' ? '#5cff8a' : '#fff2c0');
  sfx(itemSound(kind));
}

// play a sound at world point p, if it is in the listener's world
function hear(kind, w, p, vol = 1) {
  if (w === me.w) sfxAt(kind, view.sp, view.sp.inv(camera()), p, view.W.scale, vol);
}
const centerOf = (v, M, y = 0, crouch = false) => v.sp.lift(pos(M), y + bodyY(crouch) * v.W.scale);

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
  const sp = view.sp, on = (k) => playing && !frozen() && keys.has(k);
  const turn = (on('ArrowRight') ? 1 : 0) - (on('ArrowLeft') ? 1 : 0);
  if (turn) { me.M = mul(me.M, sp.rot(0, 2, turn * 2.2 * dt)); me.turned = (me.turned || 0) + 2.2 * dt; }
  const cmd = playing && !frozen() && {
    fwd: (on('KeyW') || on('ArrowUp') ? 1 : 0) - (on('KeyS') || on('ArrowDown') ? 1 : 0),
    side: (on('KeyD') ? 1 : 0) - (on('KeyA') ? 1 : 0),
    jump: on('Space'),
    crouch: on('KeyC') || on('ControlLeft') || on('ControlRight'),
  };
  me.style = STYLES[settings.move] || 'vq3';
  const ev = pmove(view, me, dt, cmd || null);
  if (ev.pad) sfx('pad');
  if (ev.slide) sfx('slide', 0.8);
  if (ev.hop) {
    enterWorld(ev.hop.dest, ev.hop.M);
    announce(view);
    sfx('portal');
    if (TUT.on) tut.tutHop(ev.hop.dest);
  }
}

function update(dt) {
  const w0 = me.w, p0 = pos(me.M);
  const only = !TUT.on && lobby.M.phase !== 'lobby' && rulesOf(lobby.M.settings).only;
  if (only) me.ammo[only] = INF_AMMO;
  if (me.spec) updateSpectate(dt, playing ? keys : new Set(), false);
  else if (me.dead) {
    // the death cam, then watch a player here until a click (or FOLLOW_T)
    me.deadT -= dt;
    updateDeathCam(dt);
    if (me.deadT <= 0) updateSpectate(dt, new Set(), true);
    const r = me.deadT <= 0 && specTarget(true);
    hud.deathCountdown(me.deadT, me.deadT <= 0 && `${r ? `watching ${r.name} · ` : ''}click to respawn (${Math.max(0, FOLLOW_T + me.deadT).toFixed(1)})`);
    if (me.deadT <= -FOLLOW_T) askRespawn();
  } else {
    move(dt);
    if (playing && firing && me.fireT <= 0 && !frozen()) fire();
  }
  protT = Math.max(0, protT - dt);
  hud.shield(protT > 0 ? 0.35 + 0.65 * protT / SPAWN_PROT : 0);
  me.fireT -= dt;
  updateWeapons(dt);
  const sp = view.sp, d = view.dim;
  sp.planeFix(me.M);
  feet(me.w === w0 && !me.dead ? sp.dist(p0, pos(me.M)) / view.W.scale : 0, me.ground ? 0 : Math.max(me.y, 1e-6), me.vy);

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
  const pk = pickT <= 0 && !me.dead && !me.spec ? view.pickupNear(pickups[me.w], me.M, (kind) => useful(me, kind)) : -1;
  if (pk >= 0 && TUT.on) {
    const had = { ...me.has }, kind = tut.tutPickup(me, me.w, pk);
    if (kind) { onPicked(kind); onInventory(had); }
  } else if (pk >= 0) { net({ t: 'pickup', w: me.w, id: pk }); pickT = 0.25; }
  if (TUT.on) tutorialTick();
}

// a station ticked off: chime and a gold flash; all done: the Ready panel (menu)
let tutDoneT = 0;
function tutorialTick() {
  tut.tick(me, view);
  const j = TUT.justDone;
  if (j && j.at > tutDoneT) {
    tutDoneT = j.at;
    sfx('mega');
    flash(0.45, '#ffd23a');
    if (TUT.finished) setTimeout(() => { if (TUT.on && document.pointerLockElement) document.exitPointerLock(); }, 1400);
  }
}

// State goes out every frame up to 60 Hz when it changed, and at 10 Hz regardless.
let sendT = 0, lastSent = '', pingT = 0, pings = 0;
function sendState(dt) {
  if (!ws || ws.readyState !== 1) return;
  sendT += dt;
  const s = JSON.stringify({ t: 's', w: me.w, m: lean(me.M), pitch: r6(me.pitch), y: r6(me.y), wep: me.wep, dead: me.dead, c: me.crouch ? 1 : 0 });
  if (me.spec) { /* not in the match: pings only */ } else if (sendT >= 0.1 || (s !== lastSent && sendT >= 1 / 60 - 0.002)) { ws.send(s); lastSent = s; sendT = 0; }
  // clock sync: a burst of pings at first, then one every 2 s
  if ((pingT -= dt) <= 0) { pingT = pings++ < 6 ? 0.25 : 2; net({ t: 'ping', c: performance.now() }); }
}

// ---------------------------------------------------------------- draw

// Draw everything in world v as seen through view matrix V.
// sign = -1 is the spherical long-way-round pass; clip limits drawing to one
// side of a plane (used for portal views).
const avOpts = { crouch: false, glow: 0, accent: null }, selfM = new Float64Array(16), selfT = new Float64Array(16);
let rwV = null, rwHide = 0;
let accentHex = '', accentRGB = null;
const myAccent = () => (accentHex === myColor ? accentRGB : (accentRGB = hexRGB((accentHex = myColor))));
function drawRemote(r, id) {
  if (!r.M || r.w !== rwV.key || r.dead || id === rwHide) return;
  const p = avatarPose(rwV, r);
  avOpts.crouch = r.crouch; avOpts.glow = p.glow; avOpts.accent = r.accent || null;
  rwV.drawAvatar(p.F, p.tint, avOpts);
}
function renderWorld(v, V, sign, clip = null) {
  beginPass(v, V, sign, clip);
  v.drawStatic();
  const m = v.meshes, sp = v.sp, sc = v.W.scale;
  rwV = v; rwHide = (me.spec || me.dead) && hiddenId();
  remotes.forEach(drawRemote);
  const self = sign < 0 && v === view && !clip && !me.dead && !me.spec; // the long way round: my own back
  if (self) {
    avOpts.crouch = me.crouch; avOpts.glow = 0;
    avOpts.accent = myTeam && teamMode() ? myAccent() : null;
    v.drawAvatar(mulInto(selfM, me.M, sp.transInto(selfT, 1, me.y)), myRGB(), avOpts);
  }
  if (flags) drawFlags(v, self);
  v.drawPickups(pickups[v.key], performance.now() / 1000, itemGun);
  for (const b of bullets) if (b.w === v.key) draw(m.bullet, b.B, b.rgb, GLOW);
  drawWeaponFx(v);
}
const GLOW = opts({ glow: 1 });

// CTF: stands in base worlds, flags at home, dropped (with a beacon) or on
// their carrier's back (beacon too, so a carrier shows from afar). My own
// carried flag only shows the long way round, like my avatar.
const standOf = (team) => { const b = baseOf(lobby.M.settings, team); return b && getWorld(b).L.flag.M; };
function drawFlags(v, self) {
  const t = performance.now() / 1000, sp = v.sp, sc = v.W.scale;
  for (const f of flags) {
    const rgb = TEAM[f.t].rgb;
    if (baseOf(lobby.M.settings, f.t) === v.key) v.drawStand(standOf(f.t), rgb, t);
    if (f.w !== v.key) continue;
    if (f.s === 'home') v.drawFlag(standOf(f.t), rgb, t);
    else if (f.s === 'dropped') { if (f.F) v.drawFlag(f.F, rgb, t, true); }
    else {
      const mine = f.c === myId, r = mine ? me : remotes.get(f.c);
      if (!r?.M || r.dead || (mine ? !self : r.w !== v.key)) continue;
      // on the back, leaning back a little
      v.drawFlag(mul(mul(mul(r.M, sp.trans(1, r.y)), sp.trans(2, 0.075 * sc)), sp.rot(1, 2, -0.22)), rgb, t, true);
    }
  }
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
  if (!me.spec) drawWeapons();
  mark('weapons');
  if (post) postEnd(settings.bloom ? 0.85 : 0);
  mark('post');
  drawHUD(C);
  mark('hud');
}

// ---------------------------------------------------------------- HUD

const mm = $('minimap').getContext('2d');
const mmV = new Float64Array(16), mmHere = [0, 0, 0, 0], mmP = [0, 0, 0, 0], mmQ = [0, 0, 0, 0], mmXY = [0, 0, 0, 0, 0, 0, 0, 0], mapO = [0, 0];
// map coords of camera-space point p (into a shared pair: use at once), or null
function mapXY(p, o = mapO) {
  // Poincaré disk (H), stereographic (S), scaled plane (E); forward is up
  const W = view.W;
  if (W.K === 0) { o[0] = p[0] / W.mapR; o[1] = p[2] / W.mapR; return o; }
  const k = W.K > 0 ? 0.42 : 1;
  const d = 1 + p[3];
  if (d < 0.05) return null;
  o[0] = (p[0] / d) * k; o[1] = (p[2] / d) * k;
  return o;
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
  const Vp = sp.invInto(mmV, me.M), here = posInto(mmHere, me.M);
  const toS = (pt) => { const m = mapXY(sp.applyInto(mmQ, Vp, pt)); return m && [S / 2 + m[0] * Rr, S / 2 + m[1] * Rr]; };
  mm.strokeStyle = 'rgba(255,244,220,0.45)';
  mm.lineWidth = 0.8;
  mm.beginPath();
  const k = W.K > 0 ? 0.42 : 1;
  for (const t of view.T.tiles) {
    if (sp.dist(posInto(mmP, t.M), here) > W.mapR) continue;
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
  // the showcase's avenues and triangle
  for (const D of view.L.decor || []) {
    if (!D.pts) continue;
    mm.strokeStyle = D.css ||= `rgba(${D.rgb.map((x) => Math.round(x * 255)).join(',')},0.7)`;
    mm.lineWidth = 1.4;
    mm.beginPath();
    let prev = null;
    for (const pt of D.pts) { const s = toS(pt); if (s && prev) { mm.moveTo(prev[0], prev[1]); mm.lineTo(s[0], s[1]); } prev = s; }
    mm.stroke();
  }
  // props: faint footprints (decks brighter), barrels as small red dots, landmarks as dots in their colour
  for (const P of view.L.props) {
    if (P.dead || sp.dist(P.outline[0], here) > W.mapR) continue;
    // (screen points into mmXY: no per-prop arrays)
    const n = P.outline.length;
    let ok = true;
    for (let i = 0; i < n && ok; i++) {
      const m = mapXY(sp.applyInto(mmQ, Vp, P.outline[i]));
      if (!m) ok = false;
      else { mmXY[2 * i] = S / 2 + m[0] * Rr; mmXY[2 * i + 1] = S / 2 + m[1] * Rr; }
    }
    if (!ok) continue;
    if (P.dot) { mm.fillStyle = P.dot; mm.beginPath(); mm.arc(mmXY[0], mmXY[1], P.kind === 'lamp' ? 1.2 : 2, 0, 7); mm.fill(); continue; }
    if (P.kind === 'barrel') { mm.fillStyle = 'rgba(255,90,60,0.55)'; mm.beginPath(); mm.arc(mmXY[0], mmXY[1], 1.6, 0, 7); mm.fill(); continue; }
    mm.fillStyle = P.kind === 'platform' || P.kind === 'bridge' || P.kind === 'ramp' ? 'rgba(255,244,220,0.3)' : 'rgba(255,244,220,0.16)';
    mm.beginPath();
    for (let i = 0; i < n; i++) (i ? mm.lineTo(mmXY[2 * i], mmXY[2 * i + 1]) : mm.moveTo(mmXY[0], mmXY[1]));
    mm.fill();
  }
  minimapPortals(mm, view, toS);
  const dot = (pt, col, r) => { const s = toS(pt); if (!s) return; mm.fillStyle = col; mm.beginPath(); mm.arc(s[0], s[1], r, 0, 7); mm.fill(); };
  for (const s of view.L.pickups) if (pickups[me.w]?.[s.id]) { const q = toS(pos(s.M)); if (q) hud.itemIcon(mm, q, s.kind); }
  for (const p of view.L.pads) dot(pos(p.M), '#ff9a30', 3);
  for (const r of remotes.values()) if (r.M && r.w === me.w && !r.dead) dot(pos(r.M), shownColor(r.team, r.color), 4);
  if (flags) minimapFlags(toS, dot);
  mm.restore();
  mm.fillStyle = shownColor(myTeam, myColor);
  mm.beginPath();
  mm.moveTo(S / 2, S / 2 - 7); mm.lineTo(S / 2 - 5, S / 2 + 5); mm.lineTo(S / 2 + 5, S / 2 + 5);
  mm.fill();
}

// CTF on the minimap: stands as rings, each flag as a pulsing pennant
function minimapFlags(toS, dot) {
  const pulse = 0.6 + 0.4 * Math.sin(performance.now() / 150);
  for (const f of flags) {
    const col = TEAM[f.t].color, base = baseOf(lobby.M.settings, f.t);
    if (base === me.w) {
      const s = toS(pos(standOf(f.t)));
      if (s) { mm.strokeStyle = col; mm.lineWidth = 2; mm.beginPath(); mm.arc(s[0], s[1], 6, 0, 7); mm.stroke(); }
    }
    if (f.w !== me.w) continue;
    const r = f.s === 'carried' ? (f.c === myId ? me : remotes.get(f.c)) : null;
    const p = f.s === 'home' ? pos(standOf(f.t)) : f.s === 'dropped' ? f.F && pos(f.F) : r?.M && pos(r.M);
    const s = p && toS(p);
    if (!s) continue;
    mm.globalAlpha = f.s === 'home' ? 1 : pulse;
    mm.fillStyle = col; mm.strokeStyle = '#000a'; mm.lineWidth = 1;
    mm.beginPath(); mm.moveTo(s[0] - 1, s[1] + 5); mm.lineTo(s[0] - 1, s[1] - 9); mm.lineTo(s[0] + 8, s[1] - 5.5); mm.lineTo(s[0] + 1, s[1] - 2); mm.lineTo(s[0] + 1, s[1] + 5); mm.closePath();
    mm.fill(); mm.stroke();
    if (f.s !== 'home') { mm.beginPath(); mm.arc(s[0], s[1], 9 + 3 * pulse, 0, 7); mm.strokeStyle = col; mm.stroke(); }
    mm.globalAlpha = 1;
  }
}

// CTF compass: my objective as {w, p, what, col}: carrying → my stand (or my
// flag if it's away), my flag away → it (return it, or hunt its carrier), a
// teammate carrying → escort them, else the enemy flag.
function objective() {
  if (!flags || !myTeam || me.spec || me.dead) return null;
  const mine = flags.find((f) => f.t === myTeam), theirs = flags.find((f) => f.t === enemyOf(myTeam));
  if (!mine || !theirs) return null;
  const at = (f) => {
    if (f.s === 'home') { const b = baseOf(lobby.M.settings, f.t); return { w: b, p: pos(standOf(f.t)) }; }
    if (f.s === 'dropped') return { w: f.w, p: f.F && pos(f.F) };
    const r = remotes.get(f.c);
    return r?.M && !r.dead ? { w: r.w, p: pos(r.M) } : { w: f.w, p: null };
  };
  const col = (t) => TEAM[t].color;
  if (theirs.c === myId) return mine.s === 'home' ? { ...at({ s: 'home', t: myTeam }), what: 'TAKE IT HOME', col: col(myTeam) } : { ...at(mine), what: 'YOUR FLAG IS AWAY', col: col(myTeam) };
  if (mine.s === 'dropped') return { ...at(mine), what: 'RETURN YOUR FLAG', col: col(myTeam) };
  if (mine.s === 'carried') return { ...at(mine), what: 'KILL THE CARRIER', col: col(myTeam) };
  if (theirs.s === 'carried') return { ...at(theirs), what: 'ESCORT THE CARRIER', col: col(theirs.t) };
  return { ...at(theirs), what: theirs.s === 'dropped' ? 'ENEMY FLAG (DROPPED)' : 'ENEMY FLAG', col: col(theirs.t) };
}
// ...as a bearing on screen: in another world, the portal that leads that way round the ring
function compass() {
  const g = objective();
  if (!g) return null;
  const sp = view.sp, sc = view.W.scale;
  let p = g.p, via = '';
  if (g.w !== me.w) {
    const portal = view.L.portals[slotToward(me.w, g.w)], n = ringDist(me.w, g.w);
    p = pos(portal.P);
    via = `via the portal to ${getWorld(portal.dest).W.name}${n > 1 ? ` (${n} worlds away)` : ''}`;
  }
  if (!p) return { what: g.what, col: g.col, sub: 'in transit…', yaw: null };
  const q = sp.apply(sp.inv(me.M), p), d = sp.dist(pos(me.M), p) / sc;
  return { what: g.what, col: g.col, yaw: Math.atan2(q[0], -q[2]), sub: via || `${d.toFixed(1)} units`, d };
}

// Floating HTML labels: call tag() per label each frame, then flushTags().
// Labels behind scenery are hidden (hud.labelHidden samples the sight line).
// always: shown through scenery (teammates, flag carriers)
let tagN = 0, tagC = null;
const tagM = new Float64Array(16), tagP = [0, 0, 0, 0], tagF = [0, 0, 0, 0];
function tag(p, text, color, key = text, always = false) {
  const s = toScreen(p);
  if (!s || (!always && hud.labelHidden(key, view, tagC, p))) return;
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
  hud.speedo(speedQu(view, me), TUT.on);
  hud.drawOverlay(hudDt, me, view.sp, recoil(), me.dead || me.spec);
  marks.drawMarks(hudDt, me.dead || me.spec);
  const sp = view.sp, sc = view.W.scale;
  hud.drawDamageNumbers(hudDt, me.w, (p) => toScreen(sp.apply(V, p)));
  hudDt = 0;

  tagC = C;
  const teams = teamMode();
  for (const [id, r] of remotes) {
    if (!r.M || r.w !== me.w || r.dead) continue;
    // teammates' tags always show, in the team colour; enemies' only in sight; a flag carrier's always
    const mate = teams && myTeam && r.team === myTeam;
    let carrier = false;
    if (flags) for (const f of flags) if (f.c === id) carrier = true;
    const p = sp.applyInto(tagP, mulInto(tagM, V, r.M), sp.fermiInto(tagF, 0, (carrier ? 0.72 : 0.4) * sc + r.y, 0));
    if (sp.dist(p, ORIGIN) > (mate || carrier ? view.W.cull * 0.95 : Math.min(view.W.cull * 0.7, 7 * sc))) continue;
    const bars = Math.max(0, Math.ceil(r.hp / 25));
    if (r.tagName !== r.name || r.tagBars !== bars || r.tagCar !== carrier) {
      r.tagName = r.name; r.tagBars = bars; r.tagCar = carrier;
      r.tagText = `${carrier ? '⚑ ' : ''}${r.name} ${'▮'.repeat(bars)}`; r.tagKey ||= `p${id}`;
    }
    tag(p, r.tagText, shownColor(r.team, r.color), r.tagKey, mate || carrier);
  }
  portalTags(view, V, tag);
  // floating signs: the showcase's landmarks, the tutorial's stations
  for (const l of view.L.labels || []) sign(sp, sc, l.p, l.range, l.text, l.css ||= `rgb(${l.rgb.map((x) => Math.round(x * 255)).join(',')})`, l.key ||= `l:${l.text}`);
  for (const l of tut.tutLabels(view.key)) sign(sp, sc, l.p, l.range, l.text, l.css, l.key);
  flushTags();

  const mine = me.spec ? [] : [{ id: myId, name: myName, color: myColor, score: me.score, kills: me.kills, deaths: me.deaths, w: me.w, me: true, team: myTeam }];
  const show = keys.has('Tab') || (!TUT.on && lobby.M.phase === 'countdown');
  const tsc = teams && teamScore ? { red: teamScore[0], blue: teamScore[1] } : null;
  hud.drawScores(show, show ? [...mine, ...[...remotes.values()].filter((r) => !r.dummy)] : [], tsc);
  hud.setCompass(TUT.on ? null : compass());
  if (!TUT.on) lobby.drawMatchHud([...mine, ...[...remotes].map(([id, r]) => ({ id, name: r.name, color: shownColor(r.team, r.color), score: r.score }))], me.spec ? 0 : myId,
    tsc && { tsc, myTeam, flags: flags && flags.map((f) => flagStatus(f)) });
  const sl = me.spec || (me.dead && me.deadT <= 0) ? specLabel(!me.spec) : '';
  if (sl !== specHtml) { specHtml = sl; $('spectating').innerHTML = sl && `${sl}${me.spec ? '<small>click / Space next player · V free-fly · F eye / chase · Esc menu</small>' : ''}`; }
  $('clickhint').style.display = playing && document.pointerLockElement !== canvas ? 'block' : 'none';
}
let specHtml = '';
// a flag's line in the HUD: home / taken by X / dropped (returns in n s)
function flagStatus(f) {
  const r = f.c === myId ? { name: 'YOU' } : remotes.get(f.c);
  const text = f.s === 'home' ? 'home' : f.s === 'carried' ? `taken by ${r?.name ?? '?'}` : `dropped · back in ${Math.max(0, Math.ceil((f.r - (performance.now() - flagT)) / 1000))}s`;
  return { t: f.t, s: f.s, text, w: f.w };
}
// a world-space sign (point p) within range player units of the camera
function sign(sp, sc, p, range, text, color, key) {
  const q = sp.apply(V, p);
  if (sp.dist(q, ORIGIN) < range * sc) tag(q, text, color, key);
}

let flashT = 0;
function flash(a, col = '#ff2a2a') { $('flash').style.background = `radial-gradient(transparent 40%, ${col})`; $('flash').style.opacity = a; clearTimeout(flashT); flashT = setTimeout(() => ($('flash').style.opacity = 0), 120); }

// ---------------------------------------------------------------- menu & loop

try { myName = localStorage.getItem('hypo-name') || ''; } catch { /* storage blocked */ }
$('name').value = myName;

// Name → lobby (the server's 'lobby' state drives the rest: see onPhase).
function enterLobby() {
  myName = $('name').value.trim().slice(0, 16) || 'anon';
  try { localStorage.setItem('hypo-name', myName); } catch { /* storage blocked */ }
  $('menu').classList.add('joined');
  $('me-name').textContent = myName;
  if (!ws) connect();
}
$('enter').onclick = enterLobby;
$('name').addEventListener('keydown', (e) => { if (e.key === 'Enter') enterLobby(); });

// The server put me in the match (countdown start, or joining one) in world w.
function play(w, m) {
  if (!me) newPlayer(w, m && getWorld(w).sp.planeFix(Float64Array.from(m)));
  else { me.spec = false; if (me.w !== w) enterWorld(w); respawn(frameOf(m)); }
  me.score = me.kills = me.deaths = 0;
  if (lobby.M.phase === 'live') joined(); // "Prepare… Fight!" for a late joiner
  resume();
}
function spectate() {
  if (!me) newPlayer(lobby.M.world || 'E');
  me.spec = true; me.dead = false; death = null; firing = false;
  hud.hideDeath();
  resetSpectate();
  resume();
}
// Back to the lobby screen: drop the world.
function leaveGame() {
  me = null; view = null; flags = null; teamScore = null; myTeam = null;
  remotes.clear(); bullets = []; clearFx(); death = null;
  playing = false; wantPlay = false; firing = false;
  if (document.pointerLockElement) document.exitPointerLock();
  document.body.classList.remove('playing', 'spec');
  hud.hideDeath();
  showMenu();
}
// lobby state changed: follow my role and the phase
function onPhase(prev) {
  if (TUT.on) return;
  const role = lobby.myRole(), ph = lobby.M.phase;
  if (me && role === 'lobby') return leaveGame();
  if (me) document.body.classList.toggle('spec', !!me.spec);
  if (ph === 'intermission' && prev !== 'intermission' && me) {
    // freeze; the results screen takes over (mouse free to scroll it)
    playing = false; wantPlay = false; firing = false;
    if (document.pointerLockElement) document.exitPointerLock();
    $('menu').style.display = 'none';
  }
  if (!me) showMenu();
}
function showMenu() {
  $('menu').style.display = 'flex';
  tutMenu();
  refreshMenu(lobby.pickWorld);
}

// ---------------------------------------------------------------- tutorial
//
// Client-only (tutorial.js): the real worlds, no server match. Esc shows a
// panel in the menu (resume / leave, or Ready → join a match).

function startTutorial() {
  if (me) return; // in a match
  myName = $('name').value.trim().slice(0, 16) || myName || 'anon';
  const M = tut.startTutorial();
  newPlayer('E', M);
  Object.assign(me, { has: { mg: true, sg: true, rl: true, lg: true, rg: true }, ammo: { mg: 100, sg: 25, rl: 25, lg: 100, rg: 25 }, wep: 'mg' });
  tut.addTargets(remotes, hexRGB);
  pickups = tut.tutAvail();
  $('mtimer').innerHTML = ''; $('countdown').textContent = '';
  resume();
}
// out of the tutorial without touching the menu (a match is pulling me in)
function quitTutorial() {
  tut.stopTutorial();
  me = null; view = null;
  remotes.clear(); bullets = []; clearFx(); pickups = {};
  playing = false; wantPlay = false; firing = false;
  $('tut-menu').hidden = true;
}
function leaveTutorial() {
  quitTutorial();
  if (document.pointerLockElement) document.exitPointerLock();
  document.body.classList.remove('playing', 'spec');
  showMenu();
}
function tutMenu() {
  const el = $('tut-menu');
  el.hidden = !TUT.on;
  if (!TUT.on) return;
  const done = TUT.finished, n = TUT.done.size;
  el.innerHTML = done
    ? '<h2>READY ✓</h2><p>You can move, shoot, rocket-jump and find your way through curved space. Time for the real thing.</p><div class="row"><button class="big" data-t="join">▶ Join a match</button><button data-t="resume">Keep practising</button></div>'
    : `<h2>Tutorial paused</h2><p>${n} of ${tut.STEPS.length} stations done.</p><div class="row"><button class="big" data-t="resume">▶ Resume</button><button data-t="leave">Leave the tutorial</button></div>`;
}
$('tut-menu').addEventListener('click', (e) => {
  const a = e.target.closest('button')?.dataset.t;
  if (a === 'resume') resume();
  else if (a === 'leave') leaveTutorial();
  else if (a === 'join') { leaveTutorial(); autoJoin(); }
});
for (const b of document.querySelectorAll('.tut-go')) b.onclick = startTutorial;

// Into the lobby, ready (or straight into a running match); the host also picks world w.
function autoJoin(w) {
  enterLobby();
  const t = setInterval(() => {
    if (!lobby.M.clients.length) return;
    clearInterval(t);
    if (w && lobby.isHost()) net({ t: 'settings', s: { world: w } });
    if (lobby.M.phase === 'lobby') net({ t: 'ready', on: true });
    else if (lobby.M.phase !== 'intermission') net({ t: 'play', w });
  }, 100);
}

const lock = () => { try { canvas.requestPointerLock?.()?.catch?.(() => {}); } catch { /* needs a gesture */ } };
function resume() {
  if (!me || (!TUT.on && lobby.M.phase === 'intermission')) return;
  wantPlay = true;
  $('menu').style.display = 'none';
  document.body.classList.add('playing');
  playing = true;
  lock();
}
canvas.addEventListener('click', () => { if (playing && document.pointerLockElement !== canvas) lock(); });
$('clickhint').addEventListener('click', () => { if (playing) lock(); });
// Ctrl crouches, and Ctrl+W can't be intercepted: ask before the tab closes mid-match
addEventListener('beforeunload', (e) => { if (playing && me && !me.spec) e.preventDefault(); });
document.addEventListener('pointerlockchange', () => {
  if (document.pointerLockElement === canvas) return;
  if (wantPlay) { playing = false; wantPlay = false; firing = false; document.body.classList.remove('playing'); showMenu(); }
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
  netgraph.frame(now, clock);
  if (me) tick(dt);
  requestAnimationFrame(frame);
}

if (!gl || !main) $('menu-error').textContent = 'This game needs WebGL2.';
else {
  initAnnouncer(() => myId);
  initSettings(settings, (s) => { setVolume(s.vol); setAnnouncer(s.announcer); hud.setFeedMode(s.feed); netgraph.show(s.netgraph); });
  initCrosshair();
  initWeapons({
    get me() { return me; }, get view() { return view; }, get myId() { return myId; }, get myColor() { return myColor; },
    get playing() { return playing; }, get bullets() { return bullets; },
    remotes, net, camera, centerOf, flash, explode, takeHit, confirmHit, immune,
    knock: (from, strength) => { if (TUT.on) tut.tutKnock(); applyKnock(view, me, from, strength); },
    serverNow: () => clock.serverNow(), renderTime: () => clock.renderTime(),
  });
  initSpectate({ get me() { return me; }, get view() { return view; }, remotes, enterWorld });
  lobby.initLobby({ myId: () => myId, net, inGame: () => !!me, world: () => me?.w, resume });
  refreshMenu(lobby.pickWorld);
  // ?world=K (testing): straight into the lobby, ready, and start in K if host
  const q = new URLSearchParams(location.search), auto = q.get('world');
  if (auto && WORLDS[auto]) autoJoin(auto);
  else if (q.has('tutorial')) startTutorial(); // ?tutorial: straight into it
  requestAnimationFrame(frame);
}

// console debugging: hypo.me, hypo.view, …
window.hypo = { lobby: lobby.M, spec, clock, get flags() { return flags; }, get myTeam() { return myTeam; }, compass: () => compass(), serverNow: () => clock.serverNow(), renderTime: () => clock.renderTime(), get me() { return me; }, get view() { return view; }, get bullets() { return bullets; }, get pickups() { return pickups; }, get myId() { return myId; }, remotes, keys, net, onMsg, announcer: announcerDebug, settings, enterWorld, getWorld, mul, pos, fire, selectWeapon,
  vel: () => ({ vx: me.vx, vz: me.vz, vy: me.vy, y: me.y, qu: speedQu(view, me), ground: !!me.ground, crouch: !!me.crouch, slide: Math.max(0, me.slideT || 0), style: me.style || 'vq3' }),
  flinch, marks, tut: TUT, tutWarp: () => tut.warp(), startTutorial, leaveTutorial,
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
