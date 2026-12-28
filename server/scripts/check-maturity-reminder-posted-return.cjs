#!/usr/bin/env node
/* A maturity reminder shows the return that has been posted on the product.
 *
 * REPORTED BY A DIRECTOR, 28 December 2026, with the email attached:
 *
 *   3-Day Maturity Reminder
 *   Pool            Short Term Investment - July 2026
 *   Principal       R17 490,97
 *   Target Return   Pending maturity
 *   Maturity Date   31 December 2026
 *
 * "The maturity email does not show the return and the return has been
 * posted on the product."
 *
 * WHERE IT CAME FROM. Returns are posted on the PRODUCT — the pool's
 * actual_rate — and not on each investment, whose own actual_return is
 * written only when it is paid out. The portal reads the pool's rate
 * (Utils.postedReturn) and the payout reads it (maturityCron's
 * postedReturnFor). The three reminder emails read the investment alone. So
 * for the whole of the period a reminder covers, a posted return could not
 * reach it: a client with no projection on file was told "Pending maturity",
 * and one WITH a projection was quoted the projection — the wrong number,
 * and worse for looking like the right one.
 *
 * An earlier fix (check-maturity-return-pending) stopped these emails saying
 * R0,00. It was right about what an empty figure should read, and never
 * asked where a posted figure lives.
 *
 * ── WHAT IS ASSERTED ─────────────────────────────────────────────────
 *
 * The real job, against a real database, with the email captured on its way
 * to the mail provider — for each of the three reminders:
 *
 *   · a return posted on the product is in the email, in rands
 *   · it is the figure the payout would pay, by the payout's own rule
 *   · it is headed "Return", not "Target Return", and gives the rate as
 *     "for the period" — a pool's posted rate is not an annual one
 *   · a posted return beats a projection on file
 *   · with nothing posted it still reads "Pending maturity", never R0,00
 *   · an investment with no pool behind it does not break the run
 *   · where part of the return was paid on an anniversary (solar), the
 *     email says what has been paid and what is still due, because the
 *     payout takes the one off the other
 *
 * Run: node server/scripts/check-maturity-reminder-posted-return.cjs
 *      (needs DATABASE_URL)
 */
'use strict';

const path = require('path');
const fs   = require('fs');
const ROOT = path.join(__dirname, '..', '..');

if (!process.env.DATABASE_URL) {
  console.log('  SKIP  DATABASE_URL not set — see the header of this file');
  process.exit(0);
}

let pass = 0, fail = 0;
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}${detail ? `\n      ${detail}` : ''}`); }
};

process.env.RESEND_API_KEY = 'check-maturity-reminder-posted-return';
process.env.BASE_URL = 'https://platform.svcapital.co.za';
const sent = [];
const realFetch = global.fetch;
global.fetch = async (url, opts) => {
  if (!String(url).includes('api.resend.com')) return realFetch(url, opts);
  try { sent.push(JSON.parse(opts.body)); } catch (_) { sent.push({ raw: opts && opts.body }); }
  return { ok: true, status: 200, json: async () => ({ id: 'stub' }), text: async () => '{}' };
};

const pool = require(path.join(ROOT, 'server', 'db', 'pool'));
const cron = require(path.join(ROOT, 'server', 'jobs', 'maturityCron.js'));

/* Money carries a non-breaking space; compared with an ordinary one. */
const clean = s => String(s || '').replace(/\u00a0|\u202f/g, ' ');
const to = addr => sent.filter(m => [].concat(m.to || []).includes(addr));
/* The box of label/value rows, as [label, value] pairs. */
const rowsOf = html => [...clean(html).matchAll(/<span class="lbl"[^>]*>([\s\S]*?)<\/span>\s*<span class="val[^"]*">([\s\S]*?)<\/span>\s*<\/div>/g)]
  .map(m => [m[1].replace(/<[^>]+>/g, '').trim(), m[2].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()]);
const cell = (html, label) => { const r = rowsOf(html).find(x => x[0] === label); return r ? r[1] : null; };

const PRINCIPAL = 17490.97;            // the investment in the director's email
const RATE = 0.0213;                   // 2.13% for the pool's period
const POSTED = Math.round(PRINCIPAL * RATE * 100) / 100;      // 372.56

async function seed() {
  await pool.query(`DELETE FROM transactions WHERE investor_id LIKE 'INV-RMD%'`);
  await pool.query(`DELETE FROM investments  WHERE investor_id LIKE 'INV-RMD%'`);
  await pool.query(`DELETE FROM investors    WHERE id LIKE 'INV-RMD%'`);
  await pool.query(`DELETE FROM investment_pools WHERE id LIKE 'POOL-RMD%'`);

  const mkPool = (id, name, rate) => pool.query(`
    INSERT INTO investment_pools (id, name, product_type, status, annual_rate, actual_rate, term_months,
                                  start_date, end_date, maturity_date, min_investment, current_invested, raised_amount)
    VALUES ($1,$2,'short_term','active',0.19,$3,5, CURRENT_DATE - 150, CURRENT_DATE - 120, CURRENT_DATE + 3, 500, 100000, 100000)`, [id, name, rate]);
  await mkPool('POOL-RMD-POSTED', 'Short Term Investment - July 2026', RATE);
  await mkPool('POOL-RMD-NONE',   'Short Term Investment - August 2026', 0);
  await mkPool('POOL-RMD-SOLAR',  'Solar - 2023', 0.30);

  const mk = async (tag, first, poolId, poolName, { amount = PRINCIPAL, days = 3, expected = null, actual = null } = {}) => {
    const id = `INV-RMD-${tag}`;
    await pool.query(`INSERT INTO investors (id, first_name, last_name, email, status, wallet_balance, total_returns)
                      VALUES ($1,$2,'Reminder',$3,'active',0,0) ON CONFLICT (id) DO NOTHING`, [id, first, `${tag.toLowerCase()}@rmd.example.test`]);
    await pool.query(`INSERT INTO investments (id, investor_id, pool_id, pool_name, amount, status, start_date, end_date,
                                               annual_rate, term_months, expected_return, actual_return, product_type)
                      VALUES ($1,$2,$3,$4,$5,'active', CURRENT_DATE - 150, NOW() + ($6 || ' days')::interval, 0.19, 5, $7, $8, 'short_term')`,
      [`INVST-RMD-${tag}-${days}-${Math.round(amount)}`, id, poolId, poolName, amount, String(days), expected, actual]);
    return `${tag.toLowerCase()}@rmd.example.test`;
  };
  /* Paid the way anniversaryReturns pays: through the ledger, under the
     reference its own paidSoFar looks for. */
  const paidOnAnniversary = async (invId, investorId, year, amount, status) => {
    const { recordTransaction, systemActor } = require(path.join(ROOT, 'server', 'services', 'ledger'));
    await recordTransaction(pool, { investorId, type: 'payout', amount, reference: `ANN-${invId}-Y${year}`,
      description: `Year ${year} distribution`, investmentId: invId, status }, systemActor('check'), { onConflict: 'reference' });
  };
  const made = await build();
  await paidOnAnniversary('INVST-RMD-SOLAR-3-100000', 'INV-RMD-SOLAR', 1, 9000);
  await paidOnAnniversary('INVST-RMD-SOLAR-3-100000', 'INV-RMD-SOLAR', 2, 9500.5);
  /* One that did not go through must not be counted as paid. */
  await paidOnAnniversary('INVST-RMD-SOLAR-3-100000', 'INV-RMD-SOLAR', 3, 4000, 'failed');
  /* And another client's anniversary is not this one's. */
  await paidOnAnniversary('INVST-RMD-OTHER-3-1', 'INV-RMD-BOTH', 1, 777);
  return made;

  async function build() { return {
    /* The case reported: nothing on the investment, the return on the product. */
    posted:     await mk('POSTED', 'Zwide', 'POOL-RMD-POSTED', 'Short Term Investment - July 2026'),
    /* A stored zero is what the column defaults to; it must behave as empty. */
    postedZero: await mk('ZERO', 'Naledi', 'POOL-RMD-POSTED', 'Short Term Investment - July 2026', { amount: 10000, expected: 0, actual: 0 }),
    /* A projection on file AND a posted product return: posted must win. */
    both:       await mk('BOTH', 'Sipho', 'POOL-RMD-POSTED', 'Short Term Investment - July 2026', { amount: 100000, expected: 6000 }),
    /* Nothing posted anywhere. */
    none:       await mk('NONE', 'Thandi', 'POOL-RMD-NONE', 'Short Term Investment - August 2026'),
    /* A projection, nothing posted: still a target. */
    target:     await mk('TARGET', 'Bongani', 'POOL-RMD-NONE', 'Short Term Investment - August 2026', { amount: 50000, expected: 6250.5 }),
    /* Written on the investment itself: counts, whatever the product says. */
    own:        await mk('OWN', 'Lerato', 'POOL-RMD-NONE', 'Short Term Investment - August 2026', { amount: 20000, actual: 1500 }),
    /* No pool behind it at all. */
    orphan:     await mk('ORPHAN', 'Kabelo', null, 'An old import', { amount: 8000 }),
    /* A solar holding: 30% for the whole term, of which two years have
       already been paid on their anniversaries. */
    solar:      await mk('SOLAR', 'Nomsa', 'POOL-RMD-SOLAR', 'Solar - 2023', { amount: 100000 }),
    /* Thirty days out, for the earlier reminder. */
    thirty:     await mk('THIRTY', 'Ayanda', 'POOL-RMD-POSTED', 'Short Term Investment - July 2026', { amount: 40000, days: 30 }),
    thirtyNone: await mk('THIRTYN', 'Mpho', 'POOL-RMD-NONE', 'Short Term Investment - August 2026', { amount: 40000, days: 30 }),
  }; }
}

(async () => {
  try {
    const { rows: [has] } = await pool.query(`SELECT to_regclass('public.investments') IS NOT NULL AND to_regclass('public.investment_pools') IS NOT NULL AS ok`);
    if (!has.ok) { console.log('  SKIP  schema not migrated'); await pool.end(); process.exit(0); }
    const who = await seed();

    /* ═══ the 3-day reminder — the email that was reported ═══════════════ */
    console.log('\nthe 3-day reminder');
    const quiet = console.log; console.log = () => {};
    try { await cron.runMaturityAlerts(); } finally { console.log = quiet; }
    await new Promise(r => setTimeout(r, 200));

    const three = a => to(a).find(m => /matures in 3 days/.test(m.subject || ''));
    let m = three(who.posted);
    ok('the client in the report is sent it', !!m, `${to(who.posted).length} email(s) to them`);
    const h = m ? m.html : '';
    ok('IT SHOWS THE RETURN POSTED ON THE PRODUCT: R372,56 on R17 490,97', cell(h, 'Return') === 'R372,56', JSON.stringify(rowsOf(h)));
    ok('  which is the principal times the product\'s posted rate, to the cent', POSTED === 372.56 && cell(h, 'Return') === 'R' + POSTED.toFixed(2).replace('.', ','));
    ok('  and no longer says "Pending maturity"', !/Pending maturity/.test(h));
    ok('  it is headed "Return" — a posted return is not a target', cell(h, 'Target Return') === null && /<span class="lbl">Return<\/span>/.test(h));
    ok('  the rate is given, and as a rate for the period, not a year', cell(h, 'Return rate') === '2.13% for the period', JSON.stringify(cell(h, 'Return rate')));
    ok('  the rest of the box is as it was', cell(h, 'Pool') === 'Short Term Investment - July 2026' && cell(h, 'Principal') === 'R17 490,97' && !!cell(h, 'Maturity Date'));
    ok('  the plain-text copy carries it too', /return R372,56 \(2\.13% for the period\)/.test(clean(m && m.text)), clean(m && m.text).slice(0, 220));
    ok('  and R0,00 appears nowhere', !/R0,00/.test(clean(h)));

    m = three(who.postedZero);
    ok('a stored zero on the investment is an empty column, not a return of nothing: R213,00 on R10 000,00', !!m && cell(m.html, 'Return') === 'R213,00', m && JSON.stringify(rowsOf(m.html)));

    m = three(who.both);
    ok('A POSTED RETURN BEATS THE PROJECTION ON FILE: R2 130,00, not the R6 000,00 projected', !!m && cell(m.html, 'Return') === 'R2 130,00' && !/6 000,00/.test(clean(m.html)), m && JSON.stringify(rowsOf(m.html)));

    m = three(who.none);
    ok('with nothing posted anywhere it still reads "Target Return: Pending maturity"', !!m && cell(m.html, 'Target Return') === 'Pending maturity' && cell(m.html, 'Return') === null, m && JSON.stringify(rowsOf(m.html)));
    ok('  with no rate row, and no R0,00', !!m && cell(m.html, 'Return rate') === null && !/R0,00/.test(clean(m.html)));

    m = three(who.target);
    ok('a projection with nothing posted is still called a target: R6 250,50', !!m && cell(m.html, 'Target Return') === 'R6 250,50' && cell(m.html, 'Return') === null && cell(m.html, 'Return rate') === null);

    m = three(who.own);
    ok('a return written on the investment itself counts, whatever the product says: R1 500,00', !!m && cell(m.html, 'Return') === 'R1 500,00' && cell(m.html, 'Return rate') === '7.50% for the period', m && JSON.stringify(rowsOf(m.html)));

    m = three(who.orphan);
    ok('an investment with no pool behind it is still reminded, as pending', !!m && cell(m.html, 'Target Return') === 'Pending maturity');

    /* ═══ part already paid ═════════════════════════════════════════════ */
    console.log('\nwhere part of the return was paid on an anniversary');
    {
      m = three(who.solar);
      const sh = m ? m.html : '';
      ok('the whole-term return is shown: R30 000,00 on R100 000,00', cell(sh, 'Return') === 'R30 000,00' && cell(sh, 'Return rate') === '30.00% for the period', JSON.stringify(rowsOf(sh)));
      /* 9 000,00 + 9 500,50 completed; the failed 4 000,00 is not money paid */
      ok('WITH WHAT HAS ALREADY BEEN PAID: R18 500,50', cell(sh, 'Already paid to you') === 'R18 500,50', JSON.stringify(cell(sh, 'Already paid to you')));
      ok('AND WHAT IS STILL DUE, which is what the payout will pay: R11 499,50', cell(sh, 'Return due at maturity') === 'R11 499,50', JSON.stringify(cell(sh, 'Return due at maturity')));
      ok('  the plain-text copy says the same', /return R30 000,00 \(30\.00% for the period\), of which R18 500,50 has already been paid to you and R11 499,50 is due at maturity/.test(clean(m && m.text)), clean(m && m.text).slice(0, 300));
      ok('a client paid nothing early sees neither row', cell(h, 'Already paid to you') === null && cell(h, 'Return due at maturity') === null);
      ok('nor does another client\'s anniversary show on theirs', cell(three(who.both).html, 'Already paid to you') === null);
      const email = require(path.join(ROOT, 'server', 'services', 'email.js'));
      const n = sent.length;
      await email.sendMaturity3DayAlert({ email: 'over@rmd.example.test', first_name: 'Over' }, { poolName: 'P', amount: 1000, postedReturn: 100, alreadyPaid: 140, endDate: '2026-12-31' });
      ok('more paid than posted leaves nothing due — never a negative amount', cell(sent[n].html, 'Return due at maturity') === 'R0,00' && !/-/.test(cell(sent[n].html, 'Return due at maturity')), JSON.stringify(rowsOf(sent[n].html)));
      await email.sendMaturity3DayAlert({ email: 'over@rmd.example.test', first_name: 'Over' }, { poolName: 'P', amount: 1000, expectedReturn: 80, alreadyPaid: 50, endDate: '2026-12-31' });
      ok('and with nothing posted there is no "already paid" arithmetic on a target', cell(sent[n + 1].html, 'Target Return') === 'R80,00' && cell(sent[n + 1].html, 'Already paid to you') === null);
    }

    /* ═══ the 30-day reminder ════════════════════════════════════════════ */
    console.log('\nthe 30-day reminder');
    const thirty = a => to(a).find(x => /matures in \d+ days/.test(x.subject || '') && !/in 3 days/.test(x.subject || ''));
    m = thirty(who.thirty);
    ok('it is sent', !!m, sent.map(x => x.subject).join(' | ').slice(0, 300));
    ok('IT SHOWS THE POSTED RETURN TOO: R852,00 on R40 000,00', !!m && cell(m.html, 'Return') === 'R852,00' && cell(m.html, 'Return rate') === '2.13% for the period', m && JSON.stringify(rowsOf(m.html)));
    m = thirty(who.thirtyNone);
    ok('and "Pending maturity" where nothing is posted', !!m && cell(m.html, 'Target Return') === 'Pending maturity');

    /* ═══ it is the figure the payout pays ═══════════════════════════════ */
    console.log('\nit is the figure the payout would pay');
    {
      const CRON = fs.readFileSync(path.join(ROOT, 'server/jobs/maturityCron.js'), 'utf8');
      const alerts = CRON.slice(CRON.indexOf('async function runMaturityAlerts'), CRON.indexOf('async function runMonthlyMaturityReminder'));
      const monthly = CRON.slice(CRON.indexOf('async function runMonthlyMaturityReminder'), CRON.indexOf('Boot-time catch-up'));
      const helper = CRON.slice(CRON.indexOf('async function reminderReturnFor'), CRON.indexOf('Advance maturity alerts'));
      ok('one helper works it out, from the payout\'s own postedReturnFor and its own count of what is already paid', /const posted = postedReturnFor\(inv\)/.test(helper) && /annualReturns\.paidSoFar\(pool, inv\.id\)/.test(helper));
      ok('both reminders hand over what it says', (alerts.match(/const ret = await reminderReturnFor\(inv\)/g) || []).length === 2 && (alerts.match(/postedReturn: ret\.posted, alreadyPaid: ret\.alreadyPaid/g) || []).length === 2);
      ok('and read the product\'s rate the way the payout query does', (alerts.match(/LEFT JOIN investment_pools p ON p\.id = i\.pool_id/g) || []).length === 2 && (alerts.match(/p\.actual_rate AS pool_actual_rate/g) || []).length === 2);
      ok('the monthly summary does the same', /LEFT JOIN investment_pools p ON p\.id = i\.pool_id/.test(monthly) && /await reminderReturnFor\(row\)/.test(monthly) && /posted_return: ret\.posted, already_paid: ret\.alreadyPaid/.test(monthly));
      ok('there is one such rule in the job, not a second written for the emails', (CRON.match(/function postedReturnFor/g) || []).length === 1);
      const EMAIL = fs.readFileSync(path.join(ROOT, 'server/services/email.js'), 'utf8');
      ok('the email service works out no posted return of its own from a rate', !/pool_actual_rate|actual_rate/.test(EMAIL.slice(EMAIL.indexOf('function _returnRow'), EMAIL.indexOf('/* ── 5. Investment matured'))));
    }

    /* ═══ once each ══════════════════════════════════════════════════════ */
    console.log('\nand each is still sent once');
    {
      const before = sent.length;
      console.log = () => {};
      try { await cron.runMaturityAlerts(); } finally { console.log = quiet; }
      ok('a second run the same day sends none of them again', sent.length === before, `${sent.length - before} more`);
      const { rows } = await pool.query(`SELECT COUNT(*)::int AS n FROM investments WHERE investor_id LIKE 'INV-RMD%' AND maturity_3day_alert_sent_at IS NOT NULL`);
      ok('the eight 3-day reminders are marked as sent', rows[0].n === 8, `${rows[0].n}`);
    }

    /* ═══ the monthly summary ════════════════════════════════════════════ */
    console.log('\nthe monthly summary');
    {
      /* One client with a posted and an unposted investment; one with two posted. */
      await pool.query(`INSERT INTO investments (id, investor_id, pool_id, pool_name, amount, status, start_date, end_date, annual_rate, term_months, expected_return, actual_return, product_type)
                        VALUES ('INVST-RMD-POSTED-B','INV-RMD-POSTED','POOL-RMD-NONE','Short Term Investment - August 2026',5000,'active',CURRENT_DATE - 150, NOW() + interval '20 days',0.19,5,NULL,NULL,'short_term'),
                               ('INVST-RMD-BOTH-B','INV-RMD-BOTH','POOL-RMD-POSTED','Short Term Investment - July 2026',50000,'active',CURRENT_DATE - 150, NOW() + interval '20 days',0.19,5,NULL,NULL,'short_term')`);
      sent.length = 0;
      console.log = () => {};
      try { await cron.runMonthlyMaturityReminder(); } finally { console.log = quiet; }
      await new Promise(r => setTimeout(r, 200));
      const mixed = to(who.posted)[0], all = to(who.both)[0], none = to(who.none)[0];
      const flat = x => clean(x && x.html).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
      ok('it is sent to each client with something maturing', !!mixed && !!all && !!none);
      ok('A POSTED RETURN SHOWS ON ITS ROW: R372,56, with its rate', /Return R372,56 \(2\.13% for the period\)/.test(flat(mixed)), flat(mixed).slice(0, 400));
      ok('  beside a row still pending', /Target Return Pending maturity/.test(flat(mixed)));
      /* What it adds up is one posted return, so it is a return; the pending
         one is not in it, and the line underneath says so. */
      ok('  the total adds what is known — a posted return — and says one is left out', /Total Return R372,56/.test(flat(mixed)) && !/Total Target Return/.test(flat(mixed)) && /1 of these is still to be calculated/.test(flat(mixed)), flat(mixed).slice(-420));
      /* 100 000 × 2.13% + 50 000 × 2.13% = 2 130,00 + 1 065,00 */
      ok('where every figure is posted the total is a return, not a target: R3 195,00', /Total Return R3 195,00/.test(flat(all)) && !/Total Target Return/.test(flat(all)) && !/6 000,00/.test(flat(all)), flat(all).slice(-380));
      ok('where nothing is posted it is all still pending, and says why', /Total Target Return Pending maturity/.test(flat(none)) && /posted closer to maturity/.test(flat(none)));
      ok('and no summary prints R0,00', sent.every(x => !/R0,00/.test(clean(x.html))));
      const sol = flat(to(who.solar)[0]);
      ok('a return partly paid already says so on its row: R18 500,50 paid, R11 499,50 due', /Return R30 000,00 \(30\.00% for the period\) Already paid to you R18 500,50 R11 499,50 due at maturity/.test(sol), sol.slice(0, 500));
      ok('and a row with nothing paid early carries no such line', !/Already paid to you/.test(flat(all)));
    }

    /* ═══ the service, on its own ════════════════════════════════════════ */
    console.log('\nthe email by itself');
    {
      const email = require(path.join(ROOT, 'server', 'services', 'email.js'));
      const INV = { email: 'solo@rmd.example.test', first_name: 'Solo' };
      sent.length = 0;
      await email.sendMaturity3DayAlert(INV, { poolName: 'P', amount: 1000, expectedReturn: 80, actualReturn: null, postedReturn: 0, endDate: '2026-12-31' });
      ok('a posted figure of nought is "not posted", and the projection shows as a target', cell(sent[0].html, 'Target Return') === 'R80,00' && cell(sent[0].html, 'Return') === null);
      await email.sendMaturity3DayAlert(INV, { poolName: 'P', amount: 1000, expectedReturn: 80, actualReturn: -25, postedReturn: null, endDate: '2026-12-31' });
      ok('a loss recorded on the investment is a real figure, shown as the return with no rate dressed on it', /25/.test(cell(sent[1].html, 'Return') || '') && cell(sent[1].html, 'Return rate') === null, JSON.stringify(rowsOf(sent[1].html)));
      await email.sendMaturity3DayAlert(INV, { poolName: 'P', amount: 0, expectedReturn: null, actualReturn: null, postedReturn: 50, endDate: '2026-12-31' });
      ok('with no principal to divide by there is a return and no rate — not NaN, not infinity', cell(sent[2].html, 'Return') === 'R50,00' && cell(sent[2].html, 'Return rate') === null && !/NaN|Infinity/.test(sent[2].html));
      await email.sendMaturity3DayAlert(INV, { poolName: 'P', amount: 1000, endDate: '2026-12-31' });
      ok('a caller that passes no return at all still gets a sound email', cell(sent[3].html, 'Target Return') === 'Pending maturity');
    }

    await pool.query(`DELETE FROM transactions WHERE investor_id LIKE 'INV-RMD%'`);
    await pool.query(`DELETE FROM investments  WHERE investor_id LIKE 'INV-RMD%'`);
    await pool.query(`DELETE FROM investors    WHERE id LIKE 'INV-RMD%'`);
    await pool.query(`DELETE FROM investment_pools WHERE id LIKE 'POOL-RMD%'`);
  } catch (err) {
    fail++; console.log(`  ✗ threw\n      ${err.stack || err.message}`);
  } finally {
    console.log(`\n${pass} passed, ${fail} failed`);
    await pool.end().catch(() => {});
    process.exit(fail ? 1 : 0);
  }
})();
