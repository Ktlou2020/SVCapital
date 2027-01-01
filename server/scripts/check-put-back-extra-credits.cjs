#!/usr/bin/env node
/* A credit on the ledger that no wallet received.
 *
 * On 1 January 2027 a whole maturity that had been paid to wallets was put
 * back into a pool. Putting one back writes ONE ledger row,
 * 'REINV-FIX-<investment>': a reinvestment that debits the wallet. Its other
 * half was written the night before — the MAT-FALLBACK payout.
 *
 * A quarter of an hour later "Backfill Matured Funds" was run. It pairs every
 * reinvestment whose reference begins 'REINV-' with a matured_funds credit,
 * because a ROLLOVER moves no wallet and needs the pair to net to nothing. It
 * took each put-back for an unpaired rollover and wrote 'MATF-FIX-…' beside
 * it. No wallet moved. Every one of those clients then had a transaction list
 * showing their capital credited twice, and a statement out by that amount.
 *
 * What this holds:
 *
 *   · the backfill, and the ledger-gap explanation that recommends it, leave
 *     a put-back alone — and still pair a rollover that really is unpaired;
 *   · the rows already written are found, exactly and only those;
 *   · removing them changes no wallet, no investment and no other ledger row,
 *     puts the statement back in agreement, and leaves a record of each;
 *   · it is gated on a phrase that carries the count, and cannot run twice.
 *
 * Run: DATABASE_URL=… DATABASE_SSL=false node server/scripts/check-put-back-extra-credits.cjs
 */
'use strict';

const fs      = require('fs');
const path    = require('path');

const ROOT  = path.join(__dirname, '..', '..');
const read  = p => fs.readFileSync(path.join(ROOT, p), 'utf8');
const strip = s => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

const AUDIT  = read('server/services/walletFallbackAudit.js');
const FIX    = read('server/services/walletFallbackReinvest.js');
const ROUTE  = read('server/routes/manualCredit.js');
const GAP    = read('server/services/ledgerGap.js');
const ADMIN  = read('admin/js/admin.js');
const HTML   = read('admin/index.html');
const SETUP  = read('server/db/setup.js');

let pass = 0, fail = 0;
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}${detail ? `\n      ${detail}` : ''}`); }
};
const between = (src, a, b) => {
  const i = src.indexOf(a); if (i < 0) return '';
  const j = b ? src.indexOf(b, i + a.length) : -1;
  return src.slice(i, j < 0 ? undefined : j);
};

/* ── Reading the code ──────────────────────────────────────────────── */
console.log('\nthe cause is closed where it was');
{
  const backfill = strip(between(ROUTE, "router.post('/backfill-matured-funds'", "router.post('/", ) || between(ROUTE, "router.post('/backfill-matured-funds'"));
  ok('the backfill leaves a put-back out of what it pairs',
     /t\.reference LIKE 'REINV-%'\s+AND t\.reference NOT LIKE 'REINV-FIX-%'/.test(backfill));
  const unpaired = strip(between(GAP, 'const UNPAIRED = `', '`;'));
  ok('and so does the explanation that recommends the backfill',
     /t\.reference LIKE 'REINV-%'\s+AND t\.reference NOT LIKE 'REINV-FIX-%'/.test(unpaired));
  ok('the backfill panel says so', /put back from a wallet[^<]{0,80}is left alone/.test(HTML));
}

console.log('\nthe repair takes a row out and touches nothing else');
{
  const remove = strip(between(FIX, 'async function removeExtraCredits', 'module.exports'));
  ok('it is there', remove.length > 200);
  ok('it writes to no wallet', !/wallet_balance/.test(remove) && !/UPDATE\s+\w+\s+SET/i.test(remove));
  ok('it touches no investment and no pool', !/investments|investment_pools/.test(remove));
  ok('its one write is the delete, narrowed again to what it is',
     (remove.replace(/FOR UPDATE OF m/g, '').match(/\b(INSERT|UPDATE|DELETE)\b/g) || []).join() === 'DELETE'
     && /DELETE FROM transactions\s+WHERE id = ANY\(\$1::text\[\]\)\s+AND type = 'matured_funds' AND status = 'completed'\s+AND reference LIKE 'MATF-FIX-%'/.test(remove));
  ok('it reads the rows again under a lock, inside the transaction',
     /BEGIN[\s\S]*client\.query\(EXTRA_CREDIT_SQL \+ ' FOR UPDATE OF m'\)[\s\S]*DELETE[\s\S]*COMMIT/.test(remove));
  ok('and refuses if the count is no longer the one confirmed',
     /Number\(expectCount\) !== rows\.length/.test(remove) && /rowCount !== rows\.length/.test(remove));
  ok('the finder reads and only reads',
     !/\b(INSERT|UPDATE|DELETE)\b/.test(strip(between(AUDIT, 'const EXTRA_CREDIT_SQL', 'async function runWalletFallbackAudit'))));

  const route = strip(between(ROUTE, "router.post('/maturity-wallet-fallbacks/extra-credits/remove'", "router.post('/backfill-matured-funds'"));
  ok('the route re-derives the count and wants the phrase that names it',
     /planExtraCredits\(pool\)/.test(route) && /`REMOVE \$\{plan\.count\} CREDITS`/.test(route)
     && /String\(req\.body\.confirm \|\| ''\)\.trim\(\) !== want/.test(route));
  ok('checks the phrase before it removes anything',
     route.indexOf('!== want') > 0 && route.indexOf('!== want') < route.indexOf('removeExtraCredits(pool'));
  ok('and writes each row it removed to the audit log',
     /action: 'maturity_wallet_fallback_extra_credits_removed'/.test(route)
     && /transactions: result\.removed\.map/.test(route) && /reference: r\.reference/.test(route));
  ok('both routes sit behind the admin and director guard',
     ROUTE.indexOf("router.use(requireAuth, requireRole('admin', 'director'))") > 0
     && ROUTE.indexOf("router.use(requireAuth, requireRole('admin', 'director'))") < ROUTE.indexOf('/extra-credits/plan'));
}

console.log('\nthe console says it and asks before it acts');
{
  const panel = between(ADMIN, 'function _wfaExtraPanel()', 'async function wfaExtraList');
  ok('the panel is drawn only when there are any', /if \(!x\.count\) return '';/.test(panel));
  ok('it leads the results', /fix\.innerHTML = _wfaExtraPanel\(\) \+ _wfaFixPanel\(\) \+ _wfaMovePanel\(\)/.test(ADMIN));
  ok('and shows even when nothing else is outstanding',
     /fix\.style\.display = \(s\.outstanding \|\| \(r\.corrections \|\| \[\]\)\.length \|\| extra\)/.test(ADMIN));
  ok('it says no wallet changes', /no wallet and no investment/.test(panel));
  ok('it asks for the phrase', /REMOVE \$\{x\.count\} CREDITS/.test(panel) && /id="wfaExtraConfirm"/.test(panel));
  const rm = between(ADMIN, 'async function wfaExtraRemove', 'function _wfaMovePanel');
  ok('nothing is sent without one', /if \(!confirm\) \{ Toast\.error/.test(rm)
     && rm.indexOf('if (!confirm)') < rm.indexOf("API._fetch('POST'"));
  ok('names come through the escaper', /_esc\(x\.who\)/.test(ADMIN) && /_esc\(x\.reference\)/.test(ADMIN));
  ok('the console script is re-stamped', /js\/admin\.js\?v=(26[3-9]|2[7-9]\d|[3-9]\d\d)/.test(HTML));
  ok('staff are told, with the path to it',
     /'wallet-fallback-extra-credits-2027-01'/.test(SETUP)
     && /Ops Console[\s\S]{0,200}Matured[\s\S]{0,30}Into Wallets[\s\S]{0,200}Credited[\s\S]{0,30}twice on the ledger/.test(
          between(SETUP, "'wallet-fallback-extra-credits-2027-01'", 'await step("92.')));
}

/* ── Against a database ────────────────────────────────────────────── */
(async () => {
  if (!process.env.DATABASE_URL) {
    console.log('\n  (skipping the database half — DATABASE_URL not set)');
    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
  }
  const express = require('express');
  const http    = require('http');
  const db      = require(path.join(ROOT, 'server', 'db', 'pool'));

  const STAFF = { role: 'admin', id: null, email: 'staff@example.test', firstName: 'S', lastName: 'T' };
  const authMod = require.resolve(path.join(ROOT, 'server', 'middleware', 'auth'));
  require.cache[authMod] = { id: authMod, filename: authMod, loaded: true, exports: {
    requireAuth: (req, _r, next) => { req.user = STAFF; next(); },
    requireRole: () => (_q, _r, next) => next(),
  } };

  let server;
  const call = (p, body) => new Promise(res => {
    const d = JSON.stringify(body || {});
    const r = http.request({ port: server.address().port, path: '/api/admin' + p, method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(d) } }, x => {
      let s = ''; x.on('data', c => s += c);
      x.on('end', () => { let j = {}; try { j = JSON.parse(s); } catch (_) {} res({ status: x.statusCode, body: j }); });
    });
    r.on('error', e => res({ status: 0, body: { error: e.message } }));
    r.end(d);
  });

  const q    = (s, p) => db.query(s, p);
  const one  = async (s, p) => (await q(s, p)).rows[0];
  const bal  = async id => Number((await one('SELECT wallet_balance b FROM investors WHERE id = $1', [id])).b);
  const refs = async like => (await q('SELECT reference FROM transactions WHERE reference LIKE $1 ORDER BY reference', [like])).rows.map(r => r.reference);
  const wipe = async () => {
    await q(`DELETE FROM audit_events     WHERE event_type = 'maturity_wallet_fallback_extra_credits_removed'`).catch(() => {});
    await q(`DELETE FROM transactions     WHERE investor_id LIKE 'XC-%'`);
    await q(`DELETE FROM investments      WHERE id LIKE 'XC-%' OR investor_id LIKE 'XC-%'`);
    await q(`DELETE FROM investors        WHERE id LIKE 'XC-%'`);
    await q(`DELETE FROM investment_pools WHERE id LIKE 'XC-%'`);
  };

  try {
    await require(path.join(ROOT, 'server', 'db', 'setup.js'))().catch(() => {});
    const app = express();
    app.use(express.json());
    app.use('/api/admin', require(path.join(ROOT, 'server', 'routes', 'manualCredit')));
    server = await new Promise(r => { const s = app.listen(0, () => r(s)); });

    const { runWalletFallbackAudit } = require(path.join(ROOT, 'server', 'services', 'walletFallbackAudit.js'));
    const { applyReinvest } = require(path.join(ROOT, 'server', 'services', 'walletFallbackReinvest.js'));
    const { systemActor } = require(path.join(ROOT, 'server', 'services', 'ledger.js'));
    const { buildAccountStatement } = require(path.join(ROOT, 'server', 'services', 'accountStatement.js'));
    const ledgerGap = require(path.join(ROOT, 'server', 'services', 'ledgerGap.js'));

    const gapOf = async id => {
      const r = await ledgerGap.explain(db, { investorId: id });
      const a = (r.accounts || [])[0];
      return a ? { gap: a.gap, unpaired: a.causes.unpairedReinvestments.rows || a.causes.unpairedReinvestments.items || [],
                   unpairedCount: a.causes.unpairedReinvestments.count } : { gap: 0, unpaired: [], unpairedCount: 0 };
    };
    const statement = async id => {
      const now = new Date();
      return buildAccountStatement(db, {
        investorId: id,
        from: new Date(now.getTime() - 40 * 864e5).toISOString().slice(0, 10),
        to:   new Date(now.getTime() + 864e5).toISOString().slice(0, 10),
      });
    };

    await wipe();
    await q(`
      INSERT INTO investment_pools (id,name,product_type,status,annual_rate,term_months,start_date,end_date,maturity_date,min_investment,target_amount,current_invested,raised_amount,investor_count)
      VALUES ('XC-SRC','Last year','other','matured',0.12,12,CURRENT_DATE-400,CURRENT_DATE-366,CURRENT_DATE-1,1000,2000000,0,0,0),
             ('XC-RUN','This year','cattle','active',0.12,12,CURRENT_DATE-31,CURRENT_DATE-1,CURRENT_DATE+364,1000,5000000,50000,50000,3)`);
    /* Each wallet is what its ledger says, to the cent, before anything is
       put back: a deposit where there was money already, then the payout. */
    await q(`
      INSERT INTO investors (id,first_name,last_name,email,wallet_balance,status) VALUES
        ('XC-1','Paid','Back','xc1@example.test',10250,'active'),
        ('XC-2','Also','Back','xc2@example.test', 4000,'active'),
        ('XC-3','Rolled','Before','xc3@example.test',  0,'active'),
        ('XC-4','Rolled','Paired','xc4@example.test',  0,'active'),
        ('XC-5','Looks','Alike','xc5@example.test',    0,'active')`);
    await q(`
      INSERT INTO investments (id,investor_id,pool_id,pool_name,product_type,amount,status,maturity_instruction,start_date,end_date) VALUES
        ('XC-A','XC-1','XC-SRC','Last year','other',10000,'matured','reinvest',CURRENT_DATE-366,CURRENT_DATE-1),
        ('XC-D','XC-2','XC-SRC','Last year','other', 4000,'matured',NULL,      CURRENT_DATE-366,CURRENT_DATE-1)`);
    await q(`
      INSERT INTO transactions (id,investor_id,type,amount,status,reference,description,investment_id,transaction_date) VALUES
        (gen_random_uuid(),'XC-1','deposit',      250,'completed','XC-DEP-1','x',NULL,NOW() - INTERVAL '30 days'),
        (gen_random_uuid(),'XC-1','payout',     10000,'completed','MAT-FALLBACK-XC-A','x','XC-A',NOW() - INTERVAL '1 day'),
        (gen_random_uuid(),'XC-2','payout',      4000,'completed','MAT-FALLBACK-XC-D','x','XC-D',NOW() - INTERVAL '1 day'),
        -- a rollover from before the pair was written: truly unpaired
        (gen_random_uuid(),'XC-3','reinvestment',7000,'completed','REINV-XC-OLD','x',NULL,NOW() - INTERVAL '20 days'),
        -- a rollover the engine wrote whole
        (gen_random_uuid(),'XC-4','matured_funds',6000,'completed','MATF-XC-P','x',NULL,NOW() - INTERVAL '10 days'),
        (gen_random_uuid(),'XC-4','reinvestment', 6000,'completed','REINV-XC-P','x',NULL,NOW() - INTERVAL '10 days')`);

    console.log('\nputting a maturity back leaves the ledger and the wallet agreeing');
    const done = await applyReinvest(db, { sourcePoolId: 'XC-SRC', targetPoolId: 'XC-RUN', actor: systemActor('check') });
    ok('both are put back', done.appliedCount === 2, JSON.stringify({ n: done.appliedCount, failed: done.failed }));
    ok('each wallet gives back what it was paid', (await bal('XC-1')) === 250 && (await bal('XC-2')) === 0);
    ok('one ledger row each, under the put-back reference',
       (await refs('REINV-FIX-XC-%')).join() === 'REINV-FIX-XC-A,REINV-FIX-XC-D');
    ok('the ledger explains the wallet to the cent', (await gapOf('XC-1')).gap === 0 && (await gapOf('XC-2')).gap === 0,
       JSON.stringify([await gapOf('XC-1'), await gapOf('XC-2')]));
    ok('and the statement reconciles', (await statement('XC-1')).reconciles === true);
    const stBefore = await statement('XC-1');

    console.log('\na put-back is not an unpaired rollover');
    {
      ok('the gap explanation does not call it one', (await gapOf('XC-1')).unpairedCount === 0
         && !ledgerGap._sql.UNPAIRED.includes("LIKE 'REINV-%'\n     AND NOT EXISTS"));
      const unpaired = (await q(ledgerGap._sql.UNPAIRED, ['XC-3'])).rows.map(r => r.reference);
      ok('a rollover that really has no pair still is one', unpaired.join() === 'REINV-XC-OLD', unpaired.join());
      ok('and neither put-back is offered to the backfill',
         (await q(ledgerGap._sql.UNPAIRED, ['XC-1'])).rows.length === 0 && (await q(ledgerGap._sql.UNPAIRED, ['XC-2'])).rows.length === 0);

      const dry = await call('/backfill-matured-funds', { dry_run: true });
      const mine = (dry.body.rows || []).filter(r => /^XC-/.test(r.investor_id));
      ok('the backfill previews the one real gap and neither put-back',
         dry.status === 200 && mine.length === 1 && mine[0].matf_ref === 'MATF-XC-OLD', JSON.stringify(mine));
      const before1 = await bal('XC-1');
      const run = await call('/backfill-matured-funds', {});
      ok('running it pairs that one', run.status === 200 && (await refs('MATF-XC-OLD')).length === 1, JSON.stringify(run.body));
      ok('and writes nothing beside a put-back', (await refs('MATF-FIX-%')).length === 0, (await refs('MATF-FIX-%')).join());
      ok('the ledger still explains the wallet', (await gapOf('XC-1')).gap === 0 && (await bal('XC-1')) === before1);
    }

    console.log('\nthe rows 1 January left behind are found, and only those');
    /* What the backfill wrote then, written here as it wrote it: the put-back
       reference with REINV- taken off and MATF- put on, the same amount, the
       same client, and no wallet touched. */
    await q(`
      INSERT INTO transactions (id,investor_id,type,amount,status,reference,description,investment_id,transaction_date)
      SELECT gen_random_uuid(), t.investor_id, 'matured_funds', ABS(t.amount), 'completed',
             'MATF-' || REPLACE(t.reference, 'REINV-', ''), 'Matured Funds — previous investment',
             REPLACE(t.reference, 'REINV-', ''), t.transaction_date
        FROM transactions t WHERE t.reference LIKE 'REINV-FIX-XC-%'`);
    /* And five that look like one and are not. */
    await q(`
      INSERT INTO transactions (id,investor_id,type,amount,status,reference,description,investment_id,transaction_date) VALUES
        -- the name, with no put-back behind it
        (gen_random_uuid(),'XC-5','matured_funds',3000,'completed','MATF-FIX-XC-NONE','x',NULL,NOW()),
        -- a put-back behind it, for somebody else
        (gen_random_uuid(),'XC-5','reinvestment', 2000,'completed','REINV-FIX-XC-OTHER','x',NULL,NOW()),
        (gen_random_uuid(),'XC-4','matured_funds',2000,'completed','MATF-FIX-XC-OTHER','x',NULL,NOW()),
        -- a put-back behind it, for a different amount
        (gen_random_uuid(),'XC-5','reinvestment', 1500,'completed','REINV-FIX-XC-AMT','x',NULL,NOW()),
        (gen_random_uuid(),'XC-5','matured_funds',1600,'completed','MATF-FIX-XC-AMT','x',NULL,NOW()),
        -- a put-back behind it, under a reference the backfill never writes
        (gen_random_uuid(),'XC-5','reinvestment',  700,'completed','REINV-FIX-XC-Z','x',NULL,NOW()),
        (gen_random_uuid(),'XC-5','matured_funds', 700,'completed','ROLLOVER-XC-Z','x',NULL,NOW()),
        -- already set aside
        (gen_random_uuid(),'XC-5','reinvestment',  900,'completed','REINV-FIX-XC-REV','x',NULL,NOW()),
        (gen_random_uuid(),'XC-5','matured_funds', 900,'reversed', 'MATF-FIX-XC-REV','x',NULL,NOW())`);

    ok('no wallet moved when they were written', (await bal('XC-1')) === 250 && (await bal('XC-2')) === 0);
    const g1 = await gapOf('XC-1');
    ok('the ledger now claims R10 000 the wallet never had', g1.gap === -10000, JSON.stringify(g1));
    const stBad = await statement('XC-1');
    ok('and the statement no longer reconciles, by exactly that',
       stBad.reconciles === false && Math.abs(Math.abs(stBad.ledger_gap) - 10000) < 0.01,
       JSON.stringify({ r: stBad.reconciles, gap: stBad.ledger_gap }));
    ok('it shows the client their capital credited twice',
       stBad.transactions.filter(t => Math.abs(Number(t.amount)) === 10000 && Number(t.cash_effect) > 0).length === 2);

    const report = await runWalletFallbackAudit(db, {});
    ok('the audit counts the two, their total and their accounts',
       report.extraCredits.count === 2 && report.extraCredits.total === 14000 && report.extraCredits.accounts === 2,
       JSON.stringify(report.extraCredits));
    const plan = await call('/maturity-wallet-fallbacks/extra-credits/plan', {});
    ok('the list names each beside the put-back it duplicates',
       plan.status === 200 && plan.body.count === 2
       && plan.body.rows.map(r => `${r.reference}>${r.put_back_reference}`).sort().join()
          === 'MATF-FIX-XC-A>REINV-FIX-XC-A,MATF-FIX-XC-D>REINV-FIX-XC-D', JSON.stringify(plan.body.rows));
    ok('and gives the phrase', plan.body.confirm === 'REMOVE 2 CREDITS');
    ok('reading the list changed nothing', (await refs('MATF-FIX-XC-%')).length === 6);

    console.log('\nremoving them is gated, and changes nothing but the ledger');
    const txBefore = Number((await one(`SELECT COUNT(*)::int n FROM transactions WHERE investor_id LIKE 'XC-%'`)).n);
    const invBefore = JSON.stringify((await q(`SELECT id, pool_id, amount, status FROM investments WHERE investor_id LIKE 'XC-%' ORDER BY id`)).rows);
    const poolBefore = JSON.stringify(await one(`SELECT current_invested, raised_amount, investor_count FROM investment_pools WHERE id = 'XC-RUN'`));

    const none = await call('/maturity-wallet-fallbacks/extra-credits/remove', {});
    ok('no phrase, nothing removed', none.status === 400 && none.body.expected === 'REMOVE 2 CREDITS' && (await refs('MATF-FIX-XC-%')).length === 6);
    const wrong = await call('/maturity-wallet-fallbacks/extra-credits/remove', { confirm: 'REMOVE 3 CREDITS' });
    ok('a phrase for another count, nothing removed', wrong.status === 400 && (await refs('MATF-FIX-XC-%')).length === 6);
    const lower = await call('/maturity-wallet-fallbacks/extra-credits/remove', { confirm: 'remove 2 credits' });
    ok('nor a near miss', lower.status === 400 && (await refs('MATF-FIX-XC-%')).length === 6);

    const gone = await call('/maturity-wallet-fallbacks/extra-credits/remove', { confirm: 'REMOVE 2 CREDITS' });
    ok('with the phrase, both go', gone.status === 200 && gone.body.count === 2 && gone.body.total === 14000, JSON.stringify(gone.body));
    ok('exactly two ledger rows fewer',
       Number((await one(`SELECT COUNT(*)::int n FROM transactions WHERE investor_id LIKE 'XC-%'`)).n) === txBefore - 2);
    ok('the five that only looked like one are still there',
       (await refs('MATF-FIX-XC-%')).join() === 'MATF-FIX-XC-AMT,MATF-FIX-XC-NONE,MATF-FIX-XC-OTHER,MATF-FIX-XC-REV'
       && (await refs('ROLLOVER-XC-Z')).length === 1,
       (await refs('MATF-FIX-XC-%')).join());
    ok('no wallet moved', (await bal('XC-1')) === 250 && (await bal('XC-2')) === 0 && (await bal('XC-4')) === 0 && (await bal('XC-5')) === 0);
    ok('the put-backs and the payouts behind them are untouched',
       (await refs('REINV-FIX-XC-_')).join() === 'REINV-FIX-XC-A,REINV-FIX-XC-D,REINV-FIX-XC-Z'
       && (await refs('MAT-FALLBACK-XC-%')).join() === 'MAT-FALLBACK-XC-A,MAT-FALLBACK-XC-D');
    ok('a rollover the engine paired keeps its pair', (await refs('MATF-XC-%')).join() === 'MATF-XC-OLD,MATF-XC-P');
    ok('no investment changed',
       JSON.stringify((await q(`SELECT id, pool_id, amount, status FROM investments WHERE investor_id LIKE 'XC-%' ORDER BY id`)).rows) === invBefore);
    ok('nor the pool', JSON.stringify(await one(`SELECT current_invested, raised_amount, investor_count FROM investment_pools WHERE id = 'XC-RUN'`)) === poolBefore);

    ok('the ledger explains the wallet again', (await gapOf('XC-1')).gap === 0 && (await gapOf('XC-2')).gap === 0,
       JSON.stringify([await gapOf('XC-1'), await gapOf('XC-2')]));
    const stAfter = await statement('XC-1');
    ok('the statement reconciles, with the balances it had before',
       stAfter.reconciles === true && stAfter.opening_balance === stBefore.opening_balance
       && stAfter.closing_balance === stBefore.closing_balance && stAfter.transactions.length === stBefore.transactions.length,
       JSON.stringify({ r: stAfter.reconciles, o: [stAfter.opening_balance, stBefore.opening_balance], c: [stAfter.closing_balance, stBefore.closing_balance] }));

    const ev = await one(`SELECT description, metadata FROM audit_events
                           WHERE event_type = 'maturity_wallet_fallback_extra_credits_removed' ORDER BY created_at DESC LIMIT 1`);
    const meta = ev && (typeof ev.metadata === 'string' ? JSON.parse(ev.metadata) : ev.metadata);
    const kept = (meta && meta.before && meta.before.transactions) || [];
    ok('each row removed is in the audit log, whole enough to write again',
       kept.length === 2 && kept.map(t => t.reference).sort().join() === 'MATF-FIX-XC-A,MATF-FIX-XC-D'
       && kept.every(t => t.id && t.investor_id && t.amount > 0 && t.transaction_date && t.put_back_reference),
       JSON.stringify(kept).slice(0, 300));
    ok('and the entry says no wallet was changed', !!ev && /No wallet was changed/.test(ev.description));

    const again = await call('/maturity-wallet-fallbacks/extra-credits/remove', { confirm: 'REMOVE 2 CREDITS' });
    ok('it cannot be run twice', again.status === 400 && /Nothing to remove/.test(again.body.error || ''), JSON.stringify(again.body));
    ok('the audit no longer reports any', (await runWalletFallbackAudit(db, {})).extraCredits.count === 0);
    const rerun = await call('/backfill-matured-funds', {});
    ok('and the backfill does not bring them back',
       rerun.status === 200 && (await refs('MATF-FIX-XC-_')).length === 0, JSON.stringify(rerun.body));

    await wipe();
  } catch (err) {
    console.error('\n  ✗ threw:', err.stack || err.message);
    fail++;
  } finally {
    if (server) await new Promise(r => server.close(r));
    await db.end().catch(() => {});
    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
  }
})();
