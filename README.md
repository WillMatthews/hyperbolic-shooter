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

`1`–`5`, the mouse wheel, or `Q` (last weapon); switching takes 0.2 s. Quake 3 numbers (`ARSENAL` in `public/shared.js`). Every shot travels along a true geodesic, so the guns behave differently in each world.

| # | Weapon | Damage | What it does |
|---|---|---|---|
| 1 | **Machinegun** | 7 per bullet, 10/s | hitscan with a little spread; tracers, sparks and impact flashes |
| 2 | **Shotgun** | 11 pellets × 10 | hitscan cone. In hyperbolic space the cone opens exponentially; in spherical space it re-focuses at the antipode |
| 3 | **Rocket Launcher** | 100 at the centre | fast projectile with a smoke trail; splash falls off linearly from the body's surface over 0.75 units, with knockback on everyone in it, you included (rocket jumps; your own blast does half damage) |
| 4 | **Lightning Gun** | 8 per 50 ms tick | continuous short-range beam (4.6 units) while held, drawn as a jittering bolt along the geodesic |
| 5 | **Railgun** | 100 | hitscan that pierces players; a white core and a spiral of the shooter's colour linger for 0.6 s |

Hitscan rays stop at the floor (K ≤ 0), walls, towers and pillars (sampled with `solidAt`, then bisected); in spherical space the floor isn't solid and a ray is cut just short of a full lap so it can't hit its owner. In hyperbolic space rays end at the fog.

**Hitscan crosses portals.** A ray that meets a portal opening (`rayPortal` in `public/portalgeo.js` solves for the plane exactly: t, tanh t or tan t = o₂/u₂ in the portal's frame) is carried into the destination world with the same `transfer` that carries players, and the rest of its range goes on there (in player units, so the scale ratio is kept), up to three hops. Players in every world it passes through can be hit, and tracers, rails and lightning are drawn segment by segment in each world, so a rail fired into the E→H opening is seen bending into hyperbolic space through the portal. The `fire` message adds `hops: [[{w, f, len}, …] per pellet]`; the server re-derives each continued frame itself (the claimed ray must end in an opening of its world and the claimed destination must match), only trusting the lengths, and checks a victim against the segments in its world. Bots' hitscan continues the same way.

**Trust model: hitscan favours the shooter.** The shooter's client traces each pellet from the eye against the scenery and against every player as it sees them (body sphere plus head sphere), and sends one `{t:'fire', w, wep, frames, lens, hits:[{id, dmg}]}` naming who it hit. The server checks the claims (lag compensation, below), applies the damage, sends the shooter `hc` with the damage (one per victim per volley, so a shotgun blast is one confirmation) and the victim `hurt`, and relays the rays to everyone else as `{t:'fire', id, w, wep, frames, lens}` for visuals (bots' hitscan uses the same relay). Rockets are still detonated by their shooter (`boom`), and each client computes its own splash and knockback (victim-side `hit`); the shooter reports splash on bots (`npc`).

**Feedback**: a hit beep whose pitch rises with damage (played at once for your own hitscan, the server's `hc` is then skipped), a distinct kill sound, floating damage numbers that merge for rapid hits (toggle in settings), muzzle flashes, a view kick per weapon (the crosshair never moves), and the effects in `public/fx.js`: camera-facing soft ribbons and billboards built in camera space once per view, with additive glow plus a translucent copy so they read against bright scenery.

## Items and loadout

You spawn Quake 3 style with the **machinegun and 100 bullets**, nothing else; everything else is on the map. Walk over an item to take it — only if it does you any good (no health at full health, no armour at 200, no ammo at 200). Numbers in `ITEMS` (`public/shared.js`).

| Item | Gives | Cap | Respawn |
|---|---|---|---|
| Health (green orb) | +25 hp | 100 | 35 s |
| Mega Health (big blue orb) | +100 hp | 200, decays 1/s back to 100 | 35 s |
| Yellow Armour | +50 armour | 200 | 25 s |
| Red Armour | +100 armour | 200, decays 1/s back to 100 | 25 s |
| Shotgun / Rocket Launcher / Lightning Gun / Railgun | the weapon + 10 shells / 10 rockets / 100 cells / 10 slugs (tops up to that, or +1 if you already have more) | ammo 200 | 5 s |
| Ammo box | bullets 50 · shells 10 · rockets 5 · cells 60 · slugs 10 | 200 | 30 s |

- **Armour** soaks ⌈⅔⌉ of every hit while it lasts (100 armour, take 60 → −20 hp, −40 armour).
- **Ammo**: one per shot — a whole shotgun volley, one 50 ms lightning tick, one rocket. Weapons you don't own are greyed on the bar and can't be selected; each owned slot shows its ammo. Picking up a better weapon (mg < sg < lg < rl < rg) switches to it; running dry clicks and switches to the best gun with ammo.
- **Placement** (`layout()`, shared by server and client): the four health orbs as before, a red armour or mega health (alternating round the portal ring) at the arena centre, then railgun, rocket launcher, shotgun, lightning gun, yellow armour, ammo and an extra health over the free tiles. The spherical worlds have fewer items, sharing tiles at offsets. Spawns avoid item tiles where the world is big enough.
- **Authority**: the server owns `hp`, `armor`, `ammo` and `has`; `onFire` and rocket `shot`s are rejected without the weapon or ammo. The inventory goes only to its owner as `{t:'inv', hp, armor, ammo, has}` (on pickups, armour damage, decay, respawn and rejected shots — clients predict their own ammo use in between), so the snapshot stays lean. Pickups: `{t:'pickup', w, id}` → the server checks distance, availability and usefulness and replies `{t:'picked', w, id, kind}` plus an `inv`.
- **Look and sound**: weapon items are the view models, bigger, spinning; armour a jacket tinted yellow/red; ammo a crate banded in the weapon's colour; each sits over a glowing ring and bobs. Minimap icons per type. Pickup sounds: health chime, mega deep chime, armour clank, weapon cha-chunk, ammo click-clack.

## Controls

`WASD` move · mouse look · click fire · `Space` jump (hold to bunny-hop) · `1`–`5` / wheel / `Q` weapons · `←` `→` turn · `Tab` scoreboard · `` ` `` speedometer · `Esc` menu.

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
- **Death effect** (`fx.gibs`): a flash and puff of the player's colour, white-hot sparks and a few small glowing gibs that arc under gravity along the floor normal, skid and fade.
- **Death cam**: when fragged you see "FRAGGED BY *name* — *weapon*" for 2.5 s from above and behind where you fell, turned towards your killer if they are in the same world. You are hidden from others (`dead` in your state) and get one second of spawn protection afterwards (cyan tint).
- Name tags and portal labels hide when far away or behind scenery (the sight line is sampled against the scenery every 0.1 units).

## Announcer

The Unreal Tournament announcer. The server (`announcer.js`, called once from `damage()` per frag) tracks each player's spree (kills since their last death) and multi-kill chain (kills within 3 s of the previous one) and sends `{t:'announce', key, who:{id, name, color}, to?}`:

| Event | Key(s) | Who hears it |
|---|---|---|
| First kill of the match (since start, or since the last human left) | `first_blood` | everyone |
| Chain of 2, 3, 4, 5, 6, 7+ | `double_kill` `multi_kill` `mega_kill` `ultra_kill` `monster_kill` `ludicrous_kill` | the killer |
| Spree of 5, 10, 15, 20, 25, 30 (also a feed line) | `killing_spree` `rampage` `dominating` `unstoppable` `godlike` `wicked_sick` | everyone |
| Ending someone's spree of 5+ (feed: "X ended Y's rampage") | `spree_ended` | the killer |
| Killing whoever last killed you | `payback` | the killer |
| Railgun or machinegun kill whose last volley met the head sphere first (the shooter's trace flags `head: true`; trusted like the rest of the claim) | `headshot` | the killer |
| Top scorer changes (sole top score above 0; a tie keeps the old leader) | `lead_taken` / `lead_lost` | the new / old leader |
| The rocket went through a portal before it hit, or in spherical space the ray or rocket travelled more than π (half way round the universe) | `round_the_world` | everyone |
| Otherwise: the killer came through a portal under 1 s ago, or the victim did and a rocket finished them | `non_euclidean` | everyone |

Bots earn them too (only the broadcast ones are heard). Rocket booms carry `far` (path length) and `ported` for the specials; hitscan uses the lag-compensated ray distance.

The client (`public/announcer.js`) plays one clip at a time through the master volume, ducking the other sounds: multi-kills before sprees before first blood before the rest, your own before other people's, anything waiting over 2.5 s dropped, and a newer multi-kill or spree replaces a queued one (a double then a multi plays just the multi). Your own events show big centred text; other people's sprees a smaller line. "Prepare… Fight!" plays once when you join. Settings → **announcer** turns it all off.

**Custom clips**: drop files named after the keys (`rampage.wav`, `double_kill.ogg`, …, `.wav`/`.ogg`/`.mp3`) into `public/sfx/announcer-custom/` (gitignored). The server lists that folder at `GET /sfx/announcer-custom/`; a custom clip replaces the generated `public/sfx/announcer/<key>.mp3`, any missing key falls back to it, and `prepare` plays only if you supply it. Clips are fetched and decoded on the first click or key press; `hypo.announcer()` in the console shows which file each key uses.

## How it works

- `public/geom.js` — shared math (client + server). Points are 4-vectors, isometries 4×4 matrices: hyperboloid model (K=−1), homogeneous coords (K=0), unit 3-sphere (K=+1). Builds the floor tiling by BFS over edge half-turns.
- `public/weapons.js` — the arsenal: switching, hitscan tracing, rockets/splash, the first-person view models (walk bob, mouse sway) and the weapon bar. `public/fx.js` — transient weapon effects (tracers, rails, lightning, sparks, smoke, flashes).
- `public/sky.js` — the sky pass. `public/hud.js` — crosshair, hit markers, damage arcs, HP, kill feed, scoreboard, death screen, label occlusion. `public/menu.js` — world cards and settings.
- `public/render.js` — the WebGL2 renderer (see Rendering). `public/post.js` — offscreen target, bloom, FXAA, tonemap. `public/game.js` — the game loop and draw order. After the view isometry a vertex's visual direction is its xyz, so geodesics through the eye project as straight lines in all three geometries; depth is true geodesic distance. Spherical space is drawn twice (short and long way round). Objects are modelled in Fermi coordinates so "vertical" walls stay perpendicular to the floor.
- `bots.js` — server-side bots (see below). `pickups.js` — item availability, what an item gives, armour absorption, decay. `announcer.js` — kill streaks and announcer events.
- `server.js` — static files + WebSocket rooms. Clients own their movement, victims report projectile hits (first report per bullet wins), hitscan hits are claimed by the shooter and checked with lag compensation; the server runs bots and score at 30 Hz.
- `public/netcode.js` — shared by client and server: message rounding, geodesic interpolation, timeline sampling, the hitscan ray test and the client clock.

Trust model is "friends on a LAN": movement is not validated beyond shape checks; hitscan claims are (see below).

## Rendering

- **Materials** (`public/render.js`): `draw(mesh, M, tint, {mat})` picks a procedural material in the main shader: `floor` (tile panels with seams to the corners and a ring, grain, wear, scuffs, edge lines), `stone` (staggered bricks, walls and arches), `metal` (panels, rivets, banding, bevels: pillars, towers, ammo boxes), `crate` (planks, frame, diagonal brace, nails), `concrete` (blotches, pores, formwork seams, tie holes), `hazard` (yellow/black stripes with wear), plus `avatar` and `plain`. Patterns run on a per-vertex **local coordinate** (`aLoc`, the model's flat coords before the Fermi map, so they stick to the mesh) and, on `box()` faces, **face coordinates** (u, v along the face and its size, for frames and bevels). Every line is widened by `fwidth` and noise fades to its mean once a cell is a couple of pixels wide, so nothing shimmers. `Builder.push(p, c, e)` still works (no normal = unlit, colour as is).
- **Lighting** is per pixel from each vertex's local normal (`aNrm`; the old per-vertex bake is gone): a hemisphere term (white tinted towards the world's sky above and its ground below), a soft warm key light, and a rim term on grazing faces in the horizon colour (normal from screen derivatives, so it needs no orientation). Fake AO: floor tiles darken towards wall edges (`ao.wall`, the tile's open-edge mask), round the corner pillars and round a tower's base; anything standing on the floor gets a contact shadow near its foot. Fog still blends to the horizon colour.
- **Players** get an emissive band round the torso and a glowing visor in their colour, a strong rim in their colour, half the fog, and an **outline hull**: the avatar drawn first in its colour, every vertex pushed out from the body's centre in local coords and re-mapped through the Fermi coordinates in the vertex shader, its depth pushed back so the body covers it except at the silhouette. The hull is a few pixels wide at any range (capped near the body's size), so enemies read against every palette, in portal views and the spherical long-way pass too.
- **Post** (`public/post.js`, settings → **bloom**, on by default): the scene renders into an RGBA16F target (RGBA8 if the GPU can't) with a depth-stencil renderbuffer, so the portal stencil passes work unchanged. A soft-knee bright pass at half resolution, separable gaussian blurs at ¼ and ⅛, and one composite: FXAA, bloom, a soft-shoulder tonemap (identity below 0.8) and a light vignette. Emissive draws (`glow`, fx additive batches) are multiplied by `R.boost` (1.7 with bloom) so rails, lightning, rocket exhaust and explosions, muzzle flashes, portal rims, pads, item glows and the tower light bands rise above the threshold while lit scenery stays under it. Bloom off at load renders straight to the canvas with its own MSAA (the old path); toggled off mid-game it keeps the offscreen path with FXAA only. `hypo.postSamples = 4` renders the scene multisampled and resolves it instead of FXAA (noticeably more GPU time on an Intel iGPU); `-1` bypasses post.
- **Performance**: `draw()` multiplies into a scratch matrix and culls from it (no allocation), per-draw uniforms are only re-sent when they change, `tileAt` (the inner loop of `solidAt`, so label occlusion, movement and bots) compares a monotonic score instead of `acosh` and allocates nothing, and `solidAt` returns early above the tallest scenery. fx batches are built once per view and reused by the spherical long-way pass (two buffers, no re-upload). The minimap redraws at 20 Hz with an allocation-free edge loop; the weapon bar touches the DOM only on change. `hypo.perf(true)` … `hypo.perf()` reports p50/p90/p99/max ms per frame section, with GPU time from `EXT_disjoint_timer_query_webgl2`.

## Netcode

- **Rates**: the server ticks and snapshots at 30 Hz; each snapshot carries the server time `ts` (ms). Clients send their state every frame up to 60 Hz when it changed, and at 10 Hz regardless. Matrix entries go over the wire at ~6 significant digits (`lean`) and are re-orthonormalised on arrival.
- **Clock**: the client pings (`{t:'ping', c}` → `{t:'pong', c, ts}`) in a burst at start, then every 2 s. The offset comes from the fastest of the last 12 round trips (least queueing), eased in so time never jumps. `serverNow()` and `renderTime()` are on `window.hypo`.
- **Interpolation**: remotes are drawn at `renderTime()` = `serverNow()` minus a delay of at least 100 ms, raised automatically by the snapshot stream's measured lateness and jitter. Each remote keeps a 1 s buffer, and the two snapshots either side of the render time are blended **geodesically**: D = A⁻¹B splits into a translation `transl(log(pos D))` and a turn about the vertical, and both are scaled by t, so a player walks the true geodesic at constant speed in every geometry. Portal hops, respawns (dead→alive) and jumps over 1.2 units snap instead of blending; on starvation it extrapolates at most 100 ms, then holds.
- **Lag compensation**: the server records every player's (ts, frame, height, world, dead) each tick for 1 s, the same samples the snapshots carry. Hitscan arrives as `{t:'fire', w, wep, frames, lens, hits:[{id, dmg}], rt}` where `rt` is the shooter's render time (the client's `net()` stamps it). `onFire` rewinds each claimed victim to `rt` with the same interpolation the client used and accepts the hit if the victim's centre is within 0.35 player units of one of the rays (perpendicular distance from the ray frame: sinh⁻¹ / plain / sin⁻¹, with the foot inside the ray). Rejected: rewinds over 250 ms, dead or absent victims, ones in a world the ray never reached (see portals above) or in spawn protection, damage over the weapon's per-hit `dmg`, more hits than pellets (except the piercing rail), and fire faster than the cooldown (a token bucket with ¼ s of slack). Several hits on one victim in a volley are summed into one `hurt` and one `hc`; a fragged client that still reports itself alive is treated as dead for 0.5 s so it cannot be fragged twice. The shot is relayed to everyone else as `{t:'fire', id, w, wep, frames, lens, hops?}`, and a victim of server-resolved damage gets `{t:'hurt', by, wep, dmg, w, p}` for the damage arc.
- **Robustness**: messages over 16 KB close the socket; each client gets 150 messages/s (burst 300) and the rest are dropped; handlers never throw out of the socket; the WebSocket ping heartbeat still drops dead connections. `HYPO_NET_STATS=1` logs fire/accept/reject/flood counts every 5 s.

## Bots and pickups

- **Bots** fill any world that has a human up to three combatants (one human → two bots) and leave when the humans do. They live in the player list (`bot: true`, no socket), so they show up in snapshots, the scoreboard and the kill feed like anyone else.
- Each 30 Hz tick a bot targets the nearest threat in its world: players or other bots (the current target counts 0.75× nearer so bots don't flicker between targets).
- **Movement**: bots run the humans' Q3 pmove (`public/movement.js`, imported by the server; the portal geometry it needs lives in the DOM-free `public/portalgeo.js`), two substeps a tick, with the same sliding collision and jump pads. In a fight they circle-strafe holding 1–1.6 units of range, flip direction at irregular intervals, hop now and then, and side-step (sometimes with a jump) when the target's crosshair is on them. With nobody in range they roam bunny-hopping: jump held, strafe side flipped each hop, view turned into the strafe while airborne. A step into a portal opening is undone (bots stay in their world); a stalled bot flips its strafe or turns away.
- **Weapons**: bots play by the same item rules (machinegun at spawn, ammo per shot). They pick by range — railgun far (> 2.6 units), lightning close (< 1.3), machinegun between, a rocket a quarter of the time at mid range — among the weapons they have ammo for, falling back to the next best. Machinegun and lightning fire in bursts.
- **Items**: bots take whatever they walk over and can use, and every few seconds may head for something they want (a weapon they lack, armour, health when hurt — the mega above all — ammo when low), strafing towards it while still shooting; they give up on an item after 8 s.
- **Aim**: deliberately human. The bot keeps a lagged estimate of the target — position and velocity filtered in its eye frame's log coordinates (geodesics from the eye are straight lines there), stored as world points so its own motion doesn't disturb them — so it tracks a steady strafe but overshoots every reversal. Its view turns toward that estimate at a capped angular rate and it holds fire while turning fast. Shots go along the view with noise that grows with the target's angular speed; the lightning gun's beam also wanders slowly; the railgun only fires after the view has been settled on target for a moment. Rockets lead by the flight time, aimed at the feet (better bots) or the body.
- **Line of sight**: before firing, the bot samples the geodesic to its target (and the led aim line) against `solidAt`; if scenery is in the way it holds fire and advances/strafes instead, giving up on a target after 2.5 s blocked.
- **Difficulty**: `HYPO_BOT_SKILL` 1–5 (Q3's I Can Win … Nightmare!, default 2 ≈ Hurt Me Plenty) picks a row of `LEVELS` in `bots.js` — reaction time, turn rate, estimate lags, aim noise, lightning wander, how steady before shooting, rail settle time, burst and pause lengths, hesitation after rail/rocket/shotgun shots, rocket frequency and feet-aiming, dodge and hop rates — with ±12 % jitter per bot. Measured against a scripted lone human in E (one bot, `HYPO_BOTS=2`, 150 s each; the "strafe" human runs pmove with Q3 A/D reversals every 0.25–0.7 s and the odd jump; items on; single runs, so ±30 %):

  | | still: a kill every | strafing: a kill every | mg / lg / rg accuracy (still → strafing) |
  |---|---|---|---|
  | old bots | 12.5 s | 9.4 s | 45/44/4 % → 55/46/18 % |
  | skill 1 | 30 s | 75 s | 34/17/20 % → 16/3/0 % |
  | skill 2 | 19 s | 19 s | 32/7/13 % → 19/15/0 % |
  | skill 3 | 8 s | 15 s | 44/30/30 % → 34/9/9 % |
  | skill 5 | 5 s | 6 s | 96/89/57 % → 64/62/50 % |

  Rockets do much of the damage to a passive target at every level (their splash is counted by the victim, not in these accuracies).
- Hits: bot hitscan is resolved on the server against current positions (authoritative, no rewind) and relayed as `fire` for the visuals. Bot rockets are simulated on the server, sent as `shot`, and detonate with a `boom`; human victims work out their own splash from it (as for human rockets, `by` = bot id so bots score), bots in the blast are damaged by the server. A human's client reports its own projectiles hitting a bot as `{t:'npc', kind:'bot'}`. A dead bot is sent with `dead: true` for 2 s, then respawns with 1 s of protection.
- Debug knobs: `HYPO_BOT_STATS=1` logs shots and hits per weapon and line-of-sight holds every 5 s; `HYPO_BOT_LEAD=0` turns leading off; `HYPO_BOTS=n` sets the people-per-world target (0 = no bots).
- **Item availability** is in the snapshot as `k: {world: [bool…]}`, one per `layout().pickups` site (see Items above).

## Audio

Everything except the announcer is synthesised in `public/audio.js` (no asset files): filtered noise bursts plus a pitched body per weapon, a low boom with a sub thump for rockets, a resonant zap for the railgun, a looping crackle while the lightning gun is held, Q3-style hit beeps pitched by damage and a kill chime, soft UI blips. All sounds go through a master gain (`setVolume`) and a compressor, with a short feedback-delay room. The AudioContext is only created on the first click or key press.

- **Spatial**: world-positioned sounds (shots, explosions, pickups taken by others, portal whooshes) pan by their camera-space direction and fade with geodesic distance. The falloff follows the area of the wavefront sphere: intensity ∝ 1/sinh²d in hyperbolic space (exponential; distant fights go quiet fast), 1/d² in euclidean, 1/sin²d in spherical, where a sound gets *louder* again near its antipode because it refocuses there, like light. Clamped to 1 near the source, with a 0.03 floor.
- **Ambience**: a per-world bed of detuned oscillators and filtered noise (eerie in H/H4, airy in E, warm in S/S1), crossfaded over 1.5 s on every world change.
- **Movement**: footstep ticks whose rate follows walking speed, and a landing thud scaled by fall speed.
