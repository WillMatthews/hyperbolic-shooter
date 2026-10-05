# Hypo

A browser multiplayer shooter in non-euclidean space, in the spirit of *Hyperbolica*.

```
npm install
npm start          # http://localhost:8080 (PORT=… to change); LAN URLs are printed
```

Six worlds, linked in a ring by see-through portals (`RING` in `public/shared.js`: E → H7 → H → H4 → S1 → S → E):

| World | K | Floor tiling | What you notice |
|---|---|---|---|
| **Heptagon Gardens** (H7) | −1 | {7,3} heptagons | the showcase: Escher's Circle Limit to walk in (see below) |
| Hyperbolic | −1 | {5,4} pentagons | horizon bends down into a bowl, space grows exponentially, bullets drift upward |
| Euclidean | 0 | {4,4} squares | baseline |
| Spherical | +1 | {5,3} dodecahedron | the floor wraps up into the sky; you can see your own back; bullets circle the universe and can hit you |

Deep Hyperbolic (H4, {8,4}, K −4) and Tiny Planet (S1, a {4,3} cube, K +4) are the same geometries at four times the curvature.

### Heptagon Gardens

The "wow" world (`public/garden.js`): the classic hyperbolic picture, heptagons three to a corner, in seven jewel colours (`rainbow`: a proper greedy colouring that starts each tile on a different colour, so all seven are used), a night-garden sky and ambience. No random towers and no corner pillars (its corners are only 0.57 apart). Its landmarks are fixed geometry, placed in `layout()` right after the portals; items, pads, spawns and random props keep off them (`busy` tiles, keep-out circles), and they are ordinary props for collision, hitscan, bots and the minimap.

- **The plaza** (centre tile): a {7/3} heptagram on the floor and two signs.
- **Rings of spires** at radii 1.4, 2.4 and 3.3, each spaced 1.8 apart round its circle: 7, 19 and 47 places (on a flat floor 5, 8 and 12) — the circumference 2π·sinh r grows exponentially. Gold, cyan and magenta crowns. A spire that would stand in a portal approach, an avenue or the triangle is left out and its spot marked by a ring on the floor (7/7, 13/19, 46/47 stand).
- **Geodesic Avenue and Parallel Row**: two lines of lamp-posts on glowing stripes, both perpendicular to one radial line and 0.55 apart there — ultraparallel geodesics. Both dead straight (stand on one: its lamps line up to the horizon) yet they drift apart both ways: 2.6 apart at the ends. Signs give the separations.
- **The triangle**: three stone beams on obelisks along the sides of a geodesic triangle (circumradius 1.3), stripes on the floor under them. Its angles are signed at the corners: 33° + 33° + 33° = 98°.

176 tiles (like H), 171 props (66 spires, 20 lamps, 3 obelisks, 3 beams, the rest the usual crates, walls, barrels and two clusters). `node tools/ring-test.mjs` checks every world's layout, crosses every portal of the ring with pmove both ways (and back), and walks a botnav-following walker from every H7 spawn to both its portals and from the neighbours through H7 and out the other side.

## Tutorial

**Tutorial** on the menu (or `?tutorial` in the URL): a solo "learn the space" run in the real worlds, entirely client-side (`public/tutorial.js`; no server match, nothing is sent, so it works without entering the lobby). You get every gun, ammo stays topped up, items are taken and respawn locally (4 s), damage (your own rockets) is local, never below 1 hp. A checklist in the HUD and floating signs in the world; `T` takes you to the next station; `Esc` pauses (resume / leave). Seven stations, ticked off as you do them:

1. **Move** — bunny-hop/strafe-jump to 450 ups (the speedometer is on).
2. **Weapons** — five orange target dummies (dummy remotes: hit markers, flinch, damage numbers); hit one with each gun.
3. **Items** — take any item (the red armour is just behind the start).
4. **Rocket jump** — get onto the platform with its ramps removed (a rocket knock, then standing on a deck).
5. **Portal** — walk through the arch to Heptagon Gardens.
6. **Triangle** — touch all three obelisks; the corners show their angles.
7. **Round the world** — on the Tiny Planet walk straight (little turning) and arrive back where you started (a spot whose great circle misses scenery and portals is chosen for the warp).

The E stations are cleared of props for the tutorial (client-side only, restored after). Finishing all opens a **Ready** panel in the menu: **Join a match** enters the lobby and readies up (or joins a running match). A match starting while you're in the tutorial with the lobby open pulls you out of it and into the match.

## Weapons

`1`–`5`, the mouse wheel, or `Q` (last weapon); switching takes 0.2 s. Quake 3 numbers (`ARSENAL` in `public/shared.js`). Every shot travels along a true geodesic, so the guns behave differently in each world.

| # | Weapon | Damage | What it does |
|---|---|---|---|
| 1 | **Machinegun** | 7 per bullet, 10/s | hitscan with a little spread (0.02 rad in E, tighter in hyperbolic worlds: see Balance); tracers, sparks and impact flashes |
| 2 | **Shotgun** | 11 pellets × 10 | hitscan cone. In hyperbolic space the cone opens exponentially; in spherical space it re-focuses at the antipode |
| 3 | **Rocket Launcher** | 100 at the centre | fast projectile with a smoke trail; splash falls off linearly from the body's surface over 0.75 units, with knockback on everyone in it, you included (rocket jumps; your own blast does half damage) |
| 4 | **Lightning Gun** | 8 per 50 ms tick | continuous short-range beam (4.6 units) while held, drawn as a jittering bolt along the geodesic |
| 5 | **Railgun** | 100 | hitscan that pierces players; a white core and a spiral of the shooter's colour linger for 0.6 s |

Hitscan rays stop at the floor (K ≤ 0), walls, towers, pillars and props (sampled with `solidAt`, then bisected); in spherical space the floor isn't solid and a ray is cut just short of a full lap so it can't hit its owner. In hyperbolic space rays end at the fog.

**Hitscan crosses portals.** A ray that meets a portal opening (`rayPortal` in `public/portalgeo.js` solves for the plane exactly: t, tanh t or tan t = o₂/u₂ in the portal's frame) is carried into the destination world with the same `transfer` that carries players, and the rest of its range goes on there (in player units, so the scale ratio is kept), up to three hops. Players in every world it passes through can be hit, and tracers, rails and lightning are drawn segment by segment in each world, so a rail fired into the E→H opening is seen bending into hyperbolic space through the portal. The `fire` message adds `hops: [[{w, f, len}, …] per pellet]`; the server re-derives each continued frame itself (the claimed ray must end in an opening of its world and the claimed destination must match), only trusting the lengths, and checks a victim against the segments in its world. Bots' hitscan continues the same way.

**Trust model: hitscan favours the shooter.** The shooter's client traces each pellet from the eye against the scenery and against every player as it sees them (body sphere plus head sphere), and sends one `{t:'fire', w, wep, frames, lens, hits:[{id, dmg}]}` naming who it hit. The server checks the claims (lag compensation, below), applies the damage, sends the shooter `hc` with the damage (one per victim per volley, so a shotgun blast is one confirmation) and the victim `hurt`, and relays the rays to everyone else as `{t:'fire', id, w, wep, frames, lens}` for visuals (bots' hitscan uses the same relay). Rockets are still detonated by their shooter (`boom`), and each client computes its own splash and knockback (victim-side `hit`); the shooter reports splash on bots (`npc`).

**Feedback**: a hit beep whose pitch rises with damage (played at once for your own hitscan, the server's `hc` is then skipped), a distinct kill sound, floating damage numbers that merge for rapid hits (toggle in settings), muzzle flashes, a view kick per weapon (the crosshair never moves), and the effects in `public/fx.js`: camera-facing soft ribbons and billboards built in camera space once per view, with additive glow plus a translucent copy so they read against bright scenery.

**Hit feedback** (`public/marks.js`, its own overlay canvas above the crosshair, which it never redraws):

- **Hit markers** coloured by the volley's damage: white for a bullet, yellow around 45, red from ~80 (a rail); rapid hits within 0.12 s merge, so a lightning stream warms up. Thicker and bigger with damage.
- **Headshot**: a machinegun or railgun volley whose ray met the head sphere first gets a gold X inside a ring that snaps open, and a bright bell "ding" over the hit beep (the same `head` flag the announcer's *Headshot!* uses).
- **Flinch**: the victim's avatar tilts back away from the shooter (0.32 rad, 0.035 units of push) and flashes white for 0.22 s — a transform and tint on the existing avatar draw. The shooter sees it at once for their own hits; the server broadcasts `{t:'fl', id, by, dmg}` from `damage()` for every non-lethal hit (bots', rockets', barrels' too), and a shooter skips the echo of their own.
- **Kill confirm**: on the server's `hc` with `kill`, a red X, a burst of spikes and a little skull pop over the crosshair (0.65 s), the kill chime, and a hitstop-like jolt of the view model (0.14 s, back and down). The aim never moves.

### Balance

Play found the machinegun useless at range in hyperbolic space (100 bullets, no kills) and short of ammo. The reason is geometry: a target's angular radius is asin(sinh r / sinh d) in H against atan(r / d) in E — at 4 units it is 0.0055 rad in H against 0.0375 in E, smaller than the old 0.025 rad spread by a factor of 4.5.

- **Spread is a footprint, not an angle** (`spreadIn` in `public/shared.js`, used by the client, bots and the test). In a hyperbolic world the cone is narrowed so that at `spreadAt` player units it is as wide as the euclidean cone there: sin θ = sinh(R tan θ_E) / sinh R. Machinegun 0.02 rad in E (was 0.025; Q3's is 200/8192 ≈ 0.024) matched at 3 units → 0.006 rad in H; shotgun 0.09 matched at 1.5 units → 0.064 in H, 0.027 in H4. Floor at a quarter of the E spread (H4's machinegun is 0.005), and never wider than E (spherical targets look *bigger* at range, and near the antipode the match would blow up). This is curvature-aware because a flat number can't be right in both E and H: tuned for H@4 it would be a laser in E, tuned for E it can't hit in H.
- The shotgun's first pellet is now on the axis, as its comment always said (it had a random disc of the full spread).
- **Ammo**: the bullet box gives 100 (was 50) and respawns in 20 s (was 30); you still spawn with 100.
- No damage falloff: the machinegun's problem was hitting, not killing, and falloff would only make range worse.
- **Lightning gun range unchanged** at 4.6 units in every world: measured, 95 % of ticks still land at 4 units in H with perfect aim, and at 4.6 units in H a target is 0.003 rad across — the same apparent size as at ~49 units in E — so a longer beam in H would reach things nobody can see. Rail and rocket unchanged.

`node tools/balance.mjs`: a perfect-aim, stationary shooter (only weapon spread) against a target strafing at 320 qu/s with A/D reversals every 0.25–0.7 s; hitscan rays tested against the body and head spheres, rockets flown along the geodesic without lead. Hit % and median time-to-kill on 100 hp, no armour (400 trials):

| | E@1 | E@2 | E@4 | H@1 | H@2 | H@4 |
|---|---|---|---|---|---|---|
| mg before | 100 % 1.4 s | 100 % 1.4 s | 100 % 1.4 s | 100 % 1.4 s | 96 % 1.4 s | **3 %, never** |
| mg after | 100 % 1.4 s | 100 % 1.4 s | 100 % 1.4 s | 100 % 1.4 s | 100 % 1.4 s | **54 %, 2.3 s** |
| sg before | 100 % 0 s | 70 % 1.0 s | 2 %, never | 100 % 0 s | 2 %, never | 0 % |
| sg after | 100 % 0 s | 72 % 1.0 s | 10 % 8 s | 100 % 0 s | **29 % 2.0 s** | 9 % 9 s |
| lg | 100 % 0.6 s | 100 % 0.6 s | 100 % 0.6 s | 100 % 0.6 s | 100 % 0.6 s | 95 % 0.6 s |
| rg | 100 % 0 s | 100 % 0 s | 100 % 0 s | 100 % 0 s | 100 % 0 s | 100 % 0 s |
| rl (no lead) | 28 % 4.3 s | 23 % 5.9 s | 31 % 4.9 s | 32 % 4.2 s | 29 % 4.5 s | 38 % 4.1 s |

("never" = not within 12 s.) With perfect instant aim the strafing doesn't matter to hitscan; it is there for the rockets.

## Items and loadout

You spawn Quake 3 style with the **machinegun and 100 bullets**, nothing else; everything else is on the map. Walk over an item to take it — only if it does you any good (no health at full health, no armour at 200, no ammo at 200). Numbers in `ITEMS` (`public/shared.js`).

| Item | Gives | Cap | Respawn |
|---|---|---|---|
| Health (green orb) | +25 hp | 100 | 35 s |
| Mega Health (big blue orb) | +100 hp | 200, decays 1/s back to 100 | 35 s |
| Yellow Armour | +50 armour | 200 | 25 s |
| Red Armour | +100 armour | 200, decays 1/s back to 100 | 25 s |
| Shotgun / Rocket Launcher / Lightning Gun / Railgun | the weapon + 10 shells / 10 rockets / 100 cells / 10 slugs (tops up to that, or +1 if you already have more) | ammo 200 | 5 s |
| Ammo box | bullets 100 · shells 10 · rockets 5 · cells 60 · slugs 10 | 200 | 30 s (bullets 20 s) |

- **Armour** soaks ⌈⅔⌉ of every hit while it lasts (100 armour, take 60 → −20 hp, −40 armour).
- **Ammo**: one per shot — a whole shotgun volley, one 50 ms lightning tick, one rocket. Weapons you don't own are greyed on the bar and can't be selected; each owned slot shows its ammo. Picking up a better weapon (mg < sg < lg < rl < rg) switches to it; running dry clicks and switches to the best gun with ammo.
- **Placement** (`layout()`, shared by server and client): the four health orbs as before, a red armour or mega health (alternating round the portal ring) at the arena centre, then railgun, rocket launcher, shotgun, lightning gun, yellow armour, ammo and an extra health over the free tiles. The spherical worlds have fewer items, sharing tiles at offsets. Spawns avoid item tiles where the world is big enough.
- **Authority**: the server owns `hp`, `armor`, `ammo` and `has`; `onFire` and rocket `shot`s are rejected without the weapon or ammo. The inventory goes only to its owner as `{t:'inv', hp, armor, ammo, has}` (on pickups, armour damage, decay, respawn and rejected shots — clients predict their own ammo use in between), so the snapshot stays lean. Pickups: `{t:'pickup', w, id}` → the server checks distance, availability and usefulness and replies `{t:'picked', w, id, kind}` plus an `inv`.
- **Look and sound**: weapon items are the view models, bigger, spinning; armour a jacket tinted yellow/red; ammo a crate banded in the weapon's colour; each sits over a glowing ring and bobs. Minimap icons per type. Pickup sounds: health chime, mega deep chime, armour clank, weapon cha-chunk, ammo click-clack.

## Arena props

Cover and verticality without shrinking the arenas: every world has crates (single, and stacks of three), low metal walls, explosive barrels, and multi-level clusters — concrete platforms on four legs (0.45 units high, 0.39 of headroom underneath, so you can walk under them), ramps (≤ 33°) up to them, and steel bridges with side rails spanning two platforms on neighbouring tiles. Counts: H 183 props (8 platforms, 2 bridges, 7 ramps), H4 108, E 133, S 18, S1 5 (a platform, a crate, a wall, two barrels).

- **Generation** (`makeProps` in `public/shared.js`, part of `layout()`; Heptagon Gardens' landmarks are passed in first as fixed props): seeded per world (Fisher-Yates, never `sort` with a random comparator, which differs between JS engines), so server, clients and bots agree; the server sends a fingerprint in `welcome` and the client warns in the console on a mismatch. Clusters sit on tile centres in the inner rings; small props are scattered 1–2 per tile. Everything keeps clear of spawn points, portal approaches, jump pads and their landing zones, item sites, the CTF flag stand, pillars, towers and the arena wall (spawn points and items may sit under a deck; ramps may start beside a spawn point).
- **Model**: `{id, kind, M, dims, parts, group}` — `M` a floor frame, `dims` [x, height, z] in player units, `parts` the solids, modelled in the frame's Fermi coordinates like towers and pillars: boxes whose top may slope linearly (ramps), or upright cylinders (barrels). Local y is the true height above the floor, so a flat top in curved space is the equidistant surface you stand on, and the drawn deck is the collision deck.
- **Collision** (`geom.js`): `attachProps` buckets props per tile (anything that can touch a point whose nearest tile is that one), `solidAt` treats prop parts as solid (so hitscan, rockets — sampled along each step so they can't skip a thin prop — bot line of sight, label occlusion and the death cam all see them), `walkable(…, y)` blocks walking into a prop's side, `propSpan`/`groundHeight` give the ground, ceiling and blocking at a point, `propNear` finds the prop a ray ended on. Bridge rails and girders are visual only: you can fall off a bridge.
- **Look**: wooden crates with dark framing and braces, ribbed steel walls with a hazard kick-stripe, concrete platforms with hazard-striped edges, ridged ramps, steel bridges with railings, red barrels with a black-and-yellow band. Drawn with `draw(…, {mat})` hints (`crate`, `metal`, `concrete`, `hazard`) for the shader's material system. Faint footprints on the minimap (decks brighter, barrels as red dots).

### Explosive barrels

Barrels have 40 hp and respawn after 30 s (popping up out of the floor; never inside someone). Any weapon damages them: a hitscan claim may include `{barrel: id, w, dmg}` per pellet that ended on one — the server checks that the claimed ray segment ends at the barrel (no rewind, barrels don't move) — rocket splash damages them (the server applies it from every accepted `boom`, bots' too), and bots' hitscan does when it stops on one. At 0 hp the server broadcasts `{t:'barrel', id, w, p, by, bid}`: a blast like a big rocket, 100 at the centre falling off over 1.0 units from the victim's surface, with knockback. Humans work out their own damage and knockback from it (reported as a `hit` with `wep: 'barrel'`, deduplicated by `bid`), bots are damaged on the server, and barrels in reach take the same falloff 0.15 s later — chain reactions, all credited to whoever set off the first. Kills go through `damage()` (they count for the frag limit) and the feed reads "X ▸ Y (barrel)". The dead set is in the snapshot as `bd: {world: [ids]}`; a new match puts every barrel back. **Instagib**: barrels stay; a rail (100) destroys one outright, and since one-hit rules apply to other players' damage, its blast kills anyone it reaches.

## Controls

`WASD` move · mouse look · click fire · `Space` jump (hold to bunny-hop) · `C` / `Ctrl` crouch (land crouched at speed to slide) · `1`–`5` / wheel / `Q` weapons · `←` `→` turn · `Tab` scoreboard · `` ` `` speedometer · `N` FPS / net readout · `Esc` menu.

Browsers don't let a page swallow `Ctrl+W`, so crouch-walking forward with `Ctrl` would close the tab: while you're in a match the page asks before unloading. `C` is the safe crouch key.

The menu has a **settings** panel, saved in your browser (localStorage), and each world card shows who is playing there right now:

- mouse sensitivity, field of view (60–120°, default 100°), master volume, damage numbers, announcer, **movement style** (vq3 / cpm);
- **kill feed**: *full* (frags, suicides, spree lines, match notes, chat), *frags only* (frags, suicides, spree lines) or *off*;
- **FPS / net readout** (also `N`): a corner box with rAF frames per second, 95th-percentile frame time, ping (last round trip, min of recent ones in brackets), snapshot arrival jitter, snapshots per second and late snapshots (WebSocket is TCP, so a stall shows as *late* rather than lost), plus a frame-time sparkline;
- **crosshair** (`public/crosshair.js`): style (cross, dot, circle, cross + dot, T), size, thickness, gap, colour (presets or a custom picker), outline, opacity, with a live preview that also shows the hit and kill markers.

Dead (after the death cam) or spectating: click / `Space` next player, `V` free-fly (`WASD`, `E`/`Q` up/down, `Shift` faster), `F` eye / chase cam.

## Lobby and match flow

After entering a name you land in the **lobby**: players with ready ticks (♛ = host), a colour picker (colours are unique), the match settings, a chat box, the six worlds as start-world cards, **READY** and **Tutorial**. The first human in is the host and the only one who can change settings, press **Start now** or kick bots; when the host leaves, the longest-connected human takes over. An empty server resets the settings.

| Setting | Default | |
|---|---|---|
| mode | Free for all | `ffa`, `instagib`, `tdm` (team deathmatch) or `ctf` (capture the flag): see Team modes |
| frag limit | 20 | 0 = none (free for all, instagib) |
| team frag limit / capture limit | 50 / 3 | TDM / CTF, 0 = none |
| red base / blue base | Hyperbolic / Spherical | CTF: any two different worlds (picking the other team's base swaps them) |
| friendly fire | off | team modes |
| time limit | 10 min | 0 = none |
| start world | random | everyone spawns there |
| bots / bots per world / skill | on / 2 / `HYPO_BOT_SKILL` (2) | a match-wide pool of *bots per world* × worlds with humans in them (max 10), which follows the humans through the portals; skill 1–5 is Q3's I Can Win … Nightmare! |
| items | on | instagib forces them off |

The match (`match.js`) runs **lobby → countdown → live → intermission → lobby**, one match across every world:

- **Countdown** (5 s): starts when every human who isn't sitting out is ready (min. one), or when the host presses Start. Everyone spawns in the start world, frozen (you can look around); "Prepare… 3, 2, 1, Fight!". Scores, sprees and first blood reset.
- **Live**: the HUD shows the time left and the frag lead ("Leader: X 14 · You 11"); the announcer calls 1 minute, 30 seconds and 10…1. A frag is 1 point, a suicide −1 (Q3). The match ends when someone reaches the frag limit or time runs out.
- **Intermission** (12 s): frozen; a podium for the top three and the full scoreboard (score, K/D, best spree, accuracy per weapon: hitscan pellets that hit, rockets that damaged someone). The winner hears `winner`, the last of three or more `last_place`, the rest `lost_match`. Then **everyone goes back to the lobby un-readied** — no auto-restart, so settings and colours can change between matches.
- **Joining late**: the lobby shows the running match (scoreboard, time left) with **Join match** (or click a world card to join there) and **Spectate**. In a match, `Esc` opens the same screen with Resume / Spectate (or Join match) and, for the host, ✕ to kick a bot (it stays gone for that match).
- **Sit this one out** in the lobby makes you a spectator when the match starts.

## Team modes

**Teams** (TDM and CTF): Red against Blue. In the lobby each human picks **Red**, **Blue** or **Auto**; at the start explicit picks stand and the rest go to the smaller side, as does every bot when it joins (and a dead bot changes sides if its side is two or more up). Bodies are drawn in the team colour with a headband in the player's own colour; the kill feed, minimap dots and name tags use team colours. Teammates' name tags always show (through scenery); enemies' only in sight, as before. **Friendly fire** is off by default: the server ignores a teammate's damage in `damage()`, `hurt()` and `onFire` claims (no damage, no hit confirm, no credit), and clients don't claim or show it. With it on, a teamkill costs the killer a point. Spawns (`spawns.js`) score tiles by distance from the nearest *enemy* minus half the distance to the nearest teammate (and in CTF the team's flag stand), so you come back near your side. Team modes keep the bot pool at *bots per world* × 2 wherever people are. The Tab scoreboard, the lobby board and the intermission table are grouped by team with the team totals; the HUD shows both team scores top centre.

**TDM**: a frag +1 for the team, a suicide or teamkill −1; first team to the team frag limit (50) wins, or the higher score when time runs out (a draw is possible). The announcer calls `red_leads` / `blue_leads` / `teams_tied` when the lead changes and `red_wins` / `blue_wins` (or `teams_tied`) at the end; the personal lead calls are off.

**CTF across worlds** (`ctf.js`, server-authoritative): each team's flag stands in its **base world** (lobby setting, default Red in Hyperbolic, Blue in Tiny Planet — two worlds apart via Deep Hyperbolic) and each team spawns and respawns there. Every world has a flag stand at a deterministic spot (`layout().flag` in `public/shared.js`): the free tile — not a spawn, portal, pad or item tile — in the inner rings farthest from the portals (the tile is taken out of the spawns and props keep off it); the spherical worlds have no free tile, so theirs is an offset site like a shared item's, away from items, pads and portal approaches. Q3 rules: touch the enemy flag to take it; touch your own flag at your stand while it is home to capture (+5 to the capturer, +1 capture for the team); a fragged carrier drops it where they died, in that world, and it goes home after 30 s or when a defender touches it (+1); an enemy touching a dropped flag takes it. First to the capture limit (3) wins.

The flag is **carried through portals**: it belongs to its carrier, so it goes wherever they go — into another geometry and out again — and is drawn on their back (glowing, with a beacon column) in whatever world they are in, through portal views too. Snapshots carry `fg: [{t, s: home|carried|dropped, w, c?, m?, r?}]` and `tsc: [red, blue]`. The HUD shows each flag's status (home / taken by X / dropped and the return countdown), the minimap marks stands, flags and carriers, and a **compass** arrow under the scores points at your objective (the enemy flag; your stand when carrying; your flag when it is away — return it or hunt its carrier; an escort when a teammate carries). When the objective is in another world the arrow points at the portal that leads that way round the ring (`slotToward` in `shared.js`, which the bots use too) and says how many worlds away it is.

**Bots in CTF**: the lowest-id third of each side defend (patrol within 1.2 units of their stand), the rest attack: route through portals to wherever the enemy flag is (`botnav.js` portal routing, then `pointNav`, a tile-by-tile route to a point in the same world), grab it and route home. When their own flag is away, defenders and half the attackers hunt it — the carrier, across portals, preferred as a target — or return it. Balancing, roaming and chase trips are off in CTF. Bots never target teammates. `tools/ctf-bots.mjs` soaks a bot match; `tools/teams-test.mjs` checks the rules over the wire (team picks, friendly fire, the TDM limit, taking, carrying the flag through scripted world changes, capturing, capture blocked while your own flag is away, drop on death, defender return, the 30 s auto-return, auto-balance of a late joiner).

**Instagib**: railgun only with infinite slugs, a 1.1 s rail cooldown, any rail hit from another player kills (armour or not), no items; the server rejects every other weapon.

**Spectators** get snapshots but aren't in them, so they can't be hit and can't shoot. They follow a player with a chase cam behind and above that player's interpolated eye (or at the eye, `F`), moving to the player's world, or free-fly. The dead get the same follow cam (players in their own world) once the death cam ends, and respawn on a click or after 2.5 s more.

`?world=K` in the URL enters the lobby with your saved name and readies up (the host also picks K) — or joins a running match in K.

## Movement

`public/movement.js` is Quake 3's pmove on a curved floor, with 1 player unit ≈ 165 Quake units (qu):

- **Numbers**: run 320 qu/s, ground `accel 10`, `friction 6` with `stopspeed 100`, air `airaccel 1`, gravity 800 qu/s², jump 270 qu/s (≈ 46 qu high, 0.675 s in the air). Measured: full speed in ~0.15 s, a stop from 320 in ~40 qu.
- **Velocity is a tangent vector** in the player's local frame. Each step moves the frame by the geodesic translation `M·transl(v·dt)`, which parallel-transports it, so a coasting player follows a true geodesic and keeps their local velocity. Turning counter-rotates the velocity's local coordinates: it belongs to the world, not the camera.
- **Strafe-jumping and bunny-hopping**: Q3's accelerate only caps the velocity's component along the wish direction, so air-strafing at an angle gains speed. Holding `Space` re-jumps on the landing frame with no friction. A scripted strafe-jumper goes 320 → 490 → 613 → 715 qu/s over three hops.
- **Ground** is the floor or the highest prop top within a step (18 qu) of your feet (`propSpan` in `geom.js`): you walk up ramps and onto low crates, land on platforms and bridge decks, fall off edges, and bonk your head on a deck from below. `me.ground` says whether you are standing on something. Strafe-jumping and bunny-hopping are unchanged.
- **Collision** slides: on contact the move advances to the wall (bisection), the velocity is clipped against a wall normal estimated by probing 16 directions round the player, and the rest of the frame is spent sliding (up to 4 clips a frame). Moves are substepped at 0.04 units, thinner than any pillar or prop, so nothing tunnels. A prop blocks you where it spans between a step above your feet and the top of your head (0.32 units); you are an upright column 0.07 units in radius against props.
- **Jump pads** (glowing orange rings, on the minimap too) sit at `layout().pads` sites, one or two per world. Stepping on one sets your velocity to the pad's launch (up 3.2, forward 2.4 units/s: ≈ 1 unit high, 3 units long), aimed at the arena centre.
- **Knockback**: `applyKnock(view, me, from, strength)` pushes you away from a world point at `strength` units/s, horizontally and vertically (rocket jumps). Weapons reach it as `G.knock(p, s)`.
- **Portals** carry velocity through: the local-frame velocity keeps its coordinates on the far side, scaled by the world-scale ratio like your height, so speed in qu/s is unchanged.
- Console: `hypo.vel()` gives `{vx, vz, vy, y, qu, ground, crouch, slide, style}`; `hypo.knock(p, s)`.

### Movement styles, crouch and slide

Settings → **movement style** (per player: movement is client-side and the server trusts it as before; bots always move vq3).

- **vq3** (default): Quake 3 as above.
- **cpm** (CPMA-style, `CPM` in `public/movement.js`): *air control* — holding only forward (or back) in the air bends the velocity toward the view at 32·150·dot²·dt qu/s per frame without changing its length; *strafe-only* air accel (A or D alone) is 70 with the wish speed capped at 30 qu/s (tight air turns); air accel is 2.5 when pushing against your velocity; *double jump* — a fresh press of jump (not a held auto-hop) within 0.4 s of landing adds 100 qu/s (≈ 86 qu high instead of 46).
- **Crouch** (both styles): `C` / `Ctrl`. The eye drops from 0.28 to 0.18 (eased), walking speed ×0.45 (144 qu/s), and the hitbox shrinks: body sphere centre 0.085 (from 0.15), head sphere centre 0.15 (from 0.26), so the top of the head is at 0.225. The state carries `c: 1`, snapshots relay it, the server keeps it in the lag-compensation history and rejects a claimed hit whose ray passes more than 0.02 above the (rewound) victim's head; shooters and bots trace the crouched spheres, and remotes are drawn with a squat avatar. `tools/crouch-test.mjs` checks it over the wire: a ray at standing head height hits a standing player and misses a crouched one; rays at the crouched body or head hit.
- **Slide**: landing with crouch held at ≥ 300 qu/s starts a 0.6 s slide — friction ×0.08 and no ground acceleration, so the momentum carries; jumping out of it keeps the speed. A scrape plays.

Measured (`node tools/movement.mjs`, pmove at 125 Hz on an empty floor):

| | vq3 | cpm |
|---|---|---|
| strafe-jump ladder, W+D, speed at each landing (qu/s) | 320 → 491 → 616 → 720 → 810 | same |
| D only | 320 → 489 → 615 → 719 → 810 | 320 → 405 → 475 → 536 → 591 (30 qu/s wish, tight turns) |
| air steering: W only, view swung 90° in 0.3 s of a hop from 320 | velocity follows 25°, 413 qu/s | follows 90°, 362 qu/s |
| same from 600 qu/s | 13°, 625 qu/s | 85°, 600 qu/s (no speed lost) |
| second jump, pressed 0.15 s after landing | 46 qu | 86 qu (double jump); held auto-hop 46 |

| landing at, no keys after | plain: distance, speed 0.6 s later | crouched slide |
|---|---|---|
| 320 qu/s | 0.28 units, 0 | 1.21 units, 228 qu/s |
| 500 qu/s | 0.46 units, 0 | 1.91 units, 357 qu/s |
| 700 qu/s | 0.66 units, 0 | 2.70 units, 499 qu/s |

## HUD and feedback

- **Sky**: a gradient from the world's ground colour through the horizon (the fog colour, so distant geometry melts into it) to the zenith, oriented by the true floor normal at your eye, so in hyperbolic space the horizon tilts exactly as the floor does. Hyperbolic skies have faint stars, anchored to the world (radially transported frame) rather than the screen. Portal openings show the destination's sky.
- **Hit markers**: an X coloured by damage when your shot lands (the server confirms player hits with `hc`), a gold ringed variant on a headshot, and a skull burst on a kill (see Hit feedback under Weapons). The crosshair blooms when you fire.
- **Kill feed**: top right, newest on top, at most 5 lines, each fading out after 5 s: *killer* ▸ weapon icon ▸ *victim* in their colours, suicides (icon, victim, "suicide"), and the announcer's spree lines. Bots joining or leaving aren't announced; humans joining or leaving the server show in the lobby chat.
- **Spawns** (`spawns.js`, server side): the server picks every spawn point, for humans (`{t:'respawn'}` → `{t:'spawn', w, m, re: true}`; a client that hears nothing in 1 s picks its own) and bots. Q3 style: spawn tiles are ranked by distance to the nearest living enemy in that world and one of the farthest few (3, or the farthest 10 %) is chosen at random; a tile an enemy within 3 units can see (sight line sampled with `solidAt`) is skipped while there are others. You face the arena centre if that way is open for 1.5 units (or up to the centre), otherwise the open direction nearest to it, never a wall within 1 unit.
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

Team modes add `red_leads` `blue_leads` `teams_tied` `red_wins` `blue_wins` and for CTF `red_flag_taken` `blue_flag_taken` `red_flag_dropped` `blue_flag_dropped` `red_flag_returned` `blue_flag_returned` `red_team_scores` `blue_team_scores` (sent with `team`; everyone sees them as big text in the team's colour). Until a clip exists for one of those keys (custom, or generated: the server lists `public/sfx/announcer/` so only existing clips are fetched) a generic sting plays with the text; `tools/announcer.py` has their lines.

Bots earn them too (only the broadcast ones are heard). Rocket booms carry `far` (path length) and `ported` for the specials; hitscan uses the lag-compensated ray distance.

The client (`public/announcer.js`) plays one clip at a time through the master volume, ducking the other sounds: multi-kills before sprees before first blood before the rest, your own before other people's, anything waiting over 2.5 s dropped, and a newer multi-kill or spree replaces a queued one (a double then a multi plays just the multi). Your own events show big centred text; other people's sprees a smaller line. Match-flow calls (`prepare`, `cd3`…`cd1`, `fight`, `cd1min`, `cd30sec`, `cd10`…`cd1`, `winner`, `lost_match`, `last_place`) come with `sys: true`: top priority, audio only (the HUD has the text). A late joiner hears "Prepare… Fight!". Settings → **announcer** turns it all off.

**Custom clips**: drop files named after the keys (`rampage.wav`, `double_kill.ogg`, …, `.wav`/`.ogg`/`.mp3`) into `public/sfx/announcer-custom/` (gitignored). The server lists that folder at `GET /sfx/announcer-custom/`; a custom clip replaces the generated `public/sfx/announcer/<key>.mp3`, any missing key falls back to it, and the match-flow keys (`prepare`, the countdowns, `winner`, …) play only if you supply them. Clips are fetched and decoded on the first click or key press; `hypo.announcer()` in the console shows which file each key uses.

## How it works

- `public/geom.js` — shared math (client + server). Points are 4-vectors, isometries 4×4 matrices: hyperboloid model (K=−1), homogeneous coords (K=0), unit 3-sphere (K=+1). Builds the floor tiling by BFS over edge half-turns.
- `public/weapons.js` — the arsenal: switching, hitscan tracing, rockets/splash, the first-person view models (walk bob, mouse sway) and the weapon bar. `public/fx.js` — transient weapon effects (tracers, rails, lightning, sparks, smoke, flashes).
- `public/sky.js` — the sky pass. `public/marks.js` — hit markers, headshot and kill confirm (overlay above the crosshair). `public/hud.js` — crosshair, damage arcs, HP, kill feed, scoreboard, death screen, label occlusion. `public/menu.js` — world cards and settings. `public/lobby.js` — lobby, match HUD (clock, lead, countdown) and intermission screen. `public/spectate.js` — follow and free-fly cameras. `public/modes.js` — match settings and modes (shared).
- `public/render.js` — the WebGL2 renderer (see Rendering). `public/post.js` — offscreen target, bloom, FXAA, tonemap. `public/game.js` — the game loop and draw order. After the view isometry a vertex's visual direction is its xyz, so geodesics through the eye project as straight lines in all three geometries; depth is true geodesic distance. Spherical space is drawn twice (short and long way round). Objects are modelled in Fermi coordinates so "vertical" walls stay perpendicular to the floor.
- `bots.js` — server-side bots (see below); `botnav.js` — their route to a portal (or, in CTF, a point). `ctf.js` — the flags. `pickups.js` — item availability, what an item gives, armour absorption, decay. `announcer.js` — kill streaks and announcer events. `match.js` — lobby, host, match phases, limits, accuracy.
- `server.js` — static files + WebSocket rooms. Clients own their movement, victims report projectile hits (first report per bullet wins), hitscan hits are claimed by the shooter and checked with lag compensation; the server runs bots and score at 30 Hz.
- `public/netcode.js` — shared by client and server: message rounding, geodesic interpolation, timeline sampling, the hitscan ray test and the client clock.

Trust model is "friends on a LAN": movement is not validated beyond shape checks; hitscan claims are (see below).

## Rendering

- **Materials** (`public/render.js`): `draw(mesh, M, tint, {mat})` picks a procedural material in the main shader: `floor` (tile panels with seams to the corners and a ring, grain, wear, scuffs, edge lines), `stone` (staggered bricks, walls and arches), `metal` (panels, rivets, banding, bevels: pillars, towers, ammo boxes), `crate` (planks, frame, diagonal brace, nails), `concrete` (blotches, pores, formwork seams, tie holes), `hazard` (yellow/black stripes with wear), plus `avatar` and `plain`. Patterns run on a per-vertex **local coordinate** (`aLoc`, the model's flat coords before the Fermi map, so they stick to the mesh) and, on `box()` faces, **face coordinates** (u, v along the face and its size, for frames and bevels). Every line is widened by `fwidth` and noise fades to its mean once a cell is a couple of pixels wide, so nothing shimmers. `Builder.push(p, c, e)` still works (no normal = unlit, colour as is).
- **Lighting** is per pixel from each vertex's local normal (`aNrm`; the old per-vertex bake is gone): a hemisphere term (white tinted towards the world's sky above and its ground below), a soft warm key light, and a rim term on grazing faces in the horizon colour (normal from screen derivatives, so it needs no orientation). Fake AO: floor tiles darken towards wall edges (`ao.wall`, the tile's open-edge mask), round the corner pillars and round a tower's base; anything standing on the floor gets a contact shadow near its foot. Fog still blends to the horizon colour.
- **Players** get an emissive band round the torso and a glowing visor in their colour, a strong rim in their colour, half the fog, and an **outline hull**: the avatar drawn first in its colour, every vertex pushed out from the body's centre in local coords and re-mapped through the Fermi coordinates in the vertex shader, its depth pushed back so the body covers it except at the silhouette. The hull is a few pixels wide at any range (capped near the body's size), so enemies read against every palette, in portal views and the spherical long-way pass too.
- **Post** (`public/post.js`, settings → **bloom**, on by default): the scene renders into an RGBA16F target (RGBA8 if the GPU can't) with a depth-stencil renderbuffer, so the portal stencil passes work unchanged. A soft-knee bright pass at half resolution, separable gaussian blurs at ¼ and ⅛, and one composite: FXAA, bloom, a soft-shoulder tonemap (identity below 0.8) and a light vignette. Emissive draws (`glow`, fx additive batches) are multiplied by `R.boost` (1.7 with bloom) so rails, lightning, rocket exhaust and explosions, muzzle flashes, portal rims, pads, item glows and the tower light bands rise above the threshold while lit scenery stays under it. Bloom off at load renders straight to the canvas with its own MSAA (the old path); toggled off mid-game it keeps the offscreen path with FXAA only. `hypo.postSamples = 4` renders the scene multisampled and resolves it instead of FXAA (noticeably more GPU time on an Intel iGPU); `-1` bypasses post.
- **Performance**: `draw()` multiplies into a scratch matrix and culls from it (no allocation), per-draw uniforms are only re-sent when they change, `tileAt` (the inner loop of `solidAt`, so label occlusion, movement and bots) compares a monotonic score instead of `acosh` and allocates nothing, and `solidAt` returns early above the tallest scenery. fx batches are built once per view and reused by the spherical long-way pass (two buffers, no re-upload). The minimap redraws at 20 Hz with an allocation-free edge loop; the weapon bar touches the DOM only on change. `hypo.perf(true)` … `hypo.perf()` reports p50/p90/p99/max ms per frame section, with GPU time from `EXT_disjoint_timer_query_webgl2`.
- **Garbage**: the frame allocates ~20–40 KB in steady state (was 300–430 KB, a minor GC every few frames). Per-frame code uses the in-place math in `geom.js` — `mulInto(o, A, B)`, `posInto`, `sp.applyInto/invInto/transInto/rotInto/translInto/logInto/normInto/footInto/fermiInto`, all writing into `o` (which may alias an argument) — and module-level scratch matrices; `mul`, `pos`, `sp.apply` etc. still return fresh values for everything else. `tmpM()`/`tmpV()` hand out a ring of 64 scratch matrices / 4-vectors for values used at once. Pass draw options made once with `opts({...})` (render.js `DrawOpts`): a fixed shape with tagged fields. `draw()` is called from many sites, so its option reads are megamorphic, and a megamorphic read of a double-valued field (`{cull: T.r}`) allocates a box every time — that alone was ~60 % of the garbage. Also allocation-free: `solidAt`/`walkable`/`propSpan` (movement substeps, label occlusion), `lerpFrame` (one result matrix), `transfer`, the portal pass, sky, fx ribbons and billboards (scratch vertices; tracers, rails, sparks and lightning keep their point buffers), the view model, rockets. `Math.hypot` allocates its argument list, so hot spots use `Math.sqrt` of the sum. Measure with Chrome's sampling heap profiler (`HeapProfiler.startSampling` over N `hypo.step` frames; `performance.memory` is too coarse without `--enable-precise-memory-info`).

## Netcode

- **Rates**: the server ticks and snapshots at 30 Hz; each snapshot carries the server time `ts` (ms). Clients send their state every frame up to 60 Hz when it changed, and at 10 Hz regardless. Matrix entries go over the wire at ~6 significant digits (`lean`) and are re-orthonormalised on arrival.
- **Clock**: the client pings (`{t:'ping', c}` → `{t:'pong', c, ts}`) in a burst at start, then every 2 s. The offset comes from the fastest of the last 12 round trips (least queueing), eased in so time never jumps. `serverNow()` and `renderTime()` are on `window.hypo`.
- **Interpolation**: remotes are drawn at `renderTime()` = `serverNow()` minus a delay of at least 100 ms, raised automatically by the snapshot stream's measured lateness and jitter. Each remote keeps a 1 s buffer, and the two snapshots either side of the render time are blended **geodesically**: D = A⁻¹B splits into a translation `transl(log(pos D))` and a turn about the vertical, and both are scaled by t, so a player walks the true geodesic at constant speed in every geometry. Portal hops, respawns (dead→alive) and jumps over 1.2 units snap instead of blending; on starvation it extrapolates at most 100 ms, then holds.
- **Lag compensation**: the server records every player's (ts, frame, height, world, dead) each tick for 1 s, the same samples the snapshots carry. Hitscan arrives as `{t:'fire', w, wep, frames, lens, hits:[{id, dmg}], rt}` where `rt` is the shooter's render time (the client's `net()` stamps it). `onFire` rewinds each claimed victim to `rt` with the same interpolation the client used and accepts the hit if the victim's centre is within 0.35 player units of one of the rays (perpendicular distance from the ray frame: sinh⁻¹ / plain / sin⁻¹, with the foot inside the ray). Rejected: rewinds over 250 ms, dead or absent victims, ones in a world the ray never reached (see portals above) or in spawn protection, damage over the weapon's per-hit `dmg`, more hits than pellets (except the piercing rail), and fire faster than the cooldown (a token bucket with ¼ s of slack). Several hits on one victim in a volley are summed into one `hurt` and one `hc`; a fragged client that still reports itself alive is treated as dead for 0.5 s so it cannot be fragged twice. The shot is relayed to everyone else as `{t:'fire', id, w, wep, frames, lens, hops?}`, and a victim of server-resolved damage gets `{t:'hurt', by, wep, dmg, w, p}` for the damage arc.
- **Robustness**: messages over 16 KB close the socket; each client gets 150 messages/s (burst 300) and the rest are dropped; handlers never throw out of the socket; the WebSocket ping heartbeat still drops dead connections. `HYPO_NET_STATS=1` logs fire/accept/reject/flood counts every 5 s.

## Bots and pickups

- **Bots**: one match-wide pool of *bots per world* × (worlds with a human in them), capped at 10; none in the lobby. Each world with humans gets a quota (an even share, the remainder to the busiest); missing bots spawn in the world shortest of its quota, spare ones (when humans merge into fewer worlds) leave after 8 s, those away from humans first. The host's kicks shrink the pool for that match. They live in the player list (`bot: true`, no socket), so they show up in snapshots, the scoreboard and the kill feed like anyone else.
- Each 30 Hz tick a bot targets the nearest threat in its world: players or other bots (the current target counts 0.75× nearer so bots don't flicker between targets).
- **Travel between worlds** (`bots.js`, `botnav.js`): bots walk through portals with the humans' crossing maths (pmove's `hop`: the frame is carried through the opening, velocity and height rescaled by the world-scale ratio), switch `w` (and `hopAt`, for the announcer's *non-euclidean*), and keep moving for half a second so they come out of the arch rather than standing in it; snapshots snap them across and clients play the portal whoosh as for anyone changing world. Reasons, strongest first:
  - **chase**: the target vanished into another world and was last seen within 1.5 units of the portal that leads there → follow it through for up to 12 s (at most 2 chasers per player), then prefer it as a target on arrival;
  - **balance**: once a second, bots in a world over its quota (every world without humans is) are sent towards the nearest world round the ring that is short of bots, possibly several portals away. In a world without humans the trip beats item seeking; with humans, items first;
  - **roam**: idle (no target, no item) for 8 s in a world without humans → a portal chosen at random, weighted towards humans that way round the ring.
  
  No ping-pong: a bot won't go back through the portal it just came out of for 10 s (unless chasing), and steps into any other opening are undone with the velocity slid along it, as off a wall. Targets spread: a player counts 35 % farther per other bot already on them, so bots don't all dogpile one human. `HYPO_BOT_STATS=1` also logs crossings, chases, roams and abandoned trips.
- **Navigation to a portal** (`botnav.js`): BFS over the tiling's neighbour graph (`tile.nb`) from the bot's tile to the portal's, keeping off the other portal's tile (it stands on the tile centre) and, when starting on it, leaving on the bot's own side of its opening; the bot steers for a point just past each shared edge, walks round the end of the other portal's opening (the open end) if its way crosses it, and within 1 unit of the target lines up in front of the opening on its own side, then walks straight through. Props are left to local avoidance (below). No progress (neither closer nor moving) for 3 s → re-plan with that tile edge banned; after 4 re-plans the trip is dropped for 6 s.
- **Props**: bots see props through `solidAt` (line of sight) and pmove (collision, ramps, platforms). Local avoidance: if the way ahead is blocked (scenery, a prop, or a portal opening it isn't heading through) a bot hops onto it when it's low enough, else steers round to the clear side (sticking to it for a moment).
- **Movement**: bots run the humans' Q3 pmove (`public/movement.js`, imported by the server; the portal geometry it needs lives in the DOM-free `public/portalgeo.js`), two substeps a tick, with the same sliding collision and jump pads. In a fight they circle-strafe holding 1–1.6 units of range, flip direction at irregular intervals, hop now and then, and side-step (sometimes with a jump) when the target's crosshair is on them. With nobody in range they roam bunny-hopping: jump held, strafe side flipped each hop, view turned into the strafe while airborne. A step into a portal opening it isn't travelling through is undone (see above); a stalled bot flips its strafe or turns away.
- **Weapons**: bots play by the same item rules (machinegun at spawn, ammo per shot). They pick by range — railgun far (> 2.6 units), lightning close (< 1.3), machinegun between, a rocket a quarter of the time at mid range — among the weapons they have ammo for, falling back to the next best. Machinegun and lightning fire in bursts.
- **Items**: bots take whatever they walk over and can use, and every few seconds may head for something they want (a weapon they lack, armour, health when hurt — the mega above all — ammo when low), strafing towards it while still shooting; they give up on an item after 8 s.
- **Aim**: deliberately human. The bot keeps a lagged estimate of the target — position and velocity filtered in its eye frame's log coordinates (geodesics from the eye are straight lines there), stored as world points so its own motion doesn't disturb them — so it tracks a steady strafe but overshoots every reversal. Its view turns toward that estimate at a capped angular rate and it holds fire while turning fast. Shots go along the view with noise that grows with the target's angular speed; the lightning gun's beam also wanders slowly; the railgun only fires after the view has been settled on target for a moment. Rockets lead by the flight time, aimed at the feet (better bots) or the body.
- **Line of sight**: before firing, the bot samples the geodesic to its target (and the led aim line) against `solidAt`; if scenery is in the way it holds fire and advances/strafes instead, giving up on a target after 2.5 s blocked.
- **Difficulty**: the lobby's bot skill 1–5 (Q3's I Can Win … Nightmare!; `HYPO_BOT_SKILL` sets the default, 2 ≈ Hurt Me Plenty) picks a row of `LEVELS` in `bots.js` — reaction time, turn rate, estimate lags, aim noise, lightning wander, how steady before shooting, rail settle time, burst and pause lengths, hesitation after rail/rocket/shotgun shots, rocket frequency and feet-aiming, dodge and hop rates — with ±12 % jitter per bot. Measured against a scripted lone human in E (one bot, 150 s each; the "strafe" human runs pmove with Q3 A/D reversals every 0.25–0.7 s and the odd jump; items on; single runs, so ±30 %):

  | | still: a kill every | strafing: a kill every | mg / lg / rg accuracy (still → strafing) |
  |---|---|---|---|
  | old bots | 12.5 s | 9.4 s | 45/44/4 % → 55/46/18 % |
  | skill 1 | 30 s | 75 s | 34/17/20 % → 16/3/0 % |
  | skill 2 | 19 s | 19 s | 32/7/13 % → 19/15/0 % |
  | skill 3 | 8 s | 15 s | 44/30/30 % → 34/9/9 % |
  | skill 5 | 5 s | 6 s | 96/89/57 % → 64/62/50 % |

  Rockets do much of the damage to a passive target at every level (their splash is counted by the victim, not in these accuracies).
- Hits: bot hitscan is resolved on the server against current positions (authoritative, no rewind) and relayed as `fire` for the visuals. Bot rockets are simulated on the server, sent as `shot`, and detonate with a `boom`; human victims work out their own splash from it (as for human rockets, `by` = bot id so bots score), bots in the blast are damaged by the server. A human's client reports its own projectiles hitting a bot as `{t:'npc', kind:'bot'}`. A dead bot is sent with `dead: true` for 2 s, then respawns with 1 s of protection.
- Debug knobs: `HYPO_BOT_STATS=1` logs shots and hits per weapon and line-of-sight holds every 5 s; `HYPO_BOT_LEAD=0` turns leading off.
- **Item availability** is in the snapshot as `k: {world: [bool…]}`, one per `layout().pickups` site (see Items above).

## Audio

Everything except the announcer is synthesised in `public/audio.js` (no asset files): filtered noise bursts plus a pitched body per weapon, a low boom with a sub thump for rockets, a resonant zap for the railgun, a looping crackle while the lightning gun is held, Q3-style hit beeps pitched by damage and a kill chime, soft UI blips. All sounds go through a master gain (`setVolume`) and a compressor, with a short feedback-delay room. The AudioContext is only created on the first click or key press.

- **Spatial**: world-positioned sounds (shots, explosions, pickups taken by others, portal whooshes) pan by their camera-space direction and fade with geodesic distance. The falloff follows the area of the wavefront sphere: intensity ∝ 1/sinh²d in hyperbolic space (exponential; distant fights go quiet fast), 1/d² in euclidean, 1/sin²d in spherical, where a sound gets *louder* again near its antipode because it refocuses there, like light. Clamped to 1 near the source, with a 0.03 floor.
- **Ambience**: a per-world bed of detuned oscillators and filtered noise (eerie in H/H4, airy in E, warm in S/S1, an open fifth with leaves in the wind in H7), crossfaded over 1.5 s on every world change.
- **Movement**: footstep ticks whose rate follows walking speed, and a landing thud scaled by fall speed.
