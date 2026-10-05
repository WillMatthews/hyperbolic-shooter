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
| 4 | **Geodesic Lance** | hitscan beam along the view geodesic that pierces players and drones; stopped by the floor and the arena walls. In spherical space it is cut just short of a full lap so it misses its owner |

Rockets are detonated by their shooter (`boom`), and each client computes its own splash. Lance shots are broadcast as a ray frame (`rail`), and each victim measures its distance to the ray. The server clamps every reported hit to the weapon's damage and dedupes by bullet id; splash and lance use one id per victim.

## Controls

`WASD` move · mouse look · click fire · `Space` jump · `1`–`4` / wheel / `Q` weapons · `←` `→` turn · `Tab` scoreboard · `Esc` menu.

The menu has a **settings** panel (mouse sensitivity, field of view 60–110°, master volume), saved in your browser, and each world card shows who is playing there right now.

## HUD and feedback

- **Sky**: a gradient from the world's ground colour through the horizon (the fog colour, so distant geometry melts into it) to the zenith, oriented by the true floor normal at your eye, so in hyperbolic space the horizon tilts exactly as the floor does. Hyperbolic skies have faint stars, anchored to the world (radially transported frame) rather than the screen. Portal openings show the destination's sky.
- **Hit markers**: a white X when your shot lands (the server confirms player hits with `hc`), red and larger on a kill. The crosshair blooms when you fire.
- **Damage direction**: a red arc round the crosshair points at whoever hurt you (or the blast, or the drone) and fades over a second.
- **Death cam**: when fragged you see "FRAGGED BY *name* — *weapon*" for 2.5 s from above and behind where you fell, turned towards your killer if they are in the same world. You are hidden from others (`dead` in your state) and get one second of spawn protection afterwards (cyan tint).
- Name tags and portal labels hide when far away or behind scenery (the sight line is sampled against the scenery every 0.1 units).

## How it works

- `public/geom.js` — shared math (client + server). Points are 4-vectors, isometries 4×4 matrices: hyperboloid model (K=−1), homogeneous coords (K=0), unit 3-sphere (K=+1). Builds the floor tiling by BFS over edge half-turns.
- `public/weapons.js` — weapon switching, firing, rockets/splash, the lance, the first-person view models (walk bob, mouse sway) and the weapon bar.
- `public/sky.js` — the sky pass. `public/hud.js` — crosshair, hit markers, damage arcs, HP, kill feed, scoreboard, death screen, label occlusion. `public/menu.js` — world cards and settings.
- `public/game.js` — WebGL2 renderer. After the view isometry a vertex's visual direction is its xyz, so geodesics through the eye project as straight lines in all three geometries; depth is true geodesic distance. Spherical space is drawn twice (short and long way round). Objects are modelled in Fermi coordinates so "vertical" walls stay perpendicular to the floor.
- `bots.js` — server-side bots (see below). `pickups.js` — health-pickup availability.
- `server.js` — static files + WebSocket rooms. Clients own their movement, victims report hits (first report per bullet wins), the server runs drones and score at 20 Hz.

Trust model is "friends on a LAN": clients are not validated beyond shape checks.

## Bots and pickups

- **Bots** fill any world that has a human up to three combatants (one human → two bots) and leave when the humans do. They live in the player list (`bot: true`, no socket), so they show up in snapshots, the scoreboard and the kill feed like anyone else.
- Each 20 Hz tick a bot targets the nearest living player or bot in its world, turns toward it, strafes (switching every 1–3 s, or when `walkable` blocks it) and holds 1–1.6 units of range; with nobody in range it wanders. It aims along the true geodesic (target direction in its eye frame, plus 0.03–0.06 rad noise) and fires the rifle every 0.45–0.95 s by broadcasting an ordinary `shot`.
- Hits: humans self-report bot bullets as usual (`by` = bot id, so bots score). A human's client reports its own bullets hitting a bot as `{t:'npc', kind:'bot'}`. Bot-vs-bot bullets have no owning client, so the server simulates those itself; drones ram bots server-side. A dead bot is sent with `dead: true` for 2 s, then respawns.
- **Health pickups**: glowing green orbs at each world's layout pickup sites (also on the minimap). Walk into one below full health to heal 40 (max 100); it comes back after 15 s. Availability is in the snapshot as `k: {world: [bool…]}`; the client asks with `{t:'pickup'}`, the server checks distance and replies `picked`. Bots grab orbs they happen to walk over.
