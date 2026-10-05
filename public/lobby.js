// Lobby and match-flow UI (plain DOM): players with ready ticks and the host's
// crown, colour picker, team picker (team modes), match settings (editable by
// the host; each shows only for the modes it applies to), chat, the
// start-world cards, READY / Start; while a match runs, its scoreboard with
// Join / Spectate; the countdown, the match clock and frag lead in the HUD;
// the intermission screen (podium, scoreboard with accuracy).
//
// The server sends the whole lobby as {t:'lobby'} (see match.js); this module
// keeps the latest in M and re-renders. game.js reacts to role/phase changes.

import { WORLDS, fmtK } from './geom.js';
import { ARSENAL_ORDER, ARSENAL } from './shared.js';
import { MODES, SKILLS, DEFAULT_SETTINGS, rulesOf, TEAM, TEAMS, teamsOn, ctfOn } from './modes.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const clock = (ms) => { const s = Math.ceil(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const name = (p) => `<b style="color:${esc(p.color)}">${esc(p.name)}</b>`;

// latest lobby state; until: performance.now() when the phase ends
export const M = { phase: 'lobby', settings: { ...DEFAULT_SETTINGS }, host: 0, clients: [], board: null, results: null, world: 'E', colors: [], until: 0, live: 0 };
let G = null; // {myId(), net(msg), inGame(), resume()}

const lim = (a) => a.map((o) => (Array.isArray(o) ? o : [o, o]));
const worldOpts = Object.values(WORLDS).map((w) => [w.key, w.name]);
// when(settings): whether the field applies (hidden otherwise)
const FIELDS = [
  { k: 'mode', label: 'mode', opts: Object.entries(MODES).map(([k, m]) => [k, m.name]) },
  { k: 'fragLimit', label: 'frag limit', opts: lim([[0, 'none'], 5, 10, 15, 20, 25, 30, 50]), when: (s) => !teamsOn(s) },
  { k: 'teamFragLimit', label: 'team frag limit', opts: lim([[0, 'none'], 10, 20, 30, 50, 75, 100]), when: (s) => teamsOn(s) && !ctfOn(s) },
  { k: 'capLimit', label: 'capture limit', opts: lim([[0, 'none'], 1, 2, 3, 5, 7, 10]), when: ctfOn },
  { k: 'redBase', label: 'red base', opts: worldOpts, when: ctfOn },
  { k: 'blueBase', label: 'blue base', opts: worldOpts, when: ctfOn },
  { k: 'friendlyFire', label: 'friendly fire', check: true, when: teamsOn },
  { k: 'timeLimit', label: 'time limit', opts: lim([[0, 'none'], 2, 5, 10, 15, 20, 30]).map(([v, t]) => [v, v ? `${t} min` : t]) },
  { k: 'world', label: 'start world', opts: [['random', 'random'], ...worldOpts], when: (s) => !ctfOn(s) },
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
  $('lb-team').addEventListener('click', (e) => {
    const t = e.target.closest('button')?.dataset.team;
    if (t) G.net({ t: 'team', team: t });
  });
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

  // players (team modes: each one's side, or their pick before the match)
  const teams = teamsOn(M.settings);
  const side = (c) => {
    const t = inMatch ? c.team : c.pick;
    return teams && t ? `<span class="tm" style="--tc:${TEAM[t]?.color || 'var(--dim)'}">${TEAM[t]?.name || 'auto'}</span>` : '';
  };
  $('lb-players').innerHTML = M.clients.map((c) => `<div class="lp${c.id === mine?.id ? ' me' : ''}">
    <span class="crown" title="host">${c.id === M.host ? '♛' : ''}</span>${name(c)}${side(c)}
    <span class="st">${inMatch ? ({ player: 'playing', spec: 'watching', lobby: 'waiting' })[c.role] : c.sitOut ? 'sitting out' : c.ready ? '<i class="tick">✓</i>' : '<i class="no">not ready</i>'}</span></div>`).join('');
  const taken = new Set(M.clients.filter((c) => c.id !== mine?.id).map((c) => c.color));
  $('lb-colors').innerHTML = M.colors.map((c) => `<button class="sw${c === mine?.color ? ' on' : ''}" style="background:${esc(c)}" data-c="${esc(c)}" ${taken.has(c) ? 'disabled title="taken"' : ''}></button>`).join('');
  for (const b of $('lb-colors').children) b.onclick = () => G.net({ t: 'color', c: b.dataset.c });
  const pick = mine?.pick || 'auto';
  $('lb-team').hidden = !teams;
  $('lb-team').innerHTML = teams ? `<span>team</span>${['red', 'auto', 'blue'].map((t) =>
    `<button data-team="${t}" class="${pick === t ? 'on' : ''}" style="--tc:${TEAM[t]?.color || '#fff4dc'}" ${inMatch ? 'disabled' : ''}>${TEAM[t]?.name || 'Auto'}</button>`).join('')}<small>${inMatch ? '' : 'auto joins the smaller side; bots fill in'}</small>` : '';

  // settings
  const s = M.settings;
  for (const f of FIELDS) {
    const el = $(`ls-${f.k}`);
    el.parentElement.style.display = !f.when || f.when(s) ? '' : 'none';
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

  $('lb-worldnote').textContent = ctfOn(s) ? `CTF: red spawns and keeps its flag in ${WORLDS[s.redBase]?.name}, blue in ${WORLDS[s.blueBase]?.name}`
    : inMatch ? 'click a world to join the match there' : s.world === 'random' ? 'start world: random' : host ? 'click a world to start there' : '';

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
  const row = (r) => `<tr${r.id === G.myId() ? ' class="me"' : ''}><td>${name(r)}${r.bot ? ' <small>bot</small>' : ''}</td><td>${esc(WORLDS[r.w]?.name || '')}</td><td>${r.kills}</td><td>${r.deaths}</td><td>${r.score}</td>${host ? `<td>${r.bot ? `<button class="kick" data-kick="${r.id}" title="kick bot">✕</button>` : ''}</td>` : ''}</tr>`;
  const head = `<tr><th>player</th><th>world</th><th>K</th><th>D</th><th>score</th>${host ? '<th></th>' : ''}</tr>`;
  if (!teamsOn(M.settings)) return `<table>${head}${rows.map(row).join('')}</table>`;
  return `<table>${head}${TEAMS.map((t) => `<tr class="grp" style="--tc:${TEAM[t].color}"><td colspan="4">${TEAM[t].name} team</td><td>${M.teamScore?.[t] ?? 0}</td>${host ? '<td></td>' : ''}</tr>${rows.filter((r) => r.team === t).map(row).join('')}`).join('')}</table>`;
}

function matchLine() {
  const s = M.settings, r = rulesOf(s), t = M.phase === 'live' && Number.isFinite(M.until) && s.timeLimit ? ` · ${clock(left())} left` : '';
  const goal = ctfOn(s) ? s.capLimit && `${s.capLimit} captures` : teamsOn(s) ? s.teamFragLimit && `${s.teamFragLimit} team frags` : s.fragLimit && `${s.fragLimit} frags`;
  const lim = [goal, s.timeLimit && `${s.timeLimit} min`].filter(Boolean).join(' / ');
  const where = ctfOn(s) ? `red ${esc(WORLDS[s.redBase]?.name || '')} / blue ${esc(WORLDS[s.blueBase]?.name || '')}` : esc(WORLDS[M.world]?.name || '');
  const score = teamsOn(s) && M.teamScore ? ` · <span style="color:${TEAM.red.color}">${M.teamScore.red}</span>–<span style="color:${TEAM.blue.color}">${M.teamScore.blue}</span>` : '';
  return `<b>${M.phase === 'countdown' ? 'Match starting' : M.phase === 'intermission' ? 'Intermission' : 'Match in progress'}</b> — ${esc(r.name)} · ${where} · ${lim || 'no limit'}${score}${t}`;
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
  if (R.teams) {
    const w = R.win, o = w === 'red' ? 'blue' : 'red';
    $('inter-title').textContent = w ? `${TEAM[w].name} team wins ${R.teams[w]}–${R.teams[o]}${R.why === 'time' ? ' on time' : ''}` : `Draw ${R.teams.red}–${R.teams.blue}`;
    $('inter-title').style.color = w ? TEAM[w].color : '';
  } else {
    $('inter-title').textContent = rows[0] ? `${rows[0].name} wins${R.why === 'time' ? ' on time' : ''}` : 'Match over';
    $('inter-title').style.color = rows[0]?.color || '';
  }
  $('inter-pod').innerHTML = pod;
  const caps = R.mode === 'ctf';
  const head = `<tr><th>#</th><th>player</th><th>score</th>${caps ? '<th>caps</th>' : ''}<th>K</th><th>D</th><th>best spree</th>${used.map((k) => `<th title="${esc(ARSENAL[k].name)} accuracy">${k.toUpperCase()}</th>`).join('')}</tr>`;
  const row = (r, i) => `<tr${r.id === G.myId() ? ' class="me"' : ''}><td>${i + 1}</td><td>${name(r)}${r.bot ? ' <small>bot</small>' : ''}</td><td>${r.score}</td>${caps ? `<td>${r.caps || 0}</td>` : ''}<td>${r.kills}</td><td>${r.deaths}</td><td>${r.best}</td>${used.map((k) => `<td>${acc(r, k)}</td>`).join('')}</tr>`;
  const cols = 6 + (caps ? 1 : 0) + used.length;
  $('inter-table').innerHTML = R.teams
    ? `<table>${head}${TEAMS.map((t) => `<tr class="grp" style="--tc:${TEAM[t].color}"><td colspan="${cols}">${TEAM[t].name} team · ${R.teams[t]}</td></tr>${rows.filter((r) => r.team === t).map(row).join('')}`).join('')}</table>`
    : `<table>${head}${rows.map(row).join('')}</table>`;
  tickMenu();
}

// ---------------------------------------------------------------- in-game HUD

let lastHud = '', lastCd = '';
// rows: everyone in the match {id, name, color, score}; meId: mine or 0 (spectating);
// team: in team modes {tsc: {red, blue}, myTeam, flags: [{t, s, text}] (CTF)}
export function drawMatchHud(rows, meId, team = null) {
  let html = '';
  if (team && (M.phase === 'live' || M.phase === 'countdown')) {
    const s = M.settings, t = M.phase === 'live' && s.timeLimit ? left() : null, goal = ctfOn(s) ? s.capLimit : s.teamFragLimit;
    const side = (k) => `<span class="ts${team.myTeam === k ? ' mine' : ''}" style="--tc:${TEAM[k].color}">${team.tsc[k]}</span>`;
    const flags = team.flags ? `<div class="flags">${team.flags.map((f) => `<span class="fs ${f.s}" style="--tc:${TEAM[f.t].color}"><i>⚑</i>${esc(f.text)}</span>`).join('')}</div>` : '';
    html = `${t !== null ? `<b class="${t < 10500 ? 'low' : ''}">${clock(t)}</b>` : ''}<div class="teams">${side('red')}<small>${goal ? `to ${goal}` : ''}</small>${side('blue')}</div>${flags}`;
  } else if (M.phase === 'live' || M.phase === 'countdown') {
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
