#!/usr/bin/env node
/* A link in the app has to open something.
 *
 * The app bundle carries five pages. The shared portal code it inherits is
 * written for the web, and links to the rest of the site the way a web page
 * does — href="../group-notice-fund.html", href="terms.html". Inside the app
 * those resolve against https://localhost or capacitor://localhost, to files
 * that are not in the bundle. The link does nothing and says nothing.
 *
 * It was found while preparing build 96: the notice fund's "How this fund
 * works", the group constitution and investment policy templates, and
 * sign-up's "I agree to the terms" were all dead on a phone.
 *
 * mobile/src/js/native.js now catches the tap and sends any same-origin link
 * to an .html page the bundle does not carry to the public site instead. It
 * is fixed there rather than at each link because the next link will be
 * written by somebody working on the web portal, the same way.
 *
 * WHAT THIS HOLDS:
 *
 *  - The handler does what it says, driven with real taps on fake anchors —
 *    on Android's origin AND on iOS's, which behave differently.
 *  - It leaves alone everything that is not its business: bundled pages,
 *    external sites, other apps, in-page anchors.
 *  - Its list of bundled pages matches what build.js actually produces. A
 *    page added to the bundle but not the list would be sent to the web
 *    while sitting right there; one on the list but not in the bundle would
 *    be left as a dead link, which is the bug this exists to prevent.
 *  - Every page it would send somebody to exists on the site. A rewrite to a
 *    page that is not deployed is the same dead link with more steps.
 *  - It runs on every page of the app, and does not depend on Capacitor's
 *    plugins having loaded.
 *
 * Run: node mobile/scripts/check-app-external-links.cjs
 */
'use strict';

const fs   = require('fs');
const path = require('path');
const vm   = require('vm');
const ROOT = path.join(__dirname, '..', '..');

let pass = 0, fail = 0;
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}${detail ? `\n      ${detail}` : ''}`); }
};
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8');

const NATIVE = read('mobile/src/js/native.js');
const WWW    = path.join(ROOT, 'mobile', 'www');

/* Load native.js the way a page in the app would, far enough to get its click
   handler: no Capacitor global, so everything after the plugin guard is
   skipped and what is left is exactly the part that must not depend on it. */
function loadHandler(href) {
  const listeners = [];
  const window = {
    __SVC_NATIVE__: true,
    location: { href },
  };
  const sandbox = {
    window, URL,
    history: {}, navigator: {},
    document: { addEventListener: (type, fn, capture) => listeners.push({ type, fn, capture }) },
    requestAnimationFrame: () => {}, setTimeout, console,
  };
  vm.runInNewContext(NATIVE, sandbox, { filename: 'native.js' });
  return listeners.filter(l => l.type === 'click');
}

/* A tap on an anchor, as the handler sees it. */
function tap(base, href) {
  const clicks = loadHandler(base);
  const attrs = { href };
  const a = {
    getAttribute: k => (k in attrs ? attrs[k] : null),
    setAttribute: (k, v) => { attrs[k] = v; },
  };
  const target = { closest: sel => (sel === 'a[href]' ? a : null) };
  clicks.forEach(l => l.fn({ target }));
  return attrs;
}

const ANDROID = 'https://localhost/';
const IOS     = 'capacitor://localhost/';
const SITE    = 'https://platform.svcapital.co.za';

console.log('\n  The handler is there, and does not wait on Capacitor');
{
  const clicks = loadHandler(ANDROID);
  ok('a click handler is registered with no Capacitor global at all',
     clicks.length === 1,
     `found ${clicks.length} — it must sit above the "if (!window.Capacitor) return" guard`);
  ok('  in the capture phase, so it runs before the tap is followed',
     clicks[0] && clicks[0].capture === true,
     'a bubbling listener can lose to a handler that stops propagation');
}

console.log('\n  A page the bundle does not carry goes to the public site');
for (const [label, base] of [['Android', ANDROID], ['iOS', IOS]]) {
  let r = tap(base, '../group-notice-fund.html');
  ok(`${label}: the notice fund's explainer opens on the site`,
     r.href === `${SITE}/group-notice-fund.html` && r.target === '_blank',
     JSON.stringify(r));

  r = tap(base, '../group-constitution-template.html');
  ok(`${label}: so does the constitution template`,
     r.href === `${SITE}/group-constitution-template.html`, JSON.stringify(r));

  r = tap(base.replace(/\/$/, '/signup.html'), 'terms.html');
  ok(`${label}: and the terms, from sign-up`,
     r.href === `${SITE}/terms.html`, JSON.stringify(r));

  r = tap(base, '../terms.html#s9');
  ok(`${label}: a link to a section keeps its section`,
     r.href === `${SITE}/terms.html#s9`, JSON.stringify(r));
}

console.log('\n  Everything else is left exactly as it was');
for (const [label, base] of [['Android', ANDROID], ['iOS', IOS]]) {
  for (const [what, href] of [
    ['the sign-in page', 'login.html'],
    ['the portal', '/index.html'],
    ['the portal with a query', 'index.html?tab=invest'],
    ['sign-up', '/signup.html'],
    ['an in-page anchor', '#top'],
    ['an email link', 'mailto:support@example.test'],
    ['a phone link', 'tel:+27110000000'],
    ['another site', 'https://paystack.com/pay/abc.html'],
    ['the public site itself', `${SITE}/terms.html`],
    ['a deep link into another app', 'whatsapp://send/page.html'],
    ['a file that is not a page', 'assets/logo.png'],
  ]) {
    const r = tap(base, href);
    ok(`${label}: ${what} is untouched`, r.href === href && !('target' in r),
       JSON.stringify(r));
  }
}

console.log('\n  Its list of bundled pages is what the bundle really holds');
{
  const m = NATIVE.match(/const BUNDLED_PAGES = \[([\s\S]*?)\];/);
  const listed = m ? (m[1].match(/'([^']+)'/g) || []).map(s => s.slice(1, -1)) : [];
  ok('native.js declares the list', listed.length > 0);

  const walk = (dir, rel = '') => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e =>
    e.isDirectory() ? walk(path.join(dir, e.name), `${rel}/${e.name}`)
                    : (/\.html?$/i.test(e.name) ? [`${rel}/${e.name}`] : []));
  const built = walk(WWW).filter(p => !p.startsWith('/vendor/'));

  const missing = built.filter(p => !listed.includes(p));
  ok('every page in the bundle is on the list',
     missing.length === 0,
     `in www/ but not listed, so a link to it would be sent to the web: ${missing.join(', ')}`);

  const phantom = listed.filter(p => !p.endsWith('/') && !built.includes(p));
  ok('and nothing is on the list that the bundle does not hold',
     phantom.length === 0,
     `listed but not built, so a link to it stays dead: ${phantom.join(', ')}`);

  ok('the directory forms are listed beside their index pages',
     listed.includes('/') && listed.includes('/portal/'),
     'a link to "/" is a link to index.html');
}

console.log('\n  Every page it sends somebody to is really on the site');
{
  /* The shared files the app inherits, scanned for the links the handler
     will end up rewriting. */
  /* What the app actually runs: the shared core, the shared sign-up page, and
     the app's own shells and portal script, which shadow the web's. */
  const sources = ['js/portal-core.js', 'signup.html',
                   'mobile/src/js/portal.js', 'mobile/src/index.html',
                   'mobile/src/login.html', 'mobile/src/reset-password.html'];
  const targets = new Set();
  for (const f of sources) {
    const src = read(f);
    for (const m of src.matchAll(/href="((?:\.\.\/)?[a-z0-9-]+\.html)(?:[#?][^"]*)?"/gi)) {
      targets.add(m[1].replace(/^\.\.\//, ''));
    }
  }
  const bundledNames = ['index.html', 'login.html', 'signup.html', 'reset-password.html'];
  const outbound = [...targets].filter(t => !bundledNames.includes(t));
  ok('the app does link to pages outside the bundle',
     outbound.length >= 3,
     `found ${outbound.join(', ') || 'none'} — if this is zero the scan has stopped matching`);

  const dockerfile = read('Dockerfile');
  for (const t of outbound) {
    ok(`${t} exists and is deployed`,
       fs.existsSync(path.join(ROOT, t)) && dockerfile.includes(t),
       'a rewrite to a page the server does not ship is the same dead link, one hop later');
  }
}

console.log('\n  It runs on every page of the app');
for (const page of ['index.html', 'login.html', 'signup.html', 'reset-password.html']) {
  ok(`${page} loads native.js`,
     /native\.js/.test(fs.readFileSync(path.join(WWW, page), 'utf8')),
     'a page without it keeps its dead links');
}
ok('and the built copy carries the handler',
   /BUNDLED_PAGES/.test(fs.readFileSync(path.join(WWW, 'js', 'native.js'), 'utf8')),
   'mobile/www is a build output — rebuild with node mobile/scripts/build.js');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
