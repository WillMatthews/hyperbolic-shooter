// Server-side bots. They live in `players` like humans (ws = null), walk with
// the same collision test and fire the ARSENAL. Hitscan (mg/lg/rg) is
// resolved here against current positions and relayed as 'fire' for visuals;
// rockets are simulated here, relayed as 'shot', and detonate with a 'boom'
// from which human victims work out their own splash (bots get theirs here).
//
// Each bot picks the nearest opponent and a weapon for the range (among those
// it has ammo for), now and then heads for an item it wants, leads its target
// from its observed velocity, holds fire while scenery blocks the geodesic to
// it, and has its own skill (reaction time, aim noise and wobble, strafe rhythm).

import { ORIGIN, mul, pos, walkable, solidAt } from './public/geom.js';
import { PLAYER, ARSENAL, BOT_NAMES, ITEMS, newKit, useful } from './public/shared.js';
import { lean, r6, rayHit } from './public/netcode.js';

const RL = ARSENAL.rl;
const SELF_SPLASH = 0.5;   // own rockets hurt half (as for humans)
const TRACE_MAX = 8;       // player units a missed hitscan ray is traced for visuals
const SPAWN_PROT = 1000;   // ms, a fresh bot can't be hit
const MIN_PEOPLE = +(process.env.HYPO_BOTS ?? 3); // humans + bots per occupied world
const RESPAWN = 2;         // s
const NEAR = 1, FAR = 1.6; // preferred range band, player units
const TURN = 3.2;          // rad/s
const STICKY = 0.75;       // current target's distance multiplier when re-choosing
const LOS_EVERY = 0.12;    // s between line-of-sight checks
const LEAD = process.env.HYPO_BOT_LEAD !== '0'; // A/B switch for tests
const rand = (a, b) => a + Math.random() * (b - a);
const clamp = (x, a) => Math.max(-a, Math.min(a, x));

export function createBots({ worlds, players, broadcast, damage, hurt, feed, pickups, newId, colors }) {
  let rockets = []; // {w, B, age, owner, bid}
  let seq = 0;
  const stats = { fired: { mg: 0, lg: 0, rg: 0, rl: 0 }, hits: { mg: 0, lg: 0, rg: 0, rl: 0 }, losBlocked: 0 };

  const spawnFrame = (W) => {
    const s = W.layout.spawns, t = s[Math.floor(Math.random() * s.length)];
    return W.sp.planeFix(mul(t.M, W.sp.rot(0, 2, rand(0, 2 * Math.PI))));
  };
  const centre = (W, p) => W.sp.lift(pos(p.m), (p.y || 0) + PLAYER.body * W.world.scale);

  // 0 = rookie, 1 = sharp; everything else follows from it with some jitter
  function skillOf() {
    const k = Math.random();
    return {
      react: rand(0.25, 0.4) + (1 - k) * 0.35,      // s before the first shot at a new target
      noise: rand(0.012, 0.02) + (1 - k) * 0.035,   // rad of aim noise
      strafe: [0.6 + (1 - k) * 1.2, 1.4 + (1 - k) * 1.8], // s between strafe flips
      rate: 0.85 + (1 - k) * 0.4,                   // fire interval multiplier
      lead: 0.75 + k * 0.25,                        // fraction of the predicted lead used
      wobble: 0.05 + (1 - k) * 0.08,                // rad of slow hitscan tracking error
    };
  }

  function add(W) {
    const used = new Set([...players.values()].map((p) => p.name));
    const free = BOT_NAMES.filter((n) => !used.has(n));
    const id = newId();
    const name = free.length ? free[Math.floor(Math.random() * free.length)] : `Bot ${id}`;
    const M = spawnFrame(W);
    players.set(id, {
      id, ws: null, bot: true, name, color: colors[id % colors.length], w: W.key, M, m: Array.from(M),
      pitch: 0, y: 0, hp: PLAYER.maxHp, score: 0, deaths: 0, wep: 'mg', dead: false, protUntil: Date.now() + SPAWN_PROT,
      respawnT: 0, strafe: 1, strafeT: rand(1, 3), fireT: rand(0.6, 1.2), wander: 0, wepT: 0, burstT: rand(0.6, 1.4), wob: rand(0, 6),
      skill: skillOf(), tgt: null, seen: 0, track: null, losT: 0, los: true, goal: null, goalT: rand(0.5, 2), ...newKit(),
    });
    feed(`${name} (bot) entered ${W.world.name.toLowerCase()} space`);
  }

  function remove(b) {
    players.delete(b.id);
    broadcast({ t: 'leave', id: b.id });
  }

  // keep humans + bots >= MIN_PEOPLE in every world that has a human
  function populate() {
    for (const W of Object.values(worlds)) {
      const here = [...players.values()].filter((p) => p.w === W.key);
      const humans = here.filter((p) => !p.bot).length;
      const bots = here.filter((p) => p.bot);
      const want = humans ? Math.max(0, MIN_PEOPLE - humans) : 0;
      for (let i = bots.length; i < want; i++) add(W);
      for (const b of bots.slice(want)) remove(b);
    }
  }

  const alive = (v, w) => !v.dead && v.m && v.w === w && !((v.protUntil || 0) > Date.now());

  // Weapon for a range (player units): rail far, lightning close, machinegun
  // between, and now and then a rocket.
  function chooseWeapon(d) {
    if (d > 0.8 && d < 3 && Math.random() < 0.25) return 'rl';
    return d > 2.6 ? 'rg' : d < 1.3 ? 'lg' : 'mg';
  }
  // ...filtered to what b has ammo for: else the next best for the range
  const usable = (b, k) => b.has[k] && b.ammo[k] >= 1;
  function armedWeapon(b, d) {
    const w = chooseWeapon(d);
    if (usable(b, w)) return w;
    const order = d > 2.6 ? ['rg', 'mg', 'rl', 'sg'] : d < 1.3 ? ['lg', 'sg', 'mg', 'rl', 'rg'] : ['mg', 'sg', 'rl', 'rg', 'lg'];
    return order.find((k) => usable(b, k) && (k !== 'lg' || d < ARSENAL.lg.range * 0.9)) || null;
  }

  // How far a ray from B gets before scenery stops it (curvature units).
  function traceLen(W, B, max) {
    const { sp } = W, sc = W.world.scale, step = 0.05 * sc;
    for (let t = step; t < max; t += step)
      if (solidAt(sp, W.tiling, sp.apply(B, [0, 0, -sp.S(t), sp.C(t)]), sc)) return t;
    return max;
  }

  // Fire n rounds of b's weapon this tick along (yaw, pitch) from the eye.
  function fire(b, W, yaw, pitch, n) {
    const { sp } = W, sc = W.world.scale, sk = b.skill, key = b.wep, wep = ARSENAL[key];
    n = Math.min(n, b.ammo[key] || 0);
    if (!b.has[key] || n < 1) return;
    b.ammo[key] -= n;
    const jit = () => rand(0.5, 1) * sk.noise * (Math.random() < 0.5 ? -1 : 1);
    // hitscan has no flight time to hide behind: add a slow tracking wobble
    const wob = wep.hitscan ? sk.wobble * (key === 'lg' ? 1.5 : 1) : 0;
    const sa = Math.random() * 2 * Math.PI, sr = (wep.spread || 0) * Math.sqrt(Math.random()); // the weapon's own cone
    const ey = yaw + jit() + wob * Math.sin(b.wob) + sr * Math.cos(sa), ep = pitch + jit() + wob * 0.6 * Math.sin(b.wob * 1.37 + 1) + sr * Math.sin(sa);
    const E = mul(mul(mul(b.M, sp.trans(1, PLAYER.eye * sc)), sp.rot(0, 2, ey)), sp.rot(1, 2, ep));
    const B = sp.renorm(mul(E, sp.trans(2, -0.12 * sc)));
    stats.fired[key] += n;
    if (!wep.hitscan) {
      const bid = `b${b.id}:${seq++}`;
      rockets.push({ w: b.w, B, age: 0, owner: b.id, bid: `${bid}.0` });
      broadcast({ t: 'shot', id: b.id, w: b.w, wep: key, frames: [lean(B)], bid });
      return;
    }
    // authoritative hitscan against current positions; mg/lg stop at the first body, rg pierces
    const range = Math.min(wep.range * sc, W.world.K > 0 ? 2 * Math.PI - 0.35 * sc : Infinity);
    const victims = [];
    for (const v of players.values()) {
      if (v === b || !alive(v, b.w)) continue;
      const along = rayHit(sp, B, range, centre(W, v), PLAYER.hitR * sc);
      if (along >= 0) victims.push({ v, along });
    }
    victims.sort((x, y) => x.along - y.along);
    let len = traceLen(W, B, Math.min(range, Math.max(TRACE_MAX * sc, (victims.at(-1)?.along ?? 0) + 0.05 * sc)));
    const hit = victims.filter((h) => h.along < len);
    if (key !== 'rg' && hit.length) { hit.length = 1; len = hit[0].along; }
    broadcast({ t: 'fire', id: b.id, w: b.w, wep: key, frames: [lean(B)], lens: [r6(len)] });
    for (const { v } of hit) {
      stats.hits[key] += n;
      hurt(v, wep.dmg * n, b, key, pos(B));
    }
  }

  // Nearest opponent in b's world. The current target counts STICKY nearer so
  // bots don't flicker between targets.
  function pickTarget(b, W, here) {
    let best = null, bd = W.world.aggro;
    const skip = (key) => b.ignore && b.ignore.key === key && b.ignore.until > 0;
    for (const p of players.values()) {
      if (p === b || p.w !== b.w || p.dead || !p.m) continue;
      const key = `p${p.id}`;
      let d = W.sp.dist(here, pos(p.m));
      if (key === b.tgt) d *= STICKY;
      if (d < bd && !skip(key)) { bd = d; best = { key, p, d, at: centre(W, p) }; }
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
    if (turn) b.M = mul(b.M, sp.rot(0, 2, clamp(Math.atan2(x, z), TURN * dt)));
    return [z / l, x / l];
  }

  function think(b, W, dt) {
    const { sp, world } = W, sc = world.scale, sk = b.skill;
    if (b.dead) {
      if ((b.respawnT -= dt) > 0) return;
      b.M = spawnFrame(W);
      b.m = Array.from(b.M);
      b.dead = false;
      b.hp = PLAYER.maxHp;
      b.track = null;
      b.goal = null;
      b.protUntil = Date.now() + SPAWN_PROT;
      return;
    }
    const here = pos(b.M);
    if (b.ignore) b.ignore.until -= dt;
    const tgt = pickTarget(b, W, here);
    if (tgt?.key !== b.tgt) { b.tgt = tgt?.key ?? null; b.seen = 0; b.blockedT = 0; b.losT = 0; }
    b.seen += dt;

    let fwd = 1, side = 0, speed = 0.6, yaw = 0, pitch = 0, shotClear = null;
    b.wob += dt * rand(1.6, 3);
    if (tgt && ((b.wepT -= dt) <= 0 || b.seen === dt || !usable(b, b.wep))) {
      const w = armedWeapon(b, tgt.d / sc);
      if (w && w !== b.wep) { b.wep = w; b.fireT = Math.max(b.fireT, 0.25); }
      b.wepT = rand(1.2, 2.5);
    }
    const wep = ARSENAL[b.wep];
    if (tgt) {
      const E = mul(b.M, sp.trans(1, PLAYER.eye * sc)), Ei = sp.inv(E);
      const tr = observe(b, tgt, dt, sp, sc);
      const c = sp.log(sp.apply(Ei, tgt.at));
      // rockets go for the feet, for the splash
      const aim = wep.hitscan ? c : sp.log(sp.apply(Ei, sp.lift(pos(tgt.p.m), (tgt.p.y || 0) + 0.02 * sc)));
      // Lead: velocity in log coordinates of the eye frame (geodesics from the
      // eye are straight lines there, so angular lead comes out right), then
      // extrapolate by the bullet's flight time, iterated twice.
      let L = aim;
      if (LEAD && tr.prev) {
        const a = sp.log(sp.apply(Ei, tr.prev)), v = c.map((x, i) => (x - a[i]) / Math.max(0.02, tr.span));
        let tf = 0;
        for (let k = 0; k < 2; k++) {
          const ahead = tr.gap + tf * sk.lead;
          L = aim.map((x, i) => x + v[i] * ahead);
          tf = wep.hitscan ? 0 : Math.max(0, Math.hypot(...L) - 0.12 * sc) / (wep.speed * sc);
        }
      }
      yaw = Math.atan2(L[0], -L[2]);
      pitch = Math.atan2(L[1], Math.hypot(L[0], L[2]));
      const turn = clamp(yaw, TURN * dt);
      b.M = mul(b.M, sp.rot(0, 2, turn));
      yaw -= turn;
      b.pitch = pitch;
      if ((b.losT -= dt) <= 0) { b.losT = LOS_EVERY; b.los = clear(W, E, c); }
      // the shot itself must be clear too: re-check along the led aim line when ready to fire
      shotClear = () => clear(W, E, L);
      const best = Math.hypot(...c);
      if (b.los) {
        b.blockedT = 0;
        fwd = best > FAR * sc ? 1 : best < NEAR * sc ? -1 : 0;
      } else {
        // blocked: advance and strafe harder to get round the obstacle; give up after a while
        fwd = 1;
        b.strafeT -= dt;
        if ((b.blockedT += dt) > 2.5) b.ignore = { key: tgt.key, until: 3 };
      }
      if ((b.strafeT -= dt) <= 0) { b.strafe = -b.strafe; b.strafeT = rand(...sk.strafe); }
      side = b.strafe;
      speed = 1;
    } else {
      b.wander = (b.wander + rand(-0.3, 0.3)) * 0.95;
      let turn = b.wander * dt;
      if (sp.dist(here, ORIGIN) > world.arenaR * 0.7) {
        const q = sp.apply(sp.inv(b.M), ORIGIN);
        turn = clamp(Math.atan2(q[0], -q[2]), 1.5 * dt);
      }
      b.M = mul(b.M, sp.rot(0, 2, turn));
      b.pitch *= 0.9;
    }

    const goal = seekItem(b, W, here, dt, !!tgt);
    if (goal) { [fwd, side] = steer(b, W, goal, !tgt, dt); speed = 1; }

    if (fwd || side) {
      // PLAYER.speed is the players' Q3 run speed (320 qu/s), so full-speed bots keep up
      const step = (PLAYER.speed * sc * speed * dt) / Math.hypot(fwd, side);
      const tryMove = (sx, sz) => {
        const N = sp.planeFix(mul(mul(b.M, sp.trans(0, sx)), sp.trans(2, -sz)));
        if (!walkable(sp, W.tiling, pos(N), sc)) return false;
        b.M = N;
        return true;
      };
      if (!tryMove(side * step, fwd * step)) {
        if (side) { b.strafe = -b.strafe; b.strafeT = rand(...sk.strafe); }
        if (!tryMove(0, fwd * step) && !tgt) b.M = mul(b.M, sp.rot(0, 2, rand(1.5, 3)));
      }
    }
    sp.planeFix(b.M);
    b.m = Array.from(b.M);

    // mg/lg fire in bursts; rg/rl one at a time with a little hesitation
    b.fireT -= dt;
    if (tgt && b.fireT <= 0 && Math.abs(yaw) < 0.15 && b.seen >= sk.react) {
      if (!b.los || !shotClear()) { stats.losBlocked++; b.fireT = 0.2; }
      else {
        let n = 0;
        const gap = wep.cooldown * (wep.hitscan && wep.cooldown < 0.2 ? sk.rate : 1);
        while (b.fireT <= 0 && n < 3) { b.fireT += gap; n++; }
        if (!(wep.cooldown < 0.2)) b.fireT += rand(0.1, 0.5) * sk.rate;
        else if ((b.burstT -= gap * n) <= 0) { b.burstT = rand(0.6, 1.4); b.fireT += rand(0.25, 0.6) * sk.rate; }
        fire(b, W, yaw, pitch, wep.hitscan ? n : 1);
      }
    } else if (b.fireT < 0) b.fireT = 0;
    W.layout.pickups.forEach((s) => pickups.take(b, s.id)); // whatever it walks over and can use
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
  }

  if (process.env.HYPO_BOT_STATS) setInterval(() => console.log('bots', JSON.stringify(stats)), 5000).unref();

  return {
    stats,
    tick(dt) {
      populate();
      for (const b of players.values()) if (b.bot) think(b, worlds[b.w], dt);
      tickRockets(dt);
    },
    // called by damage() when a bot's hp runs out
    died(b) {
      b.dead = true;
      b.wep = 'mg';
      b.respawnT = RESPAWN;
    },
  };
}
