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

## How it works

- `public/geom.js` — shared math (client + server). Points are 4-vectors, isometries 4×4 matrices: hyperboloid model (K=−1), homogeneous coords (K=0), unit 3-sphere (K=+1). Builds the floor tiling by BFS over edge half-turns.
- `public/game.js` — WebGL2 renderer. After the view isometry a vertex's visual direction is its xyz, so geodesics through the eye project as straight lines in all three geometries; depth is true geodesic distance. Spherical space is drawn twice (short and long way round). Objects are modelled in Fermi coordinates so "vertical" walls stay perpendicular to the floor.
- `server.js` — static files + WebSocket rooms. Clients own their movement, victims report hits (first report per bullet wins), the server runs drones and score at 20 Hz.

Trust model is "friends on a LAN": clients are not validated beyond shape checks.
