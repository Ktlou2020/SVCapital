#!/usr/bin/env node
/* A pool whose term has ended stops saying it is open.
 *
 * REPORTED FROM PRODUCTION. "Short Term Investment - June 2026", matures
 * 30 November, still showing ACTIVE on 1 December — with 68 investors and
 * R2 474 371,57 raised. The night before, the cron had reported:
 *
 *   [maturity] done — 68 matured (57 reinvested/rolled)
 *
 * All sixty-eight investments matured. The money moved. Only the pool row
 * never changed, so every screen that reads a pool's status — the console
 * card, the marketplace, anything counting open pools — went on calling a
 * finished pool active.
 *
 * ── WHY ──────────────────────────────────────────────────────────────
 *
 * The pool's status was updated inside each investment's transaction,
 * guarded by "no investment in this pool is still unprocessed". That
 * guard counted investments in ANY status, and the loop that processes
 * them only ever selects status='active'. So a CANCELLED investment —
 * which has no maturity_processed_at and never will — blocked its pool
 * for ever. With sixty-eight investors, one cancellation is ordinary.
 *
 * AND THE POOL WAS ONLY EVER RECONSIDERED while one of its investments
 * was being processed. Once they were all done the pool was never looked
 * at again, so the state was not merely wrong for a night: nothing in the
 * system would ever have corrected it.
 *
 * ── WHAT IS CHECKED ──────────────────────────────────────────────────
 *
 * The real cron, against a real database, on the shape that broke:
 *   · a matured pool carrying a cancelled investment closes anyway
 *   · a pool with an active investment still to process does NOT close,
 *     which is the guarantee "FIX 10" was written to protect
 *   · a pool left behind by an earlier run is picked up on the next one
 *   · a pool whose end date has not arrived is left alone
 *
 * Run: DATABASE_URL=… DATABASE_SSL=false node server/scripts/check-pool-closes-at-maturity.cjs
 */
'use strict';

const path = require('path');
const { Pool } = require('pg');

const ROOT = path.join(__dirname, '..', '..');
const SSL  = process.env.DATABASE_SSL === 'false' ? false : { rejectUnauthorized: false };
const db   = new Pool({ connectionString: process.env.DATABASE_URL, ssl: SSL });

let pass = 0, fail = 0;
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}${detail ? `\n      ${detail}` : ''}`); }
};

const P = (n) => `POOL-CLOSE-CHK-${n}`;
const I = (n) => `INV-CLOSE-CHK-${n}`;
const INVESTOR = 'INV-POOLCLOSE-1';

(async () => {
  try {
    const { rows: [r] } = await db.query(
      `SELECT to_regclass('public.investment_pools') IS NOT NULL AS ready`);
    if (!r.ready) { console.log('\n  SKIP  no investment_pools table here'); return; }

    const clean = async () => {
      await db.query(`DELETE FROM investments WHERE id LIKE 'INV-CLOSE-CHK-%'`);
      await db.query(`DELETE FROM investment_pools WHERE id LIKE 'POOL-CLOSE-CHK-%'`);
      await db.query(`DELETE FROM investors WHERE id = $1`, [INVESTOR]);
    };
    await clean();
    await db.query(
      `INSERT INTO investors (id, first_name, last_name, email, status, kyc_status)
       VALUES ($1,'Pool','Close','pool-close@example.test','active','approved')`, [INVESTOR]);

    /* end_date yesterday: the term has ended, as the reported pool's had. */
    const mkPool = async (id, status, endOffsetDays) => db.query(
      `INSERT INTO investment_pools
         (id, name, product_type, status, min_investment, end_date, created_at)
       VALUES ($1,$2,'shortterm',$3,1000, CURRENT_DATE + ($4 || ' days')::interval, NOW())`,
      [id, `Close check ${id}`, status, String(endOffsetDays)]);

    const mkInv = async (id, poolId, status, processed) => db.query(
      `INSERT INTO investments
         (id, investor_id, pool_id, pool_name, amount, status, start_date, end_date,
          maturity_processed_at, created_at)
       VALUES ($1,$2,$3,'Close check',1000,$4,
               CURRENT_DATE - INTERVAL '60 days', CURRENT_DATE - INTERVAL '1 day',
               $5, NOW())`,
      [id, INVESTOR, poolId, status, processed ? new Date() : null]);

    const statusOf = async id => (await db.query(
      `SELECT status FROM investment_pools WHERE id = $1`, [id])).rows[0].status;

    /* ── The shape that broke ───────────────────────────────────────── */
    await mkPool(P('A'), 'active', -1);
    await mkInv(I('A1'), P('A'), 'matured',   true);   // done on the night
    await mkInv(I('A2'), P('A'), 'cancelled', false);  // never will be

    /* A pool still owed work, which must NOT close. */
    await mkPool(P('B'), 'active', -1);
    await mkInv(I('B1'), P('B'), 'active', false);

    /* A pool whose term has not ended. */
    await mkPool(P('C'), 'open', +30);
    await mkInv(I('C1'), P('C'), 'active', false);

    /* An ended pool with nothing left in any state — the "left behind by
       an earlier run" case, which the per-investment path can never
       revisit because it has no investment to ride in on. */
    await mkPool(P('D'), 'active', -5);
    await mkInv(I('D1'), P('D'), 'matured', true);

    /* NO ACTIVE WORK AND A FUTURE END DATE. Pool C is protected by its
       unprocessed investment, so it says nothing about the date: with the
       date test removed it would still be held back. This one is held
       back by the date alone. */
    await mkPool(P('E'), 'open', +30);
    await mkInv(I('E1'), P('E'), 'matured', true);

    /* ALREADY CLOSED, AND PAST ITS DATE. A pool somebody closed by hand,
       or one already paid out, must not be dragged back to 'matured' by
       a sweep that looks only at the date. */
    await mkPool(P('F'), 'closed', -5);
    await mkInv(I('F1'), P('F'), 'matured', true);

    const CRON_MOD = require(path.join(ROOT, 'server/jobs/maturityCron.js'));
    await CRON_MOD.runMaturityProcessing();

    console.log('\na pool whose term has ended closes off');
    {
      ok('A MATURED POOL CLOSES EVEN WITH A CANCELLED INVESTMENT IN IT',
         (await statusOf(P('A'))) === 'matured',
         `${await statusOf(P('A'))} — this is the reported case: every active `
         + 'investment processed, one cancelled row, and the pool stuck on active '
         + 'for ever because the guard counted it as unfinished work');

      ok('AND ONE LEFT BEHIND BY AN EARLIER RUN IS PICKED UP',
         (await statusOf(P('D'))) === 'matured',
         `${await statusOf(P('D'))} — its investments were processed on a `
         + 'previous night, so nothing rides in to reconsider the pool: without '
         + 'a sweep it stays open for ever');
    }

    console.log('\nand it says what is holding the others open');
    {
      /* Pool B is past its date and held by one active unprocessed
         investment. Nothing used to say so, which is how the first
         report of this cost a round of guessing. */
      const lines = [];
      const realLog = console.log;
      console.log = (...a) => { lines.push(a.join(' ')); };
      try { await CRON_MOD.closeMaturedPools(); } finally { console.log = realLog; }
      const held = lines.filter(l => /stays open/.test(l));
      ok('A POOL HELD OPEN BY OUTSTANDING WORK IS NAMED',
         held.some(l => /Close check POOL-CLOSE-CHK-B/.test(l)),
         JSON.stringify(held));
      ok('  with how many investments are holding it',
         held.some(l => /1 investment\(s\) still active and unprocessed/.test(l)),
         JSON.stringify(held));
      ok('  and when they mature, so it can be acted on',
         held.some(l => /maturing \d{4}-\d{2}-\d{2}/.test(l)), JSON.stringify(held));
    }

    console.log('\nbut one that still owes somebody money does not');
    {
      ok('A POOL WITH AN ACTIVE INVESTMENT STILL TO PROCESS STAYS OPEN',
         (await statusOf(P('B'))) !== 'matured',
         `${await statusOf(P('B'))} — closing a pool before its money has `
         + 'moved is the fault the per-investment guard was written to prevent, '
         + 'and the sweep must not reintroduce it');

      ok('and a pool whose end date has not arrived is left alone',
         (await statusOf(P('C'))) === 'open', await statusOf(P('C')));

      ok('NOR ONE WITH NO WORK LEFT BUT A DATE STILL AHEAD OF IT',
         (await statusOf(P('E'))) === 'open',
         `${await statusOf(P('E'))} — nothing to process is not the same as `
         + 'finished: a pool still raising has no active investments either');

      ok('AND A POOL ALREADY CLOSED IS NOT REOPENED AS MATURED',
         (await statusOf(P('F'))) === 'closed',
         `${await statusOf(P('F'))} — the status list is what stops a sweep `
         + 'rewriting a pool somebody has already settled');
    }

    /* ── A POOL THE CONSTRAINT WILL NOT LET US UPDATE ───────────────
       investment_pools_window_ck (end_date > start_date) was added NOT
       VALID, so a legacy pool that closes before it opens still sits in
       the table — and Postgres re-checks it the moment it is UPDATED.
       One of those inside the sweep's batch failed the WHOLE statement
       on the first production run, so nothing at all was closed:

         boot catch-up failed: new row for relation "investment_pools"
         violates check constraint "investment_pools_window_ck"

       which is the same shape as the bug this function fixes. */
    console.log('\nand one bad row does not stop every other pool closing');
    {
      /* Inserted past the constraint the way the legacy rows got there:
         the check is NOT VALID, so it is only applied on write — this
         one is written with good dates and then moved by a statement
         that disables the trigger-level check for the session. */
      await db.query(`ALTER TABLE investment_pools DROP CONSTRAINT IF EXISTS investment_pools_window_ck`);
      await db.query(
        `INSERT INTO investment_pools (id, name, product_type, status, min_investment,
                                       start_date, end_date, created_at)
         VALUES ($1,'Backwards window','shortterm','active',1000,
                 CURRENT_DATE - INTERVAL '1 day', CURRENT_DATE - INTERVAL '5 days', NOW())`,
        [P('H')]);
      await db.query(`ALTER TABLE investment_pools
                        ADD CONSTRAINT investment_pools_window_ck
                        CHECK (start_date IS NULL OR end_date IS NULL OR end_date > start_date)
                        NOT VALID`);

      /* And an ordinary stranded pool beside it, which must still close. */
      await mkPool(P('J'), 'active', -4);
      await mkInv(I('J1'), P('J'), 'matured', true);

      let threw = null;
      try { await CRON_MOD.closeMaturedPools(); } catch (e) { threw = e.message; }
      ok('THE SWEEP DOES NOT THROW ON A POOL THAT CLOSES BEFORE IT OPENS',
         threw === null,
         `${threw} — one row the constraint refuses failed the whole batch, `
         + 'so not a single pool was closed');
      ok('  and the pool beside it still closes',
         (await statusOf(P('J'))) === 'matured', await statusOf(P('J')));
      ok('  while the bad row is left for a person to correct',
         (await statusOf(P('H'))) === 'active', await statusOf(P('H')));
    }

    /* ── THE BOOT CATCH-UP, WHICH THE FIRST FIX MISSED ──────────────
       runMaturityCatchUp counts overdue ACTIVE investments and returns
       early when there are none:

           if (!overdue) return { overdue: 0 };

       A pool stranded after all its investments were processed has no
       overdue investment by definition, so a sweep living only inside
       runMaturityProcessing never ran for it on boot — the correction was
       gated behind investment-level work, which is the original bug in a
       second place. Driven here on exactly that state. */
    console.log('\nand the boot catch-up closes one even with nothing overdue');
    {
      /* The pools above deliberately hold ACTIVE unprocessed investments
         (they are held back awaiting a posted rate, which is why B and C
         correctly stayed open). Those count as overdue, so they are
         cleared here — their assertions have already run — to reach the
         early-return path this section is about. */
      await db.query(`DELETE FROM investments WHERE id IN ($1,$2)`, [I('B1'), I('C1')]);
      await db.query(`DELETE FROM investment_pools WHERE id = $1`, [P('G')]);
      await mkPool(P('G'), 'active', -3);
      await mkInv(I('G1'), P('G'), 'matured',   true);
      await mkInv(I('G2'), P('G'), 'cancelled', false);

      const { rows: [o] } = await db.query(
        `SELECT COUNT(*)::int n FROM investments
          WHERE status = 'active' AND end_date IS NOT NULL
            AND end_date < CURRENT_DATE AND maturity_processed_at IS NULL`);
      ok('the fixture really has nothing overdue to process', o.n === 0,
         `${o.n} overdue — the early return is not being exercised, so this `
         + 'section proves nothing');

      const res = await CRON_MOD.runMaturityCatchUp();
      ok('AND THE CATCH-UP STILL CLOSES THE STRANDED POOL',
         (await statusOf(P('G'))) === 'matured',
         `${await statusOf(P('G'))} — returned ${JSON.stringify(res)}; a pool `
         + 'with nothing left to process is exactly the one that needs the '
         + 'sweep, and exactly the one the early return skips');
    }

    /* ── The in-transaction guard, asserted in the source ────────────
       The sweep above closes any ended pool with no active work left, so
       it also closes the pool the per-investment guard would have closed
       — which makes that guard's correctness invisible from the outside.
       It is still worth having: it closes the pool in the SAME
       transaction as the final payout rather than at the end of the run.
       So it is checked where it can be seen. */
    console.log('\nand the in-transaction close counts the same work the loop does');
    {
      const CRON = require('fs').readFileSync(
        path.join(ROOT, 'server/jobs/maturityCron.js'), 'utf8');
      const guards = CRON.match(/SELECT 1 FROM investments[\s\S]{0,200}?maturity_processed_at IS NULL/g) || [];
      ok('both guards are findable', guards.length === 2, `${guards.length} found`);
      ok('AND BOTH COUNT ONLY ACTIVE INVESTMENTS',
         guards.length === 2 && guards.every(g => /status = 'active'/.test(g)),
         'the loop processes status=\'active\' alone, so a guard that counts '
         + 'a cancelled investment is waiting for work that will never happen '
         + '\u2014 which is how the reported pool stayed open: '
         + guards.filter(g => !/status = 'active'/.test(g)).join(' // '));
    }

    console.log('\nand the close is recorded, not just applied');
    {
      const { rows: [p] } = await db.query(
        `SELECT maturity_summary FROM investment_pools WHERE id = $1`, [P('D')]);
      ok('a pool closed by the sweep still gets its maturity summary',
         p.maturity_summary != null,
         'the per-investment path stores it when IT closes the pool; one '
         + 'closed here would otherwise never have a summary at all');
    }

    await clean();
  } catch (e) {
    fail++;
    console.log(`  ✗ the cron could not be driven\n      ${e.stack || e.message}`);
  } finally {
    await db.end().catch(() => {});
    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
  }
})();
