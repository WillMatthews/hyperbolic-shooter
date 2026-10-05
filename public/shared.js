// Game rules shared by client and server: the arsenal, portal ring, map layout.
// All lengths are in player units; multiply by world.scale for curvature units.

import { Space, ORIGIN, mul, pos, insideArena, tileAt, attachProps } from './geom.js';
import { gardenMarks } from './garden.js';

// Movement follows Quake 3 (see public/movement.js): 1 player unit ≈ 165 Quake units,
// so run 320 qu/s, jump 270 qu/s, gravity 800 qu/s².
export const QU = 1 / 165;
export const PLAYER = { eye: 0.28, body: 0.15, hitR: 0.15, speed: 320 * QU, jump: 270 * QU, grav: 800 * QU, maxHp: 100 };
// Head sphere centre above the feet, standing / crouched, and its radius (player units).
export const HEAD = { stand: 0.26, crouch: 0.15, r: 0.075 };
// Crouching: eye height, body-sphere centre and the top of the head (player
// units), and the ground speed factor. The body sphere keeps radius hitR.
export const CROUCH = { eye: 0.18, body: 0.085, top: HEAD.crouch + HEAD.r, speed: 0.45 };
export const bodyY = (crouch) => (crouch ? CROUCH.body : PLAYER.body);
export const headY = (crouch) => (crouch ? HEAD.crouch : HEAD.stand);

// The Quake-style arsenal. Q3-like numbers, with 1 player unit ≈ 165 Quake
// units. Hitscan weapons trace the view geodesic; ranges/speeds are player
// units (× world.scale in curvature units). The server clamps every reported
// hit to dmg.
//   dmg: per hit (per pellet for sg, per 50 ms tick for lg, centre of blast for rl)
//   rl.knock: blast impulse at the centre, player units/s (rocket jumps)
//   spread: cone half-angle (rad) in euclidean space; spreadAt: the range
//     (player units) at which the spread's footprint is matched in curved
//     worlds (see spreadIn)
export const ARSENAL = {
  mg: { slot: 1, name: 'Machinegun', hitscan: true, cooldown: 0.1, dmg: 7, pellets: 1, spread: 0.02, spreadAt: 3, range: 30 },
  sg: { slot: 2, name: 'Shotgun', hitscan: true, cooldown: 1.0, dmg: 10, pellets: 11, spread: 0.09, spreadAt: 1.5, range: 30 },
  rl: { slot: 3, name: 'Rocket Launcher', cooldown: 0.8, dmg: 100, speed: 5.5, life: 6, splash: 0.75, knock: 3.4 },
  lg: { slot: 4, name: 'Lightning Gun', hitscan: true, cooldown: 0.05, dmg: 8, pellets: 1, spread: 0, range: 4.6, beam: true },
  rg: { slot: 5, name: 'Railgun', hitscan: true, cooldown: 1.5, dmg: 100, pellets: 1, spread: 0, range: 30, pierce: true },
};
export const ARSENAL_ORDER = ['mg', 'sg', 'rl', 'lg', 'rg'];

// Spread is a footprint, not an angle: in hyperbolic worlds the cone is
// narrowed so that at spreadAt player units it is as wide as the euclidean
// cone. Hyperbolic targets shrink exponentially with range (angular radius
// asin(sinh r / sinh d)), so a fixed angle that is fine in E misses almost
// everything at 4 units in H (tools/balance.mjs).
export function spreadIn(wep, world) {
  if (!wep.spread || !wep.spreadAt || !world?.K) return wep.spread || 0;
  const R = wep.spreadAt * world.scale, o = R * Math.tan(wep.spread);
  const a = Math.asin(Math.min(1, world.K < 0 ? Math.sinh(o) / Math.sinh(R) : Math.sin(o) / Math.sin(R)));
  // never wider than in E (spherical targets look bigger anyway, and near the
  // antipode the match blows up); a floor, so deep hyperbolic guns still scatter
  return Math.max(wep.spread / 4, Math.min(wep.spread, a));
}

// Pellet directions [yaw, pitch] (rad) about the aim for one shot in `world`:
// the shotgun a ring pattern (one on axis, the rest jittered round a cone),
// anything else a uniform random disc. Shared by the client, bots and tools/balance.mjs.
export function spreadOffsets(wep, rand = Math.random, world = null) {
  const out = [], TAU = 2 * Math.PI, spread = spreadIn(wep, world);
  for (let i = 0; i < (wep.pellets || 1); i++) {
    let a = 0, r = 0;
    if (wep.pellets > 1 && i > 0) { a = (TAU * (i - 1)) / (wep.pellets - 1) + rand() * 0.4; r = spread * (0.45 + 0.55 * rand()); }
    else if (spread && wep.pellets === 1) { a = rand() * TAU; r = spread * Math.sqrt(rand()); }
    out.push([r * Math.cos(a), r * Math.sin(a)]);
  }
  return out;
}
// Explosive barrels: hp, blast damage at the centre, splash radius (from the
// victim's surface, like rockets), knockback, respawn (s), size (player units).
export const BARREL = { hp: 40, dmg: 100, splash: 1.0, knock: 3.6, respawn: 30, r: 0.08, h: 0.22, chain: 0.15 };
export const MAX_DMG = { ...Object.fromEntries(Object.entries(ARSENAL).map(([k, w]) => [k, w.dmg])), barrel: BARREL.dmg };

// Portal ring: each world links to the next and the previous one.
export const RING = ['E', 'H7', 'H', 'H4', 'S1', 'S'];
export const PORTAL = { w: 0.3, h: 0.62 }; // half-width, height

// Portal slot in world `from` that leads round the ring towards world `to`
// (the shorter way), and how many portals away `to` is.
export function slotToward(from, to) {
  const n = RING.length, f = (RING.indexOf(to) - RING.indexOf(from) + n) % n;
  return f <= n - f ? 0 : 1;
}
export const ringDist = (a, b) => {
  const n = RING.length, f = (RING.indexOf(b) - RING.indexOf(a) + n) % n;
  return Math.min(f, n - f);
};

// Deterministic per-world layout: portal frames, item sites, jump pads, spawns.
// portal.slot 0 leads to the next world in RING (arriving at its slot 1), and vice versa.
// pickups: every item site, {id, tile, M, kind} (kind is an ITEMS key).
export function layout(world, tiling) {
  const sp = new Space(world.K);
  const i = RING.indexOf(world.key);
  const dests = [RING[(i + 1) % RING.length], RING[(i + RING.length - 1) % RING.length]];
  const cand = tiling.tiles.map((t, idx) => ({ t, idx })).filter(({ t, idx }) => idx > 0 && !t.tower && t.depth === 1);
  const portals = dests.map((dest, slot) => {
    const { t, idx } = cand[Math.floor((slot * cand.length) / 2)];
    const q = sp.apply(sp.inv(t.M), ORIGIN);
    const P = sp.planeFix(mul(t.M, sp.rot(0, 2, Math.atan2(q[0], -q[2]))));
    return { slot, tile: idx, dest, destSlot: 1 - slot, P, Pinv: sp.inv(P) };
  });
  // landmarks (the showcase world): fixed, after the portals and before
  // everything else, which keeps off the tiles they stand on
  const marks = world.garden ? gardenMarks(sp, world, tiling, portals) : null;
  const busy = marks ? marks.busy : new Set();
  const used = new Set([0, ...portals.map((p) => p.tile), ...busy]);
  const pc = tiling.tiles.map((t, idx) => ({ t, idx })).filter(({ t, idx }) => !used.has(idx) && !t.tower);
  const n = Math.min(4, pc.length);
  const pickups = [];
  for (let k = 0; k < n; k++) {
    const { t, idx } = pc[Math.floor(((k + 0.5) * pc.length) / n)];
    pickups.push({ id: k, tile: idx, M: t.M, kind: 'h' });
  }
  // Jump pads: on free tiles (mid-arena when there are any), facing the arena
  // centre; launch is [x, up, z] in player units/s in the pad's frame (-z is
  // forward). A world with no free tile (S1) gets one pad off-centre on a pickup tile.
  pickups.forEach((s) => used.add(s.tile));
  const free = pc.filter(({ idx }) => !used.has(idx));
  const facing = (M) => {
    const q = sp.apply(sp.inv(M), ORIGIN);
    return Math.hypot(q[0], q[2]) < 1e-9 ? M : sp.planeFix(mul(M, sp.rot(0, 2, Math.atan2(q[0], -q[2]))));
  };
  // (no launch arc through a landmark)
  const arcClear = ({ t }) => !marks || [0, 0.35, 0.65, 1.2, 1.8, 2.5, 3.2].every((d) => !marks.near(pos(mul(facing(t.M), sp.trans(2, -d * world.scale))), 0.2));
  const mid = free.filter(({ t }) => t.depth >= 2 && arcClear({ t }));
  const pool = mid.length >= 2 ? mid : free;
  const pads = [];
  for (let k = 0; k < Math.min(2, pool.length); k++) pads.push(pool[Math.floor(((k + 0.3) * pool.length) / 2)]);
  const launch = [0, 3.2, -2.4];
  const padSites = pads.map(({ t, idx }) => ({ tile: idx, M: facing(t.M), launch }));
  if (!padSites.length && pickups.length) {
    const s = pickups[0];
    padSites.push({ tile: s.tile, M: facing(sp.planeFix(mul(s.M, sp.trans(0, 0.42 * world.scale)))), launch });
  }
  placeItems(sp, world, tiling, i, pickups, padSites, new Set([...used, ...pads.map((p) => p.idx)]), new Set([...portals.map((p) => p.tile), ...pads.map((p) => p.idx), ...busy]));
  const padTiles = new Set(pads.map((p) => p.idx));
  const flag = flagSite(sp, world, tiling, portals, pickups, padSites, busy);
  const spawns = tiling.tiles.filter((t, idx) => !t.tower && !portals.some((p) => p.tile === idx) && !padTiles.has(idx) && !busy.has(idx) && idx !== flag.tile);
  // keep spawns off item tiles where the world is big enough to
  const itemTiles = new Set(pickups.map((s) => s.tile));
  const clear = spawns.filter((t) => !itemTiles.has(tiling.tiles.indexOf(t)));
  const L = { portals, pickups, spawns: clear.length >= 6 ? clear : spawns, pads: padSites, flag };
  if (marks) Object.assign(L, { decor: marks.decor, labels: marks.labels, garden: marks });
  L.props = makeProps(sp, world, tiling, L, marks?.props);
  attachProps(sp, tiling, L.props, world.scale);
  return L;
}

// ---------------------------------------------------------------- props
//
// Cover and verticality, generated per world from a seeded RNG so the server,
// every client and the bots agree. Each prop is {id, kind, M, dims, parts,
// group}: M a floor frame, dims [x, y, z] extents in player units (y the
// height), parts its solids for geom.js (player units, the prop's Fermi
// coordinates; see attachProps). Kinds: box (a crate, or a stack of three),
// wall (low cover), platform (slab on four legs, standable top), ramp (a
// wedge rising towards local -z, ≤ 33°), bridge (a deck spanning two
// platforms along local x), barrel (explosive; server-side hp).
// Small props are scattered tile by tile; clusters (two platforms joined by
// a bridge, with ramps up) sit in the inner rings. Everything keeps clear of
// spawn points, portal approaches, pads and their landing zones, item sites,
// pillars, towers and the arena wall.

const PLAT = { w: 0.4, h: 0.45 }, RAMP = { w: 0.26, d: 0.7 }, DECK = 0.06;
const GAP = 0.2; // free floor kept between unrelated props (a player is 0.14 wide)

function rng(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const hash = (s) => [...s].reduce((h, c) => Math.imul(h ^ c.charCodeAt(0), 16777619), 2166136261) >>> 0;

const boxPart = (x0, x1, y0, y1, z0, z1) => ({ x0, x1, z0, z1, y0, ya: y1, yb: y1 });
export function propParts(kind, [w, h, d], variant) {
  const x = w / 2, z = d / 2;
  switch (kind) {
    case 'box':
      if (variant === 'stack') // two crates side by side, a third on top
        return [boxPart(-x, 0, 0, h / 2, -z, z), boxPart(0, x, 0, h / 2, -z, z), boxPart(-x * 0.8, x * 0.15, h / 2, h, -z * 0.9, z * 0.9)];
      return [boxPart(-x, x, 0, h, -z, z)];
    case 'platform': {
      const l = 0.03, lx = x - 0.05, lz = z - 0.05, parts = [boxPart(-x, x, h - DECK, h, -z, z)];
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) parts.push(boxPart(sx * lx - l, sx * lx + l, 0, h - DECK, sz * lz - l, sz * lz + l));
      return parts;
    }
    case 'ramp': return [{ x0: -x, x1: x, z0: -z, z1: z, y0: 0, ya: h, yb: 0 }];
    case 'bridge': return [boxPart(-x, x, h - DECK, h, -z, z)];
    case 'barrel': return [{ r: x, cx: 0, cz: 0, y0: 0, ya: h, yb: h }];
    default: return [boxPart(-x, x, 0, h, -z, z)]; // wall
  }
}

// A short fingerprint of a world's props, so a client can tell if its
// generation disagrees with the server's (ids are what barrels go by).
export const propSig = (props) => `${props.length}:${props.reduce((h, P) => (Math.imul(h, 31) + P.kind.length * 7 + Math.round(P.M[12] * 1e3)) | 0, 0)}`;

function makeProps(sp, world, tiling, L, fixed = []) {
  const sc = world.scale, T = tiling, R = rng(hash(`props:${world.key}`)), rand = (a, b) => a + R() * (b - a);
  const tiny = T.tiles.length < 10, small = T.tiles.length < 20;
  const hp = T.h / sc; // tile inradius, player units
  const F = (M, ...ops) => sp.planeFix(ops.reduce((A, [k, v]) => mul(A, k === 'r' ? sp.rot(0, 2, v) : sp.trans(k === 'x' ? 0 : 2, v * sc)), M));
  const at = (M, x, z) => pos(mul(M, sp.transl([x * sc, 0, z * sc])));

  // keep-out and placed circles {p, r (player units), g (group), prop, low}, bucketed
  // per tile. low keep-outs are floor-level: 1 a spawn point (tile centre), which
  // ramps and decks may start beside or span, 2 an item, which decks may span.
  const near = T.tiles.map(() => []), slack = 1.1 * sc;
  const add = (c) => T.tiles.forEach((t, i) => { if (sp.dist(pos(t.M), c.p) < T.r + c.r * sc + slack) near[i].push(c); });
  const keep = (p, r, low) => add({ p, r, low });
  T.tiles.forEach((t) => keep(pos(t.M), t.tower ? 0.3 : 0.24, t.tower ? 0 : 1)); // spawn points, centre items, towers
  if (T.pillars) for (const c of T.corners) keep(pos(c), 0.09);      // pillars
  for (const s of L.pickups) keep(pos(s.M), 0.22, 2);
  keep(pos(L.flag.M), 0.3); // the CTF flag stand: nothing over or next to it
  const pz = tiny ? 0.6 : 0.9;
  for (const p of L.portals) for (let z = -pz; z <= pz + 0.01; z += 0.3) keep(at(p.P, 0, z), tiny ? 0.38 : 0.42);
  for (const p of L.pads) {
    keep(pos(p.M), 0.3);
    for (const d of [0.35, 0.65, 2.5, 2.85, 3.2]) keep(at(p.M, 0, -d), 0.32); // take-off and landing: low in the arc
  }

  // circles covering a rect (w × d, player units) at local (cx, cz) of frame M
  const cover = (M, w, d, cx = 0, cz = 0) => {
    const long = Math.max(w, d), short = Math.min(w, d), n = Math.ceil(long / short - 0.2);
    const r = Math.hypot(short / 2, long / (2 * n)), out = [];
    for (let i = 0; i < n; i++) {
      const o = -long / 2 + (long * (i + 0.5)) / n;
      out.push({ p: at(M, cx + (w >= d ? o : 0), cz + (w >= d ? 0 : o)), r });
    }
    return out;
  };
  const free = (c, g) => {
    for (const o of near[tileAt(sp, T, c.p)])
      if ((o.g === undefined || o.g !== g) && !(o.low && o.low <= c.high) && sp.dist(o.p, c.p) < (o.r + c.r + (o.prop ? GAP : 0)) * sc) return false;
    return true;
  };

  // fixed props (landmarks) come first and keep everything else off them;
  // the avenues and the triangle's sides stay walkable lines
  const props = fixed.map((P, id) => ({ ...P, id, group: -1 }));
  for (const P of props) {
    if (P.kind === 'beam') for (let x = -P.dims[0] / 2; x <= P.dims[0] / 2; x += 0.15) add({ p: at(P.M, x, 0), r: 0.2, prop: true, g: -1 });
    else add({ p: pos(P.M), r: Math.max(P.dims[0], P.dims[2]) / 2 + 0.06, prop: true, g: -1 });
  }
  for (const d of L.decor || []) if (d.kind === 'stripe') for (let x = 0; x <= d.len / sc; x += 0.15) add({ p: at(d.M, x, 0), r: 0.16, prop: true, g: -1 });
  let group = 0;
  // place a set of props together (one group) if all their footprints are clear
  const place = (items, join = false) => {
    const g = join ? group - 1 : group;
    const circles = items.flatMap((it) => it.circles);
    if (!circles.every((c) => insideArena(sp, T, c.p) && c.edge.every((q) => insideArena(sp, T, q)) && free(c, g))) return false;
    for (const c of circles) add({ p: c.p, r: c.r, g, prop: true });
    for (const it of items) props.push({ id: props.length, kind: it.kind, M: it.M, dims: it.dims, variant: it.variant, group: g, parts: propParts(it.kind, it.dims, it.variant) });
    if (!join) group++;
    return true;
  };
  const item = (kind, M, dims, variant, high = 0) => {
    const [w, , d] = dims;
    const circles = (kind === 'barrel' ? [{ p: pos(M), r: dims[0] / 2 }] : cover(M, w, d)).map((c) => {
      // points just outside the circle, so props keep off the arena wall
      const q = sp.log(sp.apply(sp.inv(M), c.p)), lx = q[0] / sc, lz = q[2] / sc;
      return { ...c, high, edge: [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([a, b]) => at(M, lx + a * (c.r + 0.12), lz + b * (c.r + 0.12))) };
    });
    return { kind, M, dims, variant, circles };
  };

  const ported = new Set(L.portals.map((p) => p.tile));
  const tiles = T.tiles.map((t, idx) => ({ t, idx })).filter(({ idx }) => !ported.has(idx));
  const pick = (a) => a[Math.floor(R() * a.length)];

  // multi-level clusters on tile centres (a spawn point or item under a
  // platform still has headroom): one platform, or two on neighbouring tiles
  // joined by a bridge across their shared edge, with ramps up.
  const nClusters = tiny ? 1 : small ? 2 : world.K < 0 ? 6 : 5;
  const padTiles = new Set(L.pads.map((p) => p.tile));
  const ok = (i) => i >= 0 && !ported.has(i) && !padTiles.has(i) && !T.tiles[i].tower;
  const inner = tiles.filter(({ t, idx }) => ok(idx) && t.depth >= (small ? 0 : 1) && t.depth <= (world.K < 0 ? 2 : 3));
  const P = [PLAT.w, PLAT.h, PLAT.w];
  const ramps = (A, phis) => {
    for (let i = phis.length - 1; i > 0; i--) { const j = Math.floor(R() * (i + 1)); [phis[i], phis[j]] = [phis[j], phis[i]]; } // Fisher-Yates: sort() with a random comparator differs between engines
    for (const phi of phis) {
      const r = item('ramp', F(A, ['r', phi], ['z', PLAT.w / 2 + RAMP.d / 2 - 0.01]), [RAMP.w, PLAT.h, RAMP.d], undefined, 1);
      if (place([r], true)) return true;
    }
    return false;
  };
  for (let k = 0, tries = 0; k < nClusters && tries < 200 && inner.length; tries++) {
    const { t } = pick(inner), e = Math.floor(R() * T.p), nb = t.nb[e];
    const q = pos(T.steps[e]), A2 = F(t.M, ['r', Math.atan2(q[2], q[0])]); // +x towards the neighbour across edge e
    if (!tiny && ok(nb) && R() < 0.75) {
      const D = (2 * T.h) / sc, B = F(A2, ['x', D]), C = F(A2, ['x', D / 2]);
      if (!place([item('platform', A2, P, undefined, 2), item('platform', B, P, undefined, 2), item('bridge', C, [D - PLAT.w + 0.04, PLAT.h, 0.3], undefined, 2)])) continue;
      ramps(A2, [0, Math.PI / 2, Math.PI]);
      if (!ramps(B, [0, -Math.PI / 2, Math.PI])) place([item('box', F(B, ['r', pick([0, Math.PI])], ['z', PLAT.w / 2 + 0.14]), [0.26, 0.26, 0.26])], true);
    } else {
      const A1 = F(A2, ['r', rand(0, 2 * Math.PI)]);
      if (!place([item('platform', A1, P, undefined, 2)])) continue;
      if (!ramps(A1, [0, Math.PI / 2, Math.PI, -Math.PI / 2])) place([item('box', F(A1, ['r', pick([0, Math.PI])], ['z', PLAT.w / 2 + 0.14]), [0.26, 0.26, 0.26])], true);
    }
    k++;
  }

  // scattered cover: crates, crate stacks, low walls, barrel groups
  const perTile = tiny ? 0.6 : small ? 1.5 : 1.3;
  let barrels = 0;
  const maxBarrels = tiny ? 2 : small ? 4 : 14;
  for (const { t } of tiles) {
    const want = Math.floor(perTile + R());
    for (let k = 0, tries = 0; k < want && tries < 14; tries++) {
      const M = F(t.M, ['r', rand(0, 2 * Math.PI)], ['z', -rand(0.5, 0.95) * hp]);
      const u = R();
      let set;
      if (u < 0.3) set = [item('box', F(M, ['r', rand(0, 2 * Math.PI)]), R() < 0.5 ? [0.22, 0.22, 0.22] : [0.3, 0.26, 0.3])];
      else if (u < 0.45) set = [item('box', F(M, ['r', rand(0, 2 * Math.PI)]), [0.5, 0.48, 0.25], 'stack')];
      else if (u < 0.75) set = [item('wall', F(M, ['r', rand(-0.3, 0.3)]), [R() < 0.5 ? 0.6 : 0.9, 0.24, 0.1])];
      else if (barrels < maxBarrels) {
        const n = Math.min(maxBarrels - barrels, 1 + Math.floor(R() * 3)), d = [BARREL.r * 2, BARREL.h, BARREL.r * 2];
        set = Array.from({ length: n }, (_, i) => item('barrel', i ? F(M, ['r', (i * 2 * Math.PI) / 3 + R()], ['z', -0.2]) : M, d));
      } else continue;
      if (place(set)) { k++; if (set[0].kind === 'barrel') barrels += set.length; }
    }
  }
  return props;
}

// Items beyond the health orbs: the power item (red armour or mega, alternating
// round the ring) at the arena centre, then weapons, armour and ammo spread
// over the free tiles; when free tiles run out, items share tiles, set off
// from the centre (away from pads and other items).
function placeItems(sp, world, tiling, ringIdx, pickups, pads, taken, blocked) {
  const sc = world.scale, small = tiling.tiles.length < 20;
  const kinds = small
    ? ['rg', 'rl', 'ammo_rl', ...(tiling.tiles.length > 8 ? ['sg', 'ya', 'ammo_rg'] : [])]
    : ['rg', 'rl', 'sg', 'lg', 'ya', 'ammo_rg', 'ammo_rl', 'ammo_lg', 'ammo_sg', 'ammo_mg', 'h'];
  const add = (tile, M, kind) => pickups.push({ id: pickups.length, tile, M, kind });
  add(0, tiling.tiles[0].M, ringIdx % 2 ? 'mh' : 'ra');
  const free = tiling.tiles.map((t, idx) => ({ t, idx })).filter(({ t, idx }) => !taken.has(idx) && !t.tower);
  const centres = free.length >= kinds.length ? kinds.length : free.length;
  for (let k = 0; k < centres; k++) {
    const { t, idx } = free[Math.floor(((k + 0.5) * free.length) / centres)];
    add(idx, t.M, kinds[k]);
  }
  // offset sites, ITEM_OFF from a tile centre towards each edge midpoint,
  // taken round-robin over the tiles (no portal or mid-tile pad tiles)
  const V = tiling.localVerts, p = tiling.p, off = ITEM_OFF * sc, sites = [];
  const ok = tiling.tiles.map((t, idx) => ({ t, idx })).filter(({ t, idx }) => !t.tower && !blocked.has(idx));
  for (let k = 0; k < p; k++)
    for (const { t, idx } of ok) {
      const m = V[k].map((x, r) => x + V[(k + 1) % p][r]);
      sites.push({ idx, M: sp.planeFix(mul(mul(t.M, sp.rot(0, 2, Math.atan2(m[0], -m[2]))), sp.trans(2, -off))) });
    }
  const near = (M) => [...pickups, ...pads].some((s) => sp.dist(pos(s.M), pos(M)) < off * 0.9);
  for (const kind of kinds.slice(centres)) {
    const s = sites.find((s) => !near(s.M));
    if (s) add(s.idx, s.M, kind);
  }
}
const ITEM_OFF = 0.38; // player units from a tile centre for items sharing a tile

// The CTF flag stand (every world has one; the lobby picks which two are
// bases): the free tile (no spawn, portal, pad or item) in the inner rings
// farthest from the portals, facing the centre. A world with no free tile
// (the spherical ones) gets an offset site like shared items, away from items,
// pads and portal approaches; landmark tiles (marks) are never used.
// {tile (-1 for an offset site), M}
function flagSite(sp, world, tiling, portals, pickups, pads, marks = new Set()) {
  const sc = world.scale, busy = new Set([0, ...portals.map((p) => p.tile), ...pickups.map((s) => s.tile), ...pads.map((p) => p.tile), ...marks]);
  const fromPortals = (M) => Math.min(...portals.map((p) => sp.dist(pos(p.P), pos(M)))) / sc;
  const facing = (M) => {
    const q = sp.apply(sp.inv(M), ORIGIN);
    return Math.hypot(q[0], q[2]) < 1e-9 ? M : sp.planeFix(mul(M, sp.rot(0, 2, Math.atan2(q[0], -q[2]))));
  };
  const free = tiling.tiles.map((t, idx) => ({ t, idx })).filter(({ t, idx }) => !t.tower && !busy.has(idx));
  const inner = free.filter(({ t }) => t.depth >= 2 && t.depth <= 3);
  const pool = inner.length ? inner : free;
  if (pool.length) {
    const best = pool.reduce((a, b) => (fromPortals(b.t.M) > fromPortals(a.t.M) + 1e-9 ? b : a));
    return { tile: best.idx, M: facing(best.t.M) };
  }
  const V = tiling.localVerts, p = tiling.p, off = ITEM_OFF * sc, sites = [];
  for (const { t, idx } of tiling.tiles.map((t, idx) => ({ t, idx }))) {
    if (t.tower || marks.has(idx) || portals.some((q) => q.tile === idx)) continue;
    for (let k = 0; k < p; k++) {
      const m = V[k].map((x, r) => x + V[(k + 1) % p][r]);
      sites.push(sp.planeFix(mul(mul(t.M, sp.rot(0, 2, Math.atan2(m[0], -m[2]))), sp.trans(2, -off))));
    }
  }
  const clear = (M) => [...pickups, ...pads].every((s) => sp.dist(pos(s.M), pos(M)) / sc > 0.32) && fromPortals(M) > 0.7;
  const ok = sites.filter(clear);
  const best = (ok.length ? ok : sites).reduce((a, b) => (fromPortals(b) > fromPortals(a) + 1e-9 ? b : a));
  return { tile: -1, M: best };
}

// Quake 3 items. Respawn in s; amounts follow Q3 (weapon pickups top ammo up
// to their amount, or +1 if you already have more; ammo boxes add).
export const ITEMS = {
  h: { type: 'health', name: 'Health', hp: 25, cap: 100, respawn: 35 },
  mh: { type: 'health', name: 'Mega Health', hp: 100, cap: 200, respawn: 35 },
  ya: { type: 'armor', name: 'Yellow Armour', ar: 50, respawn: 25 },
  ra: { type: 'armor', name: 'Red Armour', ar: 100, respawn: 25 },
  sg: { type: 'weapon', wep: 'sg', n: 10, respawn: 5 },
  rl: { type: 'weapon', wep: 'rl', n: 10, respawn: 5 },
  lg: { type: 'weapon', wep: 'lg', n: 100, respawn: 5 },
  rg: { type: 'weapon', wep: 'rg', n: 10, respawn: 5 },
  ammo_mg: { type: 'ammo', wep: 'mg', n: 100, respawn: 20 },
  ammo_sg: { type: 'ammo', wep: 'sg', n: 10, respawn: 30 },
  ammo_rl: { type: 'ammo', wep: 'rl', n: 5, respawn: 30 },
  ammo_lg: { type: 'ammo', wep: 'lg', n: 60, respawn: 30 },
  ammo_rg: { type: 'ammo', wep: 'rg', n: 10, respawn: 30 },
};
export const ITEM_CAP = { armor: 200, ammo: 200, hp: 100, decay: 1 }; // decay: hp/armour per s above 100
export const ARMOR_SAVE = 2 / 3; // fraction of damage armour soaks while it lasts

// Q3 spawn loadout: machinegun and 100 bullets.
export const newKit = () => ({ hp: PLAYER.maxHp, armor: 0, has: { mg: true }, ammo: { mg: 100, sg: 0, rl: 0, lg: 0, rg: 0 } });

// Would picking up `kind` do anything for p ({hp, armor, has, ammo})?
export function useful(p, kind) {
  const it = ITEMS[kind];
  if (!it || !p) return false;
  if (it.type === 'health') return p.hp < it.cap;
  if (it.type === 'armor') return (p.armor || 0) < ITEM_CAP.armor;
  if (it.type === 'weapon') return !p.has?.[it.wep] || (p.ammo?.[it.wep] || 0) < ITEM_CAP.ammo;
  return (p.ammo?.[it.wep] || 0) < ITEM_CAP.ammo;
}

export const PICKUP = { radius: 0.2 };
export const PAD = { radius: 0.15 };

export const BOT_NAMES = ['Riemann', 'Lobachevsky', 'Bolyai', 'Gauss', 'Poincaré', 'Klein', 'Escher', 'Coxeter', 'Thurston', 'Beltrami'];
