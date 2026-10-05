// Post-processing: the scene renders into an offscreen target (RGBA16F when
// the GPU can render to it, else RGBA8) with a depth-stencil renderbuffer, so
// the portal stencil pipeline works unchanged. Then a bright pass at half
// resolution, separable blurs at quarter and eighth resolution, and one
// composite onto the canvas: FXAA (or an MSAA resolve), bloom, a soft
// shoulder tonemap and a light vignette.
//
// Emissive draws are scaled by R.boost (render.js, fx.js) so glows sit above
// the threshold while lit scenery stays below it.

import { gl, program } from './render.js';

const VS = `#version 300 es
out vec2 vUv;
void main() {
  vec2 p = vec2(float((gl_VertexID & 1) * 4 - 1), float((gl_VertexID >> 1) * 4 - 1));
  vUv = p * 0.5 + 0.5;
  gl_Position = vec4(p, 0.0, 1.0);
}`;

const HEAD = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uTex;
uniform vec2 uPx;
out vec4 o;
`;

// 4 bilinear taps (a 4×4 box) with a soft-knee threshold on the brightest channel
const BRIGHT = HEAD + `
uniform float uThr;
void main() {
  vec3 c = 0.25 * (texture(uTex, vUv + uPx * vec2(-1, -1)).rgb + texture(uTex, vUv + uPx * vec2(1, -1)).rgb
                 + texture(uTex, vUv + uPx * vec2(-1, 1)).rgb + texture(uTex, vUv + uPx * vec2(1, 1)).rgb);
  c = min(c, vec3(16.0));
  float l = max(c.r, max(c.g, c.b)), knee = 0.35 * uThr;
  float s = clamp(l - uThr + knee, 0.0, 2.0 * knee);
  s = s * s / (4.0 * knee + 1e-5);
  o = vec4(c * max(s, l - uThr) / max(l, 1e-4), 1.0);
}`;

// 9-tap gaussian in 5 linear taps along uPx (which carries the direction)
const BLUR = HEAD + `
void main() {
  vec3 c = texture(uTex, vUv).rgb * 0.227027;
  c += (texture(uTex, vUv + uPx * 1.384615).rgb + texture(uTex, vUv - uPx * 1.384615).rgb) * 0.316216;
  c += (texture(uTex, vUv + uPx * 3.230769).rgb + texture(uTex, vUv - uPx * 3.230769).rgb) * 0.070270;
  o = vec4(c, 1.0);
}`;

const COMPOSITE = HEAD + `
uniform sampler2D uB1, uB2;
uniform float uBloom, uFxaa, uAspect;
float luma(vec3 c) { return dot(min(c, vec3(1.0)), vec3(0.299, 0.587, 0.114)); }
vec3 tap(vec2 uv) { return texture(uTex, uv).rgb; }
vec3 fxaa(vec2 uv) {
  vec3 m = tap(uv), nw = tap(uv + uPx * vec2(-1, 1)), ne = tap(uv + uPx * vec2(1, 1));
  vec3 sw = tap(uv + uPx * vec2(-1, -1)), se = tap(uv + uPx * vec2(1, -1));
  float lm = luma(m), lnw = luma(nw), lne = luma(ne), lsw = luma(sw), lse = luma(se);
  float lo = min(lm, min(min(lnw, lne), min(lsw, lse))), hi = max(lm, max(max(lnw, lne), max(lsw, lse)));
  if (hi - lo < max(0.03, hi * 0.1)) return m;
  vec2 dir = vec2(-((lnw + lne) - (lsw + lse)), (lnw + lsw) - (lne + lse));
  float red = max((lnw + lne + lsw + lse) * 0.03125, 1.0 / 128.0);
  dir = clamp(dir / (min(abs(dir.x), abs(dir.y)) + red), -8.0, 8.0) * uPx;
  vec3 a = 0.5 * (tap(uv - dir / 6.0) + tap(uv + dir / 6.0));
  vec3 b = 0.5 * a + 0.25 * (tap(uv - dir * 0.5) + tap(uv + dir * 0.5));
  float lb = luma(b);
  return lb < lo || lb > hi ? a : b;
}
// linear below 0.8, then a soft shoulder towards 1
vec3 tone(vec3 c) { vec3 k = vec3(0.8); return mix(c, k + 0.2 * (1.0 - exp(-(c - k) / 0.2)), step(k, c)); }
void main() {
  vec3 c = uFxaa > 0.5 ? fxaa(vUv) : tap(vUv);
  c += uBloom * (0.7 * texture(uB1, vUv).rgb + 0.55 * texture(uB2, vUv).rgb);
  c = tone(c);
  vec2 q = (vUv - 0.5) * vec2(uAspect, 1.0);
  c *= 1.0 - 0.22 * smoothstep(0.35, 1.0, length(q));
  o = vec4(c, 1.0);
}`;

let P = null, T = null, half = false;
const S = { w: 0, h: 0, samples: -1 };

function setup() {
  P = {
    bright: program(VS, BRIGHT, ['uTex', 'uPx', 'uThr']),
    blur: program(VS, BLUR, ['uTex', 'uPx']),
    comp: program(VS, COMPOSITE, ['uTex', 'uPx', 'uB1', 'uB2', 'uBloom', 'uFxaa', 'uAspect']),
  };
  half = !!gl.getExtension('EXT_color_buffer_float');
  gl.getExtension('OES_texture_float_linear'); // not needed for half floats, harmless
}

function tex(w, h) {
  const t = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, t);
  if (half) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
  else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return t;
}
function target(w, h) {
  const t = tex(w, h), fb = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
  return { t, fb, w, h };
}

function free() {
  if (!T) return;
  for (const x of Object.values(T)) {
    if (!x?.fb) continue;
    gl.deleteFramebuffer(x.fb);
    if (x.t) gl.deleteTexture(x.t);
    for (const rb of x.rbs || []) gl.deleteRenderbuffer(rb);
  }
  T = null;
}

// (Re)allocate the targets for a w×h canvas; samples > 0 renders the scene
// multisampled and resolves it, 0 renders it single-sampled and uses FXAA.
function alloc(w, h, samples) {
  free();
  const depth = (ms) => {
    const rb = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, rb);
    if (ms) gl.renderbufferStorageMultisample(gl.RENDERBUFFER, ms, gl.DEPTH24_STENCIL8, w, h);
    else gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH24_STENCIL8, w, h);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_STENCIL_ATTACHMENT, gl.RENDERBUFFER, rb);
    return rb;
  };
  T = { scene: target(w, h) };
  if (samples) {
    const fb = gl.createFramebuffer(), col = gl.createRenderbuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.bindRenderbuffer(gl.RENDERBUFFER, col);
    gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, half ? gl.RGBA16F : gl.RGBA8, w, h);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, col);
    T.ms = { fb, rbs: [col, depth(samples)] };
  } else {
    gl.bindFramebuffer(gl.FRAMEBUFFER, T.scene.fb);
    T.scene.rbs = [depth(0)];
  }
  const d = (k) => [Math.max(1, Math.round(w / k)), Math.max(1, Math.round(h / k))];
  T.half = target(...d(2));
  T.q1 = target(...d(4)); T.q2 = target(...d(4));
  T.e1 = target(...d(8)); T.e2 = target(...d(8));
  const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE
    && (gl.bindFramebuffer(gl.FRAMEBUFFER, (T.ms || T.scene).fb), gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  Object.assign(S, { w, h, samples });
  if (!ok) { free(); S.samples = -2; }
  return ok;
}

export const postInfo = () => ({ ...S, float: half });

// Bind the offscreen scene target for a w×h canvas. false: unavailable, draw
// straight to the canvas instead.
export function postBegin(w, h, samples = 0) {
  if (!P) setup();
  if (S.samples === -2) return false;
  if (!T || S.w !== w || S.h !== h || S.samples !== samples) if (!alloc(w, h, samples)) return false;
  gl.bindFramebuffer(gl.FRAMEBUFFER, (T.ms || T.scene).fb);
  gl.viewport(0, 0, w, h);
  return true;
}

function pass(prog, src, dst, px, extra) {
  gl.bindFramebuffer(gl.FRAMEBUFFER, dst ? dst.fb : null);
  gl.viewport(0, 0, dst ? dst.w : S.w, dst ? dst.h : S.h);
  gl.useProgram(prog.p);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, src.t);
  gl.uniform1i(prog.U.uTex, 0);
  gl.uniform2f(prog.U.uPx, px[0], px[1]);
  extra?.(prog.U);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
}

// Resolve, blur and composite onto the canvas. bloom: strength (0 = AA only).
export function postEnd(bloom = 1) {
  const { w, h } = S;
  gl.disable(gl.DEPTH_TEST);
  gl.disable(gl.STENCIL_TEST);
  gl.disable(gl.BLEND);
  gl.bindVertexArray(null);
  if (T.ms) {
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, T.ms.fb);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, T.scene.fb);
    gl.blitFramebuffer(0, 0, w, h, 0, 0, w, h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
  }
  if (bloom > 0) {
    pass(P.bright, T.scene, T.half, [1 / w, 1 / h], (U) => gl.uniform1f(U.uThr, half ? 1 : 0.85));
    pass(P.blur, T.half, T.q1, [1 / T.half.w, 0]);           // downsample + blur x
    pass(P.blur, T.q1, T.q2, [0, 1 / T.q1.h]);
    pass(P.blur, T.q2, T.e1, [1.5 / T.q2.w, 0]);              // wider, at 1/8
    pass(P.blur, T.e1, T.e2, [0, 1.5 / T.e1.h]);
  }
  pass(P.comp, T.scene, null, [1 / w, 1 / h], (U) => {
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, T.q2.t); gl.uniform1i(U.uB1, 1);
    gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, T.e2.t); gl.uniform1i(U.uB2, 2);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1f(U.uBloom, bloom);
    gl.uniform1f(U.uFxaa, T.ms ? 0 : 1);
    gl.uniform1f(U.uAspect, w / h);
  });
}
