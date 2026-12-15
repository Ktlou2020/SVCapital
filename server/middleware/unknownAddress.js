/* ═══════════════════════════════════════════════════════════
   An address that is not a page answers "not found".

   The catch-all at the bottom of server/index.js used to finish with the
   landing page: anything that was not a file, a clean URL for a page, or a
   route got index.html and a 200. On 15 December 2026 a scanner asked for
   1,143 places secrets are left lying about — /2023/.env, /.aws/credentials,
   /.ssh/id_rsa, /actuator/env, /backup, /wp-config — and 327 of them came
   back 200 with the home page. Nothing was disclosed; there is no such file
   in the image. But a success code is what a scanner sorts by, and 327
   "hits" is an invitation to look harder. The same answer went to every
   crawler that asked for /feed/ or /wp-content/plugins/, which is how a
   search engine comes to list one page under a hundred addresses.

   A fortnight of production logs before the change shows who relied on the
   old behaviour: scanners and crawlers, and nobody else. The one link that
   ever did — /register?ref=CODE — has had its own route since it was found.

   Two rules, and they are separate on purpose:

   hiddenPaths — a path with a segment that starts with a dot is refused
   before the static handler sees it, for every method. Nothing on the site
   lives in a dot-directory except /.well-known/, which Android reads.

   pageOrNotFound — the last GET handler. A clean URL that names a page gets
   the page, as before. Anything else gets a 404: a short page a person can
   act on if the address has no extension, plain text if it has one, and
   JSON under /api/ — an endpoint that does not exist used to answer a GET
   with the landing page, which the caller then failed to parse.

   The path is decoded and normalised first, the same way notTheWebsite does
   it, so /%2Eenv and /a/../.env are the same question as /.env.
   ═══════════════════════════════════════════════════════════ */
'use strict';

const fs   = require('fs');
const path = require('path');

/* Dot-directories the site really has. */
const OPEN_DOT_DIRS = new Set(['.well-known']);

/* The request path as the file system will see it, always starting with a
   slash. null when it cannot be decoded at all. */
function tidy(rawPath) {
  let p;
  try { p = decodeURIComponent(String(rawPath || '')); } catch (_) { return null; }
  if (p.includes('\0')) return null;
  return path.posix.normalize('/' + p.replace(/\\/g, '/'));
}

/* True when any part of the path is a dot-file or a dot-directory. */
function isHidden(tidied) {
  const segs = String(tidied || '').split('/').filter(Boolean);
  return segs.some((s, i) => s.startsWith('.') && !(i === 0 && OPEN_DOT_DIRS.has(s.toLowerCase())));
}

/* The file a clean URL names, or null. /login → login.html, /team/director →
   team/director.html, /fund → fund/index.html. Never a file outside
   staticDir, whatever the path says. */
function pageFor(staticDir, tidied) {
  const root = path.resolve(staticDir);
  const rel  = String(tidied || '/').replace(/\/+$/, '');
  const tries = rel === '' ? ['index.html'] : [rel + '.html', path.posix.join(rel, 'index.html')];
  for (const t of tries) {
    const file = path.resolve(root, '.' + path.posix.sep + t.replace(/^\/+/, ''));
    if (file !== root && !file.startsWith(root + path.sep)) continue;
    try { if (fs.statSync(file).isFile()) return file; } catch (_) { /* not there */ }
  }
  return null;
}

/* Self-contained: no script, no stylesheet, no image, so it costs one request
   and cannot itself 404. Says what happened and offers the two places
   somebody who mistyped an address was most likely heading. */
const NOT_FOUND_PAGE = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta name="robots" content="noindex">
<title>Page not found — SV Capital</title>
<style>
  body { margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center;
         font-family: Inter, -apple-system, "Segoe UI", Roboto, Arial, sans-serif;
         background: #0b0b0d; color: #f4f4f5; padding: 24px; box-sizing: border-box; }
  main { max-width: 460px; text-align: center; }
  h1 { font-size: 1.6rem; margin: 0 0 12px; }
  p { color: #b4b4bb; line-height: 1.6; margin: 0 0 24px; }
  a { display: inline-block; margin: 0 6px 10px; padding: 11px 20px; border-radius: 999px;
      text-decoration: none; font-weight: 600; }
  a.home { background: #eda5ff; color: #0b0b0d; }
  a.signin { border: 1px solid #55555c; color: #f4f4f5; }
  a:focus-visible { outline: 2px solid #f4f4f5; outline-offset: 2px; }
</style>
</head>
<body>
<main>
  <h1>We can&rsquo;t find that page</h1>
  <p>The address may be mistyped, or the page may have moved. Nothing has gone wrong with your account.</p>
  <a class="home" href="/">Go to the home page</a>
  <a class="signin" href="/login">Sign in</a>
</main>
</body>
</html>
`;

function notFound(res, asPage) {
  res.status(404);
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex');
  if (asPage) return res.type('html').send(NOT_FOUND_PAGE);
  return res.type('text/plain').send('Not found');
}

function hiddenPaths(req, res, next) {
  const p = tidy(req.path);
  if (p === null) return res.status(400).send('Bad request');
  if (isHidden(p)) return notFound(res, false);
  next();
}

function pageOrNotFound(staticDir) {
  return function (req, res) {
    const p = tidy(req.path);
    if (p === null) return res.status(400).send('Bad request');
    if (isHidden(p)) return notFound(res, false);
    if (p === '/api' || p.startsWith('/api/')) {
      res.setHeader('Cache-Control', 'no-store');
      return res.status(404).json({ error: 'Not found' });
    }
    if (path.posix.extname(p)) return notFound(res, false);
    const file = pageFor(staticDir, p);
    if (file) return res.sendFile(file);
    return notFound(res, true);
  };
}

module.exports = { hiddenPaths, pageOrNotFound, pageFor, isHidden, tidy, notFound, NOT_FOUND_PAGE, OPEN_DOT_DIRS };
