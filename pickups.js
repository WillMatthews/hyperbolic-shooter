// Items: availability per layout site (owned by the server), what picking one
// up gives, armour absorption and the decay of health/armour above 100.
// Anything that changes a player's inventory behind its client's back sets
// p.invDirty; server.js then sends that client an 'inv'.

import { pos } from './public/geom.js';
import { PICKUP, ITEMS, ITEM_CAP, ARMOR_SAVE, useful } from './public/shared.js';

// Q3: armour soaks ARMOR_SAVE of the damage (rounded up) until it runs out.
// Returns the damage left for health.
export function absorb(p, dmg) {
  const save = Math.min(p.armor || 0, Math.ceil(dmg * ARMOR_SAVE));
  if (save > 0) { p.armor -= save; p.invDirty = true; }
  return dmg - save;
}

// Apply item `kind` to p.
function give(p, kind) {
  const it = ITEMS[kind], cap = ITEM_CAP.ammo;
  if (it.type === 'health') p.hp = Math.min(it.cap, p.hp + it.hp);
  else if (it.type === 'armor') p.armor = Math.min(ITEM_CAP.armor, (p.armor || 0) + it.ar);
  else if (it.type === 'weapon') {
    const a = p.ammo[it.wep] || 0;
    p.ammo[it.wep] = Math.min(cap, a < it.n ? it.n : a + 1);
    p.has[it.wep] = true;
  } else p.ammo[it.wep] = Math.min(cap, (p.ammo[it.wep] || 0) + it.n);
  p.invDirty = true;
}

export function createPickups(worlds) {
  const readyAt = Object.fromEntries(Object.values(worlds).map((W) => [W.key, W.layout.pickups.map(() => 0)]));
  let decayT = 0, on = true;
  return {
    // a new match: every item up, or (instagib, items off) none at all
    reset(enabled) {
      on = enabled;
      for (const r of Object.values(readyAt)) r.fill(0);
    },
    // {worldKey: [available, …]} for the snapshot
    snapshot() {
      const now = Date.now();
      return Object.fromEntries(Object.entries(readyAt).map(([k, r]) => [k, r.map((t) => on && t <= now)]));
    },
    up: (w, id) => on && readyAt[w]?.[id] <= Date.now(),
    // Give p item `id` in its world if it is up, close enough and of use to p.
    // slack (player units) absorbs the lag between a client's report and its last 's'.
    // Returns the item kind, or null.
    take(p, id, slack = 0) {
      const W = worlds[p.w], site = W?.layout.pickups[id], r = readyAt[p.w];
      if (!on || !site || !p.m || p.dead || r[id] > Date.now() || !useful(p, site.kind)) return null;
      if (W.sp.dist(pos(p.m), pos(site.M)) > (PICKUP.radius + slack) * W.world.scale) return null;
      give(p, site.kind);
      r[id] = Date.now() + ITEMS[site.kind].respawn * 1000;
      return site.kind;
    },
    // health and armour above 100 tick down by 1 a second (mega health, stacked armour)
    decay(players, dt) {
      if ((decayT += dt) < 1) return;
      decayT -= 1;
      for (const p of players.values()) {
        if (p.dead) continue;
        if (p.hp > ITEM_CAP.hp) p.hp -= ITEM_CAP.decay;
        if (p.armor > ITEM_CAP.hp) { p.armor -= ITEM_CAP.decay; p.invDirty = true; }
      }
    },
  };
}
