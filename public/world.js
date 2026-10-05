// A world's static content: geometry, tiling, layout and GPU meshes.
// One WorldView per geometry, built lazily and cached (portals need several).

import { WORLDS, Space, ORIGIN, buildTiling, WALL_H, mul, pos } from './geom.js';
import { layout, PLAYER, PICKUP, PORTAL, ITEMS } from './shared.js';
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
    this.hullC = [0, 0.15 * sc, 0];
    for (const p of this.L.portals) { p.glow = portalGlow(WORLDS[p.dest]); p.film = p.glow.map((x) => x * 0.6); }
    this.accent = portalGlow(this.W).map((x) => x * 0.9);
  }

  // A player: an emissive outline hull a few pixels wide at any range (capped
  // near the body's size), then the body with its glowing band and visor.
  drawAvatar(M, rgb) {
    const sp = this.sp, sc = this.W.scale, Q = mul(R.V, M);
    const d = sp.dist([Q[12], Q[13], Q[14], Q[15]], ORIGIN);
    const w = Math.min(0.06 * sc, Math.max(0.007 * sc, 0.004 * Math.abs(sp.S(d))));
    draw(this.meshes.avatar, M, rgb, { mat: 'outline', hull: w, hullC: this.hullC });
    draw(this.meshes.avatar, M, rgb, { mat: 'avatar' });
  }

  buildMeshes() {
    const { sp, T, W } = this, sc = W.scale, p = T.p;
    const tile = new Builder(sp);
    const sub = W.K > 0 ? 12 : p > 6 ? 8 : 6;
    for (let k = 0; k < p; k++) {
      // aFace for the floor material: wedge k (wall and corner AO), corner barycentrics (seams)
      tile.geoTri(ORIGIN, T.localVerts[(k + p - 1) % p], T.localVerts[k], WHITE, sub, (q, a, u, v) => [k, 0, u, v]);
    }

    // boundary walls, one mesh per set of open edges
    const walls = new Map();
    for (const t of T.tiles) {
      const mask = t.nb.reduce((m, j, k) => (j < 0 ? m | (1 << k) : m), 0);
      t.wallMask = mask;
      if (!mask || walls.has(mask)) continue;
      const b = new Builder(sp), nt = 8, H = WALL_H * sc, hs = [0, (H - 0.05 * sc) / 2, H - 0.05 * sc, H];
      for (let k = 0; k < p; k++) {
        if (!(mask & (1 << k))) continue;
        const Va = T.localVerts[(k + p - 1) % p], Vb = T.localVerts[k], len = sp.dist(Va, Vb);
        const mid = sp.log(sp.norm(Va.map((x, r) => x + Vb[r]))), mn = Math.hypot(mid[0], mid[2]);
        const nrm = [-mid[0] / mn, 0, -mid[2] / mn]; // faces into the tile
        const pt = (i, j) => {
          const f = sp.norm(Va.map((x, r) => x + (Vb[r] - x) * (i / nt))), l = sp.log(f);
          return [sp.lift(f, hs[j]), [l[0], hs[j], l[2]], [sp.dist(Va, f), hs[j], len, H]];
        };
        for (let i = 0; i < nt; i++)
          for (let j = 0; j < 3; j++) {
            const col = j === 2 ? [0.55, 0.5, 0.6] : [0.8, 0.76, 0.84];
            for (const [a, c] of [[i, j], [i + 1, j], [i + 1, j + 1], [i, j], [i + 1, j + 1], [i, j + 1]]) {
              const [q, l, f] = pt(a, c);
              b.push(q, col, 1, l, nrm, f);
            }
          }
      }
      walls.set(mask, b.mesh());
    }

    const pillar = new Builder(sp, sc);
    pillar.box(-0.035, 0.035, 0, 0.45, -0.035, 0.035, [0.95, 0.92, 0.85], 3);
    pillar.box(-0.06, 0.06, 0.45, 0.5, -0.06, 0.06, [1, 0.8, 0.35]);

    const tower = new Builder(sp, sc), towerGlow = new Builder(sp, sc);
    tower.box(-0.09, 0.09, 0, 1.7, -0.09, 0.09, [0.8, 0.82, 0.88], 8);
    tower.box(-0.16, 0.16, 1.7, 1.86, -0.16, 0.16, [1, 0.75, 0.3], 2);
    for (const y of [0.62, 1.5]) towerGlow.box(-0.094, 0.094, y, y + 0.025, -0.094, 0.094, WHITE, 2, { unlit: true });

    const avatar = new Builder(sp, sc);
    avatar.box(-0.07, 0.07, 0, 0.2, -0.05, 0.05, WHITE, 2);
    avatar.box(-0.055, 0.055, 0.21, 0.31, -0.055, 0.055, WHITE);
    avatar.box(-0.045, 0.045, 0.24, 0.28, -0.062, -0.05, [0.08, 0.08, 0.1]);
    avatar.box(0.06, 0.09, 0.13, 0.16, -0.22, -0.02, [0.25, 0.25, 0.28]);

    // health orb: glowing sphere pierced by a bright white cross (green; the mega is big and blue)
    const orbOf = (R, hue) => {
      const orb = new Builder(sp, sc), NLAT = 7, NLON = 12;
      const S = (i, j) => {
        const th = (Math.PI * i) / NLAT, ph = (2 * Math.PI * j) / NLON;
        return [R * Math.sin(th) * Math.cos(ph), R * Math.cos(th), R * Math.sin(th) * Math.sin(ph)];
      };
      for (let i = 0; i < NLAT; i++)
        for (let j = 0; j < NLON; j++) {
          const col = hue(Math.sin((Math.PI * (i + 0.5)) / NLAT) ** 4, (i + j) % 2);
          orb.flatTri(S(i, j), S(i + 1, j), S(i + 1, j + 1), col, [0, 0, 0], 1, { unlit: true });
          orb.flatTri(S(i, j), S(i + 1, j + 1), S(i, j + 1), col, [0, 0, 0], 1, { unlit: true });
        }
      const cw = R * 0.31, cl = R * 1.36;
      orb.box(-cl, cl, -cw, cw, -cw, cw, WHITE, 1, { unlit: true });
      orb.box(-cw, cw, -cl, cl, -cw, cw, WHITE, 1, { unlit: true });
      orb.box(-cw, cw, -cw, cw, -cl, cl, WHITE, 1, { unlit: true });
      return orb.mesh();
    };
    const orb = orbOf(0.07, (e, c) => [0.3 + 0.35 * e, 1, 0.45 + 0.3 * c]);
    const mega = orbOf(0.11, (e, c) => [0.25 + 0.3 * c, 0.45 + 0.4 * e, 1]);

    // armour: a Q3-style jacket (torso, shoulder plates, collar gap), lit, tinted per type
    const jacket = new Builder(sp, sc), J = [0.8, 0.8, 0.8], Jd = [0.55, 0.55, 0.55];
    jacket.box(-0.075, 0.075, -0.09, 0.06, -0.035, 0.035, J);
    for (const x of [-1, 1]) {
      jacket.box(x * 0.035, x * 0.1, 0.05, 0.085, -0.045, 0.045, J);           // shoulder plates
      jacket.box(x * 0.075, x * 0.095, -0.06, 0.05, -0.03, 0.03, Jd);          // arm holes
    }
    jacket.box(-0.03, 0.03, 0.02, 0.07, 0.03, 0.04, [0.15, 0.15, 0.15]);        // collar gap
    jacket.box(-0.006, 0.006, -0.085, 0.02, 0.035, 0.04, WHITE, 1, { unlit: true }); // glowing seam
    jacket.box(-0.065, 0.065, -0.03, -0.022, 0.035, 0.04, WHITE, 1, { unlit: true }); // band

    // ammo box: a crate with a glowing band in the weapon's colour
    const ammo = new Builder(sp, sc), ammoGlow = new Builder(sp, sc);
    ammo.box(-0.05, 0.05, -0.035, 0.035, -0.035, 0.035, [0.45, 0.42, 0.4]);
    ammo.box(-0.052, 0.052, 0.035, 0.042, -0.037, 0.037, [0.3, 0.28, 0.27]);
    ammoGlow.box(-0.051, 0.051, -0.008, 0.012, -0.036, 0.036, WHITE, 1, { unlit: true });

    // soft disc under every item, so they read from a distance
    const base = new Builder(sp, sc), NB = 20;
    for (let i = 0; i < NB; i++) {
      const a = (i / NB) * 2 * Math.PI, b = ((i + 1) / NB) * 2 * Math.PI, P = (r, t) => [r * Math.cos(t), 0.006, r * Math.sin(t)];
      base.flatTri(P(0.09, a), P(0.12, a), P(0.12, b), WHITE, [0, 0, 0], 1, { unlit: true });
      base.flatTri(P(0.09, a), P(0.12, b), P(0.09, b), WHITE, [0, 0, 0], 1, { unlit: true });
    }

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
      tile: tile.mesh(), walls, pillar: pillar.mesh(), tower: tower.mesh(), towerGlow: towerGlow.mesh(),
      avatar: avatar.mesh(), bullet: bullet.mesh(), orb, mega, pad: pad.mesh(),
      jacket: jacket.mesh(), ammo: ammo.mesh(), ammoGlow: ammoGlow.mesh(), base: base.mesh(),
      arch: arch.mesh(), rim: rim.mesh(), opening: opening.mesh(),
      towers: T.tiles.filter((t) => t.tower).map((t) => t.M),
    };
  }

  // tiles, walls, pillars, towers (call after beginPass)
  drawStatic() {
    const { T, W, meshes } = this;
    const cull = W.K <= 0 ? 1 : 0;
    for (const t of T.tiles) {
      draw(meshes.tile, t.M, W.palette[t.color], { lines: 1, cull: cull && T.r, mat: 'floor', ao: { wall: t.wallMask, tower: t.tower } });
      if (t.wallMask) draw(meshes.walls.get(t.wallMask), t.M, WHITE, { cull: cull && T.r, mat: 'stone' });
    }
    for (const c of T.corners) draw(meshes.pillar, c, WHITE, { cull, mat: 'metal' });
    for (const m of meshes.towers) draw(meshes.tower, m, WHITE, { cull: cull * 2, mat: 'metal' });
    for (const m of meshes.towers) draw(meshes.towerGlow, m, this.accent, { cull: cull * 2, glow: 1 });
    const g = 0.75 + 0.25 * Math.sin(performance.now() / 160);
    for (const p of this.L.pads) draw(meshes.pad, p.M, [1, 0.55 * g + 0.3, 0.2 * g], { glow: 1, cull });
    this.drawPortals();
  }

  // Arches always; a flat glowing film over the opening only where no real
  // see-through view is drawn (inside portal views, and the long way round).
  drawPortals() {
    const { meshes } = this, cull = this.W.K <= 0 ? 1 : 0, film = R.clip || R.sign < 0;
    for (const p of this.L.portals) {
      draw(meshes.arch, p.P, WHITE, { cull, mat: 'stone' });
      draw(meshes.rim, p.P, p.glow, { glow: 1, cull });
      if (film && p !== R.skip) draw(meshes.opening, p.P, p.film, { glow: 1, cull });
    }
  }

  // Bobbing, spinning items at the sites flagged available. gun(v, key) gives
  // a weapon's item model {body, glow, rgb} (weapons.js owns the gun shapes).
  drawPickups(avail, t, gun) {
    if (!avail) return;
    const { sp, W, meshes: m } = this, sc = W.scale, cull = { cull: 0.3 * sc };
    for (const s of this.L.pickups) {
      if (!avail[s.id]) continue;
      const it = ITEMS[s.kind], g = 0.85 + 0.15 * Math.sin(t * 5 + s.id), rgb = itemRGB(s.kind);
      draw(m.base, s.M, rgb.map((x) => x * g * 0.8), { glow: 1, ...cull });
      const h = ((it.type === 'weapon' ? 0.17 : 0.2) + 0.03 * Math.sin(t * 2.4 + s.id)) * sc;
      const F = mul(mul(s.M, sp.trans(1, h)), sp.rot(0, 2, t * 1.6 + s.id));
      if (it.type === 'health') draw(s.kind === 'mh' ? m.mega : m.orb, mul(F, sp.rot(1, 2, 0.35)), s.kind === 'mh' ? [g, g, 1] : [g, 1, g], { glow: 1, ...cull });
      else if (it.type === 'armor') draw(m.jacket, F, rgb.map((x) => x * (0.9 + 0.2 * g)), cull);
      else if (it.type === 'ammo') { draw(m.ammo, F, WHITE, { ...cull, mat: 'metal' }); draw(m.ammoGlow, F, rgb.map((x) => x * g), { glow: 1, ...cull }); }
      else {
        const gm = gun(this, it.wep), G = mul(F, sp.trans(2, gm.mid));
        draw(gm.body, G, WHITE, cull);
        draw(gm.glow, G, [g, g, g], { glow: 1, ...cull });
      }
    }
  }

  // id of an available item within reach of floor frame M that ok(kind) accepts, or -1
  pickupNear(avail, M, ok = () => true) {
    if (!avail) return -1;
    const s = this.L.pickups.find((s) => avail[s.id] && ok(s.kind) && this.sp.dist(pos(s.M), pos(M)) < PICKUP.radius * this.W.scale);
    return s ? s.id : -1;
  }

  randomSpawn() {
    const s = this.L.spawns;
    const t = s[Math.floor(Math.random() * s.length)];
    return this.sp.planeFix(mul(t.M, this.sp.rot(0, 2, Math.random() * 2 * Math.PI)));
  }
}

// an item's signature colour (base glow, armour tint, minimap)
const WEP_RGB = { mg: [1, 0.78, 0.3], sg: [1, 0.45, 0.25], rl: [1, 0.3, 0.2], lg: [0.55, 0.75, 1], rg: [0.35, 0.95, 1] };
export function itemRGB(kind) {
  const it = ITEMS[kind];
  if (kind === 'mh') return [0.35, 0.55, 1];
  if (kind === 'ra') return [1, 0.25, 0.18];
  if (kind === 'ya') return [1, 0.82, 0.2];
  if (it?.type === 'health') return [0.36, 1, 0.54];
  return WEP_RGB[it?.wep] || WHITE;
}

const cache = new Map();
export function getWorld(key) {
  if (!cache.has(key)) cache.set(key, new WorldView(key));
  return cache.get(key);
}
