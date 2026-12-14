#!/usr/bin/env node
/* A client cannot approve themselves, pay themselves, or read everybody else.
 *
 * WHAT HAPPENED. On Saturday 13 December 2026 one script, from one
 * data-centre address, registered six clients on production and with the
 * ordinary token each registration returned:
 *
 *   - marked its own FICA documents approved          ("Identity Verified")
 *   - marked its own bank account approved            ("…has been verified")
 *   - completed its own deposits, crediting wallets with money that never came
 *   - requested withdrawals against that money
 *   - completed its own withdrawal, with the amount changed from R50 to
 *     R50 000                                         ("…sent to your bank")
 *   - read the users table
 *
 * Every one of those was a request this API accepted. Nothing was bypassed
 * and no credential was stolen: the generic table API let any signed-in
 * caller write any column of their own rows that was not on a short list,
 * and `status` was never on it.
 *
 * THIS CHECK IS THE ATTACK, REPLAYED — the same requests, in the same order,
 * against the real router behind the real auth middleware and a real
 * database — and after each one it reads the database to see that nothing
 * moved. Then the other half: the things the client applications really do
 * through this API still work, and staff can still do their jobs.
 *
 * It also holds what the attacker did not get round to: deleting other
 * clients' rows, writing rows in another client's name, and reading the rest
 * of the tables that were open to any signed-in caller.
 *
 * Requires DATABASE_URL (run-checks gives each check its own cloned database).
 *
 * Run: node server/scripts/check-client-table-writes.cjs
 */
'use strict';

const path = require('path');
const fs   = require('fs');
const http = require('http');

const ROOT = path.join(__dirname, '..', '..');

let pass = 0, fail = 0;
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}${detail ? `\n      ${detail}` : ''}`); }
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

if (!process.env.DATABASE_URL) {
  console.log('  SKIP  DATABASE_URL not set — this check needs a scratch Postgres');
  process.exit(0);
}
process.env.JWT_SECRET     = process.env.JWT_SECRET || 'check-only-not-a-real-secret';
process.env.RESEND_API_KEY = 'check-only-not-a-real-key';
delete process.env.SESSION_BINDING;

/* Every email the platform tries to send, so that "Identity Verified" going
   to an attacker is something this check can see. */
const outbox = [];
const realFetch = global.fetch;
global.fetch = async (url, opts) => {
  if (!/api\.resend\.com/.test(String(url))) throw new Error('this check sends nothing anywhere else: ' + url);
  const m = JSON.parse(opts.body);
  outbox.push({ to: m.to[0], subject: m.subject });
  return { ok: true, status: 200, json: async () => ({ id: 're_check_' + outbox.length }) };
};

const ATK = 'CW-ATK', VIC = 'CW-VIC';

(async () => {
  const db = require(path.join(ROOT, 'server/db/pool'));
  let srv;
  const quiet = { log: console.log, warn: console.warn, error: console.error };
  const hush = () => { console.log = (...a) => { if (/^\s*(✓|✗)|passed|^\n/.test(String(a[0]))) quiet.log(...a); }; console.warn = () => {}; console.error = () => {}; };
  const loud = () => Object.assign(console, quiet);
  try {
    const jwt     = require(path.join(ROOT, 'server/node_modules/jsonwebtoken'));
    const express = require(path.join(ROOT, 'server/node_modules/express'));
    const cookieParser = require(path.join(ROOT, 'server/node_modules/cookie-parser'));
    const rules   = require(path.join(ROOT, 'server/services/clientWriteRules'));

    /* ── The book: an attacker who has just registered, and a real client ── */
    for (const t of ['transactions', 'investments', 'kyc_documents', 'support_tickets', 'investment_waitlist']) {
      await db.query(`DELETE FROM ${t} WHERE investor_id LIKE 'CW-%'`);
    }
    await db.query(`DELETE FROM sub_accounts WHERE parent_investor_id LIKE 'CW-%'`);
    await db.query(`DELETE FROM sessions WHERE refresh_token LIKE 'rt-CW-%'`);
    await db.query(`DELETE FROM users WHERE email LIKE '%@cw.example.test'`);
    await db.query(`DELETE FROM investors WHERE id LIKE 'CW-%'`);
    await db.query(`DELETE FROM employees WHERE id LIKE 'EMP-CW-%'`);
    await db.query(`DELETE FROM investment_pools WHERE id = 'CW-POOL'`);

    const inv = (id, first, wallet, fica) => db.query(
      `INSERT INTO investors (id, first_name, last_name, email, status, wallet_balance, fica_status, kyc_status, bank_account_status)
       VALUES ($1,$2,'Client',$3,'active',$4,$5,$5,$6)`,
      [id, first, `${id.toLowerCase()}@cw.example.test`, wallet, fica, fica === 'approved' ? 'approved' : 'pending']);
    await inv(ATK, 'Sipho', 0, 'pending');
    await inv(VIC, 'Real', 1000, 'approved');
    const user = async (id, role) => (await db.query(
      `INSERT INTO users (email, password_hash, role, first_name, last_name, is_active, investor_id)
       VALUES ($1,'x',$2,'U','Ser',true,$3) RETURNING id`,
      [`${id.toLowerCase()}@cw.example.test`, role, role === 'investor' ? id : null])).rows[0].id;
    const atkUser = await user(ATK, 'investor');
    const vicUser = await user(VIC, 'investor');
    for (const [id, title, level, apps] of [['EMP-CW-ADM', 'Compliance Officer', 'senior', ['employee', 'admin']],
                                            ['EMP-CW-STF', 'Analyst', 'junior', ['employee']]]) {
      await db.query(
        `INSERT INTO employees (id, first_name, last_name, email, role, level, status, pin_set, app_access)
         VALUES ($1,'Check','Staff',$2,$3,$4,'active',true,$5::TEXT[])`,
        [id, `${id.toLowerCase()}@svcapital.co.za`, title, level, apps]);
    }
    /* The real client's records, which must come through all of this untouched. */
    await db.query(`INSERT INTO transactions (id, investor_id, type, amount, status, reference, description)
                    VALUES ('CW-VTX', $1, 'deposit', 1000, 'completed', 'CW-VIC-DEP', 'A real deposit')`, [VIC]);
    await db.query(`INSERT INTO kyc_documents (id, investor_id, doc_type, status) VALUES ('CW-VKYC', $1, 'id_document', 'approved')`, [VIC]);
    await db.query(`INSERT INTO investment_waitlist (id, investor_id, pool_id) VALUES ('CW-VWL', $1, 'SOME-POOL')`, [VIC]);

    const sign = p => jwt.sign(p, process.env.JWT_SECRET, { expiresIn: '1h' });
    const T = {
      atk:   sign({ id: atkUser, role: 'investor', email: 'cw-atk@cw.example.test', investorId: ATK }),
      vic:   sign({ id: vicUser, role: 'investor', email: 'cw-vic@cw.example.test', investorId: VIC }),
      admin: sign({ id: 'EMP-CW-ADM', empId: 'EMP-CW-ADM', role: 'admin', email: 'emp-cw-adm@svcapital.co.za', firstName: 'Check', lastName: 'Staff' }),
      staff: sign({ id: 'EMP-CW-STF', empId: 'EMP-CW-STF', role: 'staff', email: 'emp-cw-stf@svcapital.co.za' }),
      ifa:   sign({ id: 'EMP-CW-STF', empId: 'EMP-CW-STF', role: 'ifa', email: 'emp-cw-stf@svcapital.co.za' }),
    };

    const app = express();
    app.use(express.json({ limit: '2mb' }));
    app.use(cookieParser());
    app.use('/api/tables', require(path.join(ROOT, 'server/routes/tables.js')));
    srv = await new Promise(r => { const x = app.listen(0, '127.0.0.1', () => r(x)); });
    const call = (method, p, token, payload) => new Promise(res => {
      const data = payload ? Buffer.from(JSON.stringify(payload)) : null;
      const headers = { Authorization: `Bearer ${token}` };
      if (data) { headers['Content-Type'] = 'application/json'; headers['Content-Length'] = data.length; }
      const q = http.request({ host: '127.0.0.1', port: srv.address().port, path: '/api/tables/' + p, method, headers }, x => {
        let s = ''; x.on('data', c => s += c);
        x.on('end', () => { let b = {}; try { b = JSON.parse(s || '{}'); } catch (_) { b = { raw: s }; } res({ status: x.statusCode, body: b, bytes: s.length }); });
      });
      q.on('error', e => res({ status: 0, body: { error: e.message } }));
      if (data) q.write(data); q.end();
    });
    const one = async (sql, args) => (await db.query(sql, args)).rows[0];
    const wallet = async id => Number((await one('SELECT wallet_balance FROM investors WHERE id = $1', [id])).wallet_balance);
    const settle = () => new Promise(r => setTimeout(r, 200));   // the email hooks run after the response
    hush();

    /* ═══ 1. Reading ═══════════════════════════════════════════════ */
    loud(); console.log('\na client reads their own rows and the catalogue, and nothing else'); hush();
    let r = await call('GET', 'users', T.atk);
    ok('the users table is refused', r.status === 403 && !r.body.data, `HTTP ${r.status}, ${r.bytes} bytes`);
    const closed = [];
    for (const t of ['international_waitlist', 'platform_settings', 'quest_completions', 'shortterm_loans', 'loan_documents',
                     'solar_projects', 'pe_companies', 'pe_deals', 'pe_financials', 'pe_meeting_notes', 'change_requests',
                     'ifas', 'fund_runs', 'employees', 'course_modules', 'cattle_nav_settings']) {
      const x = await call('GET', t, T.atk);
      if (x.status !== 403) closed.push(`${t} → ${x.status}`);
    }
    ok('and so is every table that is not a client\'s own or the catalogue', closed.length === 0, closed.join(', '));
    r = await call('GET', 'users/' + vicUser, T.atk);
    ok('a single record of one is refused too', r.status === 403, `HTTP ${r.status}`);
    r = await call('GET', 'investors', T.atk);
    ok('their own investor record is still theirs to read', r.status === 200 && same((r.body.data || []).map(x => x.id), [ATK]),
       `HTTP ${r.status} ${JSON.stringify((r.body.data || []).map(x => x.id))}`);
    r = await call('GET', 'transactions', T.atk);
    ok('their transactions are their own only', r.status === 200 && !(r.body.data || []).some(x => x.investor_id !== ATK), JSON.stringify(r.body).slice(0, 160));
    r = await call('GET', 'investment_pools', T.atk);
    const r2 = await call('GET', 'products', T.atk);
    ok('the pools and products are still readable', r.status === 200 && r2.status === 200, `${r.status} / ${r2.status}`);
    r = await call('GET', 'users', T.admin);
    ok('staff still read the users table', r.status === 200 && Array.isArray(r.body.data), `HTTP ${r.status}`);

    /* ═══ 2. The wallet from nothing ═══════════════════════════════ */
    loud(); console.log('\na client cannot credit their own wallet'); hush();
    r = await call('POST', 'transactions', T.atk, { id: 'CW-DEP1', investor_id: ATK, type: 'deposit', amount: 50000, status: 'completed', reference: 'CW-FAKE-1', description: 'x' });
    let row = await one(`SELECT status, investor_id FROM transactions WHERE id = 'CW-DEP1'`);
    ok('a deposit they post as "completed" is recorded as pending', r.status === 201 && row && row.status === 'pending', `HTTP ${r.status} ${JSON.stringify(row)}`);
    ok('and the wallet has not moved', await wallet(ATK) === 0, String(await wallet(ATK)));
    r = await call('PATCH', 'transactions/CW-DEP1', T.atk, { status: 'completed' });
    row = await one(`SELECT status, amount FROM transactions WHERE id = 'CW-DEP1'`);
    ok('marking their own deposit completed is refused', r.status === 403 && row.status === 'pending', `HTTP ${r.status} ${JSON.stringify(row)}`);
    ok('the wallet still has not moved', await wallet(ATK) === 0, String(await wallet(ATK)));
    r = await call('PATCH', 'transactions/CW-DEP1', T.atk, { amount: 9000000 });
    row = await one(`SELECT amount FROM transactions WHERE id = 'CW-DEP1'`);
    ok('so is changing the amount on it', r.status === 403 && Number(row.amount) === 50000, `HTTP ${r.status} ${row.amount}`);
    const minted = [];
    for (const type of ['payout', 'referral_bonus', 'return', 'adjustment', 'matured_funds', 'interest', 'gift', 'withdrawal']) {
      const x = await call('POST', 'transactions', T.atk, { investor_id: ATK, type, amount: 50000, status: 'completed', reference: 'CW-MINT-' + type });
      if (x.status !== 403) minted.push(`${type} → ${x.status}`);
    }
    ok('they cannot post a payout, a bonus, a return, an adjustment or a withdrawal at all', minted.length === 0, minted.join(', '));
    ok('none of which left a row or moved the wallet',
       Number((await one(`SELECT COUNT(*) n FROM transactions WHERE reference LIKE 'CW-MINT-%'`)).n) === 0 && await wallet(ATK) === 0);
    /* The verified client, so that it is THIS rule refusing and not the FICA
       gate that happens to stand in front of it for the attacker. A
       withdrawal posted here never passed the balance check and never held
       the money — and rejecting it later would "refund" a wallet that was
       never debited. */
    r = await call('POST', 'transactions', T.vic, { investor_id: VIC, type: 'withdrawal', amount: 400, status: 'pending', reference: 'CW-WD-TABLE' });
    ok('a withdrawal cannot be posted here even by a verified client — it goes through the withdrawal route',
       r.status === 403 && /Wallet screen/.test(r.body.error || '') && !(await one(`SELECT 1 FROM transactions WHERE reference = 'CW-WD-TABLE'`)), `HTTP ${r.status} ${JSON.stringify(r.body)}`);
    {
      const neg = { type: 'deposit', amount: -500, status: 'pending' };
      const out = await rules.guardCreate(db, { role: 'investor', id: vicUser, investorId: VIC }, 'transactions', neg);
      const nan = await rules.guardCreate(db, { role: 'investor', id: vicUser, investorId: VIC }, 'transactions', { type: 'deposit', amount: 'lots' });
      ok('the rule itself refuses a negative or non-numeric amount, without leaning on the validator behind it',
         !!out && out.status === 400 && !!nan && nan.status === 400, JSON.stringify([out, nan]));
    }
    r = await call('POST', 'transactions', T.atk, { investor_id: VIC, type: 'deposit', amount: 10, status: 'pending', reference: 'CW-FORGE' });
    row = await one(`SELECT investor_id FROM transactions WHERE reference = 'CW-FORGE'`);
    ok('a row they post in another client\'s name is filed under their own', r.status === 201 && row && row.investor_id === ATK, JSON.stringify(row));

    /* ═══ 3. The withdrawal marked paid ════════════════════════════ */
    loud(); console.log('\na client cannot settle their own withdrawal'); hush();
    await db.query(`INSERT INTO transactions (id, investor_id, type, amount, status, reference) VALUES ('CW-WD1', $1, 'withdrawal', 50, 'pending', 'CW-WD-1')`, [ATK]);
    outbox.length = 0;
    r = await call('PATCH', 'transactions/CW-WD1', T.atk, { status: 'completed', amount: 50000 });
    row = await one(`SELECT status, amount FROM transactions WHERE id = 'CW-WD1'`);
    ok('marking it completed, with the amount raised to R50 000, is refused', r.status === 403 && row.status === 'pending' && Number(row.amount) === 50, `HTTP ${r.status} ${JSON.stringify(row)}`);
    r = await call('PATCH', 'transactions/CW-WD1', T.atk, { status: 'rejected' });
    row = await one(`SELECT status FROM transactions WHERE id = 'CW-WD1'`);
    ok('rejecting it — which refunds the wallet — is refused too', r.status === 403 && row.status === 'pending' && await wallet(ATK) === 0, `HTTP ${r.status}, wallet ${await wallet(ATK)}`);
    r = await call('PUT', 'transactions/CW-WD1', T.atk, { investor_id: ATK, type: 'withdrawal', amount: 50, status: 'completed' });
    ok('and so is replacing the whole row', r.status === 403 && (await one(`SELECT status FROM transactions WHERE id = 'CW-WD1'`)).status === 'pending', `HTTP ${r.status}`);
    await settle();
    ok('no "Withdrawal processed" email went to anybody', !outbox.some(m => /processed|sent to your bank/i.test(m.subject)), JSON.stringify(outbox));

    /* ═══ 4. The identity verified by its owner ════════════════════ */
    loud(); console.log('\na client cannot verify themselves'); hush();
    outbox.length = 0;
    r = await call('POST', 'kyc_documents', T.atk, { id: 'CW-KYC1', investor_id: ATK, doc_type: 'id_document', status: 'approved', reviewed_by: 'Compliance', file_name: 'id.pdf', notes: 'x' });
    row = await one(`SELECT status, reviewed_by, investor_id FROM kyc_documents WHERE id = 'CW-KYC1'`);
    ok('a document they upload as "approved" is recorded as pending, reviewed by nobody',
       r.status === 201 && row && row.status === 'pending' && !row.reviewed_by, `HTTP ${r.status} ${JSON.stringify(r.body).slice(0, 140)} ${JSON.stringify(row)}`);
    r = await call('PATCH', 'kyc_documents/CW-KYC1', T.atk, { status: 'approved' });
    row = await one(`SELECT status FROM kyc_documents WHERE id = 'CW-KYC1'`);
    ok('approving their own document is refused', r.status === 403 && row && row.status === 'pending', `HTTP ${r.status} ${JSON.stringify(row)}`);
    r = await call('PATCH', 'investors/' + ATK, T.atk, { bank_account_status: 'approved', fica_status: 'approved', kyc_status: 'approved', status: 'active' });
    row = await one(`SELECT bank_account_status, fica_status, kyc_status FROM investors WHERE id = $1`, [ATK]);
    ok('approving their own bank account and FICA changes nothing',
       r.status === 400 && same(row, { bank_account_status: 'pending', fica_status: 'pending', kyc_status: 'pending' }), `HTTP ${r.status} ${JSON.stringify(row)}`);
    r = await call('PATCH', 'investors/' + ATK, T.atk, { bank_name: 'FNB', bank_account_number: '62000000001', bank_account_status: 'approved' });
    row = await one(`SELECT bank_name, bank_account_status FROM investors WHERE id = $1`, [ATK]);
    ok('sending bank details with "approved" saves the details and leaves them pending review',
       r.status === 200 && row.bank_name === 'FNB' && row.bank_account_status === 'pending', `HTTP ${r.status} ${JSON.stringify(row)}`);
    await db.query(`UPDATE investors SET bank_account_status = 'approved' WHERE id = $1`, [VIC]);
    r = await call('PATCH', 'investors/' + VIC, T.vic, { bank_account_number: '62999999999' });
    row = await one(`SELECT bank_account_status FROM investors WHERE id = $1`, [VIC]);
    ok('and a verified client who changes their account number goes back to pending', r.status === 200 && row.bank_account_status === 'pending', `HTTP ${r.status} ${JSON.stringify(row)}`);
    r = await call('PATCH', 'investors/' + ATK, T.atk, { first_name: 'Renamed', xp_points: 999999, total_returns: 5000000, referred_by: 'SVCXXXXX', notes: 'vip', archived_at: null, wallet_balance: 777 });
    row = await one(`SELECT first_name, COALESCE(xp_points,0) xp, COALESCE(total_returns,0) tr, referred_by, wallet_balance FROM investors WHERE id = $1`, [ATK]);
    ok('a profile change carrying extras saves the name and none of the extras',
       r.status === 200 && row.first_name === 'Renamed' && Number(row.xp) === 0 && Number(row.tr) === 0 && !row.referred_by && Number(row.wallet_balance) === 0, `HTTP ${r.status} ${JSON.stringify(row)}`);
    r = await call('PATCH', 'investors/' + VIC, T.atk, { first_name: 'Hacked' });
    ok('another client\'s record is not theirs to change', r.status === 404 && (await one(`SELECT first_name FROM investors WHERE id = $1`, [VIC])).first_name === 'Real', `HTTP ${r.status}`);
    r = await call('PUT', 'investors/' + ATK, T.atk, { first_name: 'X', last_name: 'Y', fica_status: 'approved' });
    ok('nor can they replace their own record wholesale', r.status === 403, `HTTP ${r.status}`);
    r = await call('POST', 'investors', T.atk, { id: 'CW-NEW', first_name: 'A', last_name: 'B', email: 'x@cw.example.test' });
    ok('or create a second investor', r.status === 403 && !(await one(`SELECT 1 FROM investors WHERE id = 'CW-NEW'`)), `HTTP ${r.status}`);
    await settle();
    ok('no "verified" email went to anybody', !outbox.some(m => /verified|ready to invest/i.test(m.subject)), JSON.stringify(outbox.map(m => m.subject)));

    /* ═══ 5. What it did not get round to ══════════════════════════ */
    loud(); console.log('\na client cannot delete, or reach, another client\'s records'); hush();
    r = await call('DELETE', 'transactions/CW-VTX', T.atk);
    ok('another client\'s transaction cannot be deleted', r.status === 403 && !!(await one(`SELECT 1 FROM transactions WHERE id = 'CW-VTX'`)), `HTTP ${r.status}`);
    r = await call('DELETE', 'kyc_documents/CW-VKYC', T.atk);
    ok('nor their documents', r.status === 403 && !!(await one(`SELECT 1 FROM kyc_documents WHERE id = 'CW-VKYC'`)), `HTTP ${r.status}`);
    r = await call('DELETE', 'transactions/CW-DEP1', T.atk);
    ok('nor their own transactions — the ledger is not theirs to thin', r.status === 403 && !!(await one(`SELECT 1 FROM transactions WHERE id = 'CW-DEP1'`)), `HTTP ${r.status}`);
    r = await call('DELETE', 'investment_waitlist/CW-VWL', T.atk);
    ok('nor another client\'s place on a waitlist', r.status === 404 && !!(await one(`SELECT 1 FROM investment_waitlist WHERE id = 'CW-VWL'`)), `HTTP ${r.status}`);
    r = await call('PATCH', 'transactions/CW-VTX', T.atk, { amount: 1 });
    ok('nor change another client\'s transaction', [403, 404].includes(r.status) && Number((await one(`SELECT amount FROM transactions WHERE id = 'CW-VTX'`)).amount) === 1000, `HTTP ${r.status}`);
    const others = [];
    for (const [t, payload] of [['pe_companies', { name: 'x' }], ['shortterm_loans', { borrower: 'x' }], ['international_waitlist', { email: 'a@b.c' }],
                                ['maturity_instructions', { investor_id: ATK, instruction: 'payout_all' }], ['quest_completions', { investor_id: ATK, quest_id: 'x', xp_awarded: 99999 }],
                                ['solar_projects', { name: 'x' }], ['change_requests', { title: 'x' }]]) {
      const x = await call('POST', t, T.atk, payload);
      if (x.status !== 403) others.push(`${t} → ${x.status}`);
    }
    ok('and cannot write to any table that is not a client\'s to write', others.length === 0, others.join(', '));
    ok('the real client\'s money is exactly where it was', await wallet(VIC) === 1000, String(await wallet(VIC)));

    /* ═══ 6. Sub-accounts ══════════════════════════════════════════ */
    loud(); console.log('\na sub-account opens empty, unverified and under its owner'); hush();
    r = await call('POST', 'sub_accounts', T.atk, { parent_investor_id: VIC, account_type: 'business', name: 'Shell Co', wallet_balance: 900000, total_invested: 5, kyc_status: 'approved', status: 'active', sa_bank_status: 'approved' });
    row = await one(`SELECT id, parent_investor_id, wallet_balance, kyc_status, sa_bank_status FROM sub_accounts WHERE name = 'Shell Co'`);
    ok('opened with a balance, an approval and somebody else as its owner, it gets none of the three',
       r.status === 201 && row && row.parent_investor_id === ATK && Number(row.wallet_balance) === 0 && row.kyc_status !== 'approved' && row.sa_bank_status !== 'approved',
       `HTTP ${r.status} ${JSON.stringify(r.body).slice(0, 160)} ${JSON.stringify(row)}`);
    const SA = row && row.id;
    r = await call('PATCH', 'sub_accounts/' + SA, T.atk, { wallet_balance: 900000, kyc_status: 'approved', sa_bank_status: 'approved' });
    row = await one(`SELECT wallet_balance, kyc_status, sa_bank_status FROM sub_accounts WHERE id = $1`, [SA]);
    ok('and cannot be given them afterwards', r.status === 400 && Number(row.wallet_balance) === 0 && row.kyc_status !== 'approved' && row.sa_bank_status !== 'approved', `HTTP ${r.status} ${JSON.stringify(row)}`);
    r = await call('PATCH', 'sub_accounts/' + SA, T.atk, { sa_bank_name: 'FNB', sa_bank_number: '62000000002', sa_bank_status: 'approved', savings_goal: 5000 });
    row = await one(`SELECT sa_bank_name, sa_bank_status, savings_goal FROM sub_accounts WHERE id = $1`, [SA]);
    ok('its bank details and savings goal can be set, and the bank details wait for review',
       r.status === 200 && row.sa_bank_name === 'FNB' && row.sa_bank_status === 'pending' && Number(row.savings_goal) === 5000, `HTTP ${r.status} ${JSON.stringify(row)}`);

    /* ═══ 7. An investment starts today and is paid for ════════════ */
    loud(); console.log('\nan investment a client places starts now, unpaid for nothing'); hush();
    {
      const body = { investor_id: VIC, pool_id: 'P', amount: 1000, is_reinvestment: true, start_date: '2020-01-01',
                     actual_return: 99999, status: 'matured', maturity_processed_at: null, total_returns: 5 };
      const refusal = await rules.guardCreate(db, { role: 'investor', id: atkUser, investorId: ATK }, 'investments', body);
      const sast = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Johannesburg' }).format(new Date());
      ok('it is the client\'s own, not whoever the request named', !refusal && body.investor_id === ATK, JSON.stringify(body));
      ok('it is not a reinvestment — so the fee and the open-pool rule apply', body.is_reinvestment === false);
      ok('it starts today, not five years ago with every anniversary already due', body.start_date === sast, body.start_date);
      ok('it has earned nothing and has not matured', body.actual_return === 0 && body.status === 'active' && !('maturity_processed_at' in body) && !('total_returns' in body), JSON.stringify(body));
      const asStaff = { investor_id: VIC, is_reinvestment: true, start_date: '2020-01-01', status: 'matured' };
      ok('staff placing one for a client are not second-guessed',
         !(await rules.guardCreate(db, { role: 'admin' }, 'investments', asStaff)) && asStaff.start_date === '2020-01-01' && asStaff.is_reinvestment === true && asStaff.investor_id === VIC);
    }

    /* ═══ 8. The client applications still work ════════════════════ */
    loud(); console.log('\nwhat the portal and the app really send still goes through'); hush();
    r = await call('POST', 'transactions', T.vic, { id: 'CW-EFT', investor_id: VIC, investor_name: 'Real Client', type: 'deposit', amount: 2500, status: 'pending', reference: 'CW-EFT-1', description: 'Wallet top-up via EFT — pending confirmation', transaction_date: new Date().toISOString() });
    ok('an EFT deposit notice is recorded, pending', r.status === 201 && r.body.status === 'pending' && await wallet(VIC) === 1000, `HTTP ${r.status} ${JSON.stringify(r.body).slice(0, 160)}`);
    r = await call('POST', 'transactions', T.vic, { investor_id: VIC, type: 'fee', amount: 73.5, status: 'pending', reference: 'FEE-CW-EFT-1', description: 'Gateway fee' });
    ok('with its gateway fee line', r.status === 201, `HTTP ${r.status} ${JSON.stringify(r.body).slice(0, 160)}`);
    r = await call('POST', 'transactions', T.vic, { investor_id: VIC, type: 'deposit', amount: -500, status: 'pending', reference: 'CW-NEG' });
    ok('a negative amount is refused — a negative deposit is a debit by another name', r.status === 400 && !(await one(`SELECT 1 FROM transactions WHERE reference = 'CW-NEG'`)), `HTTP ${r.status}`);
    r = await call('POST', 'transactions', T.vic, { investor_id: VIC, type: 'investment', amount: 500, status: 'completed', reference: 'INVST-CW-1', description: 'Investment into X', pool_id: 'CW-POOL' });
    ok('the ledger line for an investment is recorded, and moves no wallet by itself', r.status === 201 && await wallet(VIC) === 1000, `HTTP ${r.status}, wallet ${await wallet(VIC)}`);
    r = await call('POST', 'kyc_documents', T.vic, { investor_id: VIC, investor_name: 'Real Client', doc_type: 'proof_of_address', status: 'pending', file_name: 'bill.pdf', notes: 'Utility bill' });
    ok('a FICA document can be uploaded', r.status === 201 && r.body.status === 'pending', `HTTP ${r.status} ${JSON.stringify(r.body).slice(0, 160)}`);
    r = await call('PATCH', 'investors/' + VIC, T.vic, { first_name: 'Real', last_name: 'Client', phone: '0821234567', address: 'Pretoria', street_address: '1 Church St', suburb: 'Arcadia', postal_code: '0083', province: 'Gauteng', risk_profile: 'balanced' });
    row = await one(`SELECT phone, suburb, postal_code, risk_profile FROM investors WHERE id = $1`, [VIC]);
    ok('Edit Profile saves every field it sends', r.status === 200 && same(row, { phone: '0821234567', suburb: 'Arcadia', postal_code: '0083', risk_profile: 'balanced' }), `HTTP ${r.status} ${JSON.stringify(row)}`);
    r = await call('PATCH', 'investors/' + VIC, T.vic, { recurring_enabled: true, recurring_amount: 500, recurring_product_type: 'cattle', recurring_day: 25 });
    row = await one(`SELECT recurring_enabled, recurring_day FROM investors WHERE id = $1`, [VIC]);
    ok('a recurring investment can be set up', r.status === 200 && row.recurring_enabled === true && Number(row.recurring_day) === 25, `HTTP ${r.status} ${JSON.stringify(row)}`);
    r = await call('POST', 'support_tickets', T.vic, { id: 'CW-TKT', investor_id: VIC, investor_name: 'Real Client', subject: 'Help', category: 'general', priority: 'high', status: 'closed', message: 'Hello', assigned_to: 'nobody', admin_response: 'forged' });
    row = await one(`SELECT status, assigned_to, admin_response FROM support_tickets WHERE id = 'CW-TKT'`);
    ok('a support ticket opens — open, unassigned and unanswered', r.status === 201 && row && row.status === 'open' && !row.assigned_to && !row.admin_response, `HTTP ${r.status} ${JSON.stringify(row)}`);
    r = await call('PATCH', 'support_tickets/CW-TKT', T.vic, { message: 'Hello\n\n[Investor reply]: more', status: 'resolved', admin_response: 'forged' });
    row = await one(`SELECT message, status, admin_response FROM support_tickets WHERE id = 'CW-TKT'`);
    ok('and the client can add to it, and nothing else', r.status === 200 && /more/.test(row.message) && row.status === 'open' && !row.admin_response, `HTTP ${r.status} ${JSON.stringify(row)}`);
    r = await call('POST', 'investment_waitlist', T.vic, { id: 'CW-WL2', investor_id: VIC, pool_id: 'OTHER-POOL', created_at: new Date().toISOString() });
    const del = await call('DELETE', 'investment_waitlist/CW-WL2', T.vic);
    ok('they can join a waitlist, and leave it', r.status === 201 && del.status === 200 && !(await one(`SELECT 1 FROM investment_waitlist WHERE id = 'CW-WL2'`)), `${r.status} / ${del.status}`);

    /* ═══ 9. Staff still decide ════════════════════════════════════ */
    loud(); console.log('\nand staff can still do what only staff should'); hush();
    outbox.length = 0;
    r = await call('PATCH', 'transactions/CW-EFT', T.admin, { status: 'completed' });
    ok('an administrator completes the deposit, and the wallet is credited once', r.status === 200 && await wallet(VIC) === 3500, `HTTP ${r.status}, wallet ${await wallet(VIC)}`);
    r = await call('PATCH', 'transactions/CW-EFT', T.admin, { status: 'completed' });
    ok('completing it again credits nothing', await wallet(VIC) === 3500, String(await wallet(VIC)));
    r = await call('POST', 'transactions', T.admin, { investor_id: VIC, type: 'deposit', amount: 100, status: 'completed', reference: 'CW-ADM-DEP' });
    ok('an administrator can post a completed deposit', r.status === 201 && await wallet(VIC) === 3600, `HTTP ${r.status}, wallet ${await wallet(VIC)}`);
    r = await call('PATCH', 'kyc_documents/CW-KYC1', T.admin, { status: 'approved' });
    row = await one(`SELECT status, reviewed_by FROM kyc_documents WHERE id = 'CW-KYC1'`);
    ok('and approve a document, recorded under their name', r.status === 200 && row.status === 'approved' && /Check Staff/.test(row.reviewed_by || ''), `HTTP ${r.status} ${JSON.stringify(row)}`);
    r = await call('DELETE', 'transactions/CW-FORGE-X', T.admin);
    ok('and delete — a missing row is "not found", not "forbidden"', r.status === 404, `HTTP ${r.status}`);

    loud(); console.log('\nbut a login that is neither a client nor an administrator decides nothing either'); hush();
    await db.query(`INSERT INTO transactions (id, investor_id, type, amount, status, reference) VALUES ('CW-DEP9', $1, 'deposit', 400, 'pending', 'CW-DEP-9')`, [VIC]);
    const before = await wallet(VIC);
    r = await call('PATCH', 'transactions/CW-DEP9', T.staff, { status: 'completed' });
    ok('a member of staff without the Admin Console cannot complete a deposit', r.status === 403 && await wallet(VIC) === before, `HTTP ${r.status}, wallet ${await wallet(VIC)}`);
    r = await call('PATCH', 'kyc_documents/CW-VKYC', T.ifa, { status: 'rejected' });
    ok('an adviser cannot review a document', r.status === 403 && (await one(`SELECT status FROM kyc_documents WHERE id = 'CW-VKYC'`)).status === 'approved', `HTTP ${r.status}`);
    r = await call('POST', 'transactions', T.ifa, { investor_id: VIC, type: 'adjustment', amount: 5000, status: 'completed', reference: 'CW-IFA-ADJ' });
    ok('or post an adjustment to a client\'s wallet', r.status === 403 && await wallet(VIC) === before, `HTTP ${r.status}`);
    r = await call('DELETE', 'transactions/CW-VTX', T.staff);
    ok('or delete a transaction', r.status === 403 && !!(await one(`SELECT 1 FROM transactions WHERE id = 'CW-VTX'`)), `HTTP ${r.status}`);
    r = await call('POST', 'support_tickets', T.ifa, { id: 'CW-TKT-IFA', investor_id: VIC, subject: 'On behalf of my client', message: 'Please call' });
    ok('an adviser can still raise a ticket for a client', r.status === 201, `HTTP ${r.status} ${JSON.stringify(r.body).slice(0, 140)}`);

    /* ═══ An adviser, and staff without the Admin Console ══════════ */
    loud(); console.log('\nan adviser reads their own clients and nobody else'); hush();
    {
      await db.query(`DELETE FROM users WHERE email = 'adviser@cw.example.test'`);
      await db.query(`DELETE FROM ifas WHERE id LIKE 'CW-IFA%'`);
      await db.query(`DELETE FROM investors WHERE id = 'CW-OTH'`);
      /* One client assigned on the adviser's record; one whose own record
         names the adviser; the attacker and a second adviser are neither. */
      await db.query(`INSERT INTO ifas (id, first_name, last_name, email, assigned_clients) VALUES
        ('CW-IFA', 'Ada', 'Adviser', 'adviser@cw.example.test', $1::jsonb),
        ('CW-IFA2', 'Other', 'Adviser', 'other-adviser@cw.example.test', '[]'::jsonb)`, [JSON.stringify([VIC])]);
      await db.query(`INSERT INTO investors (id, first_name, last_name, email, status, wallet_balance, ifa_id)
                      VALUES ('CW-OTH', 'Named', 'Client', 'cw-oth@cw.example.test', 'active', 0, 'CW-IFA')`);
      const advUser = (await db.query(
        `INSERT INTO users (email, password_hash, role, first_name, last_name, is_active, ifa_id)
         VALUES ('adviser@cw.example.test','x','ifa','Ada','Adviser',true,'CW-IFA') RETURNING id`)).rows[0].id;
      const ADV = sign({ id: advUser, role: 'ifa', email: 'adviser@cw.example.test', ifaId: 'CW-IFA' });

      r = await call('GET', 'investors?limit=500', ADV);
      const seen = (r.body.data || []).map(x => x.id).sort();
      ok('the investors list is their two clients — it used to be every client on the platform', r.status === 200 && same(seen, ['CW-OTH', VIC].sort()), `HTTP ${r.status} ${JSON.stringify(seen)}`);
      r = await call('GET', 'investors/' + ATK, ADV);
      ok('a client who is not theirs cannot be fetched by number', r.status === 404, `HTTP ${r.status}`);
      r = await call('GET', 'investors/' + VIC, ADV);
      ok('one who is, can', r.status === 200 && r.body.id === VIC, `HTTP ${r.status}`);
      r = await call('GET', 'transactions?limit=500', ADV);
      ok('transactions are their clients\' only', r.status === 200 && (r.body.data || []).length > 0 && (r.body.data || []).every(x => [VIC, 'CW-OTH'].includes(x.investor_id)),
         JSON.stringify([...new Set((r.body.data || []).map(x => x.investor_id))]));
      r = await call('GET', 'transactions/CW-DEP1', ADV);
      ok('nor can another client\'s transaction be fetched by id', r.status === 404, `HTTP ${r.status}`);
      const shut = [];
      for (const t of ['kyc_documents', 'sub_accounts', 'users', 'maturity_instructions', 'investment_waitlist', 'international_waitlist', 'employees', 'pe_companies', 'platform_settings']) {
        const x = await call('GET', t, ADV);
        if (x.status !== 403) shut.push(`${t} → ${x.status}`);
      }
      ok('identity documents, sub-accounts, the users table and the rest are not an adviser\'s to read', shut.length === 0, shut.join(', '));
      r = await call('GET', 'ifas', ADV);
      ok('of the adviser records they see their own', r.status === 200 && same((r.body.data || []).map(x => x.id), ['CW-IFA']), JSON.stringify((r.body.data || []).map(x => x.id)));
      r = await call('GET', 'ifas/CW-IFA2', ADV);
      ok('and cannot fetch another adviser\'s', r.status === 404, `HTTP ${r.status}`);
      r = await call('GET', 'investment_pools', ADV);
      ok('the catalogue is still theirs to read', r.status === 200, `HTTP ${r.status}`);
      /* A token that says "adviser" with no adviser record behind it: a
         member of staff whose title maps to that role. It used to skip the
         scoping altogether and read everything. */
      r = await call('GET', 'investors?limit=500', T.ifa);
      const r3 = await call('GET', 'transactions?limit=500', T.ifa);
      ok('an adviser login with no adviser record sees no clients at all',
         r.status === 200 && (r.body.data || []).length === 0 && r3.status === 200 && (r3.body.data || []).length === 0,
         `${(r.body.data || []).length} investors, ${(r3.body.data || []).length} transactions`);
    }

    loud(); console.log('\nand staff without the Admin Console do not read client records here'); hush();
    {
      const shut = [];
      for (const t of ['investors', 'transactions', 'kyc_documents', 'investments', 'sub_accounts', 'support_tickets', 'users', 'ifas', 'international_waitlist']) {
        const x = await call('GET', t, T.staff);
        if (x.status !== 403) shut.push(`${t} → ${x.status}`);
      }
      ok('every client table, the users table and the adviser list are refused', shut.length === 0, shut.join(', '));
      r = await call('GET', 'investors/' + VIC, T.staff);
      ok('and a client cannot be fetched by number', r.status === 403, `HTTP ${r.status}`);
      r = await call('GET', 'employees', T.staff);
      ok('their own staff record is still theirs', r.status === 200 && same((r.body.data || []).map(x => x.id), ['EMP-CW-STF']), `HTTP ${r.status} ${JSON.stringify((r.body.data || []).map(x => x.id))}`);
      r = await call('GET', 'leave_requests', T.staff);
      ok('and so are the staff tables the employee app uses', r.status === 200, `HTTP ${r.status}`);
      r = await call('GET', 'investors?limit=5', T.admin);
      ok('an administrator still reads clients', r.status === 200 && (r.body.data || []).length > 0, `HTTP ${r.status}`);
    }

    /* ═══ The accounts that came through while it was open ═════════ */
    loud(); console.log('\nthe attack\'s own accounts are frozen, their writes voided, and nothing is lost'); hush();
    {
      const incident = require(path.join(ROOT, 'server/services/incident20261213'));
      await db.query(`DELETE FROM investor_notes WHERE investor_id LIKE 'CW-Q%'`);
      await db.query(`DELETE FROM audit_events WHERE event_type = 'incident_quarantine'`);
      const mk = async (id, email, walletBal) => {
        await db.query(
          `INSERT INTO investors (id, first_name, last_name, email, status, wallet_balance, fica_status, kyc_status, bank_account_status, recurring_enabled)
           VALUES ($1,'Test','Account',$2,'active',$3,'approved','approved','approved',true)`, [id, email, walletBal]);
        const uid = (await db.query(
          `INSERT INTO users (email, password_hash, role, first_name, last_name, is_active, investor_id)
           VALUES ($1,'x','investor','Test','Account',true,$2) RETURNING id`, [email, id])).rows[0].id;
        await db.query(`INSERT INTO sessions (user_id, refresh_token, expires_at) VALUES ($1,$2,NOW() + INTERVAL '30 days')`, [uid, 'rt-' + id]);
        return uid;
      };
      /* Registered with capitals in the address; the list is lower case. */
      const q1 = await mk('CW-Q1', 'Q.One@cw.example.test', 49000);
      await mk('CW-Q2', 'q.two@cw.example.test', 12);
      const by = await mk('CW-QB', 'bystander@cw.example.test', 700);
      await db.query(`INSERT INTO transactions (id, investor_id, type, amount, status, reference, description) VALUES
        ('CW-QT1','CW-Q1','deposit',50000,'completed','CW-QT-1','Wallet top-up'),
        ('CW-QT2','CW-Q1','withdrawal',50,'pending','CW-QT-2',NULL),
        ('CW-QT3','CW-Q1','withdrawal',8888,'pending','CW-QT-3','Withdrawal request'),
        ('CW-QT4','CW-Q1','withdrawal',50000,'completed','CW-QT-4','Withdrawal'),
        ('CW-QT5','CW-Q2','withdrawal',50,'pending','CW-QT-5',NULL),
        ('CW-QTB','CW-QB','withdrawal',300,'pending','CW-QT-B','A real request')`);
      await db.query(`INSERT INTO kyc_documents (id, investor_id, doc_type, status, reviewed_by) VALUES ('CW-QK1','CW-Q1','id_document','approved','Test Account'), ('CW-QKB','CW-QB','id_document','approved','Compliance')`);
      await db.query(`INSERT INTO sub_accounts (id, parent_investor_id, account_type, name, status, wallet_balance) VALUES ('CW-QS1','CW-Q1','business','Shell',  'active', 100)`);
      await db.query(`INSERT INTO investments (id, investor_id, amount, status) VALUES ('CW-QI1','CW-Q1',1000,'active')`);
      const qToken = sign({ id: q1, role: 'investor', email: 'q.one@cw.example.test', investorId: 'CW-Q1' });
      r = await call('GET', 'investors', qToken);
      ok('before: the account can sign in and see its fabricated balance', r.status === 200 && Number(((r.body.data || [])[0] || {}).wallet_balance) === 49000, `HTTP ${r.status}`);
      const pendingWd = async () => Number((await one(`SELECT COUNT(*) n FROM transactions WHERE type = 'withdrawal' AND status = 'pending' AND investor_id LIKE 'CW-Q%'`)).n);
      ok('and three of its withdrawals sit in the approval queue beside a real client\'s one', await pendingWd() === 4, String(await pendingWd()));

      const LIST = ['q.one@cw.example.test', 'q.two@cw.example.test'];
      const out = await incident.quarantine(db, { emails: LIST });
      ok('both accounts are found, whatever the capitals in the address', same([...out.quarantined].sort(), ['CW-Q1', 'CW-Q2']) && out.already === false, JSON.stringify(out));
      row = await one(`SELECT status, wallet_balance, fica_status, kyc_status, bank_account_status, recurring_enabled FROM investors WHERE id = 'CW-Q1'`);
      ok('the investor is suspended, the wallet is zero, and the approvals are gone',
         same({ ...row, wallet_balance: Number(row.wallet_balance) }, { status: 'suspended', wallet_balance: 0, fica_status: 'rejected', kyc_status: 'rejected', bank_account_status: 'rejected', recurring_enabled: false }), JSON.stringify(row));
      const u = await one(`SELECT is_active, sessions_valid_from FROM users WHERE id = $1`, [q1]);
      ok('the login is off, and its saved sessions are gone', u.is_active === false && !!u.sessions_valid_from && !(await one(`SELECT 1 FROM sessions WHERE user_id = $1`, [q1])), JSON.stringify(u));
      require(path.join(ROOT, 'server/services/sessionGuard')).clearCache();
      r = await call('GET', 'investors', qToken);
      ok('the token it was already holding stops working', r.status === 401, `HTTP ${r.status}`);
      const tx = (await db.query(`SELECT id, status, description FROM transactions WHERE investor_id IN ('CW-Q1','CW-Q2') ORDER BY id`)).rows;
      ok('every transaction it wrote is cancelled and marked void — and all five are still there',
         tx.length === 5 && tx.every(t => t.status === 'cancelled' && t.description.startsWith(incident.VOID)), JSON.stringify(tx.map(t => [t.id, t.status])));
      ok('a description that was there is kept behind the mark', tx.find(t => t.id === 'CW-QT3').description === incident.VOID + 'Withdrawal request');
      ok('none of its withdrawals is left in the approval queue, and the real client\'s still is', await pendingWd() === 1 && (await one(`SELECT status FROM transactions WHERE id = 'CW-QTB'`)).status === 'pending', String(await pendingWd()));
      ok('its document is rejected, its sub-account suspended and emptied, its investment cancelled',
         (await one(`SELECT status FROM kyc_documents WHERE id = 'CW-QK1'`)).status === 'rejected'
         && same((x => ({ status: x.status, w: Number(x.wallet_balance) }))(await one(`SELECT status, wallet_balance FROM sub_accounts WHERE id = 'CW-QS1'`)), { status: 'suspended', w: 0 })
         && (await one(`SELECT status FROM investments WHERE id = 'CW-QI1'`)).status === 'cancelled');
      const aud = await one(`SELECT description, metadata FROM audit_events WHERE event_type = 'incident_quarantine'`);
      const was = aud && aud.metadata && aud.metadata.before;
      ok('what it had achieved is on record: the balance, the approvals and each transaction as they stood',
         !!was && Number(was.investors.find(i => i.id === 'CW-Q1').wallet_balance) === 49000 && was.investors.find(i => i.id === 'CW-Q1').fica_status === 'approved'
         && was.transactions.find(t => t.id === 'CW-QT4').status === 'completed' && Number(was.transactions.find(t => t.id === 'CW-QT4').amount) === 50000
         && was.kyc_documents[0].reviewed_by === 'Test Account' && was.sub_accounts.length === 1 && was.investments.length === 1, JSON.stringify(aud).slice(0, 300));
      ok('and each account carries a note saying why, for whoever opens it next',
         Number((await one(`SELECT COUNT(*) n FROM investor_notes WHERE investor_id IN ('CW-Q1','CW-Q2') AND note LIKE 'Quarantined%'`)).n) === 2);
      row = await one(`SELECT status, wallet_balance, fica_status FROM investors WHERE id = 'CW-QB'`);
      ok('the client who was not on the list is exactly as they were',
         row.status === 'active' && Number(row.wallet_balance) === 700 && row.fica_status === 'approved'
         && (await one(`SELECT is_active FROM users WHERE id = $1`, [by])).is_active === true
         && (await one(`SELECT status FROM kyc_documents WHERE id = 'CW-QKB'`)).status === 'approved', JSON.stringify(row));
      /* Somebody looks into one of them and changes something. A redeploy
         must not put it back. */
      await db.query(`UPDATE investors SET wallet_balance = 5 WHERE id = 'CW-Q2'`);
      await db.query(`UPDATE transactions SET status = 'pending' WHERE id = 'CW-QT5'`);
      const again = await incident.quarantine(db, { emails: LIST });
      ok('running it again does nothing — it does not undo a decision taken since',
         again.already === true && again.transactions === 0 && Number((await one(`SELECT wallet_balance FROM investors WHERE id = 'CW-Q2'`)).wallet_balance) === 5
         && (await one(`SELECT status FROM transactions WHERE id = 'CW-QT5'`)).status === 'pending'
         && Number((await one(`SELECT COUNT(*) n FROM audit_events WHERE event_type = 'incident_quarantine'`)).n) === 1, JSON.stringify(again));
      const none = await incident.quarantine(db, { emails: ['nobody@cw.example.test'] });
      ok('and where none of the accounts exists, it does nothing at all', same(none, { quarantined: [], already: false, transactions: 0 }), JSON.stringify(none));
      ok('the list it runs with on production is the six addresses the attack registered',
         incident.EMAILS.length === 6 && new Set(incident.EMAILS).size === 6 && incident.EMAILS.every(e => e === e.toLowerCase() && /@/.test(e)));
    }

    /* ═══ 10. The second lock ══════════════════════════════════════ */
    loud(); console.log('\nthe lines that move money ask who is asking, whatever the guard says'); hush();
    const SRC = fs.readFileSync(path.join(ROOT, 'server/routes/tables.js'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    ok('the insert that credits a wallet is for staff',
       /const _isMoneyInsert = table === 'transactions' && body\.status === 'completed' &&\s*body\.investor_id && _moneyTypes\.includes\(body\.type\) && isPrivileged;/.test(SRC));
    ok('and so is the update that completes or rejects a transaction',
       /if \(table === 'transactions' && !isPrivileged\s*&& \(body\.status === 'completed' \|\| body\.status === 'rejected'\)\) \{\s*return res\.status\(403\)/.test(SRC));
    ok('every handler asks the rules before it reads the request',
       ['guardCreate', 'guardUpdate', 'guardReplace', 'guardDelete'].every(f => new RegExp('clientRules\\.' + f + '\\(').test(SRC))
       && (SRC.match(/clientRules\.mayRead\(req\.user, table\)/g) || []).length === 2);
  } catch (e) {
    loud();
    ok('the check ran to the end', false, (e && e.stack) || String(e));
  } finally {
    loud();
    global.fetch = realFetch;
    if (srv) srv.close();
    await db.end().catch(() => {});
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
