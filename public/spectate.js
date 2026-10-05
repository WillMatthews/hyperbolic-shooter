// Spectator cameras, for spectators and for the dead once the death cam is
// over: follow a player (chase cam behind and above their eye, or at their eye)
// using their interpolated frame, or fly freely (WASD, E/Q up/down, Shift
// faster; no collision, stays in the current world). Spectators may follow
// anyone (the view moves to the target's world); the dead only players in
// their own world, so they respawn where they died.

import { mul, pos, solidAt } from './geom.js';
import { CROUCH } from './shared.js';

let G = null; // {me, view, remotes, enterWorld(key, M)}
export const S = { id: null, free: false, eye: false, h: 0 };

export function initSpectate(ctx) { G = ctx; }
export function resetSpectate() { S.id = null; S.free = false; }

const watchable = (r, same) => r?.M && !r.dead && (!same || r.w === G.me.w);
export const target = (same) => { const r = !S.free && G.remotes.get(S.id); return watchable(r, same) ? r : null; };

// follow the next (dir 1) or previous player; prefer `id` if given
export function cycle(dir = 1, same = false, id = null) {
  const ids = [...G.remotes].filter(([, r]) => watchable(r, same)).map(([k]) => k).sort((a, b) => a - b);
  S.free = false;
  if (id !== null && ids.includes(id)) return void (S.id = id);
  const i = ids.indexOf(S.id);
  S.id = ids.length ? ids[i < 0 ? 0 : (i + dir + ids.length) % ids.length] : null;
}

export function toggleFree() {
  const me = G.me, v = G.view, r = target(false);
  S.free = !S.free;
  if (!S.free) return void cycle(0);
  if (r) { me.M = Float64Array.from(r.M); me.pitch = r.pitch || 0; S.h = v.dim.eye + (r.y || 0) + 0.2 * v.W.scale; }
  else S.h = v.dim.eye + 0.3 * v.W.scale;
}

export function updateSpectate(dt, keys, same) {
  const me = G.me;
  if (S.free) return fly(dt, keys);
  let r = target(same);
  if (!r) { cycle(1, same); r = target(same); }
  if (!r) return;
  if (r.w !== me.w) G.enterWorld(r.w, Float64Array.from(r.M));
  if (!same) { me.M = Float64Array.from(r.M); me.y = r.y || 0; } // minimap, sound and labels follow
}

function fly(dt, keys) {
  const me = G.me, v = G.view, sp = v.sp, sc = v.W.scale, on = (k) => keys.has(k);
  const d = (on('ShiftLeft') || on('ShiftRight') ? 5 : 2.2) * sc * dt;
  const fwd = (on('KeyW') ? 1 : 0) - (on('KeyS') ? 1 : 0), side = (on('KeyD') ? 1 : 0) - (on('KeyA') ? 1 : 0), up = (on('KeyE') ? 1 : 0) - (on('KeyQ') ? 1 : 0);
  if (fwd) me.M = mul(me.M, sp.trans(2, -fwd * Math.cos(me.pitch) * d));
  if (side) me.M = mul(me.M, sp.trans(0, side * d));
  sp.planeFix(me.M);
  S.h = Math.max(0.05 * sc, Math.min(4 * sc, S.h + (up + fwd * Math.sin(me.pitch)) * d));
}

// The camera frame, or null when there is nothing to watch.
export function spectateCamera(same) {
  const me = G.me, v = G.view, sp = v.sp, sc = v.W.scale;
  if (S.free) return mul(mul(me.M, sp.trans(1, S.h)), sp.rot(1, 2, me.pitch));
  const r = target(same);
  if (!r || r.w !== v.key) return null;
  const E = mul(mul(r.M, sp.trans(1, (r.crouch ? CROUCH.eye * sc : v.dim.eye) + (r.y || 0))), sp.rot(1, 2, r.pitch || 0));
  if (S.eye) return E;
  // behind and a little above, pulled in where scenery (or the floor) is in the way
  const U = mul(mul(r.M, sp.trans(1, v.dim.eye + (r.y || 0) + 0.12 * sc)), sp.rot(1, 2, (r.pitch || 0) * 0.6 - 0.15));
  let back = 0.75 * sc;
  const blocked = (b) => { const p = pos(mul(U, sp.trans(2, b))); return sp.height(p) < 0.04 * sc || solidAt(sp, v.T, p, sc); };
  while (back > 0.08 * sc && blocked(back)) back -= 0.08 * sc;
  return mul(U, sp.trans(2, back));
}

// whose body not to draw (watching from their eye)
export const hiddenId = () => (S.eye && !S.free ? S.id : null);

export function label(same) {
  if (S.free) return 'Free-fly — WASD move · E/Q up/down · Shift faster · click to follow a player';
  const r = target(same);
  return r ? `Spectating: <b style="color:${r.color}">${String(r.name).replace(/[&<>"']/g, '')}</b>` : 'Nobody to watch yet';
}
