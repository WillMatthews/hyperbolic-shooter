// Crosshair: style, size, thickness, gap, colour, outline and opacity, saved to
// localStorage, with a settings section and a live preview. The hit marker is
// drawn here too, in colours chosen to contrast with the crosshair.

const $ = (id) => document.getElementById(id);
const KEY = 'hypo-crosshair';
export const STYLES = { cross: 'cross', dot: 'dot', circle: 'circle', crossdot: 'cross + dot', t: 'T' };
const PRESETS = ['#fff4dc', '#ffffff', '#4dff6b', '#3affff', '#ffe14d', '#ff4dff', '#ff3b3b'];
const DEFAULT = { style: 'crossdot', size: 6, thick: 2, gap: 4, color: '#fff4dc', outline: true, opacity: 0.92 };
const RANGES = [
  { k: 'size', label: 'size', min: 1, max: 24, step: 1, fmt: (v) => `${v}px` },
  { k: 'thick', label: 'thickness', min: 1, max: 6, step: 0.5, fmt: (v) => `${v}px` },
  { k: 'gap', label: 'gap', min: 0, max: 16, step: 1, fmt: (v) => `${v}px` },
  { k: 'opacity', label: 'opacity', min: 0.1, max: 1, step: 0.05, fmt: (v) => `${Math.round(v * 100)}%` },
];
const HEX = /^#[0-9a-f]{6}$/i;

export const X = { ...DEFAULT };
let hits = null; // {hit, kill}: [r, g, b] for the hit marker

function load() {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) || '{}');
    if (Object.hasOwn(STYLES, s.style)) X.style = s.style;
    for (const r of RANGES) if (Number.isFinite(s[r.k])) X[r.k] = Math.max(r.min, Math.min(r.max, s[r.k]));
    if (HEX.test(s.color)) X.color = s.color;
    if (typeof s.outline === 'boolean') X.outline = s.outline;
  } catch { /* storage blocked or corrupt */ }
  hits = contrast(X.color);
}
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(X)); } catch { /* storage blocked */ } };

// ---------------------------------------------------------------- colour

const rgbOf = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
function hsl([r, g, b]) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2, d = mx - mn;
  if (!d) return [0, 0, l];
  const s = d / (1 - Math.abs(2 * l - 1));
  const h = mx === r ? ((g - b) / d + 6) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, s, l];
}
function rgb(h, s, l) {
  const c = (1 - Math.abs(2 * l - 1)) * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = l - c / 2;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return [r, g, b].map((v) => Math.round((v + m) * 255));
}
const reddish = (h) => h < 35 || h > 325;
// Hit: the complementary hue (cyan for a grey/white crosshair); kill: red, or
// gold when the crosshair or the hit colour is already red.
function contrast(hex) {
  const [h, s] = hsl(rgbOf(hex));
  const hh = s < 0.25 ? 190 : (h + 180) % 360;
  const hit = rgb(hh, 1, 0.6);
  const kill = (s >= 0.25 && reddish(h)) || reddish(hh) ? [255, 210, 58] : [255, 50, 50];
  return { hit, kill };
}
export const hitColors = () => hits || (hits = contrast(X.color));

// ---------------------------------------------------------------- drawing

// Draw the crosshair centred on (cx, cy); recoil 0..1 blooms the gap open.
export function drawCrosshair(c, cx, cy, recoil = 0, x = X) {
  const g = x.gap + 9 * recoil, len = x.size, [r, gr, b] = rgbOf(x.color), a = x.opacity;
  const arms = x.style === 'cross' || x.style === 'crossdot' ? [[1, 0], [-1, 0], [0, 1], [0, -1]] : x.style === 't' ? [[1, 0], [-1, 0], [0, 1]] : [];
  const dot = x.style === 'dot' || x.style === 'crossdot';
  const dotR = x.style === 'dot' ? Math.max(1, x.thick * 0.8 + len / 8) : Math.max(0.8, x.thick * 0.6);
  c.save();
  c.lineCap = 'butt';
  for (const pass of x.outline ? [0, 1] : [1]) {
    const w = x.thick + (pass ? 0 : 2);
    c.strokeStyle = c.fillStyle = pass ? `rgba(${r},${gr},${b},${a})` : `rgba(0,0,0,${0.55 * a})`;
    c.lineWidth = w;
    if (arms.length) {
      c.beginPath();
      for (const [dx, dy] of arms) {
        c.moveTo(cx + dx * (g - (pass ? 0 : 1)), cy + dy * (g - (pass ? 0 : 1)));
        c.lineTo(cx + dx * (g + len + (pass ? 0 : 1)), cy + dy * (g + len + (pass ? 0 : 1)));
      }
      c.stroke();
    }
    if (x.style === 'circle') { c.beginPath(); c.arc(cx, cy, Math.max(2, g + len / 2), 0, 2 * Math.PI); c.stroke(); }
    if (dot) { c.beginPath(); c.arc(cx, cy, dotR + (pass ? 0 : 1), 0, 2 * Math.PI); c.fill(); }
  }
  c.restore();
}

// The hit marker: an X, bigger on a kill; f is 0..1 through its life.
export function drawHitMarker(c, cx, cy, kill, f) {
  const al = 1 - f, s0 = kill ? 9 : 6, s1 = s0 + (kill ? 9 : 5) + 4 * f, col = hitColors()[kill ? 'kill' : 'hit'];
  c.save();
  for (const [w, st] of [[kill ? 6 : 4, `rgba(0,0,0,${0.4 * al})`], [kill ? 3.5 : 2, `rgba(${col.join(',')},${al})`]]) {
    c.strokeStyle = st;
    c.lineWidth = w;
    c.beginPath();
    for (const [dx, dy] of [[1, 1], [-1, 1], [1, -1], [-1, -1]]) {
      c.moveTo(cx + dx * s0 * 0.707, cy + dy * s0 * 0.707);
      c.lineTo(cx + dx * s1 * 0.707, cy + dy * s1 * 0.707);
    }
    c.stroke();
  }
  c.restore();
}

// ---------------------------------------------------------------- settings section

// Appends the crosshair controls and a live preview to the settings panel.
export function initCrosshair(box = $('settings')) {
  load();
  const sec = document.createElement('div');
  sec.className = 'xh';
  sec.innerHTML = `
    <div class="xh-head">crosshair</div>
    <canvas id="xh-prev" width="480" height="160" aria-label="crosshair preview"></canvas>
    <label class="lset"><span>style</span><select id="xh-style">${Object.entries(STYLES).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select></label>
    ${RANGES.map((r) => `<label class="set"><span>${r.label}</span><output id="xo-${r.k}"></output>
      <input type="range" id="xs-${r.k}" min="${r.min}" max="${r.max}" step="${r.step}"></label>`).join('')}
    <div class="lset"><span>colour</span><span class="xh-cols">${PRESETS.map((c) => `<button type="button" class="sw" data-c="${c}" style="background:${c}" aria-label="${c}"></button>`).join('')}<input type="color" id="xh-color" aria-label="custom colour"></span></div>
    <label class="lset"><span>outline</span><input type="checkbox" id="xh-outline"></label>`;
  box.append(sec);
  const sync = () => {
    $('xh-style').value = X.style;
    for (const r of RANGES) { $(`xs-${r.k}`).value = X[r.k]; $(`xo-${r.k}`).textContent = r.fmt(X[r.k]); }
    $('xh-color').value = X.color;
    for (const b of sec.querySelectorAll('.sw')) b.classList.toggle('on', b.dataset.c === X.color);
    $('xh-outline').checked = X.outline;
    preview();
  };
  const set = (k, v) => { X[k] = v; if (k === 'color') hits = contrast(v); save(); sync(); };
  $('xh-style').onchange = (e) => set('style', e.target.value);
  for (const r of RANGES) $(`xs-${r.k}`).oninput = (e) => set(r.k, +e.target.value);
  $('xh-color').oninput = (e) => HEX.test(e.target.value) && set('color', e.target.value);
  $('xh-outline').onchange = (e) => set('outline', e.target.checked);
  sec.querySelector('.xh-cols').addEventListener('click', (e) => { const c = e.target.closest('.sw')?.dataset.c; if (c) set('color', c); });
  sync();
}

// Preview over a sky-to-floor backdrop: the crosshair alone, then with a hit and a kill marker.
function preview() {
  const cv = $('xh-prev'), c = cv.getContext('2d'), W = cv.width, H = cv.height;
  c.setTransform(1, 0, 0, 1, 0, 0);
  const bg = c.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, '#8fb8e8'); bg.addColorStop(0.5, '#d9c9a0'); bg.addColorStop(0.5, '#5a4a6a'); bg.addColorStop(1, '#22182e');
  c.fillStyle = bg;
  c.fillRect(0, 0, W, H);
  c.setTransform(2, 0, 0, 2, 0, 0); // drawn at 2× so it reads like the HUD on a hi-dpi screen
  const w = W / 2, h = H / 2;
  drawCrosshair(c, w / 6, h / 2);
  drawCrosshair(c, w / 2, h / 2);
  drawHitMarker(c, w / 2, h / 2, false, 0.2);
  drawCrosshair(c, (5 * w) / 6, h / 2);
  drawHitMarker(c, (5 * w) / 6, h / 2, true, 0.2);
}
