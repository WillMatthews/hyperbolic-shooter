// Match settings and game modes, shared by client and server. A mode is a set
// of rule overrides on top of the normal game; team modes (`teams: true`) play
// Red against Blue, and `ctf` adds the flags (ctf.js).

import { WORLDS } from './geom.js';
import { ARSENAL, newKit } from './shared.js';

export const INF_AMMO = 999; // "infinite": refilled every tick

export const MODES = {
  ffa: { name: 'Free for all', blurb: 'Q3 rules: spawn with the machinegun, pick up the rest.' },
  instagib: {
    name: 'Instagib', blurb: 'Railguns only, infinite slugs, one hit kills, no items.',
    only: 'rg',            // the one weapon anybody has (the server rejects the rest)
    oneHit: true,          // any hit from another player kills, armour or not
    items: false,          // forces item spawning off
    cooldown: { rg: 1.1 }, // s, overrides ARSENAL
  },
  tdm: { name: 'Team deathmatch', blurb: 'Red against Blue: every frag counts for your team, first to the team frag limit wins.', teams: true },
  ctf: {
    name: 'Capture the flag', teams: true, ctf: true,
    blurb: 'Each base is in a different world. Take the enemy flag and carry it home through the portals; you score only while your own flag is at home.',
  },
};

export const TEAMS = ['red', 'blue'];
export const TEAM = {
  red: { name: 'Red', color: '#ff4a3d', rgb: [1, 0.29, 0.24] },
  blue: { name: 'Blue', color: '#3d8cff', rgb: [0.24, 0.55, 1] },
};
export const enemyOf = (t) => (t === 'red' ? 'blue' : 'red');

export const SKILLS = ['I Can Win', 'Bring It On', 'Hurt Me Plenty', 'Hardcore', 'Nightmare!'];

export const DEFAULT_SETTINGS = {
  mode: 'ffa', fragLimit: 20, timeLimit: 10, world: 'random', bots: true, botCount: 2, botSkill: 2, items: true,
  teamFragLimit: 50, capLimit: 3, friendlyFire: false, redBase: 'H', blueBase: 'S1',
};

const num = (x, lo, hi, d) => (Number.isFinite(+x) && x !== '' && x !== null ? Math.max(lo, Math.min(hi, +x)) : d);

// Validated copy of `s` over `prev` (unknown keys dropped). Limits of 0 mean none;
// timeLimit is in minutes and may be fractional (short test matches).
export function cleanSettings(s, prev = DEFAULT_SETTINGS) {
  const out = { ...prev };
  if (!s || typeof s !== 'object') return out;
  if (Object.hasOwn(MODES, s.mode)) out.mode = s.mode;
  if ('fragLimit' in s) out.fragLimit = Math.round(num(s.fragLimit, 0, 200, prev.fragLimit));
  if ('timeLimit' in s) out.timeLimit = Math.round(num(s.timeLimit, 0, 60, prev.timeLimit) * 60) / 60;
  if (s.world === 'random' || Object.hasOwn(WORLDS, s.world)) out.world = s.world;
  if ('bots' in s) out.bots = !!s.bots;
  if ('botCount' in s) out.botCount = Math.round(num(s.botCount, 0, 8, prev.botCount));
  if ('botSkill' in s) out.botSkill = Math.round(num(s.botSkill, 1, 5, prev.botSkill));
  if ('items' in s) out.items = !!s.items;
  if ('teamFragLimit' in s) out.teamFragLimit = Math.round(num(s.teamFragLimit, 0, 500, prev.teamFragLimit));
  if ('capLimit' in s) out.capLimit = Math.round(num(s.capLimit, 0, 20, prev.capLimit));
  if ('friendlyFire' in s) out.friendlyFire = !!s.friendlyFire;
  // the two flag bases must be different worlds: picking the other team's swaps them
  for (const [k, o] of [['redBase', 'blueBase'], ['blueBase', 'redBase']]) {
    if (!Object.hasOwn(WORLDS, s[k])) continue;
    if (s[k] === out[o]) out[o] = out[k];
    out[k] = s[k];
  }
  if (!Object.hasOwn(WORLDS, out.redBase)) out.redBase = DEFAULT_SETTINGS.redBase;
  if (!Object.hasOwn(WORLDS, out.blueBase) || out.blueBase === out.redBase) out.blueBase = Object.keys(WORLDS).find((k) => k !== out.redBase);
  return out;
}

export const rulesOf = (settings) => MODES[settings?.mode] || MODES.ffa;
export const itemsOn = (settings) => rulesOf(settings).items !== false && settings.items !== false;
export const teamsOn = (settings) => !!rulesOf(settings).teams;
export const ctfOn = (settings) => !!rulesOf(settings).ctf;
// the flag base (and spawn world in CTF) of a team
export const baseOf = (settings, team) => settings?.[`${team}Base`];

// The spawn loadout for a mode.
export function kitFor(settings) {
  const r = rulesOf(settings), k = newKit();
  if (!r.only) return k;
  return { ...k, has: { [r.only]: true }, ammo: { ...Object.fromEntries(Object.keys(k.ammo).map((w) => [w, 0])), [r.only]: INF_AMMO } };
}

// Weapon numbers for a mode (ARSENAL is shared module state; one match runs at a time).
const BASE = Object.fromEntries(Object.entries(ARSENAL).map(([k, w]) => [k, w.cooldown]));
export function applyRules(settings) {
  const cd = rulesOf(settings).cooldown || {};
  for (const k of Object.keys(ARSENAL)) ARSENAL[k].cooldown = cd[k] ?? BASE[k];
}
