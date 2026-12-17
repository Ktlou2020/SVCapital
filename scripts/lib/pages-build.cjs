/* What the Cloudflare Pages build publishes — read from where it is defined.
 *
 * Until 17 December 2026 the build was a shell one-liner in package.json, and
 * nine checks each read that string for themselves: "is this page in the
 * copy list", "does the build redirect the old address". The build then moved
 * into scripts/build-pages.cjs, the string became `node scripts/build-pages.cjs`,
 * and all nine went on reading a command that no longer said anything — some
 * failing, and one or two passing on a filename that merely appeared in
 * package.json for another reason.
 *
 * One reader, so the next move breaks one place. It returns NOTHING when the
 * build is not the script it knows how to read — an empty list fails every
 * "is it published" assertion loudly, which is the right answer to "I can no
 * longer tell".
 */
'use strict';

const fs   = require('fs');
const path = require('path');

const ROOT    = path.join(__dirname, '..', '..');
const BUILDER = 'scripts/build-pages.cjs';

function command() {
  try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).scripts['pages:build'] || ''; }
  catch (_) { return ''; }
}

/* Is the Pages build still the script this file reads? */
function known() {
  return /(?:^|&&\s*)node scripts\/build-pages\.cjs\s*$/.test(command().trim())
      && fs.existsSync(path.join(ROOT, BUILDER));
}

function source() {
  return known() ? fs.readFileSync(path.join(ROOT, BUILDER), 'utf8') : '';
}

/* Every top-level file and directory the build copies into dist/. */
function copyList() {
  const m = source().match(/const COPY = \[([\s\S]*?)\];/);
  return m ? (m[1].match(/'([^']+)'/g) || []).map(s => s.slice(1, -1)) : [];
}

/* The root pages among them. */
function pages() {
  return copyList().filter(f => /\.html$/.test(f));
}

/* Is this top-level file or directory published? */
function copies(entry) {
  return copyList().includes(String(entry).replace(/\/$/, ''));
}

/* The lines of dist/_redirects, as the builder writes them. Lines that
   depend on the deploy's API origin keep their ${ORIGIN} placeholder. */
function redirects() {
  const m = source().match(/path\.join\(DIST, '_redirects'\), \[([\s\S]*?)\]\.join\('\\n'\)\)/);
  if (!m) return [];
  return [...m[1].matchAll(/(['`])((?:(?!\1)[^\\]|\\.)*)\1/g)].map(x => x[2]).filter(l => l && !l.startsWith('#'));
}

module.exports = { BUILDER, command, known, source, copyList, pages, copies, redirects };
