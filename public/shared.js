// Game rules shared by client and server: the arsenal, portal ring, map layout.
// All lengths are in player units; multiply by world.scale for curvature units.

import { Space, ORIGIN, mul, pos } from './geom.js';

// Movement follows Quake 3 (see public/movement.js): 1 player unit ≈ 165 Quake units,
// so run 320 qu/s, jump 270 qu/s, gravity 800 qu/s².
export const QU = 1 / 165;
export const PLAYER = { eye: 0.28, body: 0.15, hitR: 0.15, speed: 320 * QU, jump: 270 * QU, grav: 800 * QU, maxHp: 100 };

// The Quake-style arsenal. Q3-like numbers, with 1 player unit ≈ 165 Quake
// units. Hitscan weapons trace the view geodesic; ranges/speeds are player
// units (× world.scale in curvature units). The server clamps every reported
// hit to dmg.
//   dmg: per hit (per pellet for sg, per 50 ms tick for lg, centre of blast for rl)
//   rl.knock: blast impulse at the centre, player units/s (rocket jumps)
export const ARSENAL = {
  mg: { slot: 1, name: 'Machinegun', hitscan: true, cooldown: 0.1, dmg: 7, pellets: 1, spread: 0.025, range: 30 },
  sg: { slot: 2, name: 'Shotgun', hitscan: true, cooldown: 1.0, dmg: 10, pellets: 11, spread: 0.09, range: 30 },
  rl: { slot: 3, name: 'Rocket Launcher', cooldown: 0.8, dmg: 100, speed: 5.5, life: 6, splash: 0.75, knock: 3.4 },
  lg: { slot: 4, name: 'Lightning Gun', hitscan: true, cooldown: 0.05, dmg: 8, pellets: 1, spread: 0, range: 4.6, beam: true },
  rg: { slot: 5, name: 'Railgun', hitscan: true, cooldown: 1.5, dmg: 100, pellets: 1, spread: 0, range: 30, pierce: true },
};
export const ARSENAL_ORDER = ['mg', 'sg', 'rl', 'lg', 'rg'];
export const MAX_DMG = Object.fromEntries(Object.entries(ARSENAL).map(([k, w]) => [k, w.dmg]));

// Portal ring: each world links to the next and the previous one.
export const RING = ['E', 'H', 'H4', 'S1', 'S'];
export const PORTAL = { w: 0.3, h: 0.62 }; // half-width, height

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
  const used = new Set([0, ...portals.map((p) => p.tile)]);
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
  const mid = free.filter(({ t }) => t.depth >= 2);
  const pool = mid.length >= 2 ? mid : free;
  const facing = (M) => {
    const q = sp.apply(sp.inv(M), ORIGIN);
    return Math.hypot(q[0], q[2]) < 1e-9 ? M : sp.planeFix(mul(M, sp.rot(0, 2, Math.atan2(q[0], -q[2]))));
  };
  const pads = [];
  for (let k = 0; k < Math.min(2, pool.length); k++) pads.push(pool[Math.floor(((k + 0.3) * pool.length) / 2)]);
  const launch = [0, 3.2, -2.4];
  const padSites = pads.map(({ t, idx }) => ({ tile: idx, M: facing(t.M), launch }));
  if (!padSites.length && pickups.length) {
    const s = pickups[0];
    padSites.push({ tile: s.tile, M: facing(sp.planeFix(mul(s.M, sp.trans(0, 0.42 * world.scale)))), launch });
  }
  placeItems(sp, world, tiling, i, pickups, padSites, new Set([...used, ...pads.map((p) => p.idx)]), new Set([...portals.map((p) => p.tile), ...pads.map((p) => p.idx)]));
  const padTiles = new Set(pads.map((p) => p.idx));
  const spawns = tiling.tiles.filter((t, idx) => !t.tower && !portals.some((p) => p.tile === idx) && !padTiles.has(idx));
  // keep spawns off item tiles where the world is big enough to
  const itemTiles = new Set(pickups.map((s) => s.tile));
  const clear = spawns.filter((t) => !itemTiles.has(tiling.tiles.indexOf(t)));
  return { portals, pickups, spawns: clear.length >= 6 ? clear : spawns, pads: padSites };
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
  ammo_mg: { type: 'ammo', wep: 'mg', n: 50, respawn: 30 },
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
