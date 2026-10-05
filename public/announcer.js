// The UT announcer, client side: plays the server's {t:'announce', key, who}
// events one at a time and shows them as text (big and centred for your own,
// a smaller line for other people's sprees).
//
// Clips: public/sfx/announcer-custom/<key>.(wav|ogg|mp3) if the server lists
// one (the user's own, gitignored), else the generated public/sfx/announcer/<key>.mp3
// if the server lists that. Everything is fetched and decoded once audio is
// unlocked by the first gesture.
//
// Team events (team modes: red_leads, blue_flag_taken, red_team_scores, …;
// `team` in the message) show big for everyone in the team's colour; with no
// clip for the key they play a generic sting instead.
//
// Queue: one clip at a time, highest priority first (multi-kill > spree >
// first blood > the rest), items older than STALE dropped, and a newer
// multi-kill or spree from the same person replaces a queued one.

import { onUnlock, decode, voice, sfx } from './audio.js';
import { TEAM } from './modes.js';

const GENERATED = new Set(['dominating', 'double_kill', 'fight', 'first_blood', 'godlike', 'headshot', 'killing_spree', 'lead_lost', 'lead_taken',
  'ludicrous_kill', 'mega_kill', 'monster_kill', 'multi_kill', 'non_euclidean', 'payback', 'rampage', 'round_the_world', 'spree_ended', 'ultra_kill', 'unstoppable', 'wicked_sick']);
const MULTI = ['double_kill', 'multi_kill', 'mega_kill', 'ultra_kill', 'monster_kill', 'ludicrous_kill'];
const SPREE = ['killing_spree', 'rampage', 'dominating', 'unstoppable', 'godlike', 'wicked_sick'];
// match flow (match.js), sent with sys: audio only, ahead of everything; the HUD shows the text
const SYS = ['prepare', 'cd3', 'cd2', 'cd1', 'cd1min', 'cd30sec', 'cd10', 'cd9', 'cd8', 'cd7', 'cd6', 'cd5', 'cd4', 'winner', 'lost_match', 'last_place'];
// team modes (match.js, ctf.js): text for everyone; key → [text, sting]
const TEAMTXT = {
  red_leads: ['RED TEAM LEADS', 'pad'], blue_leads: ['BLUE TEAM LEADS', 'pad'], teams_tied: ['TEAMS ARE TIED', 'pad'],
  red_wins: ['RED TEAM WINS!', 'mega'], blue_wins: ['BLUE TEAM WINS!', 'mega'],
  red_flag_taken: ['RED FLAG TAKEN!', 'armor'], blue_flag_taken: ['BLUE FLAG TAKEN!', 'armor'],
  red_flag_dropped: ['RED FLAG DROPPED', 'ammo'], blue_flag_dropped: ['BLUE FLAG DROPPED', 'ammo'],
  red_flag_returned: ['RED FLAG RETURNED', 'health'], blue_flag_returned: ['BLUE FLAG RETURNED', 'health'],
  red_team_scores: ['RED TEAM SCORES!', 'mega'], blue_team_scores: ['BLUE TEAM SCORES!', 'mega'],
};
export const TEAM_KEYS = Object.keys(TEAMTXT);
const PRELOAD = [...GENERATED, ...SYS, ...TEAM_KEYS];
const STALE = 2500;  // ms an event may wait in the queue
const GAP = 120;     // ms between clips

// big text for your own events
const TEXT = {
  first_blood: 'FIRST BLOOD!', double_kill: 'DOUBLE KILL!', multi_kill: 'MULTI KILL!', mega_kill: 'MEGA KILL!', ultra_kill: 'ULTRA KILL!!',
  monster_kill: 'MONSTER KILL!!!', ludicrous_kill: 'LUDICROUS KILL!!!', killing_spree: 'KILLING SPREE!', rampage: 'RAMPAGE!',
  dominating: 'DOMINATING!', unstoppable: 'UNSTOPPABLE!', godlike: 'GODLIKE!', wicked_sick: 'WICKED SICK!', spree_ended: 'SPREE ENDED',
  payback: 'PAYBACK!', headshot: 'HEADSHOT!', lead_taken: 'YOU HAVE TAKEN THE LEAD', lead_lost: 'YOU HAVE LOST THE LEAD',
  round_the_world: 'ROUND THE WORLD!', non_euclidean: 'NON-EUCLIDEAN!', fight: 'FIGHT!',
};
// a line for somebody else's broadcast event
const OTHERS = {
  first_blood: 'drew FIRST BLOOD', killing_spree: 'is on a KILLING SPREE', rampage: 'is on a RAMPAGE', dominating: 'is DOMINATING',
  unstoppable: 'is UNSTOPPABLE', godlike: 'is GODLIKE', wicked_sick: 'is WICKED SICK',
  round_the_world: 'shot ROUND THE WORLD', non_euclidean: 'went NON-EUCLIDEAN',
};
const pri = (k) => (TEAMTXT[k] ? 5 : MULTI.includes(k) ? 4 : SPREE.includes(k) ? 3 : k === 'first_blood' ? 2 : 1);

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

let enabled = true, myId = () => 0, unlocked = false;
let custom = null;          // Promise<{key: file}>
let generated = null;       // Promise<Set<key>> of the generated clips the server has
const clips = new Map();    // key → Promise<AudioBuffer|null>
const ready = new Map();    // key → AudioBuffer|null once settled
const used = new Map();     // key → url actually decoded (debugging)
let queue = [], busyUntil = 0, timer = 0;

function customList() {
  return (custom ||= fetch('/sfx/announcer-custom/').then((r) => (r.ok ? r.json() : [])).catch(() => []).then((files) => {
    const out = {};
    for (const f of Array.isArray(files) ? files : []) { const k = String(f).replace(/\.\w+$/, ''); out[k] ||= f; }
    return out;
  }));
}

async function fetchClip(url) {
  try {
    const r = await fetch(url);
    if (!r.ok) return null;
    return await decode(await r.arrayBuffer());
  } catch { return null; }
}

function generatedList() {
  return (generated ||= fetch('/sfx/announcer/').then((r) => (r.ok ? r.json() : null)).catch(() => null)
    .then((files) => (Array.isArray(files) ? new Set(files.map((f) => String(f).replace(/\.\w+$/, ''))) : GENERATED)));
}

// custom clip first, then the generated one
function clip(key) {
  if (!clips.has(key)) {
    const p = Promise.all([customList(), generatedList()]).then(async ([c, gen]) => {
      for (const url of [c[key] && `sfx/announcer-custom/${encodeURIComponent(c[key])}`, gen.has(key) && `sfx/announcer/${key}.mp3`]) {
        const buf = url && (await fetchClip(url));
        if (buf) { used.set(key, url); return buf; }
      }
      return null;
    });
    clips.set(key, p);
    p.then((b) => ready.set(key, b));
  }
  return clips.get(key);
}

onUnlock(() => { unlocked = true; for (const k of PRELOAD) clip(k); });

// ---------------------------------------------------------------- queue

function push(item) {
  if (MULTI.includes(item.key) || SPREE.includes(item.key)) {
    const cls = MULTI.includes(item.key) ? MULTI : SPREE;
    queue = queue.filter((q) => !(cls.includes(q.key) && q.who?.id === item.who?.id));
  }
  queue.push(item);
  pump();
}

function pump() {
  clearTimeout(timer);
  const now = performance.now();
  if (now < busyUntil) { timer = setTimeout(pump, busyUntil - now); return; }
  queue = queue.filter((q) => now - q.t < q.stale);
  if (!queue.length) return;
  // highest priority, your own first among equals, then oldest
  const score = (q) => q.pri * 2 + (q.mine ? 1 : 0);
  const next = queue.reduce((a, b) => (score(b) > score(a) ? b : a));
  // still decoding: wait for it (it may go stale meanwhile)
  if (unlocked && !ready.has(next.key)) { clip(next.key).then(pump); timer = setTimeout(pump, 300); return; }
  queue.splice(queue.indexOf(next), 1);
  const buf = ready.get(next.key);
  const shown = show(next);
  if (!buf && TEAMTXT[next.key]) sfx(TEAMTXT[next.key][1], 0.9); // no clip yet: a sting with the text
  if (!buf && !shown) return pump();
  const dur = voice(buf) ? buf.duration * 1000 : 1100;
  busyUntil = now + dur + GAP;
  timer = setTimeout(pump, dur + GAP);
}

// ---------------------------------------------------------------- text

function show({ key, who, mine, silent, team }) {
  if (silent) return false;
  if (TEAMTXT[key]) {
    const el = $('announce');
    el.className = 'hud team';
    el.style.color = TEAM[team]?.color || '#ffd23d';
    el.innerHTML = `${esc(TEAMTXT[key][0])}${who?.name ? `<small>${esc(who.name)}</small>` : ''}`;
    el.style.animation = 'none';
    void el.offsetWidth;
    el.style.animation = '';
    return true;
  }
  if (mine) {
    $('announce').style.color = '';
    if (!TEXT[key]) return false;
    const el = $('announce');
    el.className = `hud ${MULTI.includes(key) ? 'multi' : SPREE.includes(key) || key === 'first_blood' ? 'spree' : key === 'lead_lost' ? 'bad' : 'gold'}`;
    el.textContent = TEXT[key];
    el.style.animation = 'none';
    void el.offsetWidth; // restart the animation
    el.style.animation = '';
    return true;
  }
  if (!OTHERS[key] || !who) return false;
  const box = $('announce-sub'), d = document.createElement('div');
  d.innerHTML = `<b style="color:${esc(who.color)}">${esc(who.name)}</b> ${esc(OTHERS[key])}`;
  box.prepend(d);
  while (box.children.length > 3) box.lastChild.remove();
  setTimeout(() => d.remove(), 3500);
  return true;
}

// ---------------------------------------------------------------- api

export function initAnnouncer(getMyId) { myId = getMyId; }
export function setAnnouncer(on) { enabled = !!on; if (!enabled) queue = []; }

export function onAnnounce(msg) {
  if (!enabled || typeof msg?.key !== 'string') return;
  if (msg.sys) return push({ key: msg.key, mine: true, silent: true, pri: 6, t: performance.now(), stale: 1500 });
  const mine = (msg.to ?? msg.who?.id) === myId();
  push({ key: msg.key, who: msg.who, mine, team: msg.team, pri: pri(msg.key), t: performance.now(), stale: STALE });
}

// "Prepare… Fight!" when joining a match that is already running
export function joined() {
  if (!enabled) return;
  const t = performance.now();
  push({ key: 'prepare', mine: true, pri: 5, t, stale: 6000 });
  push({ key: 'fight', mine: true, pri: 5, t: t + 1, stale: 6000 });
}

export const announcerDebug = () => ({ enabled, unlocked, queue: queue.map((q) => q.key), used: Object.fromEntries(used), loaded: [...ready].filter(([, b]) => b).map(([k]) => k) });
