#!/usr/bin/env node
/* A return nobody has worked out yet is not R0,00.
 *
 * REPORTED BY A CLIENT. The automated maturity reminders printed
 *
 *   Target Return    R0,00
 *
 * for every investment whose return had not been posted — which, for most
 * of these products, is every investment until close to maturity, because
 * the figure is only calculated then. A client reads R0,00 as "this has
 * earned nothing". The email meant "we do not know yet". Those are
 * opposite statements and only one of them was on the page.
 *
 * WHERE IT CAME FROM. The cron passed `inv.expected_return || 0`, so a
 * NULL became a number before the template could ask whether there was a
 * figure at all. Nothing downstream could tell an unposted return from a
 * posted zero, because by then they were the same value.
 *
 * ── WHAT IS ASSERTED ─────────────────────────────────────────────────
 *
 * The rendered email, captured on its way to Resend, for each of the
 * three reminders — because a regex over the template still matches
 * after the call that uses it has gone.
 *
 *   · no reminder ever prints R0,00 against a return
 *   · an unposted return reads "Pending maturity"
 *   · a posted one prints, and a posted ACTUAL beats the projection
 *   · a loss still prints, because a negative return is a real figure
 *   · the monthly total adds only what is known, and says so
 *
 * Run: node server/scripts/check-maturity-return-pending.cjs
 */
'use strict';

const path = require('path');
const ROOT = path.join(__dirname, '..', '..');

let pass = 0, fail = 0;
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}${detail ? `\n      ${detail}` : ''}`); }
};

process.env.RESEND_API_KEY = 'check-maturity-return-pending';
process.env.BASE_URL = 'https://platform.svcapital.co.za';
const sent = [];
global.fetch = async (url, opts) => {
  try { sent.push(JSON.parse(opts.body)); } catch (_) { sent.push({ raw: opts && opts.body }); }
  return { ok: true, status: 200, json: async () => ({ id: 'stub' }), text: async () => '{}' };
};

const email = require(path.join(ROOT, 'server', 'services', 'email.js'));
const INVESTOR = { email: 'client@example.test', first_name: 'Thandi' };
const last = () => sent[sent.length - 1] || {};
/* The money figures carry a non-breaking space, so every assertion that
   looks at one would be comparing against a character nobody can see. */
const html = () => String(last().html || '').replace(/ /g, ' ');

/* The row this is all about: the label, and whatever sits beside it. */
/* Headed "Target Return" while the figure is a projection or not yet
   known, and "Return" once one has been posted — see
   check-maturity-reminder-posted-return, which is about that difference.
   This check is about what the cell says, under either heading. */
function returnCell(markup) {
  const m = /<span class="lbl">(?:Target )?Return<\/span>\s*<span class="val green">([^<]*)<\/span>/.exec(markup);
  return m ? m[1].trim() : null;
}

(async () => {
  try {
    console.log('\nthe 30-day reminder');
    {
      await email.sendMaturityAlert(INVESTOR, {
        poolName: 'Short Term Investment - June 2026', amount: 50000,
        expectedReturn: null, actualReturn: null,
        endDate: '2026-11-30', daysLeft: 30 });
      ok('AN UNPOSTED RETURN READS "Pending maturity", NOT R0,00',
         returnCell(html()) === 'Pending maturity', JSON.stringify(returnCell(html())));
      ok('  and R0,00 appears nowhere in the email at all',
         !/R0,00/.test(html()), 'the figure a client reads as "it earned nothing"');

      await email.sendMaturityAlert(INVESTOR, {
        poolName: 'P', amount: 50000, expectedReturn: 0, actualReturn: null,
        endDate: '2026-11-30', daysLeft: 30 });
      ok('A STORED ZERO IS ALSO TREATED AS NOT YET WORKED OUT',
         returnCell(html()) === 'Pending maturity',
         JSON.stringify(returnCell(html())) + ' — there is no product with a '
         + 'target return of exactly R0,00, so a zero there is a blank');

      await email.sendMaturityAlert(INVESTOR, {
        poolName: 'P', amount: 50000, expectedReturn: 6250.5, actualReturn: null,
        endDate: '2026-11-30', daysLeft: 30 });
      ok('a projected return prints as normal',
         returnCell(html()) === 'R6 250,50', JSON.stringify(returnCell(html())));

      await email.sendMaturityAlert(INVESTOR, {
        poolName: 'P', amount: 50000, expectedReturn: 6250.5, actualReturn: 7010.25,
        endDate: '2026-11-30', daysLeft: 30 });
      ok('AND A POSTED ACTUAL BEATS THE PROJECTION',
         returnCell(html()) === 'R7 010,25',
         JSON.stringify(returnCell(html())) + ' — once the real figure is in, '
         + 'that is the one the client is owed');

      await email.sendMaturityAlert(INVESTOR, {
        poolName: 'P', amount: 50000, expectedReturn: null, actualReturn: -120,
        endDate: '2026-11-30', daysLeft: 30 });
      ok('and a loss is a real figure, so it still prints',
         /-120|120/.test(returnCell(html()) || '') && returnCell(html()) !== 'Pending maturity',
         JSON.stringify(returnCell(html())));
    }

    console.log('\nand the 3-day reminder, which had the same row');
    {
      await email.sendMaturity3DayAlert(INVESTOR, {
        poolName: 'P', amount: 50000, expectedReturn: null, actualReturn: null,
        endDate: '2026-11-30' });
      ok('AN UNPOSTED RETURN READS "Pending maturity" HERE TOO',
         returnCell(html()) === 'Pending maturity', JSON.stringify(returnCell(html())));
      ok('  and no R0,00', !/R0,00/.test(html()));

      await email.sendMaturity3DayAlert(INVESTOR, {
        poolName: 'P', amount: 50000, expectedReturn: 1000, actualReturn: 1100,
        endDate: '2026-11-30' });
      ok('and the posted figure prints', returnCell(html()) === 'R1 100,00',
         JSON.stringify(returnCell(html())));
    }

    console.log('\nand the monthly summary, per investment and in its total');
    {
      await email.sendMonthlyMaturitySummary(INVESTOR, [
        { pool_name: 'A', amount: 10000, expected_return: null, actual_return: null, end_date: '2026-12-20' },
        { pool_name: 'B', amount: 20000, expected_return: null, actual_return: null, end_date: '2026-12-28' },
      ]);
      let h = html();
      ok('EVERY ROW PENDING MEANS NO R0,00 ANYWHERE', !/R0,00/.test(h),
         'the reported email was this one: every row a zero');
      ok('  each row reads "Pending maturity"',
         (h.match(/Pending maturity/g) || []).length >= 2,
         `${(h.match(/Pending maturity/g) || []).length} found`);
      ok('  AND THE TOTAL DOES NOT ADD THEM UP AS ZERO',
         /Total Target Return<\/strong><\/span>\s*<span class="val green"><strong>Pending maturity/.test(h)
         || /Total Target Return[\s\S]{0,120}Pending maturity/.test(h),
         'a total of R0,00 is the same lie with a total’s authority');
      ok('  and it says why there is no figure',
         /calculated and posted closer to maturity/.test(h), h.slice(0, 160));

      await email.sendMonthlyMaturitySummary(INVESTOR, [
        { pool_name: 'A', amount: 10000, expected_return: 900, actual_return: null, end_date: '2026-12-20' },
        { pool_name: 'B', amount: 20000, expected_return: null, actual_return: null, end_date: '2026-12-28' },
      ]);
      h = html();
      ok('A MIXED MONTH TOTALS ONLY WHAT IS KNOWN',
         /Total Target Return[\s\S]{0,140}R900,00/.test(h),
         'summing the pending one as zero understates the total and looks '
         + 'like a figure rather than a gap');
      ok('  and says how many it left out',
         /1 of these is still to be calculated/.test(h), h.slice(0, 200));
      ok('  while the pending row still reads Pending maturity',
         /Pending maturity/.test(h));
      ok('  and no R0,00 crept in', !/R0,00/.test(h));

      /* A POSTED ACTUAL WITH NO PROJECTION BEHIND IT. This is the only
         shape in which the old total and the new one differ: summing
         `expected_return || 0` counts a posted R1 500,00 as nothing,
         because the projection was never filled in. Without this case
         the mixed month above totals the same either way and says
         nothing about which rule is in force. */
      await email.sendMonthlyMaturitySummary(INVESTOR, [
        { pool_name: 'A', amount: 10000, expected_return: null, actual_return: 1500, end_date: '2026-12-20' },
        { pool_name: 'B', amount: 20000, expected_return: 600,  actual_return: null, end_date: '2026-12-28' },
      ]);
      h = html();
      ok('A POSTED RETURN COUNTS TOWARDS THE TOTAL EVEN WITH NO PROJECTION',
         /Total Target Return[\s\S]{0,140}R2 100,00/.test(h),
         'R1 500,00 posted + R600,00 projected = R2 100,00; summing the '
         + 'projection alone would have counted the posted one as nothing');
      ok('  and nothing is reported as pending',
         !/Pending maturity/.test(h) && !/still to be calculated/.test(h),
         'both have a figure');
    }

    console.log('\nand the cron hands over what the email needs to tell them apart');
    {
      const CRON = require('fs').readFileSync(
        path.join(ROOT, 'server/jobs/maturityCron.js'), 'utf8');
      ok('IT NO LONGER COERCES A MISSING RETURN TO ZERO',
         !/expectedReturn: inv\.expected_return \|\| 0/.test(CRON),
         '`|| 0` makes a NULL into a number before anything can ask whether '
         + 'there was a figure — which is where R0,00 came from');
      ok('and it passes the posted return as well',
         (CRON.match(/actualReturn: inv\.actual_return/g) || []).length === 2,
         'both reminders need it, or a posted figure shows as the projection');
    }
  } catch (e) {
    fail++;
    console.log(`  ✗ threw\n      ${e.stack || e.message}`);
  } finally {
    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
  }
})();
