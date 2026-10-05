// The portal ring and the showcase world, checked headless:
//   node tools/ring-test.mjs
// - every world's tiling and layout (tiles, portals, spawns, items, props);
// - every portal pair crossed with pmove, both directions: walk through the
//   opening, arrive in the destination at its partner, walk on, turn round and
//   walk back into the first world;
// - Heptagon Gardens' landmarks (rings, triangle angles) and that a bot-style
//   walker following botnav reaches each portal from every spawn there, and
//   from the arrival point of each portal leading in.

import { WORLDS, Space, buildTiling, mul, pos } from '../public/geom.js';
import { layout, RING, PLAYER } from '../public/shared.js';
import { setWorldLookup } from '../public/portalgeo.js';
import { pmove } from '../public/movement.js';
import { navTo, navPoint } from '../botnav.js';

const worlds = Object.fromEntries(Object.values(WORLDS).map((world) => {
  const tiling = buildTiling(world), L = layout(world, tiling);
  const dim = Object.fromEntries(Object.entries(PLAYER).map(([k, v]) => [k, k === 'maxHp' ? v : v * world.scale]));
  return [world.key, { key: world.key, world, W: world, sp: new Space(world.K), tiling, T: tiling, layout: L, L, dim }];
}));
setWorldLookup((k) => worlds[k]);
let fails = 0;
const check = (ok, msg) => { if (!ok) { fails++; console.log('  FAIL', msg); } };

console.log('ring', RING.join(' → '));
for (const v of Object.values(worlds)) {
  const kinds = {};
  for (const P of v.L.props) kinds[P.kind] = (kinds[P.kind] || 0) + 1;
  console.log(`${v.key.padEnd(3)} tiles ${v.T.tiles.length} corners ${v.T.corners.length} spawns ${v.L.spawns.length} items ${v.L.pickups.length} pads ${v.L.pads.length} props ${v.L.props.length} ${JSON.stringify(kinds)}`);
  check(RING.includes(v.key), `${v.key} not in the ring`);
  for (const p of v.L.portals) {
    const back = worlds[p.dest].L.portals[p.destSlot];
    check(back.dest === v.key && back.destSlot === p.slot, `${v.key} slot ${p.slot} → ${p.dest} doesn't pair back`);
  }
}

// walk from frame M with fwd held until a hop (or t seconds)
function walk(v, M, t, cmd = { fwd: 1, side: 0, jump: false, crouch: false }) {
  const me = { M, y: 0, vy: 0, vx: 0, vz: 0, w: v.key };
  for (let i = 0; i < t * 125; i++) {
    const ev = pmove(v, me, 1 / 125, cmd);
    if (ev.hop) return { hop: ev.hop, me };
    v.sp.planeFix(me.M);
  }
  return { hop: null, me };
}

console.log('\nportal crossings (both ways)');
for (const v of Object.values(worlds))
  for (const p of v.L.portals) {
    const sp = v.sp, sc = v.W.scale;
    for (const side of [-1, 1]) {
      // stand 0.45 in front of (or behind) the opening, facing it
      const M = sp.planeFix(mul(mul(p.P, sp.transl([0, 0, side * 0.45 * sc])), sp.rot(0, 2, side < 0 ? Math.PI : 0)));
      const a = walk(v, M, 2);
      check(a.hop?.dest === p.dest, `${v.key}→${p.dest} side ${side}: no hop (got ${a.hop?.dest})`);
      if (!a.hop) continue;
      const d = worlds[a.hop.dest], dp = d.L.portals[p.destSlot], dsp = d.sp;
      const off = dsp.dist(pos(a.hop.M), pos(dp.P)) / d.W.scale;
      check(off < 0.2, `${v.key}→${p.dest}: arrived ${off.toFixed(2)} from the partner`);
      // keep going 0.3 s (no bounce back), then turn round and walk back
      const on = walk(d, a.hop.M, 0.3);
      check(!on.hop, `${v.key}→${p.dest}: bounced back`);
      const r = walk(d, d.sp.planeFix(mul(on.me.M, d.sp.rot(0, 2, Math.PI))), 2.5);
      check(r.hop?.dest === v.key, `${p.dest}→${v.key} (return): ${r.hop?.dest ?? 'no hop'}`);
      console.log(`  ${v.key.padEnd(3)}→ ${p.dest.padEnd(3)} side ${side > 0 ? '+' : '-'}  ok=${a.hop?.dest === p.dest} arrive ${off.toFixed(3)} back=${r.hop?.dest}`);
    }
  }

// the showcase
const G = worlds.H7, g = G.L.garden;
console.log('\nHeptagon Gardens', g.rings.map((r) => `${r.up}/${r.n} (flat ${r.flat})`).join(' · '), 'triangle', g.angles.map((a) => ((a * 180) / Math.PI).toFixed(1)).join(' + '), '=', ((g.angles.reduce((a, b) => a + b) * 180) / Math.PI).toFixed(1));
check(g.rings[0].up === g.rings[0].n, 'inner ring incomplete');
check(g.angles.reduce((a, b) => a + b) < Math.PI * 0.75, 'triangle angle sum not visibly < 180');

// A walker that does what bots do minus avoidance: face botnav's point, run, hop when stalled.
function botWalk(v, M, slot, t = 40) {
  const b = { M, y: 0, vy: 0, vx: 0, vz: 0, w: v.key }, nav = navTo(v, slot);
  let still = 0;
  for (let i = 0; i < t * 60; i++) {
    const g2 = navPoint(v, b, nav, 1 / 60);
    if (!g2) return { fail: 'gave up' };
    const q = v.sp.log(v.sp.apply(v.sp.inv(b.M), g2));
    b.M = v.sp.planeFix(mul(b.M, v.sp.rot(0, 2, Math.atan2(q[0], -q[2]))));
    const p0 = pos(b.M), ev = pmove(v, b, 1 / 60, { fwd: 1, side: 0, jump: still > 0.5, crouch: false });
    if (ev.hop) return { dest: ev.hop.dest, t: i / 60 };
    still = v.sp.dist(p0, pos(b.M)) < 0.004 * v.W.scale ? still + 1 / 60 : 0;
    v.sp.planeFix(b.M);
  }
  return { fail: 'timeout' };
}
console.log('\nbots: every H7 spawn → each portal');
for (const p of G.L.portals) {
  let ok = 0, worst = 0;
  const bad = [];
  G.L.spawns.forEach((t, i) => {
    const r = botWalk(G, t.M, p.slot);
    if (r.dest === p.dest) { ok++; worst = Math.max(worst, r.t); } else bad.push(`${i}:${r.fail || r.dest}`);
  });
  check(ok >= G.L.spawns.length * 0.95, `H7 → ${p.dest}: ${bad.length} spawns fail ${bad.slice(0, 8).join(' ')}`);
  console.log(`  → ${p.dest}: ${ok}/${G.L.spawns.length} reach it, slowest ${worst.toFixed(1)} s${bad.length ? ` (fail ${bad.slice(0, 6).join(' ')})` : ''}`);
}
console.log('bots: into H7 and on through the other portal');
for (const from of G.L.portals.map((p) => p.dest)) {
  const v = worlds[from], p = v.L.portals.find((q) => q.dest === 'H7');
  const sps = v.L.spawns.filter((_, i) => i % 7 === 0);
  let ok = 0;
  for (const t of sps) {
    const a = botWalk(v, t.M, p.slot);
    if (a.dest !== 'H7') continue;
    // arrive at the partner, then head for H7's other portal
    const inP = G.L.portals[p.destSlot], out = G.L.portals[1 - p.destSlot];
    const M = G.sp.planeFix(mul(mul(inP.P, G.sp.transl([0, 0, 0.3])), G.sp.rot(0, 2, 0)));
    const b = botWalk(G, M, out.slot);
    if (b.dest === out.dest) ok++;
  }
  check(ok === sps.length, `${from} → H7 → on: ${ok}/${sps.length}`);
  console.log(`  ${from} → H7 → ${G.L.portals.find((q) => q.dest !== from).dest}: ${ok}/${sps.length}`);
}

console.log(fails ? `\n${fails} FAILED` : '\nall ok');
process.exit(fails ? 1 : 0);
