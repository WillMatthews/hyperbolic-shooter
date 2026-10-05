// Lobby and match-flow UI (plain DOM): players with ready ticks and the host's
// crown, colour picker, match settings (editable by the host), chat, the
// start-world cards, READY / Start; while a match runs, its scoreboard with
// Join / Spectate; the countdown, the match clock and frag lead in the HUD;
// the intermission screen (podium, scoreboard with accuracy).
//
// The server sends the whole lobby as {t:'lobby'} (see match.js); this module
// keeps the latest in M and re-renders. game.js reacts to role/phase changes.

import { WORLDS, fmtK } from './geom.js';
import { ARSENAL_ORDER, ARSENAL } from './shared.js';
import { MODES, SKILLS, DEFAULT_SETTINGS, rulesOf } from './modes.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const clock = (ms) => { const s = Math.ceil(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const name = (p) => `<b style="color:${esc(p.color)}">${esc(p.name)}</b>`;

// latest lobby state; until: performance.now() when the phase ends
export const M = { phase: 'lobby', settings: { ...DEFAULT_SETTINGS }, host: 0, clients: [], board: null, results: null, world: 'E', colors: [], until: 0, live: 0 };
let G = null; // {myId(), net(msg), inGame(), resume()}

const FIELDS = [
  { k: 'mode', label: 'mode', opts: Object.entries(MODES).map(([k, m]) => [k, m.name]) },
  { k: 'fragLimit', label: 'frag limit', opts: [[0, 'none'], 5, 10, 15, 20, 25, 30, 50].map((o) => (Array.isArray(o) ? o : [o, o])) },
  { k: 'timeLimit', label: 'time limit', opts: [[0, 'none'], 2, 5, 10, 15, 20, 30].map((o) => (Array.isArray(o) ? o : [o, `${o} min`])) },
  { k: 'world', label: 'start world', opts: [['random', 'random'], ...Object.values(WORLDS).map((w) => [w.key, w.name])] },
  { k: 'bots', label: 'bots', check: true },
  { k: 'botCount', label: 'bots per occupied world', opts: [1, 2, 3, 4, 5, 6].map((n) => [n, n]) },
  { k: 'botSkill', label: 'bot skill', opts: SKILLS.map((s, i) => [i + 1, `${i + 1} · ${s}`]) },
  { k: 'items', label: 'items', check: true },
];

export function initLobby(ctx) {
  G = ctx;
  $('lb-settings').innerHTML = FIELDS.map((f) => `<label class="lset"><span>${f.label}</span>${f.check
    ? `<input type="checkbox" id="ls-${f.k}">`
    : `<select id="ls-${f.k}">${f.opts.map(([v, t]) => `<option value="${esc(v)}">${esc(t)}</option>`).join('')}</select>`}</label>`).join('') + '<div id="lb-blurb"></div>';
  for (const f of FIELDS) {
    const el = $(`ls-${f.k}`);
    el.onchange = () => G.net({ t: 'settings', s: { [f.k]: f.check ? el.checked : el.value } });
  }
  $('ready').onclick = () => G.net({ t: 'ready', on: !me()?.ready });
  $('lb-start').onclick = () => G.net({ t: 'start' });
  $('sitout').onchange = () => G.net({ t: 'sitout', on: $('sitout').checked });
  $('lb-say').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    const text = e.target.value.trim();
    if (text) G.net({ t: 'chat', text });
    e.target.value = '';
  });
  $('lb-actions-match').addEventListener('click', (e) => {
    const a = e.target.closest('button')?.dataset.act;
    if (a === 'resume') G.resume();
    else if (a === 'play') G.net({ t: 'play', w: G.inGame() ? G.world() : undefined });
    else if (a === 'spectate') G.net({ t: 'spectate' });
  });
  $('lb-board').addEventListener('click', (e) => {
    const id = e.target.closest('[data-kick]')?.dataset.kick;
    if (id) G.net({ t: 'kick', id: +id });
  });
  setInterval(tickMenu, 250);
}

const me = () => M.clients.find((c) => c.id === G?.myId());
export const myRole = () => me()?.role || 'lobby';
export const isHost = () => M.host === G?.myId();
export const frozen = () => M.phase === 'countdown' || M.phase === 'intermission';
export const left = () => Math.max(0, M.until - performance.now());

// A world card was clicked: the host picks the start world; during a match, a
// waiting player joins in that world.
export function pickWorld(key) {
  if (M.phase === 'lobby') { if (isHost()) G.net({ t: 'settings', s: { world: key } }); }
  else if (myRole() !== 'player' && M.phase !== 'intermission') G.net({ t: 'play', w: key });
}

export function onLobby(msg) {
  const prev = M.phase;
  Object.assign(M, msg, { until: performance.now() + (msg.left || 0) });
  if (prev !== 'live' && M.phase === 'live') M.live = performance.now();
  render();
  return prev;
}

export const refresh = () => render();

export function onChat(msg) {
  const box = $('lb-chat'), d = document.createElement('div');
  if (msg.sys) { d.className = 'sys'; d.textContent = msg.text; } // joins and leaves
  else { d.innerHTML = `${name(msg)} <span></span>`; d.lastChild.textContent = msg.text; }
  box.append(d);
  while (box.children.length > 60) box.firstChild.remove();
  box.scrollTop = box.scrollHeight;
}

// ---------------------------------------------------------------- lobby screen

function render() {
  if (!G) return;
  const mine = me(), host = isHost(), inMatch = M.phase !== 'lobby';
  $('lobby').classList.toggle('inmatch', inMatch);
  $('lobby').classList.toggle('host', host);

  // players
  $('lb-players').innerHTML = M.clients.map((c) => `<div class="lp${c.id === mine?.id ? ' me' : ''}">
    <span class="crown" title="host">${c.id === M.host ? '♛' : ''}</span>${name(c)}
    <span class="st">${inMatch ? ({ player: 'playing', spec: 'watching', lobby: 'waiting' })[c.role] : c.sitOut ? 'sitting out' : c.ready ? '<i class="tick">✓</i>' : '<i class="no">not ready</i>'}</span></div>`).join('');
  const taken = new Set(M.clients.filter((c) => c.id !== mine?.id).map((c) => c.color));
  $('lb-colors').innerHTML = M.colors.map((c) => `<button class="sw${c === mine?.color ? ' on' : ''}" style="background:${esc(c)}" data-c="${esc(c)}" ${taken.has(c) ? 'disabled title="taken"' : ''}></button>`).join('');
  for (const b of $('lb-colors').children) b.onclick = () => G.net({ t: 'color', c: b.dataset.c });

  // settings
  const s = M.settings;
  for (const f of FIELDS) {
    const el = $(`ls-${f.k}`);
    if (f.check) el.checked = !!s[f.k];
    else {
      if (![...el.options].some((o) => o.value === String(s[f.k]))) el.add(new Option(f.k === 'timeLimit' ? `${s[f.k]} min` : String(s[f.k]), s[f.k]));
      el.value = String(s[f.k]);
    }
    el.disabled = !host || inMatch;
  }
  const r = rulesOf(s);
  if (r.items === false) { $('ls-items').checked = false; $('ls-items').disabled = true; }
  $('ls-botCount').disabled ||= !s.bots;
  $('ls-botSkill').disabled ||= !s.bots;
  $('lb-blurb').textContent = r.blurb || '';
  $('lb-hostnote').textContent = host ? (inMatch ? '(next match)' : '(you are host)') : `(host: ${M.clients.find((c) => c.id === M.host)?.name || '—'})`;

  $('lb-worldnote').textContent = inMatch ? 'click a world to join the match there' : s.world === 'random' ? 'start world: random' : host ? 'click a world to start there' : '';

  // actions
  const going = M.clients.filter((c) => !c.sitOut), waiting = going.filter((c) => !c.ready).length;
  $('ready').classList.toggle('on', !!mine?.ready);
  $('ready').textContent = mine?.ready ? (waiting ? `READY ✓ — waiting for ${waiting}` : 'READY ✓') : 'READY';
  $('sitout').checked = !!mine?.sitOut;
  $('lb-start').style.display = host ? '' : 'none';

  // match in progress
  const role = myRole();
  const btn = (act, t, cls = '') => `<button data-act="${act}" class="${cls}">${t}</button>`;
  $('lb-actions-match').innerHTML = M.phase === 'intermission' ? '' : role === 'player'
    ? btn('resume', '▶ Resume', 'big') + btn('spectate', 'Spectate')
    : role === 'spec' ? btn('resume', '▶ Back to watching', 'big') + btn('play', 'Join match')
      : btn('play', '▶ Join match', 'big') + btn('spectate', 'Spectate');
  $('lb-board').innerHTML = inMatch ? boardHTML(M.board || [], host) : '';
  if (M.phase === 'intermission' && M.results) showResults();
  else $('inter').hidden = true;
  tickMenu();
}

function boardHTML(rows, host) {
  rows = [...rows].sort((a, b) => b.score - a.score || a.deaths - b.deaths);
  return `<table><tr><th>player</th><th>world</th><th>K</th><th>D</th><th>score</th>${host ? '<th></th>' : ''}</tr>${rows.map((r) =>
    `<tr${r.id === G.myId() ? ' class="me"' : ''}><td>${name(r)}${r.bot ? ' <small>bot</small>' : ''}</td><td>${esc(WORLDS[r.w]?.name || '')}</td><td>${r.kills}</td><td>${r.deaths}</td><td>${r.score}</td>${host ? `<td>${r.bot ? `<button class="kick" data-kick="${r.id}" title="kick bot">✕</button>` : ''}</td>` : ''}</tr>`).join('')}</table>`;
}

function matchLine() {
  const s = M.settings, r = rulesOf(s), t = M.phase === 'live' && Number.isFinite(M.until) && s.timeLimit ? ` · ${clock(left())} left` : '';
  const lim = [s.fragLimit && `${s.fragLimit} frags`, s.timeLimit && `${s.timeLimit} min`].filter(Boolean).join(' / ');
  return `<b>${M.phase === 'countdown' ? 'Match starting' : M.phase === 'intermission' ? 'Intermission' : 'Match in progress'}</b> — ${esc(r.name)} · ${esc(WORLDS[M.world]?.name || '')} · ${lim || 'no limit'}${t}`;
}

// the clock in the menu banner and on the intermission screen
function tickMenu() {
  if (!G) return;
  // world cards (built asynchronously by menu.js): the start world
  const sel = M.phase !== 'lobby' ? M.world : M.settings.world;
  for (const el of document.querySelectorAll('#worlds .world')) el.classList.toggle('sel', el.dataset.key === sel);
  if (M.phase !== 'lobby') $('lb-banner').innerHTML = matchLine();
  if (M.phase === 'intermission') $('inter-count').textContent = `back to the lobby in ${Math.ceil(left() / 1000)}`;
}

// ---------------------------------------------------------------- intermission

function showResults() {
  const R = M.results, rows = R.rows, el = $('inter');
  el.hidden = false;
  const pod = [rows[1], rows[0], rows[2]].map((r, i) => r ? `<div class="pod p${[2, 1, 3][i]}"><div class="pn">${name(r)}</div><div class="ps">${r.score}</div><div class="pb">${[2, 1, 3][i]}</div></div>` : '<div class="pod"></div>').join('');
  const used = ARSENAL_ORDER.filter((k) => rows.some((r) => r.acc[k]?.[1]));
  const acc = (r, k) => { const a = r.acc[k]; return a?.[1] ? `${Math.round((100 * a[0]) / a[1])}%<small>${a[0]}/${a[1]}</small>` : '—'; };
  $('inter-title').textContent = rows[0] ? `${rows[0].name} wins${R.why === 'time' ? ' on time' : ''}` : 'Match over';
  $('inter-title').style.color = rows[0]?.color || '';
  $('inter-pod').innerHTML = pod;
  $('inter-table').innerHTML = `<table><tr><th>#</th><th>player</th><th>score</th><th>K</th><th>D</th><th>best spree</th>${used.map((k) => `<th title="${esc(ARSENAL[k].name)} accuracy">${k.toUpperCase()}</th>`).join('')}</tr>${rows.map((r, i) =>
    `<tr${r.id === G.myId() ? ' class="me"' : ''}><td>${i + 1}</td><td>${name(r)}${r.bot ? ' <small>bot</small>' : ''}</td><td>${r.score}</td><td>${r.kills}</td><td>${r.deaths}</td><td>${r.best}</td>${used.map((k) => `<td>${acc(r, k)}</td>`).join('')}</tr>`).join('')}</table>`;
  tickMenu();
}

// ---------------------------------------------------------------- in-game HUD

let lastHud = '', lastCd = '';
// rows: everyone in the match {id, name, color, score}; meId: mine or 0 (spectating)
export function drawMatchHud(rows, meId) {
  let html = '';
  if (M.phase === 'live' || M.phase === 'countdown') {
    const s = M.settings, t = M.phase === 'live' && s.timeLimit ? left() : null;
    const sorted = [...rows].sort((a, b) => b.score - a.score);
    const top = sorted[0], mine = rows.find((r) => r.id === meId);
    let lead = '';
    if (top && mine) lead = top.id === meId
      ? `You lead ${mine.score}${sorted[1] ? ` · next: ${name(sorted[1])} ${sorted[1].score}` : ''}`
      : `Leader: ${name(top)} ${top.score} · You ${mine.score}`;
    else if (top) lead = `Leader: ${name(top)} ${top.score}`;
    const lim = s.fragLimit ? ` <small>/ ${s.fragLimit}</small>` : '';
    html = `${t !== null ? `<b class="${t < 10500 ? 'low' : ''}">${clock(t)}</b>` : ''}<div>${lead}${lead ? lim : ''}</div>`;
  }
  if (html !== lastHud) { lastHud = html; $('mtimer').innerHTML = html; }
  // countdown: PREPARE, 3, 2, 1, then FIGHT! for a second
  let cd = '';
  if (M.phase === 'countdown') { const s = Math.ceil(left() / 1000); cd = s > 3 ? 'PREPARE' : String(s); }
  else if (M.phase === 'live' && performance.now() - M.live < 1000) cd = 'FIGHT!';
  if (cd !== lastCd) {
    lastCd = cd;
    const el = $('countdown');
    el.textContent = cd;
    el.className = `hud${cd === 'FIGHT!' ? ' fight' : ''}`;
    el.style.animation = 'none'; void el.offsetWidth; el.style.animation = '';
  }
}
