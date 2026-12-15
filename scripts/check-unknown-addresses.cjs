#!/usr/bin/env node
/* An address that is not a page answers "not found".
 *
 * The catch-all at the bottom of server/index.js used to finish with the
 * landing page and a 200. On 15 December 2026 a scanner asked production for
 * 1,143 places secrets get left — /2023/.env, /.aws/credentials, /.ssh/id_rsa,
 * /actuator/env, /backup, /wp-config — and 327 of them "succeeded" with the
 * home page. Nothing was disclosed, but a success code is what a scanner
 * sorts by. Crawlers asking for /feed/ and /wp-content/plugins/ got the same.
 *
 * WHAT THIS HOLDS, by starting two servers behind the real middleware in the
 * order server/index.js mounts it:
 *
 *  - one over a directory laid out like the image, with REAL dot-files
 *    planted in it, so "refused" means refused and not merely "absent";
 *  - one over this repository, so the pages are the real pages.
 *
 *  - the addresses the scanner was told "200" for are 404, by every spelling
 *    and every method, and none carries the landing page;
 *  - a planted dot-file is not served whatever the path looks like;
 *  - /.well-known/ is still open, because Android reads it;
 *  - every page the Dockerfile ships still answers at its clean URL, and so
 *    do the directory pages — the fallback did two jobs and only one of them
 *    was wrong;
 *  - a person who mistypes an address gets a page they can act on, with a
 *    404 on it; an unknown /api/ address gets JSON;
 *  - server/index.js mounts both halves, in the right places.
 *
 * Run: node scripts/check-unknown-addresses.cjs
 */
'use strict';

const fs   = require('fs');
const os   = require('os');
const path = require('path');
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
const unknown = require(path.join(ROOT, 'server/middleware/unknownAddress'));

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'svc-unknown-'));
  const put = (rel, body) => { const f = path.join(dir, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, body); };
  put('index.html', '<h1>LANDING_PAGE</h1>');
  put('login.html', '<h1>LOGIN_PAGE</h1>');
  put('fund/index.html', '<h1>FUND_PAGE</h1>');
  put('team/hub.html', '<h1>HUB_PAGE</h1>');
  put('js/api.js', 'SITE_SCRIPT');
  put('.well-known/assetlinks.json', '[{"ANDROID":"LINKS"}]');
  /* What a careless deploy leaves behind. None of this is in the image; it is
     here so a pass means the server REFUSED it. */
  put('.env', 'PLANTED_SECRET=1');
  put('.env.html', 'PLANTED_SECRET_PAGE');
  put('2023/.env', 'PLANTED_SECRET=2');
  put('.aws/credentials', 'PLANTED_SECRET=3');
  put('.aws/credentials.html', 'PLANTED_SECRET_PAGE');
  put('.git/config', 'PLANTED_SECRET=4');
  put('.git/index.html', 'PLANTED_SECRET_PAGE');
  put('.ssh/id_rsa', 'PLANTED_SECRET=5');
  put('js/.npmrc', 'PLANTED_SECRET=6');
  /* A page one directory ABOVE the site, to try to climb out to. */
  const outside = path.join(path.dirname(dir), path.basename(dir) + '-outside.html');
  fs.writeFileSync(outside, 'PLANTED_OUTSIDE');

  /* The same order as server/index.js: the two refusals, the static handler,
     then the fallback last. */
  const build = (staticDir, opts = {}) => {
    const app = express();
    app.get('/.well-known/assetlinks.json', (_q, s) => s.sendFile(path.join(staticDir, '.well-known', 'assetlinks.json'), { dotfiles: 'allow' }));
    app.use(guard.notTheWebsite);
    if (!opts.withoutHidden) app.use(unknown.hiddenPaths);
    app.use(express.static(staticDir, { index: 'index.html', dotfiles: opts.staticDotfiles || 'ignore' }));
    app.get('*', opts.oldFallback
      ? (_q, s) => s.sendFile(path.join(staticDir, 'index.html'))
      : unknown.pageOrNotFound(staticDir));
    return new Promise(r => { const x = app.listen(0, '127.0.0.1', () => r(x)); });
  };
  /* A raw socket, so the path goes out exactly as written. */
  const raw = (srv, method, p) => new Promise(resolve => {
    const sock = net.connect(srv.address().port, '127.0.0.1', () => {
      sock.write(`${method} ${p} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`);
    });
    let buf = '';
    sock.on('data', c => buf += c);
    sock.on('end', () => {
      const status = Number((buf.match(/^HTTP\/1\.1 (\d+)/) || [])[1]);
      const head = buf.split('\r\n\r\n')[0];
      resolve({ status, head, body: buf.split('\r\n\r\n').slice(1).join('\r\n\r\n') });
    });
    sock.on('error', e => resolve({ status: 0, head: '', body: String(e.message) }));
  });

  const old  = await build(dir, { oldFallback: true, withoutHidden: true });
  const srv  = await build(dir);
  const real = await build(ROOT);
  /* Each half on its own, because each has to hold without the other. The
     static handler ignores dot-files only by a default nobody chose; `lax`
     is the server on the day somebody changes it. `bare` is the server with
     the fallback as its only defence. */
  const lax      = await build(dir, { staticDotfiles: 'allow' });
  const laxOpen  = await build(dir, { staticDotfiles: 'allow', withoutHidden: true });
  const bare     = await build(dir, { withoutHidden: true });
  const LEAK = /PLANTED_|LANDING_PAGE/;
  try {
    console.log('\nthe old fallback really did answer a guess with the home page');
    {
      const r = await raw(old, 'GET', '/2023/.env');
      ok('the layout reproduces the fault: /2023/.env is 200 and the landing page', r.status === 200 && /LANDING_PAGE/.test(r.body), `HTTP ${r.status}`);
      const b = await raw(old, 'GET', '/backup');
      ok('and so is /backup', b.status === 200 && /LANDING_PAGE/.test(b.body), `HTTP ${b.status}`);
    }

    console.log('\nwhat the scanner of 15 December was told "200" for is now not found');
    const SCANNED = [
      '/2023/.env', '/.env', '/.env/.env', '/.aws/credentials', '/.aws/config', '/.ssh/id_rsa', '/.ssh/id_ed25519',
      '/.ssh/authorized_keys', '/.ssh/known_hosts', '/.kube/config', '/.npmrc', '/.pypirc', '/.netrc', '/.pgpass',
      '/.htpasswd', '/.bash_history', '/.zsh_history', '/.DS_Store', '/.secrets', '/.credentials', '/.dockercfg',
      '/.dockerignore', '/.editorconfig', '/.s3cfg', '/.azure/credentials', '/.gem/credentials', '/.circleci/ssh-config',
      '/.config/gcloud/configurations/config_default', '/.git/config', '/.git/HEAD',
      '/aws_credentials', '/aws-credentials', '/credentials', '/secrets', '/config', '/configs', '/backup', '/backups',
      '/wp-config', '/phpinfo', '/env', '/actuator/env', '/actuator/heapdump', '/actuator/configprops', '/configprops',
      '/server-status', '/_profiler/', '/_profiler/phpinfo', '/_netrc', '/Procfile', '/error_log', '/id_rsa',
      '/authorized_keys', '/core', '/parseable-env-secret',
    ];
    for (const p of SCANNED) {
      const r = await raw(srv, 'GET', p);
      ok(p, r.status === 404 && !LEAK.test(r.body), `HTTP ${r.status} ${r.body.slice(0, 50)}`);
    }

    console.log('\nand what the crawlers were told "200" for');
    for (const p of ['/feed', '/feed/', '/about/', '/contact/', '/privacy-policy/', '/disclaimer/', '/wp-admin/css/',
                     '/wp-content/plugins/', '/wp-includes/js/tinymce/skins/lightgray/', '/2026-12-01%20']) {
      const r = await raw(srv, 'GET', p);
      ok(p, r.status === 404 && !LEAK.test(r.body), `HTTP ${r.status}`);
    }

    console.log('\na dot-file that IS there is refused however the path is written');
    const tries = [
      ['plainly',                              '/.env'],
      ['in a directory',                       '/2023/.env'],
      ['with the dot percent-encoded',         '/%2Eenv'],
      ['with the slash percent-encoded',       '/.aws%2Fcredentials'],
      ['with the slash doubled',               '//.env'],
      ['through a dot-segment',                '/js/../.env'],
      ['through an encoded dot-segment',       '/js/%2e%2e/.env'],
      ['with a backslash',                     '/.aws\\credentials'],
      ['below a real directory',               '/js/.npmrc'],
      ['a dot-directory itself',               '/.git'],
      ['a dot-directory with a slash',         '/.git/'],
      ['the index page inside one',            '/.git/index.html'],
      ['a page beside a dot-file',             '/.env.html'],
      ['a clean URL that would reach one',     '/.aws/credentials'],
      ['a file with an extension inside one',  '/.well-known/../.git/config'],
    ];
    for (const [how, p] of tries) {
      const r = await raw(srv, 'GET', p);
      ok(`${how}: ${p}`, r.status === 404 && !LEAK.test(r.body), `HTTP ${r.status} ${r.body.slice(0, 60)}`);
    }
    console.log('\neach half holds without the other');
    {
      const r = await raw(laxOpen, 'GET', '/.env');
      ok('the layout reproduces the risk: a static handler told to allow dot-files, and no refusal, hands over /.env',
         r.status === 200 && /PLANTED_SECRET/.test(r.body), `HTTP ${r.status}`);
    }
    for (const [how, p] of tries) {
      const r = await raw(lax, 'GET', p);
      ok(`the refusal alone, ${how}: ${p}`, r.status === 404 && !LEAK.test(r.body), `HTTP ${r.status} ${r.body.slice(0, 60)}`);
    }
    for (const [how, p] of tries) {
      const r = await raw(bare, 'GET', p);
      ok(`the fallback alone, ${how}: ${p}`, r.status === 404 && !LEAK.test(r.body), `HTTP ${r.status} ${r.body.slice(0, 60)}`);
    }
    for (const method of ['HEAD', 'POST', 'PUT', 'DELETE', 'OPTIONS']) {
      const r = await raw(srv, method, '/.env');
      ok(`and by ${method}`, r.status === 404 && !LEAK.test(r.body), `HTTP ${r.status}`);
    }
    {
      const r = await raw(srv, 'GET', '/%E0%A4%A/x');
      ok('a path that cannot be decoded is a bad request, not a crash', r.status === 400, `HTTP ${r.status}`);
      const n = await raw(srv, 'GET', '/login%00');
      ok('nor is one with a null byte in it', n.status === 400, `HTTP ${n.status}`);
    }
    {
      const name = '/../' + path.basename(outside).replace(/\.html$/, '');
      const r = await raw(srv, 'GET', name);
      ok('a clean URL cannot climb out of the site to a page above it', r.status === 404 && !/PLANTED_OUTSIDE/.test(r.body), `HTTP ${r.status} ${r.body.slice(0, 40)}`);
      ok('pageFor never names a file outside the directory it was given',
         unknown.pageFor(dir, '/../' + path.basename(outside).replace(/\.html$/, '')) === null);
    }

    console.log('\n/.well-known/ is still open');
    {
      const r = await raw(srv, 'GET', '/.well-known/assetlinks.json');
      ok('Android can still read assetlinks.json', r.status === 200 && /ANDROID/.test(r.body), `HTTP ${r.status}`);
      ok('.well-known is not counted as hidden', unknown.isHidden('/.well-known/assetlinks.json') === false);
      ok('but a dot-directory inside it is', unknown.isHidden('/.well-known/.git/config') === true);
      ok('and it is only open as the FIRST part of the path', unknown.isHidden('/x/.well-known/y') === true);
      ok('nothing else that starts with a dot is open', [...unknown.OPEN_DOT_DIRS].join() === '.well-known');
      const post = await raw(srv, 'POST', '/.well-known/assetlinks.json');
      ok('and it is passed on, not answered, for other methods', post.status === 404 && !/^Not found$/.test(post.body.trim()), `HTTP ${post.status} ${post.body.slice(0, 40)}`);
    }

    console.log('\nthe pages are still served at their clean URLs');
    {
      /* The static handler sends a directory to its trailing slash; that was
         so before and is not this change's business. */
      const r = await raw(srv, 'GET', '/fund');
      ok('/fund goes to /fund/', r.status === 301 && /Location: \/fund\/\r?$/m.test(r.head), `HTTP ${r.status}`);
      ok('and pageFor would find it without the slash too', unknown.pageFor(dir, '/fund') === path.join(dir, 'fund', 'index.html'));
      ok('pageFor finds a page by its clean name', unknown.pageFor(dir, '/team/hub') === path.join(dir, 'team', 'hub.html'));
      ok('and the home page for the root', unknown.pageFor(dir, '/') === path.join(dir, 'index.html'));
      ok('and nothing for a name that is not a page', unknown.pageFor(dir, '/backup') === null && unknown.pageFor(dir, '/js') === null);
    }
    for (const [p, want] of [['/', /LANDING_PAGE/], ['/login', /LOGIN_PAGE/], ['/fund/', /FUND_PAGE/],
                             ['/team/hub', /HUB_PAGE/], ['/js/api.js', /SITE_SCRIPT/], ['/login?next=%2Fportal%2F', /LOGIN_PAGE/]]) {
      const r = await raw(srv, 'GET', p);
      ok(p, r.status === 200 && want.test(r.body), `HTTP ${r.status} ${r.body.slice(0, 40)}`);
    }

    console.log('\nand that holds for every page the image really ships');
    {
      const DOCKER = read('Dockerfile');
      const stage  = DOCKER.slice(DOCKER.lastIndexOf('\nFROM '));
      const pages  = [...stage.matchAll(/^COPY\s+([\w.-]+\.html)\s+\.\/\s*$/gm)].map(m => m[1]);
      ok('the Dockerfile was read', pages.includes('index.html') && pages.includes('login.html') && pages.length >= 10, pages.join(', '));
      for (const f of pages.filter(f => f !== 'index.html')) {
        const clean = '/' + f.replace(/\.html$/, '');
        const r = await raw(real, 'GET', clean);
        const title = (read(f).match(/<title>([^<]*)<\/title>/) || [])[1] || 'NO_TITLE';
        ok(clean, r.status === 200 && r.body.includes(title), `HTTP ${r.status}`);
      }
      for (const p of ['/', '/fund', '/fund/', '/ifa', '/team', '/portal', '/portal/', '/admin', '/admin/', '/fund/gridfarmer', '/team/hub']) {
        const r = await raw(real, 'GET', p);
        ok(p, (r.status === 200 && /<html/i.test(r.body)) || (r.status === 301 && /Location: \S+\/\r?$/m.test(r.head)), `HTTP ${r.status}`);
      }
      const home = await raw(real, 'GET', '/');
      const title = (read('index.html').match(/<title>([^<]*)<\/title>/) || [])[1];
      ok('the home page is the home page', home.status === 200 && home.body.includes(title));
      for (const p of ['/backup', '/.env', '/2023/.env', '/actuator/env', '/Login', '/groupz']) {
        const r = await raw(real, 'GET', p);
        ok(`${p} is not the home page on the real site either`, r.status === 404 && !r.body.includes(title), `HTTP ${r.status}`);
      }
    }

    console.log('\na person who mistypes an address gets something they can act on');
    {
      const r = await raw(srv, 'GET', '/groupz');
      ok('404, not 200', r.status === 404, `HTTP ${r.status}`);
      ok('as a page', /Content-Type: text\/html/i.test(r.head), r.head);
      ok('that says so in words', /can&rsquo;t find that page/.test(r.body));
      ok('and reassures: nothing is wrong with the account', /Nothing has gone wrong with your account/.test(r.body));
      ok('with a way home', /<a class="home" href="\/">Go to the home page<\/a>/.test(r.body));
      ok('and a way to sign in', /<a class="signin" href="\/login">Sign in<\/a>/.test(r.body));
      ok('/login is a page that exists', fs.existsSync(path.join(ROOT, 'login.html')));
      ok('search engines are told not to list it', /<meta name="robots" content="noindex">/.test(r.body) && /X-Robots-Tag: noindex/i.test(r.head));
      ok('and nothing caches it', /Cache-Control: no-store/i.test(r.head), r.head);
      const page = unknown.NOT_FOUND_PAGE;
      ok('it loads nothing else — no script, stylesheet, image or font to go missing in turn',
         !/<script|<link|<img|src=|url\(|@import|https?:\/\//i.test(page));
      const hexes = [...page.matchAll(/#[0-9a-f]{3,8}\b/gi)].map(m => m[0].toLowerCase());
      const purples = hexes.filter(h => { const m = h.match(/^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/); if (!m) return false;
        const [R, G, B] = m.slice(1).map(x => parseInt(x, 16)); return R > G + 40 && B > G + 40; });
      ok('the only purple on it is the brand purple', purples.length >= 1 && purples.every(h => h === '#eda5ff'), purples.join(', '));
      ok('it is small', Buffer.byteLength(page) < 2500, String(Buffer.byteLength(page)));
      ok('it is a complete document', /^<!DOCTYPE html>/.test(page) && /<\/html>\s*$/.test(page) && /<title>Page not found — SV Capital<\/title>/.test(page));
    }

    console.log('\nan address with an extension gets a line of text, not a page');
    {
      const r = await raw(srv, 'GET', '/js/missing.js');
      ok('/js/missing.js is 404', r.status === 404, `HTTP ${r.status}`);
      ok('in plain text', /Content-Type: text\/plain/i.test(r.head) && /^Not found$/.test(r.body.trim()), r.body.slice(0, 40));
      const d = await raw(srv, 'GET', '/.env');
      ok('and so does a dot-file', d.status === 404 && /^Not found$/.test(d.body.trim()), d.body.slice(0, 40));
      const b = await raw(srv, 'GET', '/backup.sql');
      ok('/backup.sql', b.status === 404 && !LEAK.test(b.body), `HTTP ${b.status}`);
    }

    console.log('\nan address under /api/ that does not exist gets JSON');
    for (const p of ['/api/nothing-here', '/api', '/api/v2/users']) {
      const r = await raw(srv, 'GET', p);
      let json = null; try { json = JSON.parse(r.body.replace(/^[0-9a-f]+\r\n|\r\n0\r\n\r\n$/gi, '')); } catch (_) { /* below */ }
      ok(p, r.status === 404 && /Content-Type: application\/json/i.test(r.head) && json && json.error === 'Not found',
         `HTTP ${r.status} ${r.body.slice(0, 60)}`);
    }
    {
      const r = await raw(srv, 'GET', '/apiary');
      ok('/apiary is not under /api/ — it gets the page', r.status === 404 && /Content-Type: text\/html/i.test(r.head), `HTTP ${r.status}`);
    }

    console.log('\nand it is wired in where it can do its job');
    {
      const INDEX = read('server/index.js').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
      const hidden = INDEX.indexOf("app.use(require('./middleware/unknownAddress').hiddenPaths)");
      const guardAt = INDEX.indexOf("app.use(require('./middleware/notTheWebsite').notTheWebsite)");
      const statik = INDEX.indexOf('app.use(express.static(STATIC_DIR');
      const redirect = INDEX.indexOf("if (!req.path.endsWith('.html')) return next();");
      const last   = INDEX.indexOf("app.get('*', require('./middleware/unknownAddress').pageOrNotFound(STATIC_DIR))");
      const links  = INDEX.indexOf("app.get('/.well-known/assetlinks.json'");
      ok('server/index.js refuses dot-paths', hidden > 0);
      ok('before the static handler', hidden > 0 && statik > hidden, `hidden at ${hidden}, static at ${statik}`);
      ok('and before the .html redirect, so /.env.html is not redirected to a "clean" /.env first', redirect > hidden, `redirect at ${redirect}`);
      ok('after the guard that refuses the source', hidden > guardAt && guardAt > 0);
      ok('the assetlinks route is registered ahead of it', links > 0 && links < hidden);
      ok('the fallback is the unknown-address handler', last > 0);
      ok('and it comes after the static handler', last > statik);
      ok('it is the only catch-all GET', (INDEX.match(/app\.get\('\*'/g) || []).length === 1);
      ok('the landing page is no longer the answer of last resort', !/sendFile\(path\.join\(STATIC_DIR, 'index\.html'\)\)/.test(INDEX));
      ok('nothing after the fallback serves pages — only the error handler', !/app\.(get|use)\(['"`]\//.test(INDEX.slice(last + 10)));
    }
  } finally {
    old.close(); srv.close(); real.close(); lax.close(); laxOpen.close(); bare.close();
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(outside, { force: true });
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
