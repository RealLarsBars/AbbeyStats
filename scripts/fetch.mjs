// Pull Abbey results from start.gg into data/events.json + data/sets.json.
//
//   node scripts/fetch.mjs --new              Abbeys run since the newest one we have, found on
//                                             start.gg by organizer and name (no short slug needed)
//   node scripts/fetch.mjs --next             new weeklies after the newest one we have, by short slug
//   node scripts/fetch.mjs --range 1-167      weeklies abbey1 .. abbey167
//   node scripts/fetch.mjs --missing-placements   standings for events that have none yet
//   node scripts/fetch.mjs --extras           every tournament listed in data/extra-events.json
//   node scripts/fetch.mjs abbey168 the-big-abbey-3   specific short slugs / tournament slugs
//   node scripts/fetch.mjs abbey137/event/melee-singles-7-30-start   force one event
//
// A slug of the form abbeyN is a weekly (#N). Anything else is a special event
// and is also remembered in data/extra-events.json so later backfills include it.
// Re-fetching an event replaces its sets, so running this twice is harmless.
// Needs STARTGG_TOKEN (https://start.gg/admin/profile/developer).

import { readFileSync, writeFileSync } from 'node:fs';

const API = 'https://api.start.gg/gql/alpha';
const MELEE = 1;                      // start.gg videogame id for Melee
const TOKEN = process.env.STARTGG_TOKEN;
if (!TOKEN) { console.error('STARTGG_TOKEN is not set'); process.exit(1); }

const readJSON = p => JSON.parse(readFileSync(p, 'utf8'));
const writeRows = (p, rows) =>
  writeFileSync(p, '[\n' + rows.map(r => JSON.stringify(r)).join(',\n') + '\n]\n');

const events = readJSON('data/events.json');
const sets = readJSON('data/sets.json');
const extras = readJSON('data/extra-events.json');
let placements = {};
try { placements = readJSON('data/placements.json'); } catch {}

const sleep = ms => new Promise(r => setTimeout(r, ms));
async function gql(query, variables) {
  for (let attempt = 1; ; attempt++) {
    await sleep(900);                 // start.gg allows ~80 requests a minute
    const res = await fetch(API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({ query, variables }),
    });
    if ((res.status === 429 || res.status >= 500) && attempt < 5) { await sleep(5000 * attempt); continue; }
    if (!res.ok) throw new Error(`start.gg HTTP ${res.status}: ${await res.text()}`);
    const body = await res.json();
    if (body.errors?.length) {
      if (attempt < 5 && /rate limit/i.test(JSON.stringify(body.errors))) { await sleep(5000 * attempt); continue; }
      throw new Error('start.gg: ' + JSON.stringify(body.errors));
    }
    return body.data;
  }
}

const TOURNAMENT = `query($slug: String!) {
  tournament(slug: $slug) {
    id name slug startAt timezone owner { id }
    events { id name slug state numEntrants videogame { id } }
  }
}`;

const SETS = `query($id: ID!, $page: Int!) {
  event(id: $id) {
    sets(page: $page, perPage: 40, sortType: STANDARD) {
      pageInfo { totalPages }
      nodes {
        id completedAt winnerId fullRoundText displayScore
        slots {
          entrant { id name participants { gamerTag player { id } user { id } } }
          standing { stats { score { value } } }
        }
      }
    }
  }
}`;

const STANDINGS = `query($slug: String!, $page: Int!) {
  event(slug: $slug) {
    standings(query: { page: $page, perPage: 64 }) {
      pageInfo { totalPages }
      nodes { placement entrant { participants { gamerTag player { id } user { id } } } }
    }
  }
}`;

// Final standings for one start.gg event slug ("tournament/x/event/y").
async function fetchStandings(eventSlug) {
  const rows = [];
  for (let page = 1, total = 1; page <= total; page++) {
    const { event } = await gql(STANDINGS, { slug: eventSlug, page });
    if (!event) break;
    total = event.standings.pageInfo.totalPages || 0;
    for (const n of event.standings.nodes) {
      const p = playerId(n.entrant);
      if (p && n.placement) rows.push({ placing: n.placement, player_id: p.id, player_tag: p.tag });
    }
  }
  return rows;
}

// The event to count: the Melee event with the most entrants, leaving out
// doubles/teams (those sets aren't 1v1). A specific event can be forced with
// "slug/event/event-slug", e.g. abbey137/event/melee-singles-7-30-start.
function pickEvent(t, forced) {
  const melee = (t.events || []).filter(e => e.videogame?.id === MELEE);
  if (forced) return melee.find(e => e.slug.endsWith('/event/' + forced));
  return melee
    .filter(e => !/doubles|teams|2v2/i.test(e.name))
    .sort((a, b) => (b.numEntrants || 0) - (a.numEntrants || 0))[0];
}

// "2026-04-15T19:37:56" in the tournament's own time zone, matching the old data.
function localISO(unix, tz) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: tz || 'America/Los_Angeles', hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(unix * 1000)).map(p => [p.type, p.value]));
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}`;
}

function playerId(entrant) {
  const p = entrant?.participants?.[0];
  if (!p) return null;
  if (p.user?.id) return { id: `startgg_user:${p.user.id}`, tag: p.gamerTag };
  return { id: `startgg_player:${p.player.id}`, tag: p.gamerTag };
}

// Tournaments starting after a date, either run by one organizer or matching a name.
const SEARCH = `query($filter: TournamentPageFilter!, $page: Int!) {
  tournaments(query: { page: $page, perPage: 50, sortBy: "startAt asc", filter: $filter }) {
    pageInfo { totalPages }
    nodes { slug name startAt owner { id } }
  }
}`;
async function searchTournaments(filter) {
  const out = [];
  for (let page = 1, total = 1; page <= total && page <= 5; page++) {
    const { tournaments } = await gql(SEARCH, { filter, page });
    total = tournaments?.pageInfo?.totalPages || 0;
    out.push(...(tournaments?.nodes || []));
  }
  return out;
}

// "Melee @ Abbey Tavern #168" -> 168, so a weekly found by search is filed as
// weekly #168 even before anyone points start.gg/abbey168 at it.
const weeklyNumber = name => Number((name || '').match(/abbey tavern\s*#\s*(\d+)/i)?.[1]) || null;

// Returns 'added', 'missing' (no such tournament) or 'not-finished'.
async function fetchOne(arg) {
  const [shortSlug, forced] = arg.split('/event/');
  const { tournament: t } = await gql(TOURNAMENT, { slug: shortSlug });
  // abbeyN short slugs are weeklies; so is any tournament named "Abbey Tavern #N".
  const n = Number(shortSlug.match(/^abbey(\d+)$/i)?.[1]) || (t && weeklyNumber(t.name));
  const weekly = n ? [null, n] : null;
  if (!t) { console.log(`${shortSlug}: no such tournament`); return 'missing'; }
  const ev = pickEvent(t, forced);
  if (!ev) { console.log(`${shortSlug}: no Melee event${forced ? ' called ' + forced : ''}`); return 'missing'; }
  const others = (t.events || []).filter(e => e.id !== ev.id).map(e => `${e.name} (${e.numEntrants ?? '?'})`);
  console.log(`${shortSlug}: using "${ev.name}" (${ev.numEntrants} entrants)${others.length ? '; also had ' + others.join(', ') : ''}`);
  if (ev.state !== 'COMPLETED') { console.log(`${shortSlug}: ${ev.name} is ${ev.state}, skipping for now`); return 'not-finished'; }

  const rows = [];
  for (let page = 1, total = 1; page <= total; page++) {
    const { event } = await gql(SETS, { id: ev.id, page });
    total = event.sets.pageInfo.totalPages || 0;
    for (const s of event.sets.nodes) {
      if (!s.completedAt || !s.winnerId || s.displayScore === 'DQ') continue;
      if (s.slots.some(sl => sl.standing?.stats?.score?.value === -1)) continue;   // DQ
      const [a, b] = s.slots.map(sl => ({ entrantId: sl.entrant?.id, ...playerId(sl.entrant) }));
      if (!a.id || !b.id) continue;
      const [w, l] = String(a.entrantId) === String(s.winnerId) ? [a, b] : [b, a];
      rows.push({
        set_id: String(s.id), completed_at: localISO(s.completedAt, t.timezone), round: s.fullRoundText || '',
        winner_id: w.id, winner_tag: w.tag, loser_id: l.id, loser_tag: l.tag,
      });
    }
  }
  if (!rows.length) { console.log(`${shortSlug}: no completed sets`); return 'not-finished'; }

  const number = weekly ? Number(weekly[1]) : null;
  const slug = weekly ? `melee-abbey-tavern-${number}` : t.slug.replace(/^tournament\//, '');
  const record = {
    slug, name: weekly ? `Abbey Tavern #${number}` : t.name,
    date: localISO(t.startAt, t.timezone).slice(0, 10), number,
    kind: weekly ? 'weekly' : 'special', sets: rows.length,
    startgg: shortSlug, startgg_event: ev.slug,
  };
  const i = events.findIndex(e => e.slug === slug);
  if (i >= 0) events[i] = record; else events.push(record);
  for (let k = sets.length - 1; k >= 0; k--) if (sets[k].event === slug) sets.splice(k, 1);
  sets.push(...rows.map(r => ({ ...r, event: slug })));
  if (!weekly && !extras.includes(shortSlug)) extras.push(shortSlug);
  if (weekly) record.startgg = shortSlug.match(/^abbey\d+$/i) ? shortSlug : t.slug.replace(/^tournament\//, '');
  placements[slug] = await fetchStandings(ev.slug);
  console.log(`${shortSlug}: ${record.name}, ${record.date}, ${rows.length} sets`);
  return 'added';
}

// ── which slugs ──────────────────────────────────────────────────────────────
const args = process.argv.slice(2);
let added = 0;
const run = async slug => { if ((await fetchOne(slug)) === 'added') added++; };

if (args[0] === '--new') {
  // Look for Abbeys that started after the newest one we have. Search by the
  // organizer of our recent events, and by name as a backup, so a new event is
  // found even if its start.gg/abbeyN short slug hasn't been set up yet.
  const recent = events.filter(e => e.startgg_event).slice(-4);
  const known = new Set(events.map(e => e.startgg_event?.split('/event/')[0].replace(/^tournament\//, '')));
  const knownWeeklies = new Set(events.filter(e => e.kind === 'weekly').map(e => e.number));
  const after = Math.floor(Date.parse(events.at(-1).date + 'T12:00:00Z') / 1000);
  const owners = new Set();
  for (const e of recent) {
    try {
      const { tournament } = await gql(TOURNAMENT, { slug: e.startgg_event.split('/event/')[0].replace(/^tournament\//, '') });
      if (tournament?.owner?.id) owners.add(String(tournament.owner.id));
    } catch (err) { console.log(`could not look up ${e.slug}: ${err.message}`); }
  }
  const found = new Map();
  const tries = [...[...owners].map(ownerId => ({ ownerId, afterDate: after })), { name: 'Abbey Tavern', afterDate: after }];
  for (const filter of tries) {
    try { for (const t of await searchTournaments(filter)) found.set(t.slug, t); }
    catch (err) { console.log(`search ${JSON.stringify(filter)} failed: ${err.message}`); }
  }
  const now = Date.now() / 1000;
  const candidates = [...found.values()]
    .filter(t => /abbey/i.test(t.name) && t.startAt > after && t.startAt < now)
    .filter(t => !known.has(t.slug.replace(/^tournament\//, '')))
    // a name-only match must be from one of our organizers when we know them
    .filter(t => !owners.size || owners.has(String(t.owner?.id)))
    .sort((a, b) => a.startAt - b.startAt);
  console.log(`organizers ${[...owners].join(', ') || '?'}; new on start.gg: ${candidates.map(t => t.name).join(' | ') || 'none'}`);
  for (const t of candidates) {
    const n = weeklyNumber(t.name);
    if (n && knownWeeklies.has(n)) { console.log(`${t.name}: already have weekly #${n}`); continue; }
    await run(t.slug.replace(/^tournament\//, ''));
  }
} else if (args[0] === '--next') {
  // Try the weekly after our newest one, and keep going in case some were missed.
  // Stop at the first number that doesn't exist yet or hasn't finished.
  let n = Math.max(0, ...events.filter(e => e.kind === 'weekly').map(e => e.number)) + 1;
  for (; ; n++) if ((await fetchOne(`abbey${n}`)) !== 'added') break; else added++;
} else if (args[0] === '--range') {
  const [from, to] = args[1].split('-').map(Number);
  for (let n = from; n <= to; n++) await run(`abbey${n}`);
} else if (args[0] === '--missing-placements') {
  // Standings for events we have sets for but no placements yet.
  for (const e of events) {
    if (placements[e.slug]?.length || !e.startgg_event) continue;
    placements[e.slug] = await fetchStandings(e.startgg_event);
    console.log(`${e.startgg}: ${placements[e.slug].length} placements`);
    added++;
  }
} else if (args[0] === '--extras') {
  for (const slug of [...extras]) await run(slug);
} else {
  for (const raw of args.flatMap(a => a.split(/[\s,]+/)).filter(Boolean)) {
    // Accept a short slug, "slug/event/x", or a full start.gg URL.
    const m = raw.replace(/^https?:\/\/(www\.)?start\.gg\//, '').replace(/^tournament\//, '').match(/^([^/]+)(?:\/event\/([^/]+))?/);
    await run(m[2] ? `${m[1]}/event/${m[2]}` : m[1]);
  }
}

events.sort((a, b) => a.date.localeCompare(b.date) || (a.number ?? 0) - (b.number ?? 0));
sets.sort((a, b) => a.completed_at.localeCompare(b.completed_at));
writeRows('data/events.json', events);
writeRows('data/sets.json', sets);
writeFileSync('data/placements.json', '{\n' + Object.keys(placements).sort().map(k =>
  JSON.stringify(k) + ': [\n' + placements[k].map(r => '  ' + JSON.stringify(r)).join(',\n') + '\n]').join(',\n') + '\n}\n');
writeFileSync('data/extra-events.json', JSON.stringify(extras, null, 2) + '\n');
console.log(`done: ${added} event(s) added or refreshed`);
