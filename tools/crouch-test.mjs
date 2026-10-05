// ws test: a crouched player's head is lower. Two clients join a server
// (PORT, default 8106), the host turns bots off and both ready up; once live,
// B stands 1 unit in front of A in E and A fires machinegun claims along
// horizontal rays at standing-head height and at crouched-body height, with B
// standing and then crouched.   PORT=8106 node tools/crouch-test.mjs
//
// Expected: head-high ray hits standing B, misses crouched B; body-high ray
// hits crouched B.

import WebSocket from 'ws';
import { Space } from '../public/geom.js';
import { HEAD, CROUCH } from '../public/shared.js';
import { lean } from '../public/netcode.js';

const URL = `ws://localhost:${process.env.PORT || 8106}/ws`;
const sp = new Space(0);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function client(name) {
  const ws = new WebSocket(URL), c = { ws, name, msgs: [], id: 0, phase: '' };
  ws.on('message', (d) => {
    const m = JSON.parse(d);
    if (m.t === 'welcome') c.id = m.id;
    if (m.t === 'lobby') c.phase = m.phase ?? m.match?.phase ?? c.phase;
    if (m.t === 'hc' || m.t === 'hurt' || m.t === 'spawn' || m.t === 'fl') c.msgs.push(m);
  });
  c.send = (m) => ws.send(JSON.stringify(m));
  return new Promise((res) => ws.on('open', () => { c.send({ t: 'join', name }); res(c); }));
}

const A = await client('shooter'), B = await client('target');
await wait(300);
A.send({ t: 'settings', s: { bots: false, world: 'E', items: false } });
B.send({ t: 'settings', s: { bots: false, world: 'E', items: false } });
await wait(200);
A.send({ t: 'ready', on: true }); B.send({ t: 'ready', on: true });
// countdown (5 s) + spawn protection (1 s)
const mA = sp.trans(2, 0), mB = sp.trans(2, -1);
let crouch = 0;
const states = setInterval(() => {
  A.send({ t: 's', w: 'E', m: lean(mA), pitch: 0, y: 0, wep: 'mg', dead: false, c: 0 });
  B.send({ t: 's', w: 'E', m: lean(mB), pitch: 0, y: 0, wep: 'mg', dead: false, c: crouch });
}, 33);
await wait(7000);
if (!A.msgs.some((m) => m.t === 'spawn')) { console.log('FAIL: never spawned', A.msgs); process.exit(1); }

async function shot(h) {
  const before = A.msgs.length;
  const F = sp.trans(1, h); // a horizontal ray at height h, straight down -z through B
  A.send({ t: 'fire', w: 'E', wep: 'mg', frames: [lean(F)], lens: [5], hits: [{ id: B.id, dmg: 7 }], rt: Date.now() - 60 });
  await wait(250);
  return A.msgs.slice(before).some((m) => m.t === 'hc' && m.id === B.id);
}
const out = {};
crouch = 0; await wait(400);
out.standHead = await shot(HEAD.stand);
crouch = 1; await wait(400);
out.crouchHead = await shot(HEAD.stand);
out.crouchBody = await shot(CROUCH.body);
out.crouchHeadLow = await shot(HEAD.crouch);
clearInterval(states);
const ok = out.standHead && !out.crouchHead && out.crouchBody && out.crouchHeadLow;
console.log(JSON.stringify(out), ok ? 'PASS' : 'FAIL');
A.ws.close(); B.ws.close();
process.exit(ok ? 0 : 1);
