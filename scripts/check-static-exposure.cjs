#!/usr/bin/env node
/* The web server does not hand out its own source code.
 *
 * server/index.js serves, as static files, the directory above itself — and
 * it lives in a directory inside that one. So on the live site every file
 * under server/ could be downloaded by path: /server/package.json,
 * /server/index.js, every route and service, the schema and its seed data.
 * Found in a review after the attack of 13 December 2026; the access logs
 * showed scanners already fetching /server/package.json and getting it.
 *
 * _data/ was the same and worse-kept: internal cattle purchase ledgers and a
 * PDF, copied into the image and into the Cloudflare build by lines that
 * nothing read.
 *
 * WHAT THIS HOLDS, by starting a server that serves a directory laid out like
 * the image — a real site file, a real "source" file, a real "data" file —
 * behind the real middleware, and asking for them the ways somebody would:
 *
 *  - the source and the data are refused, by every spelling of the path the
 *    static handler would accept: plain, percent-encoded, doubled slashes,
 *    dot-segments, a backslash, another method;
 *  - the site itself is still served;
 *  - the refusal comes BEFORE the static handler in server/index.js — a guard
 *    mounted after it protects nothing;
 *  - every directory the Dockerfile copies into the image is either a named
 *    part of the website or on the refused list. A new one fails here until
 *    somebody decides which;
 *  - _data is not shipped to either host any more.
 *
 * Run: node scripts/check-static-exposure.cjs
 */
'use strict';

const fs   = require('fs');
const os   = require('os');
const path = require('path');
const http = require('http');
const net  = require('net');

const ROOT = path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

let pass = 0, fail = 0;
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}${detail ? `\n      ${detail}` : ''}`); }
};

const express = require(path.join(ROOT, 'server/node_modules/express'));
const guard   = require(path.join(ROOT, 'server/middleware/notTheWebsite'));

(async () => {
  /* A directory shaped like /app in the image. */
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'svc-static-'));
  const put = (rel, body) => { const f = path.join(dir, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, body); };
  put('index.html', '<h1>home</h1>');
  put('js/api.js', 'SITE_SCRIPT');
  put('admin/js/admin.js', 'SITE_ADMIN_SCRIPT');
  put('server/index.js', 'SOURCE_CODE');
  put('server/package.json', '{"name":"SOURCE_MANIFEST"}');
  put('server/routes/tables.js', 'SOURCE_ROUTE');
  put('server/node_modules/x/index.js', 'DEPENDENCY');
  put('_data/purchased_cattle.csv', 'INTERNAL_DATA');
  put('node_modules/y/index.js', 'DEPENDENCY');
  put('test.html', 'TEST_PAGE');

  const build = withGuard => {
    const app = express();
    if (withGuard) app.use(guard.notTheWebsite);
    app.use(express.static(dir));
    app.use((_q, s) => s.status(200).send('<h1>home</h1>'));     // the site's catch-all
    return new Promise(r => { const x = app.listen(0, '127.0.0.1', () => r(x)); });
  };
  /* A raw socket, so the path goes out exactly as written: http.request and
     browsers tidy /a/../b before sending, and the untidied form is the one a
     hand-written client uses. */
  const raw = (srv, method, p) => new Promise(resolve => {
    const sock = net.connect(srv.address().port, '127.0.0.1', () => {
      sock.write(`${method} ${p} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`);
    });
    let buf = '';
    sock.on('data', c => buf += c);
    sock.on('end', () => {
      const status = Number((buf.match(/^HTTP\/1\.1 (\d+)/) || [])[1]);
      resolve({ status, body: buf.split('\r\n\r\n').slice(1).join('\r\n\r\n') });
    });
    sock.on('error', e => resolve({ status: 0, body: String(e.message) }));
  });

  const open  = await build(false);
  const srv   = await build(true);
  try {
    console.log('\nwithout the guard, the source really is one request away');
    {
      const r = await raw(open, 'GET', '/server/index.js');
      ok('the layout reproduces the fault: static serving hands over /server/index.js', r.status === 200 && /SOURCE_CODE/.test(r.body), `HTTP ${r.status}`);
    }

    console.log('\nthe server\'s own source is refused, however the path is written');
    const SECRET = /SOURCE_|INTERNAL_DATA|DEPENDENCY/;
    const tries = [
      ['plainly',                         '/server/index.js'],
      ['the manifest the scanners fetched', '/server/package.json'],
      ['a route',                         '/server/routes/tables.js'],
      ['its dependencies',                '/server/node_modules/x/index.js'],
      ['with a letter percent-encoded',   '/%73erver/index.js'],
      ['with the slash percent-encoded',  '/server%2Findex.js'],
      ['with the slash doubled',          '//server/index.js'],
      ['through a dot-segment',           '/js/../server/index.js'],
      ['through an encoded dot-segment',  '/js/%2e%2e/server/index.js'],
      ['with a backslash',                '/server\\index.js'],
      ['in capitals',                     '/SERVER/index.js'],
      ['the directory itself',            '/server'],
      ['the directory with a slash',      '/server/'],
    ];
    for (const [how, p] of tries) {
      const r = await raw(srv, 'GET', p);
      ok(`${how}: ${p}`, r.status !== 200 && !SECRET.test(r.body), `HTTP ${r.status} ${r.body.slice(0, 60)}`);
    }
    for (const method of ['HEAD', 'POST', 'OPTIONS']) {
      const r = await raw(srv, method, '/server/index.js');
      ok(`and by ${method}`, r.status === 404 && !SECRET.test(r.body), `HTTP ${r.status}`);
    }

    console.log('\nand so is the internal data, and anything else that is not the site');
    for (const p of ['/_data/purchased_cattle.csv', '/%5Fdata/purchased_cattle.csv', '/node_modules/y/index.js', '/scripts/x.cjs', '/ops/backup/lib.cjs', '/mobile/version.json', '/docs/x.md', '/dist/index.html', '/test.html']) {
      const r = await raw(srv, 'GET', p);
      ok(p, r.status === 404 && !SECRET.test(r.body), `HTTP ${r.status}`);
    }
    {
      const r = await raw(srv, 'GET', '/%E0%A4%A/x');
      ok('a path that cannot be decoded is a bad request, not a crash', r.status === 400, `HTTP ${r.status}`);
    }

    console.log('\nthe site itself is still served');
    for (const [p, want] of [['/js/api.js', /SITE_SCRIPT/], ['/admin/js/admin.js', /SITE_ADMIN_SCRIPT/], ['/', /home/], ['/index.html', /home/],
                             ['/api/health', /home/], ['/servers', /home/], ['/server-status', /home/], ['/data/x', /home/]]) {
      const r = await raw(srv, 'GET', p);
      ok(p, r.status === 200 && want.test(r.body), `HTTP ${r.status} ${r.body.slice(0, 40)}`);
    }

    console.log('\nand it is wired in where it can do its job');
    {
      const INDEX = read('server/index.js').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
      const at     = INDEX.indexOf("app.use(require('./middleware/notTheWebsite').notTheWebsite)");
      const statik = INDEX.indexOf('app.use(express.static(STATIC_DIR');
      const anyStatic = [...INDEX.matchAll(/express\.static\(/g)].map(m => m.index);
      ok('server/index.js mounts the guard', at > 0);
      ok('before the static handler — after it, it would protect nothing', at > 0 && statik > at, `guard at ${at}, static at ${statik}`);
      ok('and before every static handler there is', anyStatic.length >= 1 && anyStatic.every(i => i > at), anyStatic.join(', '));
      ok('the static root is still the directory above the server — which is why the guard is needed',
         /const STATIC_DIR = path\.join\(__dirname, '\.\.'\);/.test(INDEX));
    }

    console.log('\nevery directory in the image is accounted for');
    {
      const DOCKER = read('Dockerfile');
      /* The final stage: everything after the last FROM. */
      const stage  = DOCKER.slice(DOCKER.lastIndexOf('\nFROM '));
      const dirs   = [...stage.matchAll(/^COPY\s+(?:--from=\S+\s+)?(\S+)\/\s+\.\/([\w.-]+)\/?\s*$/gm)].map(m => m[2])
        .filter(d => d !== 'server' || true);
      const top    = [...new Set(dirs.map(d => d.split('/')[0]))];
      ok('the Dockerfile was read', top.includes('server') && top.includes('js'), top.join(', '));
      const undecided = top.filter(d => !guard.THE_WEBSITE.has(d) && !guard.NOT_THE_WEBSITE.has(d));
      ok('each is a named part of the site, or refused', undecided.length === 0,
         undecided.join(', ') + ' — add it to THE_WEBSITE or NOT_THE_WEBSITE in server/middleware/notTheWebsite.js');
      const both = [...guard.THE_WEBSITE].filter(d => guard.NOT_THE_WEBSITE.has(d));
      ok('and none is on both lists', both.length === 0, both.join(', '));
      ok('server and node_modules are on the refused list', guard.NOT_THE_WEBSITE.has('server') && guard.NOT_THE_WEBSITE.has('node_modules'));
      const refusedButShipped = top.filter(d => guard.NOT_THE_WEBSITE.has(d) && d !== 'server');
      ok('nothing refused is shipped, except the server that has to be there', refusedButShipped.length === 0, refusedButShipped.join(', '));
      const BUILD = read('scripts/build-pages.cjs');
      const listMatch = BUILD.match(/^const COPY = \[([\s\S]*?)\]/m);
      const copied = listMatch ? (listMatch[1].match(/'([^']+)'/g) || []).map(s => s.slice(1, -1)) : [];
      const leaked = copied.filter(x => guard.NOT_THE_WEBSITE.has(x.replace(/\/$/, '')));
      ok('the Cloudflare build script was read', copied.length > 5, `found ${copied.length} entries`);
      ok('the Cloudflare build copies none of the refused directories either', leaked.length === 0, leaked.join(', ') || `copied: ${copied.length}`);
      /* dist/ is no longer committed — it is built per deploy by
         scripts/build-pages.cjs with the environment's own API origin. A
         committed snapshot had already drifted from source (dist/js/main.js
         and dist/admin/js/admin.js differed from the root copies). */
      const GITIGNORE = read('.gitignore').split('\n').map(l => l.trim());
      ok('dist/ is not committed any more — built per deploy instead', GITIGNORE.includes('dist/'));
    }
  } finally {
    open.close(); srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
