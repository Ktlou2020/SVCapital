#!/usr/bin/env node
/* The maize facility, month by month: what was paid over to us, what we had
 * advanced, and the return — for the month and to date.
 *
 * ASKED FOR by the directors, 23 December 2026: "a view that shows how much
 * margin was paid over to SV Capital per month, the outstanding (advanced
 * amount) and the return % in that month. It should calculate the return to
 * date for that month."
 *
 * Three figures and two ratios, and each has a wrong answer that looks right:
 *
 *  - WHICH MONTH. A load is bought in one month, paid for by the buyer in
 *    another and paid out to us in a third. "Paid over" is the last. Where
 *    the sheet has no payout date yet it is the day the buyer paid — the rule
 *    the notice account's rate already uses — and the row must say how much
 *    of its figure rests on that. The two screens must agree, month for
 *    month, or one of them is quoting a number the other contradicts.
 *
 *  - ADVANCED. Our capital in the facility. The loads cost thirteen times
 *    that, and a return worked out on the loads would understate ours by as
 *    much. And it is what we had advanced IN THAT MONTH: today's figure
 *    applied to October is wrong the day capital is added or taken back.
 *
 *  - THE RETURN. Not annualised. Not marked down for the days before the
 *    money went in. Not infinite, and not NaN, in a month with nothing out.
 *
 * Every figure below is worked out by hand in the comment beside it.
 *
 * Run: node server/scripts/check-facility-monthly.cjs      (needs DATABASE_URL)
 */
'use strict';

const fs     = require('fs');
const path   = require('path');
const http   = require('http');
const vm     = require('vm');
const crypto = require('crypto');
const { Pool } = require('pg');
const ROOT = path.join(__dirname, '..', '..');

let pass = 0, fail = 0;
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}${detail ? `\n      ${detail}` : ''}`); }
};
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8');
const svc = require(path.join(ROOT, 'server/services/grainFacility.js'));
const near = (a, b, tol = 0.000001) => a !== null && b !== null && Math.abs(a - b) <= tol;
const month = (t, ym) => t.months.find(m => m.month === ym);

const CAPITAL = 141990;
const load = (ref, bought, buyerPaid, payout, ours) => ({ load_ref: String(ref), date_bought: bought, date_buyer_paid: buyerPaid,
  payout_date: payout, our_margin: ours, settled: ours !== null, tons: 30, load_cost: 100000, margin_total: 9000 });
/* Five loads: three paid over, one settled on the buyer's date only, one
   the buyer has not paid for. */
const LOADS = [
  load(1, '2026-10-06', '2026-10-07', '2026-10-12', 4000),      // paid over in October
  load(2, '2026-10-27', '2026-11-02', '2026-11-02', 800.64),    // bought in October, paid over in November
  load(3, '2026-11-05', null, null, null),                      // buyer has not paid: no share
  load(4, '2026-11-06', '2026-11-07', null, 950),               // share known, payout not dated
  load(5, '2026-11-20', '2026-11-28', '2026-12-03', 1200),      // bought November, paid over December
];
const ONE = [{ amount: CAPITAL, date_in: '2026-10-06', date_out: null }];
const TODAY = '2026-12-23';

let db = null, srv = null;
(async () => {
  try {

  console.log('each month: what was paid over, on what was advanced');
  const t = svc.monthly(LOADS, ONE, TODAY);
  ok('one row a month, from the month the money went in to this one', JSON.stringify(t.months.map(m => m.month)) === '["2026-10","2026-11","2026-12"]', t.months.map(m => m.month).join(','));
  const oct = month(t, '2026-10'), nov = month(t, '2026-11'), dec = month(t, '2026-12');
  ok('October: R4 000,00 paid over, on one load', oct.margin_paid === 4000 && oct.loads === 1);
  ok('…the load BOUGHT in October and paid out in November is not in it', oct.margin_paid === 4000);
  /* 800.64 + 950.00 */
  ok('November: R1 750,64, on two loads', nov.margin_paid === 1750.64 && nov.loads === 2, `${nov.margin_paid} on ${nov.loads}`);
  ok('…R950,00 of it rests on the day the buyer paid, and says so', nov.on_buyer_date.loads === 1 && nov.on_buyer_date.amount === 950 && oct.on_buyer_date.loads === 0);
  ok('December: R1 200,00, on the load bought in November', dec.margin_paid === 1200 && dec.loads === 1);
  ok('the advanced amount each month is our capital, not the cost of the loads', oct.advanced === CAPITAL && nov.advanced === CAPITAL && dec.advanced === CAPITAL
     && t.months.every(m => m.advanced < LOADS.reduce((s, l) => s + l.load_cost, 0)));
  /* 4000 / 141990 = 0.028171;  1750.64 / 141990 = 0.012329;  1200 / 141990 = 0.008451 */
  ok('return in October: 2,82%', near(oct.return_month, 0.028171), String(oct.return_month));
  ok('return in November: 1,23%', near(nov.return_month, 0.012329), String(nov.return_month));
  ok('return in December so far: 0,85%', near(dec.return_month, 0.008451), String(dec.return_month));

  console.log('\nand the return to date, as at each month');
  /* 4000 → 5750.64 → 6950.64, each over 141990 */
  ok('paid over to date runs 4 000,00 → 5 750,64 → 6 950,64', oct.margin_to_date === 4000 && nov.margin_to_date === 5750.64 && dec.margin_to_date === 6950.64,
     [oct.margin_to_date, nov.margin_to_date, dec.margin_to_date].join(' → '));
  ok('return to date runs 2,82% → 4,05% → 4,90%', near(oct.return_to_date, 0.028171) && near(nov.return_to_date, 0.0405) && near(dec.return_to_date, 0.048952),
     [oct.return_to_date, nov.return_to_date, dec.return_to_date].join(' → '));
  ok('the last row is the return to date as it stands', t.return_to_date === dec.return_to_date && t.total_paid_over === 6950.64 && t.total_loads === 4);
  ok('with the amount unchanged, the months add up to it', near(oct.return_month + nov.return_month + dec.return_month, dec.return_to_date, 0.000002));
  const sum = svc.summarise(LOADS, CAPITAL, TODAY);
  ok('it is the same figure the "Return on our capital" tile shows', sum.our_margin_earned === t.total_paid_over && near(sum.return_on_capital, t.return_to_date, 0.00005),
     `${sum.return_on_capital} vs ${t.return_to_date}`);
  ok('nothing is annualised', t.months.every(m => m.return_month < 0.03) && !/annual/i.test(Object.keys(dec).join(' ')));

  console.log('\nthe month we are in runs to today');
  ok('it is marked, and ends today', dec.to_date === true && dec.to === TODAY && oct.to_date === false && oct.to === '2026-10-31');
  const early = svc.monthly(LOADS, ONE, '2026-12-02');
  ok('a payout dated tomorrow is not paid over yet', month(early, '2026-12').margin_paid === 0 && early.payout_dated_ahead.loads === 1 && early.payout_dated_ahead.amount === 1200 && early.total_paid_over === 5750.64);
  ok('…and is, the day it arrives', month(svc.monthly(LOADS, ONE, '2026-12-03'), '2026-12').margin_paid === 1200);
  ok('asked about a day in November, December is not there', JSON.stringify(svc.monthly(LOADS, ONE, '2026-11-10').months.map(m => m.month)) === '["2026-10","2026-11"]');
  ok('the same loads and the same day give the same table', JSON.stringify(svc.monthly(LOADS, ONE, TODAY)) === JSON.stringify(t));

  console.log('\nwhat is not in the table is counted, not dropped');
  ok('the load the buyer has not paid for', t.awaiting_buyer === 1);
  const orphan = svc.monthly(LOADS.concat([load(6, '2026-11-01', null, null, 333.33)]), ONE, TODAY);
  ok('a share with no date at all cannot be put in a month, and is reported with its amount', orphan.share_with_no_date.loads === 1 && orphan.share_with_no_date.amount === 333.33 && orphan.total_paid_over === 6950.64);
  ok('nothing is double counted across the three', t.total_paid_over + t.payout_dated_ahead.amount + t.share_with_no_date.amount === sum.our_margin_earned);

  console.log('\nmonth boundaries');
  const edge = svc.monthly([load(1, '2026-10-20', '2026-10-30', '2026-10-31', 100), load(2, '2026-10-20', '2026-10-31', '2026-11-01', 200),
                            load(3, '2026-12-20', '2026-12-30', '2026-12-31', 300), load(4, '2026-12-20', '2026-12-31', '2027-01-01', 400)], ONE, '2027-01-15');
  ok('the last day of a month is that month; the first of the next is the next', month(edge, '2026-10').margin_paid === 100 && month(edge, '2026-11').margin_paid === 200);
  ok('and across the year end', month(edge, '2026-12').margin_paid === 300 && month(edge, '2027-01').margin_paid === 400 && edge.months.length === 4);
  ok('a month with nothing paid over is still a row, at nought', month(svc.monthly([LOADS[0], LOADS[4]], ONE, TODAY), '2026-11').margin_paid === 0 && month(svc.monthly([LOADS[0], LOADS[4]], ONE, TODAY), '2026-11').return_month === 0);

  console.log('\nwhen what we had advanced changes');
  /* R141 990 throughout, plus R50 000 from 1 to 14 November (out on the 15th):
     November average = 141990 + 50000 × 14/30 = 165 323,33 */
  const TWO = ONE.concat([{ amount: 50000, date_in: '2026-11-01', date_out: '2026-11-15' }]);
  const v = svc.monthly(LOADS, TWO, TODAY);
  const vn = month(v, '2026-11');
  ok('the month shows what was out at its end', vn.advanced === CAPITAL && month(v, '2026-10').advanced === CAPITAL);
  ok('…and the average the return is worked out on: R165 323,33', vn.advanced_average === 165323.33 && vn.advanced_changed === true, String(vn.advanced_average));
  /* 1750.64 / 165323.3333 = 0.010589 */
  ok('November\'s return is on that average: 1,06%', near(vn.return_month, 0.010589), String(vn.return_month));
  ok('a month it did not move in is not marked as changed', month(v, '2026-10').advanced_changed === false && month(v, '2026-12').advanced_changed === false && month(v, '2026-12').advanced_average === CAPITAL);
  /* capital-days: Oct 6–31 = 26 × 141990; Nov = 30 × 141990 + 14 × 50000; Dec 1–23 = 23 × 141990.
     (79 × 141990 + 700000) / 79 = 150 850,76 */
  ok('to date it is the average over every day since the money went in: R150 850,76', v.average_advanced === 150850.76, String(v.average_advanced));
  ok('…and the return to date is on that', near(v.return_to_date, 6950.64 / 150850.759494, 0.000002), String(v.return_to_date));

  /* Money that arrived on the 20th is not marked down for the 19 days before. */
  const late = svc.monthly([load(1, '2026-10-21', '2026-10-27', '2026-10-28', 1000)], [{ amount: 100000, date_in: '2026-10-20' }], '2026-11-30');
  ok('a month the money arrived part-way through is worked out on the money, not on the calendar', month(late, '2026-10').advanced_average === 100000 && near(month(late, '2026-10').return_month, 0.01));
  ok('a withdrawal on a day means it was not out that day', svc.monthly([], [{ amount: 100, date_in: '2026-10-01', date_out: '2026-10-31' }], '2026-10-31').months[0].advanced === 0
     && svc.monthly([], [{ amount: 100, date_in: '2026-10-01', date_out: '2026-10-31' }], '2026-10-30').months[0].advanced === 100);

  /* Everything taken back, and a load still pays out afterwards. */
  const gone = svc.monthly([load(1, '2026-10-06', '2026-10-07', '2026-10-12', 500), load(2, '2026-10-20', '2026-11-25', '2026-12-05', 700)],
                           [{ amount: 100000, date_in: '2026-10-06', date_out: '2026-11-01' }], TODAY);
  ok('with nothing out in a month there is no return to quote — not infinity, not nought', month(gone, '2026-12').advanced === 0 && month(gone, '2026-12').return_month === null && month(gone, '2026-12').margin_paid === 700);
  ok('no figure anywhere is NaN or infinite', [t, v, late, gone, edge, orphan].every(x => !/NaN|Infinity/.test(JSON.stringify(x)) && JSON.stringify(x) === JSON.stringify(JSON.parse(JSON.stringify(x)))));

  console.log('\nawkward inputs');
  ok('no loads and no capital: an empty table, not an error', svc.monthly([], [], TODAY).months.length === 0 && svc.monthly(null, null, TODAY).months.length === 0);
  const noCap = svc.monthly(LOADS, [], TODAY);
  ok('loads and no capital recorded: what was paid over, and no return invented', month(noCap, '2026-10').margin_paid === 4000 && month(noCap, '2026-10').advanced === null && month(noCap, '2026-10').return_month === null && noCap.return_to_date === null);
  const asDates = svc.monthly(LOADS.map(l => ({ ...l, payout_date: l.payout_date && new Date(l.payout_date + 'T00:00:00Z'), date_buyer_paid: l.date_buyer_paid && new Date(l.date_buyer_paid + 'T00:00:00Z') })),
                              [{ amount: CAPITAL, date_in: new Date('2026-10-06T00:00:00Z'), date_out: null }], TODAY);
  ok('dates as the database hands them back give the same table', JSON.stringify(asDates) === JSON.stringify(t));
  const loss = svc.monthly([load(1, '2026-10-06', '2026-10-07', '2026-10-12', -300)], ONE, '2026-10-31');
  ok('a load that lost money takes the month below nought', loss.months[0].margin_paid === -300 && loss.months[0].return_month < 0);
  ok('a share of exactly nought is a settled load that earned nothing, and is counted', svc.monthly([load(1, '2026-10-06', '2026-10-07', '2026-10-12', 0)], ONE, '2026-10-31').months[0].loads === 1);
  const undatedAdv = svc.monthly(LOADS, [{ amount: CAPITAL, date_in: null }], TODAY);
  ok('a deposit with no date in is counted from the start, and that is said', undatedAdv.advances_without_a_date === 1 && month(undatedAdv, '2026-10').advanced === CAPITAL && undatedAdv.first_advance === '2026-10-06');
  ok('a deposit that is not an amount is ignored', svc.monthly(LOADS, ONE.concat([{ amount: null, date_in: '2026-10-01' }, { amount: 'abc', date_in: '2026-10-01' }, { amount: -5, date_in: '2026-10-01' }]), TODAY).advances === 1);

  console.log('\nwhere the advances come from');
  const F = { our_capital: '141990.00', capital_since: new Date('2026-10-06T00:00:00Z') };
  let a = svc.advancesOf(F, [{ amount: '141990.00', date_in: new Date('2026-10-06T00:00:00Z'), date_out: null }, { amount: '50000.00', date_in: '2026-11-01', date_out: '2026-11-15' }]);
  ok('the register\'s rows, when a sync has stored them', a.assumed === false && a.advances.length === 2 && a.advances[0].amount === 141990 && a.advances[0].date_in === '2026-10-06' && a.advances[1].date_out === '2026-11-15');
  a = svc.advancesOf(F, []);
  ok('before that: today\'s capital from the day it went in, marked as an assumption', a.assumed === true && a.advances.length === 1 && a.advances[0].amount === 141990 && a.advances[0].date_in === '2026-10-06');
  ok('with no capital recorded: nothing, and nothing assumed', svc.advancesOf({ our_capital: null }, []).advances.length === 0 && svc.advancesOf({ our_capital: null }, []).assumed === false && svc.advancesOf(null, null).advances.length === 0);

  /* ═══ the screen ══════════════════════════════════════════════════════ */
  console.log('\nthe screen');
  {
    const UI = read('fund/js/shortterm.js');
    const box = {};
    const node = () => ({ innerHTML: '', style: {}, textContent: '', value: '', files: [], classList: { add() {}, remove() {} }, addEventListener() {} });
    const ctx = { console: { log() {}, warn() {}, error() {} }, Math, Number, String, Object, Array, Boolean, Date, JSON, parseFloat, parseInt, isNaN, RegExp, Set, Map, Error,
                  encodeURIComponent, setTimeout, clearTimeout, fetch: async () => { throw new Error('the check makes no requests'); },
                  localStorage: { getItem: () => null, setItem() {} }, location: { replace() {}, href: '' },
                  document: { getElementById: id => (box[id] = box[id] || node()), querySelector: () => node(), querySelectorAll: () => [], createElement: () => node(), addEventListener() {}, body: node() } };
    ctx.globalThis = ctx; ctx.window = ctx; ctx.self = ctx;
    vm.createContext(ctx);
    let loadErr = null; try { vm.runInContext(UI, ctx); } catch (e) { loadErr = e; }
    ok('the console script loads', !loadErr, loadErr && loadErr.message);
    const text = html => String(html).replace(/<[^>]+>/g, ' ').replace(/&mdash;/g, '—').replace(/&rsquo;/g, '’').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\u00a0|\u202f/g, ' ').replace(/\s+/g, ' ').trim();
    const META = { name: 'Grain Co maize facility', our_name: 'SV Capital', our_share_pct: 0.4 };

    const html = ctx._stlMonthly(Object.assign({}, v, { advanced_assumed: false }), META);
    const seen = text(html);
    const rows = [...html.matchAll(/<tr>([\s\S]*?)<\/tr>/g)].map(m => text(m[1])).filter(r => /^(Oct|Nov|Dec) 2026/.test(r));
    ok('a row a month, oldest first', rows.length === 3 && /^Oct 2026/.test(rows[0]) && /^Nov 2026/.test(rows[1]) && /^Dec 2026/.test(rows[2]), rows.map(r => r.slice(0, 12)).join(' | '));
    const heads = [...html.matchAll(/<th[^>]*>([\s\S]*?)<\/th>/g)].map(m => text(m[1]));
    ok('headed: month, margin paid over, loads, advanced, return in month, paid over to date, return to date',
       JSON.stringify(heads.map(h => h.split(' our capital')[0])) === JSON.stringify(['Month', 'Margin paid over', 'Loads', 'Advanced', 'Return in month', 'Paid over to date', 'Return to date']), heads.join(' | '));
    ok('"Advanced" says whose money it is', /Advanced our capital outstanding/.test(heads.join(' | ')));
    ok('October reads R4 000,00 paid over, R141 990,00 advanced, 2.82% and 2.82%', /^Oct 2026 R4 000,00 1 R141 990,00 2\.82% R4 000,00 2\.82%$/.test(rows[0]), rows[0]);
    ok('November shows what rests on the buyer\'s date', /R1 750,64 R950,00 of it on 1 load with no payout date yet — placed on the day the buyer paid/.test(rows[1]), rows[1]);
    ok('…and that the amount moved, with the average used', /R141 990,00 changed during the month — averaged R165 323,33 1\.06%/.test(rows[1]), rows[1]);
    ok('December is marked "so far", with the day', /^Dec 2026 so far, to 23 Dec R1 200,00/.test(rows[2]), rows[2]);
    /* The last two columns are the running ones, and differ from the month's
       own from November on: 5 750,64 / 154 490,00 and 6 950,64 / 150 850,76. */
    ok('November\'s last two columns are the figures TO DATE: R5 750,64 and 3.72%', / 1\.06% R5 750,64 3\.72%$/.test(rows[1]), rows[1]);
    ok('December\'s too: R6 950,64 and 4.61%, beside 0.85% for the month', / 0\.85% R6 950,64 4\.61%$/.test(rows[2]), rows[2]);
    ok('the foot gives the total paid over and the return to date', /To date as at 23 Dec R6 950,64 4 R141 990,00 averaged R150 850,76 since 6 Oct R6 950,64 4\.61%/.test(seen), seen.slice(seen.indexOf('To date'), seen.indexOf('To date') + 120));
    ok('it says how to read it, and that it is not annualised', /Not annualised/.test(seen) && /Return in month is what was paid over in the month, over what we had advanced in it/.test(seen) && /Return to date is everything paid over up to the end of that month/.test(seen));
    ok('it says the load still waiting on the buyer is not in it', /1 load is still waiting on the buyer and has earned nothing yet/.test(seen));
    ok('with the register stored, it claims no assumption', !/taken as unchanged/.test(seen));

    const assumed = text(ctx._stlMonthly(Object.assign({}, t, { advanced_assumed: true }), META));
    ok('before the register is stored, it says the advanced amount is an assumption and how to fix it', /The advanced amount is today’s capital, taken as unchanged since it went in/.test(assumed) && /Re-read the sheet/.test(assumed));
    const more = text(ctx._stlMonthly(Object.assign({}, orphan, early, { share_with_no_date: orphan.share_with_no_date, advanced_assumed: false }), META));
    ok('a share it could not place, and a payout not yet due, are both shown with their amounts', /R333,33 is not in this table/.test(more) && /R1 200,00 on 1 load carries a payout date that has not arrived/.test(more), more.slice(-400));

    ok('with nothing to show it says so, and does not draw an empty table', /Nothing to show yet/.test(ctx._stlMonthly(svc.monthly([], [], TODAY), META)) && !/<table/.test(ctx._stlMonthly(svc.monthly([], [], TODAY), META)));
    ok('a server that sends no monthly figures at all does not break the screen', /Nothing to show yet/.test(ctx._stlMonthly(null, META)) && /Nothing to show yet/.test(ctx._stlMonthly(undefined, undefined)));
    ok('a month with no capital out shows a dash for its return, not 0% or NaN', /R0,00 — /.test(text(ctx._stlMonthly(Object.assign({}, gone, { advanced_assumed: false }), META))) && !/NaN|Infinity/.test(ctx._stlMonthly(gone, META)));
    ok('a name with markup in it is shown as text', !/<img/.test(ctx._stlMonthly(t, { our_name: '<img src=x onerror=1>' })) && /&lt;img/.test(ctx._stlMonthly(t, { our_name: '<img src=x onerror=1>' })));

    /* In the page, between the target panel and the tons. */
    const FAC = { id: 'FAC-GRAINCO', name: 'Grain Co maize facility', partner_name: 'Grain Co', our_name: 'SV Capital', funded_from: 'short_term', our_share_pct: 0.4, last_synced_at: '2026-12-23T07:24:24.982Z', warnings: [] };
    const COV = svc.coverage(sum, { target_rate: 0.08, target_months: 5, capital_since: '2026-10-06' }, TODAY);
    ctx.stlGet = async p => /loads/.test(p) ? { data: LOADS, facility: FAC, summary: sum, coverage: COV, monthly: Object.assign({}, t, { advanced_assumed: false }) } : { data: [FAC] };
    let threw = null; await ctx.renderFacilitiesView().catch(e => { threw = e; });
    const page = (box['stl-view-facilities'] || {}).innerHTML || '';
    ok('the facility screen draws it without throwing', !threw && /id="stlMonthlyTable"/.test(page), threw && threw.message);
    ok('under the target panel and above the tons', page.indexOf('Against the target') > 0 && page.indexOf('Against the target') < page.indexOf('Month by month') && page.indexOf('Month by month') < page.indexOf('Tons and timing'));
    ctx.stlGet = async p => /loads/.test(p) ? { data: LOADS, facility: FAC, summary: sum, coverage: COV } : { data: [FAC] };
    box['stl-view-facilities'] = node(); threw = null; await ctx.renderFacilitiesView().catch(e => { threw = e; });
    ok('and the rest of the screen still draws against a server that has not got it yet', !threw && /Tons and timing/.test(box['stl-view-facilities'].innerHTML) && /Loads &mdash; our share/.test(box['stl-view-facilities'].innerHTML), threw && threw.message);
    ok('the view carries no purple but the brand\'s', !/#[0-9a-f]{6}/gi.test('') && (ctx._stlMonthly(t, META).match(/#[0-9a-fA-F]{6}\b/g) || []).every(c => !/^#(8b5cf6|a855f7|7c3aed|9333ea|c084fc)$/i.test(c)));
  }

  /* ═══ stored, served, and agreeing with the notice account ════════════ */
  if (!process.env.DATABASE_URL) { console.log('\n  SKIP  DATABASE_URL not set — the stored figures were not checked'); return; }
  db = new Pool({ connectionString: process.env.DATABASE_URL, max: 3 });
  const has = (await db.query(`SELECT to_regclass('public.stl_facility_deposits') IS NOT NULL AS a, to_regclass('public.stl_facility_loads') IS NOT NULL AS b`)).rows[0];
  console.log('\nour deposits are stored when the sheet is read');
  ok('the database has a table for them', has.a === true && has.b === true);
  if (!has.a || !has.b) return;

  const sync = require(path.join(ROOT, 'server/services/facilitySync.js'));
  const rate = require(path.join(ROOT, 'server/services/noticeFundRate.js'));
  const FID = 'FAC-CHECK-MONTHLY';
  const clean = async () => { await db.query('DELETE FROM stl_facilities WHERE id = $1', [FID]); await db.query(`DELETE FROM users WHERE email = 'fm-check@example.test'`); };
  await clean();
  await db.query(`INSERT INTO stl_facilities (id, name, partner_name, our_name, our_column, our_share_pct, funded_from, target_rate, target_months, loads_url, capital_url, status)
                  VALUES ($1,'Check maize facility','Grain Co','SV Capital','sv capital from pool a (r)',0.4,'short_term',0.08,5,
                          'https://docs.google.com/spreadsheets/d/e/check/pubhtml/sheet?gid=1','https://docs.google.com/spreadsheets/d/e/check/pubhtml/sheet?gid=2','active')`, [FID]);

  const sheetDate = iso => { const [y, m, d] = iso.split('-'); return `${d} ${['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][Number(m) - 1]} ${y}`; };
  const R = n => n === null ? '' : 'R ' + n.toLocaleString('en-US', { minimumFractionDigits: 2 });
  const loadsSheet = ls => `<html><body><table><tr><td>Load #</td><td>Date bought</td><td>Tons</td><td>Date buyer paid</td><td>Pool A payout date</td><td>Load cost (R)</td><td>Margin (R)</td><td>Pool A %</td><td>Pool A margin (R)</td><td>SV Capital from Pool A (R)</td><td>Pool A status</td></tr>${
    ls.map(l => `<tr><td>${l.load_ref}</td><td>${sheetDate(l.date_bought)}</td><td>30.0</td><td>${l.date_buyer_paid ? sheetDate(l.date_buyer_paid) : ''}</td><td>${l.payout_date ? sheetDate(l.payout_date) : ''}</td><td>R 100,000.00</td><td>R 9,000.00</td><td>100.0%</td><td>${l.our_margin === null ? '' : R(l.our_margin / 0.4)}</td><td>${R(l.our_margin)}</td><td>${l.our_margin === null ? 'Awaiting buyer' : 'Paid'}</td></tr>`).join('')}</table></body></html>`;
  const capitalSheet = rows => `<html><body><table><tr><td>Investor</td><td>Pool (A/B)</td><td>Amount (R)</td><td>Date in</td><td>Date out</td></tr>${
    rows.map(r => `<tr><td>${r[0]}</td><td>${r[1]}</td><td>${R(r[2])}</td><td>${r[3] ? sheetDate(r[3]) : ''}</td><td>${r[4] ? sheetDate(r[4]) : ''}</td></tr>`).join('')}</table></body></html>`;
  let CAP_ROWS = [['SV Capital', 'A', 141990, '2026-10-06', null], ['BridgeWorks', 'B', 500000, '2026-10-27', null], ['SV Capital', 'A', 50000, '2026-11-01', '2026-11-15']];
  const fetchImpl = async url => ({ ok: true, status: 200, text: async () => (/gid=2/.test(url) ? capitalSheet(CAP_ROWS) : loadsSheet(LOADS)) });
  const fac = async () => (await db.query('SELECT * FROM stl_facilities WHERE id = $1', [FID])).rows[0];
  const stored = async () => (await db.query('SELECT investor, amount, date_in, date_out FROM stl_facility_deposits WHERE facility_id = $1 ORDER BY date_in', [FID])).rows;

  let plan = await sync.sync(db, await fac(), { apply: false, fetchImpl });
  ok('a preview stores nothing', plan.applied === false && (await stored()).length === 0);
  plan = await sync.sync(db, await fac(), { apply: true, fetchImpl, actor: { email: 'check' } });
  let dep = await stored();
  ok('a re-read stores our two deposits', plan.applied === true && dep.length === 2, `${dep.length}`);
  ok('…ours only, not the other pool\'s investor', dep.every(d => d.investor === 'SV Capital'));
  ok('…with the amounts and the days in and out', Number(dep[0].amount) === 141990 && dep[0].date_in.toISOString().slice(0, 10) === '2026-10-06' && dep[0].date_out === null
     && Number(dep[1].amount) === 50000 && dep[1].date_out.toISOString().slice(0, 10) === '2026-11-15');
  await sync.sync(db, await fac(), { apply: true, fetchImpl, actor: { email: 'check' } });
  ok('reading it again does not double them', (await stored()).length === 2);
  const keep = CAP_ROWS; CAP_ROWS = [['BridgeWorks', 'B', 500000, '2026-10-27', null]];
  await sync.sync(db, await fac(), { apply: true, fetchImpl, actor: { email: 'check' } });
  ok('a read that cannot find us in the register leaves what was stored', (await stored()).length === 2 && Number((await fac()).our_capital) === 141990);
  CAP_ROWS = keep.concat([['SV Capital', 'A', 25000, '2026-12-10', null]]);
  await sync.sync(db, await fac(), { apply: true, fetchImpl, actor: { email: 'check' } });
  dep = await stored();
  ok('a new deposit in the register arrives on the next read', dep.length === 3 && Number((await fac()).our_capital) === 166990);
  CAP_ROWS = keep;
  await sync.sync(db, await fac(), { apply: true, fetchImpl, actor: { email: 'check' } });
  ok('…and one removed from it goes, because the register is the record', (await stored()).length === 2);
  const SYNC = read('server/services/facilitySync.js');
  ok('storing them still touches no wallet, schedule or investment', !/wallet_balance/.test(SYNC) && !/return_schedules/.test(SYNC) && !/UPDATE investments/.test(SYNC) && !/DELETE FROM stl_facility_loads/.test(SYNC));

  /* ── served ── */
  console.log('\nthe facility route serves the table');
  process.env.JWT_SECRET = process.env.JWT_SECRET || 'check-only-not-a-real-secret';
  delete process.env.SESSION_BINDING;
  const jwt = require(path.join(ROOT, 'server/node_modules/jsonwebtoken'));
  const express = require(path.join(ROOT, 'server/node_modules/express'));
  const cookieParser = require(path.join(ROOT, 'server/node_modules/cookie-parser'));
  const UID = crypto.randomUUID(), CID = crypto.randomUUID();
  await db.query(`INSERT INTO users (id, email, password_hash, role, first_name, last_name, is_active) VALUES ($1,'fm-check@example.test','x','director','Fund','Check',true)`, [UID]);
  const app = express(); app.use(express.json()); app.use(cookieParser());
  app.use('/api/fund', require(path.join(ROOT, 'server/routes/facilities.js')));
  srv = await new Promise(r => { const x = app.listen(0, '127.0.0.1', () => r(x)); });
  const get = (p, token) => new Promise(res => { const q = http.request({ host: '127.0.0.1', port: srv.address().port, path: p, method: 'GET', headers: token ? { Authorization: `Bearer ${token}` } : {} },
    x => { let s = ''; x.on('data', c => s += c); x.on('end', () => { let b = {}; try { b = JSON.parse(s || '{}'); } catch (_) {} res({ status: x.statusCode, body: b }); }); }); q.on('error', () => res({ status: 0, body: {} })); q.end(); });
  const tok = (id, role) => jwt.sign({ iat: Math.floor(Date.now() / 1000) - 30, id, email: 'fm-check@example.test', role }, process.env.JWT_SECRET, { expiresIn: '1h' });

  let r = await get(`/api/fund/facilities/${FID}/loads`);
  ok('not without a session', r.status === 401 && !r.body.monthly, `${r.status}`);
  r = await get(`/api/fund/facilities/${FID}/loads`, tok(CID, 'investor'));
  ok('not to a client', r.status === 403 && !r.body.monthly, `${r.status}`);
  r = await get(`/api/fund/facilities/${FID}/loads`, tok(UID, 'director'));
  const served = r.body.monthly;
  ok('a director gets it, beside the loads', r.status === 200 && !!served && Array.isArray(served.months) && Array.isArray(r.body.data), `${r.status}`);
  ok('worked out on the stored register, not on an assumption', served && served.advanced_assumed === false && served.advances === 2);
  const want = svc.monthly(LOADS, TWO, served ? served.as_at : TODAY);
  const sn = served && served.months.find(m => m.month === '2026-11');
  ok('November as the hand-worked table has it: R1 750,64 on an average of R165 323,33', !!sn && sn.margin_paid === 1750.64 && sn.advanced_average === 165323.33 && near(sn.return_month, 0.010589), JSON.stringify(sn));
  ok('and every month matches the calculation, to the day it was asked', JSON.stringify(served.months) === JSON.stringify(want.months));

  /* ── the two screens agree ── */
  console.log('\nand it agrees with the rate offered to the notice account');
  await db.query('DELETE FROM stl_facility_deposits WHERE facility_id = $1', [FID]);
  r = await get(`/api/fund/facilities/${FID}/loads`, tok(UID, 'director'));
  ok('with no register stored it falls back to today\'s capital, and says so', r.body.monthly.advanced_assumed === true && r.body.monthly.months[0].advanced === 141990);
  for (const ym of ['2026-10', '2026-11', '2026-12']) {
    const theirs = await rate.facilityMonth(db, { facilityId: FID, month: ym });
    const ours = r.body.monthly.months.find(m => m.month === ym);
    ok(`${ym}: the same margin, the same number of loads, the same return`, !!ours && theirs.realised === ours.margin_paid && theirs.loads === ours.loads && near(theirs.raw, ours.return_month, 0.000002),
       `notice account ${theirs.realised} / ${theirs.loads} / ${theirs.raw} — this view ${ours && ours.margin_paid} / ${ours && ours.loads} / ${ours && ours.return_month}`);
  }
  ok('both use one rule for which month a load is in', /COALESCE\(payout_date, date_buyer_paid\)/.test(read('server/services/noticeFundRate.js')) && /_asIsoDay\(l\.payout_date\) \|\| _asIsoDay\(l\.date_buyer_paid\)/.test(read('server/services/grainFacility.js')));

  await clean();

  } catch (e) {
    fail++; console.log(`  ✗ the check could not run\n      ${e.stack || e.message}`);
  } finally {
    if (srv) srv.close();
    if (db) await db.end().catch(() => {});
    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
  }
})();
