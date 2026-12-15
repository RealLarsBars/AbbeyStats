# Abbey Stats

Ratings, head-to-heads and match histories for the Abbey Tavern Melee weeklies,
shown at https://reallarsbars.github.io/AbbeyStats/.

## Layout

```
data/
  events.json   every Abbey event we track: slug, name, date, weekly number, kind
  sets.json     every set ever played, raw results only (no ratings)
  extra-events.json  non-weekly start.gg slugs to include (Big Abbeys, Major Warmups)
  placements.json    final standings per event, from start.gg
  aliases.json       merges ids that are one person (unlinked entries, alt accounts)
  tag-overrides.json display name fixes, e.g. accounts now shown as "Deleted User"
  luckystats.json    cached LuckyStats player info (mains, character ratings), written by the Action
scripts/
  fetch.mjs     pulls results from start.gg into data/
  luckystats.mjs  caches each player's characters from LuckyStats into data/luckystats.json
  glicko2.mjs   the rating math
  build.mjs     turns data/ into dist/abbey-data.json, the file the site reads, plus
                dist/abbey-players.json (every start.gg account that ever entered an
                Abbey, with its tags), which the N8 Bot uses for /startggcode
  publish.mjs   uploads that file to sfmelee.com (manual only, not used by the workflow)
.github/workflows/update.yml   runs fetch and build every Wednesday at 2 AM Pacific, then deploys GitHub Pages
site/
  index.html    the public stats page
  wrapped.html  Abbey Wrapped 2026: a per-player year recap (until Christmas)
server/
  abbey-save.php  goes in the WordPress site's top folder; receives uploads
```

`data/` is the source of truth. Ratings are never stored in it: they are
recalculated from scratch from `sets.json` every time the site is rebuilt, so
fixing the rating formula or backfilling an old event can't leave stale numbers
behind.

### Data format

`events.json` has one object per event:

| field    | meaning                                              |
|----------|------------------------------------------------------|
| `slug`   | stable id, e.g. `melee-abbey-tavern-136`             |
| `name`   | display name                                         |
| `date`   | `YYYY-MM-DD`                                         |
| `number` | weekly number, or `null` for specials                |
| `kind`   | `weekly` or `special` (Big Abbey, Major Warmup, ...) |
| `sets`   | number of sets recorded                              |

`sets.json` has one object per set, one per line so git diffs stay readable:
`set_id` (start.gg), `completed_at`, `round`, `winner_id`, `winner_tag`,
`loser_id`, `loser_tag`, `event` (an `events.json` slug).

## Automatic updates

Every Wednesday at 2 AM Pacific (after Tuesday night's Abbey), GitHub Actions:

1. looks on start.gg for Abbeys that started after the newest one we have, by
   searching the organizer's tournaments (and "Abbey Tavern" by name). The
   `abbeyN` short slug doesn't need to exist yet: "Abbey Tavern #168" is filed
   as weekly #168 from its name. It also still tries `abbeyN` short slugs,
2. refreshes character info from LuckyStats (see below),
3. rebuilds every rating from scratch,
4. commits any new results to `data/`,
5. deploys the page and the new `abbey-data.json` to GitHub Pages.

If a run fails, GitHub emails you.

GitHub sometimes delays or skips scheduled runs when it's busy, so the job runs
at 2:17 AM (not on the hour) and has a backup at about 7 AM Pacific that only
runs if the 2 AM update didn't happen. To update right away, open
**Actions → Update Abbey stats → Run workflow**.

### One-time setup

In the repo, go to **Settings → Secrets and variables → Actions** and add:

- `STARTGG_TOKEN`: a start.gg API token (start.gg → profile → Developer Settings)
- `LUCKYSTATS_API_KEY` (optional): a LuckyStats API key (luckystats.gg → Account Settings)

### Characters (LuckyStats)

Start.gg doesn't record characters for weeklies, so mains come from
[LuckyStats](https://luckystats.gg/api-docs). The weekly run looks up every
player seen in the last two years by start.gg user id (`/api/v1/players/resolve`,
25 at a time on a Premium key, one at a time on a free key) and caches their
main, secondary, character ratings, Lucky Rank and profile link in
`data/luckystats.json`. Each player is refreshed about weekly; players not on
LuckyStats are rechecked monthly.

Abbey stats stays independent: the page never calls LuckyStats, only the cached
copy. Without the secret, or if LuckyStats is down or rate limits us, that step
is skipped with a warning and the site keeps the last cached data (or shows no
character info at all). The key only lives in the GitHub secret.

The site uses it for: character chips and a character filter on Rankings, a
Characters card and "Record vs Characters" on profiles (each Abbey set counted
by the opponent's LuckyStats main), mains on Head to Head, a "Best at Each
Character" leaderboard, and a characters slide in Wrapped. LuckyStats asks to be
credited wherever its data is shown, so each of those says so.

### Adding an event by hand

Go to **Actions → Update Abbey stats → Run workflow** and put its start.gg slug
(or full URL) in *slugs*, e.g. `the-big-abbey-3`. Specials are remembered in
`data/extra-events.json`.

To re-pull history, put a range in *backfill*, e.g. `1-167`. This re-fetches
those weeklies plus every special.

Locally: `STARTGG_TOKEN=... node scripts/fetch.mjs abbey168` then `npm run build`.

## Who counts

Only players with a start.gg account count. An entry without one is matched to
a linked player when its tag clearly matches exactly one of theirs (ignoring
case, spaces and a sponsor prefix). Otherwise its sets are left out of every
stat. To merge someone by hand, add `"their-id": "main-id"` to
`data/aliases.json`.

## Hosting

- **GitHub Pages:** https://reallarsbars.github.io/AbbeyStats/ (deploys on every
  push to main and after each weekly update).
- **sfmelee.com (WordPress):** no longer updated automatically (the upload step
  was removed). The page still reads `/wp-content/uploads/abbey-data.json` first
  when hosted there, so a copy can be uploaded by hand with
  `ABBEY_SAVE_TOKEN=... node scripts/publish.mjs dist/abbey-data.json` and
  `server/abbey-save.php`. The `ABBEY_SAVE_TOKEN` repo secret is no longer used.

### Custom address (e.g. stats.sfmelee.com)

1. Whoever manages sfmelee.com's DNS adds a **CNAME** record:
   `stats` → `reallarsbars.github.io`
2. In this repo: **Settings → Pages → Custom domain**, enter `stats.sfmelee.com`,
   save, then tick **Enforce HTTPS** once it's offered (can take up to an hour).

## Status

The data here was first imported from the live JSON as of 2026-04-15
(Abbey #137). Run the workflow once with backfill `1-167` to replace it with a
clean pull from start.gg.

## Abbey Wrapped 2026

`site/wrapped.html` is a "Wrapped"-style story for each player's 2026 at the
Abbey (`wrapped.html?player=<tag>`): Abbeys attended, sets and win rate, rating
climb, best finish, biggest upset, rival, nemesis and a few highlights, ending
on a 1080×1920 image to share. It reads the same `abbey-data.json` as the main
page, so it stays current with each update.

It closes at the end of Christmas Day, Pacific time (Dec 25, 2026 11:59 PM
PST). After that the main page stops showing its banner and profile button, and
`wrapped.html` sends visitors back to the main page. The cut-off is
`WRAPPED_ENDS` at the top of both files. On sfmelee.com, upload
`wrapped.html` beside the stats page (it also uses `card-bg.png`).
