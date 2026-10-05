// Scripted accuracy test: a perfect-aim shooter (only the weapon's own spread)
// against a target strafing at 320 qu/s (A/D reversals every 0.25–0.7 s) at
// 1, 2 and 4 player units, in E and H. Prints hit % and median time-to-kill
// (100 hp, no armour) per weapon.   node tools/balance.mjs [trials]
//
// The shooter stands still, eye at PLAYER.eye; aim is the exact direction to
// the target's body centre at the moment of the shot. Hitscan hits use the
// shooter's own test (body sphere + head sphere); rockets fly the geodesic
// (no lead) and splash at the closest approach if that's within hitR + 0.06,
// else they fly on and miss.

import { WORLDS, Space, mul, pos } from '../public/geom.js';
import { ARSENAL, PLAYER, QU, HEAD, spreadOffsets } from '../public/shared.js';
import { rayHit } from '../public/netcode.js';

const TRIALS = +process.argv[2] || 400;
const RANGES = [1, 2, 4];
const WEPS = ['mg', 'sg', 'lg', 'rg', 'rl'];
const STRAFE = 320 * QU;
const MAX_T = 12;

let seed = 12345;
const rand = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296);

function run(Wkey, d, key) {
  const W = WORLDS[Wkey], sp = new Space(W.K), sc = W.scale, wep = ARSENAL[key];
  const E = sp.trans(1, PLAYER.eye * sc);
  let pel = 0, hitN = 0;
  const ttks = [];
  for (let n = 0; n < TRIALS; n++) {
    // target: feet frame d ahead, strafing along its local x
    let x = (rand() - 0.5) * 0.4, dir = rand() < 0.5 ? 1 : -1, flip = 0.25 + rand() * 0.45, t = 0, hp = 100;
    const T0 = sp.trans(2, -d * sc);
    const at = () => mul(T0, sp.trans(0, x * sc));
    const advance = (dt) => {
      for (let s = 0; s < dt - 1e-9; s += 1 / 240) {
        const h = Math.min(1 / 240, dt - s);
        x += dir * STRAFE * h; flip -= h;
        if (flip <= 0) { dir = -dir; flip = 0.25 + rand() * 0.45; }
      }
      t += dt;
    };
    const aimAt = (c) => {
      const q = sp.log(sp.apply(sp.inv(E), c));
      return sp.renorm(mul(mul(E, sp.rot(0, 2, Math.atan2(q[0], -q[2]))), sp.rot(1, 2, Math.atan2(q[1], Math.hypot(q[0], q[2])))));
    };
    while (hp > 0 && t < MAX_T) {
      const T = at(), body = sp.lift(pos(T), PLAYER.body * sc), head = sp.lift(pos(T), HEAD.stand * sc);
      const A = aimAt(body);
      if (key === 'rl') {
        // rocket from the eye along A, no lead; the target keeps strafing during the flight
        let B = A, minD = Infinity, flown = 0;
        const step = 1 / 240;
        while (flown < wep.life) {
          B = sp.renorm(mul(B, sp.trans(2, -wep.speed * sc * step)));
          flown += step;
          advance(step);
          const dist = sp.dist(pos(B), sp.lift(pos(at()), PLAYER.body * sc));
          if (dist < minD) minD = dist; else if (dist > minD + 0.3 * sc) break;
          if (dist < (PLAYER.hitR + 0.06) * sc) break;
        }
        pel++;
        const f = minD < (PLAYER.hitR + 0.06) * sc ? 1 - Math.max(0, minD - PLAYER.hitR * sc) / (wep.splash * sc) : 0;
        if (f > 0) { hitN++; hp -= Math.round(wep.dmg * f); }
        if (hp <= 0) { ttks.push(t); break; } // the impact time
        advance(Math.max(0, wep.cooldown - flown));
        continue;
      }
      for (const [yaw, pitch] of spreadOffsets(wep, rand, W)) {
        const P = sp.renorm(mul(mul(A, sp.rot(0, 2, yaw)), sp.rot(1, 2, pitch)));
        const len = Math.min(wep.range * sc, W.depthMax);
        const hb = rayHit(sp, P, len, body, PLAYER.hitR * sc), hh = rayHit(sp, P, len, head, HEAD.r * sc);
        pel++;
        if (hb >= 0 || hh >= 0) { hitN++; hp -= wep.dmg; }
      }
      if (hp <= 0) { ttks.push(t); break; }
      advance(wep.cooldown);
    }
    if (hp > 0) ttks.push(Infinity);
  }
  ttks.sort((a, b) => a - b);
  const med = ttks[Math.floor(ttks.length / 2)];
  return { hit: (100 * hitN) / pel, ttk: med };
}

const fmt = (r) => `${r.hit.toFixed(0).padStart(3)}% ${Number.isFinite(r.ttk) ? `${r.ttk.toFixed(2)}s` : '  —  '}`.padEnd(13);
console.log(`trials ${TRIALS}; hit % (pellets/ticks/rockets that hit) and median TTK on 100 hp`);
console.log(`${'wep'.padEnd(4)}${['E', 'H'].flatMap((w) => RANGES.map((d) => `${w}@${d}`.padEnd(13))).join('')}`);
for (const key of WEPS) {
  const cells = ['E', 'H'].flatMap((w) => RANGES.map((d) => fmt(run(w, d, key))));
  console.log(`${key.padEnd(4)}${cells.join('')}`);
}
// apparent size: the target's angular radius (body sphere) at each range
const ang = (K, d) => (K < 0 ? Math.asin(Math.sinh(PLAYER.hitR) / Math.sinh(d)) : Math.atan(PLAYER.hitR / d));
console.log(`angular radius of the body (rad): ${RANGES.map((d) => `E@${d} ${ang(0, d).toFixed(4)}  H@${d} ${ang(-1, d).toFixed(4)}`).join('  ')}`);
