// A world's static content: geometry, tiling, layout and GPU meshes.
// One WorldView per geometry, built lazily and cached (portals need several).

import { WORLDS, Space, ORIGIN, buildTiling, WALL_H, mul, mulInto, pos, posInto, ident } from './geom.js';
import { GARDEN } from './garden.js';
import { layout, PLAYER, PICKUP, PORTAL, ITEMS, BARREL } from './shared.js';
import { Builder, draw, opts, R, gl } from './render.js';

const WHITE = [1, 1, 1];
const dim = new Map(); // flag colours, dimmed for the glowing cloth
const IDENT = ident();
// per-frame scratch (the draw paths below allocate nothing)
const Q = new Float64Array(16), F = new Float64Array(16), G = new Float64Array(16), T = new Float64Array(16), Q4 = [0, 0, 0, 0];
const NO_OPTS = Object.freeze({});
const tintA = [0, 0, 0], tintB = [0, 0, 0];
const O_OUTLINE = opts({ mat: 'outline' }), O_AVATAR = opts({ mat: 'avatar' }), O_GLOW = opts({ glow: 1 });
const O_METAL1 = opts({ cull: 1, mat: 'metal' }), O_METAL2 = opts({ cull: 2, mat: 'metal' }), O_METAL0 = opts({ cull: 0, mat: 'metal' });
const O_GLOW2 = opts({ cull: 2, glow: 1 }), O_GLOW0C = opts({ cull: 0, glow: 1 }), O_GLOW1C = opts({ cull: 1, glow: 1 });
const O_STONE1 = opts({ cull: 1, mat: 'stone' }), O_STONE0 = opts({ cull: 0, mat: 'stone' });
const O_FLAGM = opts({ mat: 'metal' }), O_FLAGC = opts({ glow: 1 }), O_BEACON = opts({ glow: 1, alpha: 0.4 });
const ROT = new Float64Array(16), standTint = [0, 0, 0];
const STONE = [0.42, 0.38, 0.48];
const scaled = (o, c, k, k2 = 1) => { o[0] = c[0] * k * k2; o[1] = c[1] * k * k2; o[2] = c[2] * k * k2; return o; };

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
  // crouch picks the squat mesh; glow (0..1) is the hit-flinch flash
  // accent: a personal colour (team modes paint the body in the team's) for
  // a glowing headband
  drawAvatar(M, rgb, { crouch = false, glow = 0, accent = null } = NO_OPTS) {
    const sp = this.sp, sc = this.W.scale, mesh = crouch ? this.meshes.avatarCrouch : this.meshes.avatar;
    const d = sp.dist(posInto(Q4, mulInto(Q, R.V, M)), ORIGIN);
    O_OUTLINE.hull = Math.min(0.06 * sc, Math.max(0.007 * sc, 0.004 * Math.abs(sp.S(d))));
    O_OUTLINE.hullC = this.hullC;
    draw(mesh, M, rgb, O_OUTLINE);
    O_AVATAR.glow = glow;
    draw(mesh, M, rgb, O_AVATAR);
    if (accent) draw(crouch ? this.meshes.bandCrouch : this.meshes.band, M, accent, O_GLOW);
  }

  // A CTF flag: pole and glowing cloth (it waves a little), team colour.
  // Fl is a floor frame (the stand, where it was dropped, or the carrier's
  // back: see game.js); beacon adds a tall faint light column over it.
  drawFlag(Fl, rgb, t, beacon = false) {
    const sp = this.sp, m = this.meshes, sc = this.W.scale;
    O_FLAGM.cull = O_FLAGC.cull = 0.3 * sc;
    draw(m.flagPole, Fl, WHITE, O_FLAGM);
    // the cloth glows, but dimmed so bloom doesn't wash the team colour out to white
    let c = dim.get(rgb);
    if (!c) dim.set(rgb, (c = rgb.map((x) => x * 0.62)));
    draw(m.flagCloth, mulInto(G, Fl, sp.rotInto(ROT, 0, 2, 0.25 * Math.sin(t * 2.3))), c, O_FLAGC);
    if (!beacon) return;
    // additive and depth-neutral, so it reads as light rather than a pole
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
    gl.depthMask(false);
    O_BEACON.alpha = 0.35 + 0.15 * Math.sin(t * 4);
    draw(m.beacon, Fl, rgb, O_BEACON);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
  }
  // the flag stand at a base: a pedestal and a glowing ring in the team colour
  drawStand(Fl, rgb, t) {
    const m = this.meshes, sc = this.W.scale, g = 0.8 + 0.2 * Math.sin(t * 3);
    O_FLAGM.cull = O_FLAGC.cull = 0.3 * sc;
    draw(m.stand, Fl, WHITE, O_FLAGM);
    standTint[0] = rgb[0] * g; standTint[1] = rgb[1] * g; standTint[2] = rgb[2] * g;
    draw(m.standRing, Fl, standTint, O_FLAGC);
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
    // crouched: squat body, head lowered to HEAD.crouch
    const avatarCrouch = new Builder(sp, sc);
    avatarCrouch.box(-0.075, 0.075, 0, 0.12, -0.06, 0.06, WHITE, 2);
    avatarCrouch.box(-0.055, 0.055, 0.105, 0.205, -0.055, 0.055, WHITE);
    avatarCrouch.box(-0.045, 0.045, 0.135, 0.175, -0.062, -0.05, [0.08, 0.08, 0.1]);
    avatarCrouch.box(0.06, 0.09, 0.06, 0.09, -0.22, -0.02, [0.25, 0.25, 0.28]);
    // the personal-colour headband for team modes, standing and crouched
    const band = new Builder(sp, sc), bandCrouch = new Builder(sp, sc);
    band.box(-0.058, 0.058, 0.285, 0.3, -0.058, 0.058, WHITE, 1, { unlit: true });
    bandCrouch.box(-0.058, 0.058, 0.18, 0.195, -0.058, 0.058, WHITE, 1, { unlit: true });

    // CTF: flag (pole + cloth along +x), its stand, and a beacon column
    const flagPole = new Builder(sp, sc), flagCloth = new Builder(sp, sc);
    flagPole.box(-0.008, 0.008, 0, 0.6, -0.008, 0.008, [0.85, 0.85, 0.9], 2);
    flagPole.box(-0.016, 0.016, 0.6, 0.625, -0.016, 0.016, [1, 0.85, 0.4]);
    const CW = 0.24, CH = 0.15, NC = 6;
    for (let i = 0; i < NC; i++) { // a slight ripple baked in
      const x0 = (CW * i) / NC, x1 = (CW * (i + 1)) / NC, z0 = 0.018 * Math.sin(i * 1.4), z1 = 0.018 * Math.sin((i + 1) * 1.4);
      const top = (x) => 0.6 - 0.012 * x / CW, bot = (x) => 0.6 - CH + 0.02 * x / CW;
      flagCloth.flatTri([x0, bot(x0), z0], [x1, bot(x1), z1], [x1, top(x1), z1], WHITE, [0, 0, 0], 1, { unlit: true });
      flagCloth.flatTri([x0, bot(x0), z0], [x1, top(x1), z1], [x0, top(x0), z0], WHITE, [0, 0, 0], 1, { unlit: true });
    }
    const stand = new Builder(sp, sc), standRing = new Builder(sp, sc), NS = 24;
    stand.box(-0.11, 0.11, 0, 0.03, -0.11, 0.11, [0.5, 0.52, 0.58], 2);
    stand.box(-0.05, 0.05, 0.03, 0.06, -0.05, 0.05, [0.35, 0.36, 0.42]);
    for (let i = 0; i < NS; i++) {
      const a = (i / NS) * 2 * Math.PI, b = ((i + 1) / NS) * 2 * Math.PI, P = (r, th) => [r * Math.cos(th), 0.034, r * Math.sin(th)];
      standRing.flatTri(P(0.075, a), P(0.1, a), P(0.1, b), WHITE, [0, 0, 0], 1, { unlit: true });
      standRing.flatTri(P(0.075, a), P(0.1, b), P(0.075, b), WHITE, [0, 0, 0], 1, { unlit: true });
      const Q = (r, th, y) => [r * Math.cos(th), y, r * Math.sin(th)];
      standRing.flatTri(Q(0.2, a, 0.006), Q(0.24, a, 0.006), Q(0.24, b, 0.006), WHITE, [0, 0, 0], 1, { unlit: true });
      standRing.flatTri(Q(0.2, a, 0.006), Q(0.24, b, 0.006), Q(0.2, b, 0.006), WHITE, [0, 0, 0], 1, { unlit: true });
    }
    const beacon = new Builder(sp, sc);
    beacon.box(-0.01, 0.01, 0.62, 2.2, -0.01, 0.01, WHITE, 6, { unlit: true });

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

    // props: one mesh per distinct shape (plus a glow mesh for landmarks);
    // footprint outlines for the minimap (a dot for barrels and slim landmarks)
    const propMesh = new Map();
    for (const P of this.L.props) {
      const k = `${P.kind}:${P.dims.join(',')}:${P.variant || ''}`;
      if (!propMesh.has(k)) propMesh.set(k, buildProp(sp, sc, P));
      ({ mesh: P.mesh, glow: P.glow } = propMesh.get(k));
      P.mat = MAT[P.kind];
      P.glowRGB = markRGB(P);
      if (P.kind === 'spire' || P.kind === 'lamp' || P.kind === 'obelisk') P.dot = `rgb(${P.glowRGB.map((x) => Math.round(x * 255)).join(',')})`;
      const [w, , d] = P.dims;
      P.outline = P.kind === 'barrel' || P.dot ? [pos(P.M)] : [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => pos(mul(P.M, sp.transl([(a * w * sc) / 2, 0, (b * d * sc) / 2]))));
    }

    // decor (the showcase's floor stripes and discs): baked in world
    // coordinates, one glowing mesh per colour; stripes also as minimap polylines
    const decor = new Map();
    for (const D of this.L.decor || []) {
      const key = D.rgb.join(','), b = decor.get(key)?.b || new Builder(sp);
      if (!decor.has(key)) decor.set(key, { b, rgb: D.rgb.map((x) => x * 0.75) });
      const P = (x, z) => sp.apply(D.M, sp.fermi(x, 0.007 * sc, z));
      const quad = (a, b2, c, d2) => { for (const q of [a, b2, c, a, c, d2]) b.push(q, WHITE, 1); };
      if (D.kind === 'stripe') {
        const n = Math.max(1, Math.ceil(D.len / (0.15 * sc))), w = D.w / 2;
        D.pts = [];
        for (let i = 0; i < n; i++) {
          const x0 = (D.len * i) / n, x1 = (D.len * (i + 1)) / n;
          quad(P(x0, -w), P(x1, -w), P(x1, w), P(x0, w));
        }
        for (let i = 0; i <= 8; i++) D.pts.push(P((D.len * i) / 8, 0));
      } else {
        const N = 18;
        for (let i = 0; i < N; i++) {
          const a = (i / N) * 2 * Math.PI, c = ((i + 1) / N) * 2 * Math.PI, Q = (r, t) => P(r * Math.cos(t), r * Math.sin(t));
          quad(Q(D.r * 0.72, a), Q(D.r, a), Q(D.r, c), Q(D.r * 0.72, c));
        }
      }
    }

    return {
      tile: tile.mesh(), walls, pillar: pillar.mesh(), tower: tower.mesh(), towerGlow: towerGlow.mesh(),
      avatar: avatar.mesh(), avatarCrouch: avatarCrouch.mesh(), band: band.mesh(), bandCrouch: bandCrouch.mesh(), bullet: bullet.mesh(), orb, mega, pad: pad.mesh(),
      flagPole: flagPole.mesh(), flagCloth: flagCloth.mesh(), stand: stand.mesh(), standRing: standRing.mesh(), beacon: beacon.mesh(),
      jacket: jacket.mesh(), ammo: ammo.mesh(), ammoGlow: ammoGlow.mesh(), base: base.mesh(),
      arch: arch.mesh(), rim: rim.mesh(), opening: opening.mesh(),
      towers: T.tiles.filter((t) => t.tower).map((t) => t.M),
      decor: [...decor.values()].map(({ b, rgb }) => ({ mesh: b.mesh(), rgb })),
    };
  }

  // tiles, walls, pillars, towers (call after beginPass)
  drawStatic() {
    const { T, W, meshes } = this;
    const cull = W.K <= 0 ? 1 : 0;
    for (const t of T.tiles) {
      t.dopt ||= opts({ lines: 1, cull: cull && T.r, mat: 'floor', ao: { wall: t.wallMask, tower: t.tower } });
      draw(meshes.tile, t.M, W.palette[t.color], t.dopt);
      if (t.wallMask) draw(meshes.walls.get(t.wallMask), t.M, WHITE, (t.wopt ||= opts({ cull: cull && T.r, mat: 'stone' })));
    }
    if (T.pillars) for (const c of T.corners) draw(meshes.pillar, c, WHITE, cull ? O_METAL1 : O_METAL0);
    for (const d of meshes.decor) draw(d.mesh, IDENT, d.rgb, O_GLOW);
    for (const m of meshes.towers) draw(meshes.tower, m, WHITE, cull ? O_METAL2 : O_METAL0);
    for (const m of meshes.towers) draw(meshes.towerGlow, m, this.accent, cull ? O_GLOW2 : O_GLOW0C);
    const g = 0.75 + 0.25 * Math.sin(performance.now() / 160);
    tintA[0] = 1; tintA[1] = 0.55 * g + 0.3; tintA[2] = 0.2 * g;
    for (const p of this.L.pads) draw(meshes.pad, p.M, tintA, cull ? O_GLOW1C : O_GLOW0C);
    this.drawProps();
    this.drawPortals();
  }

  // Crates, walls, platforms, ramps, bridges and live barrels. A barrel that
  // has just respawned rises out of the floor (P.popAt, performance.now ms).
  drawProps(now = performance.now()) {
    const sp = this.sp, sc = this.W.scale;
    for (const P of this.L.props) {
      if (P.dead) continue;
      let M = P.M;
      if (P.popAt) {
        const e = Math.min(1, (now - P.popAt) / 350);
        if (e >= 1) P.popAt = 0;
        else M = mulInto(F, M, sp.transInto(T, 1, -((1 - e) ** 2) * BARREL.h * sc));
      }
      draw(P.mesh, M, WHITE, (P.dopt ||= opts({ cull: P.rad + 0.1 * sc, mat: P.mat })));
      if (P.glow) draw(P.glow, M, P.glowRGB, (P.gopt ||= opts({ cull: P.rad + 0.1 * sc, glow: 1 })));
    }
  }

  // Arches always; a flat glowing film over the opening only where no real
  // see-through view is drawn (inside portal views, and the long way round).
  drawPortals() {
    const { meshes } = this, cull = this.W.K <= 0 ? 1 : 0, film = R.clip || R.sign < 0;
    for (const p of this.L.portals) {
      draw(meshes.arch, p.P, WHITE, cull ? O_STONE1 : O_STONE0);
      draw(meshes.rim, p.P, p.glow, cull ? O_GLOW1C : O_GLOW0C);
      if (film && p !== R.skip) draw(meshes.opening, p.P, p.film, cull ? O_GLOW1C : O_GLOW0C);
    }
  }

  // Bobbing, spinning items at the sites flagged available. gun(v, key) gives
  // a weapon's item model {body, glow, rgb} (weapons.js owns the gun shapes).
  drawPickups(avail, t, gun) {
    if (!avail) return;
    const { sp, W, meshes: m } = this, sc = W.scale;
    const o = (this.pickOpts ||= { c: opts({ cull: 0.3 * sc }), g: opts({ glow: 1, cull: 0.3 * sc }), m: opts({ cull: 0.3 * sc, mat: 'metal' }) });
    for (const s of this.L.pickups) {
      if (!avail[s.id]) continue;
      const it = ITEMS[s.kind], g = 0.85 + 0.15 * Math.sin(t * 5 + s.id), rgb = itemRGB(s.kind);
      draw(m.base, s.M, scaled(tintA, rgb, g, 0.8), o.g);
      const h = ((it.type === 'weapon' ? 0.17 : 0.2) + 0.03 * Math.sin(t * 2.4 + s.id)) * sc;
      mulInto(F, mulInto(F, s.M, sp.transInto(T, 1, h)), sp.rotInto(T, 0, 2, t * 1.6 + s.id));
      if (it.type === 'health') {
        tintB[0] = g; tintB[1] = s.kind === 'mh' ? g : 1; tintB[2] = s.kind === 'mh' ? 1 : g;
        draw(s.kind === 'mh' ? m.mega : m.orb, mulInto(G, F, sp.rotInto(T, 1, 2, 0.35)), tintB, o.g);
      } else if (it.type === 'armor') draw(m.jacket, F, scaled(tintB, rgb, 0.9 + 0.2 * g), o.c);
      else if (it.type === 'ammo') { draw(m.ammo, F, WHITE, o.m); draw(m.ammoGlow, F, scaled(tintB, rgb, g), o.g); }
      else {
        const gm = gun(this, it.wep);
        mulInto(G, F, sp.transInto(T, 2, gm.mid));
        draw(gm.body, G, WHITE, o.c);
        tintB[0] = tintB[1] = tintB[2] = g;
        draw(gm.glow, G, tintB, o.g);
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

// ---------------------------------------------------------------- prop meshes
//
// Modelled in the prop's local flat coordinates (player units) and mapped
// through Fermi coordinates by Builder, exactly as geom.js tests them, so a
// deck drawn at height h is the surface you stand on. opts.mat is a material
// hint for the shader (ignored where there is no material system).

const MAT = { box: 'crate', wall: 'metal', platform: 'concrete', ramp: 'concrete', bridge: 'metal', barrel: 'hazard', spire: 'metal', lamp: 'metal', obelisk: 'stone', beam: 'stone' };
// a landmark's glow colour: its ring, avenue or the triangle's
const markRGB = (P) => (P.kind === 'spire' ? GARDEN.rings[+P.variant.slice(1)].rgb : P.kind === 'lamp' ? GARDEN.avenues.rgb[+P.variant.slice(1)] : GARDEN.tri.rgb);
const WOOD = [0.66, 0.47, 0.27], WOOD_D = [0.42, 0.28, 0.15], STEEL = [0.56, 0.6, 0.66], STEEL_D = [0.32, 0.34, 0.4];
const CONC = [0.72, 0.7, 0.66], CONC_D = [0.5, 0.48, 0.45], HAZ = [1, 0.78, 0.15], RED = [0.78, 0.13, 0.1];

// subdivisions so long faces follow the curvature
const subdiv = (sc, len) => Math.max(1, Math.min(6, Math.ceil(len * sc * 3)));

// a crate: lighter body with darker framing along every edge
function crate(b, sc, x0, x1, y0, y1, z0, z1) {
  const n = subdiv(sc, Math.max(x1 - x0, z1 - z0)), t = Math.min(0.025, (x1 - x0) / 8), o = 0.004;
  b.box(x0, x1, y0, y1, z0, z1, WOOD, n);
  for (const x of [x0 - o, x1 - t + o]) for (const z of [z0 - o, z1 - t + o]) b.box(x, x + t, y0, y1, z, z + t, WOOD_D);
  for (const y of [y0, y1 - t + o]) {
    for (const z of [z0 - o, z1 - t + o]) b.box(x0 - o, x1 + o, y, y + t, z, z + t, WOOD_D, n);
    for (const x of [x0 - o, x1 - t + o]) b.box(x, x + t, y, y + t, z0 - o, z1 + o, WOOD_D, n);
  }
  // a diagonal brace on the two big faces
  for (const z of [z0 - o * 0.5, z1 + o * 0.5]) {
    const c = [(x0 + x1) / 2, (y0 + y1) / 2, z], dx = (x1 - x0) / 2 - t, dy = (y1 - y0) / 2 - t, w = t * 0.7;
    b.flatTri([c[0] - dx, c[1] - dy + w, z], [c[0] - dx, c[1] - dy - w * 0.2, z], [c[0] + dx, c[1] + dy - w, z], WOOD_D, [c[0], c[1], (z0 + z1) / 2]);
    b.flatTri([c[0] - dx, c[1] - dy + w, z], [c[0] + dx, c[1] + dy - w, z], [c[0] + dx, c[1] + dy + w * 0.2, z], WOOD_D, [c[0], c[1], (z0 + z1) / 2]);
  }
}

// {mesh, glow}: glow (unlit, tinted per prop) only for the showcase's landmarks
function buildProp(sp, sc, P) {
  const b = new Builder(sp, sc), g = new Builder(sp, sc), [w, h, d] = P.dims, x = w / 2, z = d / 2, U = { unlit: true };
  switch (P.kind) {
    case 'spire': // plinth, slim shaft with a glowing collar, glowing crown and finial
      b.box(-0.1, 0.1, 0, 0.08, -0.1, 0.1, [0.5, 0.48, 0.56], 2);
      b.box(-0.052, 0.052, 0.08, h - 0.15, -0.052, 0.052, [0.84, 0.86, 0.92], 6);
      g.box(-0.058, 0.058, 0.55, 0.58, -0.058, 0.058, WHITE, 1, U);
      g.box(-0.075, 0.075, h - 0.15, h - 0.04, -0.075, 0.075, WHITE, 2, U);
      g.box(-0.018, 0.018, h - 0.04, h, -0.018, 0.018, WHITE, 1, U);
      return { mesh: b.mesh(), glow: g.mesh() };
    case 'lamp': // a dark post and a glowing lantern
      b.box(-0.032, 0.032, 0, 0.05, -0.032, 0.032, [0.22, 0.24, 0.27]);
      b.box(-0.013, 0.013, 0.05, h - 0.08, -0.013, 0.013, [0.25, 0.27, 0.3], 3);
      b.box(-0.046, 0.046, h - 0.02, h, -0.046, 0.046, [0.22, 0.24, 0.27]);
      g.box(-0.038, 0.038, h - 0.08, h - 0.02, -0.038, 0.038, WHITE, 1, U);
      return { mesh: b.mesh(), glow: g.mesh() };
    case 'obelisk': // tapering stone with a glowing cap
      b.box(-x, x, 0, 0.6, -z, z, [0.8, 0.76, 0.7], 3);
      b.box(-x * 0.78, x * 0.78, 0.6, h - 0.1, -z * 0.78, z * 0.78, [0.8, 0.76, 0.7], 2);
      g.box(-x * 0.6, x * 0.6, h - 0.1, h, -z * 0.6, z * 0.6, WHITE, 1, U);
      return { mesh: b.mesh(), glow: g.mesh() };
    case 'beam': { // a stone lintel along the side's geodesic, a glowing seam underneath
      const n = Math.max(2, Math.ceil(w * 6)), a = P.parts[0];
      b.box(-x, x, a.y0, a.ya, -z, z, [0.78, 0.74, 0.68], n);
      g.box(-x, x, a.y0 - 0.008, a.y0, -0.02, 0.02, WHITE, n, U);
      return { mesh: b.mesh(), glow: g.mesh() };
    }
    case 'box':
      for (const a of P.parts) crate(b, sc, a.x0, a.x1, a.y0, a.ya, a.z0, a.z1);
      break;
    case 'wall': {
      const n = subdiv(sc, w);
      b.box(-x, x, 0, h - 0.03, -z, z, STEEL, n);
      b.box(-x - 0.006, x + 0.006, h - 0.03, h, -z - 0.006, z + 0.006, STEEL_D, n); // cap
      for (let i = 1; i < 6; i++) { const px = -x + (2 * x * i) / 6; b.box(px - 0.008, px + 0.008, 0, h - 0.03, -z - 0.004, z + 0.004, STEEL_D); } // ribs
      b.box(-x - 0.004, x + 0.004, 0.02, 0.05, -z - 0.005, z + 0.005, HAZ, n); // kick stripe
      break;
    }
    case 'platform':
    case 'bridge': {
      const deck = 0.06, n = subdiv(sc, Math.max(w, d));
      b.box(-x, x, h - deck, h, -z, z, P.kind === 'bridge' ? STEEL : CONC, n);
      // hazard trim round the deck edge
      if (P.kind === 'platform')
        for (const s of [-1, 1]) {
          const lo = (v) => Math.min(s * v - s * 0.02, s * v + s * 0.004), hi = (v) => Math.max(s * v - s * 0.02, s * v + s * 0.004);
          b.box(-x - 0.004, x + 0.004, h - 0.012, h + 0.003, lo(z), hi(z), HAZ, n);
          b.box(lo(x), hi(x), h - 0.012, h + 0.003, -z - 0.004, z + 0.004, HAZ, n);
        }
      if (P.kind === 'platform') for (const a of P.parts.slice(1)) b.box(a.x0, a.x1, 0, a.ya, a.z0, a.z1, CONC_D, 2);
      else {
        // side rails: posts and a top bar (visual only: you can fall off)
        const posts = Math.max(2, Math.round(w / 0.22));
        for (const s of [-1, 1]) {
          for (let i = 0; i <= posts; i++) { const px = -x + (2 * x * i) / posts; b.box(px - 0.008, px + 0.008, h, h + 0.12, s * (z - 0.016), s * (z - 0.002), STEEL_D); }
          b.box(-x, x, h + 0.11, h + 0.13, s * (z - 0.02), s * z, HAZ, n);
          b.box(-x, x, h - deck - 0.03, h - deck, s * (z - 0.03), s * z, STEEL_D, n); // girder
        }
      }
      break;
    }
    case 'ramp': {
      // wedge rising to h at z = -d/2, with grip ridges across the slope
      const n = subdiv(sc, d), c = [0, h / 3, -z / 3], y = (zz) => (h * (z - zz)) / d;
      const A = [-x, 0, z], B = [x, 0, z], C = [x, h, -z], D = [-x, h, -z], E = [-x, 0, -z], Fp = [x, 0, -z];
      b.flatTri(A, B, C, CONC, c, n); b.flatTri(A, C, D, CONC, c, n);   // slope
      b.flatTri(E, Fp, C, CONC_D, c, n); b.flatTri(E, C, D, CONC_D, c, n); // back
      b.flatTri(A, E, D, CONC_D, c, n); b.flatTri(B, Fp, C, CONC_D, c, n); // sides
      for (let zz = z - 0.08; zz > -z + 0.04; zz -= 0.08) {
        const q = (zx, dy) => [zx[0], y(zx[1]) + dy, zx[1]];
        b.flatTri(q([-x + 0.02, zz], 0.008), q([x - 0.02, zz], 0.008), q([x - 0.02, zz - 0.02], 0.008), STEEL_D, [0, -1, 0], subdiv(sc, w));
        b.flatTri(q([-x + 0.02, zz], 0.008), q([x - 0.02, zz - 0.02], 0.008), q([-x + 0.02, zz - 0.02], 0.008), STEEL_D, [0, -1, 0], subdiv(sc, w));
      }
      for (const s of [-1, 1]) b.flatTri([s * x * 1.01, 0.004, z], [s * x * 1.01, h + 0.004, -z], [s * x * 1.01, h - 0.02, -z], HAZ, [0, 0, 0]);
      break;
    }
    case 'barrel': {
      const N = 14, r = x, ring = (t, yy, rr = r) => [rr * Math.cos(t), yy, rr * Math.sin(t)];
      const bands = [[0, 0.03, RED], [0.03, 0.09, RED], [0.09, 0.14, null], [0.14, h - 0.02, RED], [h - 0.02, h, [0.5, 0.08, 0.06]]];
      for (let i = 0; i < N; i++) {
        const a = (i / N) * 2 * Math.PI, bb = ((i + 1) / N) * 2 * Math.PI;
        for (const [y0, y1, col0] of bands) {
          const col = col0 || (i % 2 ? HAZ : [0.12, 0.1, 0.08]), rr = y1 <= 0.03 || y0 >= h - 0.02 ? r * 1.04 : r;
          b.flatTri(ring(a, y0, rr), ring(bb, y0, rr), ring(bb, y1, rr), col, [0, (y0 + y1) / 2, 0]);
          b.flatTri(ring(a, y0, rr), ring(bb, y1, rr), ring(a, y1, rr), col, [0, (y0 + y1) / 2, 0]);
        }
        b.flatTri([0, h, 0], ring(a, h), ring(bb, h), [0.55, 0.1, 0.08], [0, 0, 0]);
      }
      b.box(-0.012, 0.012, h, h + 0.012, r * 0.4, r * 0.65, STEEL_D); // filler cap
      break;
    }
  }
  return { mesh: b.mesh(), glow: null };
}

// an item's signature colour (base glow, armour tint, minimap)
const WEP_RGB = { mg: [1, 0.78, 0.3], sg: [1, 0.45, 0.25], rl: [1, 0.3, 0.2], lg: [0.55, 0.75, 1], rg: [0.35, 0.95, 1] };
const rgbCache = new Map();
export const itemRGB = (kind) => rgbCache.get(kind) || (rgbCache.set(kind, rgbOf(kind)), rgbCache.get(kind));
function rgbOf(kind) {
  const it = ITEMS[kind];
  if (kind === 'mh') return [0.35, 0.55, 1];
  if (kind === 'ra') return [1, 0.25, 0.18];
  if (kind === 'ya') return [1, 0.82, 0.2];
  if (it?.type === 'health') return [0.36, 1, 0.54];
  return WEP_RGB[it?.wep] || WHITE;
}

const cache = new Map();
export const builtWorlds = () => cache.values();
export function getWorld(key) {
  if (!cache.has(key)) cache.set(key, new WorldView(key));
  return cache.get(key);
}
