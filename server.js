// Static file server + one WebSocket match spanning every world.
// Clients own their movement; victims report hits on themselves, shooters
// report hits on bots; hitscan shooters claim hits ('fire') which the server
// checks against each victim rewound to the shooter's render time. The server
// keeps score and inventories, runs the bots (bots.js) and items (pickups.js) and
// relays a timestamped snapshot of everything at 30 Hz. The lobby and the match
// flow (countdown, limits, intermission, spectators) live in match.js, the
// CTF flags in ctf.js.

import http from 'node:http';
import os from 'node:os';
import { readFile, readdir } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { WORLDS, Space, buildTiling, pos } from './public/geom.js';
import { layout, MAX_DMG, PLAYER, ARSENAL, BARREL, HEAD, propSig, bodyY, headY } from './public/shared.js';
import { SNAP_HZ, lean, r6, sample, trim, rayHit } from './public/netcode.js';
import { setWorldLookup, portalEnd } from './public/portalgeo.js';
import { createBots } from './bots.js';
import { createPickups, absorb } from './pickups.js';
import { createAnnouncer } from './announcer.js';
import { createBarrels } from './barrels.js';
import { createMatch, tally } from './match.js';
import { pickSpawn } from './spawns.js';
import { kitFor, INF_AMMO, TEAM } from './public/modes.js';
import { createCtf } from './ctf.js';

const PORT = +process.env.PORT || 8080;
const ROOT = fileURLToPath(new URL('./public/', import.meta.url));
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg' };
const COLORS = ['#ffcc33', '#4dd2ff', '#ff5c8a', '#7dff6b', '#c38bff', '#ff8c3a', '#ffffff', '#3affd2'];
const TICK = 1 / SNAP_HZ;
const MAX_REWIND = 250;   // ms of lag compensation
const HIT_TOL = 0.35;     // player units between a claimed victim and the ray
const HIT_TOP = 0.02;     // ...and how far above the top of the head the ray may pass (crouching matters)
const SPAWN_PROT = 1000;  // ms; matches the client's spawn protection
const DEATH_GRACE = 500;  // ms a fragged client's stale 'alive' states are ignored
const MAX_MSG = 16 * 1024;
const RATE = 150, BURST = 300; // messages per second per client, sustained / burst

// ---------------------------------------------------------------- state

const worlds = Object.fromEntries(
  Object.values(WORLDS).map((world) => {
    const tiling = buildTiling(world), L = layout(world, tiling);
    // W/T/L/dim alias the client WorldView's names so movement.js and portalgeo.js run here too
    const dim = Object.fromEntries(Object.entries(PLAYER).map(([k, v]) => [k, k === 'maxHp' ? v : v * world.scale]));
    return [world.key, { key: world.key, world, sp: new Space(world.K), tiling, layout: L, W: world, T: tiling, L, dim }];
  }),
);
setWorldLookup((k) => worlds[k]);
const clients = new Map(); // id → every connected human (match.js)
const players = new Map(); // id → player in the match (humans and bots)
const gone = new Set();    // bullet ids already claimed by a hit
const booms = new Map();   // rocket bid → {far, ported, K}, for the announcer's specials
let nextId = 1;

const inWorld = (key) => [...players.values()].filter((p) => p.w === key);
const geo = (w) => worlds[w] && { sp: worlds[w].sp, sc: worlds[w].world.scale };
const netStats = { fires: 0, rateDrop: 0, hitsOk: 0, hitsBad: {}, flood: 0, errors: 0 };
const bad = (why) => (netStats.hitsBad[why] = (netStats.hitsBad[why] || 0) + 1);

// Each tick every player's state is appended to its history; snapshots carry
// the same ts, so rewinding with sample() reproduces what clients rendered.
function record(p, ts) {
  p.hist ||= [];
  p.hist.push({ ts, m: p.m && Float64Array.from(p.m), y: p.y, pitch: p.pitch, w: p.w, dead: !!p.dead, crouch: !!p.crouch });
  trim(p.hist, ts, 1000);
}

// ---------------------------------------------------------------- messaging

const send = (ws, msg) => ws && ws.readyState === 1 && ws.send(JSON.stringify(msg));
// game traffic goes to players and spectators; lobby traffic (toAll) to everyone
const broadcast = (msg, except) => {
  const s = JSON.stringify(msg);
  for (const c of clients.values()) if (c.id !== except && c.role !== 'lobby' && c.ws?.readyState === 1) c.ws.send(s);
};
const toAll = (msg) => {
  const s = JSON.stringify(msg);
  for (const c of clients.values()) if (c.ws?.readyState === 1) c.ws.send(s);
};
// kill-feed lines carry a kind the client filters on: frag, suicide, spree, note
const feed = (text, kind = 'note') => broadcast({ t: 'feed', text, kind });
// human arrivals and departures go to the lobby chat, not the kill feed
const sysChat = (text) => toAll({ t: 'chat', sys: true, text });
const announcer = createAnnouncer({ players, send, broadcast, feed: (text) => feed(text, 'spree') });
const validM = (m) => Array.isArray(m) && m.length === 16 && m.every(Number.isFinite);
const clampDmg = (wep, dmg) => Math.max(0, Math.min(Object.hasOwn(MAX_DMG, wep) ? MAX_DMG[wep] : 0, +dmg || 0));
const str = (x, n) => (typeof x === 'string' || typeof x === 'number' ? String(x).slice(0, n) : '');
const isWorld = (w) => typeof w === 'string' && Object.hasOwn(worlds, w);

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

// a kill-feed line with both names in their colours (team colours in team modes)
const shown = (p) => (p.team && match.teams() ? TEAM[p.team].color : p.color);
const killFeed = (text, a, v, wep) => broadcast({ t: 'feed', text, kind: a ? 'frag' : 'suicide', kill: { a: a && { name: a.name, color: shown(a) }, v: { name: v.name, color: shown(v) }, wep } });

// Teams: are a and v on the same side, and is v then out of a's reach (friendly fire off)?
const mates = (a, v) => !!(a && v && a !== v && a.team && a.team === v.team && match.teams());
const shielded = (a, v) => mates(a, v) && !match.settings.friendlyFire;

// info: what the shot knew, for the announcer (head, far, K, ported)
function damage(victim, dmg, attacker, wep, info) {
  if (dmg <= 0 || victim.hp <= 0 || victim.dead || !match.live() || !players.has(victim.id)) return;
  if (shielded(attacker, victim)) return; // no friendly fire: no damage, no credit
  const rules = match.rules(), mate = mates(attacker, victim);
  if (rules.only && wep !== rules.only && wep !== 'barrel') return; // instagib: rails, and barrels the rails set off
  if (wep === 'rl' && attacker && attacker !== victim && !mate && Date.now() - (attacker.rlHitT || 0) > 100) { attacker.rlHitT = Date.now(); tally(attacker, 'rl', 0, 1); }
  if (rules.oneHit && attacker && attacker !== victim) victim.hp = 0;
  else victim.hp -= absorb(victim, dmg); // armour first
  if (attacker && attacker !== victim) send(attacker.ws, { t: 'hc', id: victim.id, kill: victim.hp <= 0, dmg: Math.round(dmg) });
  // everyone sees the victim flinch (the shooter already did, locally)
  if (victim.hp > 0) return void broadcast({ t: 'fl', id: victim.id, by: attacker?.id ?? null, dmg: Math.round(dmg) }, victim.id);
  victim.deaths++;
  Object.assign(victim, kitFor(match.settings), { invDirty: true }); // respawn with the mode's loadout
  victim.diedAt = Date.now();
  if (!victim.bot) victim.dead = true; // until its client says so
  ctf.died(victim); // a carrier drops the flag where they fell
  if (victim.bot) bots.died(victim);
  if (attacker === victim) {
    victim.score -= 1; // Q3: a frag is a point, a suicide costs one
    killFeed(victim.w.startsWith('S') ? `${victim.name} was shot in the back by their own ${wep} — the universe is round` : `${victim.name} fragged themselves`, null, victim, wep);
  } else if (mate) {
    attacker.score -= 1; // a teamkill (friendly fire on) costs a point, like a suicide
    killFeed(`${attacker.name} fragged teammate ${victim.name}`, attacker, victim, wep);
  } else if (attacker) {
    attacker.score += 1;
    attacker.kills = (attacker.kills || 0) + 1;
    killFeed(`${attacker.name} ▸ ${victim.name}${wep === 'barrel' ? ' (barrel)' : ''}`, attacker, victim, wep);
  }
  announcer.kill(mate ? null : attacker, victim, wep, info);
  send(victim.ws, { t: 'died', by: attacker?.id ?? null, byName: attacker?.name ?? 'the void', wep });
  match.frag(attacker, victim);
}

function onHit(victim, msg) {
  if (ARSENAL[msg.wep]?.hitscan || (victim.protUntil || 0) > Date.now()) return; // hitscan goes through onFire
  if (!claimBullet(msg.bid)) return;
  damage(victim, clampDmg(msg.wep, msg.dmg), players.get(msg.by) || null, msg.wep, boomInfo(msg.bid));
}

// splash reports carry `${boom bid}:${victim}`
const boomInfo = (bid) => booms.get(String(bid || '').replace(/:[^:]*$/, ''));

function onNpcHit(shooter, msg) {
  if (!claimBullet(msg.bid)) return;
  if (msg.kind !== 'bot') return;
  const b = players.get(msg.id);
  if (b?.bot && b.w === msg.w) damage(b, clampDmg(msg.wep, msg.dmg), shooter, msg.wep, boomInfo(msg.bid));
}

// Tell a victim where server-resolved damage came from, then apply it.
function hurt(victim, dmg, attacker, wep, from, info) {
  if (shielded(attacker, victim)) return;
  send(victim.ws, { t: 'hurt', by: attacker?.id ?? null, wep, dmg, w: victim.w, p: from && Array.from(from, r6) });
  damage(victim, dmg, attacker, wep, info);
}

// Hitscan from a human: {w, wep, frames, lens, hits:[{id, dmg}], rt, hops?}.
// hops[i] (optional) continues pellet i through portals as [{w, f, len}]: the
// server re-derives each continued frame itself (the ray must end in an
// opening) and only trusts the claimed world and length. Each claimed hit is
// checked against the victim rewound to rt (the shooter's render time, server
// ms) and must lie within HIT_TOL of one of the ray segments in its world.
function onFire(shooter, msg) {
  const wep = Object.hasOwn(ARSENAL, msg.wep) && ARSENAL[msg.wep], W = isWorld(msg.w) && worlds[msg.w];
  if (!wep?.hitscan || !W || msg.w !== shooter.w || shooter.dead || !shooter.m) return;
  if (!match.live()) return;
  if (!shooter.has[msg.wep] || !(shooter.ammo[msg.wep] >= 1)) { shooter.invDirty = true; return void bad('ammo'); }
  const frames = msg.frames, sc = W.world.scale, maxLen = wep.range * sc;
  if (!Array.isArray(frames) || !frames.length || frames.length > wep.pellets || !frames.every(validM)) return;
  const lens = frames.map((_, i) => Math.max(0, Math.min(+msg.lens?.[i] || 0, W.world.K > 0 ? Math.min(maxLen, 2 * Math.PI) : maxLen)));
  // fire rate: a token bucket per weapon, a quarter second of slack for network bunching
  const now = Date.now(), cd = wep.cooldown * 1000, b = (shooter.guns ||= {})[msg.wep] ||= { tok: 1, t: now };
  b.tok = Math.min(1 + 250 / cd, b.tok + (now - b.t) / cd);
  b.t = now;
  if (b.tok < 1) { netStats.rateDrop++; shooter.invDirty = true; return; }
  b.tok -= 1;
  shooter.ammo[msg.wep]--; // one per shot (a whole shotgun volley, one 50 ms lightning tick)
  netStats.fires++;
  const sp = W.sp, B = frames.map((f) => sp.renorm(Float64Array.from(f)));
  // per pellet: segments {w, W, B, len, before} (before: curvature units travelled in earlier worlds)
  const segs = B.map((F, i) => {
    const out = [{ w: msg.w, W, B: F, len: lens[i], before: 0 }];
    const hops = Array.isArray(msg.hops?.[i]) ? msg.hops[i].slice(0, 3) : [];
    let left = wep.range - lens[i] / sc;
    for (const h of hops) {
      const g = out.at(-1), next = portalEnd(g.W, g.B, g.len, 0.02 * g.W.world.scale);
      if (!next || next.v.key !== h?.w || left <= 0) { bad('hop'); break; }
      const nsc = next.v.world.scale, cap = next.v.world.K > 0 ? 2 * Math.PI - 0.35 * nsc : Infinity;
      const len = Math.max(0, Math.min(+h.len || 0, left * nsc, cap));
      out.push({ w: next.v.key, W: next.v, B: next.B, len, before: g.before + g.len });
      left -= len / nsc;
    }
    return out;
  });
  const hopsOut = segs.some((s) => s.length > 1) ? segs.map((s) => s.slice(1).map((g) => ({ w: g.w, f: lean(g.B), len: r6(g.len) }))) : undefined;
  broadcast({ t: 'fire', id: shooter.id, w: msg.w, wep: msg.wep, frames: frames.map(lean), lens: lens.map(r6), hops: hopsOut }, shooter.id);

  const all = Array.isArray(msg.hits) ? msg.hits : [];
  barrelClaims(shooter, msg, wep, segs, all.filter((h) => h?.barrel !== undefined));
  const hits = all.filter((h) => h?.barrel === undefined);
  if (!hits.length) return void tally(shooter, msg.wep, frames.length, 0);
  if (hits.length > (msg.wep === 'rg' ? 16 : wep.pellets)) return void bad('count');
  let rt = +msg.rt;
  if (!Number.isFinite(rt)) return void bad('rt');
  if (now - rt > MAX_REWIND) return void bad('rewind');
  rt = Math.min(rt, now);
  const ok0 = netStats.hitsOk;
  const total = new Map(); // victim → summed damage: one 'hurt' and one 'hc' per victim per volley
  const info = new Map();  // victim → {head, far, K, ported, from} for the announcer and the damage arc
  for (const h of hits) {
    const v = players.get(h?.id), dmg = +h?.dmg;
    const mine = segs.flat().filter((g) => g.w === v?.w);
    if (!v || v === shooter || v.dead || !mine.length || (v.protUntil || 0) > now) { bad('victim'); continue; }
    if (shielded(shooter, v)) { bad('team'); continue; }
    if (!(dmg > 0) || dmg > wep.dmg + 1e-6) { bad('dmg'); continue; }
    const s = sample(v.hist || [], rt, geo);
    if (!s?.M || s.dead || s.w !== v.w) { bad('history'); continue; }
    const VW = worlds[v.w], vsp = VW.sp, vsc = VW.world.scale, c = vsp.lift(pos(s.M), (s.y || 0) + bodyY(s.crouch) * vsc);
    const top = (s.y || 0) + (headY(s.crouch) + HEAD.r + HIT_TOP) * vsc;
    let best = null;
    for (const g of mine) {
      const along = rayHit(vsp, g.B, g.len + HIT_TOL * vsc, c, HIT_TOL * vsc);
      // generous sideways (lag), strict over the head: a crouched victim ducks under a head-high ray
      if (along < 0 || vsp.height(vsp.apply(g.B, [0, 0, -vsp.S(along), vsp.C(along)])) > top) continue;
      if (!best || g.before + along > best.far) best = { far: g.before + along, ported: g.w !== msg.w, from: pos(g.B) };
    }
    if (!best) { bad('miss'); continue; }
    if (msg.wep === 'rg' && total.has(v)) continue; // the rail pierces: each victim once
    netStats.hitsOk++;
    total.set(v, (total.get(v) || 0) + dmg);
    const o = info.get(v) || { K: VW.world.K, far: 0, head: false, ported: false, from: best.from };
    // head: the shooter's head-sphere test, trusted; ported: hit beyond a portal ("Around the world!")
    info.set(v, { ...o, far: Math.max(o.far, best.far), head: o.head || h.head === true, ported: o.ported || best.ported });
  }
  tally(shooter, msg.wep, frames.length, Math.min(frames.length, netStats.hitsOk - ok0));
  for (const [v, dmg] of total) { const i = info.get(v); hurt(v, dmg, shooter, msg.wep, i.from, i); }
}

// Hitscan claims on barrels: {barrel: id, w?, dmg} per pellet that ended on
// one. Barrels don't move, so no rewind: the claimed ray segment in that world
// must end (within BARREL_TOL) at the barrel.
const BARREL_TOL = 0.25;
function barrelClaims(shooter, msg, wep, segs, claims) {
  if (!claims.length || claims.length > wep.pellets) return void (claims.length && bad('barrel'));
  const sum = new Map();
  for (const h of claims) {
    const w = h.w ?? msg.w, id = +h.barrel, dmg = +h.dmg;
    if (!isWorld(w) || !barrels.alive(w, id) || !(dmg > 0) || dmg > wep.dmg + 1e-6) { bad('barrel'); continue; }
    const W = worlds[w], sc = W.world.scale, c = barrels.centre(w, id), tol = (BARREL_TOL + BARREL.r) * sc;
    const ok = segs.flat().some((g) => {
      if (g.w !== w) return false;
      const along = rayHit(W.sp, g.B, g.len + tol, c, tol);
      return along >= 0 && Math.abs(along - g.len) < tol;
    });
    if (!ok) { bad('barrel'); continue; }
    sum.set(`${w}:${id}`, { w, id, dmg: (sum.get(`${w}:${id}`)?.dmg || 0) + dmg });
  }
  for (const { w, id, dmg } of sum.values()) barrels.hit(w, id, dmg, shooter);
}

// ---------------------------------------------------------------- bots + pickups, barrels

const barrels = createBarrels({ worlds, players, broadcast, damage });

const pickups = createPickups(worlds);
const ctf = createCtf({ worlds, players, broadcast, feed: (text) => feed(text, 'spree'), captured: (team) => match.capture(team) });
// spawns gather round the team's flag stand in its base world (CTF)
const anchor = (p, w) => { const s = p?.team && ctf.on && ctf.stand(p.team); return s && s.w === w ? s.p : null; };
const bots = createBots({
  worlds, players, broadcast, damage, hurt, feed, pickups, barrels, newId: () => nextId++, colors: COLORS,
  count: (n) => match.botCount(n), live: () => match.live(), kit: () => kitFor(match.settings),
  teams: () => match.teams(), teamFor: () => match.teamFor(), home: (b) => match.home(b), anchor, ctf,
});

// A client enters the match in world w (frozen until `until`, the countdown's end),
// at a spawn point picked here (spawns.js) so the next spawn already avoids it.
function spawn(c, w, until = 0) {
  const M = pickSpawn(worlds[w], players, c, anchor(c, w));
  Object.assign(c, { w, m: Array.from(M), pitch: 0, y: 0, hp: PLAYER.maxHp, score: 0, kills: 0, deaths: 0, wep: 'mg', dead: false, diedAt: 0, hist: [],
    protUntil: Math.max(until, Date.now()) + SPAWN_PROT, acc: {}, spree: 0, best: 0, caps: 0, flag: null, guns: {}, rockets: null, ...kitFor(match.settings), invDirty: true, role: 'player' });
  players.set(c.id, c);
  send(c.ws, { t: 'spawn', w, m: lean(M), settings: match.settings, team: c.team || null });
}
// ...and leaves it (to spectate, back to the lobby, or gone)
function unspawn(c, quiet) {
  ctf.died(c);
  players.delete(c.id);
  announcer.leave(c);
  broadcast({ t: 'leave', id: c.id });
  if (!quiet) feed(`${c.name} left the match`);
}
const match = createMatch({ clients, players, colors: COLORS, send, toAll, broadcast, feed, spawn, unspawn, bots, pickups, announcer, barrels, ctf });

// The inventory goes to its owner only (the snapshot stays lean). Clients
// predict their own ammo use, so this is sent on pickups, damage to armour,
// decay, respawn and rejected shots rather than every shot.
const sendInv = (p) => send(p.ws, { t: 'inv', hp: p.hp, armor: p.armor, ammo: p.ammo, has: Object.keys(p.has).filter((k) => p.has[k]) });

// ---------------------------------------------------------------- loop

function tick(dt) {
  match.tick();
  bots.tick(dt);
  barrels.tick();
  if (match.live()) ctf.tick();
  if (!players.size) return;
  const only = match.rules().only;
  if (only) for (const p of players.values()) p.ammo[only] = INF_AMMO;
  pickups.decay(players, dt);
  for (const p of players.values()) if (p.invDirty) { p.invDirty = false; sendInv(p); }
  const ts = Date.now(), teams = match.teams();
  for (const p of players.values()) record(p, ts);
  broadcast({
    t: 'snap',
    ts,
    p: [...players.values()].map((p) => ({ id: p.id, name: p.name, color: p.color, w: p.w, m: p.m && lean(p.m), pitch: r6(p.pitch), y: r6(p.y), hp: p.hp, score: p.score, kills: p.kills || 0, deaths: p.deaths, wep: p.wep, bot: !!p.bot, dead: !!p.dead, ...(p.crouch && { c: 1 }), ...(teams && p.team && { tm: p.team }) })),
    k: pickups.snapshot(),
    bd: barrels.snapshot(),
    ...(teams && { tsc: [match.teamScore.red, match.teamScore.blue], fg: ctf.snapshot() }),
  });
}
setInterval(() => tick(TICK), TICK * 1000);
if (process.env.HYPO_NET_STATS) setInterval(() => console.log('net', JSON.stringify(netStats)), 5000).unref();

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
  if (url.pathname === '/metrics') {
    // Arcade metrics contract v1: connected human players (bots aren't in `clients`)
    res.writeHead(200, { 'content-type': 'text/plain; version=0.0.4' });
    return void res.end(`# HELP arcade_players Connected human players currently using the application.\n# TYPE arcade_players gauge\narcade_players ${clients.size}\n`);
  }
  if (url.pathname === '/rooms') {
    res.writeHead(200, { 'content-type': 'application/json' });
    // per world: human count, and who is there (for the menu's live preview)
    res.end(JSON.stringify(Object.fromEntries(Object.keys(worlds).map((k) => {
      const here = inWorld(k);
      return [k, { n: here.filter((p) => !p.bot).length, who: here.map((p) => ({ name: p.name, color: p.color, bot: !!p.bot, score: p.score })) }];
    }))));
    return;
  }
  if (url.pathname === '/sfx/announcer-custom/' || url.pathname === '/sfx/announcer/') {
    // the user's own announcer clips (gitignored folder), which the client prefers, and the generated
    // mp3s (listed so the client only fetches clips that exist: newer keys fall back to text)
    let files = [];
    try { files = (await readdir(join(ROOT, url.pathname.slice(1)))).filter((f) => /\.(wav|mp3|ogg)$/i.test(f)); } catch { /* none */ }
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-cache' });
    return void res.end(JSON.stringify(files));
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

const wss = new WebSocketServer({ server, path: '/ws', maxPayload: MAX_MSG });
wss.on('connection', (ws) => {
  ws.alive = true;
  ws.on('pong', () => (ws.alive = true));
  let me = null, tok = BURST, tokT = Date.now();
  ws.on('error', () => {});
  ws.on('message', (raw) => {
    // token bucket: drop floods instead of processing them
    const now = Date.now();
    tok = Math.min(BURST, tok + ((now - tokT) * RATE) / 1000);
    tokT = now;
    if (tok < 1) { netStats.flood++; return; }
    tok--;
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (!msg || typeof msg !== 'object') return;
    try { handle(msg); } catch (e) { if (netStats.errors++ < 20) console.error('bad message', str(msg.t, 12), e.message); }
  });
  const handle = (msg) => {
    if (msg.t === 'join' && !me) {
      me = { id: nextId++, ws, name: String(msg.name || 'anon').replace(/\s+/g, ' ').trim().slice(0, 16) || 'anon' };
      match.join(me);
      send(ws, { t: 'welcome', id: me.id, color: me.color, props: Object.fromEntries(Object.values(worlds).map((W) => [W.key, propSig(W.layout.props)])) });
      sysChat(`${me.name} joined`);
      return;
    }
    if (!me) return;
    if (msg.t === 'ping') return void send(ws, { t: 'pong', c: +msg.c || 0, ts: Date.now() });
    if (!players.has(me.id)) return void match.msg(me, msg);
    if (!match.live() && (msg.t === 'fire' || msg.t === 'shot' || msg.t === 'hit' || msg.t === 'npc')) return; // frozen
    switch (msg.t) {
      case 's':
        if (msg.w !== undefined && msg.w !== me.w) break; // sent before a portal hop we already know about
        if (validM(msg.m)) me.m = msg.m;
        me.pitch = Math.max(-2, Math.min(2, +msg.pitch || 0));
        me.y = Math.max(-10, Math.min(10, +msg.y || 0));
        if (typeof msg.wep === 'string') me.wep = msg.wep.slice(0, 12);
        me.crouch = msg.c === 1;
        {
          // a client that hasn't heard it died yet still reports alive: don't let it be fragged twice
          const dead = !!msg.dead || Date.now() - (me.diedAt || 0) < DEATH_GRACE;
          if (me.dead && !dead) me.protUntil = Date.now() + SPAWN_PROT;
          me.dead = dead;
        }
        break;
      case 'fire': onFire(me, msg); break;
      case 'respawn': {
        // the dead client asks where to come back; it stays dead until it reports alive
        if (!me.dead || Date.now() - (me.diedAt || 0) < 300) break;
        const w = match.home(me) || me.w; // CTF: back at the base
        const M = pickSpawn(worlds[w], players, me, anchor(me, w));
        if (w !== me.w) { me.w = w; me.hopAt = 0; }
        me.m = Array.from(M); me.y = 0;
        send(ws, { t: 'spawn', w, m: lean(M), re: true });
        break;
      }
      case 'world':
        if (isWorld(msg.w) && msg.w !== me.w) { me.w = msg.w; me.m = null; me.hopAt = Date.now(); }
        break;
      case 'shot':
        if (msg.wep !== 'rl' || !me.has.rl || !(me.ammo.rl >= 1)) { me.invDirty = true; break; }
        if (isWorld(msg.w) && Array.isArray(msg.frames) && msg.frames.length === 1 && msg.frames.every(validM)) {
          me.ammo.rl--;
          tally(me, 'rl', 1, 0);
          // remember it: a 'boom' is only accepted for a rocket this player actually fired
          (me.rockets ||= new Map()).set(str(msg.bid, 40), Date.now());
          for (const [k, t] of me.rockets) if (Date.now() - t > 30000) me.rockets.delete(k);
          broadcast({ t: 'shot', id: me.id, w: msg.w, wep: 'rl', frames: msg.frames.map(lean), bid: str(msg.bid, 40) }, me.id);
        }
        break;
      case 'boom': {
        const base = str(msg.bid, 40).replace(/\.\d+$/, ''), fired = me.rockets?.get(base);
        if (!fired || Date.now() - fired > (ARSENAL.rl.life + 2) * 1000) break;
        me.rockets.delete(base);
        if (isWorld(msg.w) && Array.isArray(msg.p) && msg.p.length === 4 && msg.p.every(Number.isFinite)) {
          if (booms.size > 2000) booms.clear();
          booms.set(str(msg.bid, 40), { far: +msg.far || 0, ported: msg.ported === true, K: worlds[msg.w].world.K });
          broadcast({ t: 'boom', id: me.id, w: msg.w, p: msg.p, bid: str(msg.bid, 40), wep: 'rl' }, me.id);
          const W = worlds[msg.w];
          barrels.splash(msg.w, W.sp.norm(msg.p), ARSENAL.rl.splash * W.world.scale, ARSENAL.rl.dmg, me);
        }
        break;
      }
      case 'hit': onHit(me, msg); break;
      case 'npc': onNpcHit(me, msg); break;
      case 'pickup': {
        const kind = msg.w === me.w && pickups.take(me, +msg.id, 0.25);
        if (kind) { send(ws, { t: 'picked', w: me.w, id: +msg.id, kind }); me.invDirty = false; sendInv(me); }
        break;
      }
      default: match.msg(me, msg);
    }
  };
  ws.on('close', () => {
    if (!me) return;
    match.leave(me);
    sysChat(`${me.name} left`);
  });
});

// no persistent state: just close cleanly when asked to stop
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { for (const ws of wss.clients) ws.terminate(); server.close(); process.exit(0); });

server.listen(PORT, '0.0.0.0', () => {
  console.log(`hypo listening on http://localhost:${PORT}`);
  for (const nets of Object.values(os.networkInterfaces()))
    for (const n of nets || []) if (n.family === 'IPv4' && !n.internal) console.log(`  LAN: http://${n.address}:${PORT}`);
});
