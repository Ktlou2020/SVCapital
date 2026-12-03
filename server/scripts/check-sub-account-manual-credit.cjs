#!/usr/bin/env node
/* Funds can be added to a sub-account's wallet by hand, and only through
 * the one audited path.
 *
 * ASKED FOR: "Give me the ability to add funds manually to sub accounts."
 *
 * A sub-account holds its OWN wallet_balance, separate from its parent's.
 * Several paths already knew that split - the tables API, the EFT
 * approval - but the console's manual credit did not: /admin/manual-credit
 * read one id, credited investors.wallet_balance, and had no way to name a
 * sub-account at all.
 *
 * WHY IT GOES THROUGH THIS ENDPOINT AND NOT THE TABLES API. Posting a
 * completed deposit row with a sub_account_id would credit the right
 * wallet - routes/tables.js applies the same split - and would skip the
 * AML assessment, the ledger's actor columns and the wallet.manual_credit
 * audit entry, none of which that route runs. On a platform where the
 * largest deposits arrive by bank transfer and are credited by hand, that
 * is the path the rules most need to see. routes/manualCredit.js says the
 * same where the AML call is made.
 *
 * The console's OTHER manual credit - the "Add Funds" button on the
 * investor list - used to do exactly that: a browser prompt(), a deposit
 * row through the tables API, no notes, no confirmation, no AML, no audit
 * entry. It now opens the same modal as everything else.
 *
 * THE THREE THINGS THAT MUST HOLD, and each is a way to lose money:
 *   - the sub-account's wallet moves and THE PARENT'S DOES NOT. Two pots;
 *     crediting both invents the amount twice.
 *   - the parent is read off the sub-account, never from the request. The
 *     AML assessment is raised against the legal person behind the wallet,
 *     so letting the caller name that person separately would let a credit
 *     be assessed against the wrong one.
 *   - a closed sub-account is refused. Closing sweeps the wallet to zero
 *     and settles it; a credit after that sits where nobody can reach it.
 *
 * Run: node server/scripts/check-sub-account-manual-credit.cjs
 */
'use strict';

const path = require('path');
const { Pool } = require('pg');
const ROOT = path.join(__dirname, '..', '..');

let pass = 0, fail = 0;
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}${detail ? `\n      ${detail}` : ''}`); }
};

const ADMIN = require('fs').readFileSync(path.join(ROOT, 'admin/js/admin.js'), 'utf8');
const SRC   = require('fs').readFileSync(path.join(ROOT, 'server/routes/manualCredit.js'), 'utf8');

(async () => {
  if (!process.env.DATABASE_URL) { console.log('\n  SKIP  no DATABASE_URL'); process.exit(0); }
  const db = new Pool({ connectionString: process.env.DATABASE_URL });
  let srv;
  try {
    const r = (await db.query(
      `SELECT to_regclass('public.sub_accounts') IS NOT NULL AS ready`)).rows[0];
    if (!r.ready) { console.log('\n  SKIP  no sub_accounts table here'); return; }

    const INV = 'INV-MC-CHK', INV2 = 'INV-MC-CHK-2';
    const SA = 'SA-MC-CHK', SA_CLOSED = 'SA-MC-CHK-CLOSED', SA_OTHER = 'SA-MC-CHK-OTHER';
    const clean = async () => {
      await db.query(`DELETE FROM transactions  WHERE investor_id LIKE 'INV-MC-CHK%'`);
      await db.query(`DELETE FROM support_tickets WHERE investor_id LIKE 'INV-MC-CHK%'`);
      await db.query(`DELETE FROM audit_events   WHERE entity_id LIKE '%MC-CHK%'`);
      await db.query(`DELETE FROM sub_accounts   WHERE id LIKE 'SA-MC-CHK%'`);
      await db.query(`DELETE FROM investors      WHERE id LIKE 'INV-MC-CHK%'`);
    };
    await clean();

    await db.query(
      `INSERT INTO investors (id, first_name, last_name, email, status, kyc_status, wallet_balance)
       VALUES ($1,'Manual','Credit','mc-chk@example.test','active','approved',1000),
              ($2,'Other','Parent','mc-chk2@example.test','active','approved',1000)`,
      [INV, INV2]);
    const mkSa = (id, parent, name, status, bal) => db.query(
      `INSERT INTO sub_accounts (id, parent_investor_id, account_type, name,
                                 wallet_balance, kyc_status, status)
       VALUES ($1,$2,'minor',$3,$4,'approved',$5)`, [id, parent, name, bal, status]);
    await mkSa(SA,        INV,  'Thabo Junior',  'active', 500);
    await mkSa(SA_CLOSED, INV,  'Closed Pot',    'closed', 0);
    await mkSa(SA_OTHER,  INV2, 'Someone Else',  'active', 250);

    const express = require('express');
    process.env.JWT_SECRET = process.env.JWT_SECRET || 'check-only-secret';
    const jwt = require(path.join(ROOT, 'server', 'node_modules', 'jsonwebtoken'));
    const app = express();
    app.use(express.json({ limit: '2mb' }));
    app.use('/api/admin', require(path.join(ROOT, 'server/routes/manualCredit.js')));
    srv = await new Promise(res => { const x = app.listen(0, () => res(x)); });

    const call = (p, token, body) => new Promise(res => {
      const http = require('http');
      const payload = Buffer.from(JSON.stringify(body || {}));
      const q = http.request({ port: srv.address().port, path: p, method: 'POST',
        headers: { Authorization: `Bearer ${token}`,
                   'Content-Type': 'application/json', 'Content-Length': payload.length } },
        x => { let s = ''; x.on('data', c => s += c);
               x.on('end', () => { let b = {}; try { b = JSON.parse(s || '{}'); } catch (_) { b = { raw: s }; }
                                   res({ status: x.statusCode, body: b }); }); });
      q.on('error', e => res({ status: 0, body: { error: e.message } }));
      q.write(payload); q.end();
    });
    const adminTok = jwt.sign({ id: 'u-admin', role: 'admin', email: 'admin@example.test' },
                              process.env.JWT_SECRET);
    const clientTok = jwt.sign({ id: 'u-cli', role: 'investor', investorId: INV },
                               process.env.JWT_SECRET);

    const saBal  = async id => parseFloat((await db.query(
      'SELECT wallet_balance FROM sub_accounts WHERE id = $1', [id])).rows[0].wallet_balance);
    const invBal = async id => parseFloat((await db.query(
      'SELECT wallet_balance FROM investors WHERE id = $1', [id])).rows[0].wallet_balance);
    const credit = (body) => call('/api/admin/manual-credit', adminTok, body);

    console.log('\nfunds go into the sub-account that was named');
    {
      const before = { sa: await saBal(SA), parent: await invBal(INV) };
      const res = await credit({ investorId: INV, subAccountId: SA, amount: 750.50,
                                 notes: 'EFT ref ABC123 matched' });
      ok('THE CREDIT IS ACCEPTED', res.status === 200 && res.body.success === true,
         `${res.status} ${JSON.stringify(res.body).slice(0, 200)}`);
      ok('  and it says which wallet it moved',
         res.body.credited_to === 'sub_account' && res.body.sub_account_id === SA,
         JSON.stringify(res.body));

      ok('THE SUB-ACCOUNT WALLET MOVES BY THE AMOUNT',
         Math.abs(await saBal(SA) - (before.sa + 750.50)) < 0.005,
         `${before.sa} → ${await saBal(SA)}`);
      /* THE OTHER POT. Crediting both is how an amount gets invented
         twice, and it is invisible until somebody reconciles. */
      ok('AND THE PARENT WALLET DOES NOT MOVE AT ALL',
         Math.abs(await invBal(INV) - before.parent) < 0.005,
         `parent ${before.parent} → ${await invBal(INV)}`);

      const { rows: tx } = await db.query(
        `SELECT type, amount, sub_account_id, investor_id, actor_kind, actor_email, notes
           FROM transactions WHERE reference = $1`, [res.body.reference]);
      ok('  a ledger row is written', tx.length === 1, JSON.stringify(tx));
      ok('  against the sub-account', tx[0] && tx[0].sub_account_id === SA, JSON.stringify(tx[0]));
      ok('  and the parent, so the money has an owner',
         tx[0] && tx[0].investor_id === INV, JSON.stringify(tx[0]));
      ok('  carrying who did it',
         tx[0] && tx[0].actor_kind === 'staff' && /admin@example/.test(tx[0].actor_email || ''),
         JSON.stringify(tx[0]));
      ok('  and the reason given',
         tx[0] && /ABC123/.test(tx[0].notes || ''), JSON.stringify(tx[0] && tx[0].notes));

      const { rows: ev } = await db.query(
        `SELECT entity_type, entity_id, description FROM audit_events
          WHERE event_type = 'wallet.manual_credit' AND entity_id = $1`, [SA]);
      ok('AND IT IS AUDITED AGAINST THE SUB-ACCOUNT',
         ev.length === 1 && ev[0].entity_type === 'sub_accounts',
         JSON.stringify(ev));
      ok('  naming the sub-account and the parent',
         ev[0] && /Thabo Junior/.test(ev[0].description) && /Manual Credit/.test(ev[0].description),
         ev[0] && ev[0].description);
    }

    console.log('\nand the parent’s own wallet is still credited the old way');
    {
      const before = { sa: await saBal(SA), parent: await invBal(INV) };
      const res = await credit({ investorId: INV, amount: 300 });
      ok('a credit with no sub-account is accepted',
         res.status === 200 && res.body.credited_to === 'investor',
         `${res.status} ${JSON.stringify(res.body).slice(0, 160)}`);
      ok('THE PARENT WALLET MOVES',
         Math.abs(await invBal(INV) - (before.parent + 300)) < 0.005,
         `${before.parent} → ${await invBal(INV)}`);
      ok('AND NO SUB-ACCOUNT IS TOUCHED',
         Math.abs(await saBal(SA) - before.sa) < 0.005,
         `${before.sa} → ${await saBal(SA)}`);
    }

    console.log('\nand a closed sub-account is refused, because closing sweeps it');
    {
      const before = { sa: await saBal(SA_CLOSED), parent: await invBal(INV) };
      const res = await credit({ investorId: INV, subAccountId: SA_CLOSED, amount: 100 });
      ok('IT IS REFUSED', res.status === 409, `${res.status} ${JSON.stringify(res.body)}`);
      ok('  saying why, and what to do instead',
         /closed/i.test(res.body.error || '') && /parent wallet|reopen/i.test(res.body.error || ''),
         res.body.error);
      ok('  AND NOTHING MOVED',
         Math.abs(await saBal(SA_CLOSED) - before.sa) < 0.005
         && Math.abs(await invBal(INV) - before.parent) < 0.005,
         'a refusal that has already written half of itself is worse than none');
    }

    console.log('\nand a sub-account belonging to somebody else is refused');
    {
      /* NOT SILENTLY RETARGETED. The two naming different people means the
         caller is working from something stale; guessing which half is
         right is how money lands in the wrong wallet. */
      const before = { sa: await saBal(SA_OTHER), p1: await invBal(INV), p2: await invBal(INV2) };
      const res = await credit({ investorId: INV, subAccountId: SA_OTHER, amount: 100 });
      ok('IT IS REFUSED', res.status === 400, `${res.status} ${JSON.stringify(res.body)}`);
      ok('  AND NO WALLET MOVED',
         Math.abs(await saBal(SA_OTHER) - before.sa) < 0.005
         && Math.abs(await invBal(INV)  - before.p1) < 0.005
         && Math.abs(await invBal(INV2) - before.p2) < 0.005,
         JSON.stringify(before));
    }

    console.log('\nand the AML rules see it, assessed against the person behind the wallet');
    {
      /* A SUB-ACCOUNT IS A POT, NOT A PERSON. The rules are about the
         legal person, so a client whose deposits are split across four
         sub-accounts must not thereby meet no rule at all. */
      const aml = require(path.join(ROOT, 'server/services/aml.js'));
      const big = aml.LARGE_DEPOSIT + 1000;
      const res = await credit({ investorId: INV, subAccountId: SA, amount: big });
      ok('a large credit still goes through', res.status === 200, JSON.stringify(res.body));
      ok('  AND IS FLAGGED', res.body.aml_flagged === true, JSON.stringify(res.body));

      const { rows: t } = await db.query(
        `SELECT investor_id, category, status FROM support_tickets
          WHERE category = 'aml_review' AND investor_id = $1`, [INV]);
      ok('AND THE REVIEW IS RAISED AGAINST THE PARENT INVESTOR',
         t.length >= 1, JSON.stringify(t));
      ok('  not against the sub-account, which is not a person',
         t.every(x => x.investor_id === INV), JSON.stringify(t));
    }

    console.log('\nand the obvious ways to ask for nonsense are refused');
    {
      const before = await saBal(SA);
      for (const [label, body, want] of [
        ['no amount',        { investorId: INV, subAccountId: SA },              400],
        ['a zero amount',    { investorId: INV, subAccountId: SA, amount: 0 },   400],
        ['a negative amount',{ investorId: INV, subAccountId: SA, amount: -50 }, 400],
        ['neither id',       { amount: 100 },                                    400],
        ['a sub-account that does not exist',
                             { subAccountId: 'SA-NOPE', amount: 100 },           404],
      ]) {
        const res = await credit(body);
        ok(`${label} is refused`, res.status === want,
           `${res.status} ${JSON.stringify(res.body).slice(0, 140)}`);
      }
      ok('AND NONE OF THEM MOVED THE WALLET',
         Math.abs(await saBal(SA) - before) < 0.005, `${before} → ${await saBal(SA)}`);
    }

    console.log('\nand a client cannot credit their own sub-account');
    {
      const before = await saBal(SA);
      const res = await call('/api/admin/manual-credit', clientTok,
                             { investorId: INV, subAccountId: SA, amount: 1000 });
      ok('THE ROUTE IS STAFF ONLY', res.status === 403 || res.status === 401,
         `${res.status} ${JSON.stringify(res.body).slice(0, 140)}`);
      ok('  and nothing moved', Math.abs(await saBal(SA) - before) < 0.005);
    }

    console.log('\nand the console has one way to do this, not two');
    {
      /* The investor list's "Add Funds" posted a deposit row through the
         tables API: no AML, no audit entry, no notes, and a browser
         prompt() for the amount. Both buttons now open the same modal. */
      ok('the investor button no longer posts its own deposit row',
         !/ADMIN-DEP-\$\{Date\.now\(\)\}/.test(ADMIN),
         'that is the unaudited path, reached from the investor list');
      ok('  and opens the audited modal instead',
         /function depositToInvestor\([^)]*\)\s*\{\s*(?:\/\*[\s\S]*?\*\/\s*)?openManualCreditModal/
           .test(ADMIN), 'depositToInvestor should delegate');
      ok('the sub-account modal offers Add Funds',
         /openManualCreditModal\(\$\{_esc\(JSON\.stringify\(sa\.parent_investor_id\)\)\}/.test(ADMIN),
         'the button passes the sub-account’s own parent, not the open investor');
      ok('  and not on a closed one',
         /sa\.status === 'closed' \? '' :/.test(ADMIN),
         'the server refuses it; offering the button anyway invites the refusal');

      /* THE MODAL IS RUN, NOT GREPPED. Searching the file for the
         sentence finds it whether or not it is ever written to the page
         — a dead branch still contains its own text. The only honest
         question is what the element holds after the function runs. */
      const openModal = (() => {
        const a = ADMIN.indexOf('function openManualCreditModal(');
        const b = a >= 0 ? ADMIN.indexOf('\n}', a) : -1;
        return a >= 0 && b > a ? ADMIN.slice(a, b + 2) : '';
      })();
      ok('the credit modal opener is findable', !!openModal, `${openModal.length} chars`);

      const runModal = (investorId, name, sub) => {
        const nodes = {};
        const el = id => (nodes[id] = nodes[id]
          || { id, value: '', textContent: '', innerHTML: '', style: {} });
        ['manualCreditInvestorId', 'manualCreditSubAccountId', 'manualCreditInvestorName',
         'manualCreditTarget', 'manualCreditAmount', 'manualCreditNotes'].forEach(el);
        const ctx = {
          document: { getElementById: id => nodes[id] || null },
          Modal: { open: () => {} },
          Utils: { rand: v => 'R' + Number(v || 0).toFixed(2) },
          _esc: v => String(v == null ? '' : v)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'),
          parseFloat, Number, String,
        };
        require('vm').createContext(ctx);
        require('vm').runInContext(`${openModal}\nopenManualCreditModal(${
          JSON.stringify(investorId)}, ${JSON.stringify(name)}, ${
          sub ? JSON.stringify(sub) : 'undefined'});`, ctx);
        return nodes;
      };

      const forSub = runModal(INV, 'Manual Credit',
                              { id: SA, name: 'Thabo Junior', balance: 500 });
      ok('AND THE MODAL SAYS WHICH WALLET IT IS CREDITING',
         /Thabo Junior/.test(forSub.manualCreditTarget.innerHTML)
         && /parent wallet is not touched/i.test(forSub.manualCreditTarget.innerHTML),
         JSON.stringify(forSub.manualCreditTarget.innerHTML).slice(0, 200)
         + ' — a credit modal that does not name the pot is one click from '
         + 'the wrong wallet');
      ok('  carrying the sub-account id for the submit to send',
         forSub.manualCreditSubAccountId.value === SA,
         forSub.manualCreditSubAccountId.value);
      ok('  and showing its current balance',
         /500/.test(forSub.manualCreditTarget.innerHTML),
         forSub.manualCreditTarget.innerHTML.slice(0, 160));

      const forInv = runModal(INV, 'Manual Credit');
      ok('AND FOR A PARENT IT SAYS SO JUST AS PLAINLY',
         /own wallet/i.test(forInv.manualCreditTarget.innerHTML)
         && /not touched/i.test(forInv.manualCreditTarget.innerHTML),
         forInv.manualCreditTarget.innerHTML.slice(0, 200));
      ok('  and sends no sub-account',
         forInv.manualCreditSubAccountId.value === '',
         forInv.manualCreditSubAccountId.value);

      /* The name a sub-account carries is client-supplied, and this is
         built as innerHTML. */
      const nasty = runModal(INV, 'Manual Credit',
                             { id: SA, name: '<img src=x onerror=alert(1)>', balance: 0 });
      ok('  AND A SUB-ACCOUNT NAME IS ESCAPED, NOT RENDERED',
         !/<img/.test(nasty.manualCreditTarget.innerHTML)
         && /&lt;img/.test(nasty.manualCreditTarget.innerHTML),
         nasty.manualCreditTarget.innerHTML.slice(0, 200));
      ok('  and the balance shown afterwards is the one the server moved',
         /json\.credited_to === 'sub_account'/.test(ADMIN),
         'adding the amount to the investor regardless would show a parent '
         + 'wallet that grew by money which went elsewhere');
    }

    console.log('\nand a sub-account number finds the client it belongs to');
    {
      /* ASKED FOR: "search the investor list using the sub account
         account numbers". The sub-account ROWS already matched their own
         reference; the parent row did not — so the number printed on the
         statement a client is quoting returned a sub-account row floating
         on its own under a heading reading "0 investors", with nothing to
         say whose it was. */
      const src = (() => {
        /* Stops at the set-building block's own end, NOT at some later
           landmark: the next statement opens a filter(inv => { ... })
           callback, and a slice that swallows its opening brace without
           its closing one does not parse — which reads as the rule being
           broken rather than the cut being wrong. */
        const a = ADMIN.indexOf('const parentsWithMatchingSub = new Set();');
        const b = a >= 0 ? ADMIN.indexOf('\n\n    filteredInvestors =', a) : -1;
        return a >= 0 && b > a ? ADMIN.slice(a, b) : '';
      })();
      ok('the parent-matching rule is findable', !!src, `${src.length} chars`);

      const matches = (query, subAccounts, inv) => {
        const ctx = { STATE: { subAccounts }, q: query.toLowerCase(), inv, out: null };
        require('vm').createContext(ctx);
        require('vm').runInContext(
          src + '\nout = parentsWithMatchingSub.has(inv.id);', ctx);
        return ctx.out;
      };
      const PARENT = { id: INV };
      const SUBS = [{ id: SA, parent_investor_id: INV,
                      sa_reference: 'SA-D7IHJT', name: 'Azasakhe Thingo' }];

      ok('SEARCHING THE SUB-ACCOUNT NUMBER FINDS THE PARENT',
         matches('SA-D7IHJT', SUBS, PARENT) === true,
         'this is the request: the number on the client\u2019s statement');
      ok('  case does not matter', matches('sa-d7ihjt', SUBS, PARENT) === true);
      ok('  and part of it is enough, as for every other field here',
         matches('d7ihjt', SUBS, PARENT) === true);
      ok('  the sub-account\u2019s name finds it too',
         matches('Azasakhe', SUBS, PARENT) === true);

      /* THE HALF THAT MATTERS ON A CLIENT LIST. Widening a search must
         not start returning clients who have nothing to do with it. */
      ok('BUT A NUMBER THAT MATCHES NOTHING FINDS NOBODY',
         matches('SA-ZZZZZZ', SUBS, PARENT) === false,
         'a widened search that matches everything is worse than no search');
      ok('  and another client\u2019s sub-account does not surface this one',
         matches('SA-D7IHJT',
                 [{ id: 'SA-X', parent_investor_id: 'INV-SOMEBODY-ELSE',
                    sa_reference: 'SA-D7IHJT', name: 'x' }], PARENT) === false,
         'the match has to carry the parent it belongs to');
      ok('  and a sub-account with no parent is skipped, not crashed on',
         matches('orphan', [{ id: 'SA-Y', sa_reference: 'orphan' }], PARENT) === false);
      ok('  and an empty list is fine',
         matches('anything', [], PARENT) === false);
      /* The guard that skips a sub-account with no parent. Without it the
         set collects `undefined`, which matches no investor but is one
         stray `inv.id` away from meaning "everyone". */
      ok('  and no orphan leaks an undefined parent into the set',
         (() => {
           const ctx = { STATE: { subAccounts: [{ id: 'SA-Y', sa_reference: 'orphan' }] },
                         q: 'orphan', out: null };
           require('vm').createContext(ctx);
           require('vm').runInContext(src + '\nout = parentsWithMatchingSub.has(undefined);', ctx);
           return ctx.out === false;
         })(), 'a set holding undefined is a filter waiting to go wrong');

      /* THE SET IS ONLY HALF OF IT. Building it correctly and never
         consulting it is exactly the shape the original fault had: the
         sub-account rows matched, and the row that says whose they are
         did not. So the search predicate itself is run. */
      const matchQSrc = (() => {
        const a = ADMIN.indexOf('      const name = `${inv.first_name||\'\'} ${inv.last_name||\'\'}`.toLowerCase();');
        const b = a >= 0 ? ADMIN.indexOf('parentsWithMatchingSub.has(inv.id);', a) : -1;
        return a >= 0 && b > a
          ? ADMIN.slice(a, b + 'parentsWithMatchingSub.has(inv.id);'.length) : '';
      })();
      ok('the search predicate is findable', !!matchQSrc, `${matchQSrc.length} chars`);

      const searchFinds = (query, subAccounts, inv) => {
        const ctx = { STATE: { subAccounts }, q: query.toLowerCase(), inv, out: null };
        require('vm').createContext(ctx);
        require('vm').runInContext(src + '\n' + matchQSrc + '\nout = matchQ;', ctx);
        return ctx.out;
      };
      const FULL = { id: INV, first_name: 'Celimpilo', last_name: 'Mthembu',
                     email: 'c@example.test', phone: '0720805813', id_number: '900101' };

      ok('SEARCHING THE SUB-ACCOUNT NUMBER RETURNS THE PARENT ROW',
         searchFinds('SA-D7IHJT', SUBS, FULL) === true,
         'the set can be built perfectly and never consulted \u2014 which is '
         + 'the original fault exactly');
      ok('  and the fields that always worked still do',
         ['Celimpilo', 'c@example.test', '0720805813', INV]
           .every(t => searchFinds(t, SUBS, FULL) === true),
         'widening a search must not narrow it');
      ok('  while an unrelated query still matches nobody',
         searchFinds('zzzz-nothing', SUBS, FULL) === false);
      ok('  and an empty query matches everyone, as before',
         searchFinds('', SUBS, FULL) === true);
    }

    console.log('\nand the client\u2019s own profile lists each sub-account number');
    {
      /* ASKED FOR: "list the sub account number under the clients profile
         in the sub accounts section". It was on the sub-account's own
         screen and on the investor list, and missing from the one table
         that shows a client's sub-accounts together — so reading them off
         meant opening each in turn. */
      const tab = (() => {
        const a = ADMIN.indexOf('<th>Name</th><th>Account No.</th>');
        const b = a >= 0 ? ADMIN.indexOf('</tbody>', a) : -1;
        return a >= 0 && b > a ? ADMIN.slice(a, b) : '';
      })();
      ok('THE SUB-ACCOUNTS TAB HAS AN ACCOUNT NUMBER COLUMN', !!tab,
         'the table listing a client\u2019s sub-accounts');
      ok('  filled from sa_reference', /_esc\(sa\.sa_reference \|\| '—'\)/.test(tab),
         tab.slice(0, 200));
      ok('  and the header and the body agree on how many columns there are',
         (tab.match(/<th>/g) || []).length
           === (tab.slice(tab.indexOf('<tr>', tab.indexOf('<tbody'))).match(/<td/g) || []).length,
         `${(tab.match(/<th>/g) || []).length} headers`);
    }

    console.log('\nand the parent is taken from the sub-account, in the code that ships');
    {
      ok('the handler reads parent_investor_id off the row',
         /amlInvestorId = sa\.parent_investor_id/.test(SRC),
         'trusting the body here points the AML assessment at whoever the '
         + 'caller named');
      ok('  and locks the sub-account while it works',
         /FROM sub_accounts WHERE id = \$1 FOR UPDATE/.test(SRC),
         'two credits at once would otherwise read the same balance');
      ok('  and credits one pot or the other, never both',
         /if \(subAccount\) \{[\s\S]{0,260}UPDATE sub_accounts[\s\S]{0,260}\} else \{[\s\S]{0,260}UPDATE investors/
           .test(SRC), 'crediting both invents the amount twice');
    }

    await clean();
  } catch (e) {
    fail++; console.log(`  ✗ the check could not run\n      ${e.stack || e.message}`);
  } finally {
    if (srv) srv.close();
    await db.end().catch(() => {});
    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
  }
})();
