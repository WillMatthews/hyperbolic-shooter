// HUD: crosshair, damage-direction arcs (one 2D overlay canvas; hit markers and
// the kill confirm are marks.js, a layer above it),
// floating damage numbers, HP/score readout, kill feed, scoreboard, death screen, spawn shield, the
// CTF compass, and the line-of-sight test that hides floating labels behind scenery.

import { WORLDS, solidAt, posInto, fmtK } from './geom.js';
import { ARSENAL, ITEMS } from './shared.js';
import { TEAM, TEAMS } from './modes.js';
import { drawCrosshair } from './crosshair.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const fx = $('hudfx'), ctx = fx.getContext('2d');

export const wepName = (k) => ARSENAL[k]?.name || String(k || '');

// ---------------------------------------------------------------- overlay

let hurts = []; // {w, p, age}: world point the damage came from

export function hurtFrom(w, p) {
  hurts.push({ w, p, age: 0 });
  if (hurts.length > 6) hurts.shift();
}
export function clearHurts() { hurts = []; }

// me: {M, w}; sp: the space me is in; recoil 0..1; hide: no crosshair (death cam)
export function drawOverlay(dt, me, sp, recoil, hide) {
  const dpr = Math.min(2, devicePixelRatio || 1), W = innerWidth, H = innerHeight;
  if (fx.width !== Math.round(W * dpr) || fx.height !== Math.round(H * dpr)) { fx.width = Math.round(W * dpr); fx.height = Math.round(H * dpr); }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);
  const cx = W / 2, cy = H / 2;

  // damage arcs: bearing of the source in my body frame, 0 = straight ahead
  hurts = hurts.filter((h) => (h.age += dt) < 1 && h.w === me.w);
  if (hurts.length) {
    const Vp = sp.inv(me.M);
    for (const h of hurts) {
      const q = sp.apply(Vp, h.p), a = Math.atan2(q[0], -q[2]) - Math.PI / 2, al = 1 - h.age;
      const R = Math.min(W, H) * 0.16;
      ctx.lineCap = 'round';
      ctx.strokeStyle = `rgba(255, 40, 40, ${0.25 * al})`;
      ctx.lineWidth = 16;
      ctx.beginPath(); ctx.arc(cx, cy, R, a - 0.42, a + 0.42); ctx.stroke();
      ctx.strokeStyle = `rgba(255, 70, 60, ${0.9 * al})`;
      ctx.lineWidth = 5;
      ctx.beginPath(); ctx.arc(cx, cy, R, a - 0.34, a + 0.34); ctx.stroke();
    }
  }
  if (hide) return;

  // crosshair (crosshair.js), blooming open after a shot; hit and kill markers live in marks.js
  drawCrosshair(ctx, cx, cy, recoil);
  if (comp) drawCompass(cx, Math.min(H * 0.24, 150), comp);
}

// ---------------------------------------------------------------- CTF compass

// {what, col, sub, yaw}: an arrow turned by yaw (0 = straight ahead), the
// objective above and the distance (or the portal to take) below
let comp = null;
export function setCompass(c) { comp = c; }
function drawCompass(x, y, c) {
  ctx.save();
  ctx.textAlign = 'center';
  ctx.font = '700 12px system-ui, sans-serif';
  ctx.lineWidth = 3;
  ctx.strokeStyle = 'rgba(0,0,0,0.7)';
  ctx.fillStyle = c.col;
  ctx.strokeText(c.what, x, y - 26);
  ctx.fillText(c.what, x, y - 26);
  if (c.yaw !== null) {
    ctx.translate(x, y);
    ctx.rotate(c.yaw);
    ctx.beginPath();
    ctx.moveTo(0, -18); ctx.lineTo(12, 8); ctx.lineTo(0, 2); ctx.lineTo(-12, 8); ctx.closePath();
    ctx.shadowColor = c.col; ctx.shadowBlur = 10;
    ctx.stroke(); ctx.fill();
    ctx.setTransform(Math.min(2, devicePixelRatio || 1), 0, 0, Math.min(2, devicePixelRatio || 1), 0, 0);
    ctx.shadowBlur = 0;
  }
  ctx.font = '11px system-ui, sans-serif';
  ctx.fillStyle = 'rgba(255,244,220,0.85)';
  ctx.strokeText(c.sub, x, y + 26);
  ctx.fillText(c.sub, x, y + 26);
  ctx.restore();
}

// ---------------------------------------------------------------- damage numbers

// Floating numbers at the hit point, drifting up and fading. Hits on the same
// victim in quick succession (machinegun, lightning) add into one number.
const NUM_LIFE = 0.9;
let nums = []; // {key, w, p, dmg, age, el}
const numCol = (d) => (d >= 90 ? '#ff4040' : d >= 45 ? '#ff9a3a' : d >= 20 ? '#ffe14d' : '#ffffff');
export function damageNumber(key, w, p, dmg) {
  const n = nums.find((x) => x.key === key && x.w === w && x.age < 0.35);
  if (n) { n.dmg += dmg; n.p = p; n.age = 0; return; }
  const el = document.createElement('div');
  el.style.cssText = 'position:fixed;transform:translate(-50%,-50%);font:800 17px system-ui,sans-serif;pointer-events:none;text-shadow:0 1px 3px #000,0 0 2px #000;z-index:5';
  document.body.append(el);
  nums.push({ key, w, p, dmg, age: 0, el });
  if (nums.length > 24) nums.shift().el.remove();
}
// project(p) → screen [x, y] in CSS px, or null if behind the camera
export function drawDamageNumbers(dt, w, project) {
  nums = nums.filter((n) => {
    n.age += dt;
    if (n.age < NUM_LIFE) return true;
    n.el.remove();
    return false;
  });
  for (const n of nums) {
    const s = n.w === w && project(n.p);
    n.el.style.display = s ? 'block' : 'none';
    if (!s) continue;
    const f = n.age / NUM_LIFE;
    n.el.style.left = `${s[0]}px`;
    n.el.style.top = `${s[1] - 18 - 46 * f}px`;
    n.el.style.opacity = Math.min(1, 2.2 * (1 - f));
    n.el.style.color = numCol(n.dmg);
    n.el.style.scale = 1 + 0.35 * Math.max(0, 1 - n.age * 8) + Math.min(0.5, n.dmg / 200);
    n.el.textContent = Math.round(n.dmg);
  }
}

// ---------------------------------------------------------------- readouts

let lastHp = -1, lastAr = -1, lastLine = '';
export function drawStats(me, name) {
  const hp = Math.max(0, Math.round(me.hp));
  if (hp !== lastHp) {
    lastHp = hp;
    $('hpnum').textContent = hp;
    $('hpfill').style.width = `${Math.min(100, hp)}%`;
    $('hp').classList.toggle('low', hp < 30);
    $('hp').classList.toggle('mega', hp > 100);
  }
  const ar = Math.max(0, Math.round(me.armor || 0));
  if (ar !== lastAr) {
    lastAr = ar;
    $('arnum').textContent = ar;
    $('arnum').className = ar > 100 ? 'r' : ar > 0 ? 'y' : '';
  }
  const line = `<b>${esc(name)}</b> &nbsp;score <b>${me.score}</b> &nbsp;K <b>${me.kills || 0}</b> &nbsp;D <b>${me.deaths}</b>`;
  if (line !== lastLine) { lastLine = line; $('scoreline').innerHTML = line; }
}

// Minimap icon for item `kind` at canvas point q: health a green cross, mega a
// big blue disc, armour a shield-ish diamond, weapons a bright square, ammo a small one.
const ICON = { mh: '#5c8cff', ra: '#ff4a3a', ya: '#ffd23a', h: '#5cff8a', mg: '#ffc84d', sg: '#ff7340', rl: '#ff4d33', lg: '#8cbfff', rg: '#59f2ff' };
export function itemIcon(c, [x, y], kind) {
  const it = ITEMS[kind];
  c.fillStyle = ICON[kind] || ICON[it?.wep] || '#fff';
  c.strokeStyle = 'rgba(0,0,0,0.6)';
  c.lineWidth = 1;
  c.beginPath();
  if (kind === 'mh') c.arc(x, y, 5, 0, 7);
  else if (kind === 'h') { c.rect(x - 4, y - 1.5, 8, 3); c.rect(x - 1.5, y - 4, 3, 8); }
  else if (it?.type === 'armor') { c.moveTo(x, y - 5); c.lineTo(x + 4.5, y); c.lineTo(x, y + 5); c.lineTo(x - 4.5, y); c.closePath(); }
  else if (it?.type === 'weapon') c.rect(x - 4, y - 4, 8, 8);
  else c.rect(x - 2.5, y - 2.5, 5, 5);
  c.fill();
  if (it?.type !== 'health') c.stroke();
}

// ---------------------------------------------------------------- kill feed

// Small weapon silhouettes (28×12), filled with the weapon's colour.
const WEP_ICON = {
  mg: 'M2 4h16v4H2zM18 5h8v2h-8zM6 8h3v3H6z',
  sg: 'M2 4h12v4H2zM14 3.5h12v2H14zM14 6.5h12v2H14zM4 8h3v3H4z',
  rl: 'M3 3h20v6H3zM23 4h3v4h-3zM0 4h3v4H0zM8 9h3v2H8z',
  lg: 'M2 4h12v4H2zM14 5h4v2h-4zM20 1l-2 5h3l-2 5 5-6h-3l2-4zM5 8h3v3H5z',
  rg: 'M2 4h22v3H2zM4 7h18v1.5H4zM24 4.5h3v2h-3zM6 8.5h3v2.5H6z',
};
const wepIcon = (k) => `<svg class="wi" viewBox="0 0 28 12" role="img" aria-label="${esc(wepName(k))}"><title>${esc(wepName(k))}</title><path fill="${ICON[k] || '#fff'}" d="${WEP_ICON[k] || 'M2 4h24v4H2z'}"/></svg>`;

// Kill feed, newest on top, FEED_MAX lines that fade out over ~5 s (CSS).
// mode 0 full (frags, suicides, sprees, match notes, chat), 1 frags only
// (frags, suicides, sprees), 2 off.
const FEED_MAX = 5, FRAGS = new Set(['frag', 'suicide', 'spree']);
let feedMode = 0;
export function setFeedMode(m) {
  feedMode = m | 0;
  if (feedMode === 2) $('feed').replaceChildren();
  else if (feedMode === 1) for (const d of [...$('feed').children]) if (!FRAGS.has(d.dataset.kind)) d.remove();
}
export function addFeed(msg) {
  const kind = msg.kind || (msg.kill ? 'frag' : 'note');
  if (feedMode === 2 || (feedMode === 1 && !FRAGS.has(kind))) return;
  const d = document.createElement('div'), k = msg.kill;
  d.dataset.kind = kind;
  const who = (p) => `<b style="color:${esc(p.color)}">${esc(p.name)}</b>`;
  if (k?.a && k.wep === 'barrel') d.innerHTML = `${who(k.a)} ▸ ${who(k.v)} <span class="wep">(barrel)</span>`;
  else if (k?.a) d.innerHTML = `${who(k.a)} ${wepIcon(k.wep)} ${who(k.v)}`;
  else if (k) { d.className = 'self'; d.innerHTML = `${wepIcon(k.wep)} ${who(k.v)} <small>${/universe/.test(msg.text || '') ? 'shot in the back — the universe is round' : 'suicide'}</small>`; }
  else { d.className = kind === 'spree' ? 'spree' : 'note'; d.textContent = msg.text; }
  d.addEventListener('animationend', () => d.remove());
  const feed = $('feed');
  feed.prepend(d);
  while (feed.children.length > FEED_MAX) feed.lastChild.remove();
}

// rows: {name, color, score, kills, deaths, w, bot, me, team}; tsc: {red, blue}
// in team modes (grouped by team with the team score), else grouped by world
export function drawScores(show, rows, tsc = null) {
  const el = $('scores');
  el.style.display = show ? 'block' : 'none';
  if (!show) return;
  if (tsc) {
    el.innerHTML = `<table><tr><th>player</th><th>world</th><th>K</th><th>D</th><th>score</th></tr>${TEAMS.map((t) => {
      const mine = rows.filter((r) => r.team === t).sort((a, b) => b.score - a.score);
      return `<tr class="grp team" style="--tc:${TEAM[t].color}"><td colspan="4">${TEAM[t].name} team <span>${mine.length} player${mine.length === 1 ? '' : 's'}</span></td><td class="tsc">${tsc[t]}</td></tr>${mine.map((r) =>
        `<tr class="${r.me ? 'me' : ''}"><td style="color:${esc(r.color)}">${esc(r.name)}${r.bot ? ' <small>bot</small>' : ''}</td><td><small>${esc(WORLDS[r.w]?.name || '')}</small></td><td>${r.kills || 0}</td><td>${r.deaths}</td><td>${r.score}</td></tr>`).join('')}`;
    }).join('')}</table>`;
    return;
  }
  const groups = Object.values(WORLDS).map((W) => ({ W, rows: rows.filter((r) => r.w === W.key).sort((a, b) => b.score - a.score) })).filter((g) => g.rows.length);
  el.innerHTML = `<table><tr><th>player</th><th>K</th><th>D</th><th>score</th></tr>${groups.map(({ W, rows }) =>
    `<tr class="grp"><td colspan="4">${W.name} <span>K = ${fmtK(W)}</span></td></tr>${rows.map((r) =>
      `<tr class="${r.me ? 'me' : ''}"><td style="color:${esc(r.color)}">${esc(r.name)}${r.bot ? ' <small>bot</small>' : ''}</td><td>${r.kills || 0}</td><td>${r.deaths}</td><td>${r.score}</td></tr>`).join('')}`).join('')}</table>`;
}

export function showDeath(title, sub) {
  $('death-title').textContent = title;
  $('death-sub').textContent = sub;
  $('death').style.display = 'block';
}
export function deathCountdown(t, after = '') { $('death-count').textContent = t > 0 ? `respawning in ${t.toFixed(1)}` : after || ''; }
export function hideDeath() { $('death').style.display = 'none'; }
// Speedometer (toggle with `), horizontal speed in Quake units/s. Remembered per browser.
let speedoOn = false;
try { speedoOn = localStorage.getItem('hypo-speedo') === '1'; } catch { /* storage blocked */ }
export function toggleSpeedo() {
  speedoOn = !speedoOn;
  try { localStorage.setItem('hypo-speedo', speedoOn ? '1' : '0'); } catch { /* storage blocked */ }
}
// force: shown whatever the toggle says (the tutorial's movement station)
export function speedo(qu, force = false) {
  const el = $('speedo'), on = speedoOn || force;
  el.style.display = on ? 'block' : 'none';
  if (on) el.textContent = `${Math.round(qu)} ups`;
}

export function shield(a) { $('shield').style.opacity = a; }

// ---------------------------------------------------------------- label visibility

// Is camera-space point p (camera frame C in world v) hidden behind scenery?
// Samples the geodesic from the eye every ~0.1 player units (normalising a
// linear blend of the end points stays on the geodesic in all three models).
// Results are cached per key for a few frames; the last stretch is skipped so
// the label's own avatar never hides it.
const seen = new Map(), lhA = [0, 0, 0, 0], lhB = [0, 0, 0, 0], lhP = [0, 0, 0, 0];
export function labelHidden(key, v, C, p) {
  const now = performance.now(), c = seen.get(key);
  if (c && now - c.t < 120) return c.hidden;
  const sp = v.sp, sc = v.W.scale, a = posInto(lhA, C), b = sp.applyInto(lhB, C, p);
  const n = Math.min(240, Math.ceil(sp.dist(a, b) / (0.1 * sc)));
  let hidden = false;
  for (let i = 1; i < n - 1 && !hidden; i++) {
    const t = i / n;
    for (let k = 0; k < 4; k++) lhP[k] = a[k] * (1 - t) + b[k] * t;
    hidden = solidAt(sp, v.T, sp.normInto(lhP, lhP), sc);
  }
  if (c) { c.t = now; c.hidden = hidden; } else seen.set(key, { t: now, hidden });
  if (seen.size > 200) seen.clear();
  return hidden;
}
