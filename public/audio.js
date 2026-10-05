// Synthesised audio (no assets): noise-buffer weapons, explosions, footsteps,
// a drone hum and a per-world ambient bed, all mixed through a master gain and
// a compressor. Nothing is created until the first user gesture (browsers keep
// an AudioContext suspended until then), and every call is wrapped so a missing
// or blocked AudioContext never breaks the game.

let actx = null, master = null, bus = null, ambBus = null, noiseBuf = null, hum = null;
export let volume = 1;
let worldKey = null, bed = null;

export function setVolume(v) {
  volume = Math.max(0, Math.min(1, +v || 0));
  if (master) master.gain.setTargetAtTime(volume, actx.currentTime, 0.03);
}

// Build the graph on the first gesture: sfx bus + ambience → master → compressor → out,
// with a short feedback-delay "room" on the sfx bus.
function unlock() {
  try {
    if (!actx) {
      actx = new AudioContext();
      const comp = actx.createDynamicsCompressor();
      comp.threshold.value = -16; comp.knee.value = 12; comp.ratio.value = 5;
      comp.attack.value = 0.003; comp.release.value = 0.2;
      master = actx.createGain();
      master.gain.value = volume;
      master.connect(comp).connect(actx.destination);
      bus = actx.createGain();
      bus.connect(master);
      ambBus = actx.createGain();
      ambBus.connect(master);
      const dl = actx.createDelay(1), fb = actx.createGain(), damp = actx.createBiquadFilter(), wet = actx.createGain();
      dl.delayTime.value = 0.085; fb.gain.value = 0.32; damp.type = 'lowpass'; damp.frequency.value = 2200; wet.gain.value = 0.22;
      bus.connect(dl).connect(damp).connect(fb).connect(dl);
      damp.connect(wet).connect(master);
      noiseBuf = actx.createBuffer(1, actx.sampleRate, actx.sampleRate);
      const d = noiseBuf.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
      if (worldKey) setAmbience(worldKey, true);
    }
    if (actx.state === 'suspended') actx.resume();
  } catch { actx = null; }
}
for (const ev of ['pointerdown', 'keydown']) addEventListener(ev, unlock, { capture: true });

const live = () => actx && actx.state === 'running';

// ---------------------------------------------------------------- voices

const env = (g, t, peak, dur, attack = 0.002) => {
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
};

// filtered noise burst; f0 → f1 sweeps the filter
function noise(out, t, dur, gain, type, f0, f1 = f0, Q = 1, attack) {
  const s = actx.createBufferSource(), f = actx.createBiquadFilter(), g = actx.createGain();
  s.buffer = noiseBuf;
  s.playbackRate.value = 0.8 + Math.random() * 0.4;
  f.type = type; f.Q.value = Q;
  f.frequency.setValueAtTime(f0, t);
  f.frequency.exponentialRampToValueAtTime(f1, t + dur);
  env(g, t, gain, dur, attack);
  s.connect(f).connect(g).connect(out);
  s.start(t, Math.random() * 0.5);
  s.stop(t + dur + 0.02);
}

// pitched oscillator with an exponential glide
function tone(out, t, dur, gain, type, f0, f1 = f0, attack) {
  const o = actx.createOscillator(), g = actx.createGain();
  o.type = type;
  o.frequency.setValueAtTime(f0, t);
  o.frequency.exponentialRampToValueAtTime(f1, t + dur);
  env(g, t, gain, dur, attack);
  o.connect(g).connect(out);
  o.start(t);
  o.stop(t + dur + 0.02);
}

const SOUNDS = {
  rifle(o, t) {
    noise(o, t, 0.09, 0.55, 'bandpass', 3200, 900, 0.9);
    noise(o, t, 0.025, 0.35, 'highpass', 5000);
    tone(o, t, 0.08, 0.22, 'square', 520, 140);
  },
  scatter(o, t) {
    noise(o, t, 0.32, 0.9, 'lowpass', 4200, 300, 0.7);
    noise(o, t, 0.03, 0.5, 'highpass', 3500);
    tone(o, t, 0.2, 0.35, 'sawtooth', 150, 45);
    tone(o, t, 0.25, 0.5, 'sine', 80, 34);
  },
  rocket(o, t) {
    noise(o, t, 0.5, 0.5, 'bandpass', 500, 2200, 2, 0.04);
    tone(o, t, 0.35, 0.3, 'triangle', 90, 260);
    tone(o, t, 0.15, 0.4, 'sine', 70, 40);
  },
  rail(o, t) {
    // zap: falling sawtooth + square through a resonant lowpass sweep, plus a high hiss
    const f = actx.createBiquadFilter();
    f.type = 'lowpass'; f.Q.value = 9;
    f.frequency.setValueAtTime(7000, t);
    f.frequency.exponentialRampToValueAtTime(300, t + 0.45);
    f.connect(o);
    tone(f, t, 0.45, 0.45, 'sawtooth', 3400, 70);
    tone(f, t, 0.3, 0.25, 'square', 1700, 55);
    noise(o, t, 0.14, 0.4, 'highpass', 6000, 2500);
    tone(o, t, 0.5, 0.18, 'sine', 2600, 90);
  },
  boom(o, t) {
    noise(o, t, 0.04, 0.6, 'highpass', 2500);
    noise(o, t, 1.2, 1.2, 'lowpass', 1400, 90, 0.8, 0.005);
    tone(o, t, 0.8, 1.0, 'sine', 90, 28, 0.005);
    tone(o, t, 0.3, 0.4, 'triangle', 160, 40);
  },
  pop(o, t) {
    noise(o, t, 0.4, 0.7, 'lowpass', 2600, 250, 1);
    tone(o, t, 0.22, 0.5, 'sine', 230, 55);
    tone(o, t, 0.12, 0.12, 'triangle', 900, 1500);
  },
  hit(o, t) { tone(o, t, 0.06, 0.16, 'sine', 1500, 1400); tone(o, t + 0.035, 0.07, 0.12, 'sine', 2100, 2000); },
  hurt(o, t) { tone(o, t, 0.22, 0.3, 'sawtooth', 220, 70); noise(o, t, 0.15, 0.4, 'lowpass', 800, 200); },
  die(o, t) { tone(o, t, 0.9, 0.35, 'sawtooth', 400, 40); noise(o, t, 0.9, 0.5, 'lowpass', 2000, 100); },
  swap(o, t) { tone(o, t, 0.06, 0.1, 'triangle', 300, 520); noise(o, t, 0.03, 0.12, 'highpass', 4000); },
  pickup(o, t) { [523, 784, 1047].forEach((f, i) => tone(o, t + i * 0.06, 0.22, 0.18, 'sine', f, f * 1.01)); },
  portal(o, t) {
    noise(o, t, 0.7, 0.7, 'bandpass', 250, 2600, 4, 0.15);
    tone(o, t, 0.7, 0.15, 'sine', 220, 1400, 0.1);
  },
  step(o, t) { noise(o, t, 0.06, 0.35, 'bandpass', 260 + Math.random() * 160, 140, 1.5, 0.004); },
  land(o, t) { tone(o, t, 0.18, 0.6, 'sine', 120, 42); noise(o, t, 0.14, 0.5, 'lowpass', 600, 120); },
};
SOUNDS.shot = SOUNDS.rifle;

// kind: a SOUNDS key; vol: 0..1; pan: -1 (left) .. 1 (right)
export function sfx(kind, vol = 1, pan = 0) {
  try {
    const fn = SOUNDS[kind];
    if (!fn || !live() || vol < 0.003) return;
    const t = actx.currentTime, g = actx.createGain(), p = actx.createStereoPanner();
    g.gain.value = Math.min(1.5, vol);
    p.pan.value = Math.max(-1, Math.min(1, pan));
    g.connect(p).connect(bus);
    fn(g, t);
  } catch { /* audio is optional */ }
}

// ---------------------------------------------------------------- space

const REF = 0.5;     // player units at which a sound plays at full volume
const FLOOR = 0.03;  // distant sounds never vanish completely

// Gain for a source at geodesic distance d (curvature units) in a space of
// curvature K. Intensity is power over the area of the wavefront sphere:
//   H: 4π sinh²d → intensity ∝ 1/sinh²d, i.e. it dies off exponentially (~e^-2d);
//   E: 4π d²     → the usual inverse square;
//   S: 4π sin²d  → the wavefront shrinks again past the equator, so a sound gets
//      LOUDER approaching its antipode: it refocuses there, exactly like light.
// Amplitude (a gain) is the square root of intensity: S(ref)/S(d), clamped to 1.
export function attenuation(K, d, scale = 1) {
  const r = REF * scale;
  const S = (x) => (K < 0 ? Math.sinh(x) : K > 0 ? Math.abs(Math.sin(x)) : x);
  return Math.max(FLOOR, Math.min(1, S(r) / Math.max(1e-6, S(d))));
}

// Volume and pan for world point p heard from camera inverse V (V = inv(camera)).
// In camera space the visual direction to a point is its xyz, so the pan is the
// x component; near the spherical antipode the sound arrives from every side,
// so the pan fades to centre.
export function spatial(sp, V, p, scale = 1) {
  const q = sp.apply(V, p), n = Math.hypot(q[0], q[1], q[2]);
  const d = sp.dist(q, [0, 0, 0, 1]);
  let pan = n > 1e-9 ? q[0] / n : 0;
  if (sp.K > 0) pan *= Math.min(1, Math.abs(Math.sin(d)) / 0.35);
  return { vol: attenuation(sp.K, d, scale), pan, d };
}

export function sfxAt(kind, sp, V, p, scale = 1, vol = 1) {
  const s = spatial(sp, V, p, scale);
  sfx(kind, vol * s.vol, s.pan);
}

// ---------------------------------------------------------------- movement

let stride = 0, airborne = false, peakVy = 0;
// Call once per frame: moved = distance walked (player units), y/vy = jump height/speed.
export function feet(moved, y, vy) {
  if (y > 0) { airborne = true; peakVy = Math.min(peakVy, vy); return; }
  if (airborne) {
    airborne = false;
    sfx('land', Math.min(1, 0.25 + -peakVy / 6));
    peakVy = 0;
    stride = 0;
  }
  if (!moved) { stride = Math.min(stride, 0.3); return; }
  stride += moved;
  if (stride > 0.55) { stride = 0; sfx('step', 0.4 + Math.random() * 0.15, (Math.random() - 0.5) * 0.2); }
}

// Continuous drone hum: vol 0..1 from the nearest drone, pan toward it.
export function droneHum(vol, pan = 0) {
  try {
    if (!live()) return;
    if (!hum) {
      const g = actx.createGain(), p = actx.createStereoPanner(), f = actx.createBiquadFilter(), lfo = actx.createOscillator(), lg = actx.createGain();
      f.type = 'lowpass'; f.frequency.value = 420; f.Q.value = 4;
      lfo.frequency.value = 7; lg.gain.value = 90;
      lfo.connect(lg).connect(f.frequency);
      lfo.start();
      for (const fr of [58, 58.7, 116.4]) {
        const o = actx.createOscillator();
        o.type = 'sawtooth'; o.frequency.value = fr;
        o.connect(f);
        o.start();
      }
      g.gain.value = 0;
      f.connect(g).connect(p).connect(bus);
      hum = { g, p };
    }
    const t = actx.currentTime;
    hum.g.gain.setTargetAtTime(0.22 * Math.min(1, vol), t, 0.1);
    hum.p.pan.setTargetAtTime(Math.max(-1, Math.min(1, pan)), t, 0.1);
  } catch { /* audio is optional */ }
}

// ---------------------------------------------------------------- ambience

// Per-world beds: detuned oscillators + filtered noise. Eerie (H), airy (E), warm (S).
const BEDS = {
  H: { osc: [['sine', 55, 0.3], ['sine', 77.8, 0.2], ['triangle', 110.6, 0.07]], noise: ['bandpass', 420, 7, 0.35], lfo: 0.07, cut: 900 },
  H4: { osc: [['sine', 41.2, 0.3], ['sine', 58.3, 0.22], ['sine', 87.9, 0.1]], noise: ['bandpass', 300, 9, 0.4], lfo: 0.05, cut: 700 },
  E: { osc: [['triangle', 220, 0.06], ['sine', 330.5, 0.05], ['sine', 440.8, 0.03]], noise: ['highpass', 2800, 0.5, 0.12], lfo: 0.11, cut: 5000 },
  S: { osc: [['sawtooth', 110, 0.07], ['sawtooth', 110.7, 0.07], ['sine', 55, 0.22]], noise: ['lowpass', 320, 0.7, 0.3], lfo: 0.09, cut: 520 },
  S1: { osc: [['sawtooth', 130.8, 0.07], ['sawtooth', 131.6, 0.06], ['sine', 65.4, 0.22]], noise: ['lowpass', 380, 0.7, 0.28], lfo: 0.12, cut: 600 },
};
const FADE = 1.5, BED_GAIN = 0.16;

function startBed(spec) {
  const t = actx.currentTime, g = actx.createGain(), f = actx.createBiquadFilter(), lfo = actx.createOscillator(), lg = actx.createGain();
  f.type = 'lowpass'; f.frequency.value = spec.cut;
  lfo.frequency.value = spec.lfo; lg.gain.value = spec.cut * 0.4;
  lfo.connect(lg).connect(f.frequency);
  const srcs = [lfo];
  for (const [type, fr, gain] of spec.osc) {
    const o = actx.createOscillator(), og = actx.createGain();
    o.type = type; o.frequency.value = fr; o.detune.value = (Math.random() - 0.5) * 8;
    og.gain.value = gain;
    o.connect(og).connect(f);
    srcs.push(o);
  }
  const [nt, nf, nq, ngain] = spec.noise, s = actx.createBufferSource(), nfl = actx.createBiquadFilter(), ng = actx.createGain();
  s.buffer = noiseBuf; s.loop = true;
  nfl.type = nt; nfl.frequency.value = nf; nfl.Q.value = nq; ng.gain.value = ngain;
  lg.connect(nfl.frequency); // the noise filter wanders with the same slow LFO (wind / whisper)
  s.connect(nfl).connect(ng).connect(g);
  srcs.push(s);
  f.connect(g).connect(ambBus);
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(BED_GAIN, t + FADE);
  for (const n of srcs) n.start(t);
  return { key: null, g, srcs };
}

// Crossfade to world `key`'s bed over FADE seconds (deferred until audio is unlocked).
export function setAmbience(key, force = false) {
  if (key === worldKey && !force) return;
  worldKey = key;
  try {
    if (!actx || !BEDS[key]) return;
    const t = actx.currentTime;
    if (bed) {
      const old = bed;
      old.g.gain.cancelScheduledValues(t);
      old.g.gain.setValueAtTime(old.g.gain.value, t);
      old.g.gain.linearRampToValueAtTime(0, t + FADE);
      for (const n of old.srcs) n.stop(t + FADE + 0.1);
    }
    bed = startBed(BEDS[key]);
    bed.key = key;
  } catch { /* audio is optional */ }
}

// debugging: the live graph state
export const audioDebug = () => ({ state: actx?.state ?? 'none', world: worldKey, bed: bed?.key, bedGain: bed?.g.gain.value, master: master?.gain.value, hum: hum?.g.gain.value });
