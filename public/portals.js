// Portals between worlds. A portal frame P has its opening in the plane
// local z = 0 (x ∈ ±PORTAL.w, y ∈ [0, PORTAL.h], player units). Walking
// through glues the source frame onto the destination frame (offsets scaled by
// the ratio of world scales, so player units are preserved): you come out on
// the far side of the destination portal, and looking through a portal shows
// what lies on the far side of its partner. The geometry (crossing, carrying,
// hitscan continuation) is in portalgeo.js, shared with the server.

import { ORIGIN, mulInto, posInto, transfer, fmtK } from './geom.js';
import { setWorldLookup, destOf, hop, bulletHop, blocked } from './portalgeo.js';
import { PORTAL } from './shared.js';
import { gl, beginPass, draw, opts, R } from './render.js';
import { drawSky } from './sky.js';
import { getWorld } from './world.js';

const WHITE = [1, 1, 1];
const css = (c) => `rgb(${c.map((x) => Math.round(x * 255)).join(',')})`;

setWorldLookup(getWorld);
export { destOf, hop, bulletHop, blocked };

const SAMPLES = [[-1, 0], [1, 0], [-1, 1], [1, 1], [0, 0.5]];
const SIGNS2 = [1, -1], SIGNS1 = [1];
const PV = new Float64Array(16), Qm = new Float64Array(16), pq = [0, 0, 0, 0], pf = [0, 0, 0, 0], O_FILM = opts({ glow: 1 });
// is any sample point of portal frame PV's opening in front of the camera?
function inFront(sp, sc, PV) {
  for (const [x, y] of SAMPLES) if (sp.applyInto(pq, PV, sp.fermiInto(pf, x * PORTAL.w * sc, y * PORTAL.h * sc, 0))[2] < 0.1 * sc) return true;
  return false;
}

// After the current world is drawn: for each portal in view, stencil its
// opening, paint the destination's sky into it at far depth, draw the
// destination world inside it (clipped to the far side of the partner
// portal), then put the opening's own depth back. No recursion.
// C is the camera frame, V = inv(C); renderWorld(v, V, sign, clip) draws a world.
export function renderPortals(v, C, V, renderWorld) {
  const sp = v.sp, sc = v.W.scale, m = v.meshes;
  for (const p of v.L.portals) {
    mulInto(PV, V, p.P);
    if (!inFront(sp, sc, PV)) continue;
    if (sp.dist(posInto(pq, PV), ORIGIN) > v.W.cull) {
      beginPass(v, V, 1);
      draw(m.opening, p.P, p.film, O_FILM);
      continue;
    }
    const [dv, dp] = destOf(p);

    gl.enable(gl.STENCIL_TEST);
    gl.stencilFunc(gl.ALWAYS, 1, 0xff);
    gl.stencilOp(gl.KEEP, gl.KEEP, gl.REPLACE);
    gl.colorMask(false, false, false, false);
    gl.depthMask(false);
    beginPass(v, V, 1);
    draw(m.opening, p.P, WHITE);

    gl.stencilFunc(gl.EQUAL, 1, 0xff);
    gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);
    gl.colorMask(true, true, true, true);
    gl.depthMask(true);
    const C2 = transfer(sp, p.Pinv, dv.sp, dp.P, C, dv.W.scale / sc), V2 = dv.sp.inv(C2);
    drawSky(dv, C2, V2);

    // row 2 of (partner frame)⁻¹·camera' is the partner's local z in camera
    // coords; keep the side opposite the camera
    const Q = mulInto(Qm, dp.Pinv, C2), s = Q[14] > 0 ? -1 : 1;
    const clip = [Q[2] * s, Q[6] * s, Q[10] * s, Q[14] * s];
    R.skip = dp;
    for (const sign of dv.W.K > 0 ? SIGNS2 : SIGNS1) renderWorld(dv, V2, sign, clip);
    R.skip = null;

    gl.colorMask(false, false, false, false);
    gl.depthFunc(gl.ALWAYS);
    beginPass(v, V, 1);
    draw(m.opening, p.P, WHITE);
    gl.depthFunc(gl.LESS);
    gl.colorMask(true, true, true, true);
    gl.clear(gl.STENCIL_BUFFER_BIT);
    gl.disable(gl.STENCIL_TEST);
  }
}

export const portalTitle = (W) => `${W.name.toUpperCase()} · K = ${fmtK(W)}`;

// Floating "→ Deep Hyperbolic  K −4" above each arch.
export function portalTags(v, V, tag) {
  const sp = v.sp, sc = v.W.scale;
  for (const p of v.L.portals) {
    const q = sp.applyInto(pq, mulInto(PV, V, p.P), sp.fermiInto(pf, 0, (PORTAL.h + 0.2) * sc, 0));
    if (sp.dist(q, ORIGIN) > Math.min(v.W.cull * 0.8, 5 * sc)) continue;
    const W = getWorld(p.dest).W;
    tag(q, (p.tagText ||= `→ ${W.name}  K ${fmtK(W)}`), (p.tagCss ||= css(p.glow)));
  }
}

// Short coloured segments on the minimap; toS maps a world point to map px.
export function minimapPortals(ctx, v, toS) {
  const sp = v.sp, sc = v.W.scale;
  ctx.lineWidth = 3;
  for (const p of v.L.portals) {
    ctx.strokeStyle = css(p.glow);
    ctx.beginPath();
    let prev = null;
    for (let i = -2; i <= 2; i++) {
      const s = toS(sp.apply(p.P, sp.fermi((i / 2) * PORTAL.w * sc, 0, 0)));
      if (s && prev) { ctx.moveTo(prev[0], prev[1]); ctx.lineTo(s[0], s[1]); }
      prev = s;
    }
    ctx.stroke();
  }
}

// Screen flash tinted with the new world's sky, and its name fading out.
export function announce(v) {
  const f = document.getElementById('pflash'), t = document.getElementById('ptitle');
  f.style.transition = t.style.transition = 'none';
  f.style.background = css(v.W.sky);
  f.style.opacity = 0.8;
  t.textContent = portalTitle(v.W);
  t.style.opacity = 1;
  void f.offsetWidth;
  f.style.transition = 'opacity 0.5s';
  t.style.transition = 'opacity 1.6s ease-in 1s';
  f.style.opacity = 0;
  t.style.opacity = 0;
}
