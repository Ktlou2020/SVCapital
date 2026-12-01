#!/usr/bin/env node
/* The rule: a benchmark belongs on the POOL, where a client sees it before
 * investing. Nothing shown against money already held may be a projection —
 * only what has actually been posted.
 *
 * What it was: one helper served both meanings, and its fallback chain reached
 * the contracted rate. So a client who invested yesterday at 12% was told he
 * had already EARNED a full year's return, and his portfolio value included
 * it. The same investment reported three different figures on three screens.
 *
 * Run: node scripts/check-earned-vs-target.cjs
 */
'use strict';

const fs   = require('fs');
const path = require('path');
const vm   = require('vm');

const ROOT = path.join(__dirname, '..');
let pass = 0, fail = 0;
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}${detail ? `\n      ${detail}` : ''}`); }
};
const eqN = (name, actual, expected) =>
  ok(name, Math.abs(actual - expected) < 0.005, `expected ${expected}, got ${actual}`);

/* ── Utils out of the shared api.js ─────────────────────────────────── */
const sandbox = {
  window: {}, document: { addEventListener() {} },
  localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  console, fetch: () => Promise.reject(new Error('no network')),
  setInterval: () => 0, clearInterval() {}, setTimeout: () => 0, clearTimeout() {},
  navigator: { userAgent: 'node' }, location: { href: '', origin: '' },
};
sandbox.window = sandbox; sandbox.globalThis = sandbox; sandbox.self = sandbox;
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(ROOT, 'js', 'api.js'), 'utf8'), sandbox, { filename: 'js/api.js' });
const Utils = sandbox.Utils || vm.runInContext('typeof Utils !== "undefined" ? Utils : null', sandbox);
if (!Utils || typeof Utils.earnedReturns !== 'function') {
  console.error('Utils.earnedReturns is missing from js/api.js');
  process.exit(1);
}

/* Christian Eyssen, S-111321: R1,485.15 at 12%, invested 25 Aug, active,
   nothing posted. The portal told him he had earned R178.22. */
const FRESH   = { amount: '1485.15', annual_rate: '0.1200', expected_return_amount: 178.22, status: 'active' };
/* Jacenter S-1105: R24,744.77, no rate of its own, 2.13% posted on the pool. */
const POSTED  = { amount: '24744.77', annual_rate: '0.0000', pool_actual_rate: '0.0213', status: 'active' };
/* Closed out with a realised figure. */
const REALISED = { amount: '43240.02', annual_rate: '0.0348', actual_return: '1504.75', status: 'paid_out' };
const CANCELLED = { amount: '10000.00', annual_rate: '0.1300', status: 'cancelled' };

console.log('\nearned means declared');
eqN('nothing posted earns nothing, however good the benchmark',
    Utils.earnedReturns([FRESH]), 0);
eqN('a posted pool rate is earned', Utils.earnedReturns([POSTED]), 24744.77 * 0.0213);
eqN('a realised return is earned',  Utils.earnedReturns([REALISED]), 1504.75);
eqN('a cancelled investment earns nothing', Utils.earnedReturns([CANCELLED]), 0);
eqN('earned over a mixed portfolio',
    Utils.earnedReturns([FRESH, POSTED, REALISED, CANCELLED]), 24744.77 * 0.0213 + 1504.75);

console.log('\nno helper sums targets across holdings');
// Deliberately absent. Every caller of such a helper would be showing a
// projection against money already held, which is the thing being removed.
ok('Utils has no targetReturns', typeof Utils.targetReturns === 'undefined',
   'a helper with that name invites exactly the misuse this removed');

console.log('\nportfolio value moves only on posted returns');
{
  const wallet = 5000;
  // FRESH is active capital; its R178.22 benchmark must NOT appear.
  eqN('a benchmark does not inflate portfolio value',
      Utils.portfolioValue([FRESH], wallet), 1485.15 + 5000);
  eqN('a posted return does raise it',
      Utils.portfolioValue([POSTED], wallet), 24744.77 + 5000 + 24744.77 * 0.0213);
  // paid_out: capital AND return are already in the wallet. Counting either
  // here would add the same money twice.
  eqN('a paid-out investment is not counted again — the money is in the wallet',
      Utils.portfolioValue([REALISED], wallet), 5000);
  /* Matured: the capital has left, either to the wallet or into a rollover.
     This previously asserted the opposite — that a matured investment is still
     held — and that reasoning double-counted every rollover, which is the
     normal path. A real portfolio read R392,320.45 against R35,593.23 of
     active capital because of it. */
  const MATURED = { amount: '10000.00', annual_rate: '0.0000', pool_actual_rate: '0.0500', status: 'matured' };
  eqN('a matured investment is not counted as capital still at work',
      Utils.portfolioValue([MATURED], wallet), 5000);

  // The shape that caused it: one active investment plus its matured parent.
  const ROLLED_PARENT = { amount: '30000.00', annual_rate: '0.0000', pool_actual_rate: '0.0500', status: 'matured' };
  const ROLLOVER      = { amount: '31500.00', annual_rate: '0.0000', status: 'active', is_reinvestment: true };
  eqN('a rollover counts once, not twice',
      Utils.portfolioValue([ROLLED_PARENT, ROLLOVER], 0), 31500);
  eqN('a cancelled investment contributes nothing',
      Utils.portfolioValue([CANCELLED], wallet), 5000);
  eqN('no wallet, no investments, no value', Utils.portfolioValue([], 0), 0);
  ok('a missing wallet balance does not produce NaN',
     Number.isFinite(Utils.portfolioValue([FRESH], undefined)));
}

console.log('\nthe bug this replaces');
ok('the old helper really did report a full year on day one',
   Math.abs(Utils.totalReturns([FRESH]) - 178.22) < 0.005,
   `totalReturns says ${Utils.totalReturns([FRESH])}`);
ok('and earnedReturns does not',
   Utils.earnedReturns([FRESH]) === 0);
eqN('the gap is exactly what portfolio value was inflated by',
    Utils.totalReturns([FRESH]) - Utils.earnedReturns([FRESH]), 178.22);

/* ── No screen still reports earnings from a projection ─────────────── */
console.log('\nno surface reports earnings from a projection');
const FILES = ['js/portal-core.js', 'portal/js/portal.js', 'mobile/src/js/portal.js'];
for (const rel of FILES) {
  const abs = path.join(ROOT, rel);
  if (!fs.existsSync(abs)) continue;
  const lines = fs.readFileSync(abs, 'utf8').split('\n');
  const bad = [];
  lines.forEach((line, idx) => {
    if (/^\s*(\/\/|\*|\/\*)/.test(line)) return;
    // totalReturns feeding anything named earned, or any portfolio value.
    if (/Utils\.totalReturns\(/.test(line) && /earn/i.test(line)) bad.push(`${rel}:${idx + 1}: ${line.trim().slice(0, 100)}`);
    if (/(totalValue|portfolioVal)\s*=/.test(line) && /totalReturns/.test(line)) bad.push(`${rel}:${idx + 1}: ${line.trim().slice(0, 100)}`);
  });
  ok(`${rel} keeps projections out of earnings and value`, bad.length === 0, bad.join('\n      '));
}

// One definition of portfolio value — it was computed five ways, and two of
// them wrote #pov-total with different formulas.
{
  const core = fs.readFileSync(path.join(ROOT, 'js', 'portal-core.js'), 'utf8');
  const povWriters = (core.match(/pov-total/g) || []).length;
  const shared     = (core.match(/Utils\.portfolioValue\(/g) || []).length;
  ok('every portfolio-value computation in portal-core goes through the helper',
     shared >= 2, `found ${shared} call(s) for ${povWriters} references to #pov-total`);
}

/* ── The rule itself: benchmark on the pool, never on a holding ─────── */
console.log('\nno benchmark appears against money already held');
{
  const core = fs.readFileSync(path.join(ROOT, 'js', 'portal-core.js'), 'utf8');

  // The labels that used to quote a benchmark on an investment the client owns.
  for (const [label, gone] of [
    ['the "Expected return" card stat', /mc2__stat-lbl">Expected return</],
    ['the Target Return tile write',    /getElementById\('mi-expected'\)/],
    ['the certificate\'s Target Return row', />Target Return</],
    ['the statement\'s target row',      /Target Return \(illustrative\)/],
  ]) {
    ok(`${label} is gone`, !gone.test(core), 'still present in portal-core.js');
  }

  // No total may fall back to a benchmark when nothing was actually recorded.
  const bad = core.split('\n')
    .map((l, i) => [l, i + 1])
    .filter(([l]) => !/^\s*(\/\/|\*|\/\*)/.test(l))
    .filter(([l]) => /(actual_return\w*)\s*\|\|\s*\w*\.?expected_return/.test(l))
    .map(([l, i]) => `js/portal-core.js:${i}: ${l.trim().slice(0, 90)}`);
  ok('no total falls back from an actual return to a benchmark', bad.length === 0, bad.join('\n      '));
}

console.log('\nbut the pool keeps its target return — that is where it belongs');
{
  const core = fs.readFileSync(path.join(ROOT, 'js', 'portal-core.js'), 'utf8');
  /* REWRITTEN, NOT RELAXED. This asserted the card printed the word
     "benchmark", which was true and is no longer: a client reported
     reading "Target Return" and "Benchmark" as two different things, and
     the four places they SEE it now say target return. The assertion
     below two lines already said "target" for the listing, which is the
     inconsistency they ran into.

     What this was protecting has not changed — a client must be able to
     see what a pool aims at before investing — so the behaviour is still
     asserted, against the word the screen now uses. */
  ok('the marketplace pool card still shows the rate the pool aims at',
     /Utils\.pct\(pool\.annual_rate\)\} target return/.test(core),
     'a client must be able to see what a pool aims at before investing');
  ok('and calls it a target return, not a benchmark',
     !/Utils\.pct\(pool\.annual_rate\)\} benchmark/.test(core),
     'two words for one thing is what the client reported');
  ok('the pool listing still shows its target rate',
     /target \$\{\(p\.benchmark_rate \* 100\)/.test(core));
}

/* ── And the console asks for it under the name the client reads ───── */
console.log('\nand the console labels the two rates as the two things they are');
{
  const html = fs.readFileSync(path.join(ROOT, 'admin', 'index.html'), 'utf8');

  /* A POOL'S RATE AND A PRODUCT'S BENCHMARK ARE NOT THE SAME NUMBER.
     The pool's annual_rate is what the marketplace card prints as the
     target return. The product's benchmark_rate is the hurdle a
     performance fee is charged above. Both fields said "Benchmark Rate",
     which is how an operator came to ask where the target return was
     entered — the field was in front of them under the other name. */
  for (const id of ['newPoolRate', 'editPoolRate']) {
    const at = html.indexOf(`id="${id}"`);
    ok(`${id} is on the form`, at > 0);
    const label = html.slice(Math.max(0, at - 320), at);
    ok(`  and is labelled Target Return`, /Target Return/.test(label),
       'the field writes investment_pools.annual_rate, which the client '
       + 'card prints as the target return: ' + label.slice(-120));
    ok(`  and no longer says Benchmark`, !/Benchmark Rate/.test(label),
       label.slice(-120));
  }

  const pAt = html.indexOf('id="prodBenchmark"');
  ok('the product rate is still on the form', pAt > 0);
  const pLabel = html.slice(Math.max(0, pAt - 320), pAt);
  ok('AND THE PRODUCT ONE IS STILL CALLED A BENCHMARK',
     /Benchmark Rate/.test(pLabel),
     'it is the performance-fee hurdle, a different number from a pool\u2019s '
     + 'target return, and renaming it would make two things one word again');
  /* WHAT THE BENCHMARK IS FOR, in the words the business uses: anything
     a pool returns above it is split 80% to the client and 20% to SV
     Capital. The hurdle is read from products.benchmark_rate by the
     agreement (routes/agreements.js joins it beside performance_fee_pct),
     NOT from the pool's own rate — which is why the pool field could be
     renamed without touching a fee. */
  /* READ FROM THE PRODUCT, NOT WRITTEN OUT. The hint said "80% to the
     client and 20% to SV Capital", which is the common case and wrong
     for the products seeded with performance_fee_pct = 0 — and silently
     wrong for any set to another figure. It is computed now, so the
     assertion is on the computation. */
  ok('  and the split is not hardcoded in the markup',
     !/80% to the client and 20% to SV Capital/.test(html),
     'a fixed 80/20 is already wrong for a product that charges no '
     + 'performance fee');
  const adminJs = fs.readFileSync(path.join(ROOT, 'admin', 'js', 'admin.js'), 'utf8');
  ok('  and is worked out from this product\u2019s performance fee',
     /function _prodSplitHint\(\)/.test(adminJs)
     && /prodPerfFee/.test(adminJs.slice(adminJs.indexOf('function _prodSplitHint()'),
                                         adminJs.indexOf('function _prodSplitHint()') + 900)),
     'the figure has to come from performance_fee_pct or it goes stale '
     + 'the first time somebody changes it');
  ok('  with a fee of zero reported as no split rather than 100/0',
     /charges no performance fee, so nothing is taken above it/.test(adminJs),
     'zero is not a 100/0 split, it is no split \u2014 saying 100% to the '
     + 'client implies a mechanism that is not running');
  ok('  and it is refreshed when the fee is edited',
     /e\.target\.id === 'prodPerfFee'/.test(adminJs),
     'a hint that only loads with the record is wrong as soon as somebody '
     + 'types in the box above it');
  ok('AND THE FEE STILL READS THE PRODUCT\u2019S BENCHMARK, NOT THE POOL\u2019S RATE',
     /pr\.performance_fee_pct, pr\.benchmark_rate/.test(
       fs.readFileSync(path.join(ROOT, 'server', 'routes', 'agreements.js'), 'utf8')),
     'if the split were ever computed from investment_pools.annual_rate, '
     + 'renaming that field to Target Return would have been a lie about '
     + 'what it does');
}

/* ── The headline figure under a TARGET label ──────────────────────── */
console.log('\nand a TARGET label shows the pool\u2019s target, not the product\u2019s hurdle');
{
  const core   = fs.readFileSync(path.join(ROOT, 'js', 'portal-core.js'), 'utf8');
  const portal = fs.readFileSync(path.join(ROOT, 'portal', 'js', 'portal.js'), 'utf8');

  /* REPORTED: a Solar pool whose target return was set to 15% went on
     showing 12.0% on the product page — the PRODUCT's benchmark_rate,
     which is the 80/20 hurdle, under a label reading TARGET RETURN P.A.
     Both tiles read benchmark_rate before the pool's annual_rate. */
  const coreAt = core.indexOf('const rateLabel = avg != null');
  ok('the marketplace tile\u2019s rate is findable', coreAt > 0,
     'the assertion below would read nothing while passing');
  const coreExpr = core.slice(coreAt, coreAt + 320);
  ok('THE MARKETPLACE TILE PREFERS THE POOL\u2019S TARGET',
     coreExpr.indexOf('poolRate') < coreExpr.indexOf('benchmark_rate'),
     'benchmark_rate first means a pool\u2019s own target never shows: '
     + coreExpr.slice(0, 200));

  ok('the product page works it out in one place',
     /function _mpcHeadlineRate\(product, open, avg\)/.test(portal));
  const pAt = portal.indexOf('function _mpcHeadlineRate(product, open, avg)');
  const pBody = portal.slice(pAt, pAt + 560);
  ok('AND IT PREFERS THE POOL\u2019S TARGET TOO',
     pBody.indexOf('annual_rate') < pBody.indexOf('benchmark_rate'),
     'the two tiles disagreeing is how one page showed 12% and the form '
     + 'said 15%: ' + pBody.slice(0, 200));
  ok('  with the achieved average still ahead of both',
     /if \(avg != null\)/.test(pBody),
     'when there is an average the label changes to AVG and the figure is '
     + 'no longer a target');
  ok('  and a zero pool rate falling through to the benchmark',
     /Number\.isFinite\(poolRate\) && poolRate > 0/.test(pBody),
     'a pool with no rate set must not print 0.0% over a product that has '
     + 'a real figure');
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
