// Server-side bots. They live in `players` like humans (ws = null), walk with
// the same collision test and fire rifle bullets that every client simulates,
// so humans self-report bot hits exactly as they do human ones. Bullets from
// bots that hit other bots or drones have no client owner, so the server
// simulates those itself. Drones ramming bots is also checked here.
//
// Each bot picks the nearest threat (players weighted over drones), leads it
// from its observed velocity, holds fire while scenery blocks the geodesic to
// it, and has its own skill (reaction time, aim noise, strafe rhythm).

import { ORIGIN, mul, pos, walkable, solidAt } from './public/geom.js';
import { PLAYER, WEAPONS, DRONE, BOT_NAMES } from './public/shared.js';

const RIFLE = WEAPONS.rifle;
const MIN_PEOPLE = 3;      // humans + bots per occupied world
const RESPAWN = 2;         // s
const NEAR = 1, FAR = 1.6; // preferred range band, player units
const TURN = 3.2;          // rad/s
const DRONE_BIAS = 1.6;    // a drone counts as this much farther away than a player
const STICKY = 0.75;       // current target's distance multiplier when re-choosing
const LOS_EVERY = 0.12;    // s between line-of-sight checks
const LEAD = process.env.HYPO_BOT_LEAD !== '0'; // A/B switch for tests
const rand = (a, b) => a + Math.random() * (b - a);
const clamp = (x, a) => Math.max(-a, Math.min(a, x));

export function createBots({ worlds, players, broadcast, feed, damage, claimBullet, pickups, newId, colors }) {
  let shots = []; // bot bullets: {w, B, age, owner, bid}
  let seq = 0;
  const stats = { shots: 0, losBlocked: 0, droneShots: 0, droneKills: 0 };

  const spawnFrame = (W) => {
    const s = W.layout.spawns, t = s[Math.floor(Math.random() * s.length)];
    return W.sp.planeFix(mul(t.M, W.sp.rot(0, 2, rand(0, 2 * Math.PI))));
  };
  const centre = (W, p) => W.sp.lift(pos(p.m), (p.y || 0) + PLAYER.body * W.world.scale);
  const droneAt = (W, d) => W.sp.lift(pos(d.M), DRONE.height * W.world.scale);

  // 0 = rookie, 1 = sharp; everything else follows from it with some jitter
  function skillOf() {
    const k = Math.random();
    return {
      react: rand(0.25, 0.4) + (1 - k) * 0.35,      // s before the first shot at a new target
      noise: rand(0.012, 0.02) + (1 - k) * 0.035,   // rad of aim noise
      strafe: [0.6 + (1 - k) * 1.2, 1.4 + (1 - k) * 1.8], // s between strafe flips
      rate: 0.85 + (1 - k) * 0.4,                   // fire interval multiplier
      lead: 0.75 + k * 0.25,                        // fraction of the predicted lead used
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
      pitch: 0, y: 0, hp: PLAYER.maxHp, score: 0, deaths: 0, wep: 'rifle', dead: false,
      respawnT: 0, strafe: 1, strafeT: rand(1, 3), fireT: rand(0.6, 1.2), wander: 0,
      skill: skillOf(), tgt: null, seen: 0, track: null, losT: 0, los: true,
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

  function fire(b, W, yaw, pitch, drone) {
    const { sp } = W, sc = W.world.scale, a = b.skill.noise;
    const n = () => rand(0.5, 1) * a * (Math.random() < 0.5 ? -1 : 1);
    const E = mul(mul(mul(b.M, sp.trans(1, PLAYER.eye * sc)), sp.rot(0, 2, yaw + n())), sp.rot(1, 2, pitch + n()));
    const B = sp.renorm(mul(E, sp.trans(2, -0.12 * sc)));
    const bid = `b${b.id}:${seq++}`;
    shots.push({ w: b.w, B, age: 0, owner: b.id, bid: `${bid}.0` });
    broadcast({ t: 'shot', id: b.id, w: b.w, wep: 'rifle', frames: [Array.from(B)], bid });
    stats.shots++;
    if (drone) stats.droneShots++;
  }

  // Nearest threat in b's world: players and bots, or drones (counted DRONE_BIAS
  // farther). The current target counts STICKY nearer so bots don't flicker.
  function pickTarget(b, W, here) {
    let best = null, bd = W.world.aggro;
    const skip = (key) => b.ignore && b.ignore.key === key && b.ignore.until > 0;
    const consider = (key, d, at, drone) => {
      if (key === b.tgt) d *= STICKY;
      if (d < bd && !skip(key)) { bd = d; best = { key, at, drone }; }
    };
    for (const p of players.values())
      if (p !== b && p.w === b.w && !p.dead && p.m) consider(`p${p.id}`, W.sp.dist(here, pos(p.m)), centre(W, p), false);
    for (const d of W.drones.values()) consider(`d${d.id}`, W.sp.dist(here, pos(d.M)) * DRONE_BIAS, droneAt(W, d), true);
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

  function think(b, W, dt) {
    const { sp, world } = W, sc = world.scale, sk = b.skill;
    if (b.dead) {
      if ((b.respawnT -= dt) > 0) return;
      b.M = spawnFrame(W);
      b.m = Array.from(b.M);
      b.dead = false;
      b.hp = PLAYER.maxHp;
      b.track = null;
      return;
    }
    const here = pos(b.M);
    if (b.ignore) b.ignore.until -= dt;
    const tgt = pickTarget(b, W, here);
    if (tgt?.key !== b.tgt) { b.tgt = tgt?.key ?? null; b.seen = 0; b.blockedT = 0; b.losT = 0; }
    b.seen += dt;

    let fwd = 1, side = 0, speed = 0.6, yaw = 0, pitch = 0, shotClear = null;
    if (tgt) {
      const E = mul(b.M, sp.trans(1, PLAYER.eye * sc)), Ei = sp.inv(E);
      const tr = observe(b, tgt, dt, sp, sc);
      const c = sp.log(sp.apply(Ei, tgt.at));
      // Lead: velocity in log coordinates of the eye frame (geodesics from the
      // eye are straight lines there, so angular lead comes out right), then
      // extrapolate by the bullet's flight time, iterated twice.
      let L = c;
      if (LEAD && tr.prev) {
        const a = sp.log(sp.apply(Ei, tr.prev)), v = c.map((x, i) => (x - a[i]) / Math.max(0.02, tr.span));
        let tf = 0;
        for (let k = 0; k < 2; k++) {
          const ahead = tr.gap + tf * sk.lead;
          L = c.map((x, i) => x + v[i] * ahead);
          tf = Math.max(0, Math.hypot(...L) - 0.12 * sc) / (RIFLE.speed * sc);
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
        fwd = tgt.drone ? 0 : best > FAR * sc ? 1 : best < NEAR * sc ? -1 : 0;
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

    if (fwd || side) {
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

    b.fireT -= dt;
    if (tgt && b.fireT <= 0 && Math.abs(yaw) < 0.15 && b.seen >= sk.react) {
      if (!b.los || !shotClear()) { stats.losBlocked++; b.fireT = 0.2; }
      else {
        b.fireT = rand(0.45, 0.95) * sk.rate;
        fire(b, W, yaw, pitch, tgt.drone);
      }
    }
    if (b.hp < PLAYER.maxHp) W.layout.pickups.forEach((s) => pickups.take(b, s.id));
  }

  // bot bullets vs bots and drones (humans self-report theirs); substeps keep fast bullets from tunnelling
  function tickShots(dt) {
    const n = 4, h = dt / n;
    for (const s of shots) {
      const W = worlds[s.w], sp = W.sp, sc = W.world.scale;
      for (let i = 0; i < n && !s.dead; i++) {
        s.B = sp.renorm(mul(s.B, sp.trans(2, -RIFLE.speed * sc * h)));
        s.age += h;
        const bp = pos(s.B);
        // hyperbolic bullets climb away and overflow to NaN late in life
        if (!Number.isFinite(bp[3]) || solidAt(sp, W.tiling, bp, sc)) { s.dead = true; break; }
        for (const v of players.values()) {
          if (!v.bot || v.dead || v.w !== s.w || (v.id === s.owner && s.age < 0.4)) continue;
          if (!(sp.dist(bp, centre(W, v)) < PLAYER.hitR * sc)) continue;
          s.dead = true;
          if (claimBullet(s.bid)) damage(v, RIFLE.dmg, players.get(s.owner) || null, 'rifle');
          break;
        }
        if (s.dead) break;
        for (const d of W.drones.values()) {
          if (!(sp.dist(bp, droneAt(W, d)) < DRONE.radius * sc)) continue;
          s.dead = true;
          if (!claimBullet(s.bid) || (d.hp -= RIFLE.dmg) > 0) break;
          W.drones.delete(d.id);
          stats.droneKills++;
          const owner = players.get(s.owner);
          if (owner) owner.score += 1;
          broadcast({ t: 'pop', w: W.key, m: Array.from(d.M) });
          break;
        }
      }
    }
    shots = shots.filter((s) => !s.dead && s.age < RIFLE.life);
  }

  // drones ram bots the way clients report rams on themselves
  function ram(W) {
    const sc = W.world.scale;
    for (const d of W.drones.values()) {
      const dp = W.sp.lift(pos(d.M), DRONE.height * sc);
      for (const b of players.values()) {
        if (!b.bot || b.dead || b.w !== W.key || W.sp.dist(dp, centre(W, b)) >= (DRONE.radius + 0.05) * sc) continue;
        W.drones.delete(d.id);
        broadcast({ t: 'pop', w: W.key, m: Array.from(d.M) });
        damage(b, DRONE.dmg, null, 'drone');
        break;
      }
    }
  }

  if (process.env.HYPO_BOT_STATS) setInterval(() => console.log('bots', JSON.stringify(stats)), 5000).unref();

  return {
    stats,
    tick(dt) {
      populate();
      for (const b of players.values()) if (b.bot) think(b, worlds[b.w], dt);
      tickShots(dt);
      for (const W of Object.values(worlds)) ram(W);
    },
    // called by damage() when a bot's hp runs out
    died(b) {
      b.dead = true;
      b.respawnT = RESPAWN;
    },
  };
}
