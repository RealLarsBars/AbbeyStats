// Rebuild the site's abbey-data.json from data/events.json + data/sets.json.
// Usage: node scripts/build.mjs [outFile]   (default dist/abbey-data.json)
// Also writes abbey-players.json next to it (who has attended, for the N8 Bot).

import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DEFAULTS, newPlayer, ageRd, updatePeriod, winProbability } from './glicko2.mjs';

const PROVISIONAL_RD = 110;     // same cut-off Lichess uses for the "?" mark
const GAIN_WINDOW_DAYS = 180;
const UPSET_MAX_PROB = 0.35;    // winner had at most this chance to win...
const UPSET_MAX_RD = 150;       // ...and both ratings were reasonably settled
const UPSET_GRACE_SETS = 5;
const SECONDARY_MIN_PCT = 10;   // LuckyStats secondaries under this usage share are hidden     // ...and both had played this many sets before it

const out = process.argv[2] || 'dist/abbey-data.json';
const events = JSON.parse(readFileSync('data/events.json', 'utf8'));
const readOpt = (p, dflt) => (existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : dflt);

// aliases.json merges ids that are the same person: start.gg entries not linked
// to an account, and people with several accounts that the old site merged.
const aliases = readOpt('data/aliases.json', {});
const canon = id => aliases[id] ?? id;
// Players who entered without a start.gg account (and weren't merged into one)
// are left out of everything: their sets don't count for anyone.
const isLinked = id => !/^(startgg_player|tag):/.test(id);
const allSets = JSON.parse(readFileSync('data/sets.json', 'utf8'))
  .map(s => ({ ...s, winner_id: canon(s.winner_id), loser_id: canon(s.loser_id) }));

// An unlinked entry still counts if its tag clearly belongs to someone who is
// linked: same tag (ignoring case, spaces, punctuation and a "Sponsor | " prefix)
// as exactly one linked player has ever used.
const normTag = t => (t || '').split('|').pop().toLowerCase().replace(/[^a-z0-9]/g, '');
const linkedByTag = {};
for (const s of allSets) for (const [id, t] of [[s.winner_id, s.winner_tag], [s.loser_id, s.loser_tag]]) {
  const k = normTag(t);
  if (isLinked(id) && k) (linkedByTag[k] ??= new Set()).add(id);
}
const tagMatches = {};
const resolve = (id, t) => {
  if (isLinked(id)) return id;
  const hit = linkedByTag[normTag(t)];
  if (hit?.size === 1) { const to = [...hit][0]; tagMatches[id] = to; return to; }
  return id;
};
for (const s of allSets) { s.winner_id = resolve(s.winner_id, s.winner_tag); s.loser_id = resolve(s.loser_id, s.loser_tag); }
const rawSets = allSets.filter(s => isLinked(s.winner_id) && isLinked(s.loser_id));
const skipped = allSets.length - rawSets.length;
const rawPlacements = readOpt('data/placements.json', {});
// tag-overrides.json fixes display names, e.g. accounts start.gg now shows as "Deleted User".
const tagOverrides = readOpt('data/tag-overrides.json', {});
const isRealTag = t => t && !/^deleted user$/i.test(t.trim());
const eventBySlug = Object.fromEntries(events.map(e => [e.slug, e]));
// LuckyStats character data, cached by scripts/luckystats.mjs (optional: the
// site works the same without it, just with no character info).
const lucky = readOpt('data/luckystats.json', { players: {} }).players || {};

// Each event is one Glicko-2 rating period: everyone's rating moves once,
// using the ratings they all had walking in. Events are played back in date
// order, and sets within an event in completion order (for the per-set history).
const byTime = (a, b) => (a.completed_at < b.completed_at ? -1 : a.completed_at > b.completed_at ? 1 : 0);
const setsByEvent = {};
for (const s of rawSets) {
  if (!eventBySlug[s.event]) throw new Error(`set ${s.set_id} points at unknown event ${s.event}`);
  (setsByEvent[s.event] ??= []).push(s);
}
const eventOrder = Object.keys(setsByEvent)
  .map(slug => ({ slug, sets: setsByEvent[slug].sort(byTime) }))
  .sort((a, b) => byTime(a.sets[0], b.sets[0]));

const r = {}, stats = {}, history = {}, outSets = [];
const settledFrom = {};   // first event a player walked into with a settled rating
const round2 = x => Math.round(x * 100) / 100;

for (const { slug, sets } of eventOrder) {
  const ev = eventBySlug[slug];
  const when = Date.parse(sets[0].completed_at.slice(0, 10) + 'T00:00:00Z');

  // Walk-in ratings, with uncertainty grown for weeks missed.
  const pre = {}, games = {};
  for (const s of sets) {
    for (const [id, tag] of [[s.winner_id, s.winner_tag], [s.loser_id, s.loser_tag]]) {
      stats[id] ??= { id, tag, wins: 0, losses: 0, sets: 0, events: new Set() };
      history[id] ??= [];
      if (isRealTag(tag) || !isRealTag(stats[id].tag)) stats[id].tag = tag;   // latest real tag wins
      stats[id].events.add(slug);
      if (!pre[id]) {
        r[id] ??= newPlayer();
        pre[id] = { ...r[id], rd: ageRd(r[id], when) };
        games[id] = [];
      }
    }
    games[s.winner_id].push({ opp: pre[s.loser_id], score: 1, s });
    games[s.loser_id].push({ opp: pre[s.winner_id], score: 0, s });
  }

  for (const id of Object.keys(pre))
    if (!settledFrom[id] && pre[id].rd <= UPSET_MAX_RD && stats[id].sets >= UPSET_GRACE_SETS)
      settledFrom[id] = sets[0].completed_at.slice(0, 10);

  const post = {}, gameDelta = new Map();
  for (const id of Object.keys(pre)) {
    post[id] = updatePeriod(pre[id], games[id]);
    games[id].forEach((gm, i) => gameDelta.set(id + '|' + gm.s.set_id, post[id].perGame[i]));
  }

  // Per-set history: each set's share of the night's change, applied in the
  // order the sets finished, so the running number ends on the new rating.
  const running = Object.fromEntries(Object.keys(pre).map(id => [id, pre[id].rating]));
  for (const s of sets) {
    const date = s.completed_at.slice(0, 10);
    const wB = running[s.winner_id], lB = running[s.loser_id];
    const wPre = pre[s.winner_id], lPre = pre[s.loser_id];
    // Odds from the ratings shown for this set (each player's running number
    // that night), with the uncertainty they walked in with.
    const prob = winProbability({ rating: wB, rd: wPre.rd }, { rating: lB, rd: lPre.rd });
    // "Rated": both players' ratings had settled, so the odds mean something.
    // Only these sets count as upsets, best wins or worst losses.
    const rated = wPre.rd <= UPSET_MAX_RD && lPre.rd <= UPSET_MAX_RD
      && stats[s.winner_id].sets >= UPSET_GRACE_SETS && stats[s.loser_id].sets >= UPSET_GRACE_SETS;
    const upset = rated && prob <= UPSET_MAX_PROB;
    const wD = gameDelta.get(s.winner_id + '|' + s.set_id), lD = gameDelta.get(s.loser_id + '|' + s.set_id);
    const entry = (before, d, oppBefore, oppId, oppTag, res) => ({
      date, completed_at: s.completed_at, event: ev.name, result: res,
      opponent_id: oppId, opponent_tag: oppTag,
      elo_before: round2(before), elo_after: round2(before + d), elo_delta: round2(d),
      opponent_elo_before: round2(oppBefore), round: s.round,
    });
    history[s.winner_id].push(entry(wB, wD, lB, s.loser_id, s.loser_tag, 'win'));
    history[s.loser_id].push(entry(lB, lD, wB, s.winner_id, s.winner_tag, 'loss'));
    outSets.push({
      set_id: s.set_id, event: ev.name, slug: ev.slug, tournament_number: ev.number ?? 0,
      date, completed_at: s.completed_at, round: s.round,
      winner_id: s.winner_id, winner_tag: s.winner_tag, loser_id: s.loser_id, loser_tag: s.loser_tag,
      winner_elo_before: round2(wB), loser_elo_before: round2(lB),
      winner_win_prob: Math.round(prob * 1000) / 1000, upset, rated,
      winner_delta: round2(wD), loser_delta: round2(lD),
    });
    running[s.winner_id] += wD; running[s.loser_id] += lD;
    stats[s.winner_id].wins++; stats[s.winner_id].sets++;
    stats[s.loser_id].losses++; stats[s.loser_id].sets++;
  }
  for (const id of Object.keys(pre)) {
    r[id] = { rating: post[id].rating, rd: post[id].rd, vol: post[id].vol, lastPlayed: when };
  }
}

// Ratings as of the last event: age everyone's uncertainty up to that date,
// so someone who hasn't been in a year shows as provisional again.
const last = outSets[outSets.length - 1];
const lastWhen = Date.parse(last.date + 'T00:00:00Z');
const cutoff = new Date(lastWhen - GAIN_WINDOW_DAYS * 864e5).toISOString().slice(0, 10);

const players = {};
for (const [id, st] of Object.entries(stats)) {
  const rd = ageRd(r[id], lastWhen);
  let baseline = DEFAULTS.rating;
  for (const h of history[id]) { if (h.date <= cutoff) baseline = h.elo_after; else break; }
  players[id] = {
    id, tag: tagOverrides[id] ?? st.tag, wins: st.wins, losses: st.losses, sets: st.sets,
    abbey_count: st.events.size,
    last_played: history[id].at(-1).date,
    elo: round2(r[id].rating), rd: round2(rd), provisional: rd > PROVISIONAL_RD,
    elo_baseline: baseline, six_month_gain: round2(r[id].rating - baseline),
    ...(settledFrom[id] ? { settled_from: settledFrom[id] } : {}),
    ...(luckyInfo(id) ? { ls: luckyInfo(id) } : {}),
  };
}

function luckyInfo(id) {
  const p = lucky[id];
  if (!p?.found || !p.main) return null;
  const r1 = x => (x == null ? null : Math.round(x * 10) / 10);
  return {
    // A secondary played in a few stray games (e.g. 1%) isn't really a secondary.
    url: p.url, main: p.main, main_pct: r1(p.main_pct),
    ...(p.second && (p.second_pct ?? 0) >= SECONDARY_MIN_PCT ? { second: p.second, second_pct: r1(p.second_pct) } : { second: null, second_pct: null }),
    elo: r1(p.elo), lucky_rank: p.lucky_rank ?? null, class: p.class ?? null,
    // [character, LuckyStats rating, rated sets, wins]
    chars: (p.characters || []).filter(c => c.character).map(c => [c.character, r1(c.elo), c.sets ?? 0, c.wins ?? 0]),
  };
}

// Placements: start.gg standings per event, with each player's set record there.
const placements = {};
for (const [slug, rows] of Object.entries(rawPlacements)) {
  if (!eventBySlug[slug]) continue;
  const rec = {};
  for (const s of setsByEvent[slug] || []) {
    (rec[s.winner_id] ??= [0, 0])[0]++;
    (rec[s.loser_id] ??= [0, 0])[1]++;
  }
  placements[slug] = rows.map(p => ({ ...p, player_id: tagMatches[canon(p.player_id)] ?? canon(p.player_id) }))
    .filter(p => isLinked(p.player_id)).map(p => {
    const id = p.player_id;
    return {
      placing: p.placing, player_id: id, player_tag: players[id]?.tag ?? p.player_tag,
      set_wins: rec[id]?.[0] ?? 0, set_losses: rec[id]?.[1] ?? 0,
    };
  }).sort((a, b) => a.placing - b.placing);
}

// Compact output (format 2). The page expands it: event names, tags and each
// player's rating history are rebuilt from these, which keeps the file small.
const usedEvents = [...new Set(outSets.map(x => x.slug))].map(sl => eventBySlug[sl])
  .map(e => ({ slug: e.slug, name: e.name, number: e.number, kind: e.kind, date: e.date }));
const data = {
  format: 2,
  generated_at: new Date().toISOString(),
  rating_system: 'glicko2',
  last_date: last.date,
  last_event: last.event,
  total_sets: outSets.length,
  total_players: Object.keys(players).length,
  ...(Object.values(players).some(p => p.ls) ? { characters_from: 'LuckyStats.gg' } : {}),
  events: usedEvents,
  players,
  // [set_id, slug, completed_at, round, winner, loser, winner rating before,
  //  loser rating before, winner change, loser change, winner's win chance, upset,
  //  rated (both ratings settled)]
  sets: outSets.map(x => [x.set_id, x.slug, x.completed_at, x.round, x.winner_id, x.loser_id,
    x.winner_elo_before, x.loser_elo_before, x.winner_delta, x.loser_delta, x.winner_win_prob, x.upset ? 1 : 0, x.rated ? 1 : 0]),
  placements,
};
function linkedTagOf(id) { return players[id]?.tag ?? id; }

// Everyone with a start.gg account who has ever entered an Abbey (in the
// standings or in a set), for the N8 Bot's start.gg code lookup. The bot looks
// up each account's code (start.gg/user/<code>) from the id; this file only
// says who attended and under which tags. Ids are start.gg's own (before
// aliases.json merges), so a player with two accounts shows up twice: each
// account has its own code.
const roster = {};
const seen = (id, tag, slug) => {
  if (!/^startgg_user:\d+$/.test(id) || !eventBySlug[slug]) return;
  const p = (roster[id] ??= { tags: new Map(), events: new Set(), last: '' });
  if (isRealTag(tag)) p.tags.set(tag, eventBySlug[slug].date);
  p.events.add(slug);
  if (eventBySlug[slug].date > p.last) p.last = eventBySlug[slug].date;
};
for (const s of JSON.parse(readFileSync('data/sets.json', 'utf8'))) {
  seen(s.winner_id, s.winner_tag, s.event); seen(s.loser_id, s.loser_tag, s.event);
}
for (const [slug, rows] of Object.entries(rawPlacements)) {
  for (const p of rows) seen(p.player_id, p.player_tag, slug);
}
const rosterOut = Object.entries(roster).map(([id, p]) => {
  const byDate = [...p.tags].sort((a, b) => (a[1] < b[1] ? 1 : a[1] > b[1] ? -1 : 0)).map(([t]) => t);
  const tag = tagOverrides[id] ?? players[id]?.tag ?? byDate[0] ?? id;
  return {
    id: Number(id.split(':')[1]), tag,
    ...(byDate.filter(t => t !== tag).length ? { other_tags: byDate.filter(t => t !== tag) } : {}),
    events: p.events.size, last: p.last,
  };
}).sort((a, b) => b.events - a.events || a.tag.localeCompare(b.tag));
const rosterFile = join(dirname(out), 'abbey-players.json');
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify(data));
writeFileSync(rosterFile, JSON.stringify({ generated_at: data.generated_at, players: rosterOut }));
console.log(`matched ${Object.keys(tagMatches).length} unlinked entries to linked players by tag: ${Object.keys(tagMatches).map(k => linkedTagOf(tagMatches[k])).join(', ')}`);
console.log(`wrote ${rosterFile}: ${rosterOut.length} start.gg accounts`);
console.log(`wrote ${out}: ${outSets.length} sets (${skipped} with unlinked players left out), ${Object.keys(players).length} players, last event ${last.event}`);
