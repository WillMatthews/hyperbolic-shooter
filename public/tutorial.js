// "Learn the space": a solo, client-only sandbox in the real worlds. No server
// match: game.js stops talking to the server (net() is a no-op), items are
// taken and respawn locally, damage is local and never lethal, and the
// weapons station's targets are dummy remotes. Stations (floating signs,
// a checklist in the HUD) tick off as you do them; T takes you to the next
// one; finishing all opens the Ready panel in the menu.
//
// Stations: move (bunny-hop to 450 ups), weapons (hit a target with each gun),
// items, rocket jump (onto a platform), portal (through the arch to the
// gardens), triangle (touch the three obelisks in Heptagon Gardens), and
// round the world (walk straight on the Tiny Planet and come back).

import { mul, pos, solidAt, walkable } from './geom.js';
import { ITEMS, ITEM_CAP, ARMOR_SAVE, ARSENAL_ORDER, useful } from './shared.js';
import { crossed } from './portalgeo.js';
import { getWorld } from './world.js';
import { speedQu } from './movement.js';

const $ = (id) => document.getElementById(id);
const css = (c) => `rgb(${c.map((x) => Math.round(x * 255)).join(',')})`;
const GOLD = [1, 0.8, 0.35], DONE_RGB = [0.5, 1, 0.55];

export const STEPS = [
  { id: 'move', title: 'Move', how: 'WASD runs, Space jumps. Hold Space to bunny-hop, and strafe (A or D) while turning the mouse the same way: speed builds up. Reach 450 ups on the speedometer.' },
  { id: 'guns', title: 'Weapons', how: 'Hit a target with every gun: 1 machinegun, 2 shotgun, 3 rockets, 4 lightning, 5 railgun (wheel or Q cycle too). The hit marker shows each one land.' },
  { id: 'items', title: 'Items', how: 'Walk over an item to take it (only if it does you good). The red armour sits at the centre, just behind where you started.' },
  { id: 'rj', title: 'Rocket jump', how: 'Get up onto the platform without the ramp: stand beside it, look down, jump and fire a rocket at your feet (3).' },
  { id: 'portal', title: 'Portal', how: 'Walk through the arch to Heptagon Gardens. Look through it first: the far side is another geometry.' },
  { id: 'tri', title: 'Triangle', how: 'In Heptagon Gardens walk the triangle of beams: touch all three obelisks. Its angles add up to far less than 180°.' },
  { id: 'loop', title: 'Round the world', how: 'On the Tiny Planet walk dead straight — no turning — and you arrive back where you started. Look ahead: that is your own back.' },
];
const WEPS = ARSENAL_ORDER;

// E stations (euclidean coords: x, z), cleared of props for the tutorial
const E = {
  start: [-1, -1], deck: [0, -1.8], shooter: [1.8, -2.6], items: [0, 0],
  targets: [[3.4, -2.6], [3.9, -1.6], [4.4, -3.4], [5.1, -2.3], [5.6, -1.2]],
  zone: [-2.05, 6.3, -4.7, -0.55], keep: (P) => P.kind === 'platform' || P.kind === 'bridge',
};

export const T = { on: false, done: new Set(), finished: false };
let cleared = [];       // props hidden for the tutorial
let avail = {};         // world → item availability
let hitWeps = new Set(), touched = new Set(), knockT = -1e9, loop = null, frames = null, panelKey = '';

const ePt = (x, z) => [x, 0, z, 1];
const eFrame = (x, z, yaw = 0) => { const sp = getWorld('E').sp; return sp.planeFix(mul(sp.transl([x, 0, z]), sp.rot(0, 2, yaw))); };

// Warp frames per station (computed once: S1's needs a clear great circle)
function stationFrames() {
  if (frames) return frames;
  const H = getWorld('H7'), hs = H.sp, g = H.L.garden, P = getWorld('E').L.portals.find((p) => p.dest === 'H7');
  // the triangle: inside it near the inner side, facing the far corner
  const C = hs.norm(g.vertices.reduce((a, v) => a.map((x, i) => x + v[i]), [0, 0, 0, 0]));
  let tri = hs.planeFix(hs.transl(hs.log(C)));
  const q = hs.log(hs.apply(hs.inv(tri), g.vertices[0]));
  tri = hs.planeFix(mul(mul(tri, hs.rot(0, 2, Math.atan2(q[0], -q[2]))), hs.trans(2, 0.3 * H.W.scale)));
  const es = getWorld('E').sp;
  frames = {
    move: eFrame(...E.start), guns: eFrame(...E.shooter, Math.PI / 2), items: eFrame(0, -0.6, Math.PI),
    rj: eFrame(-0.45, -1.8, Math.PI / 2), portal: P && es.planeFix(mul(mul(P.P, es.transl([0, 0, -0.8])), es.rot(0, 2, Math.PI))),
    tri, loop: loopFrame(),
  };
  return frames;
}

// A spot on the Tiny Planet whose straight line ahead goes all the way round
// without meeting scenery or a portal opening.
function loopFrame() {
  const v = getWorld('S1'), sp = v.sp, sc = v.W.scale;
  for (const t of v.T.tiles)
    for (let k = 0; k < 24; k++) {
      const F = sp.planeFix(mul(t.M, sp.rot(0, 2, (k * Math.PI) / 12)));
      let ok = walkable(sp, v.T, pos(F), sc), prev = pos(F);
      for (let s = 0.05; ok && s < 2 * Math.PI; s += 0.05) {
        const p = pos(mul(F, sp.trans(2, -s)));
        ok = ![0.05, 0.2, 0.3].some((h) => solidAt(sp, v.T, sp.lift(p, h * sc), sc)) && !v.L.portals.some((pp) => crossed(v, pp, prev, p))
          && !v.L.pads.some((pd) => sp.dist(pos(pd.M), p) < 0.3 * sc);
        prev = p;
      }
      if (ok) return F;
    }
  return v.L.spawns[0].M;
}

export function startTutorial() {
  T.on = true; T.done = new Set(); T.finished = false;
  hitWeps = new Set(); touched = new Set(); loop = null; panelKey = '';
  // clear the E stations of props (client-side only; put back on stop)
  const ev = getWorld('E'), [x0, x1, z0, z1] = E.zone;
  cleared = ev.L.props.filter((P) => !P.dead && !E.keep(P) && P.M[12] > x0 && P.M[12] < x1 && P.M[14] > z0 && P.M[14] < z1);
  for (const P of cleared) P.dead = true;
  for (const P of ev.L.props) if (P.kind === 'ramp' && Math.hypot(P.M[12] - E.deck[0], P.M[14] - E.deck[1]) < 2.2 && !P.dead) { P.dead = true; cleared.push(P); }
  avail = {};
  for (const k of ['E', 'H7', 'H', 'H4', 'S', 'S1']) avail[k] = getWorld(k).L.pickups.map(() => true);
  document.body.classList.add('tut');
  $('tut').hidden = false;
  return frames ? frames.move : stationFrames().move;
}

// the dummies: remotes that stand still, never die and count every hit
export function addTargets(remotes, hexRGB) {
  E.targets.forEach(([x, z], i) => remotes.set(-1 - i, {
    name: 'target', color: '#ff8c3a', rgb: hexRGB('#ff8c3a'), hp: 100, score: 0, kills: 0, deaths: 0, bot: true, dummy: true,
    w: 'E', M: eFrame(x, z, -Math.PI / 2), y: 0, pitch: 0, buf: [], dead: false, wep: 'mg',
  }));
}

export function stopTutorial() {
  for (const P of cleared) P.dead = false;
  cleared = [];
  T.on = false;
  document.body.classList.remove('tut');
  $('tut').hidden = true;
}

export const tutAvail = () => avail;
export const tutKnock = () => { knockT = performance.now(); };
export const tutHit = (id, wep) => { if (id < 0) hitWeps.add(wep); };
export const tutHop = () => tick.done('portal');

// local item pickup: apply it, respawn in 4 s; returns the kind or null
export function tutPickup(me, w, id) {
  const s = getWorld(w).L.pickups[id], it = s && ITEMS[s.kind];
  if (!it || !avail[w]?.[id] || !useful(me, s.kind)) return null;
  if (it.type === 'health') me.hp = Math.min(it.cap, me.hp + it.hp);
  else if (it.type === 'armor') me.armor = Math.min(ITEM_CAP.armor, (me.armor || 0) + it.ar);
  else {
    if (it.type === 'weapon') me.has[it.wep] = true;
    me.ammo[it.wep] = Math.min(ITEM_CAP.ammo, (me.ammo[it.wep] || 0) + it.n);
  }
  avail[w][id] = false;
  setTimeout(() => { if (avail[w]) avail[w][id] = true; }, 4000);
  tick.done('items');
  return s.kind;
}

// local damage (rocket jumps): armour soaks first, never below 1 hp
export function tutDamage(me, dmg) {
  const save = Math.min(me.armor || 0, Math.ceil(dmg * ARMOR_SAVE));
  me.armor = (me.armor || 0) - save;
  me.hp = Math.max(1, me.hp - (dmg - save));
}

// Per frame: check the stations, keep ammo topped up, redraw the checklist.
export function tick(me, view) {
  if (!T.on || !me) return;
  for (const k of WEPS) if (me.ammo[k] < 25) me.ammo[k] = 25;
  if (!T.done.has('move') && speedQu(view, me) >= 450) tick.done('move');
  if (!T.done.has('guns') && WEPS.every((k) => hitWeps.has(k))) tick.done('guns');
  if (!T.done.has('rj') && me.w === 'E' && me.ground && me.y > 0.38 && performance.now() - knockT < 4000) tick.done('rj');
  const sp = view.sp, here = pos(me.M);
  if (me.w === 'H7') {
    view.L.garden.vertices.forEach((v, i) => { if (sp.dist(here, v) < 0.42 * view.W.scale) touched.add(i); });
    if (touched.size === 3) tick.done('tri');
  }
  // round the world: a straight walk (little turning) that gets near the
  // antipode and comes back within reach of where it started
  if (me.w === 'S1' && !T.done.has('loop')) {
    const turned = me.turned || 0;
    if (!loop || turned - loop.turned > 0.6 || me.dead) loop = { p: here, last: here, dist: 0, far: 0, turned };
    loop.dist += sp.dist(loop.last, here);
    loop.last = here;
    const d = sp.dist(loop.p, here);
    loop.far = Math.max(loop.far, d);
    if (loop.dist > 4.5 && loop.far > 2.6 && d < 0.6) tick.done('loop');
  } else if (me.w !== 'S1') loop = null;
  panel();
}
tick.done = (id) => {
  if (T.done.has(id)) return;
  T.done.add(id);
  T.justDone = { id, at: performance.now() };
  if (T.done.size === STEPS.length) T.finished = true;
};

export const next = () => STEPS.find((s) => !T.done.has(s.id));
// where T takes you: {w, M}
export function warp() {
  const s = next() || STEPS[0], f = stationFrames();
  const w = s.id === 'tri' ? 'H7' : s.id === 'loop' ? 'S1' : 'E';
  return { w, M: Float64Array.from(f[s.id]) };
}

function panel() {
  const cur = next(), extra = cur?.id === 'guns' ? ` <small>${WEPS.map((k) => (hitWeps.has(k) ? `<b>${k}</b>` : k)).join(' ')}</small>` : cur?.id === 'tri' ? ` <small>${touched.size}/3</small>` : '';
  const key = `${[...T.done].join()}|${cur?.id}|${extra}`;
  if (key === panelKey) return;
  panelKey = key;
  $('tut-list').innerHTML = STEPS.map((s, i) => `<li class="${T.done.has(s.id) ? 'ok' : s === cur ? 'cur' : ''}">${T.done.has(s.id) ? '✓' : i + 1} ${s.title}${s === cur ? extra : ''}</li>`).join('');
  $('tut-how').textContent = cur ? cur.how : 'All done! Esc for the menu: join a match.';
}

// Floating signs for world `key`: [{p, text, css, key, range}] (world points)
const signCache = new Map();
export function tutLabels(key) {
  if (!T.on) return [];
  const mark = (id) => (T.done.has(id) ? '✓ ' : '');
  const make = (id, p, text, range = 4) => ({ id, p, text, css: css(T.done.has(id) ? DONE_RGB : GOLD), key: `t:${id}:${text}`, range });
  const sig = `${key}|${[...T.done].join()}|${touched.size}`;
  if (signCache.has(sig)) return signCache.get(sig);
  const out = [];
  const up = (p, h) => getWorld(key).sp.lift(p, h);
  if (key === 'E') {
    const [m, g, it, rj] = STEPS;
    out.push(make('move', up(ePt(E.start[0], E.start[1] - 0.7), 0.55), `${mark('move')}1 · ${m.title.toUpperCase()}: bunny-hop to 450 ups`));
    out.push(make('guns', up(ePt(E.shooter[0] + 1.2, E.shooter[1]), 0.75), `${mark('guns')}2 · ${g.title.toUpperCase()}: hit a target with each gun`, 5));
    out.push(make('items', up(ePt(...E.items), 0.5), `${mark('items')}3 · ${it.title.toUpperCase()}: walk over it`));
    out.push(make('rj', up(ePt(...E.deck), 0.75), `${mark('rj')}4 · ${rj.title.toUpperCase()}: up here, no ramp`));
    const P = getWorld('E').L.portals.find((p) => p.dest === 'H7');
    if (P) out.push(make('portal', up(pos(P.P), 1.05), `${mark('portal')}5 · PORTAL: walk through`, 5));
  } else if (key === 'H7') {
    // a little inside each corner (above the corner itself the beams hide it)
    const V = getWorld('H7').L.garden.vertices, hs = getWorld('H7').sp, C = V.reduce((a, v) => a.map((x, i) => x + v[i]), [0, 0, 0, 0]);
    V.forEach((v, i) => out.push(make('tri', up(hs.norm(v.map((x, k) => x * 2.4 + C[k] * 0.2)), 0.62), touched.has(i) ? '✓ touched' : `6 · touch the obelisk (${touched.size}/3)`, 4)));
  } else if (key === 'S1') {
    const f = stationFrames().loop, sp = getWorld('S1').sp;
    out.push(make('loop', up(pos(mul(f, sp.transl([0, 0, -0.4]))), 0.5), `${mark('loop')}7 · ROUND THE WORLD: walk straight on`, 3));
  }
  signCache.clear();
  signCache.set(sig, out);
  return out;
}
