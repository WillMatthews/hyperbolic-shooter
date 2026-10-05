// Static file server + one WebSocket match spanning every world.
// Clients own their movement; victims report hits on themselves, shooters
// report hits on NPCs (drones, bots); the server keeps score, runs the drones,
// bots (bots.js) and health pickups (pickups.js) and relays a snapshot of
// everything at 20 Hz.

import http from 'node:http';
import os from 'node:os';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { WORLDS, Space, ORIGIN, buildTiling, mul, pos } from './public/geom.js';
import { layout, MAX_DMG, DRONE, PLAYER, WEAPONS } from './public/shared.js';
import { createBots } from './bots.js';
import { createPickups } from './pickups.js';

const PORT = +process.env.PORT || 8080;
const ROOT = fileURLToPath(new URL('./public/', import.meta.url));
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css' };
const COLORS = ['#ffcc33', '#4dd2ff', '#ff5c8a', '#7dff6b', '#c38bff', '#ff8c3a', '#ffffff', '#3affd2'];
const TICK = 0.05;

// ---------------------------------------------------------------- state

const worlds = Object.fromEntries(
  Object.values(WORLDS).map((world) => {
    const tiling = buildTiling(world);
    return [world.key, { key: world.key, world, sp: new Space(world.K), tiling, layout: layout(world, tiling), drones: new Map(), spawnTimer: 0 }];
  }),
);
const players = new Map(); // id → player
const gone = new Set();    // bullet ids already claimed by a hit
let nextId = 1, nextDrone = 1;

const inWorld = (key) => [...players.values()].filter((p) => p.w === key);

// ---------------------------------------------------------------- messaging

const send = (ws, msg) => ws && ws.readyState === 1 && ws.send(JSON.stringify(msg));
const broadcast = (msg, except) => {
  const s = JSON.stringify(msg);
  for (const p of players.values()) if (p.id !== except && p.ws?.readyState === 1) p.ws.send(s);
};
const feed = (text) => broadcast({ t: 'feed', text });
const validM = (m) => Array.isArray(m) && m.length === 16 && m.every(Number.isFinite);
const clampDmg = (wep, dmg) => Math.max(0, Math.min(MAX_DMG[wep] ?? 0, +dmg || 0));

// first report of a bullet wins; tell everyone to delete it
function claimBullet(bid) {
  if (!bid) return true;
  bid = String(bid);
  if (gone.has(bid)) return false;
  if (gone.size > 5000) gone.clear();
  gone.add(bid);
  broadcast({ t: 'gone', bid });
  return true;
}

// ---------------------------------------------------------------- combat

// a kill-feed line with both names in their colours
const killFeed = (text, a, v, wep) => broadcast({ t: 'feed', text, kill: { a: a && { name: a.name, color: a.color }, v: { name: v.name, color: v.color }, wep } });

function damage(victim, dmg, attacker, wep) {
  if (dmg <= 0 || victim.hp <= 0 || victim.dead) return;
  victim.hp -= dmg;
  if (attacker && attacker !== victim) send(attacker.ws, { t: 'hc', kill: victim.hp <= 0 });
  if (victim.hp > 0) return;
  victim.deaths++;
  victim.hp = PLAYER.maxHp;
  if (victim.bot) bots.died(victim);
  if (attacker === victim) {
    victim.score -= 1;
    feed(victim.w.startsWith('S') ? `${victim.name} was shot in the back by their own ${wep} — the universe is round` : `${victim.name} fragged themselves`);
  } else if (attacker) {
    attacker.score += 3;
    attacker.kills = (attacker.kills || 0) + 1;
    killFeed(`${attacker.name} ▸ ${victim.name}`, attacker, victim, wep);
  } else killFeed(`${victim.name} was rammed by a drone`, null, victim, 'drone');
  send(victim.ws, { t: 'died', by: attacker?.id ?? null, byName: attacker?.name ?? 'a drone', wep });
}

function onHit(victim, msg) {
  if (!claimBullet(msg.bid)) return;
  if (msg.wep === 'drone') {
    const W = worlds[msg.w];
    const d = W?.drones.get(msg.drone);
    if (!d) return;
    W.drones.delete(d.id);
    broadcast({ t: 'pop', w: W.key, m: Array.from(d.M) });
    return damage(victim, DRONE.dmg, null, 'drone');
  }
  damage(victim, clampDmg(msg.wep, msg.dmg), players.get(msg.by) || null, msg.wep);
}

function onNpcHit(shooter, msg) {
  if (!claimBullet(msg.bid)) return;
  if (msg.kind === 'bot') {
    const b = players.get(msg.id);
    if (b?.bot && b.w === msg.w) damage(b, clampDmg(msg.wep, msg.dmg), shooter, msg.wep);
    return;
  }
  if (msg.kind !== 'drone') return;
  const W = worlds[msg.w];
  const d = W?.drones.get(msg.id);
  if (!d) return;
  d.hp -= clampDmg(msg.wep, msg.dmg);
  send(shooter.ws, { t: 'hc', kill: d.hp <= 0, npc: 'drone' });
  if (d.hp > 0) return;
  W.drones.delete(d.id);
  shooter.score += 1;
  broadcast({ t: 'pop', w: W.key, m: Array.from(d.M) });
}

// ---------------------------------------------------------------- drones

function spawnDrone(W) {
  const { sp, tiling, world } = W;
  const here = inWorld(W.key).filter((p) => p.m);
  let M;
  for (let tries = 0; tries < 10; tries++) {
    const t = tiling.tiles[Math.floor(Math.random() * tiling.tiles.length)];
    M = mul(t.M, sp.rot(0, 2, Math.random() * 2 * Math.PI));
    if (here.every((p) => sp.dist(pos(p.m), pos(M)) > 1.6 * world.scale)) break;
  }
  const id = nextDrone++;
  W.drones.set(id, { id, M, hp: DRONE.hp, wander: 0 });
}

function tickDrones(W, dt) {
  const here = inWorld(W.key);
  if (!here.length) return void W.drones.clear();
  const { sp, world } = W;
  const want = Math.min(10, 2 + 2 * here.length);
  W.spawnTimer -= dt;
  if (W.drones.size < want && W.spawnTimer <= 0) {
    spawnDrone(W);
    W.spawnTimer = 1.5;
  }
  const targets = here.filter((p) => p.m && !p.dead);
  for (const d of W.drones.values()) {
    const dp = pos(d.M);
    let aim = null, best = world.aggro;
    for (const p of targets) {
      const dd = sp.dist(dp, pos(p.m));
      if (dd < best) { best = dd; aim = pos(p.m); }
    }
    if (sp.dist(dp, ORIGIN) > world.arenaR) aim = ORIGIN;
    let turn;
    if (aim) {
      const q = sp.apply(sp.inv(d.M), aim);
      turn = Math.max(-2.2 * dt, Math.min(2.2 * dt, Math.atan2(q[0], -q[2])));
    } else {
      d.wander += (Math.random() - 0.5) * 0.6;
      d.wander *= 0.95;
      turn = d.wander * dt;
    }
    d.M = sp.planeFix(mul(mul(d.M, sp.rot(0, 2, turn)), sp.trans(2, -DRONE.speed * world.scale * dt)));
  }
}

// ---------------------------------------------------------------- bots + pickups

const pickups = createPickups(worlds);
const bots = createBots({ worlds, players, broadcast, feed, damage, claimBullet, pickups, newId: () => nextId++, colors: COLORS });

// ---------------------------------------------------------------- loop

function tick(dt) {
  bots.tick(dt);
  for (const W of Object.values(worlds)) tickDrones(W, dt);
  if (!players.size) return;
  broadcast({
    t: 'snap',
    p: [...players.values()].map((p) => ({ id: p.id, name: p.name, color: p.color, w: p.w, m: p.m, pitch: p.pitch, y: p.y, hp: p.hp, score: p.score, kills: p.kills || 0, deaths: p.deaths, wep: p.wep, bot: !!p.bot, dead: !!p.dead })),
    d: Object.fromEntries(Object.values(worlds).filter((W) => W.drones.size).map((W) => [W.key, [...W.drones.values()].map((d) => ({ id: d.id, m: Array.from(d.M) }))])),
    k: pickups.snapshot(),
  });
}
setInterval(() => tick(TICK), TICK * 1000);

// Drop connections that vanished without a close (sleeping laptops, killed tabs).
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.alive) { ws.terminate(); continue; }
    ws.alive = false;
    ws.ping();
  }
}, 10000);

// ---------------------------------------------------------------- http + ws

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/rooms') {
    res.writeHead(200, { 'content-type': 'application/json' });
    // per world: human count, and who is there (for the menu's live preview)
    res.end(JSON.stringify(Object.fromEntries(Object.keys(worlds).map((k) => {
      const here = inWorld(k);
      return [k, { n: here.filter((p) => !p.bot).length, who: here.map((p) => ({ name: p.name, color: p.color, bot: !!p.bot, score: p.score })) }];
    }))));
    return;
  }
  const file = normalize(join(ROOT, url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname)));
  if (!file.startsWith(ROOT)) return void res.writeHead(403).end();
  try {
    const data = await readFile(file);
    res.writeHead(200, { 'content-type': MIME[extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(data);
  } catch {
    res.writeHead(404).end('not found');
  }
});

const wss = new WebSocketServer({ server, path: '/ws' });
wss.on('connection', (ws) => {
  ws.alive = true;
  ws.on('pong', () => (ws.alive = true));
  let me = null;
  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (msg.t === 'join' && !me) {
      const id = nextId++;
      me = { id, ws, name: String(msg.name || 'anon').slice(0, 16) || 'anon', color: COLORS[id % COLORS.length], w: worlds[msg.w] ? msg.w : 'E', m: null, pitch: 0, y: 0, hp: PLAYER.maxHp, score: 0, kills: 0, deaths: 0, wep: 'rifle', dead: false };
      players.set(id, me);
      send(ws, { t: 'welcome', id, color: me.color });
      feed(`${me.name} entered ${WORLDS[me.w].name.toLowerCase()} space`);
      return;
    }
    if (!me) return;
    switch (msg.t) {
      case 's':
        if (validM(msg.m)) me.m = msg.m;
        me.pitch = +msg.pitch || 0;
        me.y = +msg.y || 0;
        if (typeof msg.wep === 'string') me.wep = msg.wep.slice(0, 12);
        me.dead = !!msg.dead;
        break;
      case 'world':
        if (worlds[msg.w] && msg.w !== me.w) { me.w = msg.w; me.m = null; }
        break;
      case 'shot':
        if (worlds[msg.w] && Array.isArray(msg.frames) && msg.frames.length <= 16 && msg.frames.every(validM))
          broadcast({ t: 'shot', id: me.id, w: msg.w, wep: String(msg.wep), frames: msg.frames, bid: String(msg.bid) }, me.id);
        break;
      case 'boom':
        if (worlds[msg.w] && Array.isArray(msg.p) && msg.p.length === 4 && msg.p.every(Number.isFinite))
          broadcast({ t: 'boom', id: me.id, w: msg.w, p: msg.p, bid: String(msg.bid), wep: 'rocket' }, me.id);
        break;
      case 'rail':
        if (worlds[msg.w] && validM(msg.b))
          broadcast({ t: 'rail', id: me.id, w: msg.w, b: msg.b, len: Math.max(0, Math.min(+msg.len || 0, WEAPONS.rail.range * WORLDS[msg.w].scale)), bid: String(msg.bid) }, me.id);
        break;
      case 'hit': onHit(me, msg); break;
      case 'npc': onNpcHit(me, msg); break;
      case 'pickup':
        if (msg.w === me.w && pickups.take(me, +msg.id, 0.25)) send(ws, { t: 'picked', w: me.w, id: +msg.id, hp: me.hp });
        break;
    }
  });
  ws.on('close', () => {
    if (!me) return;
    players.delete(me.id);
    broadcast({ t: 'leave', id: me.id });
    feed(`${me.name} left`);
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`hypo listening on http://localhost:${PORT}`);
  for (const nets of Object.values(os.networkInterfaces()))
    for (const n of nets || []) if (n.family === 'IPv4' && !n.internal) console.log(`  LAN: http://${n.address}:${PORT}`);
});
