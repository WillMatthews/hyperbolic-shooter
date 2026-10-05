// Synthesised audio (no assets; the announcer's clips play through voice()): noise-buffer weapons, explosions, footsteps,
// a per-world ambient bed, all mixed through a master gain and
// a compressor. Nothing is created until the first user gesture (browsers keep
// an AudioContext suspended until then), and every call is wrapped so a missing
// or blocked AudioContext never breaks the game.

let actx = null, master = null, bus = null, ambBus = null, noiseBuf = null;
export let volume = 1;
let worldKey = null, bed = null;
const unlockFns = [];
// run fn once the AudioContext exists (now, if it already does)
export function onUnlock(fn) { if (actx) fn(); else unlockFns.push(fn); }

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
      for (const fn of unlockFns) try { fn(); } catch { /* optional */ }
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

// Weapon voices are short and punchy: a transient click (high noise), a body
// (filtered noise sweep) and a pitched thump, Quake-style.
const SOUNDS = {
  mg(o, t) {
    noise(o, t, 0.022, 0.6, 'highpass', 5200);
    noise(o, t, 0.075, 0.6, 'bandpass', 2600, 700, 1.1);
    tone(o, t, 0.05, 0.3, 'square', 260, 95);
    tone(o, t, 0.08, 0.45, 'sine', 120, 48);
  },
  sg(o, t) {
    noise(o, t, 0.035, 0.7, 'highpass', 3800);
    noise(o, t, 0.38, 1.0, 'lowpass', 5200, 260, 0.7);
    tone(o, t, 0.2, 0.4, 'sawtooth', 160, 42);
    tone(o, t, 0.3, 0.7, 'sine', 85, 30, 0.003);
    // pump: two clicks
    for (const d of [0.42, 0.56]) { noise(o, t + d, 0.03, 0.22, 'bandpass', 2400, 1800, 3); tone(o, t + d, 0.03, 0.08, 'square', 700, 400); }
  },
  rl(o, t) {
    noise(o, t, 0.03, 0.45, 'highpass', 3000);
    noise(o, t, 0.55, 0.55, 'bandpass', 420, 2400, 2, 0.03);
    tone(o, t, 0.35, 0.3, 'triangle', 85, 240);
    tone(o, t, 0.18, 0.55, 'sine', 75, 38);
  },
  // one crackle of somebody else's lightning gun (relayed every 50 ms, so they run together)
  lgzap(o, t) {
    noise(o, t, 0.07, 0.4, 'bandpass', 1800 + Math.random() * 2500, 900, 4);
    tone(o, t, 0.06, 0.14, 'sawtooth', 110 + Math.random() * 30, 90);
  },
  rg(o, t) {
    // zap: falling sawtooth + square through a resonant lowpass sweep, a high hiss and a low slam
    const f = actx.createBiquadFilter();
    f.type = 'lowpass'; f.Q.value = 9;
    f.frequency.setValueAtTime(7500, t);
    f.frequency.exponentialRampToValueAtTime(300, t + 0.5);
    f.connect(o);
    tone(f, t, 0.5, 0.45, 'sawtooth', 3600, 70);
    tone(f, t, 0.32, 0.25, 'square', 1800, 55);
    noise(o, t, 0.16, 0.45, 'highpass', 6500, 2500);
    tone(o, t, 0.25, 0.6, 'sine', 95, 35, 0.002);
    tone(o, t + 0.02, 0.9, 0.08, 'sine', 1200, 1150, 0.05);  // ringing tail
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
  // Q3 hit beep: pitch climbs with damage (low for a machinegun bullet, high for a rail)
  hit(o, t, dmg = 10) {
    const k = Math.min(1, Math.max(0, (dmg - 5) / 95)) ** 0.6, f = 520 + 1500 * k;
    tone(o, t, 0.07, 0.22, 'sine', f, f * 0.97);
    tone(o, t, 0.05, 0.06, 'square', f * 2, f * 1.9);
  },
  kill(o, t) {
    tone(o, t, 0.09, 0.25, 'sine', 880, 870);
    tone(o, t + 0.08, 0.3, 0.3, 'sine', 1320, 1310);
    tone(o, t + 0.08, 0.25, 0.08, 'square', 660, 655);
    noise(o, t, 0.05, 0.2, 'highpass', 6000);
  },
  // headshot: a bright bell "ding" over the hit beep
  ding(o, t) {
    tone(o, t, 0.55, 0.3, 'sine', 1760, 1752, 0.002);
    tone(o, t, 0.32, 0.12, 'sine', 4410, 4390, 0.002);
    tone(o, t, 0.2, 0.07, 'triangle', 2640, 2630, 0.002);
    noise(o, t, 0.02, 0.22, 'highpass', 7000);
  },
  // crouch-slide: a scrape along the floor
  slide(o, t) { noise(o, t, 0.5, 0.28, 'bandpass', 1100, 350, 1.2, 0.02); },
  impact(o, t) { noise(o, t, 0.05, 0.35, 'bandpass', 2400 + Math.random() * 1500, 1200, 2.5); },
  hurt(o, t) { tone(o, t, 0.22, 0.3, 'sawtooth', 220, 70); noise(o, t, 0.15, 0.4, 'lowpass', 800, 200); },
  die(o, t) { tone(o, t, 0.9, 0.35, 'sawtooth', 400, 40); noise(o, t, 0.9, 0.5, 'lowpass', 2000, 100); },
  swap(o, t) { tone(o, t, 0.06, 0.1, 'triangle', 300, 520); noise(o, t, 0.03, 0.12, 'highpass', 4000); },
  // item pickups, Q3-ish: health a bright chime, mega a deep one, armour a
  // metallic clank, a weapon a cha-chunk, ammo a click-clack, an empty gun a dry click
  health(o, t) { [523, 784, 1047].forEach((f, i) => tone(o, t + i * 0.06, 0.22, 0.18, 'sine', f, f * 1.01)); },
  mega(o, t) {
    [131, 196, 262, 392].forEach((f, i) => tone(o, t + i * 0.07, 0.9, 0.22, 'sine', f, f * 1.005, 0.01));
    tone(o, t, 1.1, 0.1, 'triangle', 65, 64, 0.02);
  },
  armor(o, t) {
    noise(o, t, 0.05, 0.5, 'bandpass', 3200, 2200, 6);
    for (const f of [410, 590, 870]) tone(o, t, 0.3, 0.09, 'square', f, f * 0.98);
    noise(o, t + 0.09, 0.18, 0.35, 'bandpass', 1500, 900, 4);
    tone(o, t + 0.09, 0.2, 0.25, 'sine', 160, 90);
  },
  weapon(o, t) {
    for (const [d, f] of [[0, 1900], [0.13, 1200]]) { noise(o, t + d, 0.05, 0.5, 'bandpass', f, f * 0.7, 3); tone(o, t + d, 0.06, 0.25, 'square', f / 6, f / 10); }
    tone(o, t + 0.13, 0.15, 0.3, 'sine', 110, 60);
  },
  ammo(o, t) { for (const d of [0, 0.07]) noise(o, t + d, 0.04, 0.35, 'bandpass', 2600 - d * 6000, 1600, 3); tone(o, t, 0.05, 0.1, 'square', 500, 350); },
  noammo(o, t) { noise(o, t, 0.025, 0.35, 'bandpass', 3000, 2400, 5); tone(o, t, 0.02, 0.1, 'square', 900, 700); },
  portal(o, t) {
    noise(o, t, 0.7, 0.7, 'bandpass', 250, 2600, 4, 0.15);
    tone(o, t, 0.7, 0.15, 'sine', 220, 1400, 0.1);
  },
  pad(o, t) { tone(o, t, 0.35, 0.35, 'triangle', 180, 900, 0.05); noise(o, t, 0.3, 0.3, 'bandpass', 600, 3000, 2, 0.05); },
  step(o, t) { noise(o, t, 0.06, 0.35, 'bandpass', 260 + Math.random() * 160, 140, 1.5, 0.004); },
  land(o, t) { tone(o, t, 0.18, 0.6, 'sine', 120, 42); noise(o, t, 0.14, 0.5, 'lowpass', 600, 120); },
};
SOUNDS.shot = SOUNDS.mg; // bots' projectile
SOUNDS.pickup = SOUNDS.health;

// kind: a SOUNDS key; vol: 0..1; pan: -1 (left) .. 1 (right); arg: passed to the voice
export function sfx(kind, vol = 1, pan = 0, arg) {
  try {
    const fn = SOUNDS[kind];
    if (!fn || !live() || vol < 0.003) return;
    const t = actx.currentTime, g = actx.createGain(), p = actx.createStereoPanner();
    g.gain.value = Math.min(1.5, vol);
    p.pan.value = Math.max(-1, Math.min(1, pan));
    g.connect(p).connect(bus);
    fn(g, t, arg);
  } catch { /* audio is optional */ }
}

// ---------------------------------------------------------------- loops

// Held sounds (the lightning gun's crackle): loop(kind, on) starts or stops it.
const LOOPS = {
  lg() {
    const g = actx.createGain(), t = actx.currentTime;
    const hum = actx.createOscillator(), hum2 = actx.createOscillator(), lp = actx.createBiquadFilter(), hg = actx.createGain();
    hum.type = hum2.type = 'sawtooth'; hum.frequency.value = 98; hum2.frequency.value = 147.5;
    lp.type = 'lowpass'; lp.frequency.value = 1400; hg.gain.value = 0.16;
    hum.connect(lp); hum2.connect(lp); lp.connect(hg).connect(g);
    // crackle: noise through a wandering bandpass, chopped by a fast square LFO
    const n = actx.createBufferSource(), bp = actx.createBiquadFilter(), ng = actx.createGain(), chop = actx.createOscillator(), cg = actx.createGain(), wob = actx.createOscillator(), wg = actx.createGain();
    n.buffer = noiseBuf; n.loop = true;
    bp.type = 'bandpass'; bp.frequency.value = 2600; bp.Q.value = 2;
    wob.frequency.value = 7.3; wg.gain.value = 1500; wob.connect(wg).connect(bp.frequency);
    chop.type = 'square'; chop.frequency.value = 31; cg.gain.value = 0.22; ng.gain.value = 0.25;
    chop.connect(cg).connect(ng.gain);
    n.connect(bp).connect(ng).connect(g);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(1, t + 0.02);
    g.connect(bus);
    const srcs = [hum, hum2, n, chop, wob];
    for (const s of srcs) s.start(t);
    return { g, srcs };
  },
};
const playing = {};
export function loop(kind, on) {
  try {
    if (!!playing[kind] === on || !LOOPS[kind]) return;
    if (on) { if (live()) playing[kind] = LOOPS[kind](); return; }
    const { g, srcs } = playing[kind], t = actx.currentTime;
    delete playing[kind];
    g.gain.cancelScheduledValues(t);
    g.gain.setValueAtTime(g.gain.value, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.06);
    for (const s of srcs) s.stop(t + 0.08);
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

// ---------------------------------------------------------------- ambience

// Per-world beds: detuned oscillators + filtered noise. Eerie (H), airy (E), warm (S), a night garden (H7).
const BEDS = {
  H: { osc: [['sine', 55, 0.3], ['sine', 77.8, 0.2], ['triangle', 110.6, 0.07]], noise: ['bandpass', 420, 7, 0.35], lfo: 0.07, cut: 900 },
  H7: { osc: [['sine', 65.4, 0.24], ['sine', 98.2, 0.16], ['triangle', 130.6, 0.05]], noise: ['bandpass', 900, 4, 0.24], lfo: 0.06, cut: 1400 }, // open fifth, leaves in the wind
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
export const audioDebug = () => ({ state: actx?.state ?? 'none', world: worldKey, bed: bed?.key, bedGain: bed?.g.gain.value, master: master?.gain.value });

// ---------------------------------------------------------------- voice

// Decoded clips (the announcer) play straight into the master, dry, and duck
// the sfx and ambience for their length.
export async function decode(bytes) { return actx ? actx.decodeAudioData(bytes) : null; }
export function voice(buf, gain = 1, duck = 0.55) {
  try {
    if (!live() || !buf) return false;
    const t = actx.currentTime, s = actx.createBufferSource(), g = actx.createGain();
    s.buffer = buf; g.gain.value = gain;
    s.connect(g).connect(master);
    s.start(t);
    for (const b of [bus, ambBus]) {
      b.gain.cancelScheduledValues(t);
      b.gain.setTargetAtTime(duck, t, 0.03);
      b.gain.setTargetAtTime(1, t + buf.duration, 0.15);
    }
    return true;
  } catch { return false; }
}
