#!/usr/bin/env node
/* Card payments, as Paystack has them, against wallet credits, as we do.
 *
 * Until 14 December 2026 a card top-up could be credited for more than the
 * card was charged: the server read the credit off a note the browser
 * wrote. That is closed (check-review-findings). What nobody could say
 * afterwards was whether it had ever been USED — the logs hold no amounts,
 * and in the ledger alone R49 999 credited against R1 paid looks exactly
 * like a client who topped up R49 999.
 *
 * The reconciliation asks Paystack what it took and sets each charge beside
 * the credit recorded under its reference. This check gives it a Paystack
 * that holds one of every kind of wrong, and an honest period, and holds:
 *
 *  - EACH WRONG IS FOUND AND NAMED: more credited than paid, credited to a
 *    different account, a reference that is not a plain one, one payment
 *    credited twice, a "card" credit Paystack never took, a charge in
 *    another currency — and, the other way round, a charge nobody credited.
 *  - AN HONEST PERIOD SAYS SO. Credits a little under what was paid, the
 *    gateway fee between them, and no findings.
 *  - PAYSTACK NOT ANSWERING IS NOT A CLEAN RESULT. It is an error.
 *  - IT CHANGES NOTHING, and it is for admins and directors.
 *  - THE PANEL an operator opens shows the same thing the route returned.
 *
 * Requires DATABASE_URL (run-checks gives each check its own cloned database).
 *
 * Run: node server/scripts/check-card-credit-audit.cjs
 */
'use strict';

const path = require('path');
const fs   = require('fs');
const http = require('http');

const ROOT   = path.join(__dirname, '..', '..');
const CHROME = require(path.join(ROOT, 'scripts', 'lib', 'chromium.cjs')).findChromium();
const read   = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

let pass = 0, fail = 0;
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}${detail ? `\n      ${detail}` : ''}`); }
};

if (!process.env.DATABASE_URL) {
  console.log('  SKIP  DATABASE_URL not set — this check needs a scratch Postgres');
  process.exit(0);
}
process.env.JWT_SECRET          = process.env.JWT_SECRET || 'check-only-not-a-real-secret';
process.env.RESEND_API_KEY      = 'check-only-not-a-real-key';
process.env.PAYSTACK_SECRET_KEY = 'check-only-not-a-real-paystack-key';
delete process.env.SESSION_BINDING;

/* ── Paystack, played by this check ─────────────────────────────────────
   `charges` is everything "Paystack" has. The list endpoint pages through
   it; the verify endpoint answers for one reference. */
let charges = [];
let paystackDown = false;
const listCalls = [];
global.fetch = async (url, opts) => {
  const u = String(url);
  if (/api\.paystack\.co\/transaction\?/.test(u)) {
    listCalls.push({ u, auth: opts && opts.headers && opts.headers.Authorization });
    if (paystackDown) return { ok: false, status: 401, json: async () => ({ status: false, message: 'Invalid key' }) };
    const q = new URL(u).searchParams;
    const per = Number(q.get('perPage')), page = Number(q.get('page'));
    const from = new Date(q.get('from')), to = new Date(q.get('to'));
    const inRange = charges.filter(c => c.status === 'success' && new Date(c.paid_at) >= from && new Date(c.paid_at) <= to);
    return { ok: true, status: 200, json: async () => ({ status: true, message: 'Transactions retrieved',
      data: inRange.slice((page - 1) * per, page * per),
      meta: { total: inRange.length, perPage: per, page, pageCount: Math.max(1, Math.ceil(inRange.length / per)) } }) };
  }
  const m = u.match(/api\.paystack\.co\/transaction\/verify\/(.+)$/);
  if (m) {
    const c = charges.find(x => x.reference.toLowerCase() === decodeURIComponent(m[1]).toLowerCase());
    return c ? { ok: true, status: 200, json: async () => ({ status: true, data: c }) }
             : { ok: false, status: 404, json: async () => ({ status: false, message: 'Transaction reference not found' }) };
  }
  return { ok: true, status: 200, json: async () => ({ id: 'check' }), text: async () => '' };
};
const day = n => new Date(Date.now() - n * 86400000);
const charge = (reference, cents, metadata, extra) => {
  const c = Object.assign({ status: 'success', reference, amount: cents, currency: 'ZAR', metadata,
    paid_at: day(10).toISOString(), customer: { email: 'payer@pr.example.test' } }, extra || {});
  charges.push(c); return c;
};

(async () => {
  const db = require(path.join(ROOT, 'server/db/pool'));
  let srv, browser;
  const quiet = { log: console.log, warn: console.warn, error: console.error };
  const hush = () => { console.log = (...a) => { if (/^\s*(✓|✗)|passed|^\n/.test(String(a[0]))) quiet.log(...a); }; console.warn = () => {}; console.error = () => {}; };
  const loud = () => Object.assign(console, quiet);
  const section = t => { loud(); console.log('\n' + t); hush(); };
  try {
    const jwt     = require(path.join(ROOT, 'server/node_modules/jsonwebtoken'));
    const express = require(path.join(ROOT, 'server/node_modules/express'));
    const cookieParser = require(path.join(ROOT, 'server/node_modules/cookie-parser'));
    const R = require(path.join(ROOT, 'server/services/cardCreditAudit'));

    /* ═══ The small parts ═══════════════════════════════════════════ */
    console.log('\nwhat a stored reference is to Paystack, and what a period is');
    ok('a plain reference is itself', R.plainReference('SVC-PS-1797142294000') === 'SVC-PS-1797142294000');
    ok('a reference stored from a list is the payment it names',
       R.plainReference('{"SVC-PS-1"}') === 'SVC-PS-1' && R.plainReference('{SVC-PS-1}') === 'SVC-PS-1' && R.plainReference('{{"SVC-PS-1"}}') === 'SVC-PS-1',
       [R.plainReference('{"SVC-PS-1"}'), R.plainReference('{SVC-PS-1}'), R.plainReference('{{"SVC-PS-1"}}')].join(' '));
    let p = R.period({ from: '2026-11-01', to: '2026-11-30' });
    ok('a period is whole Johannesburg days', p.start.toISOString() === '2026-10-31T22:00:00.000Z' && p.end.toISOString() === '2026-11-30T21:59:59.999Z',
       `${p.start && p.start.toISOString()} … ${p.end && p.end.toISOString()}`);
    p = R.period({}, new Date('2026-12-14T10:00:00Z'));
    ok('with no dates it is the last ninety days', p.to === '2026-12-14' && p.from === '2026-09-16', `${p.from} … ${p.to}`);
    ok('a period that ends before it starts is refused', !!R.period({ from: '2026-12-10', to: '2026-12-01' }).error);
    ok('and so is one longer than a year', !!R.period({ from: '2024-01-01', to: '2026-12-01' }).error && !R.period({ from: '2026-01-01', to: '2026-12-31' }).error);
    ok('a date that is not a date falls back rather than being passed on', R.period({ from: "2026-01-01'; --", to: 'x' }, new Date('2026-12-14T10:00:00Z')).from === '2026-09-16');

    /* ── The book ───────────────────────────────────────────────────── */
    hush();
    await db.query(`DELETE FROM transactions WHERE investor_id LIKE 'PR-%'`);
    /* The report weighs EVERY card deposit in the period, not only this
       check's, so it starts from none. (run-checks gives each check a
       database of its own; this is for a run against one that has been
       used — where another check's card deposits made every assertion
       below fail before anything had been changed.) */
    await db.query(`DELETE FROM transactions
                     WHERE type = 'deposit'
                       AND (gateway = 'paystack' OR description ILIKE '%paystack%' OR reference ~* '^[{"]*(SVC-PS-|ATU-|SAP-)')`);
    await db.query(`DELETE FROM audit_events WHERE event_type = 'payments.reconciled'`);
    await db.query(`DELETE FROM users WHERE email LIKE '%@pr.example.test'`);
    await db.query(`DELETE FROM investors WHERE id LIKE 'PR-%'`);
    for (const [id, first] of [['PR-A', 'Anele'], ['PR-B', 'Busi'], ['PR-C', '=cmd()']]) {
      await db.query(`INSERT INTO investors (id, first_name, last_name, email, status, wallet_balance)
                      VALUES ($1,$2,'Client',$3,'active',0)`, [id, first, `${id.toLowerCase()}@pr.example.test`]);
    }
    const dep = (id, investor, amount, reference, opts) => db.query(
      `INSERT INTO transactions (id, investor_id, type, amount, status, reference, description, gateway, created_at)
       VALUES ($1,$2,'deposit',$3,$4,$5,$6,$7,$8)`,
      [id, investor, amount, (opts && opts.status) || 'completed', reference,
       (opts && opts.description) || 'Top-up via Paystack', (opts && 'gateway' in opts) ? opts.gateway : 'paystack',
       (opts && opts.at) || day(10)]);

    /* An honest top-up: R100 asked for, R102,90 charged, R100 credited. */
    charge('PR-OK-1', 10290, { investor_id: 'PR-A', wallet_credit: 100 });
    await dep('PR-T1', 'PR-A', 100, 'PR-OK-1');
    /* The hole, used: R1 charged, R49 999 credited. */
    charge('PR-BIG', 100, { investor_id: 'PR-A', wallet_credit: 49999 });
    await dep('PR-T2', 'PR-A', 49999, 'PR-BIG');
    /* Somebody else's payment, credited to this account. */
    charge('PR-OTHER', 50000, { investor_id: 'PR-B', wallet_credit: 500 });
    await dep('PR-T3', 'PR-A', 500, 'PR-OTHER');
    /* One payment, credited again under a list-shaped reference. */
    charge('PR-TWICE', 20580, { investor_id: 'PR-B', wallet_credit: 200 });
    await dep('PR-T4', 'PR-B', 200, 'PR-TWICE');
    await dep('PR-T5', 'PR-B', 200, '{"PR-TWICE"}');
    /* A "card" credit Paystack has never heard of. */
    await dep('PR-T6', 'PR-C', 750, 'SVC-PS-NEVERHAPPENED');
    /* Charged in dollars, credited as rand. */
    charge('PR-USD', 10000, { investor_id: 'PR-B', wallet_credit: 100 }, { currency: 'USD' });
    await dep('PR-T7', 'PR-B', 100, 'PR-USD');
    /* Paid, and never credited. */
    charge('PR-LOST', 30870, { investor_id: 'PR-C', wallet_credit: 300 });
    /* A payment on the same Paystack account that was never for a wallet. */
    charge('INVOICE-7781', 990000, { purpose: 'conference tickets' });
    /* Held for review, so recorded but not credited: not a finding. */
    charge('PR-HELD', 5000000, { investor_id: 'PR-A', wallet_credit: 50000 });
    await dep('PR-T8', 'PR-A', 50000, 'PR-HELD', { status: 'pending_review' });
    /* A cancelled over-credit — undone, so it is not money in a wallet. */
    charge('PR-UNDONE', 100, { investor_id: 'PR-A', wallet_credit: 9000 });
    await dep('PR-T9', 'PR-A', 9000, 'PR-UNDONE', { status: 'cancelled' });
    /* Outside the period on both sides. */
    charge('PR-OLD', 100, { investor_id: 'PR-A', wallet_credit: 7000 }, { paid_at: day(200).toISOString() });
    await dep('PR-T10', 'PR-A', 7000, 'PR-OLD', { at: day(200) });
    /* Not a card deposit at all. */
    await dep('PR-T11', 'PR-A', 12345, 'EFT-PR-1', { gateway: null, description: 'EFT deposit' });
    /* Credited the day after it was paid, the payment falling just outside
       the list: looked up on its own rather than called missing. */
    charge('PR-EDGE', 10290, { investor_id: 'PR-A', wallet_credit: 100 }, { paid_at: day(95).toISOString() });
    await dep('PR-T12', 'PR-A', 100, 'PR-EDGE', { at: day(80) });

    /* Ninety days, today included — what the panel fills in. */
    const from = day(89).toISOString().slice(0, 10), to = new Date().toISOString().slice(0, 10);
    const before = (await db.query(`SELECT COUNT(*)::int AS n, COALESCE(SUM(amount),0)::float AS s FROM transactions WHERE investor_id LIKE 'PR-%'`)).rows[0];

    /* ═══ The report ════════════════════════════════════════════════ */
    section('each kind of wrong is found, and named');
    let rep = await R.reconcile({ db, from, to, secretKey: 'k' });
    const of = kind => rep.findings.filter(f => f.kind === kind);
    const refs = kind => of(kind).map(f => f.reference).sort().join(',');
    ok('it runs', !rep.error && Array.isArray(rep.findings), JSON.stringify(rep).slice(0, 200));
    let f = of('credited_more_than_paid');
    ok('R49 999 credited against R1 charged is found', f.length === 1 && f[0].reference === 'PR-BIG' && f[0].credited === 49999 && f[0].paid === 1 && f[0].excess === 49998,
       JSON.stringify(f));
    ok('  with the client it went to', f.length === 1 && f[0].investor_id === 'PR-A' && f[0].investor === 'Anele Client', JSON.stringify(f[0] || {}));
    ok('  and the total over-credited is the sum of them', rep.totals.excess === 49998, String(rep.totals.excess));
    f = of('credited_to_another');
    ok('a payment made for one account and credited to another is found', f.length === 1 && f[0].reference === 'PR-OTHER' && f[0].paid_for === 'PR-B' && f[0].investor_id === 'PR-A', JSON.stringify(f));
    ok('a reference that is not a plain one is found', refs('reference_not_plain') === '{"PR-TWICE"}', refs('reference_not_plain'));
    f = of('same_payment_twice');
    ok('and so is the second credit for one payment', f.length === 1 && f[0].reference === '{"PR-TWICE"}' && f[0].first_reference === 'PR-TWICE' && f[0].paid === 205.8, JSON.stringify(f));
    ok('a card credit Paystack never took is found', refs('not_found_at_paystack') === 'SVC-PS-NEVERHAPPENED', refs('not_found_at_paystack'));
    ok('a charge in another currency is found', refs('not_in_rand') === 'PR-USD', refs('not_in_rand'));
    f = of('paid_not_credited');
    ok('a client charged and never credited is found — the other direction', f.length === 1 && f[0].paystack_reference === 'PR-LOST' && f[0].paid === 308.7 && f[0].investor_id === 'PR-C', JSON.stringify(f));
    ok('the count of what needs looking at is the six that are money in the wrong place', rep.wrong === 6, `${rep.wrong} ${JSON.stringify(rep.counts)}`);

    section('and what is not wrong is left alone');
    const all = JSON.stringify(rep.findings);
    ok('the honest top-up is not a finding', !/PR-OK-1/.test(all));
    ok('nor a payment on the same Paystack account that was never for a wallet', !/INVOICE-7781/.test(all));
    ok('nor a deposit held for review, which reached no wallet', !/PR-HELD/.test(all));
    ok('nor one that was cancelled', !/PR-UNDONE/.test(all));
    ok('nor anything outside the period', !/PR-OLD/.test(all));
    ok('nor a deposit that did not come by card', !/EFT-PR-1/.test(all));
    ok('a credit whose payment fell just outside the list is looked up, not called missing', !/PR-EDGE/.test(all));
    ok('the totals count credits that reached a wallet', rep.totals.credits === 8 && rep.totals.credited === 51949,
       JSON.stringify(rep.totals));

    section('an honest period says so');
    const saved = charges.slice();
    charges = [];
    await db.query(`DELETE FROM transactions WHERE investor_id LIKE 'PR-%'`);
    for (let i = 1; i <= 230; i++) {
      charge(`PR-H-${i}`, 10290, { investor_id: 'PR-A', wallet_credit: 100 });
      await dep(`PR-H${i}`, 'PR-A', 100, `PR-H-${i}`);
    }
    listCalls.length = 0;
    rep = await R.reconcile({ db, from, to, secretKey: 'the-key' });
    ok('230 honest top-ups: no findings', !rep.error && rep.findings.length === 0 && rep.wrong === 0, JSON.stringify(rep.counts));
    ok('  credited a little under what was paid — the fee', rep.totals.credited === 23000 && rep.totals.paid === 23667 && rep.totals.excess === 0, JSON.stringify(rep.totals));
    ok('  every page of Paystack\'s list was read', listCalls.length === 3 && rep.totals.charges === 230 && rep.cutShort === false, `${listCalls.length} calls, ${rep.totals.charges} charges`);
    ok('  asked with the server\'s key, for successful charges, in the period',
       listCalls.every(c => c.auth === 'Bearer the-key' && /status=success/.test(c.u) && /perPage=100/.test(c.u) && /from=/.test(c.u) && /to=/.test(c.u)), JSON.stringify(listCalls[0]));

    section('Paystack not answering is an error, not a clean result');
    paystackDown = true;
    let threw = null;
    try { await R.reconcile({ db, from, to, secretKey: 'k' }); } catch (e) { threw = e; }
    ok('the run fails, and says it was Paystack', !!threw && threw.paystack === true && /Invalid key/.test(threw.message), String(threw && threw.message));
    paystackDown = false;
    rep = await R.reconcile({ db, from, to, secretKey: '' });
    ok('with no key on the server it says that, and reports nothing', !!rep.error && /key/i.test(rep.error) && !rep.findings, JSON.stringify(rep));
    rep = await R.reconcile({ db, from: '2026-12-10', to: '2026-12-01', secretKey: 'k' });
    ok('a backwards period is refused before anything is asked', !!rep.error && !rep.findings);

    /* ═══ The route ═════════════════════════════════════════════════ */
    /* A smaller world for the route and the panel: one honest top-up, the
       over-credit, a credit Paystack never took, and the invoice. */
    charges = saved.filter(c => ['PR-OK-1', 'PR-BIG', 'INVOICE-7781'].includes(c.reference));
    await db.query(`DELETE FROM transactions WHERE investor_id LIKE 'PR-%'`);
    await dep('PR-T1', 'PR-A', 100, 'PR-OK-1');
    await dep('PR-T2', 'PR-A', 49999, 'PR-BIG');
    await dep('PR-T6', 'PR-C', 750, 'SVC-PS-NEVERHAPPENED');
    const ledgerBefore = (await db.query(`SELECT COUNT(*)::int AS n, COALESCE(SUM(amount),0)::float AS s FROM transactions WHERE investor_id LIKE 'PR-%'`)).rows[0];

    const sign = pl => jwt.sign(pl, process.env.JWT_SECRET, { expiresIn: '1h' });
    const { rows: [u] } = await db.query(
      `INSERT INTO users (email, password_hash, role, first_name, last_name, is_active, investor_id)
       VALUES ('pr-a@pr.example.test','x','investor','A','B',true,'PR-A') RETURNING id`);
    const T = {
      admin:    sign({ id: 'pr-admin', role: 'admin', email: 'admin@pr.example.test' }),
      director: sign({ id: 'pr-dir', role: 'director', email: 'dir@pr.example.test' }),
      fm:       sign({ id: 'pr-fm', role: 'fund_manager', email: 'fm@pr.example.test' }),
      staff:    sign({ id: 'pr-st', role: 'staff', email: 'st@pr.example.test' }),
      client:   sign({ id: u.id, role: 'investor', email: 'pr-a@pr.example.test', investorId: 'PR-A' }),
    };
    const ADMIN_HTML = read('admin/index.html');
    const app = express();
    app.use(express.json({ verify: (req, _res, buf) => { req.rawBody = buf; } }));
    app.use(cookieParser());
    app.use('/api/payments', require(path.join(ROOT, 'server/routes/payments.js')));
    app.use('/api', (_q, res) => res.json({ data: [] }));
    app.get('/__harness.html', (_q, res) => res.type('html').send(harness(ADMIN_HTML)));
    app.use(express.static(ROOT, { index: false }));
    srv = await new Promise(r => { const x = app.listen(0, '127.0.0.1', () => r(x)); });
    const BASE = `http://127.0.0.1:${srv.address().port}`;
    const call = (p2, token) => new Promise(res => {
      const q = http.request({ host: '127.0.0.1', port: srv.address().port, path: p2, method: 'GET',
        headers: token ? { Authorization: `Bearer ${token}` } : {} }, x => {
        let s = ''; x.on('data', d => s += d);
        x.on('end', () => { let b = {}; try { b = JSON.parse(s || '{}'); } catch (_) { b = { raw: s }; } res({ status: x.statusCode, body: b, headers: x.headers, text: s }); });
      });
      q.on('error', e => res({ status: 0, body: { error: e.message } })); q.end();
    });
    const Q = `/api/payments/paystack/reconcile?from=${from}&to=${to}`;

    section('the report is for admins and directors, and changes nothing');
    let r = await call(Q, null);
    ok('not without signing in', r.status === 401, `HTTP ${r.status}`);
    const refused = [];
    for (const who of ['client', 'staff', 'fm']) { const x = await call(Q, T[who]); if (x.status !== 403 || x.body.findings) refused.push(`${who} → ${x.status}`); }
    ok('not for a client, an employee or a fund manager', refused.length === 0, refused.join(', '));
    r = await call(Q, T.admin);
    ok('an admin runs it', r.status === 200 && r.body.wrong === 2 && r.body.findings.length === 2, `HTTP ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
    r = await call(Q, T.director);
    ok('and a director', r.status === 200 && r.body.wrong === 2, `HTTP ${r.status}`);
    const ledgerAfter = (await db.query(`SELECT COUNT(*)::int AS n, COALESCE(SUM(amount),0)::float AS s FROM transactions WHERE investor_id LIKE 'PR-%'`)).rows[0];
    const wallets = (await db.query(`SELECT COALESCE(SUM(wallet_balance),0)::float AS s FROM investors WHERE id LIKE 'PR-%'`)).rows[0].s;
    ok('nothing in the ledger or any wallet has moved', ledgerAfter.n === ledgerBefore.n && ledgerAfter.s === ledgerBefore.s && wallets === 0 && before.n > 0,
       `${JSON.stringify(ledgerBefore)} → ${JSON.stringify(ledgerAfter)}, wallets ${wallets}`);
    await new Promise(x => setTimeout(x, 200));
    const audits = (await db.query(`SELECT user_email, description FROM audit_events WHERE event_type = 'payments.reconciled' ORDER BY created_at`)).rows;
    ok('each run is in the audit log, with who ran it and what it found', audits.length === 2 && audits[0].user_email === 'admin@pr.example.test' && /2 that need looking at/.test(audits[0].description),
       JSON.stringify(audits));
    r = await call(`/api/payments/paystack/reconcile?from=2026-12-10&to=2026-12-01`, T.admin);
    ok('a backwards period is a 400 with the reason', r.status === 400 && /ends before/.test(r.body.error || ''), `HTTP ${r.status} ${JSON.stringify(r.body)}`);
    paystackDown = true;
    r = await call(Q, T.admin);
    ok('Paystack refusing is a 502 that says so — not an empty report', r.status === 502 && /Paystack/.test(r.body.error || '') && !r.body.findings, `HTTP ${r.status} ${JSON.stringify(r.body)}`);
    paystackDown = false;

    section('the export opens in a spreadsheet as text');
    await db.query(`UPDATE investors SET first_name = '=cmd()' WHERE id = 'PR-A'`);
    r = await call(Q + '&format=csv', T.admin);
    const lines = String(r.text || '').replace(/^﻿/, '').split('\r\n');
    ok('it is a CSV download named for the period', r.status === 200 && /text\/csv/.test(r.headers['content-type'] || '')
       && new RegExp(`card-payment-reconciliation-${from}-to-${to}\\.csv`).test(r.headers['content-disposition'] || ''), `${r.status} ${r.headers['content-disposition']}`);
    ok('with a header and a line for each finding', lines.length === 3 && /^Finding,Client,Client ID,/.test(lines[0]), `${lines.length} lines: ${lines.join(' ¶ ').slice(0, 500)}`);
    ok('a name that begins like a formula is made text', lines.some(l => /,'=cmd\(\) Client,/.test(l)) && !lines.some(l => /,=cmd/.test(l)), lines.join(' | ').slice(0, 300));
    await db.query(`UPDATE investors SET first_name = 'Anele' WHERE id = 'PR-A'`);

    /* ═══ The panel ═════════════════════════════════════════════════ */
    section('the Transactions screen opens it');
    const ADMIN_JS = read('admin/js/admin.js');
    const txnView = ADMIN_HTML.slice(ADMIN_HTML.indexOf('id="view-transactions"'), ADMIN_HTML.indexOf('id="view-transactions"') + 6000);
    ok('there is a "Reconcile card payments" button beside Export CSV',
       /exportTransactionsCSV\(\)[\s\S]{0,300}onclick="openCardReconcile\(\)"[\s\S]{0,300}Reconcile card payments/.test(txnView));
    ok('and the panel it opens', /id="cardReconcileModal"[\s\S]{0,700}id="cardReconcileBody"/.test(ADMIN_HTML));
    ok('which asks the route, with the dates', /API\._fetch\('GET', 'payments\/paystack\/reconcile', null, \{ from, to \}\)/.test(ADMIN_JS));

    if (!CHROME) {
      ok('a headless browser is available to open the panel', false, 'none found — nothing the operator sees has been checked');
      throw new Error('no browser');
    }
    const { chromium } = require('playwright');
    browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
    const open = async (token, width = 1280) => {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      const errors = [];
      page.on('pageerror', e => errors.push(String(e.message)));
      await page.addInitScript(() => window.addEventListener('unhandledrejection',
        e => console.error('unhandled: ' + ((e.reason && e.reason.stack) || e.reason))));
      page.on('console', m => { if (m.type() === 'error' && /unhandled: /.test(m.text())) errors.push(m.text()); });
      await page.addInitScript(t => {
        try {
          localStorage.setItem('svc_token', t);
          localStorage.setItem('svc_user', JSON.stringify({ id: 'pr-admin', email: 'admin@pr.example.test', role: 'admin', first_name: 'Check' }));
        } catch (_) {}
      }, token);
      await page.route('**/*', route => route.request().url().startsWith(BASE) ? route.continue()
        : route.fulfill({ status: 200, contentType: /\.js(\?|$)/.test(route.request().url()) ? 'application/javascript' : 'text/css', body: '' }));
      await page.goto(`${BASE}/__harness.html`, { waitUntil: 'load' });
      await page.waitForFunction(() => typeof openCardReconcile === 'function', { timeout: 15000 }).catch(() => {});
      return { page, errors };
    };
    const t = s => (s || '').replace(/\s+/g, ' ').trim();
    const snap = page => page.evaluate(() => {
      const t2 = s => (s || '').replace(/\s+/g, ' ').trim();
      const v = document.getElementById('cardReconVerdict');
      return {
        open: document.getElementById('cardReconcileModal').classList.contains('open'),
        text: t2(document.getElementById('cardReconcileBody').innerText),
        wrong: v ? v.dataset.wrong : null,
        rows: [...document.querySelectorAll('#cardReconTable tbody tr')].map(tr => ({ kind: tr.dataset.kind, cells: [...tr.cells].map(c => t2(c.innerText)) })),
        from: (document.getElementById('cardReconFrom') || {}).value, to: (document.getElementById('cardReconTo') || {}).value,
        csv: !!document.getElementById('cardReconCsv'),
        err: t2((document.getElementById('cardReconError') || {}).innerText),
        spill: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        /* The table's own wrapper: does IT scroll, and does it fit the screen? */
        wrap: (() => { const tb = document.getElementById('cardReconTable'); const w = tb && tb.parentElement;
                       return w ? { overflowX: getComputedStyle(w).overflowX, scrolls: w.scrollWidth > w.clientWidth + 1,
                                    fits: w.getBoundingClientRect().right <= window.innerWidth + 1 } : null; })(),
      };
    });
    {
      const { page, errors } = await open(T.admin);
      await page.click('#btnCardReconcile');
      let s = await snap(page);
      ok('pressing it opens the panel, with the last ninety days filled in', s.open && s.to === to && s.from === from, JSON.stringify({ o: s.open, f: s.from, t: s.to }));
      ok('and says what it does before it is run', /changes? nothing|Nothing is changed/i.test(s.text) && !s.wrong, s.text.slice(0, 160));
      await page.click('#cardReconRun');
      await page.waitForSelector('#cardReconVerdict', { timeout: 15000 }).catch(() => {});
      s = await snap(page);
      ok('Run shows how many need looking at', s.wrong === '2' && /2 card credits that need looking at/.test(s.text), `${s.wrong} ${s.text.slice(0, 200)}`);
      ok('  one row for each', s.rows.length === 2 && s.rows.map(x => x.kind).sort().join() === 'credited_more_than_paid,not_found_at_paystack', JSON.stringify(s.rows.map(x => x.kind)));
      const big = s.rows.find(x => x.kind === 'credited_more_than_paid') || { cells: [] };
      const money = x => t(x).replace(/ /g, ' ');
      ok('  saying what was credited and what was paid', /49\s?999/.test(money(big.cells[2])) && /\b1[,.]00/.test(money(big.cells[3])) && /Anele Client/.test(big.cells[1]),
         JSON.stringify(big.cells));
      ok('  in words an operator can act on', /Credited more than was paid/.test(big.cells[0]) && /charged R1\.00 and the wallet was credited R49999\.00/.test(big.cells[0]), big.cells[0]);
      ok('  with the totals above them', /Card credits/i.test(s.text) && /Credited over what was paid/i.test(s.text) && /49\s?898|49\s?998/.test(money(s.text)), s.text.slice(0, 300));
      ok('  and an export', s.csv === true);
      ok('nothing on the page broke', errors.length === 0, errors.join(' | '));

      /* A name is text. */
      await db.query(`UPDATE investors SET first_name = '<img src=x onerror=window.__xss=1>' WHERE id = 'PR-A'`);
      await page.click('#cardReconRun');
      await page.waitForFunction(() => /<img/.test(document.getElementById('cardReconcileBody').innerText), { timeout: 10000 }).catch(() => {});
      const xss = await page.evaluate(() => ({ ran: window.__xss === 1, imgs: document.querySelectorAll('#cardReconcileBody img').length,
                                                shown: /<img src=x/.test(document.getElementById('cardReconcileBody').innerText) }));
      ok('a client\'s name is printed as text, not run', !xss.ran && xss.imgs === 0 && xss.shown, JSON.stringify(xss));
      await db.query(`UPDATE investors SET first_name = 'Anele' WHERE id = 'PR-A'`);

      /* An honest period. */
      await db.query(`DELETE FROM transactions WHERE id IN ('PR-T2', 'PR-T6')`);
      await page.click('#cardReconRun');
      await page.waitForFunction(() => { const v = document.getElementById('cardReconVerdict'); return v && v.dataset.wrong === '0'; }, { timeout: 10000 }).catch(() => {});
      s = await snap(page);
      ok('an honest period says "Nothing wrong found"', s.wrong === '0' && /Nothing wrong found/.test(s.text) && !/need looking at/.test(s.text), s.text.slice(0, 200));

      /* Paystack down. */
      paystackDown = true;
      await page.click('#cardReconRun');
      await page.waitForSelector('#cardReconError', { timeout: 10000 }).catch(() => {});
      s = await snap(page);
      ok('when Paystack will not answer the panel says so, and shows no verdict', /could not be run/i.test(s.err) && /Paystack/.test(s.err) && s.wrong === null, JSON.stringify({ e: s.err, w: s.wrong }));
      paystackDown = false;
      await page.close();
    }
    {
      await dep('PR-T2', 'PR-A', 49999, 'PR-BIG');
      const { page, errors } = await open(T.admin, 390);
      await page.click('#btnCardReconcile');
      await page.click('#cardReconRun');
      await page.waitForSelector('#cardReconTable', { timeout: 15000 }).catch(() => {});
      const s = await snap(page);
      ok('on a phone the table scrolls inside the panel and the page does not slide',
         s.rows.length === 1 && s.spill <= 0 && !!s.wrap && s.wrap.overflowX === 'auto' && s.wrap.scrolls && s.wrap.fits,
         JSON.stringify({ rows: s.rows.length, spill: s.spill, wrap: s.wrap }));
      ok('  and nothing broke', errors.length === 0, errors.join(' | '));
      await page.close();
    }

    loud();
  } catch (err) {
    Object.assign(console, quiet);
    if (err.message !== 'no browser') { fail++; console.log(`  ✗ the check itself failed: ${err.stack || err.message}`); }
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (srv) await new Promise(r => srv.close(r));
    await db.end().catch(() => {});
  }
  console.log(`\n  ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();

function harness(ADMIN_HTML) {
  const a = ADMIN_HTML.indexOf('<div class="modal-overlay" id="cardReconcileModal"');
  const b = ADMIN_HTML.indexOf('<div class="modal-overlay" id="referralsModal"');
  const modal = a > 0 && b > a ? ADMIN_HTML.slice(a, b) : '';
  const btn = (ADMIN_HTML.match(/<button class="btn btn--secondary btn--sm" id="btnCardReconcile"[\s\S]*?<\/button>/) || [''])[0];
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="/css/admin.css">
<link rel="stylesheet" href="/css/admin-premium.css">
<link rel="stylesheet" href="/css/admin-v2.css">
</head><body>
<div class="view active" id="view-transactions" style="padding:24px">${btn}</div>
${modal}
<script>window.StaffAuth={guard:()=>true,injectWidget(){},logout(){},setSession(){},clearSession(){}};<\/script>
<script src="/js/api.js"><\/script>
<script src="/admin/js/admin.js"><\/script>
</body></html>`;
}
