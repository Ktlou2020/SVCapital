#!/usr/bin/env node
/* The report that says which maturities went to a wallet, and whether the
 * money is still there.
 *
 * reinvestAmount picks the rollover target on product_type alone. An
 * investment carrying a type no pool uses matches nothing, so the money is
 * credited to the wallet under reference MAT-FALLBACK-<id> instead of being
 * reinvested. 57 maturities went that way on 30 September 2026.
 *
 * The figure that decides what can be done about it cannot be read off any
 * maturity report: whether the WALLET STILL HOLDS the money. A client who has
 * spent or withdrawn since cannot be rolled over without going negative. That
 * is what this report leads with, and what these assertions are mostly about.
 *
 * Two things it must not get wrong:
 *
 *   · investments.payout_option carries a column DEFAULT of 'reinvest', so
 *     every row has it whether or not a client chose anything. Reading it
 *     reports every maturity as a full reinvest and answers "which of these
 *     had no instruction" wrongly. Only maturity_instruction may be consulted.
 *
 *   · it is a REPORT. If it ever writes, it is not one.
 *
 * Run: DATABASE_URL=… DATABASE_SSL=false node server/scripts/check-wallet-fallback-audit.cjs
 */
'use strict';

const fs   = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8');
const strip = s => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

const SVC   = read('server/services/walletFallbackAudit.js');
const ROUTE = read('server/routes/manualCredit.js');
const HTML  = read('admin/index.html');
const ADMIN = read('admin/js/admin.js');
const CLI   = read('server/scripts/audit-maturity-wallet-fallbacks.cjs');
const FIXSVC = read('server/services/walletFallbackReinvest.js');
const FIXCLI = read('server/scripts/reinvest-wallet-fallbacks.cjs');

let pass = 0, fail = 0;
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}${detail ? `\n      ${detail}` : ''}`); }
};

console.log('\nit is a report, and only a report');
{
  ok('the service writes nothing',
     !/\b(INSERT|UPDATE|DELETE|ALTER|DROP|TRUNCATE)\b/.test(strip(SVC)),
     'a report that writes is not a report');
  ok('and says so where somebody would look', /READ-ONLY/.test(SVC));
  /* The panel now carries a button that moves money, so a bare "read-only"
     badge on it would be a lie. It has to say which half is which. */
  const head = HTML.slice(HTML.indexOf('Matured Into Wallets'), HTML.indexOf('Matured Into Wallets') + 400);
  ok('the panel says the report is read-only and the correction is not',
     /The report is read-only — the correction below is not/.test(head), head.slice(0, 160));
}

console.log('\nonly an admin can run it');
{
  ok('the endpoint exists', /router\.get\('\/maturity-wallet-fallbacks'/.test(ROUTE));
  ok('and sits behind the admin/director guard on this router',
     /router\.use\(requireAuth, requireRole\('admin', 'director'\)\)/.test(ROUTE),
     'the route carries no guard of its own, so the router-level one has to be there');
  const before = ROUTE.indexOf("router.use(requireAuth");
  const at     = ROUTE.indexOf("router.get('/maturity-wallet-fallbacks'");
  ok('and is declared after it', before > -1 && at > before, `guard at ${before}, route at ${at}`);
}

console.log('\nthe console and the command line read the same module');
{
  ok('the endpoint calls the shared service',
     /require\('\.\.\/services\/walletFallbackAudit'\)/.test(ROUTE));
  ok('and the CLI audit points at it too',
     /walletFallbackAudit/.test(CLI),
     'two copies of these queries would describe the same money differently');
}

console.log('\nthe question it answers is the right one');
{
  const code = strip(SVC);
  ok('it decides the product on maturity_instruction', /maturity_instruction/.test(code));
  ok('and never on payout_option',
     !/payout_option/.test(code),
     'that column DEFAULTs to reinvest and would report every row as one');
  ok('a blank instruction counts as a reinvest',
     /SAME_PRODUCT = new Set\(\[[^\]]*''/.test(code),
     'a blank instruction already defaults to reinvest in the engine');
  /* The fallback amount is only ever the portion the engine tried to
     reinvest — the cash part was paid out first — and for these two it
     routes to inv.product_type, the same product. */
  ok('payout_return and payout_custom count as the same product',
     /SAME_PRODUCT = new Set\(\[[\s\S]{0,120}'payout_return', 'payout_custom'/.test(code),
     'their fallback amount IS the portion that was meant to be reinvested');
  ok('and a switch does not, because it names a different one',
     !/'switch_product'/.test(code.slice(code.indexOf('SAME_PRODUCT'), code.indexOf('SAME_PRODUCT') + 220)));
  ok('it reports whether the wallet still holds the money',
     /wallet_holds_it/.test(code) && /shortfall/.test(code));
  ok('per ACCOUNT, not per credit',
     /sub_account_id \? `sa:/.test(code),
     'an investor with two credits has to cover both to be movable');
  ok('it knows what has already been corrected',
     /REINV-FIX-/.test(code),
     'the correction script writes that reference; a corrected row must not be offered again');
  ok('and derives where each type would roll into',
     /rolloverTargets/.test(code) && /status = 'open'/.test(code));
  ok('on the business day, like the cycler',
     /AT TIME ZONE 'Africa\/Johannesburg'/.test(code),
     'a pool that closed today must not be offered after the UTC date rolls');
}

console.log('\nthe panel is wired up');
{
  ok('the panel is on the page', /Matured Into Wallets/.test(HTML));
  ok('with a Run button bound to the runner', /onclick="runWalletFallbackAudit\(this\)"/.test(HTML));
  ok('and a CSV export', /_wfaExportCsv\(\)/.test(HTML) && /function _wfaExportCsv/.test(ADMIN));
  ok('the runner calls the endpoint',
     /admin\/maturity-wallet-fallbacks/.test(ADMIN));
  ok('it leads with what can actually be put back',
     /Can be put back/.test(ADMIN) && /Wallet spent/.test(ADMIN));
  ok('and names the ones that asked for a different product',
     /switch into a different product/.test(ADMIN));
  ok('the console JS was re-stamped',
     (() => {
       const m = HTML.match(/js\/admin\.js\?v=(\d+)/);
       return !!m && Number(m[1]) >= 186;
     })(), 'a stamped asset is cached for a year');
}

console.log('\nand the button that moves money is built like one');
{
  const code = strip(FIXSVC);
  const route = strip(ROUTE);

  ok('plan and apply are separate endpoints',
     /router\.post\('\/maturity-wallet-fallbacks\/plan'/.test(route)
     && /router\.post\('\/maturity-wallet-fallbacks\/apply'/.test(route));
  ok('and the plan writes nothing',
     !/\b(INSERT|UPDATE|DELETE)\b/.test((FIXSVC.match(/async function planReinvest[\s\S]*?\n\}/) || [''])[0]));

  /* A page that could post its own list of investments and amounts would be
     telling the server which money to take. */
  ok('apply re-derives the plan instead of trusting the request',
     /const plan = await planReinvest\(pool, opts\);/.test(route)
     && !/req\.body\.(chosen|items|investments|amount)/.test(route));
  ok('and the confirmation names the count and the target',
     /const want = `REINVEST \$\{plan\.count\} INTO \$\{plan\.target\.id\}`/.test(route),
     'a mis-click cannot produce it, and neither can a stale tab');
  /* The COMPARISON, not the message. An `if (false)` keeps the message and
     drops the guard, which is exactly the mutation that survived the first
     time this was written. */
  ok('a mismatch refuses',
     /if \(String\(req\.body\.confirm \|\| ''\)\.trim\(\) !== want\)/.test(route)
     && /Confirmation does not match/.test(route),
     'asserting the message alone passes on a guard that never runs');
  /* Scoped to THIS handler: manualCredit.js has several audit.log calls, and
     indexOf would otherwise find one belonging to another endpoint. */
  const applyFn = route.slice(route.indexOf("router.post('/maturity-wallet-fallbacks/apply'"));
  ok('and who did it is recorded afterwards',
     /action: 'maturity_wallet_fallback_reinvested'/.test(applyFn)
     && applyFn.indexOf('await audit.log') > applyFn.indexOf('await applyReinvest'),
     'an audit row records what happened and must not be able to undo it');

  ok('each investor is written in their own transaction',
     /for \(const c of plan\.chosen\)[\s\S]{0,200}pool\.connect\(\)[\s\S]{0,120}BEGIN/.test(code),
     'one failure must not take the other 56 down');
  ok('the balance is re-read under a lock before the debit',
     /FROM sub_accounts WHERE id=\$1 FOR UPDATE/.test(code)
     && /FROM investors {4}WHERE id=\$1 FOR UPDATE/.test(code),
     'the plan is a snapshot; a client who spends in between must be caught');
  ok('and a wallet is never driven negative',
     /Number\(bal\.b\) \+ 0\.005 < c\.amount/.test(code));
  ok('the target pool is locked and its capacity re-checked',
     /FROM investment_pools WHERE id=\$1 FOR UPDATE/.test(code)
     && /max_investment \+ /.test(code.replace(/\s+/g, ' ')) === false
     && /current_invested \|\| 0\) \+ c\.amount > Number\(lock\.max_investment\)/.test(code));
  ok('it is idempotent on a UNIQUE reference',
     /'REINV-FIX-' \+ c\.investment_id/.test(code)
     && /REINV-FIX-/.test(strip(SVC)),
     'the audit drops a corrected row, and the reference index refuses a second');
  /* No fee: the wallet is debited by exactly the amount that reaches the
     pool. The 1% is charged on a client's own investment, not on a
     correction of ours — and the engine's own rollover is fee-free too. */
  ok('no platform fee is charged anywhere in this path',
     !/platform_fee|fee_cents|svcPlatformFee|PLATFORM_FEE|\* 0\.01/.test(code));
  ok('and the wallet is debited by the same figure that reaches the pool',
     /wallet_balance = wallet_balance - \$1[\s\S]{0,120}\[c\.amount,/.test(code)
     && /current_invested,0\) \+ \$1[\s\S]{0,200}\[c\.amount, plan\.target\.id\]/.test(code),
     'one amount, used for both sides — there is nowhere for a fee to appear');

  /* It has to read as a reinvestment, not as a fresh investment the client
     chose to make. _stmtDirection puts both in DEBIT, so the running balance
     is unaffected; _stmtLabel is what differs. */
  ok('the statement row is typed reinvestment',
     /type: 'reinvestment'/.test(code),
     "_stmtLabel renders 'investment' as Investment and 'reinvestment' as Reinvestment");
  ok('and the investment record carries is_reinvestment',
     /is_reinvestment[\s\S]{0,260}true/.test(code));
  /* Asked, not read: the list moved on 17 December 2026 into
     js/ledger-constants.js, generated from services/ledger.js, with the
     old literal kept as the fallback for a page that does not load it (the
     app's). Both routes have to draw a reinvestment as money leaving, and
     both have to agree with the server about every other type as well. */
  {
    const vmCore = require(path.join(ROOT, 'scripts/lib/portal-core-vm.cjs'));
    const server = require(path.join(ROOT, 'server/services/ledger.js'));
    for (const [how, ledger] of [['with the generated lists, as on the web', true], ['without them, as in the app', false]]) {
      const ctx = vmCore.load({ ledger });
      const dir = t => ctx._stmtDirection({ type: t, amount: 100 });
      ok(`reinvestment is still a debit on the statement, so the balance agrees — ${how}`,
         dir('reinvestment') === 'debit' && dir('investment') === 'debit',
         'if it ever moves to CREDIT, this debit would stop being reflected — got ' + dir('reinvestment'));
      const wrongDebit  = server.CASH_DEBIT_TYPES.filter(t => dir(t) !== 'debit');
      const wrongCredit = server.CASH_CREDIT_TYPES.filter(t => dir(t) !== 'credit');
      ok(`every type the server debits is drawn as money leaving — ${how}`, wrongDebit.length === 0, wrongDebit.join(', '));
      ok(`and every type it credits as money arriving — ${how}`, wrongCredit.length === 0, wrongCredit.join(', '));
      ok(`a fee leaves and a deposit arrives — ${how}`, dir('fee') === 'debit' && dir('platform_fee') === 'debit' && dir('deposit') === 'credit');
    }
    const web = vmCore.load({ ledger: true }), app = vmCore.load({ ledger: false });
    const ALL = [...new Set([...server.CASH_DEBIT_TYPES, ...server.CASH_CREDIT_TYPES, 'return', 'reward', 'refund', 'unheard_of'])];
    const differ = ALL.filter(t => web._stmtDirection({ type: t, amount: 5 }) !== app._stmtDirection({ type: t, amount: 5 })
                                || web._stmtDirection({ type: t, amount: -5 }) !== app._stmtDirection({ type: t, amount: -5 }));
    ok('the web and the app draw every type the same way', differ.length === 0,
       differ.join(', ') + ' — the app\'s page does not load js/ledger-constants.js; its built-in list in _stmtDirection has fallen behind services/ledger.js');
  }

  ok('the CLI and the button share this one module',
     /walletFallbackReinvest/.test(strip(FIXCLI)) && /walletFallbackReinvest/.test(route),
     'two copies would move the same money on different rules');

  ok('a selection naming an investment that is not there refuses',
     /has no wallet-fallback credit in/.test(code),
     'a typo would otherwise correct nobody and report success');
  ok('a target that has stopped raising is named',
     /stopped raising on/.test(FIXSVC));
  ok('and that warning does not fire once the pool has deployed',
     /const closedToNew = target\.status === 'open'/.test(code),
     'it would otherwise claim the status is still open when it is not');
}

/* ── Moving what was put back into the wrong pool ─────────────────────
   The pool is typed in by its id. On 1 January 2027 the id typed was the
   round that had opened that morning, and a whole cattle maturity joined it
   instead of the round that had closed the night before. */
console.log('\nand a correction in the wrong pool is moved like money, not like a label');
{
  const code = strip(FIXSVC);
  const route = strip(ROUTE);
  const fn = name => (FIXSVC.match(new RegExp('async function ' + name + '[\\s\\S]*?\\n\\}')) || [''])[0];
  const moveFn = fn('applyMove'), pickFn = fn('selectMoves');

  ok('preview and move are separate endpoints',
     /router\.post\('\/maturity-wallet-fallbacks\/move\/plan'/.test(route)
     && /router\.post\('\/maturity-wallet-fallbacks\/move\/apply'/.test(route));
  ok('and the preview writes nothing',
     pickFn.length > 200 && !/\b(INSERT|UPDATE|DELETE)\b/.test(pickFn + fn('planMove')));
  const applyRoute = route.slice(route.indexOf("router.post('/maturity-wallet-fallbacks/move/apply'"));
  ok('the move re-derives its plan instead of trusting the request',
     /const plan = await planMove\(pool, opts\);/.test(applyRoute)
     && !/req\.body\.(chosen|items|investments|amount)/.test(applyRoute));
  ok('its confirmation names the count and the target',
     /const want = `MOVE \$\{plan\.count\} INTO \$\{plan\.target\.id\}`/.test(applyRoute)
     && /if \(String\(req\.body\.confirm \|\| ''\)\.trim\(\) !== want\)/.test(applyRoute));
  ok('a blocked plan is refused before the phrase is even read',
     applyRoute.indexOf('if (plan.blocked)') > 0
     && applyRoute.indexOf('if (plan.blocked)') < applyRoute.indexOf('const want ='));
  ok('and who moved it is recorded afterwards',
     /action: 'maturity_wallet_fallback_moved'/.test(applyRoute)
     && applyRoute.indexOf('await audit.log') > applyRoute.indexOf('await applyMove'));
  ok('a move never touches a wallet', moveFn.length > 500 && !/wallet_balance/.test(moveFn),
     'the money is already invested — it is in the wrong place, not the wrong pocket');
  ok('both pools are locked, in one order', /ORDER BY id FOR UPDATE/.test(moveFn),
     'two runs each holding one pool and waiting for the other would never finish');
  ok('the investment is re-read under a lock before it is changed',
     /FROM investments WHERE id = \$1 FOR UPDATE/.test(moveFn)
     && /inv\.pool_id !== fromId \|\| inv\.status !== 'active'/.test(moveFn));
  ok('only what the correction made is ever selected',
     /i\.id LIKE 'INV-RIFIX-%'/.test(pickFn) && /t\.reference LIKE 'REINV-FIX-%'/.test(pickFn));
  ok('the CLI, the button and the move still share this one module', /planMove, applyMove/.test(code));

  ok('the console offers it once something has been put back',
     /Put back into the wrong pool\?/.test(ADMIN)
     && /s\.outstanding \|\| \(r\.corrections \|\| \[\]\)\.length/.test(ADMIN),
     'when everything has been put back nothing is outstanding — which is exactly when a wrong pool is noticed');
  ok('and shows each maturity date before and after',
     /Matures now[\s\S]{0,900}c\.ends_now[\s\S]{0,300}c\.ends_after/.test(ADMIN));
  ok('a blocked move offers no phrase to type',
     /if \(plan\.blocked\) \{ out\.innerHTML = warn \+ table; return; \}/.test(ADMIN));
  const SETUP = read(path.join('server', 'db', 'setup.js'));
  const note = SETUP.slice(SETUP.indexOf("'wallet-fallback-move-2027-01'"), SETUP.indexOf("'wallet-fallback-move-2027-01'") + 2600);
  ok('staff are told it exists, and where', /Ops Console/.test(note) && /Matured[\s\S]{0,30}Into Wallets/.test(note)
     && /ON CONFLICT \(id\) DO NOTHING/.test(SETUP.slice(SETUP.indexOf("'wallet-fallback-move-2027-01'") - 400, SETUP.indexOf("'wallet-fallback-move-2027-01'"))));
}

/* ── Against a database ────────────────────────────────────────────── */
(async () => {
  if (!process.env.DATABASE_URL) {
    console.log('\n  (skipping the database half — DATABASE_URL not set)');
    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
  }
  const { Pool } = require('pg');
  const db = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: process.env.DATABASE_SSL === 'false' ? false : { rejectUnauthorized: false },
  });
  const { runWalletFallbackAudit } = require(path.join(ROOT, 'server', 'services', 'walletFallbackAudit.js'));
  try {
    await require(path.join(ROOT, 'server', 'db', 'setup.js'))().catch(() => {});
    const wipe = async () => {
      await db.query(`DELETE FROM transactions     WHERE investor_id LIKE 'WFA-%'`);
      /* By investor as well: what the correction makes is 'INV-RIFIX-…'. */
      await db.query(`DELETE FROM investments      WHERE id LIKE 'WFA-%' OR investor_id LIKE 'WFA-%'`);
      await db.query(`DELETE FROM investors        WHERE id LIKE 'WFA-%'`);
      await db.query(`DELETE FROM investment_pools WHERE id LIKE 'WFA-%'`);
    };
    await wipe();
    await db.query(`
      INSERT INTO investment_pools (id,name,product_type,status,annual_rate,term_months,start_date,end_date,min_investment,target_amount,current_invested)
      VALUES ('WFA-SRC','April','other','active',0.12,5,CURRENT_DATE-150,CURRENT_DATE-1,1000,2000000,0),
             ('WFA-TGT','October','short_term','open',0.12,5,CURRENT_DATE-1,CURRENT_DATE+29,1000,5000000,0)`);
    await db.query(`
      INSERT INTO investors (id,first_name,last_name,email,wallet_balance,status) VALUES
        ('WFA-1','Has','It','1@e.com',10000,'active'),
        ('WFA-2','Spent','It','2@e.com',    5,'active'),
        ('WFA-3','Wants','Switch','3@e.com',9000,'active'),
        ('WFA-4','No','Instruction','4@e.com',4000,'active')`);
    await db.query(`
      INSERT INTO investments (id,investor_id,pool_id,pool_name,product_type,amount,status,maturity_instruction,start_date,end_date) VALUES
        ('WFA-A','WFA-1','WFA-SRC','April','other',10000,'matured','reinvest',      CURRENT_DATE-150,CURRENT_DATE-1),
        ('WFA-B','WFA-2','WFA-SRC','April','other', 8000,'matured','reinvest',      CURRENT_DATE-150,CURRENT_DATE-1),
        ('WFA-C','WFA-3','WFA-SRC','April','other', 9000,'matured','switch_product',CURRENT_DATE-150,CURRENT_DATE-1),
        ('WFA-D','WFA-4','WFA-SRC','April','other', 4000,'matured',NULL,            CURRENT_DATE-150,CURRENT_DATE-1)`);
    await db.query(`
      INSERT INTO transactions (id,investor_id,type,amount,status,reference,description,investment_id,transaction_date) VALUES
        (gen_random_uuid(),'WFA-1','payout',10000,'completed','MAT-FALLBACK-WFA-A','x','WFA-A',NOW()),
        (gen_random_uuid(),'WFA-2','payout', 8000,'completed','MAT-FALLBACK-WFA-B','x','WFA-B',NOW()),
        (gen_random_uuid(),'WFA-3','payout', 9000,'completed','MAT-FALLBACK-WFA-C','x','WFA-C',NOW()),
        (gen_random_uuid(),'WFA-4','payout', 4000,'completed','MAT-FALLBACK-WFA-D','x','WFA-D',NOW())`);

    console.log('\nand it classifies the four real shapes correctly');
    const r = await runWalletFallbackAudit(db, { poolId: 'WFA-SRC' });
    const s = r.summary;
    ok('finds all four credits', s.credits === 4 && Math.abs(s.total - 31000) < 0.01, JSON.stringify(s));
    ok('three go back into the same product (one of them blank)', s.sameProduct === 3, String(s.sameProduct));
    ok('the switch is kept apart, because it names a different product',
       s.otherProduct === 1 && Math.abs(s.otherProductTotal - 9000) < 0.01,
       JSON.stringify([s.otherProduct, s.otherProductTotal]));
    ok('two can actually be put back', s.movable === 2 && Math.abs(s.movableTotal - 14000) < 0.01,
       JSON.stringify([s.movable, s.movableTotal]));
    ok('and the spent wallet is blocked, not quietly included',
       s.blocked === 1 && Math.abs(s.blockedTotal - 8000) < 0.01, JSON.stringify([s.blocked, s.blockedTotal]));
    ok('the blocked account is named with its shortfall',
       r.blockedAccounts.length === 1 && Math.abs(r.blockedAccounts[0].shortfall - 7995) < 0.01,
       JSON.stringify(r.blockedAccounts));
    ok('the rollover target for short_term is the open pool',
       (r.rolloverTargets.find(t => t.product_type === 'short_term') || {}).id === 'WFA-TGT');
    ok('and the product type that matched nothing is named',
       !!r.byProductType.other && r.byProductType.other.count === 4);

    /* Already-corrected rows must drop out, or the correction is offered twice. */
    await db.query(
      `INSERT INTO transactions (id,investor_id,type,amount,status,reference,description,investment_id,transaction_date)
       VALUES (gen_random_uuid(),'WFA-1','investment',10000,'completed','REINV-FIX-WFA-A','x','WFA-A',NOW())`);
    const r2 = await runWalletFallbackAudit(db, { poolId: 'WFA-SRC' });
    ok('a row already corrected is counted and then left out',
       r2.summary.alreadyCorrected === 1 && r2.summary.outstanding === 3 && r2.summary.movable === 1,
       JSON.stringify(r2.summary));

    /* ── Putting it back, for real ─────────────────────────────────────
       On 1 January 2027, R3.6m of a cattle pool's maturity sat in 168 wallets
       and was about to be put back into the round that had started that
       morning. Nothing here had ever run the correction against a database:
       it would have dated all 168 a year from the day of the click, not the
       day their pool matures. */
    console.log('\nand putting it back joins the pool on the pool\'s terms');
    const { planReinvest, applyReinvest } = require(path.join(ROOT, 'server', 'services', 'walletFallbackReinvest.js'));
    const { systemActor } = require(path.join(ROOT, 'server', 'services', 'ledger.js'));
    await wipe();
    /* A round that closed yesterday and is running: not open, and due back
       on a date that is NOT today plus its term. */
    await db.query(`
      INSERT INTO investment_pools (id,name,product_type,status,annual_rate,term_months,start_date,end_date,maturity_date,min_investment,target_amount,current_invested,raised_amount,investor_count)
      VALUES ('WFA-SRC','Last year','other','matured',0.12,12,CURRENT_DATE-400,CURRENT_DATE-366,CURRENT_DATE-1,1000,2000000,0,0,0),
             ('WFA-RUN','This year','cattle','active',0.12,12,CURRENT_DATE-31,CURRENT_DATE-1,CURRENT_DATE+364,1000,5000000,50000,50000,3),
             ('WFA-NOD','No date','cattle','active',0.12,12,CURRENT_DATE-31,CURRENT_DATE-1,NULL,1000,5000000,0,0,0)`);
    await db.query(`
      INSERT INTO investors (id,first_name,last_name,email,wallet_balance,status) VALUES
        ('WFA-1','Has','It','1@e.com',10250,'active'),
        ('WFA-2','Spent','It','2@e.com',    5,'active'),
        ('WFA-4','No','Instruction','4@e.com',4000,'active')`);
    await db.query(`
      INSERT INTO investments (id,investor_id,pool_id,pool_name,product_type,amount,status,maturity_instruction,start_date,end_date) VALUES
        ('WFA-A','WFA-1','WFA-SRC','Last year','other',10000,'matured','reinvest',CURRENT_DATE-366,CURRENT_DATE-1),
        ('WFA-B','WFA-2','WFA-SRC','Last year','other', 8000,'matured','reinvest',CURRENT_DATE-366,CURRENT_DATE-1),
        ('WFA-D','WFA-4','WFA-SRC','Last year','other', 4000,'matured',NULL,      CURRENT_DATE-366,CURRENT_DATE-1)`);
    await db.query(`
      INSERT INTO transactions (id,investor_id,type,amount,status,reference,description,investment_id,transaction_date) VALUES
        (gen_random_uuid(),'WFA-1','payout',10000,'completed','MAT-FALLBACK-WFA-A','x','WFA-A',NOW()),
        (gen_random_uuid(),'WFA-2','payout', 8000,'completed','MAT-FALLBACK-WFA-B','x','WFA-B',NOW()),
        (gen_random_uuid(),'WFA-4','payout', 4000,'completed','MAT-FALLBACK-WFA-D','x','WFA-D',NOW())`);
    const day = async sql => (await db.query(`SELECT TO_CHAR(${sql}, 'YYYY-MM-DD') AS d`)).rows[0].d;
    const poolMatures = await day('CURRENT_DATE + 364');
    const opts = { sourcePoolId: 'WFA-SRC', targetPoolId: 'WFA-RUN' };

    const plan = await planReinvest(db, opts);
    ok('the preview takes the two whose wallets hold it, and leaves the spent one out',
       plan.count === 2 && Math.abs(plan.total - 14000) < 0.01 && plan.skipped.some(x => x.investment_id === 'WFA-B' && /no longer holds/.test(x.why)),
       JSON.stringify({ count: plan.count, total: plan.total, skipped: plan.skipped.map(x => x.why) }));
    ok('a round already running is allowed, and said', !plan.blocked && plan.warnings.some(w => /"active", not open/.test(w)), JSON.stringify(plan.warnings));
    ok('the preview says the day they will mature: the pool\'s', plan.target.matures_on === poolMatures && plan.target.matures_with_pool === true,
       `${plan.target.matures_on} vs ${poolMatures}`);
    const noDate = await planReinvest(db, { sourcePoolId: 'WFA-SRC', targetPoolId: 'WFA-NOD' });
    ok('a pool with no maturity date is named as one before anything is written',
       noDate.target.matures_with_pool === false && noDate.warnings.some(w => /no maturity date/.test(w)), JSON.stringify(noDate.warnings));
    ok('and the preview wrote nothing', (await db.query(`SELECT COUNT(*)::int n FROM investments WHERE pool_id = 'WFA-RUN'`)).rows[0].n === 0);

    const done = await applyReinvest(db, { ...opts, actor: systemActor('check') });
    const { rows: made } = await db.query(
      `SELECT id, investor_id, amount, status, product_type, is_reinvestment,
              TO_CHAR(start_date, 'YYYY-MM-DD') AS starts, TO_CHAR(end_date, 'YYYY-MM-DD') AS ends
         FROM investments WHERE pool_id = 'WFA-RUN' ORDER BY amount DESC`);
    ok('both are reinvested', done.appliedCount === 2 && done.failedCount === 0 && made.length === 2, JSON.stringify({ a: done.appliedCount, f: done.failed }));
    ok('EACH MATURES THE DAY ITS POOL DOES — not a year from the click', made.length === 2 && made.every(m => m.ends === poolMatures),
       `${made.map(m => m.ends).join(', ')} vs pool ${poolMatures}`);
    ok('  starting today, active, in the pool\'s product', made.every(m => m.starts === new Date().toISOString().slice(0, 10) && m.status === 'active' && m.product_type === 'cattle' && m.is_reinvestment === true), JSON.stringify(made));
    const bal = async id => Number((await db.query(`SELECT wallet_balance b FROM investors WHERE id = $1`, [id])).rows[0].b);
    ok('each wallet gives back exactly what it was paid, and keeps the rest', (await bal('WFA-1')) === 250 && (await bal('WFA-4')) === 0 && (await bal('WFA-2')) === 5,
       [await bal('WFA-1'), await bal('WFA-4'), await bal('WFA-2')].join('/'));
    const { rows: [tp] } = await db.query(`SELECT current_invested, raised_amount, investor_count FROM investment_pools WHERE id = 'WFA-RUN'`);
    ok('the pool holds it', Number(tp.current_invested) === 64000 && Number(tp.raised_amount) === 64000 && Number(tp.investor_count) === 5, JSON.stringify(tp));
    const { rows: led } = await db.query(`SELECT type, amount, reference FROM transactions WHERE reference LIKE 'REINV-FIX-WFA-%' ORDER BY amount DESC`);
    ok('no fee is charged on a correction of ours', led.length === 2 && led.every(t => t.type === 'reinvestment')
       && (await db.query(`SELECT COUNT(*)::int n FROM transactions WHERE investor_id LIKE 'WFA-%' AND type ILIKE '%fee%'`)).rows[0].n === 0, JSON.stringify(led));
    const again = await applyReinvest(db, { ...opts, actor: systemActor('check') });
    ok('running it twice reinvests nothing twice', again.appliedCount === 0 && (await bal('WFA-1')) === 250
       && (await db.query(`SELECT COUNT(*)::int n FROM investments WHERE pool_id = 'WFA-RUN'`)).rows[0].n === 2, JSON.stringify({ a: again.appliedCount }));
    ok('and the console shows the date before the phrase is typed',
       /maturing on[\s\S]{0,120}plan\.target\.matures_on/.test(read('admin/js/admin.js')));

    /* ── Put back into the wrong pool, then moved ──────────────────────
       What happened on production, replayed: the maturity is put back into
       the round that is OPEN (the id the screen shows as today's target)
       when it belonged in the round that had just closed and started
       running. The version that ran also dated each investment a full term
       from the click, so that is how these begin. */
    console.log('\nand what was put back into the wrong pool is moved to the right one');
    const { planMove, applyMove } = require(path.join(ROOT, 'server', 'services', 'walletFallbackReinvest.js'));
    await wipe();
    await db.query(`
      INSERT INTO investment_pools (id,name,product_type,status,annual_rate,term_months,start_date,end_date,maturity_date,min_investment,target_amount,max_investment,current_invested,raised_amount,investor_count)
      VALUES ('WFA-SRC', 'Last year', 'other', 'matured',0.12,12,CURRENT_DATE-400,CURRENT_DATE-366,CURRENT_DATE-1,  1000,2000000,NULL,    0,    0,0),
             ('WFA-RUN', 'This year', 'cattle','active', 0.12,12,CURRENT_DATE-31, CURRENT_DATE-1,  CURRENT_DATE+364,1000,5000000,NULL,50000,50000,3),
             ('WFA-NEW', 'Next round','cattle','open',   0.14,12,CURRENT_DATE,    CURRENT_DATE+58, CURRENT_DATE+423,1000,5000000,NULL, 1000, 1000,1),
             ('WFA-FULL','Full',      'cattle','active', 0.12,12,CURRENT_DATE-31, CURRENT_DATE-1,  CURRENT_DATE+364,1000,5000000,60000,50000,50000,3)`);
    await db.query(`
      INSERT INTO investors (id,first_name,last_name,email,wallet_balance,status) VALUES
        ('WFA-1','Has','It','1@e.com',10250,'active'),
        ('WFA-2','Earned','Since','2@e.com',8000,'active'),
        ('WFA-4','No','Instruction','4@e.com',4000,'active'),
        ('WFA-5','Own','Choice','5@e.com',0,'active'),
        ('WFA-6','Since','Cancelled','6@e.com',3000,'active')`);
    await db.query(`
      INSERT INTO investments (id,investor_id,pool_id,pool_name,product_type,amount,status,maturity_instruction,start_date,end_date) VALUES
        ('WFA-A','WFA-1','WFA-SRC','Last year','other',10000,'matured','reinvest',CURRENT_DATE-366,CURRENT_DATE-1),
        ('WFA-B','WFA-2','WFA-SRC','Last year','other', 8000,'matured','reinvest',CURRENT_DATE-366,CURRENT_DATE-1),
        ('WFA-D','WFA-4','WFA-SRC','Last year','other', 4000,'matured',NULL,      CURRENT_DATE-366,CURRENT_DATE-1),
        ('WFA-E','WFA-6','WFA-SRC','Last year','other', 3000,'matured','reinvest',CURRENT_DATE-366,CURRENT_DATE-1),
        ('WFA-ORD','WFA-5','WFA-NEW','Next round','cattle',1000,'active',NULL,    CURRENT_DATE,    CURRENT_DATE+423)`);
    await db.query(`
      INSERT INTO transactions (id,investor_id,type,amount,status,reference,description,investment_id,transaction_date) VALUES
        (gen_random_uuid(),'WFA-1','payout',10000,'completed','MAT-FALLBACK-WFA-A','x','WFA-A',NOW()),
        (gen_random_uuid(),'WFA-2','payout', 8000,'completed','MAT-FALLBACK-WFA-B','x','WFA-B',NOW()),
        (gen_random_uuid(),'WFA-4','payout', 4000,'completed','MAT-FALLBACK-WFA-D','x','WFA-D',NOW()),
        (gen_random_uuid(),'WFA-6','payout', 3000,'completed','MAT-FALLBACK-WFA-E','x','WFA-E',NOW())`);

    const wrong = await applyReinvest(db, { sourcePoolId: 'WFA-SRC', targetPoolId: 'WFA-NEW', actor: systemActor('check') });
    await db.query(`UPDATE investments SET end_date = CURRENT_DATE + INTERVAL '12 months' WHERE id LIKE 'INV-RIFIX-%' AND investor_id LIKE 'WFA-%'`);
    const wrongDay = await day(`CURRENT_DATE + INTERVAL '12 months'`);
    const today = new Date().toISOString().slice(0, 10);
    const idOf = async who => (await db.query(`SELECT id FROM investments WHERE investor_id = $1 AND id LIKE 'INV-RIFIX-%'`, [who])).rows[0].id;
    const [invA, invB, invD, invE] = [await idOf('WFA-1'), await idOf('WFA-2'), await idOf('WFA-4'), await idOf('WFA-6')];
    /* And one has since been cancelled: there is nothing live to move. */
    await db.query(`UPDATE investments SET status = 'cancelled' WHERE id = $1`, [invE]);
    /* One of the three has since earned something: no longer a bulk move. */
    await db.query(
      `INSERT INTO transactions (id,investor_id,type,amount,status,reference,description,investment_id,transaction_date)
       VALUES (gen_random_uuid(),'WFA-2','interest',50,'completed','WFA-INT-1','x',$1,NOW())`, [invB]);
    const poolRow = async id => (await db.query(`SELECT current_invested::float c, raised_amount::float r, investor_count n FROM investment_pools WHERE id = $1`, [id])).rows[0];
    const txCount = async () => (await db.query(`SELECT COUNT(*)::int n FROM transactions WHERE investor_id LIKE 'WFA-%'`)).rows[0].n;
    ok('(the mistake is set up: four put into the open round, dated a year from the click)',
       wrong.appliedCount === 4 && (await poolRow('WFA-NEW')).c === 26000, JSON.stringify([wrong.appliedCount, await poolRow('WFA-NEW')]));

    const seen = await runWalletFallbackAudit(db, { poolId: 'WFA-SRC' });
    ok('the audit says what was put back and where it is sitting',
       (seen.corrections || []).length === 1 && seen.corrections[0].pool_id === 'WFA-NEW'
       && seen.corrections[0].count === 3 && seen.corrections[0].total === 22000, JSON.stringify(seen.corrections));
    ok('  even though nothing is outstanding any more', seen.summary.outstanding === 0 && seen.summary.alreadyCorrected === 4, JSON.stringify(seen.summary));

    const mv = { fromPoolId: 'WFA-NEW', toPoolId: 'WFA-RUN' };
    const mp = await planMove(db, mv);
    ok('the preview takes the two that are untouched', mp.count === 2 && mp.total === 14000 && !mp.blocked
       && mp.chosen.map(c => c.investment_id).sort().join() === [invA, invD].sort().join(), JSON.stringify({ n: mp.count, t: mp.total, b: mp.blocked }));
    ok('  and leaves the one that has earned since, saying why',
       /recorded against it/.test((mp.skipped.find(x => x.investment_id === invB) || {}).why || ''), JSON.stringify(mp.skipped));
    ok('  and the one that is no longer active', mp.skipped.length === 2
       && /no longer active \(cancelled\)/.test((mp.skipped.find(x => x.investment_id === invE) || {}).why || ''), JSON.stringify(mp.skipped));
    ok('  a client\'s own investment in that pool is not a candidate at all',
       ![...mp.chosen, ...mp.skipped].some(c => c.investment_id === 'WFA-ORD'));
    ok('it shows each maturity date as it is and as it will be: the right pool\'s',
       mp.chosen.every(c => c.ends_now === wrongDay && c.ends_after === poolMatures), JSON.stringify(mp.chosen.map(c => [c.ends_now, c.ends_after])));
    ok('a round already running is allowed, and said', mp.warnings.some(w => /"active", not open/.test(w)), JSON.stringify(mp.warnings));
    ok('a change of rate is said before it happens', mp.warnings.some(w => /from 14% to 12%/.test(w)), JSON.stringify(mp.warnings));
    const one = await planMove(db, { ...mv, only: [invD] });
    ok('a selection moves only what it names', one.count === 1 && one.chosen[0].investment_id === invD && one.total === 4000);
    const ended = await planMove(db, { fromPoolId: 'WFA-NEW', toPoolId: 'WFA-SRC' });
    ok('a pool whose round is over takes nothing', ended.blocked === true && ended.warnings.some(w => /round is over/.test(w))
       && ended.warnings.some(w => /different product/.test(w)), JSON.stringify(ended.warnings));
    const full = await planMove(db, { fromPoolId: 'WFA-NEW', toPoolId: 'WFA-FULL' });
    ok('nor does one it would take past its maximum', full.blocked === true && full.warnings.some(w => /maximum/.test(w)), JSON.stringify(full.warnings));
    const threw = async o => { try { await planMove(db, o); return ''; } catch (e) { return e.message; } };
    ok('the pool they are already in is refused', /already in/.test(await threw({ fromPoolId: 'WFA-NEW', toPoolId: 'WFA-NEW' })));
    ok('and a pool that does not exist', /not found/.test(await threw({ fromPoolId: 'WFA-NEW', toPoolId: 'WFA-NOPE' })));
    let refusedApply = '';
    try { await applyMove(db, { fromPoolId: 'WFA-NEW', toPoolId: 'WFA-FULL', actor: systemActor('check') }); } catch (e) { refusedApply = e.message; }
    ok('a blocked move is refused by the service itself, not only by the screen', /maximum/.test(refusedApply), refusedApply);
    const txBefore = await txCount();
    ok('and none of those previews wrote anything',
       (await poolRow('WFA-NEW')).c === 26000 && (await poolRow('WFA-RUN')).c === 50000 && (await poolRow('WFA-FULL')).c === 50000
       && (await db.query(`SELECT COUNT(*)::int n FROM investments WHERE pool_id = 'WFA-NEW'`)).rows[0].n === 5);

    const moved = await applyMove(db, { ...mv, actor: systemActor('check') });
    const { rows: now } = await db.query(
      `SELECT id, pool_id, pool_name, product_type, status, annual_rate::float rate, term_months, expected_return::float exp, amount::float amt,
              TO_CHAR(start_date, 'YYYY-MM-DD') AS starts, TO_CHAR(end_date, 'YYYY-MM-DD') AS ends
         FROM investments WHERE id = ANY($1::text[]) ORDER BY amount DESC`, [[invA, invB, invD, invE]]);
    const at = id => now.find(r => r.id === id);
    ok('both are moved', moved.movedCount === 2 && moved.failedCount === 0 && moved.movedTotal === 14000, JSON.stringify({ m: moved.movedCount, f: moved.failed }));
    ok('EACH IS IN THE RIGHT POOL', [invA, invD].every(id => at(id).pool_id === 'WFA-RUN' && at(id).pool_name === 'This year'), JSON.stringify(now));
    ok('AND MATURES THE DAY THAT POOL DOES', [invA, invD].every(id => at(id).ends === poolMatures), `${at(invA).ends}, ${at(invD).ends} vs ${poolMatures}`);
    ok('  at that pool\'s rate and term, with the return that follows',
       [invA, invD].every(id => at(id).rate === 0.12 && at(id).term_months === 12 && Math.abs(at(id).exp - at(id).amt * 0.12) < 0.01 && at(id).product_type === 'cattle'), JSON.stringify(now));
    ok('  still active, and still started the day the money went in', [invA, invD].every(id => at(id).status === 'active' && at(id).starts === today));
    ok('the one that had earned since is exactly where it was', at(invB).pool_id === 'WFA-NEW' && at(invB).ends === wrongDay && at(invB).rate === 0.14, JSON.stringify(at(invB)));
    ok('and so is the cancelled one', at(invE).pool_id === 'WFA-NEW' && at(invE).status === 'cancelled' && at(invE).ends === wrongDay, JSON.stringify(at(invE)));
    ok('and so is the client\'s own investment',
       (await db.query(`SELECT pool_id FROM investments WHERE id = 'WFA-ORD'`)).rows[0].pool_id === 'WFA-NEW');
    ok('NO WALLET MOVED', (await bal('WFA-1')) === 250 && (await bal('WFA-4')) === 0 && (await bal('WFA-2')) === 0 && (await bal('WFA-5')) === 0 && (await bal('WFA-6')) === 0,
       [await bal('WFA-1'), await bal('WFA-4'), await bal('WFA-2')].join('/'));
    const pNew = await poolRow('WFA-NEW'), pRun = await poolRow('WFA-RUN');
    ok('the pool they left gives the money up', pNew.c === 12000 && pNew.r === 12000 && Number(pNew.n) === 3, JSON.stringify(pNew));
    ok('and the pool they joined holds it', pRun.c === 64000 && pRun.r === 64000 && Number(pRun.n) === 5, JSON.stringify(pRun));
    const { rows: [lg] } = await db.query(`SELECT amount::float amt, type, pool_id, description, notes, investment_id FROM transactions WHERE reference = 'REINV-FIX-WFA-A'`);
    ok('the statement names the right pool', lg.pool_id === 'WFA-RUN' && /^Reinvested into This year — corrects the maturity of Last year/.test(lg.description) && !/Next round/.test(lg.description), lg.description);
    ok('  the amount, the type and the investment on that row are untouched', lg.amt === 10000 && lg.type === 'reinvestment' && lg.investment_id === invA);
    ok('  and the row records that it was moved, from where, and by whom', /Moved from WFA-NEW to WFA-RUN on \d{4}-\d\d-\d\d by check/.test(lg.notes || ''), lg.notes);
    ok('no ledger row was added or removed', (await txCount()) === txBefore, `${await txCount()} vs ${txBefore}`);
    const twice = await applyMove(db, { ...mv, actor: systemActor('check') });
    const pRun2 = await poolRow('WFA-RUN');
    ok('running it twice moves nothing twice', twice.movedCount === 0 && pRun2.c === 64000 && Number(pRun2.n) === 5 && (await poolRow('WFA-NEW')).c === 12000, JSON.stringify([twice.movedCount, pRun2]));
    const after = await runWalletFallbackAudit(db, { poolId: 'WFA-SRC' });
    ok('and the audit now shows where everything sits',
       (after.corrections.find(c => c.pool_id === 'WFA-RUN') || {}).count === 2 && (after.corrections.find(c => c.pool_id === 'WFA-NEW') || {}).count === 1, JSON.stringify(after.corrections));

    await wipe();
  } catch (err) {
    console.error('\n  ✗ threw:', err.message);
    fail++;
  } finally {
    await db.end().catch(() => {});
    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
  }
})();
