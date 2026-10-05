// HUD: crosshair, hit markers, damage-direction arcs (one 2D overlay canvas),
// floating damage numbers, HP/score readout, kill feed, scoreboard, death screen, spawn shield, and
// the line-of-sight test that hides floating labels behind scenery.

import { WORLDS, solidAt, pos, fmtK } from './geom.js';
import { ARSENAL, ITEMS } from './shared.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const fx = $('hudfx'), ctx = fx.getContext('2d');

export const wepName = (k) => ARSENAL[k]?.name || String(k || '');

// ---------------------------------------------------------------- overlay

let hitT = 9, hitKill = false;
let hurts = []; // {w, p, age}: world point the damage came from

export function hitMarker(kill) {
  hitKill = kill || (hitKill && hitT < 0.5); // a plain hit doesn't cancel a kill marker
  hitT = 0;
}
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
  hitT += dt;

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

  // crosshair, blooming open after a shot
  const gap = 4 + 9 * recoil, len = 6;
  ctx.lineCap = 'butt';
  for (const [w, col] of [[4, 'rgba(0,0,0,0.45)'], [2, 'rgba(255,244,220,0.92)']]) {
    ctx.strokeStyle = col;
    ctx.lineWidth = w;
    ctx.beginPath();
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      ctx.moveTo(cx + dx * gap, cy + dy * gap);
      ctx.lineTo(cx + dx * (gap + len), cy + dy * (gap + len));
    }
    ctx.stroke();
  }
  ctx.fillStyle = 'rgba(255,244,220,0.9)';
  ctx.fillRect(cx - 1, cy - 1, 2, 2);

  // hit marker: an X, red and bigger on a kill
  const life = hitKill ? 0.5 : 0.25;
  if (hitT < life) {
    const al = 1 - hitT / life, s0 = hitKill ? 9 : 6, s1 = s0 + (hitKill ? 9 : 5) + 4 * (hitT / life);
    for (const [w, col] of [[hitKill ? 6 : 4, `rgba(0,0,0,${0.4 * al})`], [hitKill ? 3.5 : 2, hitKill ? `rgba(255,50,50,${al})` : `rgba(255,255,255,${al})`]]) {
      ctx.strokeStyle = col;
      ctx.lineWidth = w;
      ctx.beginPath();
      for (const [dx, dy] of [[1, 1], [-1, 1], [1, -1], [-1, -1]]) {
        ctx.moveTo(cx + dx * s0 * 0.707, cy + dy * s0 * 0.707);
        ctx.lineTo(cx + dx * s1 * 0.707, cy + dy * s1 * 0.707);
      }
      ctx.stroke();
    }
  }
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

export function addFeed(msg) {
  const d = document.createElement('div'), k = msg.kill;
  if (k) {
    const who = (p) => `<b style="color:${esc(p.color)}">${esc(p.name)}</b>`;
    d.innerHTML = k.a && k.wep === 'barrel'
      ? `${who(k.a)} ▸ ${who(k.v)} <span class="wep">(barrel)</span>`
      : k.a
      ? `${who(k.a)} <span class="wep">${esc(wepName(k.wep))}</span> ${who(k.v)}`
      : `<span class="wep">${esc(wepName(k.wep))}</span> ${who(k.v)}`;
  } else {
    d.className = 'note';
    d.textContent = msg.text;
  }
  const feed = $('feed');
  feed.prepend(d);
  while (feed.children.length > 6) feed.lastChild.remove();
}

// rows: {name, color, score, kills, deaths, w, bot, me}
export function drawScores(show, rows) {
  const el = $('scores');
  el.style.display = show ? 'block' : 'none';
  if (!show) return;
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
export function speedo(qu) {
  const el = $('speedo');
  el.style.display = speedoOn ? 'block' : 'none';
  if (speedoOn) el.textContent = `${Math.round(qu)} ups`;
}

export function shield(a) { $('shield').style.opacity = a; }

// ---------------------------------------------------------------- label visibility

// Is camera-space point p (camera frame C in world v) hidden behind scenery?
// Samples the geodesic from the eye every ~0.1 player units (normalising a
// linear blend of the end points stays on the geodesic in all three models).
// Results are cached per key for a few frames; the last stretch is skipped so
// the label's own avatar never hides it.
const seen = new Map();
export function labelHidden(key, v, C, p) {
  const now = performance.now(), c = seen.get(key);
  if (c && now - c.t < 120) return c.hidden;
  const sp = v.sp, sc = v.W.scale, a = pos(C), b = sp.apply(C, p);
  const n = Math.min(240, Math.ceil(sp.dist(a, b) / (0.1 * sc)));
  let hidden = false;
  for (let i = 1; i < n - 1 && !hidden; i++) {
    const t = i / n;
    hidden = solidAt(sp, v.T, sp.norm(a.map((x, k) => x * (1 - t) + b[k] * t)), sc);
  }
  seen.set(key, { t: now, hidden });
  if (seen.size > 200) seen.clear();
  return hidden;
}
