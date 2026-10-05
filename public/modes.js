// Match settings and game modes, shared by client and server. A mode is a set
// of rule overrides on top of the normal game; team modes (tdm, ctf) slot in
// here later with `teams: true` and their own scoring.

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
};

export const SKILLS = ['I Can Win', 'Bring It On', 'Hurt Me Plenty', 'Hardcore', 'Nightmare!'];

export const DEFAULT_SETTINGS = { mode: 'ffa', fragLimit: 20, timeLimit: 10, world: 'random', bots: true, botCount: 2, botSkill: 2, items: true };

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
  return out;
}

export const rulesOf = (settings) => MODES[settings?.mode] || MODES.ffa;
export const itemsOn = (settings) => rulesOf(settings).items !== false && settings.items !== false;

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
