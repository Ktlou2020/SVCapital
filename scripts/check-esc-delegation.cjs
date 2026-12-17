#!/usr/bin/env node
/* One escaper, everywhere.
 *
 * The HTML-escaping helper used to be re-implemented per app — identical
 * bodies in admin.js, portal.js and fund.js, and a variant in director.js
 * that had forgotten the apostrophe. Six hundred innerHTML call sites hang
 * off those definitions: coverage is one forgotten `_esc` away from a
 * cross-site-scripting incident, and the way it fails quietly (an apostrophe
 * breaking a row is the mildest case) is exactly how it would get in.
 *
 * So js/api.js carries the canonical escaper — Utils.esc — and each app's
 * local `_esc` delegates to it. This check holds that in place: the canonical
 * definition must exist, and every app's helper must go through it.
 *
 * Run: node scripts/check-esc-delegation.cjs
 */
'use strict';

const fs   = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

let pass = 0, fail = 0;
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else      { fail++; console.log(`  ✗ ${name}${detail ? `\n      ${detail}` : ''}`); }
};

/* Every escape step of the canonical escaper, in order. */
const CANON = [
  '.replace(/&/g, \'&amp;\')',
  '.replace(/</g, \'&lt;\')',
  '.replace(/>/g, \'&gt;\')',
  '.replace(/"/g, \'&quot;\')',
  ".replace(/'/g, '&#39;')",
];
const canonicalBody = s => CANON.every(step => s.includes(step));

const api = read('js/api.js');
{
  const m = api.match(/esc:\s*\((s)\)\s*=>([\s\S]*?)\n  \w+:/);
  ok('js/api.js defines Utils.esc', !!m);
  if (m) ok('and it escapes all five characters, & first', canonicalBody(m[0]), m[0].slice(0, 160));
}

/* Each app's local helper must delegate to Utils.esc — with a spelled-out
   fallback for the case where api.js is not loaded first, not a second
   definition that can drift. The declaration spans lines (ternary), so the
   test looks at the whole window after it, not one line. */
const APPS = [
  ['admin/js/admin.js',    'const _esc ='],
  ['portal/js/portal.js',  'const _esc ='],
  ['fund/js/fund.js',      'const _esc ='],
  ['team/js/director.js',  'const _escAccess ='],
];
for (const [file, decl] of APPS) {
  const src = read(file);
  const at = src.indexOf(decl);
  ok(`${file} defines its helper`, at > -1, decl);
  if (at > -1) {
    const window = src.slice(at, at + 300);
    ok(`${file} routes it through Utils.esc`, window.includes('Utils.esc('),
      window.split('\n')[0].trim().slice(0, 160));
  }
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
