// FPS / net readout (toggle: settings, or N): frames per second from
// requestAnimationFrame, the 95th-percentile frame time, ping (the last
// ping/pong round trip, min over recent ones in brackets), snapshot rate and
// arrival jitter (netcode clock), late snapshots (gaps over 2.5 snapshot
// periods; WebSocket is TCP, so a stall shows up as late, not lost), and a
// frame-time sparkline.

import { SNAP_HZ } from './netcode.js';

const $ = (id) => document.getElementById(id);
const N = 120; // frame times kept
const times = new Float64Array(N);
let n = 0, prev = 0, on = false, drawT = 0, rtt = 0;
let snaps = [], late = 0, lastSnap = 0; // snapshot arrival times (ms) over the last second

export function show(v) {
  on = !!v;
  const el = $('netgraph');
  if (el) el.style.display = on ? 'block' : 'none';
}
export const pong = (ms) => { rtt = ms; };
export function snap() {
  const t = performance.now();
  if (lastSnap && t - lastSnap > 2500 / SNAP_HZ) late++;
  lastSnap = t;
  snaps.push(t);
}

// Called once per animation frame with the rAF timestamp.
export function frame(now, clock) {
  if (prev) times[n++ % N] = now - prev;
  prev = now;
  if (!on || now - drawT < 250) return;
  drawT = now;
  const k = Math.min(n, N), list = Array.from(times.subarray(0, k)).sort((a, b) => a - b);
  let sum = 0, cnt = 0;
  for (let i = n - 1; i >= Math.max(0, n - N) && sum < 1000; i--) { sum += times[i % N]; cnt++; }
  const fps = sum ? (cnt * 1000) / sum : 0, p95 = k ? list[Math.min(k - 1, Math.floor(k * 0.95))] : 0;
  snaps = snaps.filter((t) => now - t < 1000);
  const st = clock.stats;
  $('ng-text').innerHTML = `<b>${fps.toFixed(0)}</b> fps · p95 <b>${p95.toFixed(1)}</b> ms<br>`
    + `ping <b>${Math.round(rtt)}</b> ms (${Math.round(st.rtt)}) · ±${(st.dev || 0).toFixed(1)} ms<br>`
    + `snap ${snaps.length}/s · late ${late}`;
  sparkline(p95);
}

function sparkline(p95) {
  const cv = $('ng-graph'), c = cv.getContext('2d'), W = cv.width, H = cv.height, k = Math.min(n, N);
  c.clearRect(0, 0, W, H);
  const top = Math.max(34, p95 * 1.4), y = (ms) => H - Math.min(H, (ms / top) * H);
  c.strokeStyle = 'rgba(255,244,220,0.25)';
  c.beginPath(); c.moveTo(0, y(16.7)); c.lineTo(W, y(16.7)); c.stroke(); // 60 fps line
  c.strokeStyle = '#7dff6b';
  c.beginPath();
  for (let i = 0; i < k; i++) {
    const ms = times[(n - k + i) % N], x = (i / (N - 1)) * W;
    if (i) c.lineTo(x, y(ms)); else c.moveTo(x, y(ms));
  }
  c.stroke();
}
