// A world's static content: geometry, tiling, layout and GPU meshes.
// One WorldView per geometry, built lazily and cached (portals need several).

import { WORLDS, Space, ORIGIN, buildTiling, WALL_H, mul, pos } from './geom.js';
import { layout, PLAYER, PICKUP, PORTAL } from './shared.js';
import { Builder, draw, R } from './render.js';

const WHITE = [1, 1, 1];
const STONE = [0.42, 0.38, 0.48];

// A portal's signature colour: the destination's sky if it is bright enough,
// else its first palette colour, normalised so the brightest channel is 1.
export function portalGlow(W) {
  const c = W.sky[0] * 0.3 + W.sky[1] * 0.59 + W.sky[2] * 0.11 > 0.4 ? W.sky : W.palette[0];
  const m = Math.max(...c);
  return c.map((x) => x / m);
}

export class WorldView {
  constructor(key) {
    this.key = key;
    this.W = WORLDS[key];
    this.sp = new Space(this.W.K);
    this.T = buildTiling(this.W);
    this.L = layout(this.W, this.T);
    const sc = this.W.scale;
    // gameplay dimensions in this world's curvature units
    this.dim = Object.fromEntries(Object.entries(PLAYER).map(([k, v]) => [k, k === 'maxHp' ? v : v * sc]));
    this.meshes = this.buildMeshes();
    for (const p of this.L.portals) { p.glow = portalGlow(WORLDS[p.dest]); p.film = p.glow.map((x) => x * 0.6); }
  }

  buildMeshes() {
    const { sp, T, W } = this, sc = W.scale, p = T.p;
    const tile = new Builder(sp);
    const sub = W.K > 0 ? 12 : p > 6 ? 8 : 6;
    for (let k = 0; k < p; k++) tile.geoTri(ORIGIN, T.localVerts[(k + p - 1) % p], T.localVerts[k], WHITE, sub);

    // boundary walls, one mesh per set of open edges
    const walls = new Map();
    for (const t of T.tiles) {
      const mask = t.nb.reduce((m, j, k) => (j < 0 ? m | (1 << k) : m), 0);
      t.wallMask = mask;
      if (!mask || walls.has(mask)) continue;
      const b = new Builder(sp), nt = 8, ny = 3, H = WALL_H * sc;
      for (let k = 0; k < p; k++) {
        if (!(mask & (1 << k))) continue;
        const Va = T.localVerts[(k + p - 1) % p], Vb = T.localVerts[k];
        const pt = (i, j) => sp.lift(sp.norm(Va.map((x, r) => x + (Vb[r] - x) * (i / nt))), (H * j) / ny);
        for (let i = 0; i < nt; i++)
          for (let j = 0; j < ny; j++) {
            const col = j === ny - 1 ? [0.55, 0.5, 0.6] : [0.82, 0.78, 0.86].map((x) => x * (0.9 + 0.1 * ((i + j) % 2)));
            for (const [a, c] of [[i, j], [i + 1, j], [i + 1, j + 1], [i, j], [i + 1, j + 1], [i, j + 1]]) b.push(pt(a, c), col, 1);
          }
      }
      walls.set(mask, b.mesh());
    }

    const pillar = new Builder(sp, sc);
    pillar.box(-0.035, 0.035, 0, 0.45, -0.035, 0.035, [0.95, 0.92, 0.85], 3);
    pillar.box(-0.06, 0.06, 0.45, 0.5, -0.06, 0.06, [1, 0.8, 0.35]);

    const tower = new Builder(sp, sc);
    tower.box(-0.09, 0.09, 0, 1.7, -0.09, 0.09, [0.92, 0.9, 0.95], 8);
    tower.box(-0.16, 0.16, 1.7, 1.86, -0.16, 0.16, [1, 0.75, 0.3], 2);

    const avatar = new Builder(sp, sc);
    avatar.box(-0.07, 0.07, 0, 0.2, -0.05, 0.05, WHITE, 2);
    avatar.box(-0.055, 0.055, 0.21, 0.31, -0.055, 0.055, WHITE);
    avatar.box(-0.045, 0.045, 0.24, 0.28, -0.062, -0.05, [0.08, 0.08, 0.1]);
    avatar.box(0.06, 0.09, 0.13, 0.16, -0.22, -0.02, [0.25, 0.25, 0.28]);

    // health orb: glowing green sphere pierced by a bright white cross
    const orb = new Builder(sp, sc);
    const R = 0.07, NLAT = 7, NLON = 12;
    const S = (i, j) => {
      const th = (Math.PI * i) / NLAT, ph = (2 * Math.PI * j) / NLON;
      return [R * Math.sin(th) * Math.cos(ph), R * Math.cos(th), R * Math.sin(th) * Math.sin(ph)];
    };
    for (let i = 0; i < NLAT; i++)
      for (let j = 0; j < NLON; j++) {
        const col = [0.3 + 0.35 * Math.sin((Math.PI * (i + 0.5)) / NLAT) ** 4, 1, 0.45 + 0.3 * ((i + j) % 2)];
        orb.flatTri(S(i, j), S(i + 1, j), S(i + 1, j + 1), col, [0, 0, 0], 1, { unlit: true });
        orb.flatTri(S(i, j), S(i + 1, j + 1), S(i, j + 1), col, [0, 0, 0], 1, { unlit: true });
      }
    const cw = 0.022, cl = 0.095;
    orb.box(-cl, cl, -cw, cw, -cw, cw, WHITE, 1, { unlit: true });
    orb.box(-cw, cw, -cl, cl, -cw, cw, WHITE, 1, { unlit: true });
    orb.box(-cw, cw, -cw, cw, -cl, cl, WHITE, 1, { unlit: true });

    // jump pad: a glowing ring with a chevron pointing along the launch (-z)
    const pad = new Builder(sp, sc), N = 24, r0 = 0.11, r1 = 0.15, y = 0.008;
    for (let i = 0; i < N; i++) {
      const a = (i / N) * 2 * Math.PI, b = ((i + 1) / N) * 2 * Math.PI;
      const P = (r, t) => [r * Math.cos(t), y, r * Math.sin(t)];
      pad.flatTri(P(r0, a), P(r1, a), P(r1, b), WHITE, [0, 0, 0], 1, { unlit: true });
      pad.flatTri(P(r0, a), P(r1, b), P(r0, b), WHITE, [0, 0, 0], 1, { unlit: true });
    }
    for (const dz of [0.02, -0.03]) {
      pad.flatTri([-0.05, y, dz + 0.03], [0, y, dz - 0.02], [0, y, dz], WHITE, [0, 0, 0], 1, { unlit: true });
      pad.flatTri([0.05, y, dz + 0.03], [0, y, dz], [0, y, dz - 0.02], WHITE, [0, 0, 0], 1, { unlit: true });
    }

    const bullet = new Builder(sp, sc);
    bullet.box(-0.018, 0.018, -0.018, 0.018, -0.04, 0.04, WHITE, 1, { unlit: true });

    // portal arch (two posts + lintel), glowing inner rim, and the opening itself
    const pw = PORTAL.w, ph = PORTAL.h, t = 0.06, dz = 0.05;
    const arch = new Builder(sp, sc);
    for (const s of [-1, 1]) arch.box(s * pw, s * (pw + t), 0, ph, -dz, dz, STONE, 4);
    arch.box(-pw - t, pw + t, ph, ph + 0.07, -dz, dz, STONE, 4);
    arch.box(-0.04, 0.04, ph + 0.07, ph + 0.11, -dz * 0.7, dz * 0.7, [1, 0.8, 0.35]);
    const rim = new Builder(sp, sc), r = 0.016, rz = dz * 0.6;
    for (const s of [-1, 1]) rim.box(s * (pw - r), s * pw, 0, ph, -rz, rz, WHITE, 3, { unlit: true });
    rim.box(-pw, pw, ph - r, ph, -rz, rz, WHITE, 3, { unlit: true });
    rim.box(-pw, pw, 0, 0.006, -rz, rz, WHITE, 3, { unlit: true });
    const opening = new Builder(sp, sc), q = [[-pw, 0, 0], [pw, 0, 0], [pw, ph, 0], [-pw, ph, 0]];
    opening.flatTri(q[0], q[1], q[2], WHITE, [0, 0, 1], 6, { unlit: true });
    opening.flatTri(q[0], q[2], q[3], WHITE, [0, 0, 1], 6, { unlit: true });

    // world-space samples of every tile edge, for the minimap
    for (const t of T.tiles) {
      t.edges = [];
      for (let k = 0; k < p; k++) {
        const Va = T.localVerts[(k + p - 1) % p], Vb = T.localVerts[k], seg = [];
        for (let i = 0; i <= 6; i++) seg.push(sp.apply(t.M, sp.norm(Va.map((x, r) => x + (Vb[r] - x) * (i / 6)))));
        t.edges.push(seg);
      }
    }

    return {
      tile: tile.mesh(), walls, pillar: pillar.mesh(), tower: tower.mesh(),
      avatar: avatar.mesh(), bullet: bullet.mesh(), orb: orb.mesh(), pad: pad.mesh(),
      arch: arch.mesh(), rim: rim.mesh(), opening: opening.mesh(),
      towers: T.tiles.filter((t) => t.tower).map((t) => t.M),
    };
  }

  // tiles, walls, pillars, towers (call after beginPass)
  drawStatic() {
    const { T, W, meshes } = this;
    const cull = W.K <= 0 ? 1 : 0;
    for (const t of T.tiles) {
      draw(meshes.tile, t.M, W.palette[t.color], { lines: 1, cull: cull && T.r });
      if (t.wallMask) draw(meshes.walls.get(t.wallMask), t.M, WHITE, { cull: cull && T.r });
    }
    for (const c of T.corners) draw(meshes.pillar, c, WHITE, { cull });
    for (const m of meshes.towers) draw(meshes.tower, m, WHITE, { cull: cull * 2 });
    const g = 0.75 + 0.25 * Math.sin(performance.now() / 160);
    for (const p of this.L.pads) draw(meshes.pad, p.M, [1, 0.55 * g + 0.3, 0.2 * g], { glow: 1, cull });
    this.drawPortals();
  }

  // Arches always; a flat glowing film over the opening only where no real
  // see-through view is drawn (inside portal views, and the long way round).
  drawPortals() {
    const { meshes } = this, cull = this.W.K <= 0 ? 1 : 0, film = R.clip || R.sign < 0;
    for (const p of this.L.portals) {
      draw(meshes.arch, p.P, WHITE, { cull });
      draw(meshes.rim, p.P, p.glow, { glow: 1, cull });
      if (film && p !== R.skip) draw(meshes.opening, p.P, p.film, { glow: 1, cull });
    }
  }

  // bobbing, spinning health orbs at the pickup sites flagged available
  drawPickups(avail, t) {
    if (!avail) return;
    const { sp, W, meshes } = this, sc = W.scale;
    for (const s of this.L.pickups) {
      if (!avail[s.id]) continue;
      const h = (0.2 + 0.03 * Math.sin(t * 2.4 + s.id)) * sc, g = 0.85 + 0.15 * Math.sin(t * 5 + s.id);
      draw(meshes.orb, mul(mul(mul(s.M, sp.trans(1, h)), sp.rot(0, 2, t * 1.6)), sp.rot(1, 2, 0.35)), [g, 1, g], { glow: 1, cull: 0.3 * sc });
    }
  }

  // index of an available pickup within reach of floor frame M, or -1
  pickupNear(avail, M) {
    if (!avail) return -1;
    const s = this.L.pickups.find((s) => avail[s.id] && this.sp.dist(pos(s.M), pos(M)) < PICKUP.radius * this.W.scale);
    return s ? s.id : -1;
  }

  randomSpawn() {
    const s = this.L.spawns;
    const t = s[Math.floor(Math.random() * s.length)];
    return this.sp.planeFix(mul(t.M, this.sp.rot(0, 2, Math.random() * 2 * Math.PI)));
  }
}

const cache = new Map();
export function getWorld(key) {
  if (!cache.has(key)) cache.set(key, new WorldView(key));
  return cache.get(key);
}
