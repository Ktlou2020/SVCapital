#!/usr/bin/env node
/* A client's two-factor secret never leaves their device.
 *
 * Setting up 2FA shows a QR code. What the code encodes is the secret
 * itself: whoever holds it can produce that client's six-digit codes for as
 * long as 2FA stays on.
 *
 * The portal drew it with a library and, "if the library is missing", with
 * this instead:
 *
 *   <img src="https://api.qrserver.com/v1/create-qr-code/?…&data=<the secret>">
 *
 * — the secret, in the address of a request to somebody else's server. And
 * the library was ALWAYS missing. The page asked a CDN for
 * qrcode@1.5.3/build/qrcode.min.js; version 1.5.3 was published without its
 * build/ folder, so that address has never existed. The "fallback" was the
 * only path that ever ran, for every client who set up 2FA through the
 * portal or the app. The security policy admitted the request by name:
 * api.qrserver.com was listed under images as a "trusted chart/QR source".
 *
 * Found on 21 December 2026 while bundling the app's libraries — the copy
 * step could not find the file the page named.
 *
 * WHAT THIS HOLDS:
 *
 *  - the QR library is a file this site serves, recorded by hash, and both
 *    the portal and the app load that file;
 *  - the code that draws the QR never builds an address: run with the
 *    library present, missing, failing and lying, it makes no request and
 *    creates nothing whose address carries the secret;
 *  - no outside QR or chart-image service is named anywhere a browser
 *    reads, and the security policy no longer admits one — so a line that
 *    tried it again would be refused by the browser as well as by this;
 *  - the staff sign-in pages, which always drew theirs locally, still do;
 *  - and in a real browser, with every other server unreachable, the real
 *    library draws a real code and nothing leaves.
 *
 * Run: node scripts/check-2fa-secret-stays-home.cjs
 */
'use strict';

const fs     = require('fs');
const path   = require('path');
const http   = require('http');
const vm     = require('vm');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

let pass = 0, fail = 0;
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}${detail ? `\n      ${detail}` : ''}`); }
};

const SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
const URI    = `otpauth://totp/SV%20Capital:client%40example.test?secret=${SECRET}&issuer=SV%20Capital`;
const CORE   = read('js/portal-core.js');

/* Lift one top-level function out of a script by matching braces. */
function lift(src, name) {
  const at = src.search(new RegExp(`(?:async\\s+)?function\\s+${name}\\s*\\(`));
  if (at < 0) return null;
  let i = src.indexOf('{', src.indexOf(')', at)), depth = 0;
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}' && --depth === 0) return src.slice(at, i + 1);
  }
  return null;
}

(async () => {

console.log('the QR library is ours');
{
  const manifest = JSON.parse(read('mobile/src/vendor/VENDORED.json'));
  const entry = manifest.files.find(f => f.file === 'js/vendor/qrcode.js');
  ok('js/vendor/qrcode.js is recorded', !!entry, 'not in VENDORED.json');
  const buf = fs.readFileSync(path.join(ROOT, 'js/vendor/qrcode.js'));
  ok('…and is byte-for-byte the recorded file', !!entry && crypto.createHash('sha256').update(buf).digest('hex') === entry.sha256);
  ok('it comes from a version that actually ships a browser build', !!entry && entry.package === 'qrcode' && entry.from === 'build/qrcode.js' && entry.version !== '1.5.3',
     entry && `${entry.package}@${entry.version} ${entry.from}`);
  ok('it makes no request of its own', !/https?:\/\/(?!www\.w3\.org)/.test(buf.toString('utf8').replace(/\/\/[^\n]*\n/g, '\n').replace(/\/\*[\s\S]*?\*\//g, '')),
     (buf.toString('utf8').match(/https?:\/\/[^\s'"]+/) || [''])[0]);

  for (const page of ['portal/index.html', 'mobile/src/index.html', 'mobile/www/index.html']) {
    const html = read(page);
    ok(`${page} loads it from this site`, /<script src="\.\.\/js\/vendor\/qrcode\.js(\?v=\d+)?"><\/script>/.test(html));
    ok(`${page} asks no CDN for a QR library`, !/<script[^>]+src="https?:\/\/[^"]*qrcode/i.test(html), (html.match(/<script[^>]+src="https?:\/\/[^"]*qrcode[^"]*"/i) || [''])[0]);
  }
  ok('the app bundle carries the file', fs.existsSync(path.join(ROOT, 'mobile/www/js/vendor/qrcode.js'))
     && fs.readFileSync(path.join(ROOT, 'mobile/www/js/vendor/qrcode.js')).equals(buf));
  ok('the server image carries it (js/ is copied whole)', /^COPY js\/\s+\.\/js\/$/m.test(read('Dockerfile')));
}

console.log('\nthe code that draws it never builds an address');
{
  const fn = lift(CORE, '_draw2FAQr');
  ok('_draw2FAQr exists', !!fn);
  const setup = lift(CORE, 'open2FASetupModal') || '';
  ok('the setup screen draws through it', /_draw2FAQr\(document\.getElementById\('qrCodeCanvas'\), data\.uri\)/.test(setup));
  ok('the setup screen itself puts the secret in no address', !/https?:\/\//.test(setup.replace(/\/\*[\s\S]*?\*\//g, '')) && !/encodeURIComponent/.test(setup));
  ok('…and neither does the drawing function', !!fn && !/https?:\/\//.test(fn) && !/encodeURIComponent/.test(fn));
  const keyBlock = lift(CORE, '_tfaKeyBlock') || '';
  ok('the manual key is still shown, for when a code cannot be drawn',
     /\$\{_tfaKeyBlock\('tfaSetupKey', data\.secret\)\}/.test(setup) && /Or enter this key manually/.test(keyBlock) && /\$\{Utils\.esc\(secret\)\}/.test(keyBlock));
  ok('…and copying it puts it in no address either', !/https?:\/\//.test(keyBlock + (lift(CORE, '_tfaCopyKey') || '')));

  /* Run it against a stand-in page that records everything it makes. */
  const run = async QRCode => {
    const made = [], fetched = [];
    const mkEl = tag => {
      const el = { tag, style: {}, children: [], _html: '', attrs: {},
        set innerHTML(v) { this._html = String(v); }, get innerHTML() { return this._html; },
        set src(v) { this.attrs.src = String(v); }, get src() { return this.attrs.src; },
        setAttribute(k, v) { this.attrs[k] = String(v); },
        replaceChildren(...kids) { this.children = kids; this._html = ''; },
        appendChild(k) { this.children.push(k); return k; } };
      made.push(el); return el;
    };
    const target = mkEl('div');
    const ctx = { document: { createElement: mkEl }, console,
      fetch: (...a) => { fetched.push(String(a[0])); return Promise.reject(new Error('no network')); },
      Image: function () { return mkEl('img'); },
      XMLHttpRequest: function () { this.open = (_m, u) => fetched.push(String(u)); this.send = () => {}; },
      navigator: { sendBeacon: u => { fetched.push(String(u)); return true; } } };
    if (QRCode !== undefined) ctx.QRCode = QRCode;
    vm.createContext(ctx);
    vm.runInContext(fn, ctx);
    let threw = null, result;
    try { result = await vm.runInContext('_draw2FAQr', ctx)(target, URI); } catch (e) { threw = e; }
    const everything = JSON.stringify(made.map(e => [e.attrs, e._html, e.style]));
    return { result, threw, target, made, fetched, everything,
      leaked: fetched.length > 0 || everything.includes(SECRET) || /https?:\/\//.test(everything) };
  };

  const good_seen = [];
  if (fn) {
    const good = await run({ toDataURL: async (text, opts) => { good_seen.push([text, opts]); return 'data:image/png;base64,AAAA'; } });
    ok('with the library: it asks the library for the code, with the whole setup address', good_seen.length === 1 && good_seen[0][0] === URI);
    ok('…and shows the image it was given', good.result === true && good.target.children.length === 1 && good.target.children[0].attrs.src === 'data:image/png;base64,AAAA', good.everything);
    ok('…at the size the screen was laid out for', good_seen.length === 1 && good_seen[0][1] && good_seen[0][1].width === 180);
    ok('…having requested nothing', good.fetched.length === 0);

    const cases = {
      'the library missing':                     undefined,
      'a library with no toDataURL':             {},
      'the library failing':                     { toDataURL: async () => { throw new Error('canvas unavailable'); } },
      'the library answering with a web address': { toDataURL: async t => 'https://qr.example/?data=' + encodeURIComponent(t) },
      'the library answering with nothing':      { toDataURL: async () => undefined },
    };
    for (const [name, lib] of Object.entries(cases)) {
      const r = await run(lib);
      ok(`with ${name}: it does not throw`, !r.threw, r.threw && r.threw.message);
      ok(`with ${name}: no image is shown`, r.result === false && r.target.children.length === 0 && !/<img/i.test(r.target._html), r.everything);
      ok(`with ${name}: the client is told to type the key in`, /key below/i.test(r.target._html), r.target._html);
      ok(`with ${name}: nothing is requested and the secret is in nothing it made`, !r.leaked, r.fetched.join(', ') || r.everything.slice(0, 200));
    }
    const bare = vm.createContext({ QRCode: { toDataURL: async () => { good_seen.push('called with nowhere to draw'); return 'data:image/png;base64,AAAA'; } } });
    vm.runInContext(fn, bare);
    ok('with no element to draw into: it does nothing', await vm.runInContext('_draw2FAQr', bare)(null, URI) === false && good_seen.length === 1);
  }
}
console.log('\nno outside QR service is named where a browser reads');
{
  const OUTSIDE = /api\.qrserver\.com|qrserver|chart\.googleapis\.com|chart\.apis\.google|quickchart\.io|qr-code-generator|goqr\.me|qrcode\.show|api\.qrcode/i;
  const files = [];
  const walk = d => { for (const e of fs.readdirSync(path.join(ROOT, d), { withFileTypes: true })) {
    if (/^(node_modules|\.git|dist|www|vendor|scripts|server|ops|docs)$/.test(e.name)) continue;
    const p = d ? d + '/' + e.name : e.name;
    if (e.isDirectory()) walk(p); else if (/\.(js|html)$/.test(e.name)) files.push(p); } };
  walk('');
  ok('the client files were found', files.length > 40 && files.includes('js/portal-core.js') && files.includes('login.html') && files.includes('mobile/src/js/portal.js'), `${files.length} files`);
  const naming = files.filter(f => OUTSIDE.test(read(f)));
  ok('none of them names one', naming.length === 0, naming.join(', '));

  /* The rule behind the name: nothing a browser runs joins a secret or a
     setup address onto a web address. */
  const joins = [];
  for (const f of files) {
    read(f).split('\n').forEach((line, i) => {
      if (/https?:\/\/[^\s'"`]*[?&][^\s'"`]*\$\{[^}]*(?:secret|otpauth|\.uri\b|totp)[^}]*\}/i.test(line)
       || /https?:\/\/[^'"`]*['"`]\s*\+\s*(?:encodeURIComponent\()?[\w.]*(?:secret|otpauth|\.uri\b|totp)/i.test(line)) joins.push(`${f}:${i + 1}`);
    });
  }
  ok('none of them joins a secret onto a web address', joins.length === 0, joins.join(', '));

  const server = read('server/index.js');
  const img = (server.match(/imgSrc:\s*\[([^\]]*)\]/) || [])[1] || '';
  const hosts = [...img.matchAll(/'([^']+)'/g)].map(m => m[1].replace(/^'|'$/g, ''));
  ok('the server\'s image policy was read', hosts.includes("self") || hosts.includes("'self") || /self/.test(img), img);
  ok('it admits no QR or chart-image service', !OUTSIDE.test(img), img);
  const allowed = ['self', 'data:', 'blob:', 'img.youtube.com', 'i.ytimg.com', 'www.google-analytics.com'];
  const extra = [...img.matchAll(/'((?:[^'\\]|\\.)+)'|"((?:[^"\\]|\\.)+)"/g)].map(m => (m[1] || m[2]).replace(/'/g, '')).filter(h => !allowed.includes(h));
  ok('…and nothing beyond the six sources it needs', extra.length === 0, extra.join(', '));
  ok('images are not open to any server', !/imgSrc:\s*\[[^\]]*['"]\*['"]/.test(server) && !/imgSrc:\s*\[[^\]]*https:['"]/.test(server));

  const pages = read('scripts/build-pages.cjs');
  const pimg = (pages.match(/img-src ([^;]+);/) || [])[1] || '';
  ok('the Pages copy of the policy says the same', pimg.trim().split(/\s+/).map(h => h.replace(/'/g, '')).sort().join(' ') === allowed.slice().sort().join(' '), pimg);
}

console.log('\nstaff sign-in still draws its own');
{
  for (const [file, re] of [['admin/js/admin.js', /function _tfaRenderQr[\s\S]{0,700}/], ['login.html', /new QRCode\(box[\s\S]{0,400}/], ['team/login.html', /new QRCode\(box[\s\S]{0,400}/]]) {
    const src = read(file);
    const block = (src.match(re) || [''])[0];
    ok(`${file}: draws with the library, in the page`, /new QRCode\(/.test(block));
    ok(`${file}: without it, shows the key — no image, no address`, /key below/i.test(block) && !/<img|https?:\/\//.test(block), block.slice(0, 160));
  }
}

console.log('\nin a browser with every other server unreachable');
{
  const CHROME = require('./lib/chromium.cjs').findChromium();
  let chromium = null;
  try { ({ chromium } = require('playwright')); } catch (_) {}
  if (!CHROME || !chromium) {
    console.log('\n  SKIP  no headless Chromium — the library was not run');
    ok('a browser was available to draw the code in', false, 'without it nothing here proves the file is a working QR library');
  } else {
    const server = http.createServer((req, res) => {
      if (req.url.startsWith('/qrcode.js')) { res.writeHead(200, { 'Content-Type': 'application/javascript' }); return res.end(fs.readFileSync(path.join(ROOT, 'js/vendor/qrcode.js'))); }
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<!doctype html><meta charset="utf-8"><div id="qrCodeCanvas"></div><script src="/qrcode.js"></script>');
    });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}`;
    const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
    try {
      const ctx = await browser.newContext();
      const left = [];
      await ctx.route('**/*', route => { const u = route.request().url(); if (u.startsWith(base) || u.startsWith('data:')) return route.continue(); left.push(u); return route.abort(); });
      const page = await ctx.newPage();
      await page.goto(base + '/');
      const out = await page.evaluate(async ({ fn, uri }) => {
        const draw = (0, eval)(`(${fn.replace(/^async function _draw2FAQr/, 'async function')})`);
        const el = document.getElementById('qrCodeCanvas');
        const drew = await draw(el, uri);
        const img = el.querySelector('img');
        if (img && !img.complete) await new Promise(r => { img.onload = r; img.onerror = r; });
        const other = await QRCode.toDataURL(uri.replace('JBSW', 'KRSX'), { width: 180, margin: 1 });
        /* Is it really a QR code? A QR code has a finder pattern in three
           corners and not the fourth: read across the middle of one and the
           runs are dark, light, dark, light, dark in the widths 1:1:3:1:1. */
        const c = document.createElement('canvas'); c.width = img ? img.naturalWidth : 1; c.height = img ? img.naturalHeight : 1;
        const g = c.getContext('2d'); if (img) g.drawImage(img, 0, 0);
        const w = c.width, q = Math.round(w * 0.09);
        const row = y => { const d = g.getImageData(0, y, w, 1).data; return Array.from({ length: w }, (_, x) => d[x * 4] < 128); };
        const finder = (y, fromRight) => {
          let px = row(y); if (fromRight) px = px.reverse();
          let x = px.indexOf(true); if (x < 0) return false;
          const runs = []; let cur = true, n = 0;
          for (; x < w && runs.length < 5; x++) { if (px[x] === cur) n++; else { runs.push(n); cur = !cur; n = 1; } }
          if (runs.length < 5) return false;
          const m = (runs[0] + runs[1] + runs[3] + runs[4]) / 4;
          return [runs[0], runs[1], runs[3], runs[4]].every(r => Math.abs(r - m) <= m * 0.5) && Math.abs(runs[2] - 3 * m) <= m;
        };
        const corners = img ? [finder(q, false), finder(q, true), finder(w - q, false), finder(w - q, true)] : [];
        return { drew, src: img ? img.src.slice(0, 22) : null, w: img ? img.naturalWidth : 0, h: img ? img.naturalHeight : 0,
                 differs: !!img && other !== img.src, length: img ? img.src.length : 0,
                 corners };
      }, { fn: lift(CORE, '_draw2FAQr'), uri: URI }).catch(e => ({ failed: e.message.split('\n')[0] }));

      ok('the real library draws the code', out.drew === true && out.src === 'data:image/png;base64,', JSON.stringify(out));
      ok('…as a 180 × 180 image', out.w === 180 && out.h === 180, `${out.w} × ${out.h}`);
      ok('…that has a QR code\'s three corner squares, and not a fourth', JSON.stringify(out.corners) === '[true,true,true,false]', JSON.stringify(out.corners));
      ok('…and is a different image for a different secret', out.differs === true);
      ok('nothing tried to leave the page', left.length === 0, left.join(', '));
    } finally {
      await browser.close();
      server.close();
    }
  }
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
