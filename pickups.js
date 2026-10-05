// Health pickups: one orb per layout pickup site, availability owned by the server.

import { pos } from './public/geom.js';
import { PICKUP, PLAYER } from './public/shared.js';

export function createPickups(worlds) {
  const readyAt = Object.fromEntries(Object.values(worlds).map((W) => [W.key, W.layout.pickups.map(() => 0)]));
  return {
    // {worldKey: [available, …]} for the snapshot
    snapshot() {
      const now = Date.now();
      return Object.fromEntries(Object.entries(readyAt).map(([k, r]) => [k, r.map((t) => t <= now)]));
    },
    // Heal p from pickup `id` in its world if it is up and p is close enough.
    // slack (player units) absorbs the lag between a client's report and its last 's'.
    take(p, id, slack = 0) {
      const W = worlds[p.w], site = W?.layout.pickups[id], r = readyAt[p.w];
      if (!site || !p.m || p.dead || p.hp >= PLAYER.maxHp || r[id] > Date.now()) return false;
      if (W.sp.dist(pos(p.m), pos(site.M)) > (PICKUP.radius + slack) * W.world.scale) return false;
      p.hp = Math.min(PLAYER.maxHp, p.hp + PICKUP.heal);
      r[id] = Date.now() + PICKUP.respawn * 1000;
      return true;
    },
  };
}
