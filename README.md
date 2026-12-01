# Abbey Stats

Ratings, head-to-heads and match histories for the Abbey Tavern Melee weeklies,
shown at sfmelee.com/abbeydata.

## Layout

```
data/
  events.json   every Abbey event we track: slug, name, date, weekly number, kind
  sets.json     every set ever played, raw results only (no ratings)
scripts/        the builder that turns data/ into the file the site reads (step 2)
site/
  index.html    the public stats page (sfmelee.com/abbeydata)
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

## Where things live on the website

The WordPress site serves the page and loads its data from
`/wp-content/uploads/abbey-data.json`. The admin tool also talks to two PHP
endpoints on the site, `/abbey-pull.php` (start.gg lookups) and
`/abbey-save.php` (writes the JSON, needs the `X-Abbey-Token` header). Those PHP
files are not in this repo yet.

## Status

The data here was imported from the live JSON as of 2026-04-15 (Abbey #137).
