// Spawn points (server side, for humans and bots). Q3's "random among the
// farthest": every spawn tile is scored by its distance to the nearest living
// enemy in that world; tiles an enemy within SEEN_R can see are avoided; one
// of the best few is picked at random. The spawn faces the arena centre when
// that way is open, else the nearest open direction — never a wall within
// MIN_CLEAR. Collision comes from solidAt/walkable, so any scenery they know
// about (props included) is respected.
//
// Teams: only the other team counts as enemies, and a tile scores better the
// nearer it is to a living teammate or the team's anchor (its flag stand in
// CTF), FRIEND_W per player unit, so you come back near your side.

import { ORIGIN, mul, pos, solidAt, walkable } from './public/geom.js';
import { PLAYER } from './public/shared.js';

const SEEN_R = 3;      // player units: an enemy this close with line of sight rules a tile out
const BEST = 3;        // pick among this many farthest tiles (or the farthest 10 %)
const MIN_CLEAR = 1;   // player units of open space required straight ahead
const WANT_CLEAR = 1.5; // ...and what counts as "open" when choosing a direction
const LOOK = 3;        // how far ahead clearance is measured
const YAWS = 24;       // directions tried when the centre is blocked
const FAR = 10;        // player units: enemies farther than this all count the same
const FRIEND_W = 0.5;  // score per player unit nearer a teammate / the anchor
const angle = (a) => Math.atan2(Math.sin(a), Math.cos(a));

// Does the geodesic a→b pass through scenery? (a normalised linear blend of
// the end points stays on the geodesic in all three models)
export function sightBlocked(sp, tiling, a, b, sc) {
  const n = Math.max(2, Math.ceil(sp.dist(a, b) / (0.05 * sc)));
  for (let i = 1; i < n; i++) {
    const t = i / n;
    if (solidAt(sp, tiling, sp.norm(a.map((x, k) => x * (1 - t) + b[k] * t)), sc)) return true;
  }
  return false;
}

// Open floor ahead of frame F (forward is -z), in curvature units up to max.
export function clearance(sp, tiling, F, sc, max = LOOK * sc) {
  for (let t = 0.05 * sc; t <= max; t += 0.05 * sc)
    for (const h of [0.08, PLAYER.eye]) if (solidAt(sp, tiling, sp.apply(F, sp.fermi(0, h * sc, -t)), sc)) return t;
  return max;
}

// Yaw (about the frame's up axis) that turns M to face the arena centre, or null at the centre.
function centreYaw(sp, M) {
  const q = sp.apply(sp.inv(M), ORIGIN);
  return Math.hypot(q[0], q[2]) < 1e-6 ? null : Math.atan2(q[0], -q[2]);
}

// Turn floor frame M to face the centre, or the open direction nearest it.
export function faceOpen(W, M) {
  const { sp, tiling } = W, sc = W.world.scale;
  const c = centreYaw(sp, M), dc = sp.dist(pos(M), ORIGIN);
  const turned = (y) => sp.planeFix(mul(M, sp.rot(0, 2, y)));
  if (c !== null && clearance(sp, tiling, turned(c), sc) >= Math.max(MIN_CLEAR * sc, Math.min(WANT_CLEAR * sc, dc - 0.2 * sc))) return turned(c);
  const r0 = Math.random() * 2 * Math.PI;
  const dirs = Array.from({ length: YAWS }, (_, i) => {
    const y = r0 + (i * 2 * Math.PI) / YAWS;
    return { y, clear: clearance(sp, tiling, turned(y), sc), off: c === null ? 0 : Math.abs(angle(y - c)) };
  });
  const open = dirs.filter((d) => d.clear >= WANT_CLEAR * sc);
  const pool = open.length ? open : dirs.filter((d) => d.clear >= MIN_CLEAR * sc);
  const best = pool.length ? pool.reduce((a, b) => (b.off < a.off ? b : a)) : dirs.reduce((a, b) => (b.clear > a.clear ? b : a));
  return turned(best.y);
}

// A spawn frame in world W for player `self` (may be null) among `players`;
// anchor (optional): a world point the player's side gathers round.
export function pickSpawn(W, players, self, anchor = null) {
  const { sp, tiling } = W, sc = W.world.scale, eye = PLAYER.eye * sc, team = self?.team;
  const live = [...players.values()].filter((p) => p !== self && p.w === W.key && !p.dead && p.m);
  const foes = live.filter((p) => !team || p.team !== team)
    .map((p) => { const f = pos(p.m); return { f, eye: sp.lift(f, (p.y || 0) + eye) }; });
  const friends = team ? live.filter((p) => p.team === team).map((p) => pos(p.m)) : [];
  if (anchor) friends.push(anchor);
  const tiles = W.layout.spawns.filter((t) => walkable(sp, tiling, pos(t.M), sc));
  const scored = (tiles.length ? tiles : W.layout.spawns).map((t) => {
    const at = pos(t.M), me = sp.lift(at, eye);
    let near = Infinity, seen = false, mate = 0;
    for (const e of foes) {
      const d = sp.dist(at, e.f) / sc;
      near = Math.min(near, d);
      if (d < SEEN_R && !sightBlocked(sp, tiling, e.eye, me, sc)) seen = true;
    }
    if (friends.length) mate = Math.min(FAR, ...friends.map((f) => sp.dist(at, f) / sc));
    return { t, near: Math.min(near, FAR) - FRIEND_W * mate + Math.random() * 0.05, seen };
  });
  const hidden = scored.filter((s) => !s.seen);
  const pool = (hidden.length ? hidden : scored).sort((a, b) => b.near - a.near);
  const n = foes.length || friends.length ? Math.min(pool.length, Math.max(BEST, Math.round(pool.length * 0.1))) : pool.length;
  const pick = pool[Math.floor(Math.random() * n)];
  return faceOpen(W, pick.t.M);
}
