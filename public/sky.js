// Fullscreen sky, drawn first (and inside portal openings) at the far plane.
//
// Gradient ground → horizon → zenith about the true floor normal at the
// camera: u = e_y − (c_y / g(c,c))·c is the tangent at camera point c that
// points straight up from the floor (in E it is just e_y); its xyz after the
// view matrix is "up" in camera space. The horizon colour is the world's fog
// colour, so distant geometry melts into it.
//
// Detail is anchored to the world, not the screen: write the camera frame as
// C = T·Rot, T the translation carrying the origin straight to the camera, and
// look stars up by Rot·d. Turning and pitching move them like real stars;
// walking turns them only by the (slow) holonomy of radial transport. Using
// the ideal point c + t instead would be "truer" in H but smears stars into
// blobs far from the origin.

import { mulInto, posInto } from './geom.js';
import { gl, program, R } from './render.js';

const VS = `#version 300 es
void main() { gl_Position = vec4(float((gl_VertexID & 1) * 4 - 1), float((gl_VertexID >> 1) * 4 - 1), 1.0, 1.0); }`;

const FS = `#version 300 es
precision highp float;
uniform vec2 uProj, uRes;
uniform vec3 uUp, uGround, uSky, uZenith;
uniform mat3 uRot;
uniform float uStars, uTime;
out vec4 o;

float hash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }

float stars(vec3 s) {
  float acc = 0.0;
  for (int k = 0; k < 2; k++) {
    float N = k == 0 ? 38.0 : 75.0;
    vec3 g = s * N, cell = floor(g);
    float h = hash(cell + float(k) * 13.1);
    if (h < 0.9) continue;
    vec3 ctr = cell + 0.5 + 0.35 * (vec3(hash(cell + 1.7), hash(cell + 4.3), hash(cell + 9.1)) - 0.5);
    float d = length(g - ctr);
    float tw = 0.75 + 0.25 * sin(uTime * (1.0 + 3.0 * h) + h * 40.0);
    acc += smoothstep(0.16, 0.0, d) * (h - 0.9) * 10.0 * tw * (k == 0 ? 1.0 : 0.6);
  }
  return acc;
}

void main() {
  vec2 ndc = gl_FragCoord.xy / uRes * 2.0 - 1.0;
  vec3 d = normalize(vec3(ndc.x / uProj.x, ndc.y / uProj.y, -1.0));
  float e = dot(d, uUp);
  vec3 c;
  if (e < 0.0) c = mix(uSky, uGround, smoothstep(0.0, 0.3, -e));
  else c = mix(uSky, uZenith, pow(smoothstep(0.0, 1.0, e), 0.55));
  // soft bands and a faint glow hugging the horizon
  c *= 1.0 + 0.035 * sin(e * 26.0) * smoothstep(0.02, 0.25, abs(e)) * (1.0 - abs(e));
  c += uSky * 0.18 * exp(-abs(e) * 18.0);
  if (uStars > 0.0 && e > 0.0) {
    float a = stars(normalize(uRot * d)) * smoothstep(0.0, 0.25, e) * uStars;
    c += vec3(0.9, 0.85, 1.0) * a;
  }
  o = vec4(c, 1.0);
}`;

const SKY = gl && program(VS, FS, ['uProj', 'uRes', 'uUp', 'uGround', 'uSky', 'uZenith', 'uRot', 'uStars', 'uTime']);
const f9 = new Float32Array(9);
const lum = (c) => 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2];

// Camera-space "up": the floor normal at camera point c, carried by V.
const sc4 = [0, 0, 0, 0], su = [0, 0, 0, 0], sq = [0, 0, 0, 0], sv = [0, 0, 0], sR = new Float64Array(16), sT = new Float64Array(16);
export function skyUp(sp, C, V, out = [0, 0, 0]) {
  const c = posInto(sc4, C), u = su;
  u[0] = 0; u[1] = 1; u[2] = 0; u[3] = 0;
  if (sp.K !== 0) {
    const g = c[0] * c[0] + c[1] * c[1] + c[2] * c[2] + sp.sig * c[3] * c[3];
    for (let i = 0; i < 4; i++) u[i] -= (c[1] / g) * c[i];
  }
  const q = sp.applyInto(sq, V, u), n = Math.hypot(q[0], q[1], q[2]) || 1;
  out[0] = q[0] / n; out[1] = q[1] / n; out[2] = q[2] / n;
  return out;
}
const upBuf = [0, 0, 0];

// Paint world view v's sky as seen from camera frame C (V = inv(C)), writing
// far depth. Respects whatever stencil test is active.
export function drawSky(v, C, V) {
  if (!SKY) return;
  const W = v.W, { U } = SKY;
  gl.useProgram(SKY.p);
  gl.uniform2fv(U.uProj, R.proj);
  gl.uniform2f(U.uRes, gl.drawingBufferWidth, gl.drawingBufferHeight);
  gl.uniform3fv(U.uUp, skyUp(v.sp, C, V, upBuf));
  gl.uniform3fv(U.uGround, W.ground);
  gl.uniform3fv(U.uSky, W.sky);
  gl.uniform3fv(U.uZenith, W.zenith);
  const Rot = mulInto(sR, v.sp.invInto(sT, v.sp.translInto(sT, v.sp.logInto(sv, posInto(sc4, C)))), C);
  for (let c = 0; c < 3; c++) for (let r = 0; r < 3; r++) f9[c * 3 + r] = Rot[c * 4 + r];
  gl.uniformMatrix3fv(U.uRot, false, f9);
  // stars only on dark skies, and not in S where there is no infinity
  gl.uniform1f(U.uStars, W.K <= 0 && lum(W.zenith) < 0.15 ? 1 : 0);
  gl.uniform1f(U.uTime, performance.now() / 1000);
  gl.depthFunc(gl.ALWAYS);
  gl.bindVertexArray(null);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  gl.depthFunc(gl.LESS);
}
