#!/usr/bin/env node
/* The home page card says what the products section says.
 *
 * REPORTED: "The information for the solar card needs to be from the
 * products section e.g the term should be 8 years (96 months) only with
 * no other terms shown", and "use the target return of 15%".
 *
 * The cards are hand-written markup. The script behind them had grown
 * to read some fields off the product record and leave others as typed,
 * and the solar card was the one where every leftover showed at once:
 *
 *   Term        "5-7 yrs", and solar was EXPLICITLY EXCEPTED from the
 *               term update, because one card once stood for
 *               solar_7yr/6yr/5yr. One product replaced the three, so
 *               the exception stopped protecting a range and started
 *               hiding the only term there is.
 *   Tier row    "5 Years 6.41% / 6 Years 15.53% / 7 Years 21.40%" -
 *               three rows quoting pools that have closed, for
 *               products that are no longer sold.
 *   Avg. Return 12.00%, which was benchmark_rate: the HURDLE above
 *               which the 80/20 performance split applies. Not a
 *               return, not a target, and labelled an average on a
 *               product with no matured pool anywhere behind it.
 *   Partner     typed into the markup.
 *
 * THREE DIFFERENT NUMBERS WERE BEING USED UNDER ONE LABEL, and that is
 * the half of this worth keeping straight:
 *
 *   achieved   avg_actual_rate, over pools that have ENDED. A real
 *              average, and the only thing "Avg. Return" can sit above.
 *   target     the open pool's annual_rate - what a pool you can invest
 *              in today aims to return. Now carried to the page as
 *              open_target_rate, which /api/products did not expose at
 *              all, which is why the hurdle was standing in for it.
 *   hurdle     benchmark_rate. Where the 80/20 split starts.
 *
 * So: the achieved average wherever there is one, otherwise the target
 * with the label corrected to say so. A card that calls a target an
 * average is claiming investors were paid it.
 *
 * Run: node scripts/check-homepage-card-from-product.cjs
 */
'use strict';

const fs   = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');

let pass = 0, fail = 0;
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}${detail ? `\n      ${detail}` : ''}`); }
};

const MAIN     = read('js/main.js');
const INDEX    = read('index.html');
const PRODAPI  = read('server/routes/products.js');

/* ── The real code, lifted one definition at a time ───────────────────
   Each piece by its own bounds rather than one wide cut between two
   landmarks: a wide cut has twice swept in a neighbour that moved and
   declared it a second time, and a slice that silently reads nothing
   passes everything. */
function slice(from, to, label) {
  const a = MAIN.indexOf(from);
  const b = a >= 0 ? MAIN.indexOf(to, a + from.length) : -1;
  ok(`the ${label} is findable`, a >= 0 && b > a, `${label}: ${a} → ${b}`);
  return a >= 0 && b > a ? MAIN.slice(a, b + to.length) : '';
}

const MAPS = slice('const avgByType = {}, annualByType = {}, prodByType = {};',
                   'annualByType[p.product_type] = y;\n  });', 'rate maps');
const DECL = slice('const _declaredTypes', '|| [];',            'declared-types rule');
const FAM  = slice('const familyTypes = homeKey =>', '\n  };',  'family rule');
const PRIM = slice('const primaryFor = key =>', '\n  };',        'primary resolver');
const HMAP = slice('const homeMap = {', '\n  };',                'homeMap');
const FMTR = slice('const fmtR = n', "toLocaleString('en-ZA');", 'rand formatter');
const SEL  = slice('const forHome = (key, src) => {',
                   '? `${m} Months` : null;\n  };',              'selectors and term formats');
const LOOP = slice('Object.keys(homeMap).forEach(key => {',
                   '\n  });', 'card/modal loop');

/* ── A DOM small enough to read, big enough for the selectors used ─── */
function El(spec, attrs) {
  const [head, ...rest] = spec.split('|');
  const parts = head.trim().split(/\s+/);
  const el = {
    tag: parts[0].startsWith('.') ? 'div' : parts[0],
    classes: new Set(parts.filter(x => x.startsWith('.')).map(x => x.slice(1))),
    dataset: {}, style: {}, attrs: Object.assign({}, attrs), children: [], parent: null,
    hidden: false, onclick: undefined,
    textContent: rest.join('|'),
    setAttribute(k, v) { this.attrs[k] = v; },
    removeAttribute(k) { delete this.attrs[k]; },
    append(...kids) { kids.forEach(k => { k.parent = this; this.children.push(k); }); return this; },
    _all() { return this.children.reduce((a, c) => a.concat([c], c._all()), []); },
    _is(sel) {
      const m = /^([a-z]*)((?:\.[\w-]+)*)(?:\[data-product="([^"]+)"\])?$/.exec(sel);
      if (!m) throw new Error('selector not supported by this shim: ' + sel);
      if (m[1] && m[1] !== this.tag) return false;
      for (const c of (m[2].match(/\.[\w-]+/g) || [])) if (!this.classes.has(c.slice(1))) return false;
      if (m[3] && this.dataset.product !== m[3]) return false;
      return true;
    },
    querySelector(sel) { return this._all().find(e => e._is(sel)) || null; },
    querySelectorAll(sel) { return this._all().filter(e => e._is(sel)); },
    closest(sel) { let n = this.parent; while (n) { if (n._is(sel)) return n; n = n.parent; } return null; },
  };
  return el;
}

/* The solar card as index.html writes it, so what the script leaves
   alone is what a visitor with no API would see. */
const statBlock = (label, value, unit) => {
  const st = El('.stat').append(El(`span .stat__label|${label}`), El(`span .stat__value${
    /return|share/i.test(label) ? ' .stat__value--gold' : ''}|${value}`));
  if (unit) st.append(El(`span .stat__unit|${unit}`));
  return st;
};
function solarCard() {
  const card = El('article .product-card .product-card--solar');
  card.dataset.product = 'solar';
  card.append(
    El('div .product-card__bg'), El('div .product-card__icon'),
    El('h3 .product-card__title|Solar Investment'),
    El('div .product-card__stats').append(
      statBlock('Avg. Return', '21.40%', 'p.a. (7yr)'),
      statBlock('Min. Invest', 'R10,000'),
      statBlock('Term', '5–7 yrs')),
    El('div .product-card__tiers').append(
      El('div .tier').append(El('span .tier__label|5 Years'), El('span .tier__return|6.41% p.a.')),
      El('div .tier').append(El('span .tier__label|7 Years'), El('span .tier__return|21.40% p.a.'))),
    El('button .product-card__partner', { onclick: "_showPartnerModal('The Solar Experts')" }).append(
      El('span .pcp-label|Partner'), El('span .pcp-name|The Solar Experts'), El('i .fa-solid')));
  return card;
}
function termCard(key, termText) {
  const card = El('article .product-card');
  card.dataset.product = key;
  card.append(El('div .product-card__stats').append(
    statBlock('Avg. Return', '0.00%', 'p.a.'),
    statBlock('Min. Invest', 'R500'),
    statBlock('Term', termText)));
  return card;
}

const MODAL_SEED = () => ({
  solar: { stats: [{ label: 'Avg. Return', val: '21.40% p.a.' },
                   { label: 'Minimum', val: 'R10,000' },
                   { label: 'Terms', val: '5 / 6 / 7 yrs' }] },
  cattle: { stats: [{ label: 'Avg. Return', val: '14.83% p.a.' },
                    { label: 'Minimum', val: 'R500' },
                    { label: 'Term', val: '12 Months' }] },
});

/* Runs the page's own card/modal pass over a products array and hands
   back the cards and the modal copy as it left them. */
function render(products, cards, profiles) {
  const byKey = {};
  cards.forEach(c => { byKey[c.dataset.product] = c; });
  const root = El('div').append(...cards);
  const document = {
    querySelector: sel => root.querySelector(sel),
    querySelectorAll: sel => root.querySelectorAll(sel),
  };
  const MODAL_DATA = MODAL_SEED();
  const PRODUCTS = { solar: { rate: 0.214 }, cattle: { rate: 0.1483 } };
  const PARTNER_PROFILES = profiles || { 'The Solar Experts': { tagline: 't', profile: 'p' } };
  const opened = [];
  // eslint-disable-next-line no-new-func
  new Function('products', 'document', 'MODAL_DATA', 'PRODUCTS',
               'PARTNER_PROFILES', '_showPartnerModal',
    [MAPS, DECL, FAM, PRIM, HMAP, FMTR, SEL, LOOP].join('\n'))(
    products, document, MODAL_DATA, PRODUCTS, PARTNER_PROFILES, n => opened.push(n));
  const txt = (key, labelRe, what) => {
    const card = byKey[key];
    const st = [...card.querySelectorAll('.stat')].find(
      s => labelRe.test((s.querySelector('.stat__label') || {}).textContent || ''));
    if (!st) return null;
    const el = st.querySelector(what === 'label' ? '.stat__label'
             : what === 'unit' ? '.stat__unit' : '.stat__value');
    return el ? String(el.textContent).trim() : null;
  };
  return { cards: byKey, MODAL_DATA, PRODUCTS, opened, txt };
}

/* The product as the admin console now holds it: one product typed
   plainly `solar`, 96 months, a 15% target on the pool it is raising,
   and a 12% hurdle that is not a return. */
const SOLAR = (over = {}) => Object.assign({
  product_type: 'solar', label: 'Solar Investment', display_on_homepage: true,
  term_months: 96, min_investment: 25000, partner_name: 'The Solar Experts',
  benchmark_rate: '0.1200', open_target_rate: '0.1500',
  matured_pool_count: 0, avg_actual_rate: null, avg_annual_rate: null,
}, over);

console.log('\nthe reported card: one solar product, 96 months, 15% target');
{
  const r = render([SOLAR()], [solarCard()]);

  ok('THE TERM READS 8 yrs, FROM term_months',
     r.txt('solar', /term/i) === '8 yrs',
     `got ${JSON.stringify(r.txt('solar', /term/i))} — the card said "5–7 yrs" `
     + 'and solar was excepted from the term update by name');

  ok('AND NO OTHER TERM IS SHOWN BESIDE IT',
     r.cards.solar.querySelector('.product-card__tiers').hidden === true
     && r.cards.solar.querySelector('.product-card__tiers').style.display === 'none',
     'the 5/6/7-year tier rows quote pools that closed, for products '
     + 'that are no longer sold');

  ok('THE FIGURE IS THE 15% TARGET',
     r.txt('solar', /return/i) === '15.00%',
     `got ${JSON.stringify(r.txt('solar', /return/i))}`);
  ok('  not the 12% hurdle the 80/20 split is measured from',
     r.txt('solar', /return/i) !== '12.00%',
     'benchmark_rate is where the performance fee starts, not a return');
  ok('  and not the 21.40% typed into the page',
     r.txt('solar', /return/i) !== '21.40%',
     'that was a retired product’s achieved rate');

  ok('AND IT IS NOT CALLED AN AVERAGE',
     r.txt('solar', /return/i, 'label') === 'Target Return',
     `got ${JSON.stringify(r.txt('solar', /return/i, 'label'))} — there is no `
     + 'matured pool, so "Avg. Return" claims investors were paid this');
  ok('  and the unit stops naming a term no product has',
     r.txt('solar', /return/i, 'unit') === 'p.a.',
     `got ${JSON.stringify(r.txt('solar', /return/i, 'unit'))} — was "p.a. (7yr)"`);

  /* Digits only. The page formats rands with toLocaleString('en-ZA'),
     which groups with a space, while the static markup was typed with
     commas — so the separator depends on the runtime's locale data and
     on whether the API answered at all. Asserting on it tests ICU
     rather than the card; WHICH number arrives is the point. */
  const digits = v => String(v == null ? '' : v).replace(/\D+/g, '');
  ok('the minimum comes from the product',
     digits(r.txt('solar', /min/i)) === '25000',
     `got ${JSON.stringify(r.txt('solar', /min/i))} — the card said R10,000`);
  ok('and so does the partner',
     r.cards.solar.querySelector('.pcp-name').textContent === 'The Solar Experts');
  ok('and the title',
     r.cards.solar.querySelector('.product-card__title').textContent === 'Solar Investment');
}

console.log('\nand an achieved average still beats a target, never the other way');
{
  /* THE HALF THAT MATTERS. A target is what a pool aims at. Showing it
     where a real average exists would replace what investors were paid
     with what somebody hopes for. */
  const r = render([SOLAR({ matured_pool_count: 2, avg_actual_rate: '0.1875',
                            avg_annual_rate: '0.0234' })], [solarCard()]);
  ok('THE ACHIEVED AVERAGE WINS',
     r.txt('solar', /return/i) === '18.75%',
     `got ${JSON.stringify(r.txt('solar', /return/i))} — the target must not `
     + 'displace what pools actually paid');
  ok('  and the label stays "Avg. Return", because it is one',
     r.txt('solar', /return/i, 'label') === 'Avg. Return',
     r.txt('solar', /return/i, 'label'));
  ok('  and the calculator takes the ANNUALISED figure, not the period one',
     r.PRODUCTS.solar.rate === 0.0234,
     'the calculator multiplies by the term in years; a seven-year '
     + 'period rate fed in comes out seven times the truth');
}

console.log('\nand where there is no open pool, the hurdle shows but is not an average');
{
  const r = render([SOLAR({ open_target_rate: null })], [solarCard()]);
  ok('the hurdle stands in rather than leaving the card blank',
     r.txt('solar', /return/i) === '12.00%', r.txt('solar', /return/i));
  ok('BUT IT IS STILL NOT CALLED AN AVERAGE',
     r.txt('solar', /return/i, 'label') === 'Target Return',
     'it is the least wrong figure available, not a return anybody got');
}

console.log('\nand a product carrying no figures leaves the markup alone');
{
  /* What keeps the page readable when the API is unreachable or the
     product is half filled in: never overwrite with nothing. */
  const r = render([SOLAR({ open_target_rate: null, benchmark_rate: null,
                            term_months: null, min_investment: null,
                            partner_name: null })], [solarCard()]);
  ok('the figure is the one in the page',
     r.txt('solar', /return/i) === '21.40%', r.txt('solar', /return/i));
  ok('  and its label is untouched',
     r.txt('solar', /return/i, 'label') === 'Avg. Return',
     'relabelling a figure the API did not supply describes it wrongly');
  ok('  the term is the one in the page',
     r.txt('solar', /term/i) === '5–7 yrs', r.txt('solar', /term/i));
  ok('  and the minimum too',
     r.txt('solar', /min/i) === 'R10,000', r.txt('solar', /min/i));
}

console.log('\nand a family that really has several products keeps its tiers');
{
  const r = render([SOLAR({ product_type: 'solar_7yr', term_months: 84 }),
                    SOLAR({ product_type: 'solar_5yr', term_months: 60,
                            open_target_rate: '0.0900' })], [solarCard()]);
  ok('THE TIER ROW SURVIVES WHERE THERE IS SOMETHING TO COMPARE',
     r.cards.solar.querySelector('.product-card__tiers').hidden === false,
     'hiding it unconditionally would delete the comparison it exists for');
  ok('  and the headline shows the family’s best target',
     r.txt('solar', /return/i) === '15.00%', r.txt('solar', /return/i));
}

console.log('\nand a hurdle never joins the average of what pools are aiming at');
{
  /* THE TWO NUMBERS MUST NOT BE MIXED. solar_7yr is raising a pool at
     15%; solar_5yr has no open pool and a 30% hurdle, which is where
     ITS performance split would start if it were ever sold again. One
     map for each with a fallback between them, rather than coalescing
     per product, is what stops a retired product's hurdle becoming the
     headline of a card. */
  const r = render([SOLAR({ product_type: 'solar_7yr', term_months: 84,
                            open_target_rate: '0.1500', benchmark_rate: '0.1200' }),
                    SOLAR({ product_type: 'solar_5yr', term_months: 60,
                            open_target_rate: null, benchmark_rate: '0.3000' })],
                   [solarCard()]);
  ok('THE HEADLINE IS THE BEST TARGET ON OFFER, NOT THE BIGGEST HURDLE',
     r.txt('solar', /return/i) === '15.00%',
     `got ${JSON.stringify(r.txt('solar', /return/i))} — 30% is where a `
     + 'performance fee would start on a product with nothing open');

  /* And the fallback still works where the family has no open pool at
     all: then there is nothing but hurdles, and one is better than a
     blank card. */
  const r2 = render([SOLAR({ product_type: 'solar_7yr', open_target_rate: null,
                             benchmark_rate: '0.1200' }),
                     SOLAR({ product_type: 'solar_5yr', open_target_rate: null,
                             benchmark_rate: '0.3000' })], [solarCard()]);
  ok('  and with nothing open at all the hurdles are what is left',
     r2.txt('solar', /return/i) === '30.00%', r2.txt('solar', /return/i));
}

console.log('\nand the term reads the way a person would say it');
{
  const T = (months, cardText) => render(
    [{ product_type: 'cattle', display_on_homepage: true, term_months: months,
       matured_pool_count: 0, benchmark_rate: '0.1' }],
    [termCard('cattle', cardText)]).txt('cattle', /term/i);

  ok('96 months is 8 yrs',  T(96, 'x') === '8 yrs',  T(96, 'x'));
  ok('60 months is 5 yrs',  T(60, 'x') === '5 yrs',  T(60, 'x'));
  /* NOT "1 yrs", and not "0.42 yrs". Below two years, or not a whole
     number of them, months are the honest unit. */
  ok('12 months stays 12 mo, not "1 yrs"', T(12, 'x') === '12 mo', T(12, 'x'));
  ok('5 months stays 5 mo',  T(5, 'x')  === '5 mo',  T(5, 'x'));
  ok('18 months stays 18 mo, not "1.5 yrs"', T(18, 'x') === '18 mo', T(18, 'x'));
  ok('and a term of nothing changes nothing',
     T(0, 'keep me') === 'keep me' && T(null, 'keep me') === 'keep me');
}

console.log('\nand the modal one click away does not contradict the card');
{
  const r = render([SOLAR()], [solarCard()]);
  const st = re => r.MODAL_DATA.solar.stats.find(s => re.test(s.label));
  ok('THE MODAL SHOWS THE SAME TARGET AS THE CARD',
     st(/return/i).val === '15.00% p.a.',
     `got ${JSON.stringify(st(/return/i).val)} — it offered 21.40% beside a `
     + 'card the console had moved to 15%');
  ok('  under the same corrected name',
     st(/return/i).label === 'Target Return', st(/return/i).label);
  ok('  and the term spells out both readings',
     st(/term/i).val === '8 Years (96 Months)', st(/term/i).val);
  ok('  with the plural dropped for a single product',
     st(/term/i).label === 'Term',
     '"Terms" was for the three solar products this one replaced');

  /* And it does NOT invent a target over a real average. */
  const r2 = render([SOLAR({ matured_pool_count: 1, avg_actual_rate: '0.1875',
                             avg_annual_rate: '0.0234' })], [solarCard()]);
  const st2 = r2.MODAL_DATA.solar.stats.find(s => /return/i.test(s.label));
  ok('AND AN ACHIEVED AVERAGE STILL WINS IN THE MODAL TOO',
     st2.val === '18.75% p.a.' && st2.label === 'Avg. Return',
     `${st2.label}: ${st2.val}`);
}

console.log('\nand a family with more than one product keeps "Terms" plural');
{
  const r = render([SOLAR({ product_type: 'solar_7yr', term_months: 84 }),
                    SOLAR({ product_type: 'solar_5yr', term_months: 60 })],
                   [solarCard()]);
  const st = r.MODAL_DATA.solar.stats.find(s => /term/i.test(s.label));
  ok('the label is left as "Terms"', st.label === 'Terms', st.label);
}

console.log('\nand the partner button opens the partner it names');
{
  /* The handler looks the profile up BY THE NAME PASSED TO IT, and the
     name was typed into the markup. Rewriting the label alone would
     leave the button opening the previous partner’s profile. */
  const r = render([SOLAR({ partner_name: 'Sunhive Energy' })], [solarCard()],
                   { 'Sunhive Energy': { tagline: 't', profile: 'p' },
                     'The Solar Experts': { tagline: 't', profile: 'p' } });
  const btn = r.cards.solar.querySelector('.product-card__partner');
  ok('the name on the button is the product’s',
     r.cards.solar.querySelector('.pcp-name').textContent === 'Sunhive Energy');
  ok('AND THE CLICK OPENS THAT PARTNER, NOT THE ONE IN THE MARKUP',
     (btn.onclick && (btn.onclick(), r.opened[0])) === 'Sunhive Energy',
     `opened ${JSON.stringify(r.opened)}`);
  ok('  and the markup’s own handler is gone, not left underneath',
     btn.attrs.onclick === undefined);

  /* A name with no profile opens nothing at all. A button that looks
     clickable and does nothing is worse than no button. */
  const r2 = render([SOLAR({ partner_name: 'Nobody Ltd' })], [solarCard()],
                    { 'The Solar Experts': { tagline: 't', profile: 'p' } });
  const btn2 = r2.cards.solar.querySelector('.product-card__partner');
  ok('A PARTNER WITH NO PROFILE DOES NOT LEAVE A DEAD BUTTON',
     !btn2.onclick && btn2.querySelector('i').style.display === 'none',
     'the info icon promises a profile that is not there');
  ok('  though the name is still shown',
     r2.cards.solar.querySelector('.pcp-name').textContent === 'Nobody Ltd');

  /* Unchanged partner: nothing is touched, so the page's own handler
     keeps working with no JS needed. */
  const r3 = render([SOLAR()], [solarCard()]);
  const btn3 = r3.cards.solar.querySelector('.product-card__partner');
  ok('and an unchanged partner is left exactly as the page wrote it',
     btn3.onclick === undefined && btn3.querySelector('i').style.display === undefined,
     'rebinding a name that did not change is churn that can only break it');
}

console.log('\nand the target reaches the page at all, which it could not before');
{
  /* THE ACTUAL BLOCKER. The 15% lives on investment_pools.annual_rate.
     /api/products exposed averages over MATURED pools, the next closing
     date and a count of open ones - and no open pool's rate. There was
     no figure for the card to show, which is why the hurdle was
     standing in for one. */
  /* \b, because /AS\\s+open_target_rate/ also matches
     open_target_rate_unused and every other rename of it — a probe
     that passes on the renamed column tests nothing. */
  ok('/api/products EXPOSES THE OPEN POOL’S TARGET',
     /AS\s+open_target_rate\b/.test(PRODAPI),
     'without it the page has no target to show and falls back to the hurdle');
  ok('  under the name the page reads',
     /\bopen_target_rate\b/.test(MAIN),
     'the two halves have to agree on the field name, or the card reads '
     + 'undefined and silently falls back to the hurdle');

  const sub = /\(SELECT MAX\(ip\d\.annual_rate\)[\s\S]{0,400}?AS open_target_rate\b/.exec(PRODAPI);
  ok('  reading annual_rate, the pool’s own target',
     !!sub, 'must be the pool’s rate, not the product’s benchmark');
  const body = sub ? sub[0] : '';
  ok('  only from pools somebody can still invest in',
     /status IN \('open','filling','active'\)/.test(body),
     'a closed pool’s target is not on offer: ' + body.slice(0, 120));
  ok('  and never from the hurdle',
     !/benchmark/.test(body), body.slice(0, 160));
  ok('  ignoring pools with no rate set rather than averaging a zero in',
     /COALESCE\(ip\d\.annual_rate, 0\) > 0/.test(body), body.slice(0, 200));
}

console.log('\nand the page is still the markup it was, only with the figures filled');
{
  ok('the solar card is still in index.html',
     /data-product="solar"/.test(INDEX));
  ok('and still carries the tier row the script may hide',
     /class="product-card__tiers"/.test(INDEX),
     'hiding it in JS rather than deleting it keeps the comparison for '
     + 'a family that gets several products again');

  /* THE EXCEPTION THAT CAUSED THIS, named so it is not reintroduced.
     Solar was skipped by name in two places - the card term and the
     modal term - and that is what hid the only term the product has. */
  ok('AND SOLAR IS NO LONGER EXCEPTED FROM THE TERM BY NAME',
     !/key !== 'solar'/.test(MAIN),
     'the exception was for three products that no longer exist');

  /* The family rule decides what the card shows AND what it counts.
     Selecting over the declared list meant the product typed `solar`
     was in no family and its figures were averaged over an empty set. */
  ok('and the figures are selected over the real family, not the declared list',
     /familyTypes\(key\)\.map\(t => src\[t\]\)/.test(MAIN),
     'homeMap[key].types names the three retired types');
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
