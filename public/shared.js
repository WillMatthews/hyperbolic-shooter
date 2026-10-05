// Game rules shared by client and server: weapons, portal ring, map layout.
// All lengths are in player units; multiply by world.scale for curvature units.

import { Space, ORIGIN, mul } from './geom.js';

// Movement follows Quake 3 (see public/movement.js): 1 player unit ≈ 165 Quake units,
// so run 320 qu/s, jump 270 qu/s, gravity 800 qu/s².
export const QU = 1 / 165;
export const PLAYER = { eye: 0.28, body: 0.15, hitR: 0.15, speed: 320 * QU, jump: 270 * QU, grav: 800 * QU, maxHp: 100 };

// Weapons. dmg is per projectile (per pellet for scatter, at the centre for
// rockets). The server clamps every reported hit to dmg.
export const WEAPONS = {
  rifle: { slot: 1, name: 'Pulse Rifle', cooldown: 0.14, speed: 6, life: 3.4, dmg: 18, pellets: 1, spread: 0.004 },
  scatter: { slot: 2, name: 'Geodesic Scatter', cooldown: 0.85, speed: 5.5, life: 2.4, dmg: 11, pellets: 9, spread: 0.09 },
  rocket: { slot: 3, name: 'Horizon Rocket', cooldown: 1.1, speed: 2.4, life: 3, dmg: 90, pellets: 1, spread: 0, splash: 0.75 },
  rail: { slot: 4, name: 'Geodesic Lance', cooldown: 1.6, dmg: 85, hitscan: true, range: 14 },
};
export const WEAPON_ORDER = ['rifle', 'scatter', 'rocket', 'rail'];

// The Quake-style arsenal that replaces WEAPONS (being migrated; ticket 7 moves
// the client over, ticket 8 the bots and server validation). Q3-like numbers,
// with 1 player unit ≈ 165 Quake units. Hitscan weapons trace the view
// geodesic; ranges/speeds are player units (× world.scale in curvature units).
//   dmg: per hit (per pellet for sg, per 50 ms tick for lg, centre of blast for rl)
export const ARSENAL = {
  mg: { slot: 1, name: 'Machinegun', hitscan: true, cooldown: 0.1, dmg: 7, pellets: 1, spread: 0.03, range: 30 },
  sg: { slot: 2, name: 'Shotgun', hitscan: true, cooldown: 1.0, dmg: 10, pellets: 11, spread: 0.1, range: 30 },
  rl: { slot: 3, name: 'Rocket Launcher', cooldown: 0.8, dmg: 100, speed: 5.5, life: 6, splash: 0.75, knock: 2.2 },
  lg: { slot: 4, name: 'Lightning Gun', hitscan: true, cooldown: 0.05, dmg: 8, pellets: 1, spread: 0, range: 4.6, beam: true },
  rg: { slot: 5, name: 'Railgun', hitscan: true, cooldown: 1.5, dmg: 100, pellets: 1, spread: 0, range: 30 },
};
export const ARSENAL_ORDER = ['mg', 'sg', 'rl', 'lg', 'rg'];
export const MAX_DMG = Object.fromEntries([...Object.entries(WEAPONS), ...Object.entries(ARSENAL)].map(([k, w]) => [k, w.dmg]));

// Portal ring: each world links to the next and the previous one.
export const RING = ['E', 'H', 'H4', 'S1', 'S'];
export const PORTAL = { w: 0.3, h: 0.62 }; // half-width, height

// Deterministic per-world layout: portal frames, health-pickup sites and jump pads.
// portal.slot 0 leads to the next world in RING (arriving at its slot 1), and vice versa.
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
    pickups.push({ id: k, tile: idx, M: t.M });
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
  const padTiles = new Set(pads.map((p) => p.idx));
  const spawns = tiling.tiles.filter((t, idx) => !t.tower && !portals.some((p) => p.tile === idx) && !padTiles.has(idx));
  return { portals, pickups, spawns, pads: padSites };
}

export const PICKUP = { heal: 40, respawn: 15, radius: 0.2 };
export const PAD = { radius: 0.15 };

export const BOT_NAMES = ['Riemann', 'Lobachevsky', 'Bolyai', 'Gauss', 'Poincaré', 'Klein', 'Escher', 'Coxeter', 'Thurston', 'Beltrami'];
