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

## How it works

- `public/geom.js` — shared math (client + server). Points are 4-vectors, isometries 4×4 matrices: hyperboloid model (K=−1), homogeneous coords (K=0), unit 3-sphere (K=+1). Builds the floor tiling by BFS over edge half-turns.
- `public/weapons.js` — weapon switching, firing, rockets/splash, the lance, the first-person view model and the weapon bar.
- `public/game.js` — WebGL2 renderer. After the view isometry a vertex's visual direction is its xyz, so geodesics through the eye project as straight lines in all three geometries; depth is true geodesic distance. Spherical space is drawn twice (short and long way round). Objects are modelled in Fermi coordinates so "vertical" walls stay perpendicular to the floor.
- `server.js` — static files + WebSocket rooms. Clients own their movement, victims report hits (first report per bullet wins), the server runs drones and score at 20 Hz.

Trust model is "friends on a LAN": clients are not validated beyond shape checks.
