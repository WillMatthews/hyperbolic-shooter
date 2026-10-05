// Synthesised sound effects (no assets). Audio is optional: every call is
// wrapped so a blocked AudioContext never breaks the game.

let actx = null;
export let volume = 1;
export function setVolume(v) { volume = v; }

const SPECS = {
  shot: ['square', 880, 220, 0.08, 0.06],
  rifle: ['square', 880, 220, 0.08, 0.06],
  scatter: ['sawtooth', 420, 50, 0.22, 0.13],
  rocket: ['triangle', 90, 520, 0.32, 0.16],
  rail: ['sine', 2600, 90, 0.5, 0.16],
  swap: ['triangle', 300, 520, 0.06, 0.05],
  hit: ['triangle', 600, 1200, 0.1, 0.12],
  hurt: ['sawtooth', 200, 60, 0.2, 0.15],
  boom: ['sawtooth', 160, 30, 0.35, 0.15],
  die: ['sawtooth', 400, 40, 0.8, 0.2],
  pickup: ['sine', 520, 1560, 0.25, 0.2],
  portal: ['sine', 220, 1400, 0.5, 0.14],
};

// kind: a SPECS key; vol: 0..1; pan: -1 (left) .. 1 (right)
export function sfx(kind, vol = 1, pan = 0) {
  try {
    actx ||= new AudioContext();
    const spec = SPECS[kind];
    if (!spec) return;
    const t = actx.currentTime, o = actx.createOscillator(), g = actx.createGain(), p = actx.createStereoPanner();
    p.pan.value = Math.max(-1, Math.min(1, pan));
    o.connect(g).connect(p).connect(actx.destination);
    o.type = spec[0];
    o.frequency.setValueAtTime(spec[1], t);
    o.frequency.exponentialRampToValueAtTime(spec[2], t + spec[3]);
    g.gain.setValueAtTime(Math.max(0.0001, spec[4] * vol * volume), t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + spec[3]);
    o.start(t);
    o.stop(t + spec[3]);
  } catch { /* audio is optional */ }
}

// Volume and pan for a sound at camera-space point p (from V · worldPoint).
export function spatial(p, dist, falloff = 0.6) {
  const n = Math.hypot(p[0], p[1], p[2]) || 1;
  return { vol: 1 / (1 + dist * falloff), pan: p[0] / n };
}
