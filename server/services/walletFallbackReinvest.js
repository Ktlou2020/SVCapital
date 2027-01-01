'use strict';
/* ═══════════════════════════════════════════════════════════════════
   Putting a wallet-fallback maturity back into a pool.

   This is NOT what the maturity engine does. The engine never touches the
   wallet: matured funds go straight into the new investment. Here the money
   has already been credited to the wallet, so it has to be debited back out
   — which is only possible while the investor still has it.

   One module, so the admin console button and the CLI script cannot move the
   same money on different rules. Everything money-bearing lives here: the
   plan, the per-investor transaction, the locks, and the idempotence.

   ── The properties that matter ───────────────────────────────────────
   · PLAN and APPLY are separate calls. Nothing writes without apply().
   · One transaction per investor. A failure takes one row down, not 57.
   · The balance is re-read FOR UPDATE inside that transaction, so a client
     who spends between the plan and the write is caught rather than driven
     negative.
   · The target pool is locked FOR UPDATE and its capacity re-checked.
   · Idempotent on transactions.reference 'REINV-FIX-<investment id>', which
     carries a UNIQUE index — running twice does not reinvest twice.
   · Fee-free, as the rollover would have been. The 1% is charged on a
     client's own investment, not on a correction of ours.
   ═══════════════════════════════════════════════════════════════════ */

const { SAME_PRODUCT, findExtraCredits, summariseExtraCredits,
        shapeExtraCredits, EXTRA_CREDIT_SQL } = require('./walletFallbackAudit');
const { investmentEndDate } = require('./investmentTerm');
const { recordTransaction, systemActor } = require('./ledger');

const r2 = n => Math.round((Number(n) || 0) * 100) / 100;

/* Everything both calls need to agree about: who is in, who is out, and why.
   apply() re-derives this rather than trusting a plan handed back to it — a
   plan is a snapshot, and the only state that may decide a write is the state
   inside the transaction that performs it. */
async function selectRows(db, { sourcePoolId, targetPoolId, includeSwitches = false,
                                only = [], exclude = [] }) {
  const onlySet    = new Set((only || []).filter(Boolean));
  const excludeSet = new Set((exclude || []).filter(Boolean));

  const { rows: [target] } = await db.query(
    `SELECT id, name, product_type, status, term_months, annual_rate,
            current_invested, max_investment, end_date, maturity_date
       FROM investment_pools WHERE id = $1`, [targetPoolId]);
  if (!target) throw new Error(`Target pool ${targetPoolId} not found.`);

  const { rows } = await db.query(`
    SELECT t.amount, t.sub_account_id,
           i.id AS investment_id, i.investor_id, i.product_type, i.pool_name AS src_name,
           COALESCE(NULLIF(TRIM(i.maturity_instruction), ''), '') AS instruction,
           inv.first_name, inv.last_name,
           inv.wallet_balance, sa.wallet_balance AS sub_balance,
           EXISTS (SELECT 1 FROM transactions d
                    WHERE d.reference = 'REINV-FIX-' || i.id) AS already_done
      FROM transactions t
      JOIN investments       i   ON i.id  = t.investment_id
      LEFT JOIN investors    inv ON inv.id = i.investor_id
      LEFT JOIN sub_accounts sa  ON sa.id  = t.sub_account_id
     WHERE t.reference LIKE 'MAT-FALLBACK-%'
       AND i.pool_id = $1
     ORDER BY t.amount DESC`, [sourcePoolId]);

  /* An --only naming nothing is a typo, not an empty result: it would
     otherwise correct nobody and report success. */
  for (const id of onlySet) {
    if (!rows.some(r => r.investment_id === id)) {
      throw new Error(`${id} has no wallet-fallback credit in ${sourcePoolId}.`);
    }
  }

  const chosen = [], skipped = [];
  for (const r of rows) {
    const amount  = r2(r.amount);
    const balance = r2(r.sub_account_id ? r.sub_balance : r.wallet_balance);
    const row = {
      investment_id: r.investment_id, investor_id: r.investor_id,
      sub_account_id: r.sub_account_id || null,
      who: `${r.first_name || ''} ${r.last_name || ''}`.trim() || r.investor_id,
      instruction: r.instruction, src_name: r.src_name,
      amount, balance, balance_after: r2(balance - amount),
    };
    if (r.already_done)                       { skipped.push({ ...row, why: 'already corrected' }); continue; }
    if (onlySet.size && !onlySet.has(r.investment_id))
                                              { skipped.push({ ...row, why: 'not in the selection' }); continue; }
    if (excludeSet.has(r.investment_id))      { skipped.push({ ...row, why: 'excluded by hand' }); continue; }
    if (!SAME_PRODUCT.has(r.instruction) && !includeSwitches)
                                              { skipped.push({ ...row, why: 'asked for a different product' }); continue; }
    if (balance + 0.005 < amount)             { skipped.push({ ...row, why: 'wallet no longer holds it' }); continue; }
    chosen.push(row);
  }

  const total = r2(chosen.reduce((a, c) => a + c.amount, 0));
  const overCapacity = target.max_investment != null &&
    Number(target.current_invested || 0) + total > Number(target.max_investment);

  /* status 'open' is not the same as still raising: a pool keeps that status
     until the cycler deploys it, so between its close date and that moment it
     reads open while being shut. Named, never silently allowed. */
  const closedToNew = target.status === 'open' && !!(target.end_date &&
    new Date(target.end_date).toISOString().slice(0, 10) <
    new Date(Date.now() + 2 * 3600 * 1000).toISOString().slice(0, 10));

  return { target, chosen, skipped, total, overCapacity, closedToNew };
}

async function planReinvest(db, opts) {
  const { target, chosen, skipped, total, overCapacity, closedToNew } = await selectRows(db, opts);
  return {
    target: {
      id: target.id, name: target.name, product_type: target.product_type,
      status: target.status, end_date: target.end_date,
      /* The day the new investments will mature, worked out by the same
         function apply() uses — so the operator reads the date before it is
         written, and a pool with no maturity date is visibly one. */
      maturity_date: target.maturity_date,
      matures_on: investmentEndDate(target, new Date(), target.term_months || 6),
      matures_with_pool: !!target.maturity_date,
      term_months: target.term_months, annual_rate: target.annual_rate,
      current_invested: target.current_invested, max_investment: target.max_investment,
    },
    warnings: [
      ...(target.status !== 'open'
        ? [`This pool is "${target.status}", not open — money added here joins a round that is already running.`] : []),
      ...(closedToNew
        ? [`This pool stopped raising on ${new Date(target.end_date).toISOString().slice(0, 10)}. Its status is still "open" only because the cycler has not deployed it yet.`] : []),
      ...(overCapacity
        ? [`This would take the pool past its maximum of ${target.max_investment}.`] : []),
      ...(!target.maturity_date
        ? [`This pool has no maturity date, so these investments would be dated today plus its term and may not mature with the rest of the pool. Set the pool's maturity date first.`] : []),
    ],
    blocked: overCapacity,
    count: chosen.length, total, chosen, skipped,
  };
}

/* Writes. One transaction per investor; a row that fails is reported and the
   rest continue, because 56 good corrections should not be lost to one. */
async function applyReinvest(pool, opts) {
  const plan = await planReinvest(pool, opts);
  if (plan.blocked) throw new Error(plan.warnings.find(w => /maximum/.test(w)) || 'Refused.');

  const applied = [], failed = [];
  for (const c of plan.chosen) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const { rows: [bal] } = c.sub_account_id
        ? await client.query('SELECT wallet_balance b FROM sub_accounts WHERE id=$1 FOR UPDATE', [c.sub_account_id])
        : await client.query('SELECT wallet_balance b FROM investors    WHERE id=$1 FOR UPDATE', [c.investor_id]);
      if (!bal || Number(bal.b) + 0.005 < c.amount) {
        await client.query('ROLLBACK');
        failed.push({ ...c, error: `balance moved to ${bal ? bal.b : 'unknown'}` });
        continue;
      }

      const { rows: [lock] } = await client.query(
        /* maturity_date is what investmentEndDate reads. It was missing
           from this list, so every correction was dated its own start plus
           the term — a day or more past the pool it had just joined, on a
           date no close-out lands on — while the comment below said
           otherwise. */
        'SELECT current_invested, max_investment, term_months, annual_rate, name, product_type, maturity_date FROM investment_pools WHERE id=$1 FOR UPDATE',
        [plan.target.id]);
      if (lock.max_investment != null &&
          Number(lock.current_invested || 0) + c.amount > Number(lock.max_investment)) {
        await client.query('ROLLBACK');
        failed.push({ ...c, error: 'target pool at capacity' });
        continue;
      }

      const term  = lock.term_months || 6;
      const start = new Date();
      /* The pool's own maturity date — see services/investmentTerm.js. */
      const endDay = investmentEndDate(lock, start, term);
      const newId = 'INV-RIFIX-' + Date.now() + '-' +
                    String(c.investor_id).replace(/[^A-Z0-9]/gi, '').slice(-6);
      const expct = r2(c.amount * (parseFloat(lock.annual_rate) || 0) * (term / 12));

      if (c.sub_account_id) {
        await client.query('UPDATE sub_accounts SET wallet_balance = wallet_balance - $1, updated_at = NOW() WHERE id = $2',
                           [c.amount, c.sub_account_id]);
      } else {
        await client.query('UPDATE investors SET wallet_balance = wallet_balance - $1, updated_at = NOW() WHERE id = $2',
                           [c.amount, c.investor_id]);
      }

      await client.query(
        `INSERT INTO investments
           (id, investor_id, sub_account_id, pool_id, pool_name, amount, status, start_date, end_date,
            annual_rate, term_months, expected_return, actual_return, product_type,
            maturity_instruction, is_reinvestment, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,'active',$7,$8,$9,$10,$11,0,$12,'reinvest',true,NOW(),NOW())`,
        [newId, c.investor_id, c.sub_account_id || null, plan.target.id, lock.name, c.amount,
         start.toISOString().slice(0, 10), endDay,
         lock.annual_rate, term, expct, lock.product_type]);

      /* Typed 'reinvestment', not 'investment', so it reads as what it is on
         the client's statement — _stmtLabel renders it "Reinvestment". Both
         sit in the statement's DEBIT list, so the running balance is
         unaffected by the choice and the wallet debit above is reflected
         either way.

         UNIQUE on reference — this is what makes a second run a no-op. */
      await recordTransaction(client, {
        investorId: c.investor_id, subAccountId: c.sub_account_id || null,
        type: 'reinvestment', amount: c.amount,
        reference: 'REINV-FIX-' + c.investment_id,
        description: `Reinvested into ${lock.name} — corrects the maturity of `
          + `${c.src_name || opts.sourcePoolId}, which was paid to the wallet `
          + `because no pool matched its product type`,
        investmentId: newId, poolId: plan.target.id,
      }, opts.actor || systemActor('walletFallbackReinvest'));

      await client.query(
        `UPDATE investment_pools
            SET current_invested = COALESCE(current_invested,0) + $1,
                raised_amount    = COALESCE(raised_amount,0) + $1,
                investor_count   = COALESCE(investor_count,0) + 1,
                updated_at = NOW()
          WHERE id = $2`, [c.amount, plan.target.id]);

      await client.query('COMMIT');
      applied.push({ ...c, new_investment_id: newId });
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      failed.push({ ...c, error: err.message });
    } finally {
      client.release();
    }
  }

  return {
    target: plan.target,
    applied, failed, skipped: plan.skipped,
    appliedCount: applied.length,
    appliedTotal: r2(applied.reduce((a, x) => a + x.amount, 0)),
    failedCount: failed.length,
  };
}

/* ═══════════════════════════════════════════════════════════════════════
   Moving a correction that was put into the wrong pool.

   On 1 January 2027 a cattle maturity of R3.6m, paid to 168 wallets, was put
   back — into the round that had opened that morning instead of the one that
   had closed the night before, which is the one it would have rolled into.
   The money had already left the wallets, so the correction above could not
   be run again, and the only other tool (Pools → Move Investments) changes
   the pool on the investment and nothing else: the maturity date, the rate,
   the term and both pools' totals stay as they were.

   · Nothing touches a wallet. The money is already invested; it is in the
     wrong place.
   · Only what the correction above made ('INV-RIFIX-…', with its
     'REINV-FIX-…' ledger row), still active, and with nothing else recorded
     against it. An investment that has since earned or paid anything is
     somebody's decision, not a bulk move.
   · The investment takes the new pool's maturity date, rate, term and
     product — by the same function the correction uses — and keeps the day
     it started.
   · The ledger row keeps its amount, date and reference. Its description
     names the pool, so that follows; the move itself is written in its notes.
   · Both pools' totals move by the same amount, under a lock on both.
   · One transaction per investment, as above. Running it twice moves
     nothing twice: the second run finds nothing left in the source pool.
   ═══════════════════════════════════════════════════════════════════════ */
const POOL_OVER = new Set(['matured', 'closed', 'cancelled']);
const ymd = v => (v == null ? null : (v instanceof Date ? v.toISOString() : String(v)).slice(0, 10));

async function selectMoves(db, { fromPoolId, toPoolId, only = [] }) {
  if (!fromPoolId || !toPoolId) throw new Error('Say which pool they are in and which pool they belong in.');
  if (String(fromPoolId) === String(toPoolId)) throw new Error('That is the pool they are already in.');
  const onlySet = new Set((only || []).filter(Boolean));

  const { rows: pools } = await db.query(
    `SELECT id, name, product_type, status, term_months, annual_rate,
            current_invested, max_investment, end_date, maturity_date
       FROM investment_pools WHERE id = ANY($1::text[])`, [[fromPoolId, toPoolId]]);
  const from = pools.find(p => p.id === fromPoolId);
  const to   = pools.find(p => p.id === toPoolId);
  if (!from) throw new Error(`Pool ${fromPoolId} not found.`);
  if (!to)   throw new Error(`Pool ${toPoolId} not found.`);

  const { rows } = await db.query(`
    SELECT i.id AS investment_id, i.investor_id, i.sub_account_id, i.amount, i.status,
           COALESCE(i.actual_return, 0) AS actual_return,
           TO_CHAR(i.start_date, 'YYYY-MM-DD') AS starts,
           TO_CHAR(i.end_date,   'YYYY-MM-DD') AS ends_now,
           i.annual_rate AS rate_now,
           t.id AS txn_id,
           inv.first_name, inv.last_name, sa.name AS sub_name,
           (SELECT COUNT(*)::int FROM transactions o
             WHERE o.investment_id = i.id AND o.id <> t.id) AS other_entries
      FROM investments i
      JOIN transactions t        ON t.investment_id = i.id AND t.reference LIKE 'REINV-FIX-%'
      LEFT JOIN investors    inv ON inv.id = i.investor_id
      LEFT JOIN sub_accounts sa  ON sa.id  = i.sub_account_id
     WHERE i.pool_id = $1 AND i.id LIKE 'INV-RIFIX-%'
     ORDER BY i.amount DESC, i.id`, [fromPoolId]);

  const term = to.term_months || 6;
  const chosen = [], skipped = [];
  for (const r of rows) {
    const who = `${r.first_name || ''} ${r.last_name || ''}`.trim() || r.investor_id;
    const base = { investment_id: r.investment_id, investor_id: r.investor_id, who,
                   sub_name: r.sub_name || null, amount: r2(r.amount) };
    if (onlySet.size && !onlySet.has(r.investment_id)) { skipped.push({ ...base, why: 'not in selection' }); continue; }
    if (r.status !== 'active')                         { skipped.push({ ...base, why: `no longer active (${r.status})` }); continue; }
    if (r.other_entries > 0 || Number(r.actual_return) !== 0) {
      skipped.push({ ...base, why: 'something has been recorded against it since' }); continue;
    }
    chosen.push({
      ...base, txn_id: r.txn_id, starts: r.starts,
      ends_now: r.ends_now,
      ends_after: investmentEndDate(to, r.starts || new Date(), term),
      rate_now: r.rate_now,
    });
  }
  const total = r2(chosen.reduce((a, c) => a + c.amount, 0));
  const overCapacity = to.max_investment != null &&
    Number(to.current_invested || 0) + total > Number(to.max_investment) + 0.005;
  return { from, to, chosen, skipped, total, overCapacity };
}

async function planMove(db, opts) {
  const { from, to, chosen, skipped, total, overCapacity } = await selectMoves(db, opts);
  const over = POOL_OVER.has(String(to.status || '').toLowerCase());
  const pct = v => `${(Math.round((parseFloat(v) || 0) * 10000) / 100)}%`;
  return {
    from: { id: from.id, name: from.name, status: from.status, product_type: from.product_type },
    target: {
      id: to.id, name: to.name, status: to.status, product_type: to.product_type,
      maturity_date: ymd(to.maturity_date),
      matures_with_pool: !!to.maturity_date,
      term_months: to.term_months, annual_rate: to.annual_rate,
      current_invested: to.current_invested, max_investment: to.max_investment,
    },
    warnings: [
      ...(over
        ? [`This pool is "${to.status}" — its round is over, and nothing can be moved into it.`] : []),
      ...(!over && to.status !== 'open'
        ? [`This pool is "${to.status}", not open — these join a round that is already running.`] : []),
      ...(overCapacity
        ? [`This would take the pool past its maximum of ${to.max_investment}.`] : []),
      ...(!to.maturity_date
        ? [`This pool has no maturity date, so each would be dated its own start plus the term and may not mature with the rest of the pool. Set the pool's maturity date first.`] : []),
      ...(String(from.product_type || '') !== String(to.product_type || '')
        ? [`These are leaving a "${from.product_type}" pool for a "${to.product_type}" one — a different product, not a different round.`] : []),
      ...((parseFloat(from.annual_rate) || 0) !== (parseFloat(to.annual_rate) || 0)
        ? [`The rate on each changes from ${pct(from.annual_rate)} to ${pct(to.annual_rate)}, the rate of the pool they are joining.`] : []),
    ],
    blocked: overCapacity || over,
    count: chosen.length, total, chosen, skipped,
  };
}

async function applyMove(pool, opts) {
  const plan = await planMove(pool, opts);
  /* The reason it is refused, not whichever warning happens to come first. */
  if (plan.blocked) {
    throw new Error(plan.warnings.filter(w => /round is over|past its maximum/.test(w)).join(' ') || 'Refused.');
  }
  const fromId = plan.from.id, toId = plan.target.id;
  const actor = opts.actor || systemActor('walletFallbackMove');
  const by = actor.email || actor.role || actor.kind;

  const moved = [], failed = [];
  for (const c of plan.chosen) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      /* Both pools, always in the same order, so two runs cannot each hold
         one and wait for the other. */
      const { rows: locked } = await client.query(
        `SELECT id, name, product_type, term_months, annual_rate, maturity_date,
                current_invested, max_investment
           FROM investment_pools WHERE id = ANY($1::text[]) ORDER BY id FOR UPDATE`, [[fromId, toId]]);
      const to = locked.find(p => p.id === toId), from = locked.find(p => p.id === fromId);
      const { rows: [inv] } = await client.query(
        `SELECT pool_id, status, amount, TO_CHAR(start_date, 'YYYY-MM-DD') AS starts
           FROM investments WHERE id = $1 FOR UPDATE`, [c.investment_id]);

      /* The plan is a snapshot. What decides the write is the row as it is
         now, inside the transaction that changes it. */
      if (!to || !from || !inv || inv.pool_id !== fromId || inv.status !== 'active') {
        await client.query('ROLLBACK');
        failed.push({ ...c, error: 'it is no longer in that pool, or no longer active' });
        continue;
      }
      const amount = r2(inv.amount);
      if (to.max_investment != null &&
          Number(to.current_invested || 0) + amount > Number(to.max_investment) + 0.005) {
        await client.query('ROLLBACK');
        failed.push({ ...c, error: 'target pool at capacity' });
        continue;
      }

      const term   = to.term_months || 6;
      const endDay = investmentEndDate(to, inv.starts || new Date(), term);
      const expct  = r2(amount * (parseFloat(to.annual_rate) || 0) * (term / 12));

      await client.query(
        `UPDATE investments
            SET pool_id = $2, pool_name = $3, product_type = $4,
                annual_rate = $5, term_months = $6, expected_return = $7,
                end_date = $8, updated_at = NOW()
          WHERE id = $1`,
        [c.investment_id, toId, to.name, to.product_type, to.annual_rate, term, expct, endDay]);

      /* The amount, the date and the reference are the record and do not
         change. The description names the pool, and a statement that says
         one pool over an investment in another is a question from a client. */
      await client.query(
        `UPDATE transactions
            SET pool_id = $2,
                description = REPLACE(description, 'Reinvested into ' || $3, 'Reinvested into ' || $4),
                notes = CONCAT_WS(E'\n', NULLIF(notes, ''), $5::text),
                updated_at = NOW()
          WHERE id = $1`,
        [c.txn_id, toId, from.name, to.name,
         `Moved from ${fromId} to ${toId} on ${new Date().toISOString().slice(0, 10)} by ${by}: put into the wrong pool when the maturity was corrected.`]);

      await client.query(
        `UPDATE investment_pools
            SET current_invested = GREATEST(COALESCE(current_invested,0) - $1, 0),
                raised_amount    = GREATEST(COALESCE(raised_amount,0) - $1, 0),
                investor_count   = GREATEST(COALESCE(investor_count,0) - 1, 0),
                updated_at = NOW()
          WHERE id = $2`, [amount, fromId]);
      await client.query(
        `UPDATE investment_pools
            SET current_invested = COALESCE(current_invested,0) + $1,
                raised_amount    = COALESCE(raised_amount,0) + $1,
                investor_count   = COALESCE(investor_count,0) + 1,
                updated_at = NOW()
          WHERE id = $2`, [amount, toId]);

      await client.query('COMMIT');
      moved.push({ ...c, amount, ends_after: endDay });
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      failed.push({ ...c, error: err.message });
    } finally {
      client.release();
    }
  }

  return {
    from: plan.from, target: plan.target,
    moved, failed, skipped: plan.skipped,
    movedCount: moved.length,
    movedTotal: r2(moved.reduce((a, x) => a + x.amount, 0)),
    failedCount: failed.length,
  };
}

/* ═══════════════════════════════════════════════════════════════════════
   Taking out a credit the ledger shows and no wallet received.

   What they are and how they came to be is beside findExtraCredits, in
   walletFallbackAudit. This removes them.

   · No wallet is touched, and none should be: none of these rows moved one.
     The wallet is right and the ledger is one row too long.
   · The row is DELETED, not marked reversed. A reversal says money came and
     was taken back, and a client reads it that way; nothing came. What was
     removed is returned whole, and the route writes it to the audit log, so
     the record of the mistake is staff's and not the client's.
   · All or nothing, in one transaction, under a lock on the rows. The count
     is re-read under that lock and must be the count the person confirmed.
   · Running it twice removes nothing twice: the second run finds none.
   ═══════════════════════════════════════════════════════════════════════ */
async function planExtraCredits(db) {
  const rows = await findExtraCredits(db);
  return { ...summariseExtraCredits(rows), rows };
}

async function removeExtraCredits(pool, { expectCount } = {}) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    /* The report's own question, asked again here with the rows held — the
       lock is added on this side because the report must stay a report. */
    const rows = shapeExtraCredits((await client.query(EXTRA_CREDIT_SQL + ' FOR UPDATE OF m')).rows);
    if (!rows.length) throw new Error('Nothing to remove.');
    if (expectCount != null && Number(expectCount) !== rows.length) {
      throw new Error(`There are ${rows.length} now, not ${expectCount}. Run the audit again.`);
    }
    const { rowCount } = await client.query(
      `DELETE FROM transactions
        WHERE id = ANY($1::text[])
          AND type = 'matured_funds' AND status = 'completed'
          AND reference LIKE 'MATF-FIX-%'`, [rows.map(r => r.id)]);
    if (rowCount !== rows.length) {
      throw new Error(`Expected to remove ${rows.length} and matched ${rowCount}; nothing was changed.`);
    }
    await client.query('COMMIT');
    return { ...summariseExtraCredits(rows), removed: rows };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

module.exports = { planReinvest, applyReinvest, planMove, applyMove, planExtraCredits, removeExtraCredits };
