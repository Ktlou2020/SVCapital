#!/usr/bin/env node
/* "Show on home page" has to actually show it.
 *
 * REPORTED: a Solar product set to show on the home page was not there.
 *
 * The home page does not render product cards from the API — they are
 * static HTML, each carrying a data-product key, and the script only
 * shows or hides what is already in the page. Visibility came from
 * calcKeyMap, which names the product types that existed when it was
 * written:
 *
 *     solar: ['solar_7yr', 'solar_6yr', 'solar_5yr']
 *
 * So a solar product added since could set the toggle and change
 * nothing. No card was bound to its type, and the Solar card listened
 * only to those three. The switch was a control with no effect — the
 * hardest kind of fault to see, because nothing fails and nothing is
 * logged.
 *
 * A family now includes any product type that IS the home key or begins
 * with the key and an underscore, as well as the listed ones. It can
 * only make visible a card some product asked to show, so it cannot
 * reveal an offering nobody opted into — which is the half that matters
 * on a public page.
 *
 * WHAT THIS DOES NOT FIX, and is asserted so it is not mistaken for
 * fixed: a product whose type matches NO card at all still has nowhere
 * to appear. gridfarmer has its own card; a brand new product type would
 * not. The toggle is honest for families that have a card and still
 * silent for one that does not.
 *
 * Run: node scripts/check-homepage-product-visibility.cjs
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

const MAIN  = read('js/main.js');
const INDEX = read('index.html');

/* ── The real definitions, lifted one at a time ───────────────────────
   Not one wide slice. familyTypes used to sit next to the visibility
   loop, so a cut between two landmarks caught exactly it; now it is
   defined up beside homeMap and the same cut swept in calcKeyMap as
   well, declaring it twice and failing to parse. Each piece is taken by
   its own bounds and assembled here, so moving code around the file
   cannot quietly change what is under test. */
function slice(from, to, label) {
  const a = MAIN.indexOf(from);
  const b = a >= 0 ? MAIN.indexOf(to, a + from.length) : -1;
  ok(`the ${label} is findable`, a >= 0 && b > a,
     `${label}: ${a} \u2192 ${b} — a slice that misses reads nothing and passes`);
  return a >= 0 && b > a ? MAIN.slice(a, b + to.length) : '';
}

const DECL  = slice('const _declaredTypes', '|| [];',              'declared-types rule');
const FAM   = slice('const familyTypes = homeKey =>', '\n  };',    'family rule');
const PRIM  = slice('const primaryFor = key =>', '\n  };',         'primary resolver');
const HMAP  = slice('const homeMap = {', '\n  };',                 'homeMap');
const CMAP  = slice('const calcKeyMap = {', '\n  };',              'calcKeyMap');
const VLOOP = slice('const homeVisible = {};', '// Resolve visibility for any key',
                    'visibility loop');
const WARN  = slice('  try {\n    const cardKeys = Array.from', 'err && err.message);\n  }',
                    'orphan warning');

const build = (parts, ret) => prodByType => {
  // eslint-disable-next-line no-new-func
  return new Function('prodByType', `${parts.join('\n')}\n${ret}`)(prodByType);
};

console.log('\na product that asks for the home page gets it');
{
  const visibleFor = build([HMAP, CMAP, DECL, FAM, VLOOP], 'return homeVisible;');
  const T = on => ({ display_on_homepage: on });

  /* THE REPORTED CASE: the product is typed simply `solar`, and the
     Solar card listened only to solar_7yr, solar_6yr and solar_5yr. */
  ok('A PRODUCT TYPED solar SHOWS THE SOLAR CARD',
     visibleFor({ solar: T(true) }).solar === true,
     'this is the report: the toggle was on and the card stayed hidden '
     + 'because no card was bound to that product type');

  ok('and so does a new solar variant',
     visibleFor({ solar_7yr: T(false), solar_8yr: T(true) }).solar === true);
  ok('and one of the original three still does',
     visibleFor({ solar_7yr: T(true) }).solar === true);

  /* THE HALF THAT MATTERS ON A PUBLIC PAGE. A rule that widens what is
     shown must not show something nobody asked for. */
  ok('BUT A FAMILY WITH NOTHING SWITCHED ON STAYS HIDDEN',
     visibleFor({ solar: T(false), solar_8yr: T(false) }).solar === false,
     'widening the match must not reveal a product nobody opted into');
  ok('and an empty product list hides everything',
     visibleFor({}).solar === false && visibleFor({}).cattle === false);

  /* smme is in the short family and no name match would find it, which
     is why the declared list is kept alongside. */
  ok('a declared type no name match would find still counts',
     visibleFor({ smme: T(true) }).short === true,
     'dropping the declared lists for name matching alone would lose smme');
  ok('and the plain key matches its own product',
     visibleFor({ cattle: T(true) }).cattle === true);

  /* THE BOUNDARY IS THE UNDERSCORE. A rule that widened to any type
     merely STARTING with the key would put `shortcut_x` in the
     short-term family and `solarium` in solar — switching on a card for
     a product that has nothing to do with it, on a public page. */
  ok('BUT A BARE PREFIX IS NOT A FAMILY MEMBER',
     visibleFor({ shortcut_x: T(true) }).short === false,
     'short + "cut_x" is not short_term; only the key plus an '
     + 'underscore, or the key itself, belongs to the family');
  ok('  nor is a longer word that merely begins the same way',
     visibleFor({ solarium: T(true) }).solar === false);
}

/* ── The colour and copy the card wears ───────────────────────────── */
console.log('\nand the card wears the colour and copy of a product that exists');
{
  /* Lifted and run, like the rule above. `primary` names one type, and a
     family whose primary is not in the API — because the product was
     replaced by one typed differently — left the card with the page's
     hand-written defaults and none of the admin's colour. Visibility
     alone would have put the card back saying the wrong thing. */
  const body = [HMAP, DECL, FAM, PRIM].join('\n');
  const run = (prodByType, key) =>
    build([HMAP, DECL, FAM, PRIM], 'return primaryFor;')(prodByType)(key);

  ok('A PRODUCT TYPED simply solar SPEAKS FOR THE SOLAR CARD',
     run({ solar: { color: '#65ed00' } }, 'solar') === 'solar',
     'otherwise the card shows with the page\u2019s default copy and none '
     + 'of the admin\u2019s colour');
  ok('and the declared primary still wins where it exists',
     run({ solar_7yr: {}, solar: {} }, 'solar') === 'solar_7yr',
     'nothing may move for a family whose primary is still there');
  ok('and a family with no product at all falls back to the declared name',
     run({}, 'solar') === 'solar_7yr', 'rather than undefined');

  /* THE DEAD-END THIS NEARLY SHIPPED WITH. _declaredTypes first reached
     for calcKeyMap, which is a `const` declared further down the file —
     so it ran in that variable's temporal dead zone, where even `typeof`
     throws instead of answering "undefined", and the whole home page
     would have failed on load. */
  ok('AND IT DOES NOT REACH FOR calcKeyMap, WHICH IS DECLARED LATER',
     !/calcKeyMap/.test(body),
     'reading a const before its declaration throws, even through typeof, '
     + 'and this runs on every home page load');
  ok('  reading the families from homeMap instead',
     /homeMap\[k\] && homeMap\[k\]\.types/.test(body), body.slice(0, 160));
}

/* ── A switch with nowhere to act says so ─────────────────────────── */
console.log('\nand a product with no card at all is named in the console');
{
  /* The cards are hand-written markup; this script only shows and
     hides them. A product whose type belongs to no card can set the
     toggle and nothing happens anywhere — no error, no log, and the
     setting reads as applied. That is how the Solar product came to be
     reported as missing. Matching by family fixed the case where a card
     existed under other names; it cannot invent a card that is not
     there, so the least this can do is say which product and why. */
  const warnFor = (products, cardKeys) => {
    const warnings = [];
    const doc = { querySelectorAll: () => cardKeys.map(k => ({ dataset: { product: k } })) };
    const con = { warn: (...a) => warnings.push(a.join(' ')) };
    const prodByType = {};
    products.forEach(x => { prodByType[x.product_type] = x; });
    // eslint-disable-next-line no-new-func
    new Function('products', 'prodByType', 'document', 'console',
      [HMAP, CMAP, DECL, FAM, VLOOP, WARN].join('\n'))(products, prodByType, doc, con);
    return warnings;
  };
  const CARDS = ['cattle', 'solar', 'short', 'gridfarmer', 'eif_ijara'];
  const P = (t, on, label) => ({ product_type: t, display_on_homepage: on, label });

  ok('A PRODUCT WITH NO CARD IS WARNED ABOUT',
     warnFor([P('biogas', true, 'Biogas')], CARDS).length === 1,
     'the switch does nothing and nothing says so, which is the whole '
     + 'reported failure');
  const msg = warnFor([P('biogas', true, 'Biogas')], CARDS)[0] || '';
  ok('  naming the product and its type', /Biogas \(biogas\)/.test(msg), msg);
  ok('  saying the setting does nothing', /the setting does nothing/.test(msg), msg);
  ok('  and what would have to change', /static markup/.test(msg)
     && /existing family/.test(msg), msg);

  /* A WARNING THAT CRIES WOLF IS TURNED OFF. Every product that does
     have somewhere to go must stay silent, or the one that matters is
     lost among them. */
  for (const [label, type] of [['one with a card', 'solar'],
                               ['one with its own card', 'gridfarmer'],
                               ['a declared family member', 'smme'],
                               ['a name match', 'solar_8yr']]) {
    ok(`  and ${label} is not warned about`,
       warnFor([P(type, true, type)], CARDS).length === 0, type);
  }
  ok('  nor is one that is switched off',
     warnFor([P('biogas', false, 'Biogas')], CARDS).length === 0,
     'it is not asking to be on the home page');

  ok('AND THE CHECK ITSELF CANNOT BREAK THE PAGE',
     /catch \(err\) \{/.test(WARN) && /could not check product placement/.test(WARN),
     'a diagnostic must never be the thing that breaks the page it is '
     + 'diagnosing');
}

/* ── The same rule where the same list was copied ─────────────── */
console.log('\nand the track record counts the same family the cards do');
{
  /* The declared list was written out a THIRD time further down the
     file, for the track-record band under the products. Fixing the
     cards and leaving this one meant a product typed simply `solar`
     showed its card, wore its colour, and had no track record at all:
     the band looked for solar_7yr/6yr/5yr in the API response and found
     none of them. Same rule, derived from what the API actually
     returned rather than from a list typed years ago. */
  const a = MAIN.indexOf('const _famDeclared = {');
  const b = a >= 0 ? MAIN.indexOf('\n  });', MAIN.indexOf('const fam = {};', a)) : -1;
  ok('the track-record family rule is findable', a >= 0 && b > a, `${a} → ${b}`);
  const SRC = a >= 0 && b > a ? MAIN.slice(a, b + 6) : '';

  const famFor = data => {
    // eslint-disable-next-line no-new-func
    return new Function('data', `${SRC}\nreturn fam;`)(data);
  };

  ok('A PRODUCT TYPED solar IS IN THE SOLAR FAMILY HERE TOO',
     famFor({ solar: {} }).solar.includes('solar'),
     'otherwise the card is on the page with no track record beneath it');
  ok('and a new variant is as well',
     famFor({ solar_8yr: {} }).solar.includes('solar_8yr'));
  ok('and the declared ones are still counted',
     ['solar_7yr', 'solar_6yr', 'solar_5yr']
       .every(t => famFor({}).solar.includes(t)),
     'the retired pools still have a track record worth showing');
  ok('and smme, which no name match would find',
     famFor({}).short.includes('smme'), famFor({}).short.join(', '));

  /* IT MUST NOT REACH ACROSS FAMILIES, and the boundary is the
     UNDERSCORE, not the prefix: `shortcut_x` begins with the letters of
     `short` and is a different product. Probing it against `solar`
     proves nothing, because it does not begin with those letters
     either — the probe has to name the family it could wrongly land in. */
  ok('BUT A FAMILY DOES NOT SWALLOW A NEIGHBOUR',
     !famFor({ shortcut_x: {} }).short.includes('shortcut_x'),
     JSON.stringify(famFor({ shortcut_x: {} }).short));
  ok('  nor one whose name merely starts the same way',
     !famFor({ solarium: {} }).solar.includes('solarium'),
     JSON.stringify(famFor({ solarium: {} }).solar));
  ok('  and a declared member is not dragged into another family',
     !famFor({ solar_8yr: {} }).short.includes('solar_8yr'),
     JSON.stringify(famFor({ solar_8yr: {} }).short));
  ok('and nothing is listed twice',
     famFor({ solar: {}, solar_7yr: {} }).solar.length
       === new Set(famFor({ solar: {}, solar_7yr: {} }).solar).size,
     'a duplicated type double-counts the pools it paid out');
}

/* ── And the part that is still a gap ─────────────────────────────── */
console.log('\nand a product with no card of its own still has nowhere to go');
{
  const cards = [...INDEX.matchAll(/data-product="([^"]+)"/g)].map(m => m[1]);
  ok('the home page has static product cards', cards.length >= 5, cards.join(', '));
  ok('and solar is one of them', cards.includes('solar'), cards.join(', '));

  /* NOT A FIX, A STATEMENT OF WHAT IS LEFT. The cards are hand-written
     HTML with their own copy, figures and calculators; the script only
     shows and hides them. A product type belonging to no family and no
     card can switch the toggle on and still appear nowhere, and nothing
     tells whoever switched it. Written down here so the next person
     reads it as a known limit rather than a second bug. */
  ok('the page still renders cards from markup, not from the API',
     /document\.querySelectorAll\('\.product-card\[data-product\]'\)/.test(MAIN)
     && !/createElement\('div'\)[\s\S]{0,200}product-card/.test(MAIN),
     'if this ever changes, the family rule above stops being the thing '
     + 'that decides what is on the home page');
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
