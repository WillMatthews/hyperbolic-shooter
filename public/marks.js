// Hit feedback on its own overlay canvas over the crosshair (hud.js draws the
// crosshair itself; this layer only adds to it): hit markers coloured by
// damage, a headshot variant, and the kill confirm burst.

const cv = document.createElement('canvas');
cv.id = 'marks';
cv.className = 'hud';
cv.style.cssText = 'inset:0;width:100%;height:100%;z-index:4';
document.body.append(cv);
const ctx = cv.getContext('2d');

const HIT_LIFE = 0.28, HEAD_LIFE = 0.42, KILL_LIFE = 0.65;
let hit = null;  // {t, dmg, head}
let kill = null; // {t}

// white → yellow → red as the damage of one volley climbs (7 mg … 100 rail)
export function dmgColor(dmg) {
  const k = Math.max(0, Math.min(1, (dmg - 8) / 72));
  return k < 0.5 ? [255, 255, 255 - 390 * k] : [255, 255 - 410 * (k - 0.5), 60 - 40 * (k - 0.5)];
}

// A hit: rapid hits on the same marker add up (machinegun, lightning) so the colour climbs.
export function onHit(dmg, head = false) {
  const merge = hit && hit.t < 0.12;
  hit = { t: 0, dmg: (merge ? hit.dmg : 0) + dmg, head: head || (merge && hit.head) };
}
export function onKill() { kill = { t: 0 }; }
export function clearMarks() { hit = kill = null; }

const rgba = ([r, g, b], a) => `rgba(${r | 0},${g | 0},${b | 0},${a})`;

function cross(cx, cy, s0, s1, w, col) {
  for (const [lw, c] of [[w + 2.5, 'rgba(0,0,0,0.45)'], [w, col]]) {
    ctx.strokeStyle = c;
    ctx.lineWidth = lw;
    ctx.beginPath();
    for (const [dx, dy] of [[1, 1], [-1, 1], [1, -1], [-1, -1]]) {
      ctx.moveTo(cx + dx * s0 * 0.707, cy + dy * s0 * 0.707);
      ctx.lineTo(cx + dx * s1 * 0.707, cy + dy * s1 * 0.707);
    }
    ctx.stroke();
  }
}

// a little skull: cranium, jaw, eye sockets, nose
function skull(cx, cy, s, al) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(s, s);
  ctx.globalAlpha = al;
  ctx.fillStyle = '#ff3b30';
  ctx.strokeStyle = 'rgba(0,0,0,0.7)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.arc(0, -2, 8, Math.PI * 0.85, Math.PI * 2.15);
  ctx.lineTo(4.5, 9); ctx.lineTo(-4.5, 9);
  ctx.closePath();
  ctx.fill(); ctx.stroke();
  ctx.fillStyle = '#1a0505';
  for (const x of [-3.3, 3.3]) { ctx.beginPath(); ctx.arc(x, -1, 2.3, 0, 7); ctx.fill(); }
  ctx.beginPath(); ctx.moveTo(0, 2.2); ctx.lineTo(-1.2, 4.6); ctx.lineTo(1.2, 4.6); ctx.fill();
  ctx.fillRect(-2.6, 6.6, 1, 2.4); ctx.fillRect(-0.5, 6.6, 1, 2.4); ctx.fillRect(1.6, 6.6, 1, 2.4);
  ctx.restore();
}

export function drawMarks(dt, hide) {
  const dpr = Math.min(2, devicePixelRatio || 1), W = innerWidth, H = innerHeight;
  if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);
  if (hit && (hit.t += dt) > (hit.head ? HEAD_LIFE : HIT_LIFE)) hit = null;
  if (kill && (kill.t += dt) > KILL_LIFE) kill = null;
  if (hide) return;
  const cx = W / 2, cy = H / 2;
  ctx.lineCap = 'round';

  if (hit) {
    const life = hit.head ? HEAD_LIFE : HIT_LIFE, f = hit.t / life, al = 1 - f * f;
    const big = Math.min(1, hit.dmg / 100), s0 = 6 + 2 * big, s1 = s0 + 6 + 5 * big + 5 * f;
    if (hit.head) {
      // headshot: a gold X inside a ring that snaps open, plus a tiny pip above
      const gold = [255, 205, 60];
      cross(cx, cy, s0 + 1, s1 + 3, 3, rgba(gold, al));
      const r = 14 + 10 * Math.sqrt(f);
      for (const [lw, c] of [[4.5, `rgba(0,0,0,${0.4 * al})`], [2, rgba(gold, al)]]) {
        ctx.strokeStyle = c; ctx.lineWidth = lw;
        ctx.beginPath(); ctx.arc(cx, cy, r, 0, 7); ctx.stroke();
      }
      ctx.fillStyle = rgba(gold, al);
      ctx.beginPath(); ctx.moveTo(cx, cy - r - 9); ctx.lineTo(cx - 4, cy - r - 3); ctx.lineTo(cx + 4, cy - r - 3); ctx.fill();
    } else cross(cx, cy, s0, s1, 2 + 1.5 * big, rgba(dmgColor(hit.dmg), al));
  }

  if (kill) {
    // kill confirm: a red burst of spikes and a skull that pops in over the crosshair
    const f = kill.t / KILL_LIFE, al = 1 - f * f, pop = 1 + 0.7 * Math.max(0, 1 - kill.t * 9);
    ctx.strokeStyle = `rgba(255,70,50,${0.9 * al})`;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2 + 0.26, r0 = 16 + 34 * f, r1 = r0 + 10 * (1 - f) + 3;
      ctx.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0);
      ctx.lineTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1);
    }
    ctx.stroke();
    cross(cx, cy, 9, 21 + 6 * f, 3.5, `rgba(255,50,40,${al})`);
    skull(cx, cy - 34 - 6 * f, 1.1 * pop, al);
  }
}
