// Adds the SHA-256 of every built day file that isn't pinned yet to test/golden.json. Never changes a pinned one:
// test/daily.test.mjs fails if a pinned day file changes. Run after tools/build-days.mjs.
import fs from 'node:fs';
import crypto from 'node:crypto';
const G = new URL('../test/golden.json', import.meta.url);
const pinned = fs.existsSync(G) ? JSON.parse(fs.readFileSync(G, 'utf8')) : {};
const dir = new URL('../site/data/days/', import.meta.url);
let added = 0;
for (const f of fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort((a, b) => parseInt(a) - parseInt(b))) {
  const n = parseInt(f);
  if (pinned[n]) continue;
  pinned[n] = crypto.createHash('sha256').update(fs.readFileSync(new URL(f, dir))).digest('hex');
  added++;
}
fs.writeFileSync(G, JSON.stringify(pinned, null, 1) + '\n');
console.log(`pinned ${added} new day files (${Object.keys(pinned).length} in all)`);
