/* ═══════════════════════════════════════════════════════════
   What is in the image and is NOT the website.

   server/index.js serves, as static files, the directory above itself — and
   it lives in a directory inside that one. So the whole of server/ was on
   the public web: /server/package.json, /server/index.js, every route, every
   service, the schema and its seed data. The complete source of the
   platform, to anybody who asked for it by path; the access logs show
   scanners doing exactly that. _data/ was the same: internal cattle purchase
   ledgers and a PDF, copied into the image by a line nothing needed.

   Reading the source is not a breach by itself. It is the map — the attack
   of 13 December 2026 went straight to the endpoints and the column names
   that mattered.

   Refused here for every method, ahead of the .html redirect and the static
   handler. The path is decoded and normalised first, because the static
   handler decodes too: /%73erver/index.js is the same file, and so is
   /css/../server/index.js to a client that does not tidy its own URLs.

   NOT_THE_WEBSITE is what must never be served. THE_WEBSITE is what is. The
   two together must account for every directory the Dockerfile copies in —
   scripts/check-static-exposure.cjs holds that, so a new directory cannot
   arrive in the image without somebody deciding which list it is on.
   ═══════════════════════════════════════════════════════════ */
'use strict';

const path = require('path');

const NOT_THE_WEBSITE = new Set(['server', 'node_modules', '_data', 'scripts', 'ops', 'mobile', 'docs', 'dist']);
/* Root files that must never be served, whatever else they are for. test.html
   is a development harness whose own copy says "demo credentials shown" — on
   a platform holding FICA documents that copy does not belong on the web.
   firstSegment() of a root file is its name, so one Set covers it. */
const NOT_THE_WEBSITE_FILES = new Set(['test.html']);
/* .well-known holds one file, assetlinks.json, served by its own route in
   server/index.js. The static handler ignores dot-directories, so being on
   this list publishes nothing else that might be put there. */
const THE_WEBSITE     = new Set(['assets', 'css', 'js', 'portal', 'admin', 'ifa', 'fund', 'team', '.well-known']);

/* The first directory a request path names, as the file system will see it.
   null when the path cannot be decoded at all. */
function firstSegment(rawPath) {
  let p;
  try { p = decodeURIComponent(String(rawPath || '')); } catch (_) { return null; }
  p = path.posix.normalize('/' + p.replace(/\\/g, '/'));
  return (p.split('/').filter(Boolean)[0] || '').toLowerCase();
}

function notTheWebsite(req, res, next) {
  const seg = firstSegment(req.path);
  if (seg === null) return res.status(400).send('Bad request');
  if (NOT_THE_WEBSITE.has(seg)) return res.status(404).send('Not found');
  if (NOT_THE_WEBSITE_FILES.has(seg)) return res.status(404).send('Not found');
  next();
}

module.exports = { notTheWebsite, firstSegment, NOT_THE_WEBSITE, NOT_THE_WEBSITE_FILES, THE_WEBSITE };
