// Menu: world cards with a live "who is here" line, and the settings panel
// (mouse sensitivity, field of view, master volume, damage numbers, announcer,
// kill feed, FPS/net readout, movement style, bloom) saved to localStorage. The
// crosshair has its own section (crosshair.js).

import { WORLDS, fmtK } from './geom.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const KEY = 'hypo-settings';

const SLIDERS = [
  { k: 'sens', label: 'mouse sensitivity', min: 0.2, max: 3, step: 0.05, fmt: (v) => `${v.toFixed(2)}×` },
  { k: 'fov', label: 'field of view', min: 60, max: 120, step: 1, fmt: (v) => `${v}°` },
  { k: 'vol', label: 'master volume', min: 0, max: 1, step: 0.05, fmt: (v) => `${Math.round(v * 100)}%` },
  { k: 'dmgnums', label: 'damage numbers', min: 0, max: 1, step: 1, fmt: (v) => (v ? 'on' : 'off') },
  { k: 'announcer', label: 'announcer', min: 0, max: 1, step: 1, fmt: (v) => (v ? 'on' : 'off') },
  { k: 'feed', label: 'kill feed', min: 0, max: 2, step: 1, fmt: (v) => ['full', 'frags only', 'off'][v] },
  { k: 'netgraph', label: 'FPS / net readout (N)', min: 0, max: 1, step: 1, fmt: (v) => (v ? 'on' : 'off') },
  { k: 'move', label: 'movement style', min: 0, max: 1, step: 1, fmt: (v) => (v ? 'cpm (air control)' : 'vq3') },
  { k: 'bloom', label: 'bloom', min: 0, max: 1, step: 1, fmt: (v) => (v ? 'on' : 'off') },
];
let S = null, changed = () => {};
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch { /* storage blocked */ } };

// Load saved settings into `settings`, build the panel, call onChange after every edit.
export function initSettings(settings, onChange) {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || '{}');
    for (const s of SLIDERS) if (Number.isFinite(saved[s.k])) settings[s.k] = Math.max(s.min, Math.min(s.max, saved[s.k]));
  } catch { /* storage blocked or corrupt */ }
  $('settings').innerHTML = SLIDERS.map((s) => `
    <label class="set"><span>${s.label}</span><output id="o-${s.k}"></output>
      <input type="range" id="s-${s.k}" min="${s.min}" max="${s.max}" step="${s.step}" value="${settings[s.k]}"></label>`).join('');
  for (const s of SLIDERS) {
    const input = $(`s-${s.k}`), out = $(`o-${s.k}`);
    out.textContent = s.fmt(settings[s.k]);
    input.oninput = () => {
      settings[s.k] = +input.value;
      out.textContent = s.fmt(settings[s.k]);
      save();
      onChange(settings);
    };
  }
  S = settings; changed = onChange;
  onChange(settings);
}

// Change one setting from outside the panel (a hotkey), keeping the panel in step.
export function setSetting(k, v) {
  const s = SLIDERS.find((x) => x.k === k);
  if (!S || !s) return;
  S[k] = v;
  $(`s-${k}`).value = v;
  $(`o-${k}`).textContent = s.fmt(v);
  save();
  changed(S);
}

const who = (list) => {
  if (!list?.length) return '<span class="empty">empty — be the first</span>';
  const shown = list.slice(0, 5).map((p) => `<b style="color:${esc(p.color)}">${esc(p.name)}</b>${p.bot ? '<small>bot</small>' : ''}`);
  return shown.join(' ') + (list.length > 5 ? ` +${list.length - 5}` : '');
};

let onPick = null, timer = 0;
export async function refreshMenu(start) {
  if (start) onPick = start;
  let rooms = {};
  try { rooms = await (await fetch('/rooms')).json(); } catch { /* offline */ }
  const box = $('worlds');
  if (!box.children.length) {
    box.innerHTML = Object.values(WORLDS).map((w) => `
      <button class="world" data-key="${w.key}">
        <h2>${w.name}</h2><div class="k">curvature K = ${fmtK(w)} · {${w.p},${w.q}} tiling</div>
        <p>${w.blurb}</p><div class="n" id="n-${w.key}">&nbsp;</div>
      </button>`).join('');
    for (const b of box.querySelectorAll('.world')) b.onclick = () => onPick?.(b.dataset.key);
  }
  for (const w of Object.values(WORLDS)) {
    const r = rooms[w.key];
    $(`n-${w.key}`).innerHTML = typeof r === 'number' ? (r ? `${r} here` : '&nbsp;') : who(r?.who);
  }
  // keep the preview live while the menu is up
  clearTimeout(timer);
  if ($('menu').style.display !== 'none') timer = setTimeout(refreshMenu, 2500);
}
