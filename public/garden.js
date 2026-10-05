// Heptagon Gardens (world H7) landmarks, shared by server, clients and bots:
// fixed geometry (no RNG), placed before items and random props so those keep
// clear of it. All lengths are player units (× world.scale for curvature).
//
//  - the plaza: tile 0, a {7/3} heptagram on the floor and a sign;
//  - three rings of spires at radii 1.4, 2.4, 3.3, each spaced 1.8 apart
//    round its circle: 7, 19, 47 of them (a flat floor would fit 5, 8, 12) —
//    the circumference 2π·sinh r grows exponentially. A spire that would block
//    a portal, an avenue or the triangle is left out, its spot marked on the floor;
//  - two avenues of lamp-posts along geodesics, both perpendicular to one
//    radial line, 0.65 apart there: ultraparallel lines, drifting apart both ways;
//  - a geodesic triangle of three beams on obelisks; its angles sum to < 180°.
//
// Returns {props, decor, labels, busy, near}: props (spire, lamp, obelisk, beam)
// in the layout() prop format, decor (glowing floor stripes and discs, visual
// only), labels (floating signs), busy (tiles whose centre a landmark
// stands on: no spawns, items or pads there) and near(p, r), true when floor
// point p is within r of a landmark's foot.

import { mul, pos, insideArena } from './geom.js';

export const GARDEN = {
  spacing: 1.8,
  rings: [{ r: 1.4, rgb: [1, 0.78, 0.3] }, { r: 2.4, rgb: [0.35, 0.9, 1] }, { r: 3.3, rgb: [1, 0.42, 0.8] }],
  avenues: { phi: 5.15, d: [1.75, 2.3], step: 0.5, rgb: [[1, 0.8, 0.42], [0.45, 0.85, 1]], names: ['Geodesic Avenue', 'Parallel Row'] },
  tri: { phi: 1.35, dc: 2.15, rho: 1.3, rgb: [0.9, 1, 0.75] },
  edge: 3.75, // spires stay this close to the centre (the arena's tile centres reach 4.1)
  reach: 4.5, // ...and the avenues run out this far, while they stay on the floor
};
const SPIRE = { r: 0.07, h: 1.45 }, LAMP = { r: 0.03, h: 0.82 }, OBELISK = { w: 0.2, h: 1.02 }, BEAM = { y0: 0.82, y1: 0.94, w: 0.12 };
const deg = (a) => Math.round((a * 180) / Math.PI);

export function gardenMarks(sp, world, T, portals) {
  const sc = world.scale, G = GARDEN;
  const polar = (phi, r) => sp.planeFix(mul(sp.rot(0, 2, phi), sp.trans(0, r * sc))); // +x radially outward
  const fwd = (M, x, z = 0) => pos(mul(M, sp.transl([x * sc, 0, z * sc])));
  const props = [], decor = [], labels = [], feet = [];
  const lift = (p, h) => sp.lift(p, h * sc);

  // keep-outs: portal approaches (both sides of the opening) and the plaza
  const portalPts = portals.flatMap((p) => Array.from({ length: 13 }, (_, i) => fwd(p.P, 0, -0.9 + i * 0.15)));
  const O = [0, 0, 0, 1], around = [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]];
  const inside = (p, m = 0.3) => around.every(([x, z]) => insideArena(sp, T, pos(mul(sp.transl(sp.log(p)), sp.transl([x * m * sc, 0, z * m * sc])))));
  const clear = (p, r) => sp.dist(p, O) > 0.75 * sc && inside(p) && portalPts.every((q) => sp.dist(p, q) > (0.42 + r) * sc);
  const near = (p, r) => feet.some((f) => sp.dist(p, f.p) < (f.r + r) * sc);
  const cyl = (r, h) => [{ r, cx: 0, cz: 0, y0: 0, ya: h, yb: h }];
  const add = (kind, M, dims, parts, variant, r) => { props.push({ kind, M, dims, parts, variant }); feet.push({ p: pos(M), r }); };
  // a glowing floor stripe along the geodesic from frame M's origin along +x, len long
  const stripe = (M, len, w, rgb) => decor.push({ kind: 'stripe', M, len: len * sc, w: w * sc, rgb });

  // the plaza: a {7/3} heptagram
  const star = Array.from({ length: 7 }, (_, i) => polar(((i + 0.5) * 2 * Math.PI) / 7, 0.42));
  for (let i = 0; i < 7; i++) {
    const A = star[i], B = pos(star[(i + 3) % 7]), q = sp.log(sp.apply(sp.inv(A), B));
    stripe(sp.planeFix(mul(A, sp.rot(0, 2, Math.atan2(q[2], q[0])))), Math.hypot(q[0], q[2]) / sc, 0.018, [1, 0.85, 0.5]);
  }
  labels.push({ p: lift([0, 0, 0, 1], 0.75), text: `HEPTAGON GARDENS · {7,3}: heptagons, three at every corner`, rgb: [1, 0.85, 0.5], range: 2.2 });

  // the avenues: geodesics perpendicular to the radial line at angle phi, at distances d
  const A = G.avenues, avenue = [];
  A.d.forEach((d, k) => {
    const F = sp.planeFix(mul(polar(A.phi, d), sp.rot(0, 2, Math.PI / 2))); // +x along the avenue
    // as far each way as stays well inside the arena: cosh R = cosh d · cosh s
    let s = Math.floor(Math.acosh(Math.cosh(G.reach * sc) / Math.cosh(d * sc)) / sc / 0.25) * 0.25;
    while (s > 0 && !(inside(fwd(F, s), 0.15) && inside(fwd(F, -s), 0.15))) s -= 0.25;
    const S0 = sp.planeFix(mul(F, sp.trans(0, -s * sc)));
    stripe(S0, 2 * s, 0.035, A.rgb[k]);
    avenue.push({ F, s });
    const n = Math.floor(s / A.step);
    for (let x = -n * A.step; x <= n * A.step + 1e-9; x += A.step) {
      const p = fwd(F, x);
      if (!clear(p, 0.1)) continue;
      add('lamp', sp.planeFix(mul(F, sp.trans(0, x * sc))), [LAMP.r * 2, LAMP.h, LAMP.r * 2], cyl(LAMP.r, LAMP.h), `a${k}`, LAMP.r);
    }
  });
  // separation signs: in the middle and at both ends of the shorter avenue
  const [a0, a1] = avenue, ends = Math.min(a0.s, a1.s);
  for (const x of [-ends, 0, ends]) {
    const p = fwd(a0.F, x), q = fwd(a1.F, x), mid = sp.norm(p.map((v, i) => v + q[i]));
    labels.push({ p: lift(mid, 0.55), text: `↔ ${(sp.dist(p, q) / sc).toFixed(2)} apart${x ? '' : ' — both dead straight, never meeting'}`, rgb: [0.85, 0.95, 1], range: 2.6 });
  }
  labels.push({ p: lift(fwd(a0.F, 0), 1.0), text: A.names[0], rgb: A.rgb[0], range: 3 });
  labels.push({ p: lift(fwd(a1.F, 0), 1.0), text: A.names[1], rgb: A.rgb[1], range: 3 });
  const onAvenue = (p, r) => avenue.some(({ F, s }) => {
    const q = sp.log(sp.apply(sp.inv(F), p));
    return Math.abs(q[2]) < r * sc && Math.abs(q[0]) < (s + r) * sc;
  });

  // the triangle: vertices round a centre at angle phi, distance dc, circumradius rho
  const C = polar(G.tri.phi, G.tri.dc); // one corner points outward
  const V = [0, 1, 2].map((i) => sp.planeFix(mul(mul(C, sp.rot(0, 2, (i * 2 * Math.PI) / 3)), sp.trans(0, G.tri.rho * sc))));
  const angles = V.map((M, i) => {
    const b = sp.log(sp.apply(sp.inv(M), pos(V[(i + 1) % 3]))), c = sp.log(sp.apply(sp.inv(M), pos(V[(i + 2) % 3])));
    return Math.acos((b[0] * c[0] + b[2] * c[2]) / Math.hypot(b[0], b[2]) / Math.hypot(c[0], c[2]));
  });
  const sum = angles.reduce((a, b) => a + b, 0), sides = [];
  V.forEach((M, i) => {
    const B = pos(V[(i + 1) % 3]), q = sp.log(sp.apply(sp.inv(M), B)), len = Math.hypot(q[0], q[2]) / sc;
    const E = sp.planeFix(mul(M, sp.rot(0, 2, Math.atan2(q[2], q[0])))), mid = sp.planeFix(mul(E, sp.trans(0, (len / 2) * sc)));
    sides.push({ E, len });
    stripe(E, len, 0.03, G.tri.rgb);
    props.push({ kind: 'beam', M: mid, dims: [len, BEAM.y1, BEAM.w], parts: [{ x0: -len / 2, x1: len / 2, z0: -BEAM.w / 2, z1: BEAM.w / 2, y0: BEAM.y0, ya: BEAM.y1, yb: BEAM.y1 }] });
  });
  V.forEach((M, i) => {
    const o = OBELISK.w / 2;
    add('obelisk', M, [OBELISK.w, OBELISK.h, OBELISK.w], [{ x0: -o, x1: o, z0: -o, z1: o, y0: 0, ya: OBELISK.h, yb: OBELISK.h }], undefined, o * 1.42);
    // the angle sign sits a little inside the corner
    const inward = sp.planeFix(mul(M, sp.rot(0, 2, Math.PI)));
    labels.push({ p: lift(fwd(inward, 0.45), 0.4), text: `${deg(angles[i])}°`, rgb: G.tri.rgb, range: 2.6 });
  });
  labels.push({ p: lift(pos(C), 1.25), text: `TRIANGLE · ${angles.map(deg).join('° + ')}° = ${deg(sum)}° < 180°`, rgb: G.tri.rgb, range: 3.2 });
  const onTri = (p, r) => sides.some(({ E, len }) => {
    const q = sp.log(sp.apply(sp.inv(E), p));
    return Math.abs(q[2]) < r * sc && q[0] > -r * sc && q[0] < (len + r) * sc;
  });

  // the spire rings
  const rings = G.rings.map(({ r, rgb }, k) => {
    const n = Math.round((2 * Math.PI * Math.sinh(r * sc)) / (G.spacing * sc)), flat = Math.round((2 * Math.PI * r) / G.spacing);
    const off = k === 0 ? Math.PI / 7 : 0.31 * k; // ring 1 sits between the plaza's neighbours
    let up = 0;
    for (let i = 0; i < n; i++) {
      const M = polar(off + (i * 2 * Math.PI) / n, r), p = pos(M);
      if (clear(p, 0.12) && sp.dist(p, O) < G.edge * sc && !onAvenue(p, 0.22) && !onTri(p, 0.22) && !near(p, 0.25)) {
        add('spire', M, [SPIRE.r * 2, SPIRE.h, SPIRE.r * 2], cyl(SPIRE.r, SPIRE.h), `r${k}`, SPIRE.r);
        up++;
      } else decor.push({ kind: 'disc', M, r: 0.11 * sc, rgb });
    }
    return { n, flat, up };
  });
  labels.push({
    p: lift([0, 0, 0, 1], 0.6), range: 2.2, rgb: [0.85, 0.95, 1],
    text: `rings of spires 1.8 apart: ${rings.map((r) => r.n).join(' · ')} — on a flat floor ${rings.map((r) => r.flat).join(' · ')}`,
  });

  const busy = new Set();
  T.tiles.forEach((t, i) => { if (near(pos(t.M), 0.26)) busy.add(i); });
  return { props, decor, labels, busy, near, rings, angles, vertices: V.map(pos), avenues: avenue };
}
