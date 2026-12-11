#!/usr/bin/env node
/* The admins are told when solar distributions reach clients' wallets.
 *
 * ASKED FOR:
 *   "Could you please set up notifications for when Solar Clients' wallets
 *    are credited with their yearly distributions? Currently, I have to
 *    manually check each client's account to ensure that the funds have been
 *    transferred."
 *   "notification should be sent via email to all the admin users on the
 *    platform"
 *
 * WHAT WAS THERE: nothing. The daily job credited wallets and wrote a count
 * to the server's console; a director distributing from the admin console saw
 * a total on their own screen. To know that a client had been paid, somebody
 * opened that client.
 *
 * WHAT IS HELD, by running real distributions through the real daily job and
 * the real console route against a real database, with only the mail
 * provider's HTTP endpoint replaced so that what would have been sent can be
 * read:
 *
 *  - WHO IS TOLD. "All the admin users" is everybody who can use the Admin
 *    Console: active staff whose sign-in role works out as admin or director
 *    — by title, by level, or by being granted the Admin Console app — and
 *    admin or director login accounts. Decided by the same function the
 *    sign-in path uses, so the list and the door cannot disagree. Nobody
 *    twice, nobody who has been deactivated, and never nobody at all.
 *  - WHAT THEY ARE TOLD. Each client credited, the investment and year, the
 *    amount, and the wallet balance after it — which is the thing that was
 *    being checked by hand, and is asserted here against the database.
 *  - WHAT DID NOT HAPPEN. A payment that failed, and an anniversary that fell
 *    due with no rate posted, are in the same email. A notice that only ever
 *    reports success leaves the other answer to be found the old way.
 *  - WHEN THEY ARE NOT TOLD. A run that paid nothing and found nothing new
 *    sends nothing. An unposted rate is reported on the day the anniversary
 *    arrives, not every day after.
 *  - THE MONEY DOES NOT WAIT FOR THE MAIL. With the provider down, every
 *    wallet is still credited and the run still completes.
 *
 * Requires DATABASE_URL (run-checks gives each check its own cloned database).
 *
 * Run: node server/scripts/check-solar-distribution-notice.cjs
 */
'use strict';

const path = require('path');
const fs   = require('fs');
const http = require('http');

const ROOT = path.join(__dirname, '..', '..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

let pass = 0, fail = 0;
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}${detail ? `\n      ${detail}` : ''}`); }
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
/* Code with its comments removed: a sentence about what the code used to do
   is not the code doing it. */
const code = s => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
/* As a person reads the email: tags out, entities back, spaces ordinary. */
const plain = html => String(html).replace(/<style[\s\S]*?<\/style>/g, ' ').replace(/<[^>]+>/g, ' ')
  .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim();
const R = v => `R${Number(v).toLocaleString('en-ZA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`.replace(/\s+/g, ' ');

if (!process.env.DATABASE_URL) {
  console.log('  SKIP  DATABASE_URL not set — this check needs a scratch Postgres');
  process.exit(0);
}

process.env.JWT_SECRET     = process.env.JWT_SECRET || 'check-only-not-a-real-secret';
process.env.RESEND_API_KEY = 'check-only-not-a-real-key';
process.env.OPS_ALERT_EMAIL = 'ops-fallback@example.test';
delete process.env.SESSION_BINDING;

/* ── The mail provider. Everything up to the HTTP call is the real code. ── */
const outbox = [];
let providerDown = false;
const realFetch = global.fetch;
global.fetch = async (url, opts) => {
  if (!/api\.resend\.com/.test(String(url))) throw new Error('this check sends nothing anywhere else: ' + url);
  if (providerDown) throw new Error('connect ECONNREFUSED');
  const m = JSON.parse(opts.body);
  outbox.push({ to: m.to[0], subject: m.subject, html: m.html, text: m.text });
  return { ok: true, status: 200, json: async () => ({ id: 're_check_' + outbox.length }) };
};
const take = () => outbox.splice(0, outbox.length);

const XSS = '<img src=x onerror=alert(1)>Zed';
const DAY = '2026-09-15';
const at  = d => new Date(d + 'T10:00:00Z');

(async () => {
  const db = require(path.join(ROOT, 'server/db/pool'));
  let srv;
  const quiet = { log: console.log, error: console.error };
  const hush = () => { console.log = (...a) => { if (/^\s*(✓|✗)|passed|^\n/.test(String(a[0]))) quiet.log(...a); }; console.error = () => {}; };
  const loud = () => { console.log = quiet.log; console.error = quiet.error; };
  try {
    const staffRole = require(path.join(ROOT, 'server/services/staffRole'));
    const { adminRecipients } = require(path.join(ROOT, 'server/services/staffRecipients'));
    const { runAnniversaryReturns } = require(path.join(ROOT, 'server/jobs/anniversaryCron'));
    const jwt     = require(path.join(ROOT, 'server/node_modules/jsonwebtoken'));
    const express = require(path.join(ROOT, 'server/node_modules/express'));
    const cookieParser = require(path.join(ROOT, 'server/node_modules/cookie-parser'));

    /* ═══ 1. Who is an admin ═══════════════════════════════════════ */
    console.log('\nan admin user is whoever the sign-in path makes one');
    const role = (title, level, apps) => staffRole.effectiveRole({ role: title, level, app_access: apps });
    ok('by title', role('Compliance Officer', 'senior', ['employee']) === 'admin' && role('Finance Manager', 'lead') === 'admin');
    ok('by level', role('Analyst', 'executive', ['employee']) === 'director');
    ok('by being granted the Admin Console app, whatever the title', role('Analyst', 'junior', ['employee', 'admin']) === 'admin');
    ok('and not otherwise', role('Analyst', 'junior', ['employee']) === 'staff' && role('Analyst', 'junior', ['employee', 'fund']) === 'fund_manager'
       && !staffRole.isAdmin({ role: 'Analyst', level: 'junior', app_access: ['employee', 'fund'] }));
    const AUTH = code(read('server/routes/auth.js'));
    ok('the sign-in path uses that same function',
       /const \{ elevateRoleByApps, empToJwtRole \} = require\('\.\.\/services\/staffRole'\)/.test(AUTH)
       && /const jwtRole = elevateRoleByApps\(empToJwtRole\(emp\.role, emp\.level\), apps\)/.test(AUTH));
    ok('and keeps no copy of its own to drift from it',
       !/function\s+(elevateRoleByApps|empToJwtRole)\s*\(/.test(AUTH));

    /* ── The staff ── This database is this check's own. */
    await db.query(`UPDATE employees SET status = 'inactive' WHERE id NOT LIKE 'EMP-SD-%'`);
    await db.query(`UPDATE users SET is_active = false WHERE role IN ('admin','director')`);
    await db.query(`DELETE FROM employees WHERE id LIKE 'EMP-SD-%'`);
    await db.query(`DELETE FROM users WHERE email ILIKE '%@sd.example.test'`);
    const emp = (id, first, title, level, status, apps, email) => db.query(
      `INSERT INTO employees (id, first_name, last_name, email, role, level, status, pin_set, app_access)
       VALUES ($1,$2,'Staff',$3,$4,$5,$6,true,$7::TEXT[])`,
      [id, first, email === undefined ? `${first.toLowerCase()}@sd.example.test` : email, title, level, status, apps]);
    await emp('EMP-SD-1', 'Carol',  'Compliance Officer', 'senior',    'active',   ['employee']);
    await emp('EMP-SD-2', 'Busi',   'Analyst',            'executive', 'active',   ['employee']);
    await emp('EMP-SD-3', 'Mpho',   'Analyst',            'junior',    'active',   ['employee', 'admin']);
    await emp('EMP-SD-4', 'Nandi',  'Analyst',            'junior',    'active',   ['employee']);
    await emp('EMP-SD-5', 'Former', 'Finance Manager',    'lead',      'inactive', ['employee', 'admin']);
    await emp('EMP-SD-6', 'Fundi',  'Support',            'junior',    'active',   ['employee', 'fund']);
    const user = (email, urole, active, first = 'User') => db.query(
      `INSERT INTO users (email, password_hash, role, first_name, last_name, is_active) VALUES ($1,'x',$2,$3,'Login',$4)`,
      [email, urole, first, active]);
    await user('login-admin@sd.example.test', 'admin', true, 'Lindiwe');
    await user('login-off@sd.example.test', 'admin', false);
    await user('client@sd.example.test', 'investor', true);
    /* Carol again, through the main login, with her address in capitals. */
    await user('CAROL@sd.example.test', 'director', true, 'Carol');

    console.log('\n"all the admin users" is everybody who can use the Admin Console');
    let list = await adminRecipients();
    const mails = l => l.to.map(a => a.email.toLowerCase()).sort();
    const ADMINS = ['busi@sd.example.test', 'carol@sd.example.test', 'login-admin@sd.example.test', 'mpho@sd.example.test'];
    ok('the compliance officer, the executive, the analyst with the Admin Console app, and the admin login',
       same(mails(list), ADMINS), mails(list).join(', '));
    ok('not the analyst without it, nor the fund manager', !mails(list).some(m => /nandi|fundi/.test(m)), mails(list).join(', '));
    ok('not somebody who has left, whatever they were granted', !mails(list).some(m => /former|login-off/.test(m)), mails(list).join(', '));
    ok('not a client', !mails(list).some(m => /client@/.test(m)));
    ok('and one person with two accounts is told once', mails(list).filter(m => m === 'carol@sd.example.test').length === 1, mails(list).join(', '));
    ok('each with a first name to greet', list.to.every(a => !!a.first_name) && list.source === 'admins', JSON.stringify(list.to));

    /* ═══ The book ═════════════════════════════════════════════════ */
    await db.query(`DELETE FROM transactions WHERE investor_id LIKE 'SD-%'`);
    await db.query(`DELETE FROM email_logs WHERE type = 'solar_distribution'`);
    await db.query(`DELETE FROM investments WHERE id LIKE 'SDI-%'`);
    await db.query(`DELETE FROM sub_accounts WHERE id LIKE 'SDS-%'`);
    await db.query(`DELETE FROM pool_annual_returns WHERE pool_id LIKE 'SDP-%'`);
    await db.query(`DELETE FROM investment_pools WHERE id LIKE 'SDP-%'`);
    await db.query(`DELETE FROM investors WHERE id LIKE 'SD-%'`);
    const inv = (id, first, last, wallet) => db.query(
      `INSERT INTO investors (id, first_name, last_name, email, status, wallet_balance) VALUES ($1,$2,$3,$4,'active',$5)`,
      [id, first, last, `${id.toLowerCase()}@clients.example.test`, wallet]);
    await inv('SD-1', 'Lerato', "O'Brien", 250);
    await inv('SD-2', 'Thabo',  'Nkosi',   40);
    await inv('SD-3', XSS,      'Markup',  0);
    await inv('SD-4', 'Ayanda', 'Zulu',    0);
    await inv('SD-5', 'Pieter', 'Botha',   0);
    await db.query(`INSERT INTO sub_accounts (id, parent_investor_id, account_type, name, wallet_balance)
                    VALUES ('SDS-1','SD-2','company','Nkosi Family Trust',100)`);
    await db.query(`INSERT INTO investment_pools (id, name, product_type, term_months)
                    VALUES ('SDP-1','Solar 5yr — Sun & Co','solar_5yr',60), ('SDP-C','Cattle — Sept','cattle',12)`);
    const hold = (id, investor, poolId, type, amount, start, sub = null, term = 60) => db.query(
      `INSERT INTO investments (id, investor_id, sub_account_id, pool_id, product_type, amount, status, start_date, term_months)
       VALUES ($1,$2,$3,$4,$5,$6,'active',$7::date,$8)`, [id, investor, sub, poolId, type, amount, start, term]);
    await hold('SDI-A', 'SD-1', 'SDP-1', 'solar_5yr', 10000, '2025-09-15');             // year 1 due today
    await hold('SDI-B', 'SD-2', 'SDP-1', 'solar_5yr', 20000, '2025-08-15', 'SDS-1');    // year 1 due a month ago, a sub-account's
    await hold('SDI-C', 'SD-3', 'SDP-1', 'solar_5yr', 5000,  '2024-09-15');             // year 1 overdue, year 2 due today
    await hold('SDI-D', 'SD-4', 'SDP-1', 'solar_5yr', 3000,  '2024-09-05');             // year 1 overdue, year 2 due ten days ago
    await hold('SDI-E', 'SD-5', 'SDP-1', 'solar_5yr', 7000,  '2025-09-15');             // year 1 due today — and will fail
    await hold('SDI-X', 'SD-1', 'SDP-C', 'cattle',    9000,  '2025-09-15', null, 12);   // not solar
    /* Year 1 has been closed out at 10%. Year 2 has not. */
    await db.query(`INSERT INTO pool_annual_returns (pool_id, year_index, rate) VALUES ('SDP-1', 1, 0.10)`);
    /* One client's payment is made to fail in the database, the way a real
       one would: partway through, inside its own transaction. */
    await db.query(`
      CREATE OR REPLACE FUNCTION sd_refuse() RETURNS trigger AS $$
      BEGIN
        IF NEW.investor_id = 'SD-5' THEN RAISE EXCEPTION 'ledger refused the row for SD-5'; END IF;
        RETURN NEW;
      END $$ LANGUAGE plpgsql;
      DROP TRIGGER IF EXISTS sd_refuse_t ON transactions;
      CREATE TRIGGER sd_refuse_t BEFORE INSERT ON transactions FOR EACH ROW EXECUTE FUNCTION sd_refuse();`);
    const wallet = async id => Number((await db.query(
      id.startsWith('SDS') ? 'SELECT wallet_balance FROM sub_accounts WHERE id = $1' : 'SELECT wallet_balance FROM investors WHERE id = $1', [id])).rows[0].wallet_balance);

    /* ═══ 2. The daily run ═════════════════════════════════════════ */
    console.log('\nthe daily run credits the wallets, then tells every admin');
    take(); hush();
    let run = await runAnniversaryReturns({ asOf: at(DAY) });
    loud();
    let sent = take();
    ok('four distributions were paid and one failed', run.paid === 4 && run.failures.length === 1 && run.total === 3800,
       JSON.stringify({ paid: run.paid, total: run.total, failures: run.failures }));
    ok('one email to each admin user, and to nobody else', same(sent.map(m => m.to.toLowerCase()).sort(), ADMINS), sent.map(m => m.to).join(', '));
    ok('the run reports who was told', run.notified && run.notified.sent === 4 && same(run.notified.recipients.map(e => e.toLowerCase()).sort(), ADMINS),
       JSON.stringify(run.notified && { sent: run.notified.sent, recipients: run.notified.recipients }));
    const mail = sent.find(m => /mpho/i.test(m.to)) || { html: '', text: '', subject: '' };
    /* SHOT_DIR=/some/dir saves the email as a page, for a person to look at.
       Assertions do not notice an ugly one. */
    if (process.env.SHOT_DIR) fs.writeFileSync(path.join(process.env.SHOT_DIR, 'solar-email-mixed.html'), mail.html);
    const body = plain(mail.html);
    ok('the subject says how many were credited and that some were not',
       mail.subject === 'Solar distributions: 4 credited, 2 NOT paid — please check', mail.subject);
    ok('every admin gets the same subject', sent.every(m => m.subject === mail.subject));
    ok('and is greeted by name', /Hi Mpho,/.test(body) && /Hi Lindiwe,/.test(plain((sent.find(m => /login-admin/.test(m.to)) || {}).html)), body.slice(0, 120));
    ok('the totals lead: four wallets, R3 800,00', body.includes('4 yearly solar distributions have been paid into clients\' wallets, ' + R(3800) + ' in all')
       && /Wallets credited 4 /.test(body) && body.includes('Total credited ' + R(3800)), body.slice(0, 400));

    console.log('\neach client credited is named, with what reached their wallet');
    const section = (from, to) => { const a = body.indexOf(from); const b = to ? body.indexOf(to, a + 1) : -1; return a < 0 ? '' : body.slice(a, b < 0 ? undefined : b); };
    const credited = section('Credited to wallets', 'Not credited — the payment failed');
    ok('the client, their client number, the pool and the year',
       /Lerato O'Brien SD-1 Solar 5yr — Sun & Co Year 1 · due 15 Sept? 2026/.test(credited), credited.slice(0, 260));
    ok('the rate it was paid at and on what capital', credited.includes('10% on ' + R(10000)), credited.slice(0, 260));
    ok('the amount credited', credited.includes(`${R(10000)} ${R(1000)} `), credited.slice(0, 260));
    ok('and the wallet balance after it — R250,00 before, R1 250,00 now', credited.includes(`${R(1000)} wallet now ${R(1250)}`) && await wallet('SD-1') === 1250,
       `${credited.slice(0, 260)} · database ${await wallet('SD-1')}`);
    ok('a sub-account\'s distribution names the sub-account', /Thabo Nkosi SD-2 · Nkosi Family Trust/.test(credited), credited);
    ok('and shows the sub-account\'s wallet, which is where the money went',
       credited.includes(`${R(2000)} wallet now ${R(2100)}`) && await wallet('SDS-1') === 2100 && await wallet('SD-2') === 40,
       `sub ${await wallet('SDS-1')}, parent ${await wallet('SD-2')}`);
    ok('all four are listed, in the order of the clients\' names', (credited.match(/Year 1 · due/g) || []).length === 4
       && credited.indexOf('Ayanda Zulu') < credited.indexOf("Lerato O'Brien") && credited.indexOf("Lerato O'Brien") < credited.indexOf('Thabo Nkosi'), credited);
    ok('no cattle investment is in it', !/Cattle/.test(body));
    ok('a name is text, not markup', !/<img src=x/i.test(mail.html) && !/onerror=alert\(1\)>/.test(mail.html) && mail.html.includes('&lt;img src=x onerror=alert(1)&gt;Zed') && body.includes(XSS + ' Markup'),
       (mail.html.match(/.{0,40}onerror.{0,40}/) || [''])[0]);
    ok('and a pool name with an ampersand is escaped too', mail.html.includes('Sun &amp; Co') && !/Sun & Co/.test(mail.html));

    console.log('\nwhat was NOT paid is in the same email');
    const failedSec = section('Not credited — the payment failed', 'Fell due and not paid — no rate posted');
    ok('the payment that failed: who, what it should have paid, and why',
       /Pieter Botha SD-5/.test(failedSec) && failedSec.includes('should have paid ' + R(700)) && /ledger refused the row for SD-5/.test(failedSec), failedSec);
    ok('whose wallet was not touched', await wallet('SD-5') === 0, String(await wallet('SD-5')));
    ok('and who is not in the credited list', !/Pieter Botha/.test(credited));
    const unpaidSec = section('Fell due and not paid — no rate posted', 'Each credit is a completed payout');
    ok('the anniversary that arrived today with no rate posted', unpaidSec.includes(XSS + ' Markup SD-3') && /Year 2 · due 15 Sept? 2026/.test(unpaidSec), unpaidSec);
    ok('but not the one that arrived ten days ago — that was reported on its day', !/Ayanda Zulu/.test(unpaidSec), unpaidSec);
    ok('which is counted instead', /2 anniversaries in all are waiting on a posted rate/.test(unpaidSec), unpaidSec);
    ok('the count of what was not paid is in the summary', /Not paid 2 /.test(body), body.slice(0, 500));
    ok('it says which run this was, and when', /Run the daily 06:10 run · 15 Sept? 2026/.test(body), body.slice(0, 600));
    const txt = mail.text.replace(/\s+/g, ' ');
    ok('the plain-text version carries the same facts',
       txt.includes(`Lerato O'Brien (SD-1) — Solar 5yr — Sun & Co year 1: ${R(1000)}, wallet now ${R(1250)}`)
       && /NOT credited — the payment failed \(1\): Pieter Botha \(SD-5\)/.test(txt)
       && /Fell due and NOT paid — no rate posted \(1\):/.test(txt), txt.slice(0, 600));
    /* Read on a phone as often as not. The first version put the wallet
       balance in a fourth column, which is the one that ran off the edge. */
    {
      const CHROME = require(path.join(ROOT, 'scripts', 'lib', 'chromium.cjs')).findChromium();
      if (!CHROME) ok('a headless browser is available to lay the email out', false, 'none found — whether it fits a phone is unchecked');
      else {
        const { chromium } = require('playwright');
        const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
        try {
          const page = await browser.newPage({ viewport: { width: 360, height: 800 } });
          await page.route('**/*', r => r.abort());
          await page.setContent(mail.html, { waitUntil: 'domcontentloaded' });
          const fit = await page.evaluate(() => {
            const shell = document.querySelector('.shell').getBoundingClientRect();
            const tables = [...document.querySelectorAll('.bdy table')].map(t => t.getBoundingClientRect());
            const cells = [...document.querySelectorAll('.bdy td, .bdy th')].map(c => c.getBoundingClientRect());
            return { tables: tables.length, shellRight: shell.right, vw: innerWidth,
                     widest: Math.max(...tables.map(r => r.right)), lastCell: Math.max(...cells.map(r => r.right)),
                     over: document.documentElement.scrollWidth - document.documentElement.clientWidth,
                     balanceRight: Math.max(...[...document.querySelectorAll('.bdy td')].filter(c => /wallet now/.test(c.textContent)).map(c => c.getBoundingClientRect().right)) };
          });
          ok('on a phone, every table stays inside the email', fit.tables === 3 && fit.widest <= fit.shellRight + 0.5 && fit.lastCell <= fit.shellRight + 0.5 && fit.over <= 0, JSON.stringify(fit));
          ok('and the wallet balance is on screen, not off the edge of it', fit.balanceRight > 0 && fit.balanceRight <= fit.vw, JSON.stringify(fit));
        } finally { await browser.close().catch(() => {}); }
      }
    }
    await new Promise(r => setTimeout(r, 250));
    const { rows: logs } = await db.query(`SELECT to_email, type, status FROM email_logs WHERE type = 'solar_distribution' ORDER BY to_email`);
    ok('each one is in the email log, as a solar distribution notice, sent',
       logs.length === 4 && logs.every(l => l.status === 'sent') && same(logs.map(l => l.to_email.toLowerCase()).sort(), ADMINS), JSON.stringify(logs));

    /* ═══ 3. When there is nothing to say ══════════════════════════ */
    console.log('\na run with nothing new says nothing');
    await db.query(`DROP TRIGGER sd_refuse_t ON transactions`);
    hush(); run = await runAnniversaryReturns({ asOf: at(DAY) }); loud();
    sent = take();
    ok('the failed payment is paid by the next run, and the admins are told so',
       run.paid === 1 && sent.length === 4 && sent[0].subject === 'Solar distributions: 1 credited, 1 NOT paid — please check' && await wallet('SD-5') === 700,
       `${run.paid} paid, ${sent.length} emails, "${(sent[0] || {}).subject}"`);
    const again = plain((sent[0] || {}).html || '');
    const againCredited = again.slice(again.indexOf('Credited to wallets'), again.indexOf('Fell due and not paid'));
    ok('only that client is in it — nobody already paid is reported a second time',
       /Pieter Botha SD-5/.test(againCredited) && !/Lerato|Thabo|Ayanda|Zed/.test(againCredited), againCredited);
    ok('one distribution is "a client\'s wallet", not "1 wallets"',
       again.includes(`1 yearly solar distribution has been paid into a client's wallet, ${R(700)} in all`), again.slice(0, 260));
    hush(); run = await runAnniversaryReturns({ asOf: at('2026-09-16') }); loud();
    sent = take();
    ok('the day after: nothing credited, nothing newly due, no email', run.paid === 0 && sent.length === 0 && run.notified.sent === 0 && run.notified.reason === 'nothing to report',
       `${sent.length} emails: ${sent.map(m => m.subject).join(' | ')}`);
    ok('though two anniversaries are still waiting on a rate', run.waiting === 2, String(run.waiting));

    console.log('\nand a clean run reads as one');
    await db.query(`INSERT INTO pool_annual_returns (pool_id, year_index, rate) VALUES ('SDP-1', 2, 0.085)`);
    hush(); run = await runAnniversaryReturns({ asOf: at('2026-09-16') }); loud();
    sent = take();
    const clean = plain((sent[0] || {}).html || '');
    if (process.env.SHOT_DIR && sent[0]) fs.writeFileSync(path.join(process.env.SHOT_DIR, 'solar-email-clean.html'), sent[0].html);
    ok('once the rate is posted the waiting years are paid — R425,00 and R255,00', run.paid === 2 && run.total === 680 && await wallet('SD-3') === 925 && await wallet('SD-4') === 555,
       JSON.stringify({ paid: run.paid, total: run.total }));
    ok('the subject is the plain good news',
       sent.length === 4 && sent[0].subject.replace(/\s+/g, ' ') === `Solar distributions credited: 2 wallets, ${R(680)}`, (sent[0] || {}).subject);
    ok('with the year and rate it was paid at', /Year 2 · due 15 Sept? 2026 8,5% on/.test(clean), clean.slice(0, 700));
    ok('and no talk of anything unpaid', !/Not paid|NOT paid|Not credited|Fell due|waiting on a posted rate/i.test(clean + sent[0].subject), clean);

    /* The other half of "has the money been transferred": a day on which the
       ONLY news is that it has not. Nothing was credited, so a notice built
       around credits would stay silent — on exactly the day somebody needs
       to post a rate. */
    console.log('\nwhen the only news is that somebody was not paid, that is still news');
    await db.query(`INSERT INTO investment_pools (id, name, product_type, term_months) VALUES ('SDP-3','Solar 7yr — Unposted','solar_7yr',84)`);
    await inv('SD-9', 'Refilwe', 'Molefe', 0);
    await hold('SDI-U', 'SD-9', 'SDP-3', 'solar_7yr', 12000, '2025-09-18', null, 84);
    hush(); run = await runAnniversaryReturns({ asOf: at('2026-09-18') }); loud();
    sent = take();
    const bad = plain((sent[0] || {}).html || '');
    ok('nothing was credited, and every admin is emailed all the same', run.paid === 0 && sent.length === 4 && await wallet('SD-9') === 0,
       `${run.paid} paid, ${sent.length} emails`);
    ok('the subject leads with what did not happen', (sent[0] || {}).subject === 'Solar distributions NOT paid: 1 due — please check', (sent[0] || {}).subject);
    ok('the email says nothing was credited, and who is waiting',
       /No solar distribution was credited in this run\./.test(bad) && /Wallets credited 0 /.test(bad)
       && /Fell due and not paid — no rate posted/.test(bad) && /Refilwe Molefe SD-9 Solar 7yr — Unposted Year 1/.test(bad) && !/Credited to wallets/.test(bad), bad.slice(0, 700));
    hush(); run = await runAnniversaryReturns({ asOf: at('2026-09-19') }); loud();
    ok('and it is said once, on the day — not again the next morning', take().length === 0 && run.waiting === 1, `waiting ${run.waiting}`);

    /* ═══ 4. The money does not wait for the mail ══════════════════ */
    console.log('\nthe credit does not depend on the email');
    await inv('SD-6', 'Zanele', 'Khumalo', 10);
    await hold('SDI-F', 'SD-6', 'SDP-1', 'solar_5yr', 4000, '2025-09-17');
    providerDown = true;
    let threw = null;
    hush(); try { run = await runAnniversaryReturns({ asOf: at('2026-09-17') }); } catch (e) { threw = e; } loud();
    providerDown = false;
    ok('with the mail provider down, the run still completes', !threw && run.paid === 1, threw ? threw.message : `${run.paid} paid`);
    ok('the wallet is still credited', await wallet('SD-6') === 410, String(await wallet('SD-6')));
    ok('and the run says nobody was told, rather than that four were', run.notified.sent === 0 && take().length === 0, JSON.stringify(run.notified && run.notified.sent));
    await new Promise(r => setTimeout(r, 250));
    const { rows: failedLogs } = await db.query(`SELECT status, error FROM email_logs WHERE type = 'solar_distribution' AND status = 'failed'`);
    ok('the failed sends are in the email log with the reason', failedLogs.length === 4 && failedLogs.every(l => /ECONNREFUSED/.test(l.error || '')), JSON.stringify(failedLogs));

    /* And when it is not the provider but the notifier itself that breaks —
       the staff list cannot be read, the mailer throws outright — the caller
       still gets an answer rather than an exception. Both callers have
       already paid people by the time they ask. */
    {
      const { notifyAdmins } = require(path.join(ROOT, 'server/services/solarDistributionNotice'));
      const item = { investorId: 'SD-6', subAccountId: null, investmentId: 'SDI-F', poolName: 'Solar 5yr — Sun & Co', productType: 'solar_5yr',
                     yearIndex: 1, dueOn: '2026-09-17', amount: 4000, rate: 0.10, wouldPay: 400, state: 'paid' };
      const oneRun = { credited: [{ item, amount: 400, reference: 'ANN-SDI-F-Y1' }], items: [item], asOf: at('2026-09-17') };
      hush();
      let out = null, err = null;
      try { out = await notifyAdmins(db, oneRun, { recipients: async () => { throw new Error('employees table is locked'); } }); } catch (e) { err = e; }
      const noList = { out, err };
      out = null; err = null;
      try { out = await notifyAdmins(db, oneRun, { email: { sendSolarDistributionReport: async () => { throw new Error('mailer exploded'); } } }); } catch (e) { err = e; }
      loud();
      ok('if the list of admins cannot be read, it answers "nobody was told" instead of throwing',
         !noList.err && noList.out && noList.out.sent === 0 && /locked/.test(noList.out.reason || ''), JSON.stringify(noList.out) + (noList.err ? ' threw ' + noList.err.message : ''));
      ok('and the same if the mailer itself throws', !err && out && out.sent === 0 && same(out.recipients, []), JSON.stringify(out && { sent: out.sent, recipients: out.recipients }) + (err ? ' threw ' + err.message : ''));
      /* One address bouncing must not cost the other three their email, nor
         have the run report that nobody was told when three were. */
      const realMailer = require(path.join(ROOT, 'server/services/email'));
      hush();
      out = await notifyAdmins(db, oneRun, { email: { sendSolarDistributionReport: async (admin, report) => {
        if (/carol/i.test(admin.email)) throw new Error('mailbox does not exist');
        return realMailer.sendSolarDistributionReport(admin, report);
      } } });
      loud();
      const got = take().map(m => m.to.toLowerCase()).sort();
      ok('one admin\'s email failing does not stop the others being sent theirs',
         same(got, ADMINS.filter(a => !/carol/.test(a))), got.join(', '));
      ok('and the count is of those it reached', out.sent === 3 && !out.recipients.some(e => /carol/i.test(e)), JSON.stringify({ sent: out.sent, recipients: out.recipients }));
    }

    /* With no admin at all the notice goes to the operations address and
       says it fell back — an email to nobody looks exactly like one sent. */
    await db.query(`UPDATE employees SET status = 'inactive' WHERE id LIKE 'EMP-SD-%'`);
    await db.query(`UPDATE users SET is_active = false WHERE email ILIKE '%@sd.example.test'`);
    hush(); list = await adminRecipients(); loud();
    ok('with no admin user at all, the operations address is told instead of nobody',
       list.source === 'fallback' && same(list.to.map(a => a.email), ['ops-fallback@example.test']), JSON.stringify(list));
    await db.query(`UPDATE employees SET status = 'active' WHERE id IN ('EMP-SD-1','EMP-SD-2','EMP-SD-3','EMP-SD-4','EMP-SD-6')`);
    await db.query(`UPDATE users SET is_active = true WHERE email IN ('login-admin@sd.example.test','client@sd.example.test','CAROL@sd.example.test')`);

    /* ═══ 5. A director distributing from the console ══════════════ */
    console.log('\na director distributing from the console tells the other admins too');
    /* This route works from today's date, so these holdings are dated from it. */
    await db.query(`INSERT INTO investment_pools (id, name, product_type, term_months) VALUES ('SDP-2','Solar 3yr — Rooftop','solar_3yr',36)`);
    await inv('SD-7', 'Naledi', 'Mahlangu', 5);
    await inv('SD-8', 'Sizwe',  'Dlamini',  0);
    await db.query(`INSERT INTO investments (id, investor_id, pool_id, product_type, amount, status, start_date, term_months)
                    VALUES ('SDI-G','SD-7','SDP-2','solar_3yr',8000,'active',(CURRENT_DATE - INTERVAL '1 year')::date,36),
                           ('SDI-H','SD-8','SDP-2','solar_3yr',6000,'active',(CURRENT_DATE - INTERVAL '2 years')::date,36)`);
    await db.query(`INSERT INTO pool_annual_returns (pool_id, year_index, rate) VALUES ('SDP-2', 1, 0.12)`);

    const app = express();
    app.use(express.json());
    app.use(cookieParser());
    app.use('/api/admin', require(path.join(ROOT, 'server/routes/manualCredit.js')));
    srv = await new Promise(r => { const x = app.listen(0, '127.0.0.1', () => r(x)); });
    const post = (p, token, payload) => new Promise(res => {
      const data = Buffer.from(JSON.stringify(payload));
      const q = http.request({ host: '127.0.0.1', port: srv.address().port, path: p, method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': data.length, Authorization: `Bearer ${token}` } }, x => {
        let s = ''; x.on('data', c => s += c);
        x.on('end', () => { let b = {}; try { b = JSON.parse(s || '{}'); } catch (_) { b = { raw: s }; } res({ status: x.statusCode, body: b }); });
      });
      q.on('error', e => res({ status: 0, body: { error: e.message } }));
      q.write(data); q.end();
    });
    const sign = p => jwt.sign(p, process.env.JWT_SECRET, { expiresIn: '1h' });
    const DIRECTOR = sign({ id: 'EMP-SD-2', empId: 'EMP-SD-2', role: 'director', email: 'busi@sd.example.test', firstName: 'Busi', lastName: 'Staff' });
    const ADMIN    = sign({ id: 'EMP-SD-1', empId: 'EMP-SD-1', role: 'admin', email: 'carol@sd.example.test', firstName: 'Carol', lastName: 'Staff' });

    take(); hush();
    let r = await post('/api/admin/anniversary-returns/run', ADMIN, { pool_id: 'SDP-2', dry_run: 'false' });
    loud();
    ok('somebody who may not distribute sends no email by trying', r.status === 403 && take().length === 0 && await wallet('SD-7') === 5, `HTTP ${r.status}`);
    hush(); r = await post('/api/admin/anniversary-returns/run', DIRECTOR, { pool_id: 'SDP-2', dry_run: 'true' }); loud();
    ok('a preview sends nothing — nothing has been credited', r.status === 200 && r.body.applied === false && take().length === 0 && await wallet('SD-7') === 5,
       `HTTP ${r.status} ${JSON.stringify(r.body).slice(0, 100)}`);
    hush(); r = await post('/api/admin/anniversary-returns/run', DIRECTOR, { pool_id: 'SDP-2', dry_run: 'false' }); loud();
    sent = take();
    ok('distributing credits both wallets', r.status === 200 && r.body.paid === 2 && await wallet('SD-7') === 965 && await wallet('SD-8') === 720,
       `HTTP ${r.status} ${JSON.stringify(r.body).slice(0, 160)}`);
    ok('and emails every admin user', same(sent.map(m => m.to.toLowerCase()).sort(), ADMINS), sent.map(m => m.to).join(', '));
    ok('the console is told how many were emailed', r.body.admins_notified === 4, String(r.body.admins_notified));
    const cons = plain((sent[0] || {}).html || '');
    ok('the email says a person ran it, and who', /Run Busi Staff, from the admin console · /.test(cons), cons.slice(0, 500));
    ok('with the same detail as the daily one', cons.includes(`Naledi Mahlangu SD-7 Solar 3yr — Rooftop Year 1`) && cons.includes(`${R(960)} wallet now ${R(965)}`), cons.slice(0, 900));
    /* SDI-H's second year fell due today with no rate. A run of one pool does
       not go looking for what fell due: the daily run reports that, once. */
    ok('it does not report today\'s unposted anniversaries — the daily run does that, once', !/Fell due and not paid/.test(cons), cons);
    /* One in THIS pool. SDP-3 has another, in a pool nobody asked about. */
    ok('but does say one is waiting in this pool — and counts this pool only', /1 anniversary in all is waiting on a posted rate/.test(cons), cons.slice(-500));
    hush(); r = await post('/api/admin/anniversary-returns/run', DIRECTOR, { pool_id: 'SDP-2', dry_run: 'false' }); loud();
    ok('pressing it again pays nothing and sends nothing', r.status === 200 && r.body.paid === 0 && r.body.admins_notified === 0 && take().length === 0,
       `${r.body.paid} paid, ${r.body.admins_notified} told`);

    const ADMIN_JS = code(read('admin/js/admin.js'));
    ok('the console tells the director the admins were emailed — or that they could not be',
       /The list of clients credited has been emailed to \$\{Number\(r\.admins_notified\)\} admin user/.test(ADMIN_JS)
       && /Number\(r\.admins_notified\) > 0\s*\?[\s\S]{0,260}:\s*'The email to the admin users could not be sent/.test(ADMIN_JS));
  } catch (e) {
    loud();
    ok('the check ran to the end', false, (e && e.stack) || String(e));
  } finally {
    loud();
    global.fetch = realFetch;
    if (srv) srv.close();
    await db.query(`DROP TRIGGER IF EXISTS sd_refuse_t ON transactions`).catch(() => {});
    await db.query(`DROP FUNCTION IF EXISTS sd_refuse()`).catch(() => {});
    await db.end().catch(() => {});
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
