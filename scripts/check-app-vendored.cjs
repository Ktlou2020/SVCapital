#!/usr/bin/env node
/* The app draws from what is on the phone.
 *
 * Its pages were written as web pages, so <head> carried six tags pointing
 * at CDNs — the chart library, two PDF libraries, a screenshot library, the
 * icon font, and Google Fonts. A WebView has to fetch each of those, or
 * give up on it, before it paints. Everything the app owns was already on
 * the phone; on a poor connection it sat on a blank screen waiting for the
 * rest, and with no connection it had no icons and the wrong typeface.
 *
 * The app now carries its own copies (mobile/src/vendor/, listed with their
 * hashes in VENDORED.json) and mobile/scripts/vendored.js points each tag at
 * them as the bundle is built.
 *
 * WHAT THIS HOLDS:
 *
 *  - every carried file is byte-for-byte the one recorded, so a library
 *    edited by hand, or swapped, fails here;
 *  - no page in the built app fetches a script, stylesheet or font from any
 *    server but the two that cannot be carried (Paystack's card form, and
 *    analytics, which is async and waited for by nothing);
 *  - the build REFUSES a CDN address it does not know, so the next library
 *    added the web way is a decision rather than a tag that waits on the
 *    network at launch;
 *  - every font family and weight a page used to ask Google for is in the
 *    app's own stylesheet, and every file either stylesheet names is there;
 *  - and, in a real browser with every other server unreachable: the
 *    libraries are the real ones, the fonts and icons load, and nothing
 *    tried to leave.
 *
 * Run: node scripts/check-app-vendored.cjs
 */
'use strict';

const fs     = require('fs');
const path   = require('path');
const http   = require('http');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const has  = f => fs.existsSync(path.join(ROOT, f));

let pass = 0, fail = 0;
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}${detail ? `\n      ${detail}` : ''}`); }
};

const V = require(path.join(ROOT, 'mobile/scripts/vendored.js'));
const MANIFEST = JSON.parse(read('mobile/src/vendor/VENDORED.json'));
const PAGES = ['index.html', 'login.html', 'signup.html', 'reset-password.html'];
const WWW = 'mobile/www';
/* The one server the app exists to talk to. */
const API_HOST = new URL((read('mobile/scripts/build.js').match(/const API_BASE = process\.env\.SVC_API_URL \|\| '([^']+)'/) || [])[1]).host;
const NEEDED = [...Object.keys(V.STILL_REMOTE), API_HOST];

(async () => {

console.log('each carried file is the one that was recorded');
{
  ok('the manifest lists files', Array.isArray(MANIFEST.files) && MANIFEST.files.length >= 40, `${(MANIFEST.files || []).length} listed`);
  const wrong = [];
  for (const f of MANIFEST.files) {
    if (!has(f.file)) { wrong.push(`${f.file}: missing`); continue; }
    const buf = fs.readFileSync(path.join(ROOT, f.file));
    const sha = crypto.createHash('sha256').update(buf).digest('hex');
    if (sha !== f.sha256) wrong.push(`${f.file}: contents differ from ${f.package}@${f.version}`);
    if (buf.length !== f.bytes) wrong.push(`${f.file}: ${buf.length} bytes, recorded ${f.bytes}`);
  }
  ok('every hash and size matches', wrong.length === 0, wrong.slice(0, 6).join('\n      '));
  ok('every entry names its package, version and the file inside it',
     MANIFEST.files.filter(f => !/fonts\/fonts\.css$/.test(f.file)).every(f => f.package && /^\d+\.\d+\.\d+/.test(f.version || '') && f.from),
     'fonts.css is the one file written here rather than copied; it is held by its hash');

  /* A file in a vendor folder that the manifest does not know is a library
     nobody can trace. */
  const listed = new Set(MANIFEST.files.map(f => f.file));
  const stray = [];
  const walk = d => { for (const e of fs.readdirSync(path.join(ROOT, d), { withFileTypes: true })) {
    const p = d + '/' + e.name;
    if (e.isDirectory()) walk(p); else if (!listed.has(p)) stray.push(p); } };
  for (const d of ['mobile/src/vendor/chartjs', 'mobile/src/vendor/html2canvas', 'mobile/src/vendor/jspdf',
                   'mobile/src/vendor/fontawesome', 'mobile/src/vendor/fonts', 'js/vendor']) walk(d);
  ok('nothing sits in those folders unrecorded', stray.filter(p => !/fonts\/fonts\.css$/.test(p) || !listed.has(p)).length === 0, stray.slice(0, 6).join(', '));

  const versions = Object.fromEntries(MANIFEST.files.map(f => [f.package, f.version]));
  /* The versions the pages asked the CDN for. The app must not quietly run a
     different chart or PDF library from the web. */
  ok('Chart.js 4.4.0, as the web loads', versions['chart.js'] === '4.4.0', versions['chart.js']);
  ok('jsPDF 2.5.1 and autotable 3.8.2, as the web loads', versions['jspdf'] === '2.5.1' && versions['jspdf-autotable'] === '3.8.2');
  ok('html2canvas 1.4.1, as the web loads', versions['html2canvas'] === '1.4.1');
  ok('Font Awesome 6.5.0, as the web loads', versions['@fortawesome/fontawesome-free'] === '6.5.0');
}

console.log('\nthe build points every page at them');
{
  for (const p of PAGES) {
    const html = read(`${WWW}/${p}`);
    const fetched = V.fetched(html).map(f => new URL(f.url).host);
    const outside = fetched.filter(h => !Object.keys(V.STILL_REMOTE).includes(h));
    ok(`${p}: fetches nothing it could carry`, outside.length === 0, outside.join(', '));
    ok(`${p}: no CDN or Google Fonts address left anywhere in it`,
       !/cdn\.jsdelivr\.net|cdnjs\.cloudflare\.com|fonts\.googleapis\.com|fonts\.gstatic\.com|unpkg\.com/.test(html),
       (html.match(/[^\n]*(?:cdn\.jsdelivr\.net|cdnjs\.cloudflare\.com|fonts\.g)[^\n]*/) || [''])[0].trim().slice(0, 140));
    ok(`${p}: loads the app's fonts and icons`, html.includes(`href="${V.FONTS_CSS}"`) && html.includes('href="/vendor/fontawesome/css/all.min.css"'));
    ok(`${p}: asks for the font stylesheet once`, html.split(`href="${V.FONTS_CSS}"`).length === 2);
    /* Every local address a tag names is a file in the bundle. */
    const local = [...html.matchAll(/<(?:script|link)\b[^>]*?\b(?:src|href)="(\/vendor\/[^"?]+|\.\.\/js\/vendor\/[^"?]+)/g)].map(m => m[1]);
    const missing = local.filter(u => !has(u.startsWith('/') ? WWW + u : WWW + '/js/vendor/' + u.split('/js/vendor/')[1]));
    ok(`${p}: every one of them is in the bundle`, local.length >= 2 && missing.length === 0, missing.join(', '));
  }
  const portal = read(`${WWW}/index.html`);
  for (const local of Object.values(V.LOCAL).filter(u => u.endsWith('.js'))) {
    ok(`the portal loads ${local}`, portal.includes(`src="${local}"`));
  }
  ok('the source pages still name the CDN, so the web is untouched',
     /cdn\.jsdelivr\.net\/npm\/chart\.js@4\.4\.0/.test(read('mobile/src/index.html')) && /fonts\.googleapis\.com/.test(read('signup.html')));
  ok('the build runs the rewrite on every page it copies',
     /require\('\.\/vendored'\)/.test(read('mobile/scripts/build.js')) && /localise\(html, htmlFile\)/.test(read('mobile/scripts/build.js')));
}

console.log('\nthe build refuses what it does not know');
{
  const page = body => `<html><head>${body}</head><body></body></html>`;
  const threw = fn => { try { fn(); return null; } catch (e) { return e; } };

  const e1 = threw(() => V.localise(page('<script src="https://cdn.jsdelivr.net/npm/some-new-lib@1.0.0/dist/x.min.js"></script>'), 'x.html'));
  ok('an unknown CDN script stops the build', !!e1 && /some-new-lib/.test(e1.message), e1 ? '' : 'it built');
  ok('…and says what to do about it', !!e1 && /mobile\/src\/vendor/.test(e1.message) && /STILL_REMOTE/.test(e1.message));
  const e2 = threw(() => V.localise(page('<link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/x/1.0/x.css">'), 'x.html'));
  ok('an unknown CDN stylesheet stops the build', !!e2);
  const e3 = threw(() => V.localise(page('<script src="https://cdn.jsdelivr.net/npm/chart.js@4.5.0/dist/chart.umd.min.js"></script>'), 'x.html'));
  ok('a known library at a version the app does not carry stops the build', !!e3, 'the app would have loaded 4.4.0 under a 4.5.0 tag');
  const e4 = threw(() => V.localise(page('<link rel="preload" as="font" href="https://fonts.gstatic.com/s/x.woff2" crossorigin>'), 'x.html'));
  ok('a preloaded outside font stops the build', !!e4);

  const fine = threw(() => V.localise(page(
      '<link rel="canonical" href="https://platform.svcapital.co.za/signup" />'
    + '<meta property="og:image" content="https://platform.svcapital.co.za/assets/og.png" />'
    + '<script src="https://js.paystack.co/v2/inline.js"></script>'
    + '<script async src="https://www.googletagmanager.com/gtag/js?id=G-X"></script>'
    + '<a href="https://www.svcapital.co.za/terms.html">Terms</a>'), 'x.html'));
  ok('Paystack, analytics, a canonical link and an ordinary link do not', fine === null, fine && fine.message);

  const out = V.localise(page(
      '<link rel="preconnect" href="https://fonts.googleapis.com" />\n'
    + '<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />\n'
    + '<link href="https://fonts.googleapis.com/css2?family=Poppins:wght@400;700&display=swap" rel="stylesheet" />\n'
    + '<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400&display=swap" rel="stylesheet" />\n'
    + '<script src="https://cdn.jsdelivr.net/npm/chart.js@4.4.0/dist/chart.umd.min.js"></script>'), 'x.html');
  ok('Google Fonts becomes the app\'s stylesheet, once', out.split(V.FONTS_CSS).length === 2 && !/googleapis|gstatic/.test(out), out);
  ok('the preconnect hints go with it', !/preconnect/.test(out));
  ok('a known library becomes its local copy', out.includes('src="/vendor/chartjs/chart.umd.js"'));
  ok('a page with nothing remote comes back unchanged', V.localise(page('<script src="js/api.js"></script>'), 'x.html') === page('<script src="js/api.js"></script>'));
  ok('each host still remote says why', Object.values(V.STILL_REMOTE).every(r => typeof r === 'string' && r.length > 20));
}

console.log('\nthe fonts the pages asked Google for are the fonts the app has');
{
  const css = read('mobile/src/vendor/fonts/fonts.css');
  const faces = [...css.matchAll(/@font-face\s*{([^}]*)}/g)].map(m => ({
    family: (m[1].match(/font-family:\s*['"]?([^;'"]+)/) || [])[1],
    weight: (m[1].match(/font-weight:\s*(\d+)/) || [])[1],
    style:  (m[1].match(/font-style:\s*(\w+)/) || [])[1],
    urls:   [...m[1].matchAll(/url\(([^)]+)\)/g)].map(u => u[1].replace(/['"]/g, '')),
    range:  /unicode-range/.test(m[1]),
  }));
  ok('the stylesheet declares its faces', faces.length >= 30, `${faces.length} @font-face blocks`);
  const key = f => `${f.family}|${f.weight}|${f.style}`;
  const have = new Set(faces.map(key));

  /* What each source page asks for. */
  const wanted = new Map();
  for (const src of ['mobile/src/index.html', 'mobile/src/login.html', 'mobile/src/reset-password.html', 'signup.html']) {
    for (const m of read(src).matchAll(/fonts\.googleapis\.com\/css2\?([^"]+)"/g)) {
      for (const fam of m[1].replace(/&amp;/g, '&').split('&').filter(p => p.startsWith('family='))) {
        const [name, axes] = decodeURIComponent(fam.slice(7)).replace(/\+/g, ' ').split(':');
        const tuples = [];
        if (!axes) tuples.push(['400', 'normal']);
        else {
          const [axisNames, vals] = axes.split('@');
          const names = axisNames.split(',');
          for (const v of vals.split(';')) {
            const parts = v.split(',');
            const ital = names.includes('ital') ? parts[names.indexOf('ital')] : '0';
            const wght = names.includes('wght') ? parts[names.indexOf('wght')] : '400';
            tuples.push([wght, ital === '1' ? 'italic' : 'normal']);
          }
        }
        for (const [w, s] of tuples) wanted.set(`${name}|${w}|${s}`, src);
      }
    }
  }
  ok('the pages ask for fonts at all', wanted.size >= 10, `${wanted.size} family/weight pairs`);
  const lacking = [...wanted].filter(([k]) => !have.has(k)).map(([k, src]) => `${k.replace(/\|/g, ' ')} (${src})`);
  ok('every family, weight and style asked for is carried', lacking.length === 0, lacking.join('; '));

  const gone = faces.flatMap(f => f.urls).filter(u => !has(path.posix.join('mobile/src/vendor/fonts', u)));
  ok('every font file the stylesheet names is there', gone.length === 0, gone.slice(0, 5).join(', '));
  ok('each face says which characters it covers, so only the Latin file loads', faces.every(f => f.range));
  ok('text shows in a fallback while a face loads', (css.match(/@font-face\s*{[^}]*font-display:\s*swap/g) || []).length === faces.length);
  ok('the stylesheet names no other server', !/https?:\/\//.test(css));

  const fa = read('mobile/src/vendor/fontawesome/css/all.min.css');
  const woff2 = [...fa.matchAll(/url\(([^)]+\.woff2)\)/g)].map(m => m[1].replace(/['"]/g, ''));
  const faGone = [...new Set(woff2)].filter(u => !has(path.posix.join('mobile/src/vendor/fontawesome/css', u)));
  ok('every icon font the icon stylesheet names first is there', woff2.length >= 3 && faGone.length === 0, faGone.join(', '));
}

console.log('\nin a browser with every other server unreachable');
{
  const CHROME = require('./lib/chromium.cjs').findChromium();
  let chromium = null;
  try { ({ chromium } = require('playwright')); } catch (_) {}
  if (!CHROME || !chromium) {
    console.log('\n  SKIP  no headless Chromium — the libraries were not run');
    ok('a browser was available to run the libraries in', false, 'this half proves the files are the real libraries; without it the hashes are all that stand');
  } else {
    const TYPES = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml' };
    const server = http.createServer((req, res) => {
      const rel = decodeURIComponent(req.url.split('?')[0]);
      const file = path.join(ROOT, WWW, path.normalize(rel));
      if (!file.startsWith(path.join(ROOT, WWW)) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
      fs.createReadStream(file).pipe(res);
    });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}`;
    const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
    try {
      for (const p of ['index.html', 'login.html']) {
        const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
        const left = [], missing = [], errors = [];
        await ctx.route('**/*', route => {
          const url = route.request().url();
          if (url.startsWith(base)) return route.continue();
          left.push(new URL(url).host);
          return route.abort();
        });
        const page = await ctx.newPage();
        page.on('response', r => { if (r.url().startsWith(base) && r.status() >= 400 && /\/vendor\//.test(r.url())) missing.push(r.url().replace(base, '')); });
        page.on('pageerror', e => { if (/Chart|jspdf|jsPDF|html2canvas|QRCode/.test(e.message)) errors.push(e.message); });
        /* The portal sends a visitor with no session to sign-in; give it one
           to hold it on the page. The API is unreachable here, like every
           other server, which is the condition being tested. */
        await page.addInitScript(() => { try {
          /* Shaped like a session token, signed by nobody: the page reads
             its expiry before it asks the server anything. */
          const b64 = o => btoa(JSON.stringify(o)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
          localStorage.setItem('svc_token', [b64({ alg: 'HS256', typ: 'JWT' }), b64({ id: 'u', role: 'investor', exp: 4102444800 }), 'unsigned'].join('.'));
          localStorage.setItem('svc_user', JSON.stringify({ id: 'u', role: 'investor', investor_id: 'SVC-CHECK', email: 'check@example.test' }));
        } catch (_) {} });
        await page.goto(`${base}/${p}`, { waitUntil: 'domcontentloaded' }).catch(() => {});
        const probe = await page.evaluate(async () => {
          const r = {};
          await new Promise(x => (document.readyState === 'complete' ? x() : addEventListener('load', x)));
          r.chart = typeof Chart === 'function' ? Chart.version : null;
          r.jspdf = !!(window.jspdf && typeof window.jspdf.jsPDF === 'function');
          if (r.jspdf) { const d = new window.jspdf.jsPDF(); r.autotable = typeof d.autoTable === 'function';
            d.text('SV Capital', 10, 10); if (r.autotable) d.autoTable({ head: [['a', 'b']], body: [['1', '2']] });
            const bytes = new Uint8Array(d.output('arraybuffer')); r.pdf = String.fromCharCode(...bytes.slice(0, 5)); r.pdfBytes = bytes.length; }
          r.html2canvas = typeof html2canvas === 'function';
          if (typeof Chart === 'function') { const c = document.createElement('canvas'); c.width = 200; c.height = 100; document.body.appendChild(c);
            const ch = new Chart(c, { type: 'line', data: { labels: ['a', 'b'], datasets: [{ data: [1, 2] }] }, options: { animation: false, responsive: false } });
            r.chartDrew = ch.getDatasetMeta(0).data.length; ch.destroy(); c.remove(); }
          const load = async (font, text) => { try { const f = await document.fonts.load(font, text || 'A'); return f.length ? f[0].status : 'none'; } catch (e) { return 'threw'; } };
          r.poppins = await load('600 16px Poppins');
          r.inter   = await load('400 16px Inter');
          r.icons   = await load('900 16px "Font Awesome 6 Free"', '\uf007');
          return r;
        }).catch(e => ({ failed: e.message.split('\n')[0] }));

        if (p === 'index.html') ok('the portal page stayed open to be looked at', /index\.html/.test(page.url()), page.url().replace(base, ''));
        const outside = [...new Set(left)].filter(h => !NEEDED.includes(h));
        ok(`${p}: nothing tried to reach a server the app does not need`, outside.length === 0, outside.join(', '));
        ok(`${p}: no carried file was missing`, missing.length === 0, missing.join(', '));
        ok(`${p}: no library threw while loading`, errors.length === 0, errors.join(' | '));
        ok(`${p}: Poppins loaded from the app`, probe.poppins === 'loaded', JSON.stringify(probe));
        ok(`${p}: the icon font loaded from the app`, probe.icons === 'loaded', String(probe.icons));
        if (p === 'index.html') {
          ok('Inter loaded from the app', probe.inter === 'loaded', String(probe.inter));
          ok('Chart.js is the real 4.4.0', probe.chart === '4.4.0', String(probe.chart));
          ok('…and draws a chart', probe.chartDrew === 2, String(probe.chartDrew));
          ok('jsPDF is real and writes a PDF', probe.jspdf && probe.pdf === '%PDF-' && probe.pdfBytes > 1000, `${probe.pdf} ${probe.pdfBytes}`);
          ok('…with tables', probe.autotable === true);
          ok('html2canvas is there', probe.html2canvas === true);
        }
        await ctx.close();
      }
    } finally {
      await browser.close();
      server.close();
    }
  }
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
