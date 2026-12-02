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

/* ── The rule, lifted out and run ─────────────────────────────────── */
console.log('\na product that asks for the home page gets it');
{
  const at = MAIN.indexOf('const familyTypes = homeKey =>');
  ok('the family rule is in main.js', at > 0,
     'the assertions below would be testing a reimplementation of nothing');

  /* Lifted from the file rather than retyped: a copy here would pass
     while the page did something else. */
  const mapAt = MAIN.indexOf('const calcKeyMap = {');
  const mapSrc = MAIN.slice(mapAt, MAIN.indexOf('};', mapAt) + 2);
  /* SLICED TO THE COMMENT THAT FOLLOWS, not to the next '};'.
     `const homeVisible = {};` ends in '};' itself, so an index-of cut
     stopped there and left the loop that FILLS homeVisible outside the
     slice — every assertion then read an empty object and failed
     against code that was fine. */
  const famEnd = MAIN.indexOf('// Resolve visibility for any key', at);
  const famSrc = MAIN.slice(at, famEnd);
  ok('and so is calcKeyMap', mapAt > 0 && /solar:/.test(mapSrc), mapSrc.slice(0, 80));
  ok('and the slice holds the loop that fills homeVisible',
     famEnd > at && /homeVisible\[homeKey\] = familyTypes/.test(famSrc),
     'a slice that stops short leaves every assertion below reading an '
     + 'empty object: ' + famSrc.slice(-120));

  const visibleFor = prodByType => {
    const sandbox = { prodByType };
    // eslint-disable-next-line no-new-func
    const fn = new Function('prodByType', `${mapSrc}\n${famSrc}\nreturn homeVisible;`);
    return fn(sandbox.prodByType);
  };
  const T = on => ({ display_on_homepage: on });

  /* THE REPORTED CASE: a solar product that is not one of the three. */
  ok('A NEW SOLAR TYPE SHOWS THE SOLAR CARD',
     visibleFor({ solar_7yr: T(false), solar_8yr: T(true) }).solar === true,
     'this is the report: the toggle was on and the card stayed hidden '
     + 'because no card was bound to that product type');

  ok('and one of the original three still does',
     visibleFor({ solar_7yr: T(true) }).solar === true);

  /* THE HALF THAT MATTERS ON A PUBLIC PAGE. A rule that widens what is
     shown must not show something nobody asked for. */
  ok('BUT A FAMILY WITH NOTHING SWITCHED ON STAYS HIDDEN',
     visibleFor({ solar_7yr: T(false), solar_8yr: T(false) }).solar === false,
     'widening the match must not reveal a product nobody opted into');
  ok('and an empty product list hides everything',
     visibleFor({}).solar === false && visibleFor({}).cattle === false);

  /* smme is in the short family and no prefix would ever find it, which
     is why the listed types are kept alongside the name match. */
  ok('a listed type no prefix would find still counts',
     visibleFor({ smme: T(true) }).short === true,
     'dropping calcKeyMap for prefixes alone would lose smme');
  ok('and the plain key matches its own product',
     visibleFor({ cattle: T(true) }).cattle === true);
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
