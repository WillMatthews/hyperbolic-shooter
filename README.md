# Hypo

A browser multiplayer shooter in non-euclidean space, in the spirit of *Hyperbolica*.

```
npm install
npm start          # http://localhost:8080 (PORT=… to change); LAN URLs are printed
```

Three rooms, one per geometry:

| World | K | Floor tiling | What you notice |
|---|---|---|---|
| Hyperbolic | −1 | {5,4} pentagons | horizon bends down into a bowl, space grows exponentially, bullets drift upward |
| Euclidean | 0 | {4,4} squares | baseline |
| Spherical | +1 | {5,3} dodecahedron | the floor wraps up into the sky; you can see your own back; bullets circle the universe and can hit you |

## Weapons

`1`–`4`, the mouse wheel, or `Q` (last weapon). Every projectile flies along a true geodesic, so the guns behave differently in each world.

| # | Weapon | What the geometry does to it |
|---|---|---|
| 1 | **Pulse Rifle** | fast single bolts; in spherical space they lap the universe and can hit you in the back |
| 2 | **Geodesic Scatter** | 9 pellets in a cone. In hyperbolic space the cone opens exponentially (useless at range); in spherical space the pellets re-focus at the antipode and converge back on you about a second later |
| 3 | **Horizon Rocket** | slow, splash damage falling off with geodesic distance. The splash is a true geodesic ball. Your own blast does half damage and kicks you upward (rocket jump). In spherical space a missed rocket comes home |
| 4 | **Geodesic Lance** | hitscan beam along the view geodesic that pierces players; stopped by the floor and the arena walls. In spherical space it is cut just short of a full lap so it misses its owner |

Rockets are detonated by their shooter (`boom`), and each client computes its own splash. Lance shots are broadcast as a ray frame (`rail`), and each victim measures its distance to the ray. The server clamps every reported hit to the weapon's damage and dedupes by bullet id; splash and lance use one id per victim.

## Controls

`WASD` move · mouse look · click fire · `Space` jump (hold to bunny-hop) · `1`–`4` / wheel / `Q` weapons · `←` `→` turn · `Tab` scoreboard · `` ` `` speedometer · `Esc` menu.

The menu has a **settings** panel (mouse sensitivity, field of view 60–120°, default 100°, master volume), saved in your browser, and each world card shows who is playing there right now.

## Movement

`public/movement.js` is Quake 3's pmove on a curved floor, with 1 player unit ≈ 165 Quake units (qu):

- **Numbers**: run 320 qu/s, ground `accel 10`, `friction 6` with `stopspeed 100`, air `airaccel 1`, gravity 800 qu/s², jump 270 qu/s (≈ 46 qu high, 0.675 s in the air). Measured: full speed in ~0.15 s, a stop from 320 in ~40 qu.
- **Velocity is a tangent vector** in the player's local frame. Each step moves the frame by the geodesic translation `M·transl(v·dt)`, which parallel-transports it, so a coasting player follows a true geodesic and keeps their local velocity. Turning counter-rotates the velocity's local coordinates: it belongs to the world, not the camera.
- **Strafe-jumping and bunny-hopping**: Q3's accelerate only caps the velocity's component along the wish direction, so air-strafing at an angle gains speed. Holding `Space` re-jumps on the landing frame with no friction. A scripted strafe-jumper goes 320 → 490 → 613 → 715 qu/s over three hops.
- **Collision** slides: on contact the move advances to the wall (bisection), the velocity is clipped against a wall normal estimated by probing 16 directions round the player, and the rest of the frame is spent sliding (up to 4 clips a frame). Moves are substepped at 0.04 units, thinner than any pillar, so nothing tunnels.
- **Jump pads** (glowing orange rings, on the minimap too) sit at `layout().pads` sites, one or two per world. Stepping on one sets your velocity to the pad's launch (up 3.2, forward 2.4 units/s: ≈ 1 unit high, 3 units long), aimed at the arena centre.
- **Knockback**: `applyKnock(view, me, from, strength)` pushes you away from a world point at `strength` units/s, horizontally and vertically (rocket jumps). Weapons reach it as `G.knock(p, s)`.
- **Portals** carry velocity through: the local-frame velocity keeps its coordinates on the far side, scaled by the world-scale ratio like your height, so speed in qu/s is unchanged.
- Console: `hypo.vel()` gives `{vx, vz, vy, y, qu}`; `hypo.knock(p, s)`.

## HUD and feedback

- **Sky**: a gradient from the world's ground colour through the horizon (the fog colour, so distant geometry melts into it) to the zenith, oriented by the true floor normal at your eye, so in hyperbolic space the horizon tilts exactly as the floor does. Hyperbolic skies have faint stars, anchored to the world (radially transported frame) rather than the screen. Portal openings show the destination's sky.
- **Hit markers**: a white X when your shot lands (the server confirms player hits with `hc`), red and larger on a kill. The crosshair blooms when you fire.
- **Damage direction**: a red arc round the crosshair points at whoever hurt you (or the blast) and fades over a second.
- **Death cam**: when fragged you see "FRAGGED BY *name* — *weapon*" for 2.5 s from above and behind where you fell, turned towards your killer if they are in the same world. You are hidden from others (`dead` in your state) and get one second of spawn protection afterwards (cyan tint).
- Name tags and portal labels hide when far away or behind scenery (the sight line is sampled against the scenery every 0.1 units).

## How it works

- `public/geom.js` — shared math (client + server). Points are 4-vectors, isometries 4×4 matrices: hyperboloid model (K=−1), homogeneous coords (K=0), unit 3-sphere (K=+1). Builds the floor tiling by BFS over edge half-turns.
- `public/weapons.js` — weapon switching, firing, rockets/splash, the lance, the first-person view models (walk bob, mouse sway) and the weapon bar.
- `public/sky.js` — the sky pass. `public/hud.js` — crosshair, hit markers, damage arcs, HP, kill feed, scoreboard, death screen, label occlusion. `public/menu.js` — world cards and settings.
- `public/game.js` — WebGL2 renderer. After the view isometry a vertex's visual direction is its xyz, so geodesics through the eye project as straight lines in all three geometries; depth is true geodesic distance. Spherical space is drawn twice (short and long way round). Objects are modelled in Fermi coordinates so "vertical" walls stay perpendicular to the floor.
- `bots.js` — server-side bots (see below). `pickups.js` — health-pickup availability.
- `server.js` — static files + WebSocket rooms. Clients own their movement, victims report projectile hits (first report per bullet wins), hitscan hits are claimed by the shooter and checked with lag compensation; the server runs bots and score at 30 Hz.
- `public/netcode.js` — shared by client and server: message rounding, geodesic interpolation, timeline sampling, the hitscan ray test and the client clock.

Trust model is "friends on a LAN": movement is not validated beyond shape checks; hitscan claims are (see below).

## Netcode

- **Rates**: the server ticks and snapshots at 30 Hz; each snapshot carries the server time `ts` (ms). Clients send their state every frame up to 60 Hz when it changed, and at 10 Hz regardless. Matrix entries go over the wire at ~6 significant digits (`lean`) and are re-orthonormalised on arrival.
- **Clock**: the client pings (`{t:'ping', c}` → `{t:'pong', c, ts}`) in a burst at start, then every 2 s. The offset comes from the fastest of the last 12 round trips (least queueing), eased in so time never jumps. `serverNow()` and `renderTime()` are on `window.hypo`.
- **Interpolation**: remotes are drawn at `renderTime()` = `serverNow()` minus a delay of at least 100 ms, raised automatically by the snapshot stream's measured lateness and jitter. Each remote keeps a 1 s buffer, and the two snapshots either side of the render time are blended **geodesically**: D = A⁻¹B splits into a translation `transl(log(pos D))` and a turn about the vertical, and both are scaled by t, so a player walks the true geodesic at constant speed in every geometry. Portal hops, respawns (dead→alive) and jumps over 1.2 units snap instead of blending; on starvation it extrapolates at most 100 ms, then holds.
- **Lag compensation**: the server records every player's (ts, frame, height, world, dead) each tick for 1 s, the same samples the snapshots carry. Hitscan arrives as `{t:'fire', w, wep, frames, lens, hits:[{id, dmg}], rt}` where `rt` is the shooter's render time (the client's `net()` stamps it). `onFire` rewinds each claimed victim to `rt` with the same interpolation the client used and accepts the hit if the victim's centre is within 0.35 player units of one of the rays (perpendicular distance from the ray frame: sinh⁻¹ / plain / sin⁻¹, with the foot inside the ray). Rejected: rewinds over 250 ms, dead or absent victims or ones in another world or in spawn protection, damage over the weapon's per-hit `dmg`, more hits than pellets (except the piercing rail), and fire faster than the cooldown (a token bucket with ¼ s of slack). The shot is relayed to everyone else as `{t:'fire', id, w, wep, frames, lens}`, and a victim of server-resolved damage gets `{t:'hurt', by, wep, dmg, w, p}` for the damage arc.
- **Robustness**: messages over 16 KB close the socket; each client gets 150 messages/s (burst 300) and the rest are dropped; handlers never throw out of the socket; the WebSocket ping heartbeat still drops dead connections. `HYPO_NET_STATS=1` logs fire/accept/reject/flood counts every 5 s.

## Bots and pickups

- **Bots** fill any world that has a human up to three combatants (one human → two bots) and leave when the humans do. They live in the player list (`bot: true`, no socket), so they show up in snapshots, the scoreboard and the kill feed like anyone else.
- Each 20 Hz tick a bot targets the nearest threat in its world: players or other bots (the current target counts 0.75× nearer so bots don't flicker between targets). It turns toward it, strafes (switching when `walkable` blocks it) and holds 1–1.6 units of range; with nobody in range it wanders.
- **Weapons**: bots use the arsenal by range: railgun far (> 2.6 units), lightning close (< 1.3), machinegun between, and a rocket a quarter of the time at mid range. Machinegun and lightning fire in bursts.
- **Aim**: along the true geodesic, leading moving targets. The target's last two positions are taken into the bot's current eye frame with `log`; geodesics from the eye are straight lines there, so extrapolating that velocity by the rocket's flight time gives the right angular lead (hitscan only leads by the observation lag). Aim noise, the weapon's spread and a slow tracking wobble keep hitscan bots beatable. Rockets aim at the feet.
- **Line of sight**: before firing, the bot samples the geodesic to its target (and the led aim line) against `solidAt`; if scenery is in the way it holds fire and advances/strafes instead, giving up on a target after 2.5 s blocked.
- **Skill**: each bot rolls its own reaction time (0.25–0.75 s before the first shot at a new target), aim noise, strafe rhythm, fire rate and lead accuracy.
- Hits: bot hitscan is resolved on the server against current positions (authoritative, no rewind) and relayed as `fire` for the visuals. Bot rockets are simulated on the server, sent as `shot`, and detonate with a `boom`; human victims work out their own splash from it (as for human rockets, `by` = bot id so bots score), bots in the blast are damaged by the server. A human's client reports its own projectiles hitting a bot as `{t:'npc', kind:'bot'}`. A dead bot is sent with `dead: true` for 2 s, then respawns with 1 s of protection.
- Debug knobs: `HYPO_BOT_STATS=1` logs shots and hits per weapon and line-of-sight holds every 5 s; `HYPO_BOT_LEAD=0` turns leading off; `HYPO_BOTS=n` sets the people-per-world target (0 = no bots).
- **Health pickups**: glowing green orbs at each world's layout pickup sites (also on the minimap). Walk into one below full health to heal 40 (max 100); it comes back after 15 s. Availability is in the snapshot as `k: {world: [bool…]}`; the client asks with `{t:'pickup'}`, the server checks distance and replies `picked`. Bots grab orbs they happen to walk over.

## Audio

Everything is synthesised in `public/audio.js` (no asset files): filtered noise bursts plus a pitched body per weapon, a low boom with a sub thump for rockets, a resonant zap for the lance, soft UI blips. All sounds go through a master gain (`setVolume`) and a compressor, with a short feedback-delay room. The AudioContext is only created on the first click or key press.

- **Spatial**: world-positioned sounds (shots, explosions, pickups taken by others, portal whooshes) pan by their camera-space direction and fade with geodesic distance. The falloff follows the area of the wavefront sphere: intensity ∝ 1/sinh²d in hyperbolic space (exponential; distant fights go quiet fast), 1/d² in euclidean, 1/sin²d in spherical, where a sound gets *louder* again near its antipode because it refocuses there, like light. Clamped to 1 near the source, with a 0.03 floor.
- **Ambience**: a per-world bed of detuned oscillators and filtered noise (eerie in H/H4, airy in E, warm in S/S1), crossfaded over 1.5 s on every world change.
- **Movement**: footstep ticks whose rate follows walking speed, and a landing thud scaled by fall speed.
