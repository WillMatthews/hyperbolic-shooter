// Match flow: lobby → countdown → live → intermission → lobby. One match spans
// every world. `clients` holds every connection (human); a client is in
// `players` (the snapshot, the bots' targets, damage) only while it plays.
// Roles: 'lobby' (pre-game, or waiting to join a running match), 'player',
// 'spec' (spectating: gets snapshots, isn't in them, can't be hit).
//
// The first human is the host (settings, start, kick bots); when the host
// leaves, the longest-connected human takes over. The match starts when every
// human who isn't sitting out is ready, or when the host presses Start. After
// the intermission everyone goes back to the lobby un-readied (no auto-restart:
// the lobby is where settings and colours change).
//
// Everything a lobby needs goes out as one {t:'lobby'} message on every change
// and once a second while a match runs (time left, scoreboard).

import { WORLDS } from './public/geom.js';
import { DEFAULT_SETTINGS, cleanSettings, rulesOf, applyRules, itemsOn } from './public/modes.js';

const COUNTDOWN = 5000, INTERMISSION = 12000; // ms
const CHAT_MAX = 160, CHAT_BURST = 3, CHAT_EVERY = 1500; // chars; messages, ms per refill
const END_CALLS = [[60, 'cd1min'], [30, 'cd30sec'], ...Array.from({ length: 10 }, (_, i) => [10 - i, `cd${10 - i}`])];

// Shots and hits per weapon, for the end-of-match accuracy table.
export function tally(p, wep, shots, hits) {
  const a = ((p.acc ||= {})[wep] ||= [0, 0]);
  a[0] += hits; a[1] += shots;
}

export function createMatch({ clients, players, colors, send, toAll, broadcast, feed, spawn, unspawn, bots, pickups, announcer, barrels }) {
  let phase = 'lobby', phaseEnd = 0, host = null, startWorld = 'E', results = null, lastSync = 0;
  let settings = { ...DEFAULT_SETTINGS, botSkill: bots.defaultSkill };
  const cut = {}; // world → bots the host kicked this match
  const called = new Set();
  const humans = () => [...clients.values()];
  const left = () => (phase === 'lobby' ? 0 : Math.max(0, phaseEnd - Date.now()));
  const rules = () => rulesOf(settings);

  const board = () => [...players.values()].map((p) => ({ id: p.id, name: p.name, color: p.color, bot: !!p.bot, score: p.score, kills: p.kills || 0, deaths: p.deaths || 0, w: p.w }));
  function state() {
    return {
      t: 'lobby', phase, left: left(), host, settings, world: startWorld, colors,
      clients: humans().map((c) => ({ id: c.id, name: c.name, color: c.color, ready: !!c.ready, role: c.role, sitOut: !!c.sitOut })),
      board: phase === 'lobby' ? null : board(), results: phase === 'intermission' ? results : null,
    };
  }
  const sync = () => { lastSync = Date.now(); toAll(state()); };

  function electHost() {
    if (!clients.has(host)) host = clients.keys().next().value ?? null;
  }

  // ---- phases

  function start() {
    if (phase !== 'lobby') return;
    const going = humans().filter((c) => !c.sitOut);
    if (!going.length) return;
    applyRules(settings);
    const keys = Object.keys(WORLDS);
    startWorld = settings.world === 'random' ? keys[Math.floor(Math.random() * keys.length)] : settings.world;
    for (const k of Object.keys(cut)) delete cut[k];
    called.clear();
    results = null;
    pickups.reset(itemsOn(settings));
    barrels?.reset();
    bots.setSkill(settings.botSkill);
    announcer.reset();
    phase = 'countdown';
    phaseEnd = Date.now() + COUNTDOWN;
    for (const c of humans()) {
      c.ready = false;
      if (c.sitOut) { c.role = 'spec'; send(c.ws, { t: 'spectate' }); }
      else spawn(c, startWorld, phaseEnd);
    }
    feed(`${rules().name} in ${WORLDS[startWorld].name.toLowerCase()} space — frag limit ${settings.fragLimit || 'none'}, time limit ${settings.timeLimit ? `${settings.timeLimit} min` : 'none'}`);
    sync();
  }

  function goLive() {
    phase = 'live';
    phaseEnd = settings.timeLimit ? Date.now() + settings.timeLimit * 60000 : Infinity;
    broadcast({ t: 'announce', key: 'fight', sys: true });
    sync();
  }

  // Rank: score, then fewer deaths, then more kills.
  const rank = (a, b) => b.score - a.score || a.deaths - b.deaths || b.kills - a.kills;
  function end(why) {
    if (phase !== 'live' && phase !== 'countdown') return;
    phase = 'intermission';
    phaseEnd = Date.now() + INTERMISSION;
    const list = [...players.values()].sort((a, b) => rank({ score: a.score, deaths: a.deaths || 0, kills: a.kills || 0 }, { score: b.score, deaths: b.deaths || 0, kills: b.kills || 0 }));
    results = {
      why, mode: settings.mode,
      rows: list.map((p) => ({ id: p.id, name: p.name, color: p.color, bot: !!p.bot, score: p.score, kills: p.kills || 0, deaths: p.deaths || 0, best: p.best || 0, acc: p.acc || {} })),
    };
    const win = list[0];
    if (win) feed(`${win.name} wins the match${why === 'frags' ? '' : ' on time'}`);
    list.forEach((p, i) => {
      if (p.bot) return;
      const key = i === 0 ? 'winner' : i === list.length - 1 && list.length > 2 ? 'last_place' : 'lost_match';
      send(p.ws, { t: 'announce', key, sys: true, to: p.id });
    });
    sync();
  }

  function toLobby() {
    phase = 'lobby';
    phaseEnd = 0;
    for (const c of humans()) {
      if (c.role === 'player') unspawn(c, true);
      c.role = 'lobby';
      c.ready = false;
    }
    applyRules(DEFAULT_SETTINGS);
    sync();
  }

  function tryStart() {
    const going = humans().filter((c) => !c.sitOut);
    if (phase === 'lobby' && going.length && going.every((c) => c.ready)) start();
  }

  // ---- api

  return {
    get phase() { return phase; },
    get settings() { return settings; },
    rules,
    live: () => phase === 'live',
    // bots per world that has a human player in it
    botCount: (w) => (settings.bots ? Math.max(0, settings.botCount - (cut[w] || 0)) : 0),

    join(c) {
      const used = new Set(humans().map((x) => x.color));
      c.color = colors.find((x) => !used.has(x)) || colors[c.id % colors.length];
      c.role = 'lobby';
      c.ready = false;
      c.chat = { tok: CHAT_BURST, t: Date.now() };
      clients.set(c.id, c);
      electHost();
      sync();
    },

    leave(c) {
      clients.delete(c.id);
      if (players.has(c.id)) unspawn(c, true);
      electHost();
      if (!clients.size) settings = { ...DEFAULT_SETTINGS, botSkill: bots.defaultSkill }; // an empty server starts fresh
      if (phase !== 'lobby' && ![...players.values()].some((p) => !p.bot)) toLobby();
      else { tryStart(); sync(); }
    },

    // a frag: spree bookkeeping and the frag limit
    frag(attacker, victim) {
      victim.spree = 0;
      if (!attacker || attacker === victim) return;
      attacker.spree = (attacker.spree || 0) + 1;
      attacker.best = Math.max(attacker.best || 0, attacker.spree);
      if (phase === 'live' && settings.fragLimit && attacker.score >= settings.fragLimit) end('frags');
    },

    tick() {
      const now = Date.now();
      if (phase === 'countdown') {
        const s = Math.ceil((phaseEnd - now) / 1000);
        for (const [at, key] of [[5, 'prepare'], [3, 'cd3'], [2, 'cd2'], [1, 'cd1']])
          if (s <= at && !called.has(key)) { called.add(key); if (s === at) broadcast({ t: 'announce', key, sys: true }); }
        if (now >= phaseEnd) goLive();
      } else if (phase === 'live') {
        const s = (phaseEnd - now) / 1000;
        for (const [at, key] of END_CALLS)
          if (s <= at && !called.has(key)) { called.add(key); if (s > at - 1) broadcast({ t: 'announce', key, sys: true }); }
        if (now >= phaseEnd) end('time');
      } else if (phase === 'intermission' && now >= phaseEnd) toLobby();
      if (phase !== 'lobby' && now - lastSync >= 1000) sync();
    },

    // lobby / match messages from client c
    msg(c, m) {
      const isHost = c.id === host;
      switch (m.t) {
        case 'ready':
          if (phase !== 'lobby') return;
          c.ready = !!m.on;
          if (c.ready) c.sitOut = false;
          sync();
          tryStart();
          return;
        case 'sitout':
          if (phase !== 'lobby') return;
          c.sitOut = !!m.on;
          if (c.sitOut) c.ready = false;
          sync();
          tryStart();
          return;
        case 'color': {
          const col = String(m.c || '');
          if (!colors.includes(col) || humans().some((x) => x !== c && x.color === col)) return;
          c.color = col;
          sync();
          return;
        }
        case 'chat': {
          const text = String(m.text ?? '').replace(/\s+/g, ' ').trim().slice(0, CHAT_MAX);
          const now = Date.now(), k = c.chat;
          k.tok = Math.min(CHAT_BURST, k.tok + (now - k.t) / CHAT_EVERY);
          k.t = now;
          if (!text || k.tok < 1) return;
          k.tok--;
          toAll({ t: 'chat', id: c.id, name: c.name, color: c.color, text });
          return;
        }
        case 'settings':
          if (!isHost || phase !== 'lobby') return;
          settings = cleanSettings(m.s, settings);
          sync();
          return;
        case 'start':
          if (isHost) start();
          return;
        case 'kick': {
          const b = players.get(+m.id);
          if (!isHost || !b?.bot) return;
          cut[b.w] = (cut[b.w] || 0) + 1;
          feed(`${b.name} (bot) was kicked`);
          bots.kick(b.id);
          sync();
          return;
        }
        case 'play': // join the running match, or come back from spectating
          if ((phase === 'countdown' || phase === 'live') && c.role !== 'player') {
            const w = Object.hasOwn(WORLDS, m.w) ? m.w : startWorld;
            spawn(c, w, phase === 'countdown' ? phaseEnd : 0);
            feed(`${c.name} joined the match`);
            sync();
          }
          return;
        case 'spectate':
          if (phase === 'lobby' || c.role === 'spec') return;
          if (c.role === 'player') unspawn(c);
          c.role = 'spec';
          send(c.ws, { t: 'spectate' });
          if (![...players.values()].some((p) => !p.bot)) { toLobby(); return; }
          sync();
          return;
      }
    },
  };
}
