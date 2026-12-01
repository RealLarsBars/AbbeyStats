// Upload dist/abbey-data.json to the WordPress site through abbey-save.php,
// the same endpoint the admin tool's "Commit to DB" button uses.
// Needs ABBEY_SAVE_TOKEN; SITE_URL defaults to https://sfmelee.com.

import { readFileSync } from 'node:fs';

const token = process.env.ABBEY_SAVE_TOKEN;
const site = (process.env.SITE_URL || 'https://sfmelee.com').replace(/\/$/, '');
if (!token) { console.error('ABBEY_SAVE_TOKEN is not set'); process.exit(1); }

const body = readFileSync(process.argv[2] || 'dist/abbey-data.json', 'utf8');
const res = await fetch(`${site}/abbey-save.php`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'X-Abbey-Token': token },
  body,
});
const text = await res.text();
let data; try { data = JSON.parse(text); } catch { data = { error: `not JSON (HTTP ${res.status}): ${text.slice(0, 300)}` }; }
if (!res.ok || data.error) { console.error('upload failed:', data.error || `HTTP ${res.status}`); process.exit(1); }
console.log(`uploaded: ${data.total_sets} sets, ${data.total_players} players`);
