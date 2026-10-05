// Bot navigation to a portal (and, for CTF, to a point: pointNav): a
// breadth-first search over the floor tiling's neighbour graph (tile.nb)
// from the bot's tile to the portal's, then
// waypoints just past each shared edge; near the portal the bot lines up in
// front of the opening and walks straight through. The world's other portal
// is walked round, props are left to the bots' local avoidance; a bot that
// stops getting anywhere for STUCK s re-plans with the edge it was on banned.

import { mul, pos, tileAt, walkable } from './public/geom.js';
import { slotToward, ringDist } from './public/shared.js';

const STUCK = 3;        // s neither getting closer nor moving before a re-plan
const NEAR = 1.0;       // player units from the portal: line up and go through
const LINE = 0.45;      // approach point in front of the opening, player units
const MAX_PLANS = 4;    // re-plans before giving up on the trip

// the ring helpers live in shared.js (the client's compass uses them too)
export { slotToward, ringDist };

// Tile path from a to b avoiding banned edges ("i-j") and the tiles in `skip`
// (other portals stand on their tile's centre), leaving a only by tiles
// first(j) allows; or null.
export function planPath(T, a, b, banned, skip = new Set(), first = () => true) {
  const prev = new Map([[a, -1]]), q = [a];
  for (let k = 0; k < q.length; k++) {
    const i = q[k];
    if (i === b) break;
    for (const j of T.tiles[i].nb)
      if (j >= 0 && !prev.has(j) && !banned.has(`${i}-${j}`) && (j === b || !skip.has(j)) && (i !== a || first(j))) { prev.set(j, i); q.push(j); }
  }
  if (!prev.has(b)) return null;
  const path = [];
  for (let i = b; i >= 0; i = prev.get(i)) path.push(i);
  return path.reverse();
}

// A fresh plan to portal `slot` of world W.
export function navTo(W, slot) {
  return { w: W.key, slot, dest: W.layout.portals[slot].dest, path: null, i: 0, banned: new Set(), plans: 0, best: Infinity, stuckT: 0, slowT: 0, at: null, through: false };
}

// The world point bot b should head for this tick, or null when the plan has
// failed (too many re-plans).
export function navPoint(W, b, nav, dt) {
  const g = rawPoint(W, b, nav, dt);
  return g && detour(W, nav, pos(b.M), g);
}

// Other portals are obstacles: from inside an arch step straight out on our
// own side; if the way to g passes through an opening, go round its end.
function detour(W, nav, here, g) {
  const { sp } = W, sc = W.world.scale;
  for (const p of W.layout.portals) {
    if (p.slot === nav.slot) continue;
    const a = sp.log(sp.apply(p.Pinv, here)).map((v) => v / sc), side = a[2] >= 0 ? 1 : -1;
    if (Math.hypot(a[0], a[2]) > 2) continue;
    const at = (x, z) => pos(mul(p.P, sp.transl([x * sc, 0, z * side * sc])));
    if (Math.abs(a[2]) < 0.1 && Math.abs(a[0]) < 0.45) return at(a[0], 0.35);
    const c = sp.log(sp.apply(p.Pinv, g)).map((v) => v / sc);
    const cross = (c[2] >= 0 ? 1 : -1) !== side && Math.abs(a[0] + (c[0] - a[0]) * (a[2] / (a[2] - c[2]))) < 0.6;
    if (!cross) { nav.round = null; continue; }
    // round the end on our side (the other one after a re-plan), whichever is open; keep to it
    if (nav.round?.plans !== nav.plans) {
      const s = Math.sign(a[0] || 1) * (nav.plans % 2 ? -1 : 1);
      const ends = [[s, 0.9], [s, 1.2], [-s, 0.9], [-s, 1.2]];
      const [k, r] = ends.find(([k, r]) => walkable(sp, W.tiling, at(k * r, 0.2), sc)) || ends[0];
      nav.round = { plans: nav.plans, x: k * r };
    }
    return at(nav.round.x, 0.2);
  }
  return g;
}

function rawPoint(W, b, nav, dt) {
  const { sp, tiling: T } = W, sc = W.world.scale, here = pos(b.M);
  const portal = W.layout.portals[nav.slot], P = portal.P, d = sp.dist(here, pos(P));
  // progress: getting closer to the portal, or at least moving (detours) for a while
  nav.at ||= here;
  if (d < nav.best - 0.1 * sc) { nav.best = d; nav.stuckT = nav.slowT = 0; nav.at = here; }
  else if (sp.dist(here, nav.at) > 0.5 * sc) { nav.at = here; nav.slowT = 0; nav.stuckT += dt; }
  else { nav.slowT += dt; nav.stuckT += dt; }
  if (nav.slowT > STUCK || nav.stuckT > 2.5 * STUCK) {
    nav.stuckT = nav.slowT = 0; nav.best = d; nav.through = false; nav.at = here;
    if (++nav.plans > MAX_PLANS) return null;
    const i = nav.path?.[nav.i], j = nav.path?.[nav.i + 1];
    if (j !== undefined) { nav.banned.add(`${i}-${j}`); nav.banned.add(`${j}-${i}`); }
    nav.path = null;
  }
  if (d < NEAR * sc) {
    // line up in front of the opening on our side, then straight through
    const q = sp.log(sp.apply(portal.Pinv, here)), side = q[2] >= 0 ? 1 : -1;
    if (Math.abs(q[0]) > 0.2 * sc) nav.through = false;
    if (!nav.through && Math.abs(q[0]) < 0.08 * sc && Math.abs(q[2]) < (LINE + 0.12) * sc) nav.through = true;
    return pos(mul(P, sp.transl([0, 0, (nav.through ? -0.7 : LINE) * side * sc])));
  }
  const cur = tileAt(sp, T, here);
  if (nav.path) {
    const k = nav.path.indexOf(cur, Math.max(0, nav.i - 1));
    if (k < 0) nav.path = null; else nav.i = k;
  }
  if (!nav.path) {
    // keep off the other portal's tile; starting on it, leave on our side of its opening
    const others = W.layout.portals.filter((p) => p.slot !== nav.slot), skip = new Set(others.map((p) => p.tile));
    const on = others.find((p) => p.tile === cur), side = (p, x) => sp.apply(p.Pinv, x)[2] >= 0;
    const first = on ? (j) => side(on, pos(T.tiles[j].M)) === side(on, here) : undefined;
    nav.path = planPath(T, cur, portal.tile, nav.banned, skip, first) || planPath(T, cur, portal.tile, nav.banned) || planPath(T, cur, portal.tile, new Set());
    nav.i = 0;
    if (!nav.path) return null;
  }
  if (nav.i >= nav.path.length - 1) return pos(P);
  // a little past the edge into the next tile (a normalised blend stays on the geodesic)
  const a = pos(T.tiles[nav.path[nav.i]].M), c = pos(T.tiles[nav.path[nav.i + 1]].M);
  return sp.norm(a.map((x, k) => x * 0.35 + c[k] * 0.65));
}

// ---- a world point in the bot's own world (CTF: a flag, a stand, a carrier)

// A fresh plan to world point p of W; nav.target may be moved as p moves
// (re-plan when it changes tile: see pointNav).
export function navToPoint(W, p) {
  return { w: W.key, slot: -1, target: p, tile: tileAt(W.sp, W.tiling, p), path: null, i: 0, banned: new Set(), plans: 0, best: Infinity, stuckT: 0, slowT: 0, at: null };
}

// The world point to steer for this tick: tile by tile (off the portal
// tiles, every opening walked round) and straight at the target on its
// tile. A bot that stops making progress re-plans with that edge banned;
// after MAX_PLANS it forgets the bans and starts over.
export function pointNav(W, b, nav, dt) {
  const { sp, tiling: T } = W, sc = W.world.scale, here = pos(b.M), d = sp.dist(here, nav.target);
  nav.at ||= here;
  if (d < nav.best - 0.1 * sc) { nav.best = d; nav.stuckT = nav.slowT = 0; nav.at = here; }
  else if (sp.dist(here, nav.at) > 0.5 * sc) { nav.at = here; nav.slowT = 0; nav.stuckT += dt; }
  else { nav.slowT += dt; nav.stuckT += dt; }
  if (nav.slowT > STUCK || nav.stuckT > 2.5 * STUCK) {
    nav.stuckT = nav.slowT = 0; nav.best = d; nav.at = here;
    const i = nav.path?.[nav.i], j = nav.path?.[nav.i + 1];
    if (++nav.plans > MAX_PLANS) { nav.plans = 0; nav.banned.clear(); }
    else if (j !== undefined) { nav.banned.add(`${i}-${j}`); nav.banned.add(`${j}-${i}`); }
    nav.path = null;
  }
  const cur = tileAt(sp, T, here);
  if (cur === nav.tile || d < 0.6 * sc) return detour(W, nav, here, nav.target);
  if (nav.path) {
    const k = nav.path.indexOf(cur, Math.max(0, nav.i - 1));
    if (k < 0) nav.path = null; else nav.i = k;
  }
  if (!nav.path) {
    const skip = new Set(W.layout.portals.map((p) => p.tile));
    nav.path = planPath(T, cur, nav.tile, nav.banned, skip) || planPath(T, cur, nav.tile, nav.banned) || planPath(T, cur, nav.tile, new Set());
    nav.i = 0;
    if (!nav.path) return detour(W, nav, here, nav.target);
  }
  if (nav.i >= nav.path.length - 1) return detour(W, nav, here, nav.target);
  const a = pos(T.tiles[nav.path[nav.i]].M), c = pos(T.tiles[nav.path[nav.i + 1]].M);
  return detour(W, nav, here, sp.norm(a.map((x, k) => x * 0.35 + c[k] * 0.65)));
}
