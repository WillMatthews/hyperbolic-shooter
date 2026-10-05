// Capture the flag across worlds. Each team's flag stands in its base world
// (the lobby's redBase / blueBase, layout().flag in that world), and the
// state is the server's: home on the stand, carried (it goes wherever the
// carrier goes, through portals and all), or dropped where a carrier died
// (in that world) until a defender touches it or RETURN_MS passes. Q3 rules:
// touch the enemy flag to take it; touch your own flag at your stand, while
// it is home, to capture. Players' `flag` names the flag they carry.
//
// Snapshots carry {t, s, w, m?, c?, r?} per flag (m: the dropped frame,
// c: the carrier, r: ms until a dropped flag returns). Events go out as
// 'announce' (key `${team}_flag_taken` …, team) and a feed line.

import { pos } from './public/geom.js';
import { TEAMS, TEAM, enemyOf, baseOf, ctfOn } from './public/modes.js';
import { lean } from './public/netcode.js';

const TOUCH = 0.28;      // player units from the flag (on the floor) to touch it
const TOUCH_Y = 0.45;    // ...and no higher above the floor than this
export const RETURN_MS = 30000;
const SCORE = { capture: 5, ret: 1 }; // personal points (Q3-ish)

export function createCtf({ worlds, players, broadcast, feed, captured }) {
  let on = false;
  const flags = {}; // team → {team, base, M (stand), state, carrier, w, m, mw, dropT}

  const who = (p) => p && { id: p.id, name: p.name, color: TEAM[p.team]?.color || p.color };
  const say = (key, f, p) => broadcast({ t: 'announce', key: `${f.team}_${key}`, team: f.team, who: who(p) });
  const flagName = (f) => `the ${TEAM[f.team].name.toLowerCase()} flag`;

  function home(f) {
    Object.assign(f, { state: 'home', carrier: null, w: f.base, m: null, mw: null, dropT: 0 });
  }
  function take(f, p) {
    Object.assign(f, { state: 'carried', carrier: p.id, w: p.w, m: p.m, mw: p.w, dropT: 0 });
    p.flag = f.team;
    say('flag_taken', f, p);
    feed(`${p.name} took ${flagName(f)}`);
  }
  function drop(f, p) {
    const c = p?.m ? { m: p.m, w: p.w } : { m: f.m, w: f.mw };
    if (p) p.flag = null;
    if (!c.m) { home(f); return; }
    Object.assign(f, { state: 'dropped', carrier: null, w: c.w, m: Float64Array.from(c.m), mw: c.w, dropT: Date.now() });
    say('flag_dropped', f, p);
    if (p) feed(`${p.name} dropped ${flagName(f)} in ${worlds[c.w].world.name.toLowerCase()} space`);
  }
  function ret(f, p) {
    home(f);
    say('flag_returned', f, p);
    if (p) { p.score += SCORE.ret; feed(`${p.name} returned ${flagName(f)}`); } else feed(`The ${TEAM[f.team].name.toLowerCase()} flag returned to base`);
  }
  function capture(f, p) {
    home(f);
    p.flag = null;
    p.score += SCORE.capture;
    p.caps = (p.caps || 0) + 1;
    broadcast({ t: 'announce', key: `${p.team}_team_scores`, team: p.team, who: who(p) });
    feed(`${p.name} captured ${flagName(f)}!`);
    captured(p.team, p);
  }

  // is p (alive, in world w) touching floor point q?
  const near = (p, w, q) => {
    if (p.w !== w || !p.m || p.dead) return false;
    const W = worlds[w], sc = W.world.scale;
    return (p.y || 0) < TOUCH_Y * sc && W.sp.dist(pos(p.m), q) < TOUCH * sc;
  };

  return {
    get on() { return on; },
    flags,
    // a new match (or the lobby): every flag home, carriers cleared
    reset(settings) {
      on = ctfOn(settings);
      for (const p of players.values()) p.flag = null;
      for (const t of TEAMS) {
        const base = baseOf(settings, t), W = worlds[base];
        flags[t] = { team: t, base, M: W.layout.flag.M, at: pos(W.layout.flag.M) };
        home(flags[t]);
      }
    },
    // where a team's flag stand is: {w, p}
    stand: (team) => flags[team] && { w: flags[team].base, p: flags[team].at },
    // where a flag is now: {w, p (floor point), state, carrier}, or null
    where(team) {
      const f = flags[team];
      if (!f) return null;
      if (f.state === 'home') return { w: f.base, p: f.at, state: f.state };
      if (f.state === 'dropped') return { w: f.w, p: pos(f.m), state: f.state };
      const c = players.get(f.carrier);
      return { w: c?.w ?? f.w, p: c?.m ? pos(c.m) : f.m && f.mw === f.w ? pos(f.m) : null, state: f.state, carrier: f.carrier };
    },

    tick() {
      if (!on) return;
      const now = Date.now();
      for (const f of Object.values(flags)) {
        if (f.state === 'carried') {
          const c = players.get(f.carrier);
          if (!c || c.dead || c.flag !== f.team) drop(f, c && c.flag === f.team ? c : null);
          else { f.w = c.w; if (c.m) { f.m = c.m; f.mw = c.w; } }
        } else if (f.state === 'dropped' && now - f.dropT > RETURN_MS) ret(f, null);
      }
      for (const p of players.values()) {
        if (p.dead || !p.m || !p.team) continue;
        for (const f of Object.values(flags)) {
          if (f.state === 'home' && near(p, f.base, f.at)) {
            if (p.team !== f.team && !p.flag) take(f, p);
            else if (p.team === f.team && p.flag && flags[p.flag].state === 'carried') capture(flags[p.flag], p);
          } else if (f.state === 'dropped' && near(p, f.w, pos(f.m))) {
            if (p.team === f.team) ret(f, p);
            else if (!p.flag) take(f, p);
          }
        }
      }
    },

    // a carrier died or left: the flag drops where they were
    died(p) { if (on && p.flag && flags[p.flag]?.carrier === p.id) drop(flags[p.flag], p); },

    snapshot() {
      if (!on) return undefined;
      const now = Date.now();
      return TEAMS.map((t) => {
        const f = flags[t], o = { t, s: f.state, w: f.w };
        if (f.state === 'carried') o.c = f.carrier;
        if (f.state === 'dropped') { o.m = lean(f.m); o.r = Math.max(0, RETURN_MS - (now - f.dropT)); }
        return o;
      });
    },
    enemyOf,
  };
}
