// Cache LuckyStats player data (characters, character ratings, Lucky Rank)
// into data/luckystats.json.
//
//   node scripts/luckystats.mjs            look up players that are new or stale
//
// Abbey stats never depends on LuckyStats at page-load time: this runs in the
// daily GitHub Action, saves what it gets into the repo, and the build copies it
// into abbey-data.json. If LuckyStats is down, the key is missing, or we hit the
// rate limit, it stops early, keeps the old cache and exits 0 so the rest of the
// update still runs.
//
// API: https://luckystats.gg/api-docs  GET /api/v1/players/resolve, looked up by
// start.gg user id (what data/sets.json already stores). Premium keys batch 25
// ids a call; free keys fall back to one at a time (10/min, 60/hour). Each run
// looks up at most LUCKYSTATS_MAX players, players never looked up first, then
// the most recently active.
//
// Needs LUCKYSTATS_API_KEY (LuckyStats → Account Settings), as a repo secret.

import { readFileSync, writeFileSync, existsSync } from 'node:fs';

const API = process.env.LUCKYSTATS_API_URL || 'https://luckystats.gg/api/v1/players/resolve';
const KEY = (process.env.LUCKYSTATS_API_KEY || '').trim();
const MAX = Number(process.env.LUCKYSTATS_MAX || 1000);
const BATCH = 25;
const STALE_DAYS = 6;          // refreshed about weekly (runs are daily)
const MISS_DAYS = 30;          // "not on LuckyStats" is rechecked monthly
const ACTIVE_DAYS = 730;       // only players seen at an Abbey in the last two years
const UA = 'AbbeyStats/1.0 (Abbey Tavern Melee weekly stats; build-time cache)';
const CACHE = 'data/luckystats.json';

const notice = msg => console.log(`::notice::LuckyStats: ${msg}`);
const warn = msg => console.log(`::warning::LuckyStats: ${msg}`);
if (!KEY) { notice('LUCKYSTATS_API_KEY not set, skipping (the site keeps its last cached data)'); process.exit(0); }

const readJSON = (p, d) => (existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : d);
const cache = readJSON(CACHE, { players: {} });
cache.players ??= {};
const aliases = readJSON('data/aliases.json', {});
const sets = readJSON('data/sets.json', []);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const DAY = 864e5;

// Linked players and when they last played.
const lastSeen = {};
for (const s of sets) for (const raw of [s.winner_id, s.loser_id]) {
  const id = aliases[raw] ?? raw;
  if (!id.startsWith('startgg_user:')) continue;
  if (!lastSeen[id] || s.completed_at > lastSeen[id]) lastSeen[id] = s.completed_at;
}
const newest = Object.values(lastSeen).sort().at(-1) || '';
const since = new Date(Date.parse(newest.slice(0, 10)) - ACTIVE_DAYS * DAY).toISOString();
const now = Date.now();
const due = Object.keys(lastSeen)
  .filter(id => lastSeen[id] >= since)
  .filter(id => {
    const c = cache.players[id];
    if (!c?.fetched_at) return true;
    return now - Date.parse(c.fetched_at) > (c.found ? STALE_DAYS : MISS_DAYS) * DAY;
  })
  .sort((a, b) => (cache.players[a] ? 1 : 0) - (cache.players[b] ? 1 : 0) || (lastSeen[b] > lastSeen[a] ? 1 : -1))
  .slice(0, MAX);
console.log(`${due.length} player(s) to look up (of ${Object.keys(lastSeen).length} linked, cap ${MAX})`);
if (!due.length) process.exit(0);

class Stop extends Error {}
async function get(params) {
  const url = `${API}?${new URLSearchParams(params)}`;
  for (let attempt = 1; attempt <= 4; attempt++) {
    let res;
    try {
      res = await fetch(url, { headers: { Authorization: `Bearer ${KEY}`, Accept: 'application/json', 'User-Agent': UA },
        signal: AbortSignal.timeout(20000) });
    } catch (e) { throw new Stop(`couldn't reach LuckyStats (${e.message})`); }
    if (res.status === 401) throw new Stop('LuckyStats rejected the key (HTTP 401). Check the LUCKYSTATS_API_KEY secret');
    if (res.status === 429) {
      const wait = Number(res.headers.get('retry-after') || 10);
      if (wait > 120) throw new Stop(`rate limited for ${Math.ceil(wait / 60)} min, stopping for this run`);
      await sleep((wait + 1) * 1000); continue;
    }
    if (res.status >= 500) { if (attempt < 4) { await sleep(3000 * attempt); continue; } throw new Stop(`LuckyStats HTTP ${res.status}`); }
    const left = res.headers.get('x-ratelimit-remaining-hour');
    if (left !== null && Number(left) <= 1) throw new Stop('hourly quota used up, stopping for this run');
    const text = await res.text();
    let body = {};
    try { body = text ? JSON.parse(text) : {}; } catch { throw new Stop(`non-JSON reply (HTTP ${res.status})`); }
    return { status: res.status, body };
  }
  throw new Stop('LuckyStats kept refusing');
}
const playersOf = b => (Array.isArray(b.players) ? b.players : b.player ? [b.player] : []);

// Only what the site uses (and nothing private: the API already respects
// LuckyStats profile visibility settings).
const keep = p => ({
  id: p.id, url: p.url, tag: p.gamerTag,
  elo: p.elo ?? null, elo_rd: p.eloRd ?? null, elo_rank: p.eloRank ?? null,
  lucky_rank: p.luckyRank?.rank ?? null, lucky_points: p.luckyRank?.points ?? null,
  class: p.playerClass?.name ?? null, region: p.primaryRegion ?? null,
  main: p.mainCharacter ?? null, main_pct: p.mainCharacterPercentage ?? null,
  second: p.secondaryCharacter ?? null, second_pct: p.secondaryCharacterPercentage ?? null,
  characters: (p.characterRatings || []).map(c => ({
    character: c.character, elo: c.elo ?? null, rd: c.rd ?? null, sets: c.ratedSets ?? null, wins: c.wins ?? null,
  })),
  advanced: p.advancedStats ? {
    opk: p.advancedStats.opkPlus ?? null, def: p.advancedStats.defPlus ?? null,
    neutral: p.advancedStats.neutralPlus ?? null, overall: p.advancedStats.overallPlus ?? null,
    games: p.advancedStats.games ?? null,
  } : null,
});
const stamp = (id, p) => {
  cache.players[id] = p ? { found: true, fetched_at: new Date().toISOString(), ...keep(p) }
    : { found: false, fetched_at: new Date().toISOString() };
};

let done = 0, found = 0, stopped = null, batchOk = true;
const todo = [...due];
try {
  while (todo.length) {
    if (batchOk && todo.length > 1) {
      const chunk = todo.slice(0, BATCH);
      const r = await get({ ids: chunk.map(id => id.split(':')[1]).join(','), id_type: 'startgg_user_id' });
      if (r.status === 403 || r.status === 400) { batchOk = false; console.log('batch lookups not allowed, going one at a time'); continue; }
      const byUser = {};
      for (const p of playersOf(r.body)) if (p.externalIds?.startggUserId) byUser[String(p.externalIds.startggUserId)] = p;
      for (const id of chunk) { const p = byUser[id.split(':')[1]]; stamp(id, p); if (p) found++; }
      todo.splice(0, chunk.length); done += chunk.length;
      await sleep(2500);
    } else {
      const id = todo[0];
      let r = await get({ startgg_user_id: id.split(':')[1] });
      if (r.status === 409) r = await get({ startgg_user_id: id.split(':')[1], source: 'startgg' });
      const p = r.status === 200 ? playersOf(r.body)[0] : null;
      stamp(id, p); if (p) found++;
      todo.shift(); done++;
      await sleep(6500);        // free tier: 10 a minute
    }
  }
} catch (e) {
  if (!(e instanceof Stop)) throw e;
  stopped = e.message;
}

// One player per line, keys sorted, so git diffs stay readable.
const ids = Object.keys(cache.players).sort();
writeFileSync(CACHE, '{\n"source": "LuckyStats.gg (https://luckystats.gg/api-docs)",\n"players": {\n'
  + ids.map(id => `${JSON.stringify(id)}: ${JSON.stringify(cache.players[id])}`).join(',\n') + '\n}\n}\n');
console.log(`looked up ${done}, found ${found} on LuckyStats`);
if (stopped) warn(`${stopped}. ${todo.length} left for the next run.`);
