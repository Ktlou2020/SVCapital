#!/usr/bin/env node
/* What a client taps in the app does something.
 *
 * The app carries its OWN copy of the portal page (mobile/src/index.html) and
 * of the portal script (mobile/src/js/portal.js), and shares everything else
 * with the web — js/portal-core.js above all. So the shared code runs against
 * a page it was not written beside, and the app's copy calls into code it was
 * not written beside. Found on 17 December 2026 by driving the bundle on a
 * phone-sized screen before a store release:
 *
 *  - tapping "Hub" on a child's account or "Details" on a business did
 *    nothing: openSaDetail wrote to #saDetailTitle, which only the web page
 *    has, and threw before drawing anything;
 *  - when that was fixed, the business sheet was drawn with no background,
 *    its text over the page behind it;
 *  - tapping an investment on the home screen did nothing: the card called
 *    viewInvestmentDetail, which is the ADMIN console's function;
 *  - Analytics showed "Loading…" for ever and Export CSV did nothing, on the
 *    web as well: two lines still used names (startVal, endVal) that a
 *    change on 11 November had renamed. Live in production for five weeks;
 *  - the app's marketplace still headed a pool's figure "benchmark" and read
 *    the product's benchmark before the pool's own target, which the web had
 *    stopped doing on 1 December.
 *
 * WHAT THIS HOLDS, for the app bundle as built and for the web portal:
 *
 *  - every inline handler (onclick=, onchange=, …) names a function that
 *    exists in the scripts that page loads;
 *  - every element the shared code looks up and uses WITHOUT a null test
 *    exists in both pages, or is created by a script;
 *  - the Analytics timeline and its CSV really run, on real investments;
 *  - the specific five above.
 *
 * Run: node scripts/check-app-bundle-wiring.cjs
 */
'use strict';

const fs   = require('fs');
const path = require('path');
const vm   = require('vm');

const ROOT = path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

let pass = 0, fail = 0;
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}${detail ? `\n      ${detail}` : ''}`); }
};

/* ── Which scripts each page runs ───────────────────────────────────── */
const SURFACES = {
  'the app':        { page: 'mobile/www/index.html', scripts: fs.readdirSync(path.join(ROOT, 'mobile/www/js')).filter(f => f.endsWith('.js')).map(f => 'mobile/www/js/' + f) },
  'the web portal': { page: 'portal/index.html',     scripts: [...fs.readdirSync(path.join(ROOT, 'js')).filter(f => f.endsWith('.js')).map(f => 'js/' + f), 'portal/js/portal.js'] },
};

function definedNames(src) {
  const out = new Set();
  for (const re of [
    /(?:^|[\s;{}])(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/g,
    /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/g,
    /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?function/g,
    /window\.([A-Za-z_$][\w$]*)\s*=/g,
  ]) for (const m of src.matchAll(re)) out.add(m[1]);
  return out;
}
function handlerCalls(src) {
  const out = new Set();
  const re = /on(?:click|change|input|submit|keyup|keydown|blur|focus)\s*=\s*\\?["']\s*(?:return\s+|event\.[a-zA-Z]+\(\);?\s*|if\s*\([^)]*\)\s*)?([A-Za-z_$][\w$]*)\s*\(/g;
  for (const m of src.matchAll(re)) out.add(m[1]);
  return out;
}
/* Not functions of ours: language words, and objects whose methods are called. */
const NOT_OURS = new Set(['if', 'return', 'event', 'this', 'alert', 'confirm', 'navigator', 'window', 'document', 'setTimeout',
  'history', 'location', 'Modal', 'Toast', 'Utils', 'API', 'SVC', 'JSON', 'Number', 'parseFloat', 'parseInt', 'String',
  'open', 'close', 'print', 'void', 'Math', 'Object', 'Array', 'Date', 'encodeURIComponent', 'typeof', 'function',
  'for', 'while', 'switch', 'new', 'try']);

/* A dialog in the app's page that nothing opens. Its three buttons call
   functions that were never written. Listed rather than ignored: the day
   something opens it, these have to exist, and this list is where that is
   noticed. Remove an entry by writing the function or deleting the markup. */
const DEAD_IN_APP = new Map([
  ['saveWalletTransfer',   'saTransferModal'],
  ['setSaTransferAmount',  'saTransferModal'],
  ['updateSaTransferHint', 'saTransferModal'],
]);

console.log('\nevery tap handler names a function that exists');
for (const [name, s] of Object.entries(SURFACES)) {
  const page = read(s.page);
  const all  = page + '\n' + s.scripts.map(read).join('\n');
  const defined = definedNames(all);
  const called  = [...handlerCalls(all)].filter(f => !NOT_OURS.has(f));
  ok(`${name}: the handlers were found`, called.length > 150, `${called.length}`);
  const missing = called.filter(f => !defined.has(f));
  const unexpected = missing.filter(f => !(name === 'the app' && DEAD_IN_APP.has(f)));
  ok(`${name}: none calls a function that is not there`, unexpected.length === 0,
     unexpected.join(', ') + ' — tapping the control throws "is not defined" and nothing else happens');
  if (name === 'the app') {
    const opens = [...new Set(DEAD_IN_APP.values())].filter(id => new RegExp(`Modal\\.open\\(\\s*['"]${id}['"]`).test(all));
    ok('the app: the dialog whose buttons are unwritten is still opened by nothing', opens.length === 0,
       opens.join(', ') + ' is now opened — write its functions');
    const stale = [...DEAD_IN_APP.keys()].filter(f => defined.has(f) || !missing.includes(f));
    ok('the app: and that list is not carrying anything it no longer needs to', stale.length === 0, stale.join(', '));
  } else {
    ok(`${name}: with no exceptions at all`, missing.length === 0, missing.join(', '));
  }
}

console.log('\nthe shared code does not write to an element one of the pages lacks');
{
  const core = read('js/portal-core.js');
  const scriptIds = src => new Set([
    ...[...src.matchAll(/id=\\?["']([A-Za-z0-9_-]+)\\?["']/g)].map(m => m[1]),
    ...[...src.matchAll(/\.id\s*=\s*['"]([A-Za-z0-9_-]+)['"]/g)].map(m => m[1]),
    ...[...src.matchAll(/setAttribute\(\s*['"]id['"]\s*,\s*['"]([A-Za-z0-9_-]+)['"]/g)].map(m => m[1]),
    /* The group screens build their form fields through a helper that takes
       the id as its first argument. */
    ...[...src.matchAll(/_svField\(\s*['"]([A-Za-z0-9_-]+)['"]/g)].map(m => m[1]),
  ]);
  const unguarded = [];
  for (const m of core.matchAll(/getElementById\('([A-Za-z0-9_-]+)'\)\./g)) {
    unguarded.push({ id: m[1], line: core.slice(0, m.index).split('\n').length });
  }
  ok('the unguarded lookups were found', unguarded.length > 80, String(unguarded.length));
  for (const [name, s] of Object.entries(SURFACES)) {
    const page = read(s.page);
    const have = new Set([...page.matchAll(/id="([A-Za-z0-9_-]+)"/g)].map(m => m[1]));
    const made = scriptIds(s.scripts.map(read).join('\n') + page);
    const gone = unguarded.filter(u => !have.has(u.id) && !made.has(u.id));
    const uniq = [...new Map(gone.map(g => [g.id, g])).values()];
    ok(`${name}: every element used without a null test is on the page or made by a script`, uniq.length === 0,
       uniq.map(g => `#${g.id} (portal-core.js:${g.line})`).join(', ') + ' — the lookup returns null and the next dot throws');
  }
  ok('openSaDetail tests for the title bar the app does not have',
     /const _saTitle = document\.getElementById\('saDetailTitle'\);\s*if \(_saTitle\) _saTitle\.textContent = sa\.name;/.test(core));
  ok('the app really has no such title bar — which is why', !/id="saDetailTitle"/.test(read('mobile/src/index.html')) && /id="saDetailTitle"/.test(read('portal/index.html')));
}

console.log('\na business or trust account\'s sheet has a surface in the app');
{
  const core = read('js/portal-core.js');
  const css  = read('mobile/src/css/mobile-app.css');
  ok('the shared code wraps that detail so it can be given one',
     /innerHTML = `<div class="sa-normal-detail">\$\{_saNormalDetail\(sa, meta\)\}<\/div>`;/.test(core));
  ok('the app\'s sheet is transparent, for the Minor Hub', /\.sa-detail-sheet \{[^}]*background: transparent !important;/.test(css));
  const rule = (css.match(/\.sa-detail-scroll > \.sa-normal-detail \{([^}]*)\}/) || [])[1] || '';
  ok('and the wrapper paints its own background', /background: #fff !important;/.test(rule), rule);
  ok('with room for the text, which the banner is let out of', /padding: 0 16px 28px !important;/.test(rule)
     && /\.sa-detail-scroll > \.sa-normal-detail > \.sa-detail-banner \{\s*margin: 0 -16px !important;/.test(css));
  ok('in dark mode too', /body\.dark-mode \.sa-detail-scroll > \.sa-normal-detail \{\s*background: #303030 !important;/.test(css));
  ok('the built bundle carries the rule', read('mobile/www/css/mobile-app.css').includes('.sa-detail-scroll > .sa-normal-detail {'));
}

console.log('\nAnalytics draws its timeline and writes its CSV');
{
  const core = read('js/portal-core.js');
  ok('the names a November change renamed are gone', !/\bstartVal\b|\bendVal\b/.test(core),
     (core.match(/.*\b(startVal|endVal)\b.*/g) || []).slice(0, 2).join(' | '));

  /* Run the real functions. portal-core.js declares functions only, so it
     can be loaded whole into a bare context with stand-ins for the page. */
  const els = {};
  const el = id => (els[id] = els[id] || { id, innerHTML: '', textContent: '', style: {}, classList: { add() {}, remove() {}, toggle() {} },
    setAttribute() {}, appendChild() {}, querySelector: () => null, querySelectorAll: () => [], addEventListener() {} });
  let csv = null;
  const start = new Date(Date.UTC(2026, 6, 30)), end = new Date(Date.UTC(2026, 11, 26));
  const ctx = {
    console: { log() {}, warn() {}, error() {} }, setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {},
    document: { getElementById: el, querySelector: () => null, querySelectorAll: () => [], addEventListener() {}, body: el('body'),
                createElement: () => ({ click() {}, setAttribute() {}, style: {}, remove() {} }) },
    navigator: { userAgent: 'check' }, localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} }, location: { href: '', search: '', pathname: '/portal/' },
    URL: { createObjectURL: () => 'blob:x', revokeObjectURL() {} },
    Blob: function (parts) { csv = parts.join(''); },
    Utils: { pct: v => (Number(v) * 100).toFixed(2) + '%', rand: v => 'R ' + v, date: v => String(v) },
    Toast: { success() {}, error() {}, info() {} }, SVC: { track() {} },
    _esc: s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),
    PORTAL: { investments: [{ id: 'INV-1', pool_id: 'P1', amount: 5000, status: 'active', start_date: start.toISOString(), end_date: end.toISOString(), annual_rate: 0.1392 },
                            { id: 'INV-2', pool_id: 'P2', amount: 10000, status: 'active', start_date: start.toISOString(), end_date: end.toISOString(), pool_actual_rate: 0.171 }],
              pools: [{ id: 'P1', name: 'SMME Batch', annual_rate: 0.1392, status: 'open' }, { id: 'P2', name: 'Solar Pool', annual_rate: 0.214, status: 'open' }],
              transactions: [], investor: { id: 'X' } },
  };
  ctx.window = ctx; ctx.globalThis = ctx;
  let loaded = null;
  try { vm.runInNewContext(core, ctx, { filename: 'portal-core.js' }); } catch (e) { loaded = e; }
  ok('portal-core.js loads on its own — it declares functions and nothing else', loaded === null, loaded && loaded.message);
  ok('and has the two functions', typeof ctx._renderAnalyticsTimeline === 'function' && typeof ctx.exportAnalyticsCSV === 'function');

  let threw = null;
  try { ctx._renderAnalyticsTimeline(); } catch (e) { threw = e; }
  ok('the timeline draws without an error', threw === null, threw && threw.message);
  const body = (els.analyticsTimelineBody || {}).innerHTML || '';
  ok('one card per investment', (body.match(/class="atl-card"/g) || []).length === 2, body.slice(0, 200));
  ok('naming the pool', /SMME Batch/.test(body) && /Solar Pool/.test(body));
  ok('with the investment\'s own start and end, as dates', /30 Jul 2026/.test(body) && /26 Dec 2026/.test(body), body.replace(/\s+/g, ' ').slice(0, 400));
  ok('a target under the word Target, an achieved return under Achieved', /Target Return<\/span><span[^>]*>13\.92%/.test(body) && /Return Achieved<\/span><span[^>]*>17\.10%/.test(body));

  threw = null;
  try { ctx.exportAnalyticsCSV(); } catch (e) { threw = e; }
  ok('the CSV is written without an error', threw === null && typeof csv === 'string' && csv.length > 40, (threw && threw.message) || String(csv));
  const lines = String(csv || '').trim().split(/\r?\n/);
  ok('a heading and a row per investment', lines.length === 3 && /Pool/.test(lines[0]) && /Start/.test(lines[0]) && /End/.test(lines[0]), lines.join(' || '));
  ok('each row carries real dates where the start and end go', lines.slice(1).every(l => (l.match(/2026/g) || []).length >= 2) && !/undefined|Invalid Date/.test(csv), lines.slice(1).join(' || '));
}

console.log('\nthe app\'s marketplace says what the web\'s says');
{
  const web = read('portal/js/portal.js'), app = read('mobile/src/js/portal.js');
  const fn = (src, name) => { const m = src.match(new RegExp(`\\nfunction ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n\\}\\n`)); return m ? m[0].replace(/\s+/g, ' ').trim() : null; };
  ok('the web has the rule for the headline figure', !!fn(web, '_mpcHeadlineRate'));
  ok('the app has the same rule, word for word', fn(app, '_mpcHeadlineRate') !== null && fn(app, '_mpcHeadlineRate') === fn(web, '_mpcHeadlineRate'));
  ok('and uses it for the figure on the product page', /mpc2-metric__val"[^>]*>\$\{_mpcHeadlineRate\(product, open, avg\)\}<\/div>/.test(app));
  ok('no figure in the app is headed "benchmark"', !/mpc2-metric__lbl">benchmark</.test(app) && !/\} benchmark<\/span>/.test(app),
     (app.match(/.*(?:__lbl">benchmark<|\} benchmark<\/span>).*/g) || []).map(l => l.trim().slice(0, 100)).join(' | '));
  ok('a pool\'s rate is headed "target return" in both', />target return</.test(app) && />target return</.test(web)
     && /\$\{Utils\.pct\(pool\.annual_rate\)\} target return<\/span>/.test(app) && /\$\{Utils\.pct\(pool\.annual_rate\)\} target return<\/span>/.test(web));
  ok('the built bundle carries it', read('mobile/www/js/portal.js').includes('function _mpcHeadlineRate(product, open, avg)') && !/__lbl">benchmark</.test(read('mobile/www/js/portal.js')));
}

console.log('\nan investment on the app\'s home screen goes somewhere when tapped');
{
  const app = read('mobile/src/js/portal.js');
  const card = (app.match(/<div class="ov-inv-card" onclick="([^"]*)"/) || [])[1] || '';
  ok('the card was found', card.length > 5, card);
  ok('it opens the maturity screen — the card says "tap to choose", and that is where the choice is', /^navigate\('maturity'/.test(card), card);
  ok('the admin console\'s function is not called from anywhere in the app',
     !/viewInvestmentDetail\s*\(/.test(SURFACES['the app'].scripts.map(read).join('\n') + read('mobile/www/index.html')));
  ok('the maturity screen exists in the app', /id="view-maturity"/.test(read('mobile/src/index.html')));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
