// UT-style announcer: first blood, multi-kill chains, killing sprees, payback,
// headshots, lead changes and two Hypo specials. damage() calls kill() once per
// frag; events go out as {t:'announce', key, who:{id, name, color}, to?}:
// personal ones (multi-kills, payback, headshot, spree_ended, lead) only to
// `to`, the rest (first blood, spree milestones, specials) to everyone.
//
// Specials (best effort, from what the shot reported; see damage()'s `info`):
//   round_the_world — the rocket went through a portal before it hit, or in
//     spherical space the shot travelled more than half way round (> π
//     curvature units: the ray or rocket path from muzzle to victim).
//   non_euclidean — the killer came through a portal less than 1 s ago, or the
//     victim did and a rocket finished them (blown through / caught on arrival).

const CHAIN_MS = 3000;   // a kill within this of the previous one extends a multi-kill
const HOP_MS = 1000;     // "just came through a portal"
const MULTI = ['double_kill', 'multi_kill', 'mega_kill', 'ultra_kill', 'monster_kill', 'ludicrous_kill']; // chain 2..7+
const SPREE = ['killing_spree', 'rampage', 'dominating', 'unstoppable', 'godlike', 'wicked_sick'];      // 5, 10, …, 30
const SPREE_FEED = ['is on a killing spree!', 'is on a rampage!', 'is dominating!', 'is unstoppable!', 'is godlike!', 'is wicked sick!'];
const SPREE_NAME = ['killing spree', 'rampage', 'domination', 'unstoppable streak', 'godlike streak', 'wicked sick streak'];
const spreeLevel = (n) => Math.min(SPREE.length, Math.floor(n / 5)) - 1; // -1 below 5

export function createAnnouncer({ players, send, broadcast, feed }) {
  let bloodied = false, leader = null; // leader: id of the sole top scorer
  let teams = false;                   // team modes call the team lead instead (match.js)
  const st = new Map();                // id → {spree, chain, lastKill, nemesis}
  const of = (p) => st.get(p.id) || (st.set(p.id, { spree: 0, chain: 0, lastKill: 0, nemesis: null }), st.get(p.id));
  const who = (p) => ({ id: p.id, name: p.name, color: p.color });
  const to = (p, key) => send(p.ws, { t: 'announce', key, who: who(p), to: p.id });
  const all = (p, key) => broadcast({ t: 'announce', key, who: who(p) });

  // The lead belongs to the sole top scorer (score > 0); a tie leaves it where it was.
  function lead() {
    if (teams) return;
    const list = [...players.values()];
    const top = Math.max(...list.map((p) => p.score));
    const cur = players.get(leader);
    if (cur && cur.score === top) return;
    const best = list.filter((p) => p.score === top);
    const next = best.length === 1 && top > 0 ? best[0] : null;
    if (next?.id === leader) return;
    if (cur) to(cur, 'lead_lost');
    if (next) to(next, 'lead_taken');
    leader = next?.id ?? null;
  }

  // info (all optional): head (a head hit), far (curvature units the shot
  // travelled), K (curvature of the kill's world), ported (went through a portal)
  function kill(attacker, victim, wep, info = {}) {
    const now = Date.now(), v = of(victim), ended = v.spree;
    v.spree = 0; v.chain = 0;
    if (!attacker || attacker === victim) {
      if (spreeLevel(ended) >= 0) feed(`${victim.name} was looking good till they killed themselves`);
      return lead();
    }
    const a = of(attacker);
    if (!bloodied) { bloodied = true; all(attacker, 'first_blood'); }
    a.chain = now - a.lastKill <= CHAIN_MS ? a.chain + 1 : 1;
    a.lastKill = now;
    if (a.chain >= 2) to(attacker, MULTI[Math.min(a.chain, 7) - 2]);
    a.spree++;
    if (a.spree % 5 === 0 && a.spree <= 5 * SPREE.length) {
      const l = a.spree / 5 - 1;
      all(attacker, SPREE[l]);
      feed(`${attacker.name} ${SPREE_FEED[l]}`);
    }
    if (spreeLevel(ended) >= 0) {
      to(attacker, 'spree_ended');
      feed(`${attacker.name} ended ${victim.name}'s ${SPREE_NAME[spreeLevel(ended)]}`);
    }
    if (a.nemesis === victim.id) { a.nemesis = null; to(attacker, 'payback'); }
    v.nemesis = attacker.id;
    if (info.head && (wep === 'rg' || wep === 'mg')) to(attacker, 'headshot');
    if (info.ported || (info.K > 0 && info.far > Math.PI)) all(attacker, 'round_the_world');
    else if (now - (attacker.hopAt || 0) < HOP_MS || (wep === 'rl' && now - (victim.hopAt || 0) < HOP_MS)) all(attacker, 'non_euclidean');
    lead();
  }

  return {
    kill,
    // a new match: first blood again, streaks and the lead forgotten
    reset(team = false) { bloodied = false; st.clear(); leader = null; teams = team; },
    // forget a player; a match with no humans left starts over (first blood again)
    leave(p) {
      st.delete(p.id);
      if (leader === p.id) leader = null;
      if (![...players.values()].some((q) => !q.bot && q !== p)) { bloodied = false; st.clear(); leader = null; }
    },
  };
}
