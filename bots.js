// Server-side bots. They live in `players` like humans (ws = null), walk with
// the same collision test and fire rifle bullets that every client simulates,
// so humans self-report bot hits exactly as they do human ones. Bullets from
// bots that hit other bots have no client owner, so the server simulates
// those itself. Drones ramming bots is also checked here.

import { ORIGIN, mul, pos, walkable, solidAt } from './public/geom.js';
import { PLAYER, WEAPONS, DRONE, BOT_NAMES } from './public/shared.js';

const RIFLE = WEAPONS.rifle;
const MIN_PEOPLE = 3;      // humans + bots per occupied world
const RESPAWN = 2;         // s
const NEAR = 1, FAR = 1.6; // preferred range band, player units
const TURN = 3.2;          // rad/s
const rand = (a, b) => a + Math.random() * (b - a);
const clamp = (x, a) => Math.max(-a, Math.min(a, x));

export function createBots({ worlds, players, broadcast, feed, damage, claimBullet, pickups, newId, colors }) {
  let shots = []; // bot bullets: {w, B, age, owner, bid}
  let seq = 0;

  const spawnFrame = (W) => {
    const s = W.layout.spawns, t = s[Math.floor(Math.random() * s.length)];
    return W.sp.planeFix(mul(t.M, W.sp.rot(0, 2, rand(0, 2 * Math.PI))));
  };
  const centre = (W, p) => W.sp.lift(pos(p.m), (p.y || 0) + PLAYER.body * W.world.scale);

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

  function fire(b, W, yaw, pitch) {
    const { sp } = W, sc = W.world.scale;
    const n = () => rand(0.03, 0.06) * (Math.random() < 0.5 ? -1 : 1);
    const E = mul(mul(mul(b.M, sp.trans(1, PLAYER.eye * sc)), sp.rot(0, 2, yaw + n())), sp.rot(1, 2, pitch + n()));
    const B = sp.renorm(mul(E, sp.trans(2, -0.12 * sc)));
    const bid = `b${b.id}:${seq++}`;
    shots.push({ w: b.w, B, age: 0, owner: b.id, bid: `${bid}.0` });
    broadcast({ t: 'shot', id: b.id, w: b.w, wep: 'rifle', frames: [Array.from(B)], bid });
  }

  function think(b, W, dt) {
    const { sp, world } = W, sc = world.scale;
    if (b.dead) {
      if ((b.respawnT -= dt) > 0) return;
      b.M = spawnFrame(W);
      b.m = Array.from(b.M);
      b.dead = false;
      b.hp = PLAYER.maxHp;
      return;
    }
    const here = pos(b.M);
    let tgt = null, best = world.aggro;
    for (const p of players.values()) {
      if (p === b || p.w !== b.w || p.dead || !p.m) continue;
      const d = sp.dist(here, pos(p.m));
      if (d < best) { best = d; tgt = p; }
    }

    let fwd = 1, side = 0, speed = 0.6, yaw = 0, pitch = 0;
    if (tgt) {
      // aim along the true geodesic: target direction in the eye frame
      const tc = centre(W, tgt);
      const q = sp.apply(sp.inv(mul(b.M, sp.trans(1, PLAYER.eye * sc))), tc);
      yaw = Math.atan2(q[0], -q[2]);
      pitch = Math.atan2(q[1], Math.hypot(q[0], q[2]));
      const turn = clamp(yaw, TURN * dt);
      b.M = mul(b.M, sp.rot(0, 2, turn));
      yaw -= turn;
      b.pitch = pitch;
      fwd = best > FAR * sc ? 1 : best < NEAR * sc ? -1 : 0;
      if ((b.strafeT -= dt) <= 0) { b.strafe = -b.strafe; b.strafeT = rand(1, 3); }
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
        if (side) { b.strafe = -b.strafe; b.strafeT = rand(1, 3); }
        if (!tryMove(0, fwd * step) && !tgt) b.M = mul(b.M, sp.rot(0, 2, rand(1.5, 3)));
      }
    }
    sp.planeFix(b.M);
    b.m = Array.from(b.M);

    b.fireT -= dt;
    if (tgt && b.fireT <= 0 && Math.abs(yaw) < 0.15) {
      b.fireT = rand(0.45, 0.95);
      fire(b, W, yaw, pitch);
    }
    if (b.hp < PLAYER.maxHp) W.layout.pickups.forEach((s) => pickups.take(b, s.id));
  }

  // bot bullets vs bots (humans self-report theirs); substeps keep fast bullets from tunnelling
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

  return {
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
