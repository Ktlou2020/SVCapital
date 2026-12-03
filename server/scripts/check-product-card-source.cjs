#!/usr/bin/env node
/* A product card says what the admin console holds, not what somebody typed.
 *
 * Every figure on the landing page's product cards was written into
 * index.html by hand. The "View Details" modal behind each one has read the
 * product record for a long time — label, description, minimum, term — so a
 * product edited in the console changed its detail view and left the card in
 * front of it saying something else. The EIF cards were still offering a
 * R500 minimum months after all three products moved to R100 000, and
 * nothing on the page was wrong enough for anyone to notice.
 *
 * Two halves, and the second is why this is a check and not a commit message:
 *
 *   · the card takes label, description, minimum, term and — where there is
 *     no achieved average to prefer — the target rate, from the product;
 *   · a product the API does not carry leaves the markup ALONE. An absent
 *     field must not blank a card. That is what keeps the page readable when
 *     the API is unreachable, and it is the half a careless rewrite breaks.
 *
 * The updater is lifted out of main.js and run against a stand-in DOM, so
 * this tests the code that ships rather than a description of it.
 *
 * Run: node server/scripts/check-product-card-source.cjs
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

/* ── A DOM just big enough for the block under test ─────────────── */
function El(tag, cls, text) {
  return {
    tag, cls: cls || '', textContent: text || '', style: {}, children: [],
    parent: null, hidden: false, attrs: {},
    setAttribute(k, v) { this.attrs[k] = v; },
    removeAttribute(k) { delete this.attrs[k]; },
    /* The block reaches UPWARDS from the gold figure to relabel the tile
       around it, so a shim with no parent links cannot run it. */
    closest(sel) {
      const want = sel.replace(/^\./, '');
      let n = this.parent;
      while (n) { if (n.cls.split(/\s+/).includes(want)) return n; n = n.parent; }
      return null;
    },
    querySelector(sel) { return this.find(sel)[0] || null; },
    querySelectorAll(sel) { return this.find(sel); },
    find(sel) {
      const want = sel.replace(/^\./, '');
      const out = [];
      for (const c of this.children) {
        if (c.cls.split(/\s+/).includes(want)) out.push(c);
        out.push(...c.find(sel));
      }
      return out;
    },
    add(c) { c.parent = this; this.children.push(c); return c; },
  };
}

function makeCard({ title, desc, rate, min, term, rateLabel = 'Target Share' }) {
  const card = El('article', 'product-card');
  card.add(El('h3', 'product-card__title', title));
  card.add(El('p', 'product-card__desc', desc));
  const stats = card.add(El('div', 'product-card__stats'));
  const mk = (label, value, gold) => {
    const st = stats.add(El('div', 'stat'));
    st.add(El('span', 'stat__label', label));
    st.add(El('span', 'stat__value' + (gold ? ' stat__value--gold' : ''), value));
  };
  mk(rateLabel, rate, true); mk('Min. Invest', min); mk('Term', term);
  return card;
}

/* ── The code that ships, lifted ──────────────────────────────────
   The block alone is not enough any more: it reads the term through a
   formatter and the headline figure through a family-wide selector, and
   stubbing those here would test the stubs. They are lifted from the
   same file and run beside it, so what is under test is still only
   code that ships. */
function lift(file) {
  const src = fs.readFileSync(path.join(ROOT, file), 'utf8');
  const i = src.indexOf('    if (prod) {\n      const card = document.querySelector');
  const j = src.indexOf('    // 2) Apply API color', i);
  if (i === -1 || j === -1) return null;
  const cut = (from, to) => {
    const a = src.indexOf(from);
    const b = a >= 0 ? src.indexOf(to, a + from.length) : -1;
    return a >= 0 && b > a ? src.slice(a, b + to.length) : null;
  };
  const helpers = cut('const forHome = (key, src) => {', '? `${m} Months` : null;\n  };');
  const family  = cut('const _declaredTypes', '|| [];');
  const famFn   = cut('const familyTypes = homeKey =>', '\n  };');
  const hmap    = cut('const homeMap = {', '\n  };');
  if (!helpers || !family || !famFn || !hmap) return null;
  return { block: src.slice(i, j), helpers: [hmap, family, famFn, helpers].join('\n') };
}

function render(lifted, { key = 'eif_murabaha', prod, rate = null, card,
                          products = null }) {
  const rows = products || (prod ? [Object.assign({ product_type: key }, prod)] : []);
  const prodByType = {};
  rows.forEach(r => { prodByType[r.product_type] = r; });
  /* The two rate maps the selectors read, built the way the page builds
     them: a target from a pool somebody can invest in now, the
     product's hurdle only where there is no such pool. */
  const poolTargetByType = {}, benchByType = {}, avgByType = {}, annualByType = {};
  rows.forEach(r => {
    const o = parseFloat(r.open_target_rate);
    if (Number.isFinite(o) && o > 0) poolTargetByType[r.product_type] = o;
    const b = parseFloat(r.benchmark_rate);
    if (Number.isFinite(b) && b > 0) benchByType[r.product_type] = b;
  });
  const opened = [];
  const ctx = {
    document: { querySelector: sel =>
      (new RegExp(`\\[data-product="${key}"\\]`).test(sel) ? card : null) },
    key, prod, rate, parseFloat, console, Number, Array, Object, Set, String, RegExp,
    prodByType, poolTargetByType, benchByType, avgByType, annualByType,
    PARTNER_PROFILES: { 'The Solar Experts': { tagline: 't', profile: 'p' } },
    _showPartnerModal: n => opened.push(n),
    fmtR: n => 'R' + Number(n || 0).toLocaleString('en-ZA'),
  };
  vm.createContext(ctx);
  vm.runInContext(lifted.helpers, ctx);
  vm.runInContext(lifted.block, ctx);
  /* toLocaleString('en-ZA') separates thousands with a NON-BREAKING space,
     which renders identically and compares unequal. Normalised here rather
     than written into the expectation, so the assertion stays readable. */
  const flat = v => String(v == null ? '' : v).replace(/\u00a0/g, ' ');
  const read = re => {
    const st = card.querySelectorAll('.stat')
      .find(s => re.test(s.querySelector('.stat__label').textContent));
    return st ? st.querySelector('.stat__value').textContent : null;
  };
  return {
    title: flat(card.querySelector('.product-card__title').textContent),
    desc:  flat(card.querySelector('.product-card__desc').textContent),
    rate:  flat(read(/share|return/i)), min: flat(read(/min/i)), term: flat(read(/term/i)),
  };
}

/* ONE COPY OF THE LANDING-PAGE SCRIPT, and the reason is below.
   mobile/src/js/main.js was a copy of this file that SHADOWED it, so
   every landing-page fix had to be made twice or silently missed the
   app. It had already missed one: the family rule that lets a product
   typed plainly `solar` reach its card never arrived there. And nothing
   in the bundle loads main.js at all — the app opens straight into the
   portal — so the copy was maintained for no reader. Deleted, which
   hands it back to the shared layer, the remedy CLAUDE.md names. */
for (const file of ['js/main.js']) {
  console.log(`\n${file}`);
  const lifted = lift(file);
  ok('the card updater is there to be run', !!lifted,
     'it is lifted by its opening line — if that moved, this check is testing nothing');
  if (!lifted) continue;

  const STALE = { title: 'Murabaha Trade Finance', desc: 'hand-written copy',
                  rate: '11.50%', min: 'R500', term: '6 mo' };
  const PROD  = { label: 'Murabaha Trade Finance',
                  description: 'SV Capital buys goods a business needs and sells them on at a mark-up.',
                  min_investment: 100000, term_months: 6, benchmark_rate: 0.0925 };

  {
    const out = render(lifted, { prod: PROD, card: makeCard(STALE) });
    ok('the minimum comes from the product record', out.min === 'R100 000', out.min);
    /* NOT the description. It is long-form copy for a detail view — the
       cattle one runs to several hundred words — and on a card it pushed the
       figures below the fold and left the card beside it empty. */
    ok('but NOT the description, which belongs in View Details',
       out.desc === 'hand-written copy', out.desc);
    ok('and the title', out.title === 'Murabaha Trade Finance', out.title);
    ok('the target rate is the product’s when nothing has been achieved yet',
       out.rate === '9.25%', out.rate);
  }

  {
    /* An achieved average is written by the block before this one, so this
       must not overwrite it with the target. */
    const out = render(lifted, { prod: PROD, rate: 0.0932, card: makeCard({ ...STALE, rate: '9.32%' }) });
    ok('an achieved average is left alone', out.rate === '9.32%', out.rate);
  }

  {
    const out = render(lifted, { prod: null, card: makeCard(STALE) });
    ok('a product the API does not carry leaves the card untouched',
       out.min === 'R500' && out.rate === '11.50%', JSON.stringify(out));
  }

  {
    const out = render(lifted, { prod: { label: 'Murabaha Trade Finance' }, card: makeCard(STALE) });
    ok('and a field it does not carry is not blanked',
       out.min === 'R500' && out.term === '6 mo', JSON.stringify(out));
  }

  {
    /* SOLAR USED TO BE EXCEPTED HERE BY NAME, because one card stood for
       solar_7yr, solar_6yr and solar_5yr and said "5 / 6 / 7 yrs" for
       all three. One product replaced the three, so the exception
       stopped protecting a range and started hiding the only term the
       product has — which is what was reported. The term now comes from
       the product like every other card's, and it is the TIER ROW, not
       the term, that is dropped when a family has one product.
       check-homepage-card-from-product.cjs holds that half. */
    const out = render(lifted, { key: 'solar', prod: { ...PROD, term_months: 96 },
                                 card: makeCard({ ...STALE, term: '5 / 6 / 7 yrs' }) });
    ok('solar’s term comes from the product like every other card’s',
       out.term === '8 yrs', out.term);
    ok('  spelled in years, because 96 months is how nobody says it',
       !/mo/.test(out.term), out.term);
  }
}

console.log('\nthe description is in View Details, and nowhere on the card');
{
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  ok('no card carries a description any more',
     !/class="product-card__desc"/.test(html),
     'a card with the product description on it is the layout this was changed to fix');
  for (const file of ['js/main.js']) {
    const src = fs.readFileSync(path.join(ROOT, file), 'utf8');
    ok(`${file}: the detail view takes it from the product record`,
       /if \(prod\.description\) m\.desc\s*=\s*prod\.description;/.test(src),
       'removing it from the card only works if the text still has somewhere to be read');
    ok(`${file}: and the modal actually renders that field`,
       /<p>\$\{data\.desc\}<\/p>/.test(src));
  }
}

console.log('\nand the markup a client reads before the API answers is not a wrong figure');
{
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const setup = fs.readFileSync(path.join(ROOT, 'server', 'db', 'setup.js'), 'utf8');
  const block = (setup.match(/const EIF_PRODUCTS = \[[\s\S]*?\n\];/) || [''])[0];
  const mins = [...block.matchAll(/product_type: '(eif_\w+)'[\s\S]*?min_investment: (\d+)/g)];
  ok('EIF_PRODUCTS still names a minimum for each', mins.length === 3, String(mins.length));
  for (const [, type, min] of mins) {
    const i = html.indexOf(`data-product="${type}"`);
    const card = i === -1 ? '' : html.slice(i, html.indexOf('</article>', i));
    const want = 'R' + Number(min).toLocaleString('en-US');
    ok(`${type}: the card's own minimum matches the product`, card.includes(want),
       `card does not say ${want} — on a slow connection this is the figure that is read`);
  }
}

console.log('\nand the landing-page script has one copy, not two');
{
  /* A file in mobile/src/ shadows the shared one, so a fix made on the
     web never reaches the app. That is what an override is FOR; it is
     also how files quietly fall months behind. This one had, and had no
     reader to fall behind for. Asserted so it cannot drift back in
     without somebody deciding to. */
  ok('mobile/src/ does not shadow the landing-page script',
     !fs.existsSync(path.join(ROOT, 'mobile', 'src', 'js', 'main.js')),
     'an override here means every card fix has to be made twice, and '
     + 'the one that is forgotten fails silently');
  const bundled = path.join(ROOT, 'mobile', 'www');
  if (fs.existsSync(bundled)) {
    const loaders = [];
    for (const f of fs.readdirSync(bundled)) {
      if (!f.endsWith('.html')) continue;
      if (/\bjs\/main\.js/.test(fs.readFileSync(path.join(bundled, f), 'utf8'))) loaders.push(f);
    }
    ok('  and nothing in the app loads it, which is why there is no override',
       loaders.length === 0,
       `loaded by ${loaders.join(', ')} — if the app ever does render the `
       + 'landing page, this script needs a deliberate decision, not a copy');
  }
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
