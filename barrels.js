// Explosive barrels: server-authoritative hp, explosions, chain reactions and
// respawns. Barrels are the 'barrel' props of each world's layout (shared.js);
// their `dead` flag is what geom.js collision reads, so a blown barrel stops
// being solid for the bots and the server at once. Clients learn of deaths
// from the 'barrel' broadcast and of the full state from the snapshot (`bd`).
//
// A blast is a rocket's splash at barrel scale: BARREL.dmg at the centre,
// falling off linearly from the victim's surface over BARREL.splash. Humans
// work out their own damage and knockback from the broadcast (as for 'boom');
// bots are damaged here; other barrels in reach take the same falloff a moment
// later (the chain), credited to whoever set off the first.

import { pos } from './public/geom.js';
import { BARREL, PLAYER } from './public/shared.js';
import { lean } from './public/netcode.js';

export function createBarrels({ worlds, players, broadcast, damage }) {
  const state = {}; // world → Map(id → {P, hp, until})
  for (const W of Object.values(worlds)) state[W.key] = new Map(W.layout.props.filter((P) => P.kind === 'barrel').map((P) => [P.id, { P, hp: BARREL.hp, until: 0 }]));
  let pending = []; // chain hits {at, w, id, dmg, by}
  let seq = 0;

  const centre = (W, P) => W.sp.lift(pos(P.M), (BARREL.h / 2) * W.world.scale);
  const falloff = (d, r, W) => Math.max(0, 1 - Math.max(0, d - r * W.world.scale) / (BARREL.splash * W.world.scale));

  function explode(W, b, by) {
    const P = b.P, p = centre(W, P), sp = W.sp, sc = W.world.scale;
    P.dead = true;
    b.until = Date.now() + BARREL.respawn * 1000;
    const bid = `x${W.key}:${P.id}:${seq++}`;
    broadcast({ t: 'barrel', id: P.id, w: W.key, p: lean(p), by: by?.id ?? null, bid });
    for (const v of players.values()) {
      if (!v.bot || v.dead || v.w !== W.key || !v.m || (v.protUntil || 0) > Date.now()) continue;
      const f = falloff(sp.dist(p, sp.lift(pos(v.m), (v.y || 0) + PLAYER.body * sc)), PLAYER.hitR, W);
      if (f > 0) damage(v, Math.round(BARREL.dmg * f), by, 'barrel', { K: W.world.K });
    }
    for (const o of state[W.key].values()) {
      if (o === b || o.P.dead) continue;
      const f = falloff(sp.dist(p, centre(W, o.P)), BARREL.r, W);
      if (f > 0) pending.push({ at: Date.now() + BARREL.chain * 1000, w: W.key, id: o.P.id, dmg: BARREL.dmg * f, by: by?.id });
    }
  }

  // Damage barrel `id` in world w; by is the player who set it off (or null).
  function hit(w, id, dmg, by) {
    const W = worlds[w], b = state[w]?.get(id);
    if (!W || !b || b.P.dead || !(dmg > 0)) return false;
    b.hp -= dmg;
    if (b.hp <= 0) explode(W, b, by);
    return true;
  }

  return {
    hit,
    // a new match: every barrel back, nothing pending
    reset() {
      pending = [];
      for (const m of Object.values(state)) for (const b of m.values()) { b.P.dead = false; b.hp = BARREL.hp; b.until = 0; }
    },
    alive: (w, id) => !!state[w]?.get(id) && !state[w].get(id).P.dead,
    centre: (w, id) => centre(worlds[w], state[w].get(id).P),
    // splash from a rocket going off at world point p
    splash(w, p, R, dmg, by) {
      const W = worlds[w];
      if (!W) return;
      for (const b of state[w].values()) {
        if (b.P.dead) continue;
        const d = W.sp.dist(p, centre(W, b.P)), f = Math.max(0, 1 - Math.max(0, d - BARREL.r * W.world.scale) / R);
        if (f > 0) hit(w, b.P.id, Math.round(dmg * f), by);
      }
    },
    tick() {
      const now = Date.now();
      const due = pending.filter((h) => h.at <= now);
      pending = pending.filter((h) => h.at > now);
      for (const h of due) hit(h.w, h.id, h.dmg, players.get(h.by) || null);
      for (const W of Object.values(worlds))
        for (const b of state[W.key].values()) {
          if (!b.P.dead || b.until > now) continue;
          // don't respawn inside someone: try again shortly
          const c = pos(b.P.M), r = (BARREL.r + 0.12) * W.world.scale;
          if ([...players.values()].some((v) => v.w === W.key && v.m && !v.dead && W.sp.dist(pos(v.m), c) < r)) { b.until = now + 1000; continue; }
          b.P.dead = false;
          b.hp = BARREL.hp;
        }
    },
    // {world: [dead barrel ids]} for the snapshot (worlds with none left out)
    snapshot() {
      const out = {};
      for (const [k, m] of Object.entries(state)) {
        const dead = [...m.values()].filter((b) => b.P.dead).map((b) => b.P.id);
        if (dead.length) out[k] = dead;
      }
      return out;
    },
  };
}
