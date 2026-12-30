#!/usr/bin/env node
/* A completed transaction that was a mistake can be reversed — and the
 * wallet moves with it, in the same step, or nothing does.
 *
 * ASKED FOR BY A DIRECTOR, with the Transactions page in hand: "Give me the
 * ability to change the status once it has been completed in case a mistake
 * is made", with a client who had been entered twice as the example.
 *
 * The page showed one client with three COMPLETED rows of R43 000 for one
 * deposit: credited by one member of staff, credited again by another, and
 * then debited by a third entry to put the wallet right. Nothing could mark
 * any of the three as the mistake.
 *
 * WHY THIS IS NOT "LET STAFF EDIT THE STATUS". Everything built from
 * transactions reads `status = 'completed'` as "this row moved money", and
 * the wallet has already moved when the row is written. Change the label
 * alone and the two part company: the statement stops counting a credit
 * that is still in the wallet to be withdrawn. The tables API allowed
 * exactly that edit; the console only never offered it. So:
 *
 *   · reversing moves the status AND the wallet, in one database
 *     transaction, with who and why on the row
 *   · the tables API no longer changes the status of a row that has
 *     settled, in either direction
 *
 * THE THINGS THAT MUST HOLD, each of which is a way to lose money:
 *   - the wallet moves by exactly the row's amount, once, the right way —
 *     a deposit comes out, a debit goes back
 *   - two people pressing at once take the money back once
 *   - a wallet is never taken below zero
 *   - the sub-account's wallet moves and the parent's does not
 *   - only a deposit or a wallet debit: an investment, a withdrawal and the
 *     rest each changed something besides a wallet
 *   - a card payment is refused: that money is at the gateway
 *   - admin and director only, and never a client
 *   - the client sees the row reversed, not who did it or why
 *
 * Run: node server/scripts/check-transaction-reversal.cjs
 */
'use strict';

const fs   = require('fs');
const vm   = require('vm');
const path = require('path');
const http = require('http');
const { Pool } = require('pg');
const ROOT = path.join(__dirname, '..', '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');

let pass = 0, fail = 0;
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}${detail ? `\n      ${detail}` : ''}`); }
};
const near = (a, b) => Math.abs(Number(a) - Number(b)) < 0.005;
const strip = s => s.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/^[ \t]*\/\/.*$/gm, ' ');

const ADMIN_JS = read('admin/js/admin.js');
const SERVICE  = strip(read('server/services/transactionReversal.js'));
const ROUTE    = strip(read('server/routes/manualCredit.js'));
const TABLES   = strip(read('server/routes/tables.js'));
const SETUP    = read('server/db/setup.js');

(async () => {
  if (!process.env.DATABASE_URL) { console.log('\n  SKIP  no DATABASE_URL'); process.exit(0); }
  const db = new Pool({ connectionString: process.env.DATABASE_URL });
  let srv;
  const realLog = console.log, realErr = console.error;
  const hush = () => { console.log = () => {}; console.error = () => {}; };
  const loud = () => { console.log = realLog; console.error = realErr; };
  try {
    const ready = (await db.query(
      `SELECT to_regclass('public.sub_accounts') IS NOT NULL
          AND EXISTS (SELECT 1 FROM information_schema.columns
                       WHERE table_name = 'transactions' AND column_name = 'reversal_reason') AS ready`)).rows[0].ready;
    ok('the schema has the columns a reversal is recorded in', ready,
       'transactions.reversal_reason is missing — server/db/setup.js did not add it');
    if (!ready) return;

    const TWICE = 'INV-RV-TWICE', POOR = 'INV-RV-POOR', PARENT = 'INV-RV-PARENT';
    const SA = 'SA-RV-OPEN', SA_CLOSED = 'SA-RV-CLOSED';
    const clean = async () => {
      await db.query(`DELETE FROM transactions WHERE investor_id LIKE 'INV-RV-%'`);
      await db.query(`DELETE FROM audit_events WHERE entity_id LIKE 'RV-%'`);
      await db.query(`DELETE FROM sub_accounts WHERE id LIKE 'SA-RV-%'`);
      await db.query(`DELETE FROM users WHERE email LIKE '%@rv.example.test'`);
      await db.query(`DELETE FROM employees WHERE id LIKE 'EMP-RV-%'`);
      await db.query(`DELETE FROM investors WHERE id LIKE 'INV-RV-%'`);
    };
    await clean();

    /* The case from the page. Two credits of R43 000 and a debit of R43 000:
       the wallet holds 43 000, which is right, and the ledger does not say
       so. */
    await db.query(
      `INSERT INTO investors (id, first_name, last_name, email, status, kyc_status, wallet_balance)
       VALUES ($1,'Twice','Credited','twice@rv.example.test','active','approved',43000),
              ($2,'Spent','Already','poor@rv.example.test','active','approved',100),
              ($3,'Parent','Holder','parent@rv.example.test','active','approved',1000)`,
      [TWICE, POOR, PARENT]);
    for (const [id, status, bal] of [[SA, 'active', 750], [SA_CLOSED, 'closed', 0]]) {
      await db.query(
        `INSERT INTO sub_accounts (id, parent_investor_id, account_type, name, wallet_balance, kyc_status, status)
         VALUES ($1,$2,'minor',$3,$4,'approved',$5)`, [id, PARENT, id === SA ? 'Junior Pot' : 'Closed Pot', bal, status]);
    }
    const twiceUser = (await db.query(
      `INSERT INTO users (email, password_hash, role, first_name, last_name, is_active, investor_id)
       VALUES ('twice-user@rv.example.test','x','investor','Twice','Credited',true,$1) RETURNING id`, [TWICE])).rows[0].id;

    /* A staff session is only a session while the employee exists. */
    for (const [id, email, title] of [['EMP-RV-ADM', 'admin@rv.example.test', 'Operations'],
                                      ['EMP-RV-DIR', 'director@rv.example.test', 'Director'],
                                      ['EMP-RV-FM',  'fm@rv.example.test', 'Fund Manager']]) {
      await db.query(
        `INSERT INTO employees (id, first_name, last_name, email, role, level, status, pin_set, app_access)
         VALUES ($1,'Check','Staff',$2,$3,'senior','active',true,$4::TEXT[])`, [id, email, title, ['employee', 'admin']]);
    }

    const { recordTransaction } = require(path.join(ROOT, 'server/services/ledger.js'));
    const staff = email => ({ kind: 'staff', id: 'EMP-X', email, role: 'admin', ip: '10.0.0.1' });
    const row = (id, investorId, type, amount, extra = {}) => recordTransaction(db, {
      id, investorId, type, amount, reference: id + '-REF',
      description: extra.description || 'Wallet balance adjusted', ...extra,
    }, staff(extra.by || 'first.staff@rv.example.test'));

    await row('RV-DEP-A', TWICE, 'deposit', 43000, { description: 'Manual wallet credit', by: 'second.staff@rv.example.test', notes: 'EFT ref 1234' });
    await row('RV-DEP-B', TWICE, 'deposit', 43000);
    await row('RV-DEB-C', TWICE, 'debit', -43000);
    await row('RV-PEND',  TWICE, 'deposit', 500, { status: 'pending', description: 'Wallet top-up via EFT' });
    await row('RV-CARD',  TWICE, 'deposit', 200, { gateway: 'paystack', description: 'Card top-up' });
    await row('RV-INVST', TWICE, 'investment', 1000, { description: 'Investment into a pool' });
    await row('RV-WDRAW', TWICE, 'withdrawal', 300, { description: 'Withdrawal' });
    await row('RV-FEE',   TWICE, 'platform_fee', 10, { description: 'Platform fee' });
    await row('RV-SPENT', POOR, 'deposit', 500);
    await row('RV-SA-DEP', PARENT, 'deposit', 250, { subAccountId: SA, description: 'Manual wallet credit — Junior Pot' });
    await row('RV-SA-CLOSED', PARENT, 'deposit', 80, { subAccountId: SA_CLOSED });
    await row('RV-RACE', PARENT, 'deposit', 400);
    await row('RV-TBL', PARENT, 'deposit', 100);

    process.env.JWT_SECRET = process.env.JWT_SECRET || 'check-only-secret';
    const express = require(path.join(ROOT, 'server', 'node_modules', 'express'));
    const jwt = require(path.join(ROOT, 'server', 'node_modules', 'jsonwebtoken'));
    const cookieParser = require(path.join(ROOT, 'server', 'node_modules', 'cookie-parser'));
    hush();
    const app = express();
    app.use(express.json({ limit: '2mb' }));
    app.use(cookieParser());
    app.use('/api/admin', require(path.join(ROOT, 'server/routes/manualCredit.js')));
    app.use('/api/tables', require(path.join(ROOT, 'server/routes/tables.js')));
    srv = await new Promise(r => { const x = app.listen(0, '127.0.0.1', () => r(x)); });

    const call = (method, p, token, payload) => new Promise(res => {
      const data = payload ? Buffer.from(JSON.stringify(payload)) : null;
      const headers = token ? { Authorization: `Bearer ${token}` } : {};
      if (data) { headers['Content-Type'] = 'application/json'; headers['Content-Length'] = data.length; }
      const q = http.request({ host: '127.0.0.1', port: srv.address().port, path: p, method, headers }, x => {
        let s = ''; x.on('data', c => s += c);
        x.on('end', () => { let b = {}; try { b = JSON.parse(s || '{}'); } catch (_) { b = { raw: s }; } res({ status: x.statusCode, body: b }); });
      });
      q.on('error', e => res({ status: 0, body: { error: e.message } }));
      if (data) q.write(data); q.end();
    });
    const sign = p => jwt.sign(p, process.env.JWT_SECRET, { expiresIn: '1h' });
    const T = {
      admin:    sign({ id: 'EMP-RV-ADM', empId: 'EMP-RV-ADM', role: 'admin', email: 'admin@rv.example.test', firstName: 'K', lastName: 'D' }),
      director: sign({ id: 'EMP-RV-DIR', empId: 'EMP-RV-DIR', role: 'director', email: 'director@rv.example.test' }),
      fm:       sign({ id: 'EMP-RV-FM', empId: 'EMP-RV-FM', role: 'fund_manager', email: 'fm@rv.example.test' }),
      client:   sign({ id: twiceUser, role: 'investor', email: 'twice-user@rv.example.test', investorId: TWICE }),
    };
    const reverse   = (id, reason, tok = T.admin) => call('POST', `/api/admin/transactions/${id}/reverse`, tok, { reason });
    const reinstate = (id, reason, tok = T.admin) => call('POST', `/api/admin/transactions/${id}/reinstate`, tok, { reason });
    const one    = async (sql, args) => (await db.query(sql, args)).rows[0];
    const wallet = async id => Number((await one('SELECT wallet_balance FROM investors WHERE id = $1', [id])).wallet_balance);
    const saBal  = async id => Number((await one('SELECT wallet_balance FROM sub_accounts WHERE id = $1', [id])).wallet_balance);
    const txn    = id => one('SELECT * FROM transactions WHERE id = $1', [id]);
    const rows   = async inv => Number((await one('SELECT COUNT(*) AS n FROM transactions WHERE investor_id = $1', [inv])).n);
    const { cashMovementSQL } = require(path.join(ROOT, 'server/services/ledger.js'));
    const ledger = async inv => Number((await one(
      `SELECT COALESCE(SUM(${cashMovementSQL()}), 0) AS s FROM transactions WHERE investor_id = $1 AND status = 'completed'
          AND id IN ('RV-DEP-A','RV-DEP-B','RV-DEB-C')`, [inv])).s);
    const say = title => { loud(); console.log('\n' + title); hush(); };
    const check = (...a) => { loud(); ok(...a); hush(); };

    /* ═══ 1. The case that was asked for ═══════════════════════════════ */
    say('the duplicate credit is reversed, and the wallet moves with it');
    const before = { wallet: await wallet(TWICE), rows: await rows(TWICE) };
    check('before: three completed rows, and the ledger says the client holds twice what the wallet does',
          near(before.wallet, 43000) && near(await ledger(TWICE), 86000), `wallet ${before.wallet}, ledger ${await ledger(TWICE)}`);

    /* The duplicate cannot come out while the correcting debit still
       stands: the wallet holds one 43 000, the investments above aside. */
    let r = await reverse('RV-DEB-C', 'Correcting entry no longer needed — reversing the duplicate credit instead');
    check('THE CORRECTING DEBIT IS REVERSED', r.status === 200 && r.body.success === true && r.body.status === 'reversed', `${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
    check('  and reversing a DEBIT puts the money back', near(await wallet(TWICE), 86000) && near(r.body.wallet.before, 43000) && near(r.body.wallet.after, 86000) && near(r.body.wallet.moved, 43000), `wallet ${await wallet(TWICE)} · ${JSON.stringify(r.body.wallet)}`);

    r = await reverse('RV-DEP-B', '  Credited twice for the same EFT — the other entry is RV-DEP-A  ');
    check('THE DUPLICATE DEPOSIT IS REVERSED', r.status === 200 && r.body.status === 'reversed', `${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
    check('  and reversing a DEPOSIT takes the money out', near(await wallet(TWICE), 43000) && near(r.body.wallet.moved, -43000), `wallet ${await wallet(TWICE)} · ${JSON.stringify(r.body.wallet)}`);
    check('  the answer says whose wallet and what it ended on', r.body.wallet.owner === 'investor' && r.body.wallet.id === TWICE && r.body.wallet.name === 'Twice Credited');

    const b = await txn('RV-DEP-B');
    check('THE ROW IS MARKED REVERSED, not deleted', b && b.status === 'reversed' && b.reversed_at instanceof Date);
    check('  its amount, type and reference are untouched', near(b.amount, 43000) && b.type === 'deposit' && b.reference === 'RV-DEP-B-REF');
    check('  it says WHO reversed it', b.reversed_by === 'admin@rv.example.test', b.reversed_by);
    check('  and WHY, tidied', b.reversal_reason === 'Credited twice for the same EFT — the other entry is RV-DEP-A', b.reversal_reason);
    check('  who ENTERED it is still on it', b.actor_email === 'first.staff@rv.example.test' && b.actor_kind === 'staff');
    check('NO SECOND ROW IS WRITTEN — the status is the record', await rows(TWICE) === before.rows, `${before.rows} → ${await rows(TWICE)}`);
    check('the entry that was right is untouched', (await txn('RV-DEP-A')).status === 'completed' && (await txn('RV-DEP-A')).notes === 'EFT ref 1234');
    check('AFTER: THE LEDGER AND THE WALLET AGREE — one deposit, R43 000', near(await ledger(TWICE), 43000) && near(await wallet(TWICE), 43000), `wallet ${await wallet(TWICE)}, ledger ${await ledger(TWICE)}`);

    await new Promise(res => setTimeout(res, 300));
    const ev = await one(`SELECT event_type, user_email, description FROM audit_events WHERE entity_id = 'RV-DEP-B' AND event_type = 'transaction.reversed'`);
    check('the audit trail has it, with the balance before and after and the reason',
          ev && ev.user_email === 'admin@rv.example.test' && /R86000\.00 → R43000\.00/.test(ev.description) && /Credited twice/.test(ev.description), JSON.stringify(ev));

    /* ═══ 2. Once ═══════════════════════════════════════════════════════ */
    say('it happens once');
    r = await reverse('RV-DEP-B', 'pressing it again');
    check('a second reversal of the same row is refused', r.status === 409 && r.body.code === 'status' && /already been reversed/.test(r.body.error), `${r.status} ${JSON.stringify(r.body)}`);
    check('  and takes nothing more', near(await wallet(TWICE), 43000));
    {
      const w0 = await wallet(PARENT);
      const both = await Promise.all([reverse('RV-RACE', 'two people at once — first'), reverse('RV-RACE', 'two people at once — second', T.director)]);
      const won = both.filter(x => x.status === 200).length, lost = both.filter(x => x.status === 409).length;
      check('TWO PEOPLE PRESSING AT THE SAME MOMENT: one succeeds, one is refused', won === 1 && lost === 1, both.map(x => x.status).join(', '));
      check('  and the money is taken back ONCE', near(await wallet(PARENT), w0 - 400), `${w0} → ${await wallet(PARENT)}`);
      check('  a director may do it as well as an admin', both.some(x => x.status === 200));
    }

    /* ═══ 3. A reason ═══════════════════════════════════════════════════ */
    say('it needs a reason');
    for (const [label, reason] of [['none', undefined], ['blank', '    '], ['too short to mean anything', 'oops']]) {
      r = await reverse('RV-DEP-A', reason);
      check(`${label} → refused`, r.status === 400 && r.body.code === 'reason', `${r.status} ${JSON.stringify(r.body)}`);
    }
    check('  and none of those changed anything', (await txn('RV-DEP-A')).status === 'completed' && near(await wallet(TWICE), 43000));

    /* ═══ 4. Who ════════════════════════════════════════════════════════ */
    say('admin and director only');
    r = await reverse('RV-DEP-A', 'a client trying their luck', T.client);
    check('A CLIENT IS REFUSED', r.status === 403, String(r.status));
    r = await reverse('RV-DEP-A', 'a fund manager', T.fm);
    check('a fund manager is refused', r.status === 403, String(r.status));
    r = await call('POST', '/api/admin/transactions/RV-DEP-A/reverse', null, { reason: 'nobody at all' });
    check('nobody signed in is refused', r.status === 401, String(r.status));
    r = await reinstate('RV-DEP-B', 'a client putting money back for themselves', T.client);
    check('and a client cannot put a reversed credit back either', r.status === 403 && near(await wallet(TWICE), 43000), String(r.status));
    check('  nothing moved', (await txn('RV-DEP-A')).status === 'completed' && (await txn('RV-DEP-B')).status === 'reversed');
    check('every route in the file sits behind the role guard', /router\.use\(requireAuth, requireRole\('admin', 'director'\)\)/.test(ROUTE)
          && ROUTE.indexOf("router.use(requireAuth, requireRole('admin', 'director'))") < ROUTE.indexOf('/transactions/:id/'));

    /* ═══ 5. Never below zero ═══════════════════════════════════════════ */
    say('a wallet is never taken below zero');
    r = await reverse('RV-SPENT', 'Deposit entered against the wrong client');
    check('A DEPOSIT THE CLIENT HAS ALREADY USED IS REFUSED', r.status === 409 && r.body.code === 'insufficient', `${r.status} ${JSON.stringify(r.body)}`);
    check('  it says what the wallet holds and what was asked', /holds R100\.00/.test(r.body.error) && /R500\.00/.test(r.body.error) && /Nothing was changed/.test(r.body.error), r.body.error);
    check('  the wallet is untouched', near(await wallet(POOR), 100));
    check('  and the row is still completed', (await txn('RV-SPENT')).status === 'completed' && (await txn('RV-SPENT')).reversed_at === null);

    /* ═══ 6. What it will not touch ═════════════════════════════════════ */
    say('only a row whose only effect was on a wallet');
    const w6 = await wallet(TWICE);
    for (const [id, what] of [['RV-INVST', 'an investment'], ['RV-WDRAW', 'a withdrawal'], ['RV-FEE', 'a platform fee']]) {
      r = await reverse(id, 'this was a mistake too');
      check(`${what} is refused`, r.status === 409 && r.body.code === 'type' && /Only a deposit or a wallet debit/.test(r.body.error), `${r.status} ${JSON.stringify(r.body).slice(0, 160)}`);
    }
    r = await reverse('RV-CARD', 'card payment made in error');
    check('A CARD PAYMENT IS REFUSED — that money is at the gateway', r.status === 409 && r.body.code === 'gateway' && /paystack/.test(r.body.error) && /refund/.test(r.body.error), `${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
    r = await reverse('RV-PEND', 'not yet approved');
    check('a deposit that never completed is refused: it moved nothing', r.status === 409 && r.body.code === 'status' && /this one is pending/.test(r.body.error), `${r.status} ${JSON.stringify(r.body)}`);
    r = await reverse('RV-NO-SUCH-ROW', 'no such transaction');
    check('a transaction that does not exist is not found', r.status === 404);
    check('  none of those moved the wallet or a status', near(await wallet(TWICE), w6)
          && (await db.query(`SELECT 1 FROM transactions WHERE id IN ('RV-INVST','RV-WDRAW','RV-FEE','RV-CARD') AND status <> 'completed'`)).rowCount === 0
          && (await txn('RV-PEND')).status === 'pending');

    /* ═══ 7. Two pots ═══════════════════════════════════════════════════ */
    say('a sub-account deposit comes out of the sub-account');
    {
      const p0 = await wallet(PARENT), s0 = await saBal(SA);
      r = await reverse('RV-SA-DEP', 'Credited to the wrong sub-account');
      check('it is reversed', r.status === 200 && r.body.wallet.owner === 'sub_account' && r.body.wallet.id === SA && r.body.wallet.name === 'Junior Pot', `${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
      check('THE SUB-ACCOUNT WALLET MOVES', near(await saBal(SA), s0 - 250), `${s0} → ${await saBal(SA)}`);
      check('AND THE PARENT WALLET DOES NOT', near(await wallet(PARENT), p0), `${p0} → ${await wallet(PARENT)}`);
      r = await reverse('RV-SA-CLOSED', 'credit to a pot that was later closed');
      check('a closed sub-account is refused: closing swept it', r.status === 409 && r.body.code === 'closed' && (await txn('RV-SA-CLOSED')).status === 'completed', `${r.status} ${JSON.stringify(r.body).slice(0, 160)}`);
    }

    /* ═══ 8. Back again ═════════════════════════════════════════════════ */
    say('a reversal that was itself the mistake can be put back');
    r = await reinstate('RV-DEP-A', 'not reversed');
    check('a row that is not reversed cannot be "put back"', r.status === 409 && r.body.code === 'status' && near(await wallet(TWICE), 43000), `${r.status} ${JSON.stringify(r.body)}`);
    r = await reinstate('RV-DEP-B', '');
    check('putting back needs a reason too', r.status === 400 && r.body.code === 'reason');
    r = await reinstate('RV-DEP-B', 'Reversed the wrong one of the two entries');
    check('THE DEPOSIT IS COMPLETED AGAIN', r.status === 200 && r.body.status === 'completed', `${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
    check('  and the money is back in the wallet', near(await wallet(TWICE), 86000) && near(r.body.wallet.moved, 43000), `wallet ${await wallet(TWICE)}`);
    const b2 = await txn('RV-DEP-B');
    check('  the row no longer claims to be reversed', b2.status === 'completed' && b2.reversed_at === null && b2.reversed_by === null && b2.reversal_reason === null);
    check('  but its notes keep BOTH steps, with names and reasons',
          /reversed by admin@rv\.example\.test: Credited twice/.test(b2.notes) && /put back to completed by admin@rv\.example\.test: Reversed the wrong one/.test(b2.notes), b2.notes);
    r = await reinstate('RV-DEB-C', 'The correcting debit should stand after all');
    check('putting a DEBIT back takes the money out again', r.status === 200 && near(await wallet(TWICE), 43000), `${r.status} wallet ${await wallet(TWICE)}`);
    {
      await reverse('RV-DEB-C', 'reversing the debit again, for the next test');          // wallet 86 000
      await db.query('UPDATE investors SET wallet_balance = 10 WHERE id = $1', [TWICE]);   // …since spent
      r = await reinstate('RV-DEB-C', 'put the debit back');
      check('a debit is not put back onto a wallet that cannot cover it', r.status === 409 && r.body.code === 'insufficient' && near(await wallet(TWICE), 10) && (await txn('RV-DEB-C')).status === 'reversed', `${r.status} ${JSON.stringify(r.body).slice(0, 160)}`);
      await db.query('UPDATE investors SET wallet_balance = 86000 WHERE id = $1', [TWICE]);
    }
    await new Promise(res => setTimeout(res, 300));
    check('putting back is on the audit trail under its own name', !!(await one(`SELECT 1 AS x FROM audit_events WHERE entity_id = 'RV-DEP-B' AND event_type = 'transaction.reinstated'`)));

    /* ═══ 9. The side door ══════════════════════════════════════════════ */
    say('and the tables API can no longer change a settled status by itself');
    {
      const patch = (id, body, tok = T.admin) => call('PATCH', `/api/tables/transactions/${id}`, tok, body);
      const w0 = await wallet(PARENT);
      r = await patch('RV-TBL', { status: 'failed' });
      check('A COMPLETED DEPOSIT CANNOT BE SET TO "failed" — the label would change and the money stay', r.status === 409 && r.body.code === 'use_reversal', `${r.status} ${JSON.stringify(r.body).slice(0, 160)}`);
      check('  it is still completed, and the wallet as it was', (await txn('RV-TBL')).status === 'completed' && near(await wallet(PARENT), w0));
      r = await patch('RV-TBL', { status: 'reversed' });
      /* Refused twice over: 'reversed' is not a status this route accepts
         for any table, and the guard is behind that. */
      check('nor to "reversed", which would skip the wallet, the reason and the name', [400, 409].includes(r.status) && (await txn('RV-TBL')).status === 'completed' && near(await wallet(PARENT), w0), `${r.status} ${JSON.stringify(r.body).slice(0, 160)}`);
      r = await patch('RV-PEND', { status: 'reversed' });
      check('a pending row cannot be given "reversed" either', [400, 409].includes(r.status) && (await txn('RV-PEND')).status === 'pending', `${r.status}`);
      check('"reversed" is not a status the tables API will write at all', !/STATUS_FIELDS\s*=\s*\{[^\n]*'reversed'/.test(TABLES));

      const e0 = await wallet(TWICE);
      await reverse('RV-DEP-B', 'reversed again, to try the side door');   // wallet −43 000
      r = await patch('RV-DEP-B', { status: 'completed' });
      check('A REVERSED ROW CANNOT BE "completed" THROUGH IT — that path credits the wallet, with no reason', r.status === 409 && r.body.code === 'use_reversal', `${r.status} ${JSON.stringify(r.body).slice(0, 160)}`);
      check('  the wallet was not credited', near(await wallet(TWICE), e0 - 43000) && (await txn('RV-DEP-B')).status === 'reversed', `wallet ${await wallet(TWICE)}`);

      r = await patch('RV-TBL', { description: 'Wallet balance adjusted (EFT 5512)' });
      check('a completed row can still have its description corrected', r.status === 200 && (await txn('RV-TBL')).description === 'Wallet balance adjusted (EFT 5512)', `${r.status}`);
      r = await patch('RV-TBL', { status: 'completed' });
      check('re-saving a completed row as completed is still a harmless no-op', r.status === 200 && near(await wallet(PARENT), w0));
      const pe = await wallet(TWICE);
      r = await patch('RV-PEND', { status: 'completed' });
      check('AND A PENDING DEPOSIT IS STILL APPROVED THE WAY IT ALWAYS WAS, credited once', r.status === 200 && near(await wallet(TWICE), pe + 500) && (await txn('RV-PEND')).status === 'completed', `${r.status} wallet ${pe} → ${await wallet(TWICE)}`);
    }

    /* ═══ 10. What the client is told ═══════════════════════════════════ */
    say('the client sees that it was reversed, and not who or why');
    {
      r = await call('GET', '/api/tables/transactions?limit=100', T.client);
      const mine = (r.body.data || []).find(t => t.id === 'RV-DEP-B');
      check('the client can read their own reversed row', r.status === 200 && !!mine, `${r.status}`);
      check('IT SAYS reversed', mine && mine.status === 'reversed' && !!mine.reversed_at);
      check('IT DOES NOT SAY WHO', mine && !('reversed_by' in mine) && !('actor_email' in mine), JSON.stringify(Object.keys(mine || {})));
      check('NOR WHY — the reason was written for colleagues', mine && !('reversal_reason' in mine) && !mine.notes && !JSON.stringify(mine).includes('side door'));
      r = await call('GET', '/api/tables/transactions?limit=200', T.admin);
      const seen = (r.body.data || []).find(t => t.id === 'RV-DEP-B');
      check('staff are shown both', seen && seen.reversed_by === 'admin@rv.example.test' && /side door/.test(seen.reversal_reason || ''), JSON.stringify(seen && { by: seen.reversed_by, why: seen.reversal_reason }));

      /* The statement's own rule, run as the portal runs it. */
      const core = read('js/portal-core.js');
      const fn = core.slice(core.indexOf('function _stmtCounts(t)'), core.indexOf('/* The signed effect of one transaction'));
      const counts = vm.runInNewContext(`(${fn.trim().replace(/^function _stmtCounts/, 'function')})`);
      check('a reversed row is LISTED on the client\'s statement and counted in none of its figures', counts({ status: 'completed' }) === true && counts({ status: 'reversed' }) === false);
    }

    /* ═══ 11. The console ═══════════════════════════════════════════════ */
    say('the console offers it where the server will do it');
    {
      const el = () => ({ innerHTML: '', textContent: '', value: '', title: '', style: {}, dataset: {}, checked: false, disabled: false,
        classList: { add() {}, remove() {}, toggle() {}, contains: () => false }, querySelector: () => null, querySelectorAll: () => [],
        addEventListener() {}, appendChild() {}, setAttribute() {}, getAttribute: () => null, hasAttribute: () => false,
        closest: () => null, dispatchEvent() {}, focus() {}, click() {} });
      const els = {};
      const ctx = { console: { log() {}, warn() {}, error() {} },
        document: { getElementById: id => (els[id] || (els[id] = el())), querySelector: () => null, querySelectorAll: () => [],
                    addEventListener() {}, createElement: () => el(), body: el(), head: el(), documentElement: el() },
        location: { search: '', pathname: '/admin/', origin: 'https://x', href: '', hash: '' },
        localStorage: { getItem: () => null, setItem() {}, removeItem() {} }, sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
        navigator: { userAgent: '' }, fetch: async () => ({ ok: true, json: async () => ({}) }),
        setTimeout, clearTimeout, setInterval: () => 0, clearInterval, encodeURIComponent, decodeURIComponent,
        addEventListener() {}, removeEventListener() {}, URL: { createObjectURL: () => 'blob:', revokeObjectURL() {} },
        Blob: function () {}, alert() {}, confirm: () => true, prompt: () => null,
        btoa: s => Buffer.from(s, 'binary').toString('base64'), atob: s => Buffer.from(s, 'base64').toString('binary'),
        Chart: function () { this.destroy = () => {}; }, EventSource: function () { this.close = () => {}; this.addEventListener = () => {}; } };
      ctx.window = ctx; ctx.globalThis = ctx; ctx.self = ctx;
      vm.createContext(ctx);
      let bootErr = null;
      try { vm.runInContext(read('js/api.js'), ctx); vm.runInContext(ADMIN_JS, ctx); } catch (e) { bootErr = e.message; }
      check('the console still loads', bootErr === null, bootErr);
      if (!bootErr) {
        const run = expr => vm.runInContext(expr, ctx);
        const TX = [
          { id: 'C1', investor_id: 'I1', type: 'deposit', amount: '43000.00', status: 'completed', reference: 'OVR-1', created_at: '2026-12-30T08:00:00Z', actor_kind: 'staff', actor_email: 'first.staff@x' },
          { id: 'C2', investor_id: 'I1', type: 'debit', amount: '-43000.00', status: 'completed', reference: 'OVR-2', created_at: '2026-12-30T08:01:00Z' },
          { id: 'C3', investor_id: 'I1', type: 'deposit', amount: '43000.00', status: 'reversed', reference: 'OVR-3', created_at: '2026-12-30T08:02:00Z', reversed_by: 'admin@x', reversal_reason: 'Credited <twice>' },
          { id: 'C4', investor_id: 'I1', type: 'deposit', amount: '200.00', status: 'completed', reference: 'PSK-4', gateway: 'paystack', created_at: '2026-12-30T08:03:00Z' },
          { id: 'C5', investor_id: 'I1', type: 'investment', amount: '1000.00', status: 'completed', reference: 'INV-5', created_at: '2026-12-30T08:04:00Z' },
          { id: 'C6', investor_id: 'I1', type: 'deposit', amount: '50.00', status: 'pending', reference: 'EFT-6', created_at: '2026-12-30T08:05:00Z' },
        ];
        const draw = role => {
          run(`Auth.getUser = () => (${JSON.stringify({ role })});
               STATE.investors = [{ id: 'I1', first_name: 'Twice', last_name: 'Credited', wallet_balance: 43000 }];
               STATE.transactions = ${JSON.stringify(TX)}; filteredTxns = STATE.transactions.slice(); txnPage = 1; renderTxnTable();`);
          const html = els.txnBody.innerHTML;
          return Object.fromEntries(TX.map((t, i) => {
            const cells = html.split('<tr>')[TX.length - i] || '';   // newest first
            return [t.id, cells];
          }));
        };
        const a = draw('admin');
        const control = c => /<select[^>]*onchange='moveTxnStatus\(/.test(c);
        check('A COMPLETED DEPOSIT\'S STATUS IS A CONTROL: Completed, or Reversed', control(a.C1) && /<option value="completed" selected>Completed<\/option>\s*<option value="reversed" >Reversed<\/option>/.test(a.C1), a.C1.slice(0, 300));
        check('so is a completed wallet debit\'s', control(a.C2));
        check('A REVERSED ROW OFFERS THE WAY BACK, with Reversed showing', control(a.C3) && /<option value="reversed" selected>Reversed<\/option>/.test(a.C3));
        check('  and says who reversed it, with the reason on hover, escaped', /by admin@x/.test(a.C3) && /Credited &lt;twice&gt;/.test(a.C3) && !/<twice>/.test(a.C3));
        check('  its amount is struck through: it counts for nothing', /line-through/.test(a.C3) && !/line-through/.test(a.C1));
        check('a card payment is a plain badge — it cannot be reversed here', !control(a.C4) && /badge/.test(a.C4));
        check('an investment is a plain badge', !control(a.C5) && /badge/.test(a.C5));
        check('a pending deposit keeps the control it always had', /onchange="changeTxnStatus\('C6'/.test(a.C6) && !control(a.C6));
        const f = draw('fund_manager');
        check('somebody who is not an admin or director is not offered it', !control(f.C1) && !control(f.C3) && /badge/.test(f.C1));
        check('the direction is worked out one way, both ways round',
              run(`[_txnMoveSign({type:'deposit'},'reversed'), _txnMoveSign({type:'debit'},'reversed'), _txnMoveSign({type:'deposit'},'completed'), _txnMoveSign({type:'debit'},'completed')].join()`) === '-1,1,1,-1');
        check('the console offers exactly the types the server will reverse',
              JSON.stringify(run('TXN_REVERSIBLE_TYPES').slice().sort()) === JSON.stringify(Object.keys(require(path.join(ROOT, 'server/services/transactionReversal.js')).EFFECT).sort()));
      }
      const code = strip(ADMIN_JS);
      check('it calls the reversal routes, never the tables API, to move a settled row',
            /admin\/transactions\/\$\{encodeURIComponent\(txnId\)\}\/\$\{to === 'reversed' \? 'reverse' : 'reinstate'\}/.test(code));
      check('it shows the balance the SERVER ended on', /holder\.wallet_balance = res\.wallet\.after/.test(code));
      check('a control that was called off goes back to what the row is', /const settle = \(\) => \{ if \(selectEl\) selectEl\.value = t \? t\.status : 'completed'; \};/.test(code));
      check('the status filter can find reversed rows', /<option value="reversed">Reversed<\/option>/.test(read('admin/index.html')));
    }

    /* ═══ 12. And it stays ══════════════════════════════════════════════ */
    say('and it stays that way');
    check('the wallet and the row are locked before either is read for the decision',
          /FROM transactions WHERE id = \$1 FOR UPDATE/.test(SERVICE) && /FROM investors WHERE id = \$1 FOR UPDATE/.test(SERVICE) && /FROM sub_accounts WHERE id = \$1 FOR UPDATE/.test(SERVICE));
    check('the status update is conditional on the status it found', /WHERE id = \$1 AND status = 'completed'/.test(SERVICE) && /WHERE id = \$1 AND status = 'reversed'/.test(SERVICE));
    check('the reason and the name are withheld from clients by name', /transactions: \['actor_id', 'actor_email', 'actor_role', 'actor_ip',\s*'reversed_by', 'reversal_reason'\]/.test(TABLES));
    check('the columns are added on every environment as it starts', /ALTER TABLE transactions ADD COLUMN reversed_by TEXT/.test(SETUP) && /ALTER TABLE transactions ADD COLUMN reversal_reason TEXT/.test(SETUP));
    check('staff are told it exists, and where', /'transaction-reversal-2026-12'/.test(SETUP) && /Console \\u2192 Transactions \\u2192 the Status column/.test(SETUP) && /ON CONFLICT \(id\) DO NOTHING/.test(SETUP.slice(SETUP.indexOf('88. Announce reversing'), SETUP.indexOf("'transaction-reversal-2026-12'"))));

    loud();
    await clean();
  } catch (err) {
    loud();
    fail++;
    console.log(`  ✗ the check itself threw\n      ${err.stack || err.message}`);
  } finally {
    loud();
    if (srv) srv.close();
    await db.end().catch(() => {});
    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
  }
})();
