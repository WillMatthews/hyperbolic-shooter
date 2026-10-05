// Server-side bots. They live in `players` like humans (ws = null), move with
// the humans' Q3 pmove (public/movement.js) and fire the ARSENAL. Hitscan
// (mg/lg/rg) is resolved here against current positions, continued through
// portals, and relayed as 'fire' for visuals; rockets are simulated here,
// relayed as 'shot', and detonate with a 'boom' from which human victims work
// out their own splash (bots get theirs here).
//
// Each bot picks the nearest opponent and a weapon for the range (among those
// it has ammo for), now and then heads for an item it wants. Aim is
// deliberately human: the bot tracks a lagged estimate of the target (position
// and velocity filters, so strafe reversals fool it for a moment), turns its
// view at a capped rate, holds fire while turning fast, and its noise grows
// with the target's angular speed. Difficulty 1–5 (Q3's "I Can Win" …
// "Nightmare!") is a lobby setting (setSkill); HYPO_BOT_SKILL sets its default.
// The match (match.js) sizes the bot pool, says when they may move and shoot
// (live), and what they spawn with (kit).
//
// Bots are one match-wide pool that follows the humans round the portal ring:
// each world with humans gets a quota, and a bot in a world over its quota
// (any world without humans) walks through portals (botnav.js) towards the
// nearest world short of bots. They also chase a target that escapes through
// a portal, and roam towards human worlds when idle with nobody about.
//
// Teams: a bot joins the smaller side (teamFor) and never targets a
// teammate. In CTF it respawns at its base, and an objective replaces the
// balancing, roaming and chasing: defenders (a third of each side) hold the
// stand, attackers go for the enemy flag (wherever it is, through portals)
// and carry it home, and when their own flag is away the defenders and half
// the attackers hunt it down (the carrier, across portals) or return it.

import { ORIGIN, mul, pos, solidAt, walkable, propNear, tileAt, TOWER_H } from './public/geom.js';
import { PLAYER, ARSENAL, BOT_NAMES, ITEMS, useful, spreadIn, bodyY } from './public/shared.js';
import { lean, r6, rayHit } from './public/netcode.js';
import { pmove } from './public/movement.js';
import { raySegments, blocked, crossed } from './public/portalgeo.js';
import { tally } from './match.js';
import { pickSpawn } from './spawns.js';
import { navTo, navPoint, slotToward, ringDist, navToPoint, pointNav } from './botnav.js';

const RL = ARSENAL.rl;
const SELF_SPLASH = 0.5;   // own rockets hurt half (as for humans)
const TRACE_MAX = 12;      // player units a hitscan ray is traced against scenery
const SPAWN_PROT = 1000;   // ms, a fresh bot can't be hit
const RESPAWN = 2;         // s
const NEAR = 1, FAR = 1.6; // preferred range band, player units
const STICKY = 0.75;       // current target's distance multiplier when re-choosing
const LOS_EVERY = 0.12;    // s between line-of-sight checks
const LEAD = process.env.HYPO_BOT_LEAD !== '0'; // A/B switch for tests
const SUBSTEPS = 2;        // pmove steps per server tick
const MAX_BOTS = BOT_NAMES.length; // pool cap, match-wide
const SHRINK = 8;          // s a too-big pool waits before bots leave (humans may come back)
const TRIP_MS = 45000;     // a trip is re-thought after this long
const CHASE_MS = 12000;    // ...a chase gives up sooner
const CHASE_R = 1.5;       // player units: target last seen this near a portal it went through
const MAX_CHASE = 2;       // bots chasing one player through portals
const BACK_MS = 10000;     // no going back through the arrival portal this soon (unless chasing)
const ROAM = 8;            // s idle with nobody about before roaming to another world
const SPREAD = 0.35;       // a target's distance grows this much per other bot already on it
const DEFEND = 1 / 3;      // CTF: share of each side's bots that hold their stand
const GUARD_R = 1.2;       // player units: defenders patrol this close to their stand
const TAU = 2 * Math.PI;
const rand = (a, b) => a + Math.random() * (b - a);
const clamp = (x, a) => Math.max(-a, Math.min(a, x));
const gauss = () => (Math.random() + Math.random() + Math.random() - 1.5) * 1.41; // ~N(0,1), bounded
const angle = (a) => Math.atan2(Math.sin(a), Math.cos(a));

// Difficulty table, index = skill − 1.
const LEVELS = {
  react:    [0.95, 0.65, 0.48, 0.36, 0.24], // s before the first shot at a new target
  turn:     [2.4, 3.4, 4.6, 6.2, 9], // max view turn rate, rad/s
  posLag:   [0.3, 0.2, 0.14, 0.09, 0.05], // s: position estimate's time constant
  velLag:   [0.7, 0.5, 0.35, 0.22, 0.12], // s: velocity estimate's (strafe reversals)
  noise:    [0.13, 0.09, 0.065, 0.045, 0.025], // rad of base aim noise
  angNoise: [0.25, 0.18, 0.12, 0.08, 0.05], // rad per rad/s of the target's angular speed
  lgWob:    [0.16, 0.12, 0.09, 0.06, 0.035], // rad: lightning gun tracking wander
  holdTurn: [1.3, 1.7, 2.3, 3, 4.2], // rad/s: no shooting while the view turns faster
  settle:   [0.6, 0.45, 0.32, 0.22, 0.12], // s on target, nearly still, before a rail shot
  burst:    [[0.25, 0.5], [0.35, 0.7], [0.5, 1], [0.7, 1.3], [1, 1.8]], // mg/lg trigger held, s
  pause:    [[0.8, 1.4], [0.6, 1.1], [0.45, 0.8], [0.3, 0.6], [0.15, 0.35]], // between bursts
  hesitate: [[0.5, 1.2], [0.35, 0.9], [0.2, 0.6], [0.1, 0.4], [0, 0.2]], // extra wait after rg/rl/sg
  rocket:   [0.1, 0.15, 0.2, 0.25, 0.3],      // chance of a rocket at mid range per weapon choice
  feet:     [0.15, 0.35, 0.6, 0.8, 0.95],    // chance a rocket goes for the feet (splash) rather than the body
  lead:     [0.6, 0.75, 0.85, 0.92, 1], // fraction of a rocket's lead used
  dodge:    [0.6, 1.2, 2, 3, 4.5], // per s: chance to side-step when aimed at
  jump:     [0.12, 0.2, 0.3, 0.4, 0.55], // per s: combat hops
  strafe:   [[0.9, 1.8], [0.7, 1.5], [0.5, 1.2], [0.4, 1], [0.3, 0.8]], // s between strafe flips
  bhop:     [0, 1, 1, 1, 1], // bunny-hop when travelling
};
export const BOT_SKILL = Math.max(1, Math.min(5, Math.round(+process.env.HYPO_BOT_SKILL || 2)));

// count(n): the bot pool while n worlds have humans in them; live(): may bots
// move and shoot; kit(): a spawn loadout; teams(): team mode on; teamFor():
// the side a new bot joins; home(b): the world b respawns in (CTF base) or
// null; anchor(b, w): where b's side gathers in w (spawns.js); ctf: ctf.js
export function createBots({ worlds, players, broadcast, damage, hurt, feed, pickups, barrels, newId, colors, count, live, kit,
  teams = () => false, teamFor = () => null, home = () => null, anchor = () => null, ctf = null }) {
  let rockets = []; // {w, B, age, owner, bid}
  let seq = 0, level = BOT_SKILL;
  const stats = { fired: { mg: 0, lg: 0, rg: 0, rl: 0 }, hits: { mg: 0, lg: 0, rg: 0, rl: 0 }, losBlocked: 0, crossings: 0, chases: 0, roams: 0, gaveUp: 0 };

  const spawnFrame = (W, self = null) => pickSpawn(W, players, self, anchor(self, W.key));
  const capture = () => !!ctf?.on && teams();
  const centre = (W, p) => W.sp.lift(pos(p.m), (p.y || 0) + bodyY(p.crouch) * W.W.scale);

  // The level's numbers with ±12 % per-bot jitter, so a lobby isn't uniform.
  function skillOf() {
    const i = level - 1, j = () => rand(0.88, 1.12), L = LEVELS;
    const pair = (p) => p[i].map((x) => x * j());
    return {
      react: L.react[i] * j(), turn: L.turn[i] * j(), posLag: L.posLag[i] * j(), velLag: L.velLag[i] * j(),
      noise: L.noise[i] * j(), angNoise: L.angNoise[i] * j(), lgWob: L.lgWob[i] * j(), holdTurn: L.holdTurn[i] * j(),
      settle: L.settle[i] * j(), burst: pair(L.burst), pause: pair(L.pause), hesitate: pair(L.hesitate),
      lead: Math.min(1, L.lead[i] * j()), feet: L.feet[i], rocket: L.rocket[i], dodge: L.dodge[i] * j(), jump: L.jump[i] * j(), strafe: pair(L.strafe), bhop: L.bhop[i],
    };
  }

  function add(W) {
    const used = new Set([...players.values()].map((p) => p.name));
    const free = BOT_NAMES.filter((n) => !used.has(n));
    const id = newId();
    const name = free.length ? free[Math.floor(Math.random() * free.length)] : `Bot ${id}`;
    const team = teams() ? teamFor() : null, hw = team && home({ team });
    if (hw) W = worlds[hw];
    const M = spawnFrame(W, { team });
    players.set(id, {
      id, ws: null, bot: true, name, color: colors[id % colors.length], w: W.key, M, m: Array.from(M), team, role: null,
      pitch: 0, y: 0, vy: 0, vx: 0, vz: 0, hp: PLAYER.maxHp, score: 0, deaths: 0, wep: 'mg', dead: false, protUntil: Date.now() + SPAWN_PROT,
      respawnT: 0, strafe: 1, strafeT: rand(1, 3), fireT: rand(0.6, 1.2), wander: 0, wepT: 0, burstT: 0, wob: rand(0, 6),
      skill: skillOf(), tgt: null, seen: 0, track: null, est: null, losT: 0, los: true, turnW: 0, onT: 0, stuckT: 0, hopSide: 1, dodgeT: 0,
      goal: null, goalT: rand(0.5, 2), ...kit(),
    });
  }

  function remove(b) {
    players.delete(b.id);
    broadcast({ t: 'leave', id: b.id });
  }

  // ---- the pool: count(n) bots for n worlds with humans, split into quotas
  // (an even share each, the remainder to the busiest). eff counts a bot where
  // it is headed. Missing bots spawn in the world shortest of its quota; spare
  // ones leave after SHRINK s, those away from humans first.
  let shrinkT = 0, balanceT = 0, hum = {}, want = {}, eff = {};
  function populate(dt) {
    hum = {};
    for (const p of players.values()) if (!p.bot && worlds[p.w]) hum[p.w] = (hum[p.w] || 0) + 1;
    const occ = Object.keys(hum).sort((a, b) => hum[b] - hum[a]);
    const pool = occ.length ? Math.min(MAX_BOTS, count(occ.length)) : 0;
    want = {};
    occ.forEach((w, i) => (want[w] = Math.floor(pool / occ.length) + (i < pool % occ.length ? 1 : 0)));
    const bots = [...players.values()].filter((p) => p.bot);
    eff = {};
    for (const b of bots) { const e = b.trip?.to ?? b.w; eff[e] = (eff[e] || 0) + 1; }
    const short = () => occ.reduce((a, w) => ((eff[w] || 0) - want[w] < (eff[a] || 0) - want[a] ? w : a), occ[0]);
    if (bots.length < pool) {
      shrinkT = 0;
      for (let i = bots.length; i < pool; i++) { const w = short(); add(worlds[w]); eff[w] = (eff[w] || 0) + 1; }
    } else if (bots.length > pool && (!pool || (shrinkT += dt) > SHRINK)) {
      const side = {}; // team modes: the bigger side gives up bots first
      for (const p of players.values()) if (p.team) side[p.team] = (side[p.team] || 0) + 1;
      const spare = bots.sort((a, b) => (side[b.team] || 0) - (side[a.team] || 0) || !!hum[a.w] - !!hum[b.w] || !!a.tgt - !!b.tgt).slice(0, bots.length - pool);
      for (const b of spare) { remove(b); eff[b.trip?.to ?? b.w]--; }
    } else if (bots.length === pool) shrinkT = 0;
    if ((balanceT -= dt) <= 0) { balanceT = 1; if (capture()) roles(); else balance(bots); }
  }

  // CTF roles, re-dealt once a second: the lowest ids of each side defend
  function roles() {
    for (const t of ['red', 'blue']) {
      const side = [...players.values()].filter((p) => p.bot && p.team === t).sort((a, b) => a.id - b.id);
      const n = Math.round(side.length * DEFEND);
      side.forEach((b, i) => (b.role = i < n ? 'defend' : 'attack'));
    }
  }

  // Send bots in worlds over quota towards the nearest world under it.
  function balance(bots) {
    const now = Date.now(), under = () => Object.keys(want).filter((w) => (eff[w] || 0) < want[w]);
    const order = bots.filter((b) => players.has(b.id) && b.trip?.why !== 'chase' && !(b.tripCD > now))
      .sort((a, b) => !!hum[a.w] - !!hum[b.w] || !!a.tgt - !!b.tgt);
    for (const b of order) {
      const e = b.trip?.to ?? b.w;
      if ((eff[e] || 0) <= (want[e] || 0)) continue;
      const cand = under();
      if (!cand.length) break;
      const D = cand.reduce((a, w) => (ringDist(b.w, w) < ringDist(b.w, a) ? w : a));
      eff[e]--; eff[D] = (eff[D] || 0) + 1;
      b.trip = D === b.w ? null : { to: D, why: 'balance', until: now + TRIP_MS };
    }
  }

  const alive = (v, w) => !v.dead && v.m && v.w === w && !((v.protUntil || 0) > Date.now());

  // Weapon for a range (player units): rail far, lightning close, machinegun
  // between, and now and then (more often for better bots) a rocket.
  function chooseWeapon(d, sk) {
    if (d > 0.8 && d < 3 && Math.random() < sk.rocket) return 'rl';
    return d > 2.6 ? 'rg' : d < 1.3 ? 'lg' : 'mg';
  }
  // ...filtered to what b has ammo for: else the next best for the range
  const usable = (b, k) => b.has[k] && b.ammo[k] >= 1;
  function armedWeapon(b, d) {
    const w = chooseWeapon(d, b.skill);
    if (usable(b, w)) return w;
    const order = d > 2.6 ? ['rg', 'mg', 'rl', 'sg'] : d < 1.3 ? ['lg', 'sg', 'mg', 'rl', 'rg'] : ['mg', 'sg', 'rl', 'rg', 'lg'];
    return order.find((k) => usable(b, k) && (k !== 'lg' || d < ARSENAL.lg.range * 0.9)) || null;
  }

  // How far a ray from B gets before scenery stops it (curvature units). In
  // K <= 0 a ray climbing above the towers never comes back down.
  function traceLen(W, B, max) {
    const { sp } = W, sc = W.world.scale, step = 0.05 * sc, top = TOWER_H * sc;
    let hPrev = -Infinity;
    for (let t = step; t < max; t += step) {
      const p = sp.apply(B, [0, 0, -sp.S(t), sp.C(t)]), h = sp.height(p);
      if (sp.K <= 0 && h > top && h > hPrev) return max;
      hPrev = h;
      if (solidAt(sp, W.tiling, p, sc)) return t;
    }
    return max;
  }
  const lapCap = (W) => (W.world.K > 0 ? TAU - 0.35 * W.world.scale : Infinity);

  // Fire n rounds of b's weapon this tick from eye frame E along (yaw, pitch)
  // relative to it; noise is the aim error (rad) for this volley.
  function fire(b, W, E, yaw, pitch, n, noise) {
    const { sp } = W, sc = W.world.scale, sk = b.skill, key = b.wep, wep = ARSENAL[key];
    n = Math.min(n, b.ammo[key] || 0);
    if (!b.has[key] || n < 1) return;
    b.ammo[key] -= n;
    let ny = noise * gauss(), np = noise * gauss() * 0.7;
    if (key === 'lg') { // a slow wander on top: the beam drifts off a target and back
      const a = sk.lgWob + noise;
      ny = a * Math.sin(b.wob) + 0.3 * ny; np = a * 0.6 * Math.sin(b.wob * 1.37 + 1) + 0.3 * np;
    }
    const sa = Math.random() * TAU, sr = spreadIn(wep, W.world) * Math.sqrt(Math.random()); // the weapon's own cone
    const F = mul(mul(E, sp.rot(0, 2, yaw + ny + sr * Math.cos(sa))), sp.rot(1, 2, pitch + np + sr * Math.sin(sa)));
    const B = sp.renorm(mul(F, sp.trans(2, -0.12 * sc)));
    stats.fired[key] += n;
    if (!wep.hitscan) {
      tally(b, key, 1, 0);
      const bid = `b${b.id}:${seq++}`;
      rockets.push({ w: b.w, B, age: 0, owner: b.id, bid: `${bid}.0` });
      broadcast({ t: 'shot', id: b.id, w: b.w, wep: key, frames: [lean(B)], bid });
      return;
    }
    // authoritative hitscan against current positions, through portals; mg/lg
    // stop at the first body, rg pierces
    const segs = raySegments(W, B, wep.range, (v, F, max) => traceLen(v, F, Math.min(max, TRACE_MAX * v.W.scale)), lapCap);
    const hit = [];
    let before = 0; // curvature units travelled in earlier worlds, for the announcer
    for (let i = 0; i < segs.length; i++) {
      const g = segs[i], gsc = g.v.W.scale, found = [];
      for (const v of players.values()) {
        if (v === b || !alive(v, g.w)) continue;
        const along = rayHit(g.v.sp, g.B, g.len, centre(g.v, v), PLAYER.hitR * gsc);
        if (along >= 0) found.push({ v, along, from: pos(g.B), info: { K: g.v.W.K, far: before + along, ported: i > 0 } });
      }
      before += g.len;
      found.sort((x, y) => x.along - y.along);
      if (!wep.pierce && found.length) { hit.push(found[0]); g.len = found[0].along; segs.length = i + 1; break; }
      hit.push(...found);
    }
    // a ray stopped by scenery that turns out to be a barrel damages it
    const end = segs.at(-1), ew = worlds[end.w], ep = ew.sp.apply(end.B, [0, 0, -ew.sp.S(end.len), ew.sp.C(end.len)]);
    const keg = (wep.pierce || !hit.length) && propNear(ew.sp, ew.tiling, ep, 0.06 * ew.W.scale, 'barrel');
    if (keg) barrels.hit(end.w, keg.id, wep.dmg * n, b);
    const hops = segs.length > 1 ? [segs.slice(1).map((g) => ({ w: g.w, f: lean(g.B), len: r6(g.len) }))] : undefined;
    broadcast({ t: 'fire', id: b.id, w: b.w, wep: key, frames: [lean(B)], lens: [r6(segs[0].len)], hops });
    tally(b, key, n, hit.length ? n : 0);
    for (const { v, from, info } of hit) {
      stats.hits[key] += n;
      hurt(v, wep.dmg * n, b, key, from, info);
    }
  }

  // Nearest opponent in b's world. The current target counts STICKY nearer so
  // bots don't flicker between targets; one other bots are already on counts
  // farther (so they don't all dogpile one human); one it chased here nearer.
  function pickTarget(b, W, here) {
    let best = null, bd = W.world.aggro;
    const skip = (key) => b.ignore && b.ignore.key === key && b.ignore.until > 0;
    for (const p of players.values()) {
      if (p === b || p.w !== b.w || p.dead || !p.m || (b.team && p.team === b.team)) continue;
      const key = `p${p.id}`;
      const dist = W.sp.dist(here, pos(p.m));
      let d = dist, on = 0;
      if (p.flag) d *= 0.5; // a flag carrier first
      for (const o of players.values()) if (o.bot && o !== b && o.tgt === key) on++;
      d *= 1 + SPREAD * on;
      if (key === b.tgt) d *= STICKY;
      if (b.prefer?.id === p.id && b.prefer.until > Date.now()) d *= 0.5;
      if (d < bd && !skip(key)) { bd = d; best = { key, p, d: dist, at: centre(W, p) }; }
    }
    return best;
  }

  // Remember the target's last two distinct positions (world coords) so its
  // velocity can be measured in the bot's current eye frame.
  function observe(b, tgt, dt, sp, sc) {
    let tr = b.track;
    if (!tr || tr.key !== tgt.key) tr = b.track = { key: tgt.key, prev: null, cur: tgt.at, span: 0, gap: 0 };
    tr.gap += dt;
    const moved = sp.dist(tr.cur, tgt.at);
    if (moved < 1e-7) return tr;
    if (moved > 0.8 * sc || tr.gap > 0.5) tr.prev = null; // respawned / portalled / stale
    else { tr.prev = tr.cur; tr.span = tr.gap; }
    tr.cur = tgt.at;
    tr.gap = 0;
    return tr;
  }

  // Line of sight: sample the geodesic from the eye towards tangent direction c
  // (log coordinates in the eye frame), stopping just short of the target.
  function clear(W, E, c) {
    const { sp } = W, sc = W.world.scale, len = Math.hypot(c[0], c[1], c[2]);
    const u = c.map((x) => x / len);
    for (let t = 0.12 * sc; t < len - PLAYER.hitR * sc; t += 0.03 * sc) {
      const s = sp.S(t), p = sp.apply(E, [u[0] * s, u[1] * s, u[2] * s, sp.C(t)]);
      if (solidAt(sp, W.tiling, p, sc)) return false;
    }
    return true;
  }

  // The lagged target estimate, kept as world points so the bot's own motion
  // doesn't disturb it: p is where it thinks the target is, a where it will be
  // 0.1 s later (its velocity). Both filters run in the eye frame's log
  // coordinates: velocity eases toward the observed one over velLag, the
  // position is predicted with it and eased toward the truth over posLag, so a
  // steady strafe is tracked but every reversal is overshot for a moment.
  function estimate(b, tgt, tr, E, Ei, dt, sp) {
    const sk = b.skill, o = sp.log(sp.apply(Ei, tgt.at));
    let vObs = [0, 0, 0];
    if (tr.prev && tr.gap < 0.15) {
      const a = sp.log(sp.apply(Ei, tr.prev));
      vObs = o.map((x, i) => (x - a[i]) / Math.max(0.02, tr.span));
    }
    let est = b.est;
    if (!est || est.key !== tgt.key) est = b.est = { key: tgt.key, p: tgt.at, a: tgt.at };
    let e = sp.log(sp.apply(Ei, est.p));
    const ea = sp.log(sp.apply(Ei, est.a));
    const kv = 1 - Math.exp(-dt / sk.velLag), kp = 1 - Math.exp(-dt / sk.posLag);
    const v = e.map((x, i) => { const vi = (ea[i] - x) / 0.1; return vi + (vObs[i] - vi) * kv; });
    e = e.map((x, i) => { const pr = x + v[i] * dt; return pr + (o[i] - pr) * kp; });
    const at = (c) => sp.apply(E, pos(sp.transl(c)));
    est.p = at(e);
    est.a = at(e.map((x, i) => x + v[i] * 0.1));
    return { e, v, o };
  }

  // Is p's crosshair on bot b (within the body's angular radius plus a margin)?
  function aimedAt(W, p, b) {
    const sp = W.sp, sc = W.W.scale;
    const T = mul(mul(p.m, sp.trans(1, PLAYER.eye * sc + (p.y || 0))), sp.rot(1, 2, p.pitch || 0));
    const q = sp.log(sp.apply(sp.inv(T), centre(W, b))), d = Math.hypot(...q);
    return d > 1e-6 && Math.acos(Math.max(-1, Math.min(1, -q[2] / d))) < 0.06 + (PLAYER.hitR * sc) / d;
  }

  // Aim at the target, choose the combat movement and say whether to shoot.
  function combat(b, W, tgt, wep, dt, cmd) {
    const { sp } = W, sc = W.W.scale, sk = b.skill;
    const E0 = mul(b.M, sp.trans(1, PLAYER.eye * sc + b.y)), Ei = sp.inv(E0);
    const tr = observe(b, tgt, dt, sp, sc);
    const { e, v, o } = estimate(b, tgt, tr, E0, Ei, dt, sp);
    // rockets: led by the flight time (iterated twice); better bots go for the feet
    let L = e;
    if (!wep.hitscan) {
      if (b.fireT > 0.3 || b.aimFeet === undefined) b.aimFeet = Math.random() < sk.feet;
      const feet = b.aimFeet ? sp.log(sp.apply(Ei, sp.lift(pos(tgt.p.m), (tgt.p.y || 0) + 0.02 * sc))) : o;
      const base = e.map((x, i) => x + feet[i] - o[i]);
      let tf = 0;
      for (let k = 0; k < 2; k++) {
        L = base.map((x, i) => x + (LEAD ? v[i] * tf * sk.lead : 0));
        tf = Math.max(0, Math.hypot(...L) - 0.12 * sc) / (wep.speed * sc);
      }
    }
    // turn the view toward it at a capped rate
    const dYaw = Math.atan2(L[0], -L[2]), dPitch = Math.atan2(L[1], Math.hypot(L[0], L[2]));
    const ty = clamp(dYaw, sk.turn * dt), tp = clamp(dPitch - b.pitch, sk.turn * dt);
    b.M = mul(b.M, sp.rot(0, 2, ty));
    b.pitch += tp;
    b.turnW += (Math.hypot(ty, tp) / dt - b.turnW) * Math.min(1, dt * 15);
    const d = Math.hypot(...o), tol = (PLAYER.hitR * sc) / Math.max(d, 1e-6);
    const err = Math.hypot(angle(dYaw - ty), dPitch - b.pitch);
    b.onT = err < tol && b.turnW < 0.5 * sk.holdTurn ? b.onT + dt : 0;
    const vd = v.reduce((s, x, i) => s + x * o[i], 0) / Math.max(d * d, 1e-9);
    const wT = Math.hypot(...v.map((x, i) => x - vd * o[i])) / Math.max(d, 1e-6); // target's angular speed

    const E = mul(b.M, sp.trans(1, PLAYER.eye * sc + b.y));
    if ((b.losT -= dt) <= 0) { b.losT = LOS_EVERY; b.los = clear(W, E, sp.log(sp.apply(sp.inv(E), tgt.at))); }
    if (b.los) {
      b.blockedT = 0;
      cmd.fwd = d > FAR * sc ? 1 : d < NEAR * sc ? -1 : 0;
    } else {
      // blocked: advance and strafe harder to get round the obstacle; give up after a while
      cmd.fwd = 1;
      b.strafeT -= dt;
      if ((b.blockedT += dt) > 2.5) b.ignore = { key: tgt.key, until: 3 };
    }
    // circle-strafe; side-step when the target's crosshair is on us; the odd hop
    if ((b.strafeT -= dt) <= 0) { b.strafe = -b.strafe; b.strafeT = rand(...sk.strafe); }
    if ((b.dodgeT -= dt) <= 0 && Math.random() < sk.dodge * dt && aimedAt(W, tgt.p, b)) {
      b.strafe = -b.strafe; b.strafeT = rand(...sk.strafe); b.dodgeT = 0.3;
      if (Math.random() < 0.35) cmd.jump = true;
    }
    if (Math.random() < sk.jump * dt) cmd.jump = true;
    cmd.side = b.strafe;
    // the shot goes along the view; it must be clear of scenery up to the target
    const u = [0, Math.sin(b.pitch) * d, -Math.cos(b.pitch) * d];
    return { E, d, err, tol, wT, clear: () => clear(W, E, u) };
  }

  // Shoot if the trigger is held (bursts for mg/lg), the reaction time has
  // passed, the view is steady enough and on target for this weapon.
  function trigger(b, W, wep, dt, a) {
    const sk = b.skill, key = b.wep;
    b.fireT -= dt;
    if (wep.cooldown < 0.2) {
      if ((b.burstT -= dt) <= 0) { b.firing = !b.firing; b.burstT = rand(...(b.firing ? sk.burst : sk.pause)); }
    } else b.firing = true;
    const steady = b.turnW < sk.holdTurn;
    const onTarget = key === 'rg' ? b.onT >= sk.settle
      : a.err < (key === 'sg' ? 0.08 : key === 'rl' ? 0.12 : 0.2) + a.tol;
    if (!(b.firing && b.fireT <= 0 && b.seen >= sk.react && steady && onTarget)) {
      if (b.fireT < 0) b.fireT = 0;
      return;
    }
    if (!b.los || !a.clear()) { stats.losBlocked++; b.fireT = 0.2; return; }
    let n = 0;
    while (b.fireT <= 0 && n < 3) { b.fireT += wep.cooldown; n++; }
    if (wep.cooldown >= 0.2) b.fireT += rand(...sk.hesitate);
    fire(b, W, a.E, 0, b.pitch, wep.hitscan ? n : 1, sk.noise + sk.angNoise * a.wT);
  }

  // No target: roam, bunny-hopping (strafe-jumps: side flips each hop, the
  // view turns into the strafe while airborne), steering back from the rim.
  function travel(b, W, dt, cmd) {
    const { sp, world } = W, sk = b.skill;
    b.wander = (b.wander + rand(-0.3, 0.3)) * 0.95;
    let turn = b.wander * dt;
    cmd.fwd = 1;
    if (sp.dist(pos(b.M), ORIGIN) > world.arenaR * 0.7) {
      const q = sp.apply(sp.inv(b.M), ORIGIN);
      turn = clamp(Math.atan2(q[0], -q[2]), 1.5 * dt);
    } else if (sk.bhop) {
      cmd.jump = true;
      cmd.side = b.hopSide;
      if (!b.ground) turn += b.hopSide * 1.4 * dt;
    }
    b.M = mul(b.M, sp.rot(0, 2, turn));
    b.pitch *= 0.9;
  }

  // Local avoidance: if the way ahead is blocked (scenery, props, or a portal
  // opening the bot isn't heading through), hop onto it when it is low
  // enough, else steer round it to the side that is clear, sticking to that
  // side for a while.
  function avoid(b, W, cmd, dt) {
    const L = Math.hypot(cmd.fwd, cmd.side);
    if (!L) return;
    const { sp } = W, sc = W.W.scale, T = W.tiling, r = 0.24 * sc, here = pos(b.M);
    const opening = (p) => W.layout.portals.some((q) => !(b.nav?.w === W.key && q.slot === b.nav.slot) && crossed(W, q, here, p));
    const free = (x, z, y) => { const p = pos(mul(b.M, sp.transl([x * r, 0, z * r]))); return walkable(sp, T, p, sc, y) && !blocked(W, p) && !opening(p); };
    const wx = cmd.side / L, wz = -cmd.fwd / L;
    if ((b.avoidT -= dt) <= 0) b.avoidS = 0;
    if (free(wx, wz, b.y)) return;
    if (b.ground && free(wx, wz, b.y + 0.18 * sc)) { cmd.jump = true; return; }
    const s0 = b.avoidS || (Math.random() < 0.5 ? 1 : -1);
    for (const s of [s0, -s0])
      for (const a of [0.7, 1.3, 1.9]) {
        const c = Math.cos(a * s), si = Math.sin(a * s), x = wx * c - wz * si, z = wx * si + wz * c;
        if (free(x, z, b.y)) { b.avoidS = s; b.avoidT = 0.6; cmd.side = x; cmd.fwd = -z; return; }
      }
  }

  // Unit normal (local x, z of frame M) of portal p's plane.
  function portalNormal(W, p, M) {
    const { sp } = W, q = sp.log(sp.apply(p.Pinv, pos(M)));
    const at = (dz) => sp.log(sp.apply(sp.inv(M), pos(mul(p.P, sp.transl([q[0], 0, q[2] + dz])))));
    const a = at(-1e-3 * W.W.scale), c = at(1e-3 * W.W.scale), l = Math.hypot(c[0] - a[0], c[2] - a[2]) || 1;
    return [(c[0] - a[0]) / l, (c[2] - a[2]) / l];
  }

  // Q3 pmove, as humans move. A step through the portal the bot is heading
  // for takes it to the other world (pmove has already carried the frame and
  // rescaled velocity and height); a step through any other opening is undone
  // and the bot slides along it as along a wall.
  function move(b, W, dt, cmd, hasTgt) {
    const h = dt / SUBSTEPS;
    avoid(b, W, cmd, dt);
    for (let i = 0; i < SUBSTEPS; i++) {
      const save = { M: b.M, vx: b.vx, vz: b.vz, vy: b.vy, y: b.y };
      const ev = pmove(W, b, h, cmd);
      if (ev.hop && b.nav?.w === W.key && ev.hop.dest === b.nav.dest) {
        arrive(b, W, ev.hop);
        W = worlds[b.w];
      } else if (ev.hop) {
        // any other opening is a wall: step back and slide along it
        const n = portalNormal(W, W.layout.portals.find((q) => q.dest === ev.hop.dest), save.M);
        const into = save.vx * n[0] + save.vz * n[1];
        Object.assign(b, save, { vx: save.vx - n[0] * into * 1.3, vz: save.vz - n[1] * into * 1.3, vf: save.M.slice(), vw: b.w });
        b.strafe = -b.strafe;
      }
      if (ev.jump) b.hopSide = -b.hopSide;
    }
    const { sp } = W, sc = W.W.scale;
    // stuck on scenery: flip the strafe, or turn away when roaming
    const slow = Math.hypot(b.vx, b.vz) < 0.3 * PLAYER.speed * sc;
    b.stuckT = (cmd.fwd || cmd.side) && slow && b.ground ? b.stuckT + dt : 0;
    if (b.stuckT > 0.3) {
      b.stuckT = 0;
      b.strafe = -b.strafe;
      if (!hasTgt) b.M = mul(b.M, sp.rot(0, 2, rand(1.5, 3)));
    }
    sp.planeFix(b.M);
    b.m = Array.from(b.M);
  }

  // ---- item seeking: now and then a bot heads for something it wants (a
  // weapon it lacks, armour, health when hurt, ammo when low), strafing there
  // while it keeps shooting. Returns the goal's world point, or null.
  const desire = (b, it) => {
    if (it.type === 'weapon') return b.has[it.wep] ? (b.ammo[it.wep] < 5 ? 0.5 : 0) : 2;
    if (it.type === 'armor') return b.armor < 100 ? (it.ar >= 100 ? 2 : 1) : 0;
    if (it.type === 'health') return b.hp < 70 ? (it.cap > 100 ? 3 : 2) * (1.5 - b.hp / 100) : it.cap > 100 ? 1 : 0;
    return b.has[it.wep] && b.ammo[it.wep] < 10 ? 0.7 : 0;
  };
  function seekItem(b, W, here, dt, fighting) {
    const sites = W.layout.pickups;
    if (b.goal) {
      const s = b.goal.w === b.w && sites[b.goal.id];
      if (s && (b.goal.t -= dt) > 0 && pickups.up(b.w, s.id) && useful(b, s.kind)) return pos(s.M);
      if (s && b.goal.t <= 0) b.skipItem = s.id; // couldn't get there: try something else next
      b.goal = null;
      b.goalT = rand(1, 3);
    }
    if ((b.goalT -= dt) > 0) return null;
    b.goalT = rand(1, 2.5);
    if (fighting && b.hp >= 50 && Math.random() < 0.5) return null;
    let best = null, bs = Infinity;
    for (const s of sites) {
      if (s.id === b.skipItem || !pickups.up(b.w, s.id) || !useful(b, s.kind)) continue;
      const want = desire(b, ITEMS[s.kind]), d = W.sp.dist(here, pos(s.M)) / W.world.scale;
      if (want > 0 && d < 6 && d / want < bs) { bs = d / want; best = s; }
    }
    b.skipItem = null;
    if (!best) return null;
    b.goal = { id: best.id, w: b.w, t: 8 };
    return pos(best.M);
  }

  // Local move direction (fwd, side) towards world point g; with no target to
  // face, the bot also turns towards it.
  function steer(b, W, g, turn, dt) {
    const sp = W.sp, q = sp.apply(sp.inv(b.M), g), x = q[0], z = -q[2], l = Math.hypot(x, z) || 1;
    if (turn) b.M = mul(b.M, sp.rot(0, 2, clamp(Math.atan2(x, z), b.skill.turn * dt)));
    return [z / l, x / l];
  }

  function think(b, W, dt) {
    const { sp } = W, sc = W.W.scale;
    if (b.dead) {
      if ((b.respawnT -= dt) > 0) return;
      const hw = home(b);
      if (hw && hw !== b.w) { b.w = hw; W = worlds[hw]; b.trip = b.nav = b.pnav = null; }
      b.M = spawnFrame(W, b);
      b.m = Array.from(b.M);
      b.dead = false;
      b.hp = PLAYER.maxHp;
      b.track = b.est = b.vf = null;
      b.y = b.vy = b.vx = b.vz = 0;
      b.goal = null;
      b.protUntil = Date.now() + SPAWN_PROT;
      return;
    }
    if (b.ignore) b.ignore.until -= dt;
    const tgt = pickTarget(b, W, pos(b.M));
    if (!capture()) chase(b, W, tgt);
    if (tgt?.key !== b.tgt) { b.tgt = tgt?.key ?? null; b.seen = 0; b.blockedT = 0; b.losT = 0; b.onT = 0; }
    b.seen += dt;
    b.wob += dt * rand(1.6, 3);
    if (tgt && ((b.wepT -= dt) <= 0 || b.seen === dt || !usable(b, b.wep))) {
      const w = armedWeapon(b, tgt.d / sc);
      if (w && w !== b.wep) { b.wep = w; b.fireT = Math.max(b.fireT, 0.25); b.onT = 0; }
      b.wepT = rand(1.2, 2.5);
    }
    const wep = ARSENAL[b.wep], cmd = { fwd: 0, side: 0, jump: false };
    if (tgt) trigger(b, W, wep, dt, combat(b, W, tgt, wep, dt, cmd));
    else { travel(b, W, dt, cmd); b.turnW = 0; }
    // a portal it is heading for, or an item it wants, overrides the movement
    // (still facing and shooting the target): a chase first, then items in a
    // world with humans, then the trip
    const obj = capture() ? objective(b, W, dt) : null;
    const item = seekItem(b, W, pos(b.M), dt, !!tgt);
    const urgent = b.trip && (b.trip.why === 'chase' || b.trip.why === 'ctf' || !hum[b.w]);
    const portal = (!item || urgent) && tripPoint(b, W, tgt, dt);
    const goal = portal || obj || item;
    if (b.exitT > 0) { // just came through: keep going the way we came out, clear of the arch
      b.exitT -= dt;
      const l = Math.hypot(b.vx, b.vz);
      [cmd.fwd, cmd.side] = l > 1e-6 ? [-b.vz / l, b.vx / l] : [1, 0];
    } else if (goal) {
      [cmd.fwd, cmd.side] = steer(b, W, goal, !tgt, dt);
      if (portal) cmd.jump = false;
    }
    move(b, W, dt, cmd, !!tgt);
    worlds[b.w].layout.pickups.forEach((s) => pickups.take(b, s.id)); // whatever it walks over and can use
  }

  // ---- CTF objectives

  // Where b should be going in CTF: another world → a 'ctf' trip (returns
  // null; tripPoint steers for the portal); this world → the point to steer
  // for, or null when it is there already (defenders inside their patrol).
  function objective(b, W, dt) {
    const sc = W.W.scale, here = pos(b.M), now = Date.now();
    const mine = ctf.where(b.team), theirs = ctf.where(ctf.enemyOf(b.team)), stand = ctf.stand(b.team);
    if (!mine || !theirs || !stand) return null;
    const hunt = mine.state !== 'home' && (b.role === 'defend' || b.id % 2 === 0);
    let g;
    if (b.flag) g = { w: stand.w, p: stand.p, r: mine.state === 'home' ? 0 : 0.6 }; // home; wait there if ours is away
    else if (hunt) g = { w: mine.w, p: mine.p, r: 0, chase: mine.carrier };
    else if (b.role === 'defend') g = { w: stand.w, p: stand.p, r: GUARD_R };
    else if (theirs.state === 'carried') g = { w: theirs.w, p: theirs.p, r: 1 }; // escort our carrier
    else g = { w: theirs.w, p: theirs.p, r: 0 };
    if (g.chase) b.prefer = { id: g.chase, until: now + 1000 };
    if (g.w !== b.w) {
      if (b.trip?.why !== 'ctf' || b.trip.to !== g.w) b.trip = { to: g.w, why: 'ctf', until: now + TRIP_MS };
      return null;
    }
    if (b.trip) b.trip = b.nav = null;
    if (!g.p || W.sp.dist(here, g.p) < (g.r + 0.05) * sc) return null;
    if (!b.pnav || b.pnav.w !== b.w || b.pnav.tile !== tileAt(W.sp, W.tiling, g.p)) b.pnav = navToPoint(W, g.p);
    b.pnav.target = g.p;
    return pointNav(W, b, b.pnav, dt);
  }

  // ---- travel between worlds

  // b's target went out of sight: if it was last seen near a portal leading to
  // the world it is in now, follow it through for a while.
  function chase(b, W, tgt) {
    const now = Date.now(), last = b.seenP;
    if (last && last.key !== tgt?.key) {
      b.seenP = null;
      const p = players.get(last.id), sc = W.W.scale;
      const busy = () => [...players.values()].filter((o) => o.bot && o.trip?.why === 'chase' && o.trip.id === last.id).length;
      const via = p && !p.dead && p.w !== b.w && last.w === b.w && now - last.t < 1500 && b.trip?.why !== 'chase' &&
        W.layout.portals.find((q) => q.dest === p.w && W.sp.dist(pos(q.P), last.pt) < CHASE_R * sc);
      if (via && busy() < MAX_CHASE) { b.trip = { to: p.w, why: 'chase', id: p.id, until: now + CHASE_MS }; stats.chases++; }
    }
    if (tgt) b.seenP = { key: tgt.key, id: tgt.p.id, w: b.w, pt: pos(tgt.p.m), t: now };
  }

  // Where to steer for the current trip (the next portal on the way round the
  // ring), or null. Also starts a roam when idle in a world without humans.
  function tripPoint(b, W, tgt, dt) {
    const now = Date.now();
    if (!b.trip && !tgt && !b.goal && !hum[b.w] && Object.keys(hum).length && !capture()) {
      if ((b.idleT = (b.idleT || 0) + dt) > ROAM) {
        // weighted towards portals with humans that way round the ring
        const ports = W.layout.portals.filter((q) => !(b.back?.slot === q.slot && b.back.until > now));
        const wt = ports.map((q) => 0.2 + Object.entries(hum).reduce((s, [w, n]) => s + (slotToward(b.w, w) === q.slot ? n / ringDist(b.w, w) : 0), 0));
        let r = Math.random() * wt.reduce((a, x) => a + x, 0), k = 0;
        while (k < ports.length - 1 && (r -= wt[k]) > 0) k++;
        if (ports[k]) { b.trip = { to: ports[k].dest, why: 'roam', until: now + TRIP_MS }; stats.roams++; }
        b.idleT = 0;
      }
    } else b.idleT = 0;
    const t = b.trip;
    if (!t) return (b.nav = null);
    if (t.to === b.w || t.until < now) { b.trip = b.nav = null; return null; }
    const slot = slotToward(b.w, t.to);
    // no straight back through the portal we came out of (ping-pong), unless chasing (or CTF)
    if (t.why !== 'chase' && t.why !== 'ctf' && b.back?.slot === slot && b.back.until > now) return (b.nav = null);
    if (!b.nav || b.nav.w !== b.w || b.nav.slot !== slot) b.nav = navTo(W, slot);
    const g = navPoint(W, b, b.nav, dt);
    if (!g) { stats.gaveUp++; b.trip = b.nav = null; b.tripCD = now + 6000; }
    return g;
  }

  // b stepped through the portal it was heading for (move()): switch worlds.
  function arrive(b, W, h) {
    const now = Date.now(), from = W.key, t = b.trip;
    b.w = h.dest; b.M = h.M; b.m = Array.from(h.M);
    b.hopAt = now; // announcer: "non-euclidean" kills
    b.tgt = b.seenP = b.track = b.est = b.goal = b.ignore = b.nav = b.pnav = null;
    b.seen = b.onT = b.losT = 0;
    b.exitT = 0.5;
    b.back = { slot: worlds[b.w].layout.portals.find((q) => q.dest === from).slot, until: now + BACK_MS };
    if (t?.why === 'chase') b.prefer = { id: t.id, until: now + 5000 };
    if (t?.to === b.w) b.trip = null;
    stats.crossings++;
  }

  // Bot rockets. Humans in the blast compute their own splash from the
  // 'boom' (as for human rockets); bots in it are damaged here.
  function tickRockets(dt) {
    const n = 3, h = dt / n;
    for (const r of rockets) {
      const W = worlds[r.w], sp = W.sp, sc = W.world.scale;
      for (let i = 0; i < n && !r.dead; i++) {
        const prev = pos(r.B);
        r.B = sp.renorm(mul(r.B, sp.trans(2, -RL.speed * sc * h)));
        r.age += h;
        const bp = pos(r.B);
        if (!Number.isFinite(bp[3])) { r.dead = true; break; }
        let at = solidAt(sp, W.tiling, bp, sc) ? prev : r.age >= RL.life ? bp : null;
        if (!at) for (const v of players.values()) {
          if (!alive(v, r.w) || (v.id === r.owner && r.age < 0.4)) continue;
          if (sp.dist(bp, centre(W, v)) < (PLAYER.hitR + 0.06) * sc) { at = bp; break; }
        }
        if (at) boom(r, W, at);
      }
    }
    rockets = rockets.filter((r) => !r.dead);
  }

  function boom(r, W, p) {
    const sp = W.sp, R = RL.splash * W.world.scale, owner = players.get(r.owner) || null;
    r.dead = true;
    broadcast({ t: 'boom', id: r.owner, w: r.w, p: lean(p), bid: r.bid, wep: 'rl' });
    for (const v of players.values()) {
      if (!v.bot || !alive(v, r.w)) continue;
      const d = sp.dist(p, centre(W, v));
      if (d >= R) continue;
      const dmg = Math.round(RL.dmg * (1 - d / R) * (v.id === r.owner ? SELF_SPLASH : 1));
      if (dmg > 0) { stats.hits.rl++; damage(v, dmg, owner, 'rl'); }
    }
    barrels.splash(r.w, p, R, RL.dmg, owner);
  }

  if (process.env.HYPO_BOT_STATS) setInterval(() => console.log('bots', JSON.stringify(stats)), 5000).unref();

  return {
    stats,
    tick(dt) {
      populate(dt);
      if (!live()) return void (rockets = []); // frozen: countdown, intermission
      for (const b of players.values()) if (b.bot) think(b, worlds[b.w], dt);
      tickRockets(dt);
    },
    defaultSkill: BOT_SKILL,
    setSkill(n) {
      level = Math.max(1, Math.min(5, Math.round(n) || BOT_SKILL));
      for (const b of players.values()) if (b.bot) b.skill = skillOf();
    },
    kick(id) { const b = players.get(id); if (b?.bot) remove(b); },
    // called by damage() when a bot's hp runs out
    died(b) {
      b.dead = true;
      b.wep = 'mg';
      b.respawnT = RESPAWN;
      if (capture()) b.trip = b.nav = b.pnav = null;
      // teams: a side two or more up gives a dead bot to the other
      if (b.team && teams()) {
        const n = { red: 0, blue: 0 };
        for (const p of players.values()) if (n[p.team] !== undefined) n[p.team]++;
        const o = b.team === 'red' ? 'blue' : 'red';
        if (n[b.team] - n[o] >= 2) b.team = o;
      }
    },
  };
}
