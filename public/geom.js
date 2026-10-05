// Constant-curvature 3-space math, shared by client and server.
//
// Points are 4-vectors (x, y, z, w). y is "up"; the floor is the totally
// geodesic plane y = 0. Isometries are 4x4 matrices, column-major (GL order).
//   K = -1  hyperbolic: hyperboloid model,  w² - x² - y² - z² = 1
//   K =  0  euclidean:  homogeneous coords, w = 1
//   K = +1  spherical:  unit 3-sphere,      x² + y² + z² + w² = 1

export const WORLDS = {
  // the showcase: {7,3}, the Circle Limit tiling, with landmarks (garden.js)
  // instead of random towers and corner pillars (its corners are 0.57 apart)
  H7: {
    key: 'H7', name: 'Heptagon Gardens', K: -1, p: 7, q: 3, arenaR: 4.1, scale: 1,
    fog: 0.2, depthMax: 12, cull: 7.5, aggro: 6, mapR: 4.2,
    sky: [0.12, 0.24, 0.22],
    zenith: [0.02, 0.06, 0.08], ground: [0.05, 0.1, 0.08],
    palette: [[0.35, 0.8, 0.62], [0.88, 0.4, 0.34], [0.95, 0.68, 0.32], [0.92, 0.86, 0.5], [0.34, 0.66, 0.8], [0.45, 0.5, 0.88], [0.7, 0.48, 0.85]],
    garden: true, towers: false, pillars: false, rainbow: true,
    blurb: 'Heptagons, three to a corner: Escher\'s Circle Limit you can walk in. Rings of towers that multiply, avenues that never meet, a triangle whose angles don\'t add up.',
  },
  H: {
    key: 'H', name: 'Hyperbolic', K: -1, p: 5, q: 4, arenaR: 4.6, scale: 1,
    fog: 0.26, depthMax: 12, cull: 7.5, aggro: 6, mapR: 4.2,
    sky: [0.13, 0.08, 0.2],
    zenith: [0.04, 0.02, 0.09], ground: [0.08, 0.05, 0.12],
    palette: [[0.62, 0.42, 0.85], [0.95, 0.6, 0.38], [0.36, 0.66, 0.86], [0.9, 0.82, 0.45]],
    blurb: 'Pentagons, four to a corner. Space opens up exponentially fast — there is always more room behind you.',
  },
  H4: {
    key: 'H4', name: 'Deep Hyperbolic', K: -1, p: 8, q: 4, arenaR: 5.6, scale: 2,
    fog: 0.2, depthMax: 14, cull: 9, aggro: 7, mapR: 6,
    sky: [0.05, 0.1, 0.16],
    zenith: [0.01, 0.03, 0.06], ground: [0.03, 0.06, 0.09],
    palette: [[0.3, 0.75, 0.75], [0.9, 0.4, 0.55], [0.95, 0.8, 0.4], [0.45, 0.5, 0.9]],
    blurb: 'Four times the curvature. Octagons, four to a corner. A few steps and the whole arena is a speck on the horizon; its rim is hundreds of steps around.',
  },
  E: {
    key: 'E', name: 'Euclidean', K: 0, p: 4, q: 4, inr: 0.6, arenaR: 7.2, scale: 1,
    fog: 0.07, depthMax: 40, cull: 30, aggro: 12, mapR: 9,
    sky: [0.55, 0.74, 0.92],
    zenith: [0.25, 0.45, 0.8], ground: [0.5, 0.55, 0.5],
    palette: [[0.86, 0.86, 0.8], [0.45, 0.62, 0.42], [0.8, 0.55, 0.4], [0.5, 0.6, 0.8]],
    blurb: 'Ordinary flat space, for calibration. Squares, four to a corner.',
  },
  S: {
    key: 'S', name: 'Spherical', K: 1, p: 5, q: 3, arenaR: Infinity, scale: 0.5,
    fog: 0.06, depthMax: 2 * Math.PI, cull: Infinity, aggro: Infinity, mapR: Math.PI,
    sky: [0.98, 0.8, 0.42],
    zenith: [0.95, 0.55, 0.3], ground: [0.7, 0.5, 0.3],
    palette: [[0.95, 0.55, 0.3], [0.4, 0.55, 0.85], [0.95, 0.9, 0.6], [0.5, 0.78, 0.55]],
    blurb: 'A finite universe. The floor is a dodecahedron. Look far enough and you see the back of your own head. Bullets come back.',
  },
  S1: {
    key: 'S1', name: 'Tiny Planet', K: 1, p: 4, q: 3, arenaR: Infinity, scale: 1,
    fog: 0.04, depthMax: 2 * Math.PI, cull: Infinity, aggro: Infinity, mapR: Math.PI,
    sky: [0.75, 0.9, 0.85],
    zenith: [0.45, 0.7, 0.85], ground: [0.5, 0.65, 0.6],
    palette: [[0.95, 0.5, 0.4], [0.4, 0.6, 0.9], [0.95, 0.85, 0.45], [0.5, 0.8, 0.5]],
    blurb: 'Four times the spherical curvature. The whole universe is a cube six steps around. Everyone is always in view, usually twice.',
  },
};

// curvature as the player feels it: lengths in player units are curvature units / scale
export const effK = (w) => w.K * w.scale * w.scale;
export const fmtK = (w) => {
  const k = effK(w);
  const s = k === 0 ? '0' : Math.abs(k) === 0.25 ? '¼' : String(Math.abs(k));
  return (k > 0 ? '+' : k < 0 ? '−' : '') + s;
};

export const ORIGIN = [0, 0, 0, 1];

export function ident() {
  const m = new Float64Array(16);
  m[0] = m[5] = m[10] = m[15] = 1;
  return m;
}
export function identInto(m) {
  m.fill(0);
  m[0] = m[5] = m[10] = m[15] = 1;
  return m;
}

export const mul = (A, B) => mulInto(new Float64Array(16), A, B);

// In-place variants for per-frame code (mul/pos/apply/inv allocate; these
// write into o). o may be either argument.
const tmpA = new Float64Array(16);
export function mulInto(o, A, B) {
  if (o === A) { tmpA.set(A); A = tmpA; }
  for (let c = 0; c < 4; c++) {
    const b0 = B[c * 4], b1 = B[c * 4 + 1], b2 = B[c * 4 + 2], b3 = B[c * 4 + 3];
    for (let r = 0; r < 4; r++) o[c * 4 + r] = 0 + A[r] * b0 + A[4 + r] * b1 + A[8 + r] * b2 + A[12 + r] * b3; // 0 +: same rounding as before
  }
  return o;
}

export const pos = (M) => [M[12], M[13], M[14], M[15]];
export function posInto(o, M) { o[0] = M[12]; o[1] = M[13]; o[2] = M[14]; o[3] = M[15]; return o; }

// Scratch pools: tmpM()/tmpV() hand out the next of 64 rotating matrices /
// 4-vectors. Only for values used at once (e.g. a draw() argument), never kept.
const POOL = 64;
const mPool = Array.from({ length: POOL }, () => new Float64Array(16)), vPool = Array.from({ length: POOL }, () => [0, 0, 0, 0]);
let mI = 0, vI = 0;
export const tmpM = () => mPool[(mI = (mI + 1) & (POOL - 1))];
export const tmpV = () => vPool[(vI = (vI + 1) & (POOL - 1))];

export class Space {
  constructor(K) {
    this.K = K;
    this.sig = K < 0 ? -1 : 1; // sign of w² in the bilinear form
  }
  C(d) { return this.K < 0 ? Math.cosh(d) : this.K > 0 ? Math.cos(d) : 1; }
  S(d) { return this.K < 0 ? Math.sinh(d) : this.K > 0 ? Math.sin(d) : d; }

  // translate distance d along axis (0=x, 1=y, 2=z)
  trans(axis, d) { return this.transInto(new Float64Array(16), axis, d); }
  transInto(m, axis, d) {
    identInto(m);
    const c = this.C(d), s = this.S(d);
    m[axis * 4 + axis] = c;
    m[15] = c;
    m[12 + axis] = s;
    m[axis * 4 + 3] = -this.K * s;
    return m;
  }

  // rotate in the plane of axes a,b (a → b for positive t)
  rot(a, b, t) { return this.rotInto(new Float64Array(16), a, b, t); }
  rotInto(m, a, b, t) {
    identInto(m);
    const c = Math.cos(t), s = Math.sin(t);
    m[a * 4 + a] = c; m[a * 4 + b] = s;
    m[b * 4 + a] = -s; m[b * 4 + b] = c;
    return m;
  }

  inv(M) { return this.invInto(new Float64Array(16), M); }
  invInto(o, M) {
    if (o === M) { tmpA.set(M); M = tmpA; }
    if (this.K !== 0) {
      for (let r = 0; r < 4; r++)
        for (let c = 0; c < 4; c++)
          o[c * 4 + r] = M[r * 4 + c] * (r === 3 ? this.sig : 1) * (c === 3 ? this.sig : 1);
      return o;
    }
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) o[c * 4 + r] = M[r * 4 + c];
      o[r * 4 + 3] = 0;
      o[12 + r] = -(M[r * 4] * M[12] + M[r * 4 + 1] * M[13] + M[r * 4 + 2] * M[14]);
    }
    o[15] = 1;
    return o;
  }

  apply(M, p) { return this.applyInto([0, 0, 0, 0], M, p); }
  applyInto(o, M, p) {
    const x = p[0], y = p[1], z = p[2], w = p[3];
    for (let r = 0; r < 4; r++) o[r] = M[r] * x + M[4 + r] * y + M[8 + r] * z + M[12 + r] * w;
    return o;
  }

  norm(p) { return this.normInto([0, 0, 0, 0], p); }
  normInto(o, p) {
    let n;
    if (this.K < 0) n = Math.sqrt(Math.max(1e-12, p[3] * p[3] - p[0] * p[0] - p[1] * p[1] - p[2] * p[2]));
    else if (this.K > 0) n = Math.sqrt(p[0] * p[0] + p[1] * p[1] + p[2] * p[2] + p[3] * p[3]); // not hypot: it allocates
    else n = p[3];
    o[0] = p[0] / n; o[1] = p[1] / n; o[2] = p[2] / n; o[3] = p[3] / n;
    return o;
  }

  dist(a, b) {
    if (this.K < 0) return Math.acosh(Math.max(1, a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]));
    if (this.K > 0) return Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3])));
    const x = a[0] / a[3] - b[0] / b[3], y = a[1] / a[3] - b[1] / b[3], z = a[2] / a[3] - b[2] / b[3];
    return Math.sqrt(x * x + y * y + z * z);
  }

  // signed distance above the floor plane y = 0
  height(p) {
    if (this.K < 0) return Math.asinh(p[1]);
    if (this.K > 0) return Math.asin(Math.max(-1, Math.min(1, p[1])));
    return p[1] / p[3];
  }

  // lift a floor point straight up (along the plane normal) by h
  lift(p, h) {
    const c = this.C(h), s = this.S(h);
    return [p[0] * c, p[1] * c + s, p[2] * c, p[3] * c];
  }

  // Fermi coordinates: walk (x,z) along the floor, then y straight up.
  // Objects modelled in these coords stand upright with "vertical" walls.
  fermi(x, y, z) { return this.fermiInto([0, 0, 0, 0], x, y, z); }
  fermiInto(o, x, y, z) {
    const r = Math.hypot(x, z);
    const k = r < 1e-9 ? 1 : this.S(r) / r;
    const cy = this.C(y), cr = this.C(r);
    o[0] = x * k * cy; o[1] = this.S(y); o[2] = z * k * cy; o[3] = cr * cy;
    return o;
  }

  // translation taking the origin to exp(v), v a tangent vector at the origin
  transl(v) { return this.translInto(new Float64Array(16), v); }
  translInto(m, v) {
    const d = Math.hypot(v[0], v[1], v[2]);
    identInto(m);
    if (d < 1e-12) return m;
    const u0 = v[0] / d, u1 = v[1] / d, u2 = v[2] / d, c = this.C(d), s = this.S(d);
    for (let j = 0; j < 3; j++) {
      const uj = j === 0 ? u0 : j === 1 ? u1 : u2;
      m[j * 4] += (c - 1) * u0 * uj;
      m[j * 4 + 1] += (c - 1) * u1 * uj;
      m[j * 4 + 2] += (c - 1) * u2 * uj;
      m[j * 4 + 3] = -this.K * s * uj;
      m[12 + j] = s * uj;
    }
    m[15] = c;
    return m;
  }

  // inverse of exp: the tangent vector at the origin pointing at q, length = dist
  log(q) { return this.logInto([0, 0, 0], q); }
  logInto(o, q) {
    if (this.K === 0) { o[0] = q[0] / q[3]; o[1] = q[1] / q[3]; o[2] = q[2] / q[3]; return o; }
    const n = Math.hypot(q[0], q[1], q[2]);
    if (n < 1e-12) { o[0] = o[1] = o[2] = 0; return o; }
    const d = this.dist(q, ORIGIN);
    o[0] = (q[0] / n) * d; o[1] = (q[1] / n) * d; o[2] = (q[2] / n) * d;
    return o;
  }

  // foot of the perpendicular from p to the floor
  foot(p) { return this.footInto([0, 0, 0, 0], p); }
  footInto(o, p) { o[0] = p[0]; o[1] = 0; o[2] = p[2]; o[3] = p[3]; return this.normInto(o, o); }

  g(M, i, j) {
    let s = M[i * 4] * M[j * 4] + M[i * 4 + 1] * M[j * 4 + 1] + M[i * 4 + 2] * M[j * 4 + 2];
    return s + this.sig * M[i * 4 + 3] * M[j * 4 + 3];
  }

  // Gram-Schmidt the columns back onto an exact isometry (float drift fix)
  renorm(M) {
    if (this.K === 0) {
      const w = M[15];
      for (let r = 0; r < 4; r++) M[12 + r] /= w;
      for (let i = 0; i < 3; i++) {
        M[i * 4 + 3] = 0;
        for (let j = 0; j < i; j++) {
          const d = M[i * 4] * M[j * 4] + M[i * 4 + 1] * M[j * 4 + 1] + M[i * 4 + 2] * M[j * 4 + 2];
          for (let r = 0; r < 3; r++) M[i * 4 + r] -= d * M[j * 4 + r];
        }
        const n = Math.hypot(M[i * 4], M[i * 4 + 1], M[i * 4 + 2]);
        for (let r = 0; r < 3; r++) M[i * 4 + r] /= n;
      }
      return M;
    }
    const n3 = Math.sqrt(Math.abs(this.g(M, 3, 3)));
    for (let r = 0; r < 4; r++) M[12 + r] /= n3;
    for (let i = 0; i < 3; i++) {
      const d3 = this.g(M, i, 3) * this.sig; // g(c3,c3) = sig
      for (let r = 0; r < 4; r++) M[i * 4 + r] -= d3 * M[12 + r];
      for (let j = 0; j < i; j++) {
        const d = this.g(M, i, j);
        for (let r = 0; r < 4; r++) M[i * 4 + r] -= d * M[j * 4 + r];
      }
      const n = Math.sqrt(Math.max(1e-30, this.g(M, i, i)));
      for (let r = 0; r < 4; r++) M[i * 4 + r] /= n;
    }
    return M;
  }

  // force a matrix to be an isometry of the floor plane (y axis fixed)
  planeFix(M) {
    for (let c = 0; c < 4; c++) if (c !== 1) M[c * 4 + 1] = 0;
    for (let r = 0; r < 4; r++) if (r !== 1) M[4 + r] = 0;
    M[5] = 1;
    return this.renorm(M);
  }
}

// In- and circum-radius of the regular {p,q} tile.
export function tileRadii(world) {
  const { p, q, K } = world;
  if (K === 0) return { h: world.inr, r: world.inr / Math.cos(Math.PI / p) };
  const ch = Math.cos(Math.PI / q) / Math.sin(Math.PI / p);
  const cr = 1 / (Math.tan(Math.PI / p) * Math.tan(Math.PI / q));
  return K < 0
    ? { h: Math.acosh(ch), r: Math.acosh(cr) }
    : { h: Math.acos(ch), r: Math.acos(cr) };
}

// Breadth-first build of the {p,q} floor tiling out to world.arenaR.
// Each tile's frame M is a symmetry of the tiling taking tile 0 to it.
export function buildTiling(world) {
  const sp = new Space(world.K);
  const { p } = world;
  const { h, r } = tileRadii(world);
  // step k: cross edge k (half-turn about its midpoint)
  const steps = [];
  for (let k = 0; k < p; k++)
    steps.push(mul(mul(sp.rot(0, 2, (2 * Math.PI * k) / p), sp.trans(0, 2 * h)), sp.rot(0, 2, Math.PI)));
  const localVerts = [];
  for (let j = 0; j < p; j++) {
    const t = ((j + 0.5) * 2 * Math.PI) / p, s = sp.S(r);
    localVerts.push([s * Math.cos(t), 0, s * Math.sin(t), sp.C(r)]);
  }

  const tiles = [{ M: ident(), nb: new Array(p).fill(-1), depth: 0 }];
  const find = (c) => {
    const tol = 1e-5 * (1 + Math.abs(c[3]));
    for (let j = 0; j < tiles.length; j++) {
      const M = tiles[j].M;
      if (Math.abs(M[12] - c[0]) < tol && Math.abs(M[14] - c[2]) < tol && Math.abs(M[15] - c[3]) < tol) return j;
    }
    return -1;
  };
  for (let i = 0; i < tiles.length && tiles.length < 4000; i++) {
    const t = tiles[i];
    for (let k = 0; k < p; k++) {
      const N = sp.planeFix(mul(t.M, steps[k]));
      const c = pos(N);
      const j = find(c);
      if (j >= 0) t.nb[k] = j;
      else if (sp.dist(c, ORIGIN) <= world.arenaR) {
        tiles.push({ M: N, nb: new Array(p).fill(-1), depth: t.depth + 1 });
        t.nb[k] = tiles.length - 1;
      }
    }
  }

  // greedy colouring (rainbow: each tile starts its search at a different
  // colour, so every palette colour is used, mosaic-like)
  const nc = world.palette.length;
  tiles.forEach((t, i) => {
    const used = new Set(t.nb.filter((j) => j >= 0 && tiles[j].color !== undefined).map((j) => tiles[j].color));
    if (world.rainbow) {
      let c = (i * 3) % nc, k = 0;
      while (used.has(c) && k++ < nc) c = (c + 1) % nc;
      t.color = c;
      return;
    }
    let c = 0;
    while (used.has(c)) c++;
    t.color = c % nc;
  });

  // tall landmarks on a sprinkling of tiles (never the spawn-safe tile 0)
  tiles.forEach((t, i) => { t.tower = world.towers !== false && i > 0 && ((i * 2654435761) % 7 === 3 || (world.key === 'S' && i === 6)); });

  // unique tile corners (pillar sites)
  const corners = [];
  for (const t of tiles) {
    t.cornerIdx = [];
    for (let j = 0; j < p; j++) {
      const V = mul(t.M, mul(sp.rot(0, 2, ((j + 0.5) * 2 * Math.PI) / p), sp.trans(0, r)));
      const c = pos(V);
      let ci = corners.findIndex((o) => sp.dist(pos(o), c) < 1e-4);
      if (ci < 0) { ci = corners.length; corners.push(sp.planeFix(V)); }
      t.cornerIdx.push(ci);
    }
  }

  return { tiles, corners, steps, localVerts, h, r, p, pillars: world.pillars !== false };
}

// Is a floor point inside the arena (i.e. on some tile we built)?
export function tileAt(sp, tiling, pt) {
  // nearest by a score monotonic in distance (no acosh, no allocation; hot in solidAt)
  let best = 0, bd = Infinity;
  const [x, y, z, w] = pt, K = sp.K, ts = tiling.tiles;
  for (let i = 0; i < ts.length; i++) {
    const M = ts[i].M;
    let d;
    if (K < 0) d = M[15] * w - M[12] * x - M[13] * y - M[14] * z;
    else if (K > 0) d = -(M[12] * x + M[13] * y + M[14] * z + M[15] * w);
    else { const a = M[12] / M[15] - x / w, b = M[13] / M[15] - y / w, c = M[14] / M[15] - z / w; d = a * a + b * b + c * c; }
    if (d < bd) { bd = d; best = i; }
  }
  return best;
}

// Can a player whose feet are y above the floor stand here? On a tile, not
// inside a tower or pillar, not walking into the side of a prop.
// (scratch for the collision tests below: they run per movement substep and per label sample)
const wkP = [0, 0, 0, 0], wkS = { g: 0, ceil: Infinity, block: false }, itM = new Float64Array(16), itQ = [0, 0, 0, 0], itP = [0, 0, 0, 0];
const saF = [0, 0, 0, 0], saP = [0, 0, 0, 0], saQ = [0, 0, 0, 0], saL = [0, 0, 0], psQ = [0, 0, 0, 0], psL = [0, 0, 0];
export function walkable(sp, tiling, pt, scale, y = 0) {
  const i = tileAt(sp, tiling, pt);
  const t = tiling.tiles[i];
  if (t.tower && sp.dist(posInto(wkP, t.M), pt) < 0.16 * scale) return false;
  if (tiling.pillars) for (const ci of t.cornerIdx) if (sp.dist(posInto(wkP, tiling.corners[ci]), pt) < 0.07 * scale) return false;
  if (tiling.propBuckets && propSpan(sp, tiling, pt, y, scale, i, wkS).block) return false;
  return insideTile(sp, tiling, t, pt);
}

export function insideArena(sp, tiling, pt) {
  return insideTile(sp, tiling, tiling.tiles[tileAt(sp, tiling, pt)], pt);
}

function insideTile(sp, tiling, t, pt) {
  if (!t.nb.includes(-1)) return true;
  const q = sp.applyInto(itQ, sp.invInto(itM, t.M), pt);
  const d0 = sp.dist(q, ORIGIN);
  for (let k = 0; k < tiling.p; k++)
    if (t.nb[k] < 0 && sp.dist(q, posInto(itP, tiling.steps[k])) < d0) return false;
  return true;
}

// Carry an isometry M from portal A (space spA, frame inverse PAinv) to
// portal B (space spB, frame PB), preserving its offset and orientation
// relative to the portal. Exact on the portal plane, approximate elsewhere.
// k scales the offset (ratio of world scales, so player units are preserved).
const xL = new Float64Array(16), xR = new Float64Array(16), xT = new Float64Array(16), xP = [0, 0, 0, 0], xv = [0, 0, 0];
export function transfer(spA, PAinv, spB, PB, M, k = 1, out = new Float64Array(16)) {
  const local = mulInto(xL, PAinv, M);
  const v = spA.logInto(xv, posInto(xP, local));
  const R = mulInto(xR, spA.invInto(xT, spA.translInto(xT, v)), local);
  v[0] *= k; v[1] *= k; v[2] *= k;
  return spB.renorm(mulInto(out, PB, mulInto(xR, spB.translInto(xT, v), R)));
}

// Is a 3D point inside solid scenery (floor in K<=0, arena wall, tower, pillar)?
export const WALL_H = 0.55, TOWER_H = 1.86, TOWER_R = 0.12, PILLAR_R = 0.045;
export function solidAt(sp, tiling, p, scale) {
  const h = sp.height(p);
  if (h < 0) return sp.K <= 0; // spherical: below the floor is open sky, no scenery
  if (h >= Math.max(TOWER_H * scale, tiling.propTop || 0)) return false; // above all scenery
  const f = sp.footInto(saF, p), ti = tileAt(sp, tiling, f);
  const t = tiling.tiles[ti];
  if (h < WALL_H * scale && !insideTile(sp, tiling, t, f)) return true;
  if (t.tower && h < TOWER_H * scale && sp.dist(posInto(saP, t.M), f) < TOWER_R * scale) return true;
  if (tiling.pillars && h < 0.5 * scale) for (const ci of t.cornerIdx) if (sp.dist(posInto(saP, tiling.corners[ci]), f) < PILLAR_R * scale) return true;
  if (tiling.propBuckets && h < tiling.propTop) {
    for (const P of tiling.propBuckets[ti]) {
      if (P.dead) continue;
      const q = sp.logInto(saL, sp.applyInto(saQ, P.Minv, f)), x = q[0], z = q[2];
      if (Math.hypot(x, z) > P.rad) continue;
      for (const a of P.solid) if (h >= a.y0 && inPart(a, x, z, 0) && h <= topOf(a, z)) return true;
    }
  }
  return false;
}

// ---------------------------------------------------------------- props
//
// Props (crates, walls, platforms, ramps, bridges, barrels; see layout() in
// shared.js) are built from parts modelled in the prop frame's Fermi
// coordinates: x, z along the floor from the frame's origin, y straight up.
// A part is a box {x0, x1, z0, z1, y0, ya, yb} whose top runs linearly from
// ya at z0 to yb at z1 (a ramp when they differ), or an upright cylinder
// {r, cx, cz, y0, ya = yb}. Since the frame is an isometry of the floor, local
// y is the true height above the floor, so a flat top is the equidistant
// surface at that height and "standable height" is just y.
// Movement sees the player as an upright column PROP_R wide and PLAYER_TALL high.
export const STEP_UP = 18 / 165, PLAYER_TALL = 0.32, PROP_R = 0.07; // player units

function inPart(a, x, z, e) {
  if (a.r) return Math.hypot(x - a.cx, z - a.cz) < a.r + e;
  return x > a.x0 - e && x < a.x1 + e && z > a.z0 - e && z < a.z1 + e;
}
const topOf = (a, z) => (a.ya === a.yb ? a.ya : a.ya + (a.yb - a.ya) * Math.max(0, Math.min(1, (z - a.z0) / (a.z1 - a.z0))));

// Compile props for collision: inverse frames, parts in curvature units (solid), a
// bounding radius, and per-tile buckets (every prop that could touch a point
// whose nearest tile centre is that tile's).
export function attachProps(sp, tiling, props, scale) {
  let top = 0;
  for (const P of props) {
    P.Minv = sp.inv(P.M);
    P.solid = P.parts.map((a) => Object.fromEntries(Object.entries(a).map(([k, v]) => [k, v * scale])));
    P.rad = Math.max(...P.solid.map((a) => (a.r ? Math.hypot(a.cx, a.cz) + a.r : Math.max(Math.hypot(a.x0, a.z0), Math.hypot(a.x0, a.z1), Math.hypot(a.x1, a.z0), Math.hypot(a.x1, a.z1)))));
    top = Math.max(top, ...P.solid.map((a) => Math.max(a.ya, a.yb)));
  }
  const reach = tiling.r + (PROP_R + 0.05) * scale;
  tiling.propBuckets = tiling.tiles.map((t) => props.filter((P) => sp.dist(pos(t.M), pos(P.M)) < reach + P.rad));
  tiling.propTop = top + 1e-6;
}

// What the props do to a player whose feet are y above floor point pt:
//   g     the highest standable top at most a step above y (else the floor, 0)
//   ceil  the lowest underside entirely above the head
//   block something between a step above the feet and the head (a wall to walk into)
// out: optional result object to fill (else a new one)
export function propSpan(sp, tiling, pt, y, scale, ti = tileAt(sp, tiling, pt), out = { g: 0, ceil: Infinity, block: false }) {
  out.g = 0; out.ceil = Infinity; out.block = false;
  const list = tiling.propBuckets?.[ti];
  if (!list) return out;
  const e = PROP_R * scale, step = y + STEP_UP * scale, head = y + PLAYER_TALL * scale;
  for (const P of list) {
    if (P.dead) continue;
    const q = sp.logInto(psL, sp.applyInto(psQ, P.Minv, pt)), x = q[0], z = q[2];
    if (Math.hypot(x, z) > P.rad + e) continue;
    for (const a of P.solid) {
      if (!inPart(a, x, z, e)) continue;
      const top = topOf(a, z);
      if (top <= step) { if (top > out.g) out.g = top; }
      else if (a.y0 < head) out.block = true;
      else if (a.y0 < out.ceil) out.ceil = a.y0;
    }
  }
  return out;
}

// The highest standable surface under floor point pt reachable from height
// curY (floor 0, crate and platform tops, a ramp's slope, bridge decks).
export const groundHeight = (sp, tiling, pt, curY, scale) => propSpan(sp, tiling, pt, curY, scale).g;

// The prop of kind `kind` (alive) whose solid is nearest world point p, within tol (curvature units).
export function propNear(sp, tiling, p, tol, kind) {
  const f = sp.foot(p), h = sp.height(p), list = tiling.propBuckets?.[tileAt(sp, tiling, f)] || [];
  let best = null, bd = tol;
  for (const P of list) {
    if (P.dead || (kind && P.kind !== kind)) continue;
    const q = sp.log(sp.apply(P.Minv, f)), x = q[0], z = q[2];
    for (const a of P.solid) {
      const dx = a.r ? Math.max(0, Math.hypot(x - a.cx, z - a.cz) - a.r) : Math.hypot(Math.max(0, a.x0 - x, x - a.x1), Math.max(0, a.z0 - z, z - a.z1));
      const d = Math.hypot(dx, Math.max(0, a.y0 - h, h - topOf(a, z)));
      if (d < bd) { bd = d; best = P; }
    }
  }
  return best;
}
