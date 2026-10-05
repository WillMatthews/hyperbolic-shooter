// Bot soak test for CTF: one idle human (blue, parked by its own stand), bots
// on both sides; logs flag events and where the bots are for DUR seconds.
//   PORT=8108 DUR=180 node tools/ctf-bots.mjs
import WebSocket from 'ws';
import { WORLDS, buildTiling, Space, mul } from '../public/geom.js';
import { layout } from '../public/shared.js';
import { lean } from '../public/netcode.js';

const URL = `ws://localhost:${process.env.PORT || 8108}/ws`, DUR = +process.env.DUR || 180;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const ws = new WebSocket(URL);
let id = 0, snap = null, w = null, m = null, dead = false;
const ev = [], t0 = Date.now(), T = () => ((Date.now() - t0) / 1000).toFixed(0).padStart(4);
ws.on('message', (d) => {
  const x = JSON.parse(d);
  if (x.t === 'welcome') id = x.id;
  if (x.t === 'snap') snap = x;
  if (x.t === 'spawn') { w = x.w; m = x.m; dead = false; }
  if (x.t === 'died') { dead = true; setTimeout(() => ws.send(JSON.stringify({ t: 'respawn' })), 2600); }
  if (x.t === 'feed' && x.kind === 'spree') { ev.push(x.text); console.log(T(), x.text); }
});
await new Promise((r) => ws.on('open', r));
const send = (x) => ws.send(JSON.stringify(x));
send({ t: 'join', name: 'idle' });
await wait(300);
send({ t: 'team', team: 'blue' });
send({ t: 'settings', s: { mode: 'ctf', bots: true, botCount: +process.env.BOTS || 3, botSkill: 3, capLimit: 0, timeLimit: 0, redBase: process.env.RED || 'H', blueBase: process.env.BLUE || 'S', items: true } });
await wait(200);
send({ t: 'ready', on: true });
setInterval(() => w && m && send({ t: 's', w, m, pitch: 0, y: 0, wep: 'mg', dead, c: 0 }), 50);
const iv = setInterval(() => {
  if (!snap) return;
  const by = {};
  for (const p of snap.p) if (p.bot) (by[p.w] ||= []).push(`${p.name.slice(0, 5)}${p.tm[0]}${p.dead ? '†' : ''}`);
  console.log(T(), 'score', JSON.stringify(snap.tsc), 'flags', snap.fg?.map((f) => `${f.t}:${f.s}@${f.w}`).join(' '), JSON.stringify(by));
}, 10000);
await wait(DUR * 1000);
clearInterval(iv);
console.log('captures', ev.filter((e) => /captured/.test(e)).length, 'takes', ev.filter((e) => /took/.test(e)).length, 'returns', ev.filter((e) => /returned/.test(e)).length);
process.exit(0);
