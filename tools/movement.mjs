// Movement tables for the README: vq3 vs cpm strafe-jump ladders, air
// steering, double jump and slide distance.   node tools/movement.mjs
//
// Runs public/movement.js's pmove at 125 Hz on a big empty euclidean floor
// (no pillars, props or portals), so only the physics shows.

import { WORLDS, Space, buildTiling, mul } from '../public/geom.js';
import { PLAYER, QU } from '../public/shared.js';
import { pmove, speedQu } from '../public/movement.js';

const W = { ...WORLDS.E, arenaR: 40 };
const T0 = buildTiling(W);
const T = { ...T0, corners: [], tiles: T0.tiles.map((t) => ({ ...t, cornerIdx: [], tower: false })) };
const sp = new Space(0);
const view = { sp, W, T, L: { portals: [], pads: [], props: [] }, dim: Object.fromEntries(Object.entries(PLAYER).map(([k, v]) => [k, k === 'maxHp' ? v : v * W.scale])) };
const DT = 1 / 125, u = QU * W.scale;

const fresh = (style, qu = 0) => ({ w: 'E', M: sp.trans(0, 0), y: 0, vy: 0, vx: 0, vz: -qu * u, style, vf: null, vw: 'E', ground: true });
const step = (me, cmd) => { me.vf ||= me.M.slice(); return pmove(view, me, DT, cmd); };
const yawOf = (me) => Math.atan2(me.vx, -me.vz); // velocity heading in the view frame, 0 = straight ahead
// turn the view by a (positive = to the right)
const turn = (me, a) => { me.M = mul(me.M, sp.rot(0, 2, a)); };

// Each frame, turn so the wish direction leads the velocity by the angle that
// maximises gain: cos θ = (wish − accel·dt·wish) / speed (Q3's PM_Accelerate).
function ladder(style, keys, wishQu, accel, hops = 4) {
  const me = fresh(style, 320), out = [320];
  const wishYaw = Math.atan2(keys.side, keys.fwd); // where the keys point in the view frame
  let air = false;
  for (let i = 0; i < 125 * 8 && out.length <= hops; i++) {
    const sp0 = speedQu(view, me), wish = wishQu, add = accel * DT * wish;
    const th = sp0 > wish - add ? Math.acos(Math.max(-1, Math.min(1, (wish - add) / sp0))) : 0;
    // want wishYaw − velocityYaw = th  →  turn the view so the velocity sits at wishYaw − th
    turn(me, yawOf(me) - (wishYaw - th));
    step(me, { fwd: keys.fwd, side: keys.side, jump: true });
    if (!me.ground) air = true;
    else if (air) { air = false; out.push(Math.round(speedQu(view, me))); }
  }
  return out;
}

console.log('strafe-jump ladder, speed (qu/s) at each landing, holding jump from a 320 run:');
console.log('  vq3 W+D          ', ladder('vq3', { fwd: 1, side: 1 }, 320, 1).join(' → '));
console.log('  cpm W+D          ', ladder('cpm', { fwd: 1, side: 1 }, 320, 1).join(' → '));
console.log('  vq3 D only       ', ladder('vq3', { fwd: 0, side: 1 }, 320, 1).join(' → '));
console.log('  cpm D only       ', ladder('cpm', { fwd: 0, side: 1 }, 30, 70).join(' → '));

// Air steering: jump at speed, hold W only and turn the view 90° to the right
// over the first 0.3 s of the hop; how far does the velocity follow, and at what speed?
function steer(style, qu) {
  const me = fresh(style, qu);
  step(me, { fwd: 1, side: 0, jump: true });
  let t = 0;
  while (!me.ground || t < 0.05) {
    if (t < 0.3) turn(me, ((Math.PI / 2) / 0.3) * DT);
    step(me, { fwd: 1, side: 0, jump: false });
    t += DT;
    if (t > 2) break;
  }
  // velocity heading in world terms: view turned 90°, so world heading = 90° + yaw in the view frame
  const head = (90 + (yawOf(me) * 180) / Math.PI);
  return `${qu} → ${Math.round(speedQu(view, me))} qu/s, velocity turned ${head.toFixed(0)}° of 90°`;
}
console.log('air steering (W only, view swung 90° right in 0.3 s of one hop):');
for (const q of [320, 600]) console.log(`  vq3 ${steer('vq3', q)}   cpm ${steer('cpm', q)}`);

// Jump heights: the second jump of two, pressed afresh 0.15 s after landing
// (cpm: a double jump), or with jump simply held (auto-hop, never doubled).
function jumpPeak(style, held) {
  const me = fresh(style, 0);
  let landedT = -1, peak = 0, t = 0;
  for (let i = 0; i < 125 * 3; i++, t += DT) {
    if (landedT < 0 && t > 0.1 && me.ground) landedT = t;
    const jump = t < 0.05 || (landedT >= 0 && (held || t - landedT >= 0.15));
    step(me, { fwd: 0, side: 0, jump: held ? true : jump });
    if (landedT >= 0) peak = Math.max(peak, me.y);
    if (landedT >= 0 && t - landedT > 0.3 && me.ground) break;
  }
  return Math.round(peak / u);
}
console.log(`second-jump height (qu): fresh press 0.15 s after landing — vq3 ${jumpPeak('vq3', false)}, cpm ${jumpPeak('cpm', false)}; held auto-hop — vq3 ${jumpPeak('vq3', true)}, cpm ${jumpPeak('cpm', true)}`);

// Slide: land at speed with crouch held vs not; distance (player units) over the
// next 1.2 s with no keys, and the speed 0.6 s after landing.
function slide(qu, crouch) {
  const me = fresh('vq3', qu);
  me.y = 0.05; me.ground = false; me.vy = 0;
  while (!me.ground) step(me, { fwd: 0, side: 0, jump: false, crouch });
  let dist = 0, at06 = 0;
  for (let t = 0; t < 1.2; t += DT) {
    const v = Math.hypot(me.vx, me.vz);
    step(me, { fwd: 0, side: 0, jump: false, crouch });
    dist += v * DT;
    if (Math.abs(t - 0.6) < DT / 2) at06 = speedQu(view, me);
  }
  return `${(dist / W.scale).toFixed(2)} u, ${Math.round(at06)} qu/s at 0.6 s`;
}
console.log('landing at speed, then no keys for 1.2 s (distance, speed 0.6 s after landing):');
for (const q of [320, 500, 700]) console.log(`  ${q} qu/s  plain ${slide(q, false)}   crouched (slide) ${slide(q, true)}`);
