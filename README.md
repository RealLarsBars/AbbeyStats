# Abbey Stats

Ratings, head-to-heads and match histories for the Abbey Tavern Melee weeklies,
shown at sfmelee.com/abbeydata.

## Layout

```
data/
  events.json   every Abbey event we track: slug, name, date, weekly number, kind
  sets.json     every set ever played, raw results only (no ratings)
  extra-events.json  non-weekly start.gg slugs to include (Big Abbeys, Major Warmups)
  placements.json    final standings per event, from start.gg
  aliases.json       merges ids that are one person (unlinked entries, alt accounts)
  tag-overrides.json display name fixes, e.g. accounts now shown as "Deleted User"
scripts/
  fetch.mjs     pulls results from start.gg into data/
  glicko2.mjs   the rating math
  build.mjs     turns data/ into dist/abbey-data.json, the file the site reads
  publish.mjs   uploads that file to sfmelee.com
.github/workflows/update.yml   runs fetch, build and publish every Wednesday at 2 AM Pacific
site/
  index.html    the public stats page (sfmelee.com/abbeydata)
server/
  abbey-save.php  goes in the WordPress site's top folder; receives uploads
admin/
  admin.html    the old manual pull tool, kept until the automatic job replaces it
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

Every Wednesday at 2 AM Pacific, GitHub Actions:

1. checks start.gg for the next weekly (`abbey138`, `abbey139`, ... until one
   doesn't exist or isn't finished yet),
2. rebuilds every rating from scratch,
3. commits any new results to `data/`,
4. uploads the new `abbey-data.json` to sfmelee.com.

If a run fails, GitHub emails you.

### One-time setup

In the repo, go to **Settings → Secrets and variables → Actions** and add:

- `STARTGG_TOKEN`: a start.gg API token (start.gg → profile → Developer Settings)
- `ABBEY_SAVE_TOKEN`: the same token you type into the admin tool

### Adding an event by hand

Go to **Actions → Update Abbey stats → Run workflow** and put its start.gg slug
(or full URL) in *slugs*, e.g. `the-big-abbey-3`. Specials are remembered in
`data/extra-events.json`.

To re-pull history, put a range in *backfill*, e.g. `1-167`. This re-fetches
those weeklies plus every special.

Locally: `STARTGG_TOKEN=... node scripts/fetch.mjs abbey168` then `npm run build`.

## Where things live on the website

The WordPress site serves the page and loads its data from
`/wp-content/uploads/abbey-data.json`. The admin tool also talks to two PHP
endpoints on the site, `/abbey-pull.php` (start.gg lookups) and
`/abbey-save.php` (writes the JSON, needs the `X-Abbey-Token` header). `server/abbey-save.php` is a
replacement for the save endpoint; set its token to match `ABBEY_SAVE_TOKEN`.

## Status

The data here was first imported from the live JSON as of 2026-04-15
(Abbey #137). Run the workflow once with backfill `1-167` to replace it with a
clean pull from start.gg.
