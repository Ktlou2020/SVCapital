#!/usr/bin/env node
/* A ratchet for inline event-handler attributes (onclick= and friends).
 *
 * The CSP carries script-src-attr 'unsafe-inline' for ~2 800 of these across
 * the HTML — each one a place where an escaped-once-but-not-twice string
 * reaches an execution context. They cannot be removed in one pass without
 * rewriting the apps, but they CAN be made to only ever go down.
 *
 * This check counts them per page and holds the count against a committed
 * floor (scripts/inline-handler-floor.json):
 *
 *   - a page whose count RISES fails the check — new handlers need an
 *     addEventListener, or a decision recorded here;
 *   - a count that FALLS passes, and asks you to re-run --update-floor so
 *     the floor follows the code down;
 *   - a NEW page carrying any handler at all fails.
 *
 * Run: node scripts/check-inline-handlers.cjs [--update-floor]
 */
'use strict';

const fs   = require('fs');
const path = require('path');

const ROOT  = path.join(__dirname, '..');
const FLOOR = path.join(__dirname, 'inline-handler-floor.json');
const UPDATE = process.argv.includes('--update-floor');

/* The pages that ship: the root marketing/auth pages plus each app's HTML.
   dist/ and mobile/www/ are build outputs of these — counting them would
   count everything twice. */
const DIRS = ['.', 'admin', 'portal', 'ifa', 'fund', 'team'];
const pages = [];
for (const dir of DIRS) {
  const full = path.join(ROOT, dir === '.' ? '' : dir);
  for (const f of fs.readdirSync(full)) {
    if (f.endsWith('.html')) pages.push(dir === '.' ? f : `${dir}/${f}`);
  }
}
pages.sort();

const RE = /\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi;
const counts = {};
let total = 0;
for (const p of pages) {
  const src = fs.readFileSync(path.join(ROOT, p), 'utf8');
  counts[p] = (src.match(RE) || []).length;
  total += counts[p];
}

if (UPDATE) {
  fs.writeFileSync(FLOOR, JSON.stringify({ total, files: counts }, null, 2) + '\n');
  console.log(`floor updated: ${total} handlers across ${pages.length} pages → scripts/inline-handler-floor.json`);
  process.exit(0);
}

const old = JSON.parse(fs.readFileSync(FLOOR, 'utf8'));
let pass = 0, fail = 0;
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else      { fail++; console.log(`  ✗ ${name}${detail ? `\n      ${detail}` : ''}`); }
};

for (const p of pages) {
  const floorN = old.files[p];
  if (floorN === undefined) {
    ok(`${p} is on the floor`, false, `${counts[p]} handlers on a page the floor has never seen — run --update-floor if that is intended`);
  } else if (counts[p] > floorN) {
    ok(`${p} did not gain inline handlers`, false, `${counts[p]} > floor ${floorN} — use addEventListener, or consciously re-cut the floor`);
  } else {
    const down = counts[p] < floorN ? ` (down from ${floorN} — re-run --update-floor)` : '';
    ok(`${p}: ${counts[p]} inline handlers${down}`, true);
  }
}
for (const p of Object.keys(old.files)) {
  if (!pages.includes(p)) ok(`${p} is on the floor but not on disk`, false, 'remove it from scripts/inline-handler-floor.json');
}

console.log(`\n${pass} passed, ${fail} failed (total: ${total}, floor: ${old.total})`);
process.exit(fail ? 1 : 0);
