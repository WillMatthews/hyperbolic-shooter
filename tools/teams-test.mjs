// ws test: team modes. Three clients (bots off): A and B pick red, C blue.
//   PORT=8108 node tools/teams-test.mjs
//
// 1. TDM, friendly fire off: a teammate's hit claims and reported hits do
//    nothing; frags on the enemy count for the team; the match ends at the
//    team frag limit (2) with red_wins.
// 2. CTF (red base H, blue base S): teams spawn in their base worlds; A walks
//    (scripted 'world' changes) H → E → S, takes the blue flag, carries it
//    back through E to H (the flag follows) and captures. B takes the blue
//    flag while C holds the red one: B's capture is blocked. C is fragged:
//    the red flag drops in H; A (a defender) returns it; B then captures.
//    A takes the blue flag again and is fragged in S: it returns by itself
//    after 30 s.
// 3. Auto-balance: a fourth client on auto joins the side that is short.

import WebSocket from 'ws';
import { WORLDS, Space, buildTiling, mul } from '../public/geom.js';
import { layout } from '../public/shared.js';
import { lean } from '../public/netcode.js';

const URL = `ws://localhost:${process.env.PORT || 8108}/ws`;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const L = Object.fromEntries(Object.values(WORLDS).map((W) => [W.key, layout(W, buildTiling(W))]));
const SP = Object.fromEntries(Object.values(WORLDS).map((W) => [W.key, new Space(W.K)]));
let fails = 0;
const check = (ok, what, extra = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${extra ? ` — ${extra}` : ''}`); if (!ok) fails++; };

function client(name) {
  const ws = new WebSocket(URL);
  const c = { ws, name, id: 0, lobby: null, snap: null, ann: [], hc: [], hurt: [], spawns: [], w: null, m: null, dead: false };
  ws.on('message', (d) => {
    const m = JSON.parse(d);
    if (m.t === 'welcome') c.id = m.id;
    else if (m.t === 'lobby') c.lobby = m;
    else if (m.t === 'snap') c.snap = m;
    else if (m.t === 'announce') c.ann.push(m.key);
    else if (m.t === 'hc') c.hc.push(m);
    else if (m.t === 'hurt') c.hurt.push(m);
    else if (m.t === 'died') c.dead = true;
    else if (m.t === 'spawn') { c.spawns.push(m); c.w = m.w; c.m = m.m; c.dead = false; }
  });
  c.send = (m) => ws.readyState === 1 && ws.send(JSON.stringify(m));
  c.me = () => c.snap?.p.find((p) => p.id === c.id);
  c.flag = (t) => c.snap?.fg?.find((f) => f.t === t);
  // go to world w (as through a portal) and stand at frame m
  c.go = (w, m) => { if (w !== c.w) { c.send({ t: 'world', w }); c.w = w; } c.m = lean(m); };
  return new Promise((res) => ws.on('open', () => { c.send({ t: 'join', name }); res(c); }));
}

const A = await client('alice'), B = await client('bob'), C = await client('carol');
const all = [A, B, C];
const pump = setInterval(() => {
  for (const c of all) if (c.w && c.m) c.send({ t: 's', w: c.w, m: c.m, pitch: 0, y: 0, wep: 'mg', dead: c.dead, c: 0 });
}, 33);
await wait(300);
const host = all.find((c) => c.lobby?.host === c.id);
if (!host) { console.log('FAIL: another client is host (stale connections from an earlier run? wait ~20 s)'); process.exit(1); }
const set = (s) => host.send({ t: 'settings', s });
const startMatch = async () => {
  for (const c of all) c.spawns = [];
  for (const c of all) c.send({ t: 'ready', on: true });
  await wait(6400); // countdown + spawn protection
};
const backToLobby = async () => { for (let i = 0; i < 40 && host.lobby?.phase !== 'lobby'; i++) await wait(500); };
// v reports a lethal projectile hit from killer k (victims self-report splash)
let bid = 0;
const frag = async (v, k) => { v.send({ t: 'hit', by: k.id, wep: 'rl', dmg: 100, bid: `t${Date.now()}.${bid++}` }); await wait(150); };
const respawn = async (c) => { await wait(600); c.send({ t: 'respawn' }); await wait(300); c.dead = false; await wait(1200); };

A.send({ t: 'team', team: 'red' }); B.send({ t: 'team', team: 'red' }); C.send({ t: 'team', team: 'blue' });

// ---------------------------------------------------------------- 1. TDM
set({ mode: 'tdm', bots: false, world: 'E', items: false, teamFragLimit: 2, timeLimit: 2, friendlyFire: false });
await wait(200);
await startMatch();
check(A.me()?.tm === 'red' && B.me()?.tm === 'red' && C.me()?.tm === 'blue', 'TDM: picks stand', JSON.stringify(A.snap?.p.map((p) => [p.name, p.tm])));
// everyone in E at the origin-ish, a little apart
const E = SP.E;
A.go('E', E.trans(2, 0)); B.go('E', E.trans(2, -1)); C.go('E', E.trans(0, 1));
await wait(500);
const hp0 = B.me()?.hp;
A.send({ t: 'fire', w: 'E', wep: 'mg', frames: [lean(E.trans(1, 0.15))], lens: [5], hits: [{ id: B.id, dmg: 7 }], rt: Date.now() - 60 });
await frag(B, A);
await wait(300);
check(!A.hc.some((h) => h.id === B.id) && B.me()?.hp === hp0 && !B.dead, 'FF off: no damage to a teammate (claim or report)', `hp ${B.me()?.hp}`);
check(A.snap?.tsc?.[0] === 0, 'FF off: no team frag for hitting a teammate', JSON.stringify(A.snap?.tsc));
await frag(C, A);
await wait(200);
check(A.snap?.tsc?.[0] === 1 && A.me()?.score === 1, 'TDM: a frag counts for the team', JSON.stringify(A.snap?.tsc));
check(A.ann.includes('red_leads'), 'TDM: red_leads announced');
C.dead = true; await respawn(C);
await frag(C, B);
await wait(400);
check(host.lobby?.phase === 'intermission' && host.lobby?.results?.win === 'red', 'TDM: ends at the team frag limit, red wins', `${host.lobby?.phase} ${JSON.stringify(host.lobby?.results?.teams)}`);
check(A.ann.includes('red_wins'), 'TDM: red_wins announced');
await backToLobby();

// ---------------------------------------------------------------- 2. CTF
set({ mode: 'ctf', capLimit: 3, timeLimit: 3, redBase: 'H', blueBase: 'S' });
await wait(200);
for (const c of all) c.ann = [];
await startMatch();
check(A.w === 'H' && B.w === 'H' && C.w === 'S', 'CTF: teams spawn in their base worlds', `${A.w} ${B.w} ${C.w}`);
check(A.flag('red')?.s === 'home' && A.flag('blue')?.s === 'home', 'CTF: both flags home');
const redStand = L.H.flag.M, blueStand = L.S.flag.M;
const nearby = (w, M, d) => SP[w].planeFix(mul(M, SP[w].trans(0, d * WORLDS[w].scale)));
C.go('S', nearby('S', blueStand, 1.2)); // C keeps off its own stand
// A: H → E → S, onto the blue stand
A.go('E', E.trans(2, 0.5)); await wait(300);
A.go('S', nearby('S', blueStand, 0.8)); await wait(300);
check(A.flag('blue')?.s === 'home', 'CTF: not taken from 0.8 units away');
A.go('S', blueStand); await wait(300);
check(A.flag('blue')?.s === 'carried' && A.flag('blue')?.c === A.id, 'CTF: touching the enemy flag takes it', JSON.stringify(A.flag('blue')));
check(A.ann.includes('blue_flag_taken'), 'CTF: blue_flag_taken announced');
A.go('E', E.trans(2, 0.5)); await wait(300);
check(A.flag('blue')?.w === 'E', 'CTF: the flag goes through the portal with its carrier (S → E)', A.flag('blue')?.w);
A.go('H', nearby('H', redStand, 1.5)); await wait(300);
check(A.flag('blue')?.w === 'H', 'CTF: ...and on into hyperbolic space (E → H)', A.flag('blue')?.w);
A.go('H', redStand); await wait(300);
check(A.snap?.tsc?.[0] === 1 && A.flag('blue')?.s === 'home', 'CTF: capture at home scores and sends the flag back', JSON.stringify(A.snap?.tsc));
check(A.ann.includes('red_team_scores'), 'CTF: red_team_scores announced');
A.go('H', nearby('H', redStand, 1.5));

// B takes blue; C takes red: B's capture is blocked
B.go('E', E.trans(2, 0.5)); await wait(200);
B.go('S', blueStand); await wait(300);
check(A.flag('blue')?.c === B.id, 'CTF: B has the blue flag');
C.go('E', E.trans(0, 0.7)); await wait(200);
C.go('H', redStand); await wait(300);
check(A.flag('red')?.c === C.id, 'CTF: C has the red flag');
C.go('H', nearby('H', redStand, 2));
B.go('E', E.trans(2, 0.5)); await wait(200);
B.go('H', redStand); await wait(400);
check(A.snap?.tsc?.[0] === 1 && A.flag('blue')?.c === B.id, 'CTF: no capture while your own flag is away', JSON.stringify(A.snap?.tsc));
B.go('H', nearby('H', redStand, 0.6));

// C fragged in H: red drops there; A returns it; B captures
await frag(C, A); await wait(300);
check(A.flag('red')?.s === 'dropped' && A.flag('red')?.w === 'H', 'CTF: a fragged carrier drops the flag where they died', JSON.stringify(A.flag('red')));
check(A.ann.includes('red_flag_dropped'), 'CTF: red_flag_dropped announced');
const dropM = A.flag('red').m;
A.go('H', SP.H.planeFix(Float64Array.from(dropM))); await wait(300);
check(A.flag('red')?.s === 'home' && A.ann.includes('red_flag_returned'), 'CTF: a defender touching it returns it');
A.go('H', nearby('H', redStand, 1.5));
B.go('H', redStand); await wait(300);
check(A.snap?.tsc?.[0] === 2, 'CTF: then the capture counts', JSON.stringify(A.snap?.tsc));
C.dead = true; await respawn(C);
check(C.w === 'S', 'CTF: a dead blue respawns in its base (S)', C.w);
C.go('S', nearby('S', blueStand, 2.5));

// A takes blue again and is fragged in S: back by itself after 30 s
B.go('H', nearby('H', redStand, 1.5));
A.go('E', E.trans(2, 0.5)); await wait(200);
A.go('S', blueStand); await wait(300);
A.go('S', nearby('S', blueStand, 1.5)); await wait(200);
await frag(A, C); await wait(300);
const d0 = A.flag('blue');
check(d0?.s === 'dropped' && d0?.w === 'S' && d0.r > 28000, 'CTF: dropped in S with ~30 s to go', JSON.stringify({ s: d0?.s, w: d0?.w, r: d0?.r }));
A.dead = true; A.w = null;
await wait(30800);
check(B.flag('blue')?.s === 'home' && B.ann.includes('blue_flag_returned'), 'CTF: auto-return after 30 s', JSON.stringify(B.flag('blue')));

// ---------------------------------------------------------------- 3. late joiner on auto
const D = await client('dave');
all.push(D);
await wait(300);
D.send({ t: 'play' });
await wait(800);
const reds = D.snap?.p.filter((p) => p.tm === 'red').length, blues = D.snap?.p.filter((p) => p.tm === 'blue').length;
check(D.me()?.tm === 'blue' && D.w === 'S', 'auto-balance: a late joiner goes to the short side (and its base)', `${reds} red / ${blues} blue, ${D.me()?.tm} in ${D.w}`);

clearInterval(pump);
// close cleanly, so the server drops us now (a stale host would break the next run)
await Promise.race([Promise.all(all.map((c) => new Promise((r) => { c.ws.once('close', r); c.ws.close(); }))), wait(2000)]);
console.log(fails ? `${fails} FAILED` : 'all passed');
process.exit(fails ? 1 : 0);
