/* ═══════════════════════════════════════════════════════════
   Manual Wallet Credit — /api/admin/manual-credit
   Requires role: admin | director
   ═══════════════════════════════════════════════════════════ */
'use strict';

const router  = require('express').Router();
const pool    = require('../db/pool');
const { requireAuth, requireRole } = require('../middleware/auth');
const { buildIncomeReference } = require('../services/incomeReference');
const { buildAccountStatement } = require('../services/accountStatement');
const audit   = require('../services/audit');
const aml     = require('../services/aml');

router.use(requireAuth, requireRole('admin', 'director'));

/* Cash-movement definition — single source in services/ledger.js */
const { cashMovementSQL, cashMovement: CASH_MOVEMENT, movesCash,
        recordTransaction, actorFromRequest } = require('../services/ledger');
const feeReversal = require('../services/feeReversal');

/* A SUB-ACCOUNT IS CREDITED THROUGH HERE TOO, not through a second path.

   Money can be put into a sub-account's wallet only by this endpoint, for
   the reason the AML note below gives: a manual credit is the one way
   large sums arrive without a gateway, and the rules, the ledger and the
   audit entry all hang off this handler. Crediting a sub-account by
   POSTing a deposit row to the tables API would credit the right wallet
   — that route knows the split — and skip every one of those.

   The parent is read OFF THE SUB-ACCOUNT, never taken from the body. The
   AML assessment is raised against the legal person behind the wallet, so
   letting the caller name that person separately would let a credit be
   assessed against the wrong one. An investorId that disagrees is an
   error rather than something to quietly correct: the two naming
   different people means the caller is working from something stale, and
   guessing which half is right is how money lands in the wrong wallet. */
router.post('/manual-credit', async (req, res) => {
  try {
    const { investorId, subAccountId, amount, notes } = req.body;
    const numAmount = parseFloat(amount);
    if (isNaN(numAmount) || numAmount <= 0) {
      return res.status(400).json({ error: 'A positive amount is required.' });
    }
    if (!investorId && !subAccountId) {
      return res.status(400).json({ error: 'investorId or subAccountId is required.' });
    }

    const reference = 'MC-' + require('crypto').randomUUID().replace(/-/g, '').slice(0, 12).toUpperCase();

    const client = await pool.connect();
    let investor, subAccount = null, amlInvestorId = investorId;
    try {
      await client.query('BEGIN');

      if (subAccountId) {
        const { rows: [sa] } = await client.query(
          `SELECT id, name, account_type, status, parent_investor_id
             FROM sub_accounts WHERE id = $1 FOR UPDATE`,
          [subAccountId]
        );
        if (!sa) {
          await client.query('ROLLBACK');
          return res.status(404).json({ error: 'Sub-account not found.' });
        }
        /* CLOSING A SUB-ACCOUNT SWEEPS ITS WALLET TO ZERO and settles what
           was in it. Crediting one afterwards puts money somewhere the
           client cannot reach and the close has already accounted for. */
        if (sa.status === 'closed') {
          await client.query('ROLLBACK');
          return res.status(409).json({
            error: `${sa.name} is closed. Closing a sub-account sweeps its wallet, `
                 + 'so a credit now would sit where nobody can use it. Credit the '
                 + 'parent wallet instead, or reopen the sub-account first.' });
        }
        if (investorId && investorId !== sa.parent_investor_id) {
          await client.query('ROLLBACK');
          return res.status(400).json({
            error: 'That sub-account belongs to a different investor. Reload the '
                 + 'page and try again.' });
        }
        subAccount = sa;
        amlInvestorId = sa.parent_investor_id;
      }

      const { rows: [inv] } = await client.query(
        'SELECT id, first_name, last_name, email FROM investors WHERE id = $1 FOR UPDATE',
        [amlInvestorId]
      );
      if (!inv) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'Investor not found.' });
      }
      investor = inv;

      await recordTransaction(client, {
        investorId: inv.id, subAccountId: subAccount ? subAccount.id : null,
        type: 'deposit', amount: numAmount, reference,
        description: subAccount
          ? `Manual wallet credit — ${subAccount.name}`
          : 'Manual wallet credit',
        notes: notes || null,
      }, actorFromRequest(req));

      /* The same split the tables API applies: a sub-account deposit
         credits the sub-account, everything else the investor. Never
         both — the parent's wallet and its sub-accounts' are separate
         pots, and crediting the pair would invent the amount twice. */
      if (subAccount) {
        await client.query(
          'UPDATE sub_accounts SET wallet_balance = wallet_balance + $1, updated_at = NOW() WHERE id = $2',
          [numAmount, subAccount.id]
        );
      } else {
        await client.query(
          'UPDATE investors SET wallet_balance = wallet_balance + $1, updated_at = NOW() WHERE id = $2',
          [numAmount, inv.id]
        );
      }

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }

    /* THE AML RULES NEVER SAW AN EFT. They were wired into the Paystack
       path only, and the largest deposits on this platform arrive by bank
       transfer and are credited here — so a R2m EFT met no rule at all
       while a R50k card payment raised a ticket.

       IT IS NOT HELD, and that is deliberate. A manual credit is a staff
       member crediting money they have already seen in our account: a human
       is in the loop by definition, and holding it would mean the same
       person releasing it a moment later, which is a control in name only.
       What was missing is the RECORD and the review, and that is what this
       raises. services/aml.js says the same where the rules live.

       Awaited, unlike the fire-and-forget call the card path used to make:
       a ticket that fails to be written is worth knowing about, and this
       response is not on a client's critical path. */
    /* AGAINST THE PARENT, FOR A SUB-ACCOUNT'S CREDIT TOO. A sub-account
       is a pot belonging to a legal person; the rules are about that
       person, and a client whose deposits are split across four
       sub-accounts must not thereby meet no rule at all. */
    const flag = await aml.checkDeposit(pool, investor.id, numAmount, reference)
      .catch(e => { console.error('[aml] manual credit assessment failed:', e.message); return null; });

    const who = subAccount
      ? `sub-account ${subAccount.name} (${subAccount.id}) of investor `
        + `${investor.first_name} ${investor.last_name} (${investor.id})`
      : `investor ${investor.first_name} ${investor.last_name} (${investor.id})`;
    setImmediate(() => audit.log({
      actorId:    req.user.id,
      actorEmail: req.user.email,
      action:     'wallet.manual_credit',
      /* The entity is the wallet that moved, so the sub-account's own
         history shows the credit rather than only the parent's. */
      entityType: subAccount ? 'sub_accounts' : 'investors',
      entityId:   subAccount ? subAccount.id : investor.id,
      description: `Manual wallet credit of R${numAmount} to ${who}. Ref: ${reference}. Notes: ${notes || 'none'}`
                 + (flag && flag.flagged ? ` AML FLAGGED: ${flag.reason}` : ''),
      ip:         req.ip,
    }).catch(() => {}));

    /* Said in the response, so the person who pressed the button knows a
       review has been raised rather than finding out from the ticket
       queue. */
    res.json({ success: true, reference,
               credited_to: subAccount ? 'sub_account' : 'investor',
               sub_account_id: subAccount ? subAccount.id : null,
               investor_id: investor.id,
               aml_flagged: !!(flag && flag.flagged),
               aml_reason: (flag && flag.reason) || null });
  } catch (err) {
    console.error('/admin/manual-credit error:', err.message);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

/* ─────────────────────────────────────────────────────────────
   POST /api/admin/anniversary-returns/run

   Distribute a pool's posted years now, rather than waiting for the daily
   job to come round at 06:10.

   Previews unless dry_run is explicitly false, like every other money control
   on this platform: the apply writes payouts into clients' wallets. The
   preview is not a second implementation of the sum — it is the same service
   call the apply makes, with the paying left out — so what it shows is what
   will happen.

   Scoped to one pool, because that is how a close-out is done: a year of a
   pool is declared and then distributed to the people in that pool. Leaving
   it unscoped would make "apply" a platform-wide money button.
   ───────────────────────────────────────────────────────────── */
/* ─── POST /api/admin/stokvel-attribute ──────────────────────────────
   Say whose money an amount in a stokvel actually was.

   Money reaches a group wallet by several paths that carry no owner — a
   manual credit, an EFT approval, a refund — and the share ledger shares
   those out pro-rata, which is right for interest and for a maturity and
   wrong when the money was one member's. This is how that is put right.

   It MOVES NO MONEY. The group holds exactly what it held before; what
   changes is whose share of it is whose, so the sum of the shares is
   unchanged and the ledger's invariant is untouched. That is also why it is
   safe to run twice by mistake in a way a credit would not be — the second
   run attributes a second amount, which is visible and reversible, rather
   than inventing cash.

   Staff only, audited, and deliberately NOT able to approve anything: it
   cannot move money out of the stokvel, so it is not a way round the
   mandate. ──────────────────────────────────────────────────────────── */
router.post('/stokvel-attribute', async (req, res) => {
  const { sub_account_id, investor_id, amount, reason } = req.body || {};
  if (!sub_account_id || !investor_id) {
    return res.status(400).json({ error: 'sub_account_id and investor_id are required.' });
  }
  const client = await pool.connect();
  try {
    const { rows: [sa] } = await client.query(
      `SELECT id, account_type FROM sub_accounts WHERE id = $1`, [sub_account_id]);
    if (!sa) return res.status(404).json({ error: 'No such account.' });
    if (sa.account_type !== 'stokvel') {
      return res.status(400).json({ error: 'Only a stokvel has shares to attribute.' });
    }

    await client.query('BEGIN');
    const shares = require('../services/stokvelShares');
    const out = await shares.attribute(client, {
      subAccountId: sub_account_id, investorId: investor_id,
      amount, reason,
      actor: [req.user?.firstName, req.user?.lastName].filter(Boolean).join(' ')
             || req.user?.email || 'staff',
    });
    if (out.error) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: out.error });
    }
    await client.query('COMMIT');

    await audit.log({
      actorId: req.user?.id, actorEmail: req.user?.email, actorRole: req.user?.role,
      action: 'stokvel.share_attributed',
      entityType: 'sub_accounts', entityId: String(sub_account_id),
      description: `Attributed R${Number(out.attributed).toFixed(2)} of ${sub_account_id} `
                 + `to ${investor_id}${reason ? ' — ' + String(reason).slice(0, 120) : ''}`,
    }).catch(() => {});

    return res.json({ data: out });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[admin] stokvel attribute failed:', err.message);
    return res.status(500).json({ error: 'Could not attribute that amount.' });
  } finally {
    client.release();
  }
});

router.post('/anniversary-returns/run', requireRole('director'), async (req, res) => {
  const { pool_id, year_index, dry_run } = req.body || {};
  const dryRun = String(dry_run) !== 'false';
  const year   = year_index == null || year_index === '' ? null : parseInt(year_index, 10);

  if (!pool_id) return res.status(400).json({ error: 'pool_id is required.' });
  if (year != null && (!Number.isInteger(year) || year < 1)) {
    return res.status(400).json({ error: 'year_index must be 1 or more, or left out for every year.' });
  }

  const annual = require('../services/anniversaryReturns');
  try {
    const all = await annual.due(pool, {});
    const mine = all.filter(x => x.poolId === pool_id && (year == null || x.yearIndex === year));
    const payable = mine.filter(x => x.state === 'payable');
    const plan = {
      pool_id, year_index: year,
      payable: payable.length,
      payable_amount: annual.round2(payable.reduce((a, x) => a + (x.wouldPay || 0), 0)),
      awaiting: mine.filter(x => x.state === 'awaiting-rate').length,
      already_paid: mine.filter(x => x.state === 'paid').length,
      rows: payable.slice(0, 200).map(x => ({
        investor_id: x.investorId, sub_account_id: x.subAccountId,
        year_index: x.yearIndex, due_on: x.dueOn,
        capital: x.amount, rate: x.rate, pays: x.wouldPay,
      })),
    };

    if (dryRun) return res.json({ ...plan, applied: false });

    let paid = 0, total = 0;
    const failures = [];
    const credited = [], failed = [];   // whole, for the email to the admins
    for (const item of payable) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const r = await annual.payOne(client, item, { actor: actorFromRequest(req) });
        await client.query('COMMIT');
        if (r.paid) {
          paid++; total = annual.round2(total + r.amount);
          credited.push({ item, amount: r.amount, reference: r.reference });
        }
      } catch (err) {
        /* One client's distribution failing must not take the rest of the
           pool with it — the next row is somebody else's money. */
        await client.query('ROLLBACK').catch(() => {});
        failures.push({ investor: item.investorId, year: item.yearIndex, error: err.message });
        failed.push({ item, error: err.message });
      } finally { client.release(); }
    }

    await audit.log({
      actorId: req.user?.id || null, actorEmail: req.user?.email || null, actorRole: req.user?.role || null,
      action: 'anniversary_returns_distributed',
      entityType: 'investment_pool', entityId: pool_id,
      description: `${paid} anniversary distribution(s) paid from "${pool_id}"` +
        (year ? ` for year ${year}` : '') + `, R${total.toFixed(2)} in all` +
        (failures.length ? `; ${failures.length} failed` : '') + '.',
      after: { paid, total, year_index: year, failures },
      ip: req.ip || null, platform: 'admin',
    });

    /* The other admins are told, as they are after the daily run — the
       director who pressed the button saw the total, and nobody else did.
       This run looked at one pool, so it does not speak for anniversaries
       that fell due elsewhere: the daily run reports those. */
    const who = [req.user?.firstName, req.user?.lastName].filter(Boolean).join(' ') || req.user?.email || 'a director';
    const notified = await require('../services/solarDistributionNotice').notifyAdmins(pool, {
      credited, failed, items: mine, ranBy: `${who}, from the admin console`, reportUnpaid: false,
    });

    res.json({ ...plan, applied: true, paid, total, failures,
               admins_notified: notified.sent });
  } catch (err) {
    console.error('[anniversary-returns/run]', err);
    res.status(500).json({ error: err.message });
  }
});

/* ─────────────────────────────────────────────────────────────
   GET /api/admin/anniversary-returns

   Every solar pool, every year of its term, and what that year is doing:
   the rate posted against it, how many anniversaries have fallen due, and
   what has been paid or is waiting.

   One source — services/anniversaryReturns — so the panel a director reads
   before posting a rate and the job that pays from it cannot disagree about
   what is owed.
   ───────────────────────────────────────────────────────────── */
router.get('/anniversary-returns', requireRole('director'), async (req, res) => {
  try {
    const annual = require('../services/anniversaryReturns');
    const asOf = req.query.as_of || new Date().toISOString().slice(0, 10);

    const { rows: pools } = await pool.query(`
      SELECT p.id, p.name, p.product_type, p.term_months, p.status,
             COUNT(i.id)::int                       AS investments,
             COALESCE(SUM(i.amount), 0)             AS capital
        FROM investment_pools p
        LEFT JOIN investments i
               ON i.pool_id = p.id AND COALESCE(i.status, '') IN ('active', 'matured')
       WHERE p.product_type ~* '^solar'
       GROUP BY p.id, p.name, p.product_type, p.term_months, p.status
       ORDER BY p.name`);

    const { rows: posted } = await pool.query(
      `SELECT pool_id, year_index, rate, note, posted_by, posted_at
         FROM pool_annual_returns ORDER BY pool_id, year_index`);
    const rateFor = (poolId, y) =>
      posted.find(r => r.pool_id === poolId && r.year_index === y) || null;

    /* The money, from the same query the job pays from. */
    const items = await annual.due(pool, { asOf });

    const out = pools.map(p => {
      const years = Math.max(Math.floor((parseInt(p.term_months, 10) || 0) / 12), 0);
      const rows = [];
      for (let y = 1; y <= years; y++) {
        const mine = items.filter(x => x.poolId === p.id && x.yearIndex === y);
        const r = rateFor(p.id, y);
        rows.push({
          year_index: y,
          rate: r ? Number(r.rate) : null,
          note: r ? r.note : null,
          posted_by: r ? r.posted_by : null,
          posted_at: r ? r.posted_at : null,
          due: mine.length,
          paid:     mine.filter(x => x.state === 'paid').length,
          payable:  mine.filter(x => x.state === 'payable').length,
          awaiting: mine.filter(x => x.state === 'awaiting-rate').length,
          paid_amount:    mine.filter(x => x.state === 'paid').reduce((a, x) => a + (x.paidAmount || 0), 0),
          payable_amount: mine.filter(x => x.state === 'payable').reduce((a, x) => a + (x.wouldPay || 0), 0),
          /* What a year WOULD pay on the capital that has reached it, at the
             rate being considered — filled in by the panel as it is typed,
             never stored. */
          capital_due: mine.reduce((a, x) => a + x.amount, 0),
        });
      }
      return { pool_id: p.id, name: p.name, product_type: p.product_type,
               term_months: p.term_months, years, status: p.status,
               investments: p.investments, capital: Number(p.capital), rows };
    });

    res.json({ as_of: asOf, pools: out,
               waiting: items.filter(x => x.state === 'awaiting-rate').length,
               payable: items.filter(x => x.state === 'payable').length,
               payable_amount: items.filter(x => x.state === 'payable')
                                    .reduce((a, x) => a + (x.wouldPay || 0), 0) });
  } catch (err) {
    console.error('[anniversary-returns]', err);
    res.status(500).json({ error: err.message });
  }
});

/* ─────────────────────────────────────────────────────────────
   POST /api/admin/pool-annual-return

   Post the achieved return for ONE YEAR of a pool's life.

   Solar distributes on each anniversary of an investment, so a seven-year
   pool is closed out seven times. investment_pools.actual_rate is one figure
   for the whole term and cannot say what year three earned.

   Nothing is paid from a rate that has not been posted — the daily
   distribution job refuses a year with no row here, the same way the maturity
   engine refuses to pay when no rate has been posted at all. So this is the
   act that releases money, and it is director-only and audited, with the
   previous value kept when a rate is corrected.
   ───────────────────────────────────────────────────────────── */
router.post('/pool-annual-return', requireRole('director'), async (req, res) => {
  const { pool_id, year_index, rate, note } = req.body || {};
  const year = parseInt(year_index, 10);
  const r    = parseFloat(rate);

  if (!pool_id) return res.status(400).json({ error: 'pool_id is required.' });
  if (!Number.isInteger(year) || year < 1) {
    return res.status(400).json({ error: 'year_index must be 1 or more — year 1 is the first anniversary.' });
  }
  if (!Number.isFinite(r) || r < 0) {
    return res.status(400).json({ error: 'A rate of 0 or more is required, as a fraction: 0.085 for 8.5%.' });
  }
  /* A rate is a fraction here, as everywhere else on the platform. 8.5 would
     pay eight and a half TIMES the capital, which is worth refusing rather
     than auditing after the fact. */
  if (r > 1) {
    return res.status(400).json({
      error: `A rate of ${r} would pay ${r} times the capital. Rates are fractions — 0.085 for 8.5%.`,
    });
  }

  try {
    const { rows: [pl] } = await pool.query(
      'SELECT id, name, product_type, term_months FROM investment_pools WHERE id = $1', [pool_id]);
    if (!pl) return res.status(404).json({ error: 'Pool not found.' });

    const years = Math.floor((parseInt(pl.term_months, 10) || 0) / 12);
    if (years > 0 && year > years) {
      return res.status(400).json({
        error: `This pool runs ${pl.term_months} months, so it has ${years} anniversary year(s). ` +
               `Year ${year} is past the end of its term.`,
      });
    }

    const { rows: [before] } = await pool.query(
      'SELECT rate, note FROM pool_annual_returns WHERE pool_id = $1 AND year_index = $2',
      [pool_id, year]);

    await pool.query(
      `INSERT INTO pool_annual_returns (pool_id, year_index, rate, note, posted_by, posted_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,NOW(),NOW())
       ON CONFLICT (pool_id, year_index)
       DO UPDATE SET rate = EXCLUDED.rate, note = EXCLUDED.note,
                     posted_by = EXCLUDED.posted_by, updated_at = NOW()`,
      [pool_id, year, r, note || null, req.user?.email || null]);

    await audit.log({
      actorId: req.user?.id || null, actorEmail: req.user?.email || null, actorRole: req.user?.role || null,
      action: before ? 'pool_annual_return_corrected' : 'pool_annual_return_posted',
      entityType: 'investment_pool', entityId: pool_id,
      description: `Year ${year} return for "${pl.name}" posted at ${(r * 100).toFixed(2)}%` +
        (before ? ` — corrected from ${(Number(before.rate) * 100).toFixed(2)}%` : '') +
        (note ? `. ${note}` : ''),
      before: before ? { rate: Number(before.rate), note: before.note } : null,
      after:  { rate: r, note: note || null, year_index: year },
      ip: req.ip || null, platform: 'admin',
    });

    res.json({ ok: true, pool_id, year_index: year, rate: r, corrected: !!before });
  } catch (err) {
    console.error('[pool-annual-return]', err);
    res.status(500).json({ error: err.message });
  }
});

/* ─────────────────────────────────────────────────────────────
   POST /api/admin/eft-approve

   Approve an EFT proof-of-payment ticket and credit the wallet.

   The console used to do this in three calls: look up the pending
   transaction, PATCH it to completed, then resolve the ticket. A failure
   between the second and third left the wallet credited and the ticket open,
   with the investor told nothing.

   The amount came from a regex over the ticket SUBJECT — a display string.
   That is wrong twice over. It is fragile: "R505,50" has its comma stripped
   and becomes R50 550, a hundredfold over-credit, because South African
   formatting uses the comma as a decimal separator. And it is the wrong
   number anyway — it is what the client typed, not what arrived in the bank.
   A client who paid R505 and typed R500 was credited R500 and the R5 went
   nowhere.

   So: the amount is taken from the pending transaction row, a NUMERIC column,
   and the admin confirms or corrects it against the proof of payment before
   anything is credited. Any correction requires a reason and is recorded.
   ───────────────────────────────────────────────────────────────── */
router.post('/eft-approve', async (req, res) => {
  const { ticket_id, amount, reason } = req.body || {};

  const approved = parseFloat(amount);
  if (!ticket_id) return res.status(400).json({ error: 'ticket_id is required.' });
  if (!Number.isFinite(approved) || approved <= 0) {
    return res.status(400).json({ error: 'A positive amount is required.' });
  }
  // Two decimals of rand. Anything finer is a typo, not a payment.
  if (Math.round(approved * 100) !== Number((approved * 100).toFixed(0))) {
    return res.status(400).json({ error: 'Amount may not have more than two decimal places.' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const { rows: [ticket] } = await client.query(
      'SELECT * FROM support_tickets WHERE id = $1 FOR UPDATE', [ticket_id]);
    if (!ticket) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Ticket not found.' });
    }
    if (ticket.category !== 'payment_proof') {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'This ticket is not an EFT proof of payment.' });
    }
    if (!ticket.investor_id) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Ticket has no investor attached.' });
    }

    // The portal pre-creates a pending deposit when the investor submits proof.
    // Its amount column is the declared figure — a number, not a parsed string.
    const refMatch = String(ticket.subject || '').match(/EFT-[\w]+/);
    const reference = refMatch ? refMatch[0] : ticket.id;

    const { rows: [pending] } = await client.query(
      `SELECT * FROM transactions
        WHERE investor_id = $1 AND reference = $2 AND type = 'deposit'
        ORDER BY created_at DESC LIMIT 1
          FOR UPDATE`,
      [ticket.investor_id, reference]);

    const declared = pending ? parseFloat(pending.amount) : null;
    const adjusted = declared !== null && Math.abs(declared - approved) >= 0.005;

    /* A correction has to be explained. Without that the audit row records a
       number changing and nothing about why, which is not a trail. */
    if (adjusted && !String(reason || '').trim()) {
      await client.query('ROLLBACK');
      return res.status(400).json({
        error: `The amount differs from the R${declared.toFixed(2)} the investor declared. A reason is required to change it.`,
        code: 'REASON_REQUIRED', declared,
      });
    }

    const note = `EFT wallet top-up approved by admin. Ref: ${reference}` +
      (adjusted ? ` · Amount corrected from R${declared.toFixed(2)} to R${approved.toFixed(2)} — ${String(reason).trim()}` : '');

    let credited = false;
    if (pending) {
      /* `status <> 'completed'` is what stops a double credit: a retry, a
         double-click or a replayed request updates nothing and credits
         nothing.

         COALESCE, because `status <> 'completed'` is NULL — not true — for a
         NULL status, so a row with no status at all matched nothing here and
         was skipped in silence, which is one of the two ways a deposit came to
         read COMPLETED with no money behind it. */
      const { rows: [done] } = await client.query(
        `UPDATE transactions
            SET status = 'completed', amount = $1, description = $2, updated_at = NOW()
          WHERE id = $3 AND COALESCE(status, '') <> 'completed'
        RETURNING *`,
        [approved, note, pending.id]);
      credited = !!done;

      /* The other way. The row was ALREADY completed, so the guard correctly
         refused to move a balance — something else is assumed to have moved
         it. This used to carry on regardless: it resolved the ticket, told the
         investor "approved and credited to your wallet", and returned ok with
         credited:false buried in the payload where no screen read it. If
         nothing ever did credit it, the client has been told about money that
         does not exist.

         So it stops here instead. The ticket stays open, nothing is written,
         and the message says what to check and what to do — a manual credit,
         which is the only safe way to add money to a deposit that is already
         marked completed, because approving it again will skip the credit
         again for exactly this reason. */
      if (!credited) {
        await client.query('ROLLBACK');
        return res.status(409).json({
          /* Kept to one sentence and an instruction: it surfaces in a toast in
             the console, under the heading "Approval failed — nothing was
             credited", which is the part that matters. */
          error: `Already completed — approving moves no money. If R${approved.toFixed(2)} ` +
                 `never reached the wallet, add it with Manual Credit (ref ${reference}); ` +
                 `if it did, resolve the ticket without approving.`,
          code: 'ALREADY_COMPLETED',
          reference, declared, transaction_id: pending.id,
        });
      }
    } else {
      await recordTransaction(client, {
        investorId: ticket.investor_id, subAccountId: ticket.sub_account_id || null,
        type: 'deposit', amount: approved, reference, description: note,
      }, actorFromRequest(req));
      credited = true;
    }

    if (credited) {
      // Same split the tables API applies: a sub-account deposit credits the
      // sub-account, everything else the investor.
      if (pending && pending.sub_account_id) {
        await client.query(
          'UPDATE sub_accounts SET wallet_balance = wallet_balance + $1 WHERE id = $2',
          [approved, pending.sub_account_id]);
      } else if (!pending && ticket.sub_account_id) {
        await client.query(
          'UPDATE sub_accounts SET wallet_balance = wallet_balance + $1 WHERE id = $2',
          [approved, ticket.sub_account_id]);
      } else {
        await client.query(
          'UPDATE investors SET wallet_balance = wallet_balance + $1, updated_at = NOW() WHERE id = $2',
          [approved, ticket.investor_id]);
      }
    }

    await client.query(
      `UPDATE support_tickets
          SET status = 'resolved', responded_at = NOW(), updated_at = NOW(),
              admin_response = $2
        WHERE id = $1`,
      [ticket_id,
       `Your EFT deposit of R${approved.toFixed(2)} has been approved and credited to your wallet.` +
       (adjusted ? ` The amount was corrected from the R${declared.toFixed(2)} submitted to match your proof of payment.` : '')]);

    await client.query('COMMIT');

    /* Written after the commit deliberately: an audit row must record what
       actually happened, and a failure to write it must not undo a credit the
       investor can already see. audit.log never throws. */
    await audit.log({
      actorId: req.user?.id || null,
      actorEmail: req.user?.email || null,
      actorRole: req.user?.role || null,
      action: adjusted ? 'eft_deposit_approved_amount_corrected' : 'eft_deposit_approved',
      entityType: 'support_ticket',
      entityId: ticket_id,
      description: adjusted
        ? `EFT approved for ${ticket.investor_id} at R${approved.toFixed(2)} — corrected from the R${declared.toFixed(2)} declared. Reason: ${String(reason).trim()}`
        : `EFT approved for ${ticket.investor_id} at R${approved.toFixed(2)} as declared.`,
      before: { declared_amount: declared, reference, ticket_status: ticket.status },
      after:  { approved_amount: approved, adjusted, reason: adjusted ? String(reason).trim() : null, credited },
      ip: req.ip || null,
      platform: 'admin',
    });

    return res.json({ ok: true, credited, declared, approved, adjusted, reference });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[eft-approve]', err);
    return res.status(500).json({ error: 'Approval failed — nothing was credited. ' + err.message });
  } finally {
    client.release();
  }
});

/* ─── POST /api/admin/eft-decline ──────────────────────────────────────

   Decline an EFT proof-of-payment ticket, and close the deposit it belongs to.

   The console declined the TICKET and nothing else. The portal pre-creates a
   pending deposit row when the investor submits proof, so declining left that
   row at 'pending' forever: the client was told their proof was rejected and
   then went on seeing the deposit as Pending in their transaction list, with
   no way to tell the two apart from a payment that was still being checked.

   It is one server call for the same reason approval is. Doing it as a ticket
   update plus a transaction PATCH from the browser is exactly the split that
   left the wallet credited and the ticket open on the approve path — the note
   above that route says so. Both writes commit together or neither does.

   'rejected' rather than 'failed': the transactions API accepts both, but
   'failed' reads to a client as a payment that broke on the way, and this one
   did not — a person declined it. 'rejected' is also the word already used for
   a declined KYC document, bank account and withdrawal.

   No money moves. The deposit was never credited, and the balance hooks in
   tables.js fire on 'completed' for deposits and on 'rejected' only for
   withdrawals, so nothing here can touch a wallet.
   ───────────────────────────────────────────────────────────────── */
router.post('/eft-decline', async (req, res) => {
  const { ticket_id, response } = req.body || {};
  if (!ticket_id) return res.status(400).json({ error: 'ticket_id is required.' });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const { rows: [ticket] } = await client.query(
      'SELECT * FROM support_tickets WHERE id = $1 FOR UPDATE', [ticket_id]);
    if (!ticket) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Ticket not found.' });
    }
    if (ticket.category !== 'payment_proof') {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'This ticket is not an EFT proof of payment.' });
    }

    const refMatch = String(ticket.subject || '').match(/EFT-[\w]+/);
    const reference = refMatch ? refMatch[0] : ticket.id;

    const { rows: [pending] } = await client.query(
      `SELECT * FROM transactions
        WHERE investor_id = $1 AND reference = $2 AND type = 'deposit'
        ORDER BY created_at DESC LIMIT 1
          FOR UPDATE`,
      [ticket.investor_id, reference]);

    const adminResponse = String(response || '').trim() ||
      'Your EFT proof of payment was declined. Please resubmit with a clear, complete proof of payment.';

    /* The WHERE is the guard, twice over: a deposit already completed must not
       be reversed by declining the ticket after the fact, and one already
       rejected must not be annotated again. Without the second half a repeated
       decline appended the same sentence to the description each time — caught
       by the idempotency case in check-eft-decline. */
    let closed = false, alreadyCompleted = false;
    if (pending) {
      if (pending.status === 'completed') {
        alreadyCompleted = true;
      } else {
        const note = `EFT deposit declined by admin. Ref: ${reference}` +
          (response ? ` — ${String(response).trim()}` : '');
        const { rows: [done] } = await client.query(
          `UPDATE transactions
              SET status = 'rejected',
                  description = CASE WHEN COALESCE(description, '') = '' THEN $2
                                     ELSE description || ' | ' || $2 END,
                  updated_at = NOW()
            WHERE id = $1 AND status NOT IN ('completed', 'rejected', 'cancelled')
          RETURNING *`,
          [pending.id, note]);
        closed = !!done;
      }
    }

    await client.query(
      `UPDATE support_tickets
          SET status = 'resolved', responded_at = NOW(), updated_at = NOW(),
              admin_response = $2
        WHERE id = $1`,
      [ticket_id, adminResponse]);

    await client.query('COMMIT');

    /* After the commit, like the approve path: an audit row records what
       happened and must not be able to undo it. audit.log never throws. */
    await audit.log({
      actorId: req.user?.id || null,
      actorEmail: req.user?.email || null,
      actorRole: req.user?.role || null,
      action: 'eft_deposit_declined',
      entityType: 'support_ticket',
      entityId: ticket_id,
      description: `EFT declined for ${ticket.investor_id}. Ref: ${reference}. ` +
        (closed ? 'The pending deposit was marked rejected.'
                : alreadyCompleted ? 'The deposit was ALREADY COMPLETED and was left alone.'
                : 'No pending deposit was found for this reference.'),
      before: { ticket_status: ticket.status, deposit_status: pending ? pending.status : null },
      after:  { ticket_status: 'resolved', deposit_status: closed ? 'rejected' : (pending ? pending.status : null) },
      ip: req.ip || null,
      platform: 'admin',
    });

    return res.json({ ok: true, closed, alreadyCompleted, reference,
                      deposit_id: pending ? pending.id : null });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[eft-decline]', err);
    return res.status(500).json({ error: 'Decline failed — nothing was changed. ' + err.message });
  } finally {
    client.release();
  }
});

/* ─── GET  /api/admin/stranded-eft-deposits ────────────────────────────
   ─── POST /api/admin/stranded-eft-deposits/close ──────────────────────

   The rows the old decline left behind: a payment-proof ticket that was
   resolved while its deposit stayed at 'pending', so the client is still
   looking at Pending for money they were told is not coming.

   GET reports and never writes — it runs inside a READ ONLY transaction so a
   later edit to the service cannot write through this route either.

   POST closes the DECLINED group. It does NOT accept a list of ids: the ids
   are re-derived server-side from the same query, because the guarantee that
   an APPROVED row is never written has to hold where the write happens, not
   where the page renders. A stale console cannot talk this route into closing
   a deposit whose ticket says it was approved.

   Admin/director only, via the router-level guard at the top of this file.
   ───────────────────────────────────────────────────────────────── */
router.get('/stranded-eft-deposits', async (req, res) => {
  const client = await pool.connect();
  try {
    const { findStrandedEftDeposits } = require('../services/strandedEftDeposits');
    await client.query(`SET statement_timeout = '60s'`);
    await client.query('BEGIN');
    await client.query('SET TRANSACTION READ ONLY');
    const report = await findStrandedEftDeposits(client);
    await client.query('ROLLBACK');
    return res.json(report);
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[stranded-eft-deposits]', err);
    return res.status(500).json({ error: 'Report failed: ' + err.message });
  } finally {
    client.release();
  }
});

router.post('/stranded-eft-deposits/close', async (req, res) => {
  const client = await pool.connect();
  try {
    const { closeDeclinedEftDeposits } = require('../services/strandedEftDeposits');
    await client.query(`SET statement_timeout = '60s'`);
    await client.query('BEGIN');
    const { closed, report } = await closeDeclinedEftDeposits(client);
    await client.query('COMMIT');

    /* After the commit: an audit row records what happened and must not be able
       to undo it. audit.log never throws. */
    await audit.log({
      actorId: req.user?.id || null,
      actorEmail: req.user?.email || null,
      actorRole: req.user?.role || null,
      action: 'stranded_eft_deposits_closed',
      entityType: 'transactions',
      entityId: null,
      description: `Closed ${closed} deposit(s) left pending by a declined EFT ticket. ` +
        `${report.totals.approved.n} approved-but-uncredited and ${report.totals.unclear.n} unclear were left alone.`,
      before: { declined: report.totals.declined, approved: report.totals.approved, unclear: report.totals.unclear },
      after:  { closed },
      ip: req.ip || null,
      platform: 'admin',
    });

    return res.json({ ok: true, closed,
                      leftAlone: { approved: report.totals.approved.n, unclear: report.totals.unclear.n } });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[stranded-eft-deposits/close]', err);
    return res.status(500).json({ error: 'Close failed — nothing was changed. ' + err.message });
  } finally {
    client.release();
  }
});

/* ─── POST /api/admin/stranded-eft-deposits/cancel-superseded ──────────

   Cancel the stranded deposits whose money went in by another route: someone
   credited the wallet by hand and left the original pending row behind.

   Separate from /close because the two say different things to a client.
   /close marks a deposit REJECTED — the payment was refused. This marks it
   CANCELLED — the payment arrived, under another reference, and this row is a
   duplicate. Saying "rejected" about money sitting in someone's wallet would be
   worse than leaving it pending.

   It does not accept ids, for the same reason /close does not: the rows are
   re-derived server-side from the evidence, so a stale page cannot name a
   deposit with no matching credit and have it cancelled.
   ───────────────────────────────────────────────────────────────── */
router.post('/stranded-eft-deposits/cancel-superseded', async (req, res) => {
  const client = await pool.connect();
  try {
    const { cancelSupersededEftDeposits } = require('../services/strandedEftDeposits');
    await client.query(`SET statement_timeout = '60s'`);
    await client.query('BEGIN');
    const { cancelled, report } = await cancelSupersededEftDeposits(client);
    await client.query('COMMIT');

    await audit.log({
      actorId: req.user?.id || null,
      actorEmail: req.user?.email || null,
      actorRole: req.user?.role || null,
      action: 'stranded_eft_deposits_superseded',
      entityType: 'transactions',
      entityId: null,
      description: `Cancelled ${cancelled} duplicate EFT deposit(s) whose wallet credit had already ` +
        `been applied by hand. No wallet was touched.`,
      before: { candidates: report.creditedTotals },
      after:  { cancelled },
      ip: req.ip || null,
      platform: 'admin',
    });

    return res.json({ ok: true, cancelled });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[stranded-eft-deposits/cancel-superseded]', err);
    return res.status(500).json({ error: 'Cancel failed — nothing was changed. ' + err.message });
  } finally {
    client.release();
  }
});

/* ─── GET /api/admin/maturity-preflight ───────────────────────────────
   What the maturity engine will do on its next run, while there is still
   time to change it. Read-only: every statement inside is a SELECT, and the
   route writes nothing and audits nothing because nothing happens.

   Admin/director only, via the router-level guard at the top of this file.
   ──────────────────────────────────────────────────────────────────── */
router.get('/maturity-preflight', async (req, res) => {
  try {
    const { runMaturityPreflight } = require('../services/maturityPreflight');
    const report = await runMaturityPreflight(pool, { horizonDays: req.query.days });
    return res.json(report);
  } catch (err) {
    console.error('[maturity-preflight]', err);
    return res.status(500).json({ error: 'Pre-flight failed: ' + err.message });
  }
});

/* ─── GET /api/admin/maturity-wallet-fallbacks ────────────────────────
   Maturities that were credited to a wallet because no pool matched the
   investment's product_type. Says who, how much, under which instruction,
   and — the part that cannot be read off a maturity report — whether the
   wallet still holds the money.

   Read-only: the service it calls issues SELECTs and nothing else, so the
   route writes nothing and audits nothing because nothing happens.

   Admin/director only, via the router-level guard at the top of this file.
   ──────────────────────────────────────────────────────────────────── */
router.get('/maturity-wallet-fallbacks', async (req, res) => {
  try {
    const { runWalletFallbackAudit } = require('../services/walletFallbackAudit');
    const report = await runWalletFallbackAudit(pool, {
      since:  req.query.since,
      poolId: req.query.pool_id,
    });
    return res.json(report);
  } catch (err) {
    console.error('[maturity-wallet-fallbacks]', err);
    return res.status(500).json({ error: 'Audit failed: ' + err.message });
  }
});

/* ─── POST /api/admin/maturity-wallet-fallbacks/plan ──────────────────
   What putting this money back would do. Writes nothing: it exists so the
   operator reads the consequence before the consequence happens.
   ──────────────────────────────────────────────────────────────────── */
router.post('/maturity-wallet-fallbacks/plan', async (req, res) => {
  try {
    const { planReinvest } = require('../services/walletFallbackReinvest');
    const plan = await planReinvest(pool, {
      sourcePoolId:   req.body.source_pool_id,
      targetPoolId:   req.body.target_pool_id,
      includeSwitches: !!req.body.include_switches,
      only:    Array.isArray(req.body.only)    ? req.body.only    : [],
      exclude: Array.isArray(req.body.exclude) ? req.body.exclude : [],
    });
    return res.json(plan);
  } catch (err) {
    console.error('[wallet-fallback-plan]', err.message);
    return res.status(400).json({ error: err.message });
  }
});

/* ─── POST /api/admin/maturity-wallet-fallbacks/apply ─────────────────
   Moves money: debits each wallet and creates the investment it should have
   had. Two things gate it beyond the admin guard on this router.

   FIRST, `confirm` must be the exact phrase the plan asked for, which names
   the count and the target. A mis-click cannot produce it, and a stale tab
   cannot either — if the plan changed under the operator, the phrase they
   were given no longer matches the one required now.

   SECOND, the plan is RE-DERIVED here from the same arguments rather than
   taken from the request. A client that posted its own list of investments
   and amounts would be telling the server which money to move.
   ──────────────────────────────────────────────────────────────────── */
router.post('/maturity-wallet-fallbacks/apply', async (req, res) => {
  try {
    const { planReinvest, applyReinvest } = require('../services/walletFallbackReinvest');
    const opts = {
      sourcePoolId:   req.body.source_pool_id,
      targetPoolId:   req.body.target_pool_id,
      includeSwitches: !!req.body.include_switches,
      only:    Array.isArray(req.body.only)    ? req.body.only    : [],
      exclude: Array.isArray(req.body.exclude) ? req.body.exclude : [],
    };

    const plan = await planReinvest(pool, opts);
    if (!plan.count) return res.status(400).json({ error: 'Nothing to reinvest.' });
    if (plan.blocked) return res.status(400).json({ error: plan.warnings.join(' ') });

    const want = `REINVEST ${plan.count} INTO ${plan.target.id}`;
    if (String(req.body.confirm || '').trim() !== want) {
      return res.status(400).json({
        error: 'Confirmation does not match what this plan would do.',
        expected: want,
      });
    }

    /* Named: this reinvestment corrects a maturity, and a correction a
       director ran must not read afterwards as something the system
       decided on its own. */
    const result = await applyReinvest(pool, { ...opts, actor: actorFromRequest(req) });

    /* After the writes, like every other money path here: an audit row
       records what happened and must not be able to undo it. */
    await audit.log({
      actorId: req.user?.id || null,
      actorEmail: req.user?.email || null,
      actorRole: req.user?.role || null,
      action: 'maturity_wallet_fallback_reinvested',
      entityType: 'investment_pool',
      entityId: result.target.id,
      description: `Reinvested ${result.appliedCount} wallet-fallback maturity(ies), ` +
                   `R${result.appliedTotal.toFixed(2)}, from ${opts.sourcePoolId} into ${result.target.id}` +
                   (result.failedCount ? ` — ${result.failedCount} failed` : ''),
      before: { source_pool_id: opts.sourcePoolId, planned: plan.count, planned_total: plan.total },
      after: {
        applied: result.appliedCount, applied_total: result.appliedTotal,
        failed: result.failedCount,
        investments: result.applied.map(a => ({
          from: a.investment_id, to: a.new_investment_id,
          investor_id: a.investor_id, amount: a.amount,
        })),
      },
      ip: req.ip || null,
      platform: 'admin',
    });

    return res.json(result);
  } catch (err) {
    console.error('[wallet-fallback-apply]', err.message);
    return res.status(400).json({ error: err.message });
  }
});

/* ─── POST /api/admin/maturity-wallet-fallbacks/move/plan ─────────────
   What moving corrections from the pool they were put into to the pool they
   belong in would do. Writes nothing.
   ───────────────────────────────────────────────────────────────────── */
router.post('/maturity-wallet-fallbacks/move/plan', async (req, res) => {
  try {
    const { planMove } = require('../services/walletFallbackReinvest');
    const plan = await planMove(pool, {
      fromPoolId: req.body.from_pool_id,
      toPoolId:   req.body.to_pool_id,
      only: Array.isArray(req.body.only) ? req.body.only : [],
    });
    return res.json(plan);
  } catch (err) {
    console.error('[wallet-fallback-move-plan]', err.message);
    return res.status(400).json({ error: err.message });
  }
});

/* ─── POST /api/admin/maturity-wallet-fallbacks/move/apply ────────────
   Changes which pool holds R-millions of client money, so it is gated as
   the correction itself is: the phrase names the count and the target, and
   the plan is re-derived here rather than taken from the request.
   ───────────────────────────────────────────────────────────────────── */
router.post('/maturity-wallet-fallbacks/move/apply', async (req, res) => {
  try {
    const { planMove, applyMove } = require('../services/walletFallbackReinvest');
    const opts = {
      fromPoolId: req.body.from_pool_id,
      toPoolId:   req.body.to_pool_id,
      only: Array.isArray(req.body.only) ? req.body.only : [],
    };

    const plan = await planMove(pool, opts);
    if (!plan.count) return res.status(400).json({ error: 'Nothing to move.' });
    if (plan.blocked) return res.status(400).json({ error: plan.warnings.join(' ') });

    const want = `MOVE ${plan.count} INTO ${plan.target.id}`;
    if (String(req.body.confirm || '').trim() !== want) {
      return res.status(400).json({
        error: 'Confirmation does not match what this plan would do.',
        expected: want,
      });
    }

    const result = await applyMove(pool, { ...opts, actor: actorFromRequest(req) });

    await audit.log({
      actorId: req.user?.id || null,
      actorEmail: req.user?.email || null,
      actorRole: req.user?.role || null,
      action: 'maturity_wallet_fallback_moved',
      entityType: 'investment_pool',
      entityId: result.target.id,
      description: `Moved ${result.movedCount} corrected maturity(ies), ` +
                   `R${result.movedTotal.toFixed(2)}, from ${result.from.id} into ${result.target.id}` +
                   (result.failedCount ? ` — ${result.failedCount} failed` : ''),
      before: { from_pool_id: result.from.id, planned: plan.count, planned_total: plan.total,
                investments: result.moved.map(m => ({ id: m.investment_id, end_date: m.ends_now, annual_rate: m.rate_now })) },
      after: {
        to_pool_id: result.target.id, moved: result.movedCount, moved_total: result.movedTotal,
        failed: result.failedCount,
        investments: result.moved.map(m => ({
          id: m.investment_id, investor_id: m.investor_id, amount: m.amount, end_date: m.ends_after,
        })),
      },
      ip: req.ip || null,
      platform: 'admin',
    });

    return res.json(result);
  } catch (err) {
    console.error('[wallet-fallback-move-apply]', err.message);
    return res.status(400).json({ error: err.message });
  }
});

/* ─── GET /api/admin/pool-maturity-report?pool_id=X ───────────────────
   One maturing pool: every investment in it, the maturity instruction each
   client gave, and where that instruction sends the money — including the
   named destination pool for a switch.

   The pre-flight above answers "is tonight safe to run" across the whole
   platform. This answers "where does THIS pool's money go", per client, in a
   form that can be printed or exported and handed to someone.

   Read-only. Admin/director only, via the router-level guard at the top.
   ──────────────────────────────────────────────────────────────────── */
/* ─── GET /api/admin/pool-raise-report?pool_id=X ──────────────────────
   The mirror of the maturity report: where a pool's money CAME FROM, and
   what the raise cost. Read once a pool has closed to new money.

   Read-only. Admin/director only, via the router-level guard at the top.
   ──────────────────────────────────────────────────────────────────── */
router.get('/pool-raise-report', async (req, res) => {
  try {
    const poolId = req.query.pool_id;
    if (!poolId) return res.status(400).json({ error: 'pool_id is required' });
    const { buildRaiseReport } = require('../services/poolRaiseReport');
    const report = await buildRaiseReport(pool, poolId);
    if (report.error === 'not_found') return res.status(404).json({ error: 'Pool not found' });
    return res.json(report);
  } catch (err) {
    console.error('[pool-raise-report]', err);
    return res.status(500).json({ error: 'Report failed: ' + err.message });
  }
});

router.get('/pool-maturity-report', async (req, res) => {
  try {
    const poolId = req.query.pool_id;
    if (!poolId) return res.status(400).json({ error: 'pool_id is required' });
    const { buildMaturityReport } = require('../services/maturityInstructionReport');
    const report = await buildMaturityReport(pool, poolId);
    if (report.error === 'not_found') return res.status(404).json({ error: 'Pool not found' });
    return res.json(report);
  } catch (err) {
    console.error('[pool-maturity-report]', err);
    return res.status(500).json({ error: 'Report failed: ' + err.message });
  }
});

/* ─── GET /api/admin/stored-markup-audit ──────────────────────────────
   Text already in the database that the admin console would render as markup.

   The write paths are closed — non-privileged writes are stripped, email and
   id_number refused — but neither reaches rows written before that, or brought
   in by the migration, which passed through no sanitiser at all. This is the
   only thing that answers whether any are sitting there now.

   Read-only. Admin/director only, via the router-level guard at the top of
   this file — the findings quote stored text back verbatim, which is the whole
   point and also a reason not to expose it more widely.
   ──────────────────────────────────────────────────────────────────── */
router.get('/stored-markup-audit', async (req, res) => {
  try {
    const { runStoredMarkupAudit } = require('../services/storedMarkupAudit');
    const report = await runStoredMarkupAudit(pool, { limit: req.query.limit });
    return res.json(report);
  } catch (err) {
    console.error('[stored-markup-audit]', err);
    return res.status(500).json({ error: 'Audit failed: ' + err.message });
  }
});

/* ─── GET /api/admin/withdrawal-double-debits ──────────────────────────
   Who was charged twice for one withdrawal.

   The wallet is debited when a withdrawal REQUEST is created, and the console
   deducted it again on approval, so every admin-approved withdrawal took the
   money twice. That second write left no transaction row, so only the audit log
   can see it. See services/withdrawalReconciliation.js for how it is found and
   why the signature is unambiguous.

   Read-only — the service is SELECT only, and this runs it inside a READ ONLY
   transaction so a future edit to it cannot write through this route either.

   Admin/director only, via the router-level guard at the top of this file. It
   returns client names, emails and balances alongside what each is owed.
   ──────────────────────────────────────────────────────────────────── */
router.get('/withdrawal-double-debits', async (req, res) => {
  const client = await pool.connect();
  try {
    const { runWithdrawalReconciliation } = require('../services/withdrawalReconciliation');
    await client.query(`SET statement_timeout = '60s'`);
    await client.query('BEGIN');
    await client.query('SET TRANSACTION READ ONLY');
    const report = await runWithdrawalReconciliation(client, {
      since:    req.query.since    || null,
      until:    req.query.until    || null,
      investor: req.query.investor || null,
      window:   req.query.window,
    });
    await client.query('ROLLBACK');
    return res.json(report);
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[withdrawal-double-debits]', err);
    return res.status(500).json({ error: 'Reconciliation failed: ' + err.message });
  } finally {
    client.release();
  }
});

/* ─── POST /api/admin/historical-investments ───────────────────────────
   Record investments that already happened, in a chosen pool, backdated.

   PREVIEWS unless apply is 'true'. The preview is the whole safety argument:
   this writes money onto the books by hand, and the operator reads what it
   would do before it does it.

   It is NOT the investment route with editable dates. See
   services/historicalInvestment for why each of that route's six safeguards
   is deliberately absent here — and for the maturity_processed_at stamp,
   without which payoutCron settles a holding that was settled months ago.

   Admin/director only, via the router-level guard at the top of this file.
   ──────────────────────────────────────────────────────────────────── */
router.post('/historical-investments', async (req, res) => {
  const body  = req.body || {};
  const apply = String(body.apply) === 'true';
  const hist  = require('../services/historicalInvestment');
  const actor = {
    id:    (req.user && (req.user.empId || req.user.id)) || null,
    email: (req.user && req.user.email) || 'staff',
    role:  (req.user && req.user.role) || 'admin',
    ip:    req.ip || null,
  };
  const client = await pool.connect();
  try {
    await client.query(`SET statement_timeout = '60s'`);

    if (!apply) {
      /* The preview is held READ ONLY, so the thing that tells the operator
         it is safe cannot itself write. */
      await client.query('BEGIN');
      await client.query('SET TRANSACTION READ ONLY');
      const out = await hist.survey(client, {
        poolId: body.pool_id || body.poolId,
        records: body.records,
        ledger: body.ledger === true || String(body.ledger) === 'true',
      });
      await client.query('ROLLBACK');
      return res.json({ applied: false, ...out });
    }

    /* Surveyed again on the way in rather than trusting the plan the browser
       sends back. A client that could post its own plan could write any
       amount, to any account, under any date — the preview would be
       decoration. This is also what makes the duplicate check real: it is
       re-run against the database as it is now, not as it was when the
       operator pressed Preview. */
    const fresh = await hist.survey(client, {
      poolId: body.pool_id || body.poolId,
      records: body.records,
      ledger: body.ledger === true || String(body.ledger) === 'true',
    });
    if (fresh.refusals.length) {
      return res.status(400).json({
        error: 'Some rows cannot be recorded. Nothing was written.',
        applied: false, ...fresh,
      });
    }
    const out = await hist.execute(client, { survey: fresh, actor });
    return res.json({ applied: true, ...out, survey: fresh });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    if (!err.status) console.error('[historical-investments]', err);
    return res.status(err.status || 500).json({ error: err.message });
  } finally {
    client.release();
  }
});

/* ─── GET /api/admin/ledger-gap ────────────────────────────────────────
   Why a client's wallet and their transaction history disagree.

   accountStatement already reports `ledger_gap` — the SIZE of the difference —
   and a client reading it asks what it consists of. The decomposition existed
   only as scripts/explain-ledger-gap.cjs, which needs a DATABASE_URL, so the
   answer was gated on whoever held production credentials. Same service, same
   arithmetic, through the console.

   ?investor=S-112415   one account; omitted, every account over the threshold
   ?min=100             the smallest gap worth reporting, in rand
   ?recent=25           carry this many recent rows as context

   It matters that an unknown id is not reported as a clean result: `found`
   false means nothing was checked, which is a different answer from "it ties".

   Read-only — the service is SELECT only, and this runs it inside a READ ONLY
   transaction so a future edit to it cannot write through this route either.
   Admin/director only, via the router-level guard at the top of this file.
   ──────────────────────────────────────────────────────────────────── */
router.get('/ledger-gap', async (req, res) => {
  const client = await pool.connect();
  try {
    const { explain } = require('../services/ledgerGap');
    /* Without a scope this walks every investor's ledger, so it is given a
       ceiling rather than being allowed to hold a connection open. */
    await client.query(`SET statement_timeout = '60s'`);
    await client.query('BEGIN');
    await client.query('SET TRANSACTION READ ONLY');
    const report = await explain(client, {
      investorId: req.query.investor || null,
      min:        req.query.min,
      /* Context rows only where one account was asked for. Across every
         account it would be a few thousand rows nobody asked to read. */
      recent:     req.query.investor ? (req.query.recent ?? 25) : 0,
    });
    await client.query('ROLLBACK');
    return res.json(report);
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[ledger-gap]', err);
    return res.status(500).json({ error: 'Could not explain the gap: ' + err.message });
  } finally {
    client.release();
  }
});

/* ─── POST /api/admin/pools/remap-product-type ─────────────────────────
   Set a pool's product_type AND its investments' product_type together.

   These are two columns and the maturity engine reads the second one:
   reinvestAmount is handed inv.product_type, and its target query's only
   predicate is `product_type = $1`. Correcting the pool alone therefore
   reroutes nothing, which is exactly the trap the migrated pools fell into —
   named "Cattle Investment", carrying 'other' on every investment, rolling
   over into nothing.

   DRY RUN BY DEFAULT. dry_run must be explicitly false to write, because the
   apply path rewrites every investment in the pool.
   ──────────────────────────────────────────────────────────────────── */
router.post('/pools/remap-product-type', async (req, res) => {
  const { pool_id, product_type, dry_run } = req.body || {};
  const dryRun = dry_run !== false;
  const target = String(product_type || '').trim();

  if (!pool_id) return res.status(400).json({ error: 'pool_id is required.' });
  if (!target)  return res.status(400).json({ error: 'product_type is required.' });
  if (!/^[a-z0-9_]+$/.test(target)) {
    return res.status(400).json({ error: 'product_type must be lower-case letters, digits and underscores.' });
  }

  const client = await pool.connect();
  try {
    const { rows: [target_pool] } = await client.query(
      'SELECT id, name, product_type, status FROM investment_pools WHERE id = $1', [pool_id]);
    if (!target_pool) {
      return res.status(404).json({ error: 'Pool not found.' });
    }

    /* Only a product type the platform already knows. A typo here would route
       every rollover in the pool to a product that does not exist, which
       silently means "to wallets" — the failure being fixed.

       Knowing it means the PRODUCTS TABLE as well as the other pools. Asking
       the pools alone refused solar_7yr, which is a real product in the
       catalogue that simply had no pool yet — and the first pool of a product
       is exactly when this screen gets used. The error also read "Existing
       types: …" without the one being typed, which says the product does not
       exist when it does. */
    const { rows: known } = await client.query(
      `SELECT DISTINCT product_type, 'pool' AS src FROM investment_pools
        WHERE COALESCE(product_type, '') <> '' AND id <> $1
        UNION
       SELECT DISTINCT product_type, 'product' AS src FROM products
        WHERE COALESCE(product_type, '') <> ''`, [pool_id]);
    const inPools    = new Set(known.filter(k => k.src === 'pool').map(k => k.product_type));
    const inProducts = new Set(known.filter(k => k.src === 'product').map(k => k.product_type));
    const allowed    = new Set([...inPools, ...inProducts]);
    if (!allowed.has(target)) {
      return res.status(400).json({
        error: `Nothing on this platform uses product_type "${target}" — not another ` +
               `pool, and not the product catalogue. Known types: ` +
               `${[...allowed].sort().join(', ') || '(none)'}.`,
        allowed: [...allowed].sort(),
      });
    }
    /* Allowed, but worth saying: a product with no pool of its own yet cannot
       receive a rollover, which is the thing this remap is usually for. */
    const newToPools = !inPools.has(target);

    /* What is actually in there, by status — the apply rewrites all of it, so
       show all of it rather than only the rows that matter for routing. */
    const { rows: breakdown } = await client.query(
      `SELECT COALESCE(NULLIF(product_type, ''), '(empty)') AS current_type,
              COALESCE(status, '(no status)')               AS status,
              COUNT(*)::int                                  AS n,
              COALESCE(SUM(amount), 0)                       AS capital
         FROM investments WHERE pool_id = $1
        GROUP BY 1, 2 ORDER BY 1, 2`, [pool_id]);

    const { rows: [{ n: wouldChange }] } = await client.query(
      `SELECT COUNT(*)::int n FROM investments
        WHERE pool_id = $1 AND COALESCE(product_type, '') <> $2`, [pool_id, target]);

    const { resolveRolloverTarget } = require('../services/maturityPreflight');
    const before_target = await resolveRolloverTarget(client, target_pool.product_type || '');
    const after_target  = await resolveRolloverTarget(client, target);

    const plan = {
      dry_run: dryRun,
      pool: { id: target_pool.id, name: target_pool.name, status: target_pool.status,
              product_type_before: target_pool.product_type || '', product_type_after: target },
      pool_changes: (target_pool.product_type || '') !== target,
      /* True when the target is a product the catalogue knows but no pool
         carries yet — allowed, and worth saying out loud, because a product
         with no pool cannot receive a rollover. */
      target_new_to_pools: newToPools,
      investments_total: breakdown.reduce((s, b) => s + b.n, 0),
      investments_changing: wouldChange,
      breakdown,
      rollover_before: before_target
        ? { poolId: before_target.id, poolName: before_target.name }
        : { poolId: null, note: `no open pool of product_type "${target_pool.product_type || '(empty)'}" — rollovers become wallet payouts` },
      rollover_after: after_target
        ? { poolId: after_target.id, poolName: after_target.name, endDate: after_target.end_date }
        : { poolId: null, note: `no open pool of product_type "${target}" either — rollovers would STILL become wallet payouts` },
    };

    if (!plan.pool_changes && wouldChange === 0) {
      return res.json({ ...plan, applied: false, note: 'Nothing to change — already set.' });
    }
    if (dryRun) return res.json({ ...plan, applied: false });

    await client.query('BEGIN');
    const poolRes = await client.query(
      `UPDATE investment_pools SET product_type = $2, updated_at = NOW() WHERE id = $1`,
      [pool_id, target]);
    const invRes = await client.query(
      `UPDATE investments SET product_type = $2, updated_at = NOW()
        WHERE pool_id = $1 AND COALESCE(product_type, '') <> $2`,
      [pool_id, target]);
    await client.query('COMMIT');

    await audit.log({
      actorId: req.user?.id || null,
      actorEmail: req.user?.email || null,
      actorRole: req.user?.role || null,
      action: 'pool_product_type_remapped',
      entityType: 'investment_pool',
      entityId: pool_id,
      description: `Product type of "${target_pool.name}" changed from ` +
        `"${target_pool.product_type || '(empty)'}" to "${target}"; ` +
        `${invRes.rowCount} investment(s) updated to match.`,
      before: { product_type: target_pool.product_type || '',
                rollover_target: plan.rollover_before.poolId },
      after:  { product_type: target, investments_updated: invRes.rowCount,
                rollover_target: plan.rollover_after.poolId },
      ip: req.ip || null,
      platform: 'admin',
    });

    return res.json({ ...plan, applied: true,
      pools_updated: poolRes.rowCount, investments_updated: invRes.rowCount });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[remap-product-type]', err);
    return res.status(500).json({ error: 'Remap failed — nothing was changed. ' + err.message });
  } finally {
    client.release();
  }
});

/* ─── POST /api/admin/reset-2fa ─── */
router.post('/reset-2fa', async (req, res) => {
  try {
    const { userId } = req.body;
    if (!userId) return res.status(400).json({ error: 'userId is required.' });

    const { rows } = await pool.query(
      'SELECT id, email, first_name, last_name, totp_enabled FROM users WHERE id = $1',
      [userId]
    );
    if (!rows[0]) return res.status(404).json({ error: 'User not found.' });
    const user = rows[0];

    if (!user.totp_enabled) {
      return res.status(400).json({ error: '2FA is not enabled on this account.' });
    }

    await pool.query(
      'UPDATE users SET totp_secret = NULL, totp_enabled = false WHERE id = $1',
      [userId]
    );
    await pool.query(
      'DELETE FROM totp_recovery_codes WHERE user_id = $1',
      [userId]
    );

    setImmediate(() => audit.log({
      actorId:    req.user.id,
      actorEmail: req.user.email,
      action:     'user.2fa_reset',
      entityType: 'users',
      entityId:   userId,
      description: `Admin reset 2FA for user ${user.first_name} ${user.last_name} (${user.email})`,
      ip:         req.ip,
    }).catch(() => {}));

    res.json({ success: true });
  } catch (err) {
    console.error('/admin/reset-2fa error:', err.message);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

/* ─── POST /api/admin/reset-staff-2fa ───────────────────────────────────────
   Clears the authenticator on a STAFF account (employees), for the case where
   the phone and all eight recovery codes are gone. It leaves that person on
   their PIN alone, so it removes a protection and is audited as such.
   ──────────────────────────────────────────────────────────────────────── */
router.post('/reset-staff-2fa', async (req, res) => {
  try {
    const { employeeId } = req.body;
    if (!employeeId) return res.status(400).json({ error: 'employeeId is required.' });

    /* NOT ON YOURSELF. Turning your own 2FA off goes through
       /auth/staff-2fa/disable, which demands a current code — that is what
       stops somebody who has taken over a console session from simply removing
       the second factor standing in their way. Allowing a self-reset here would
       hand that back to them, since this route asks for no code at all. */
    if (req.user.empId && String(req.user.empId) === String(employeeId)) {
      return res.status(403).json({
        error: 'Use Settings → Two-Factor Authentication to turn off your own 2FA. It asks for a current code.',
      });
    }

    const { rows } = await pool.query(
      'SELECT id, email, first_name, last_name, totp_enabled FROM employees WHERE id = $1',
      [employeeId]
    );
    if (!rows[0]) return res.status(404).json({ error: 'Employee not found.' });
    const emp = rows[0];
    if (!emp.totp_enabled) {
      return res.status(400).json({ error: '2FA is not enabled on this staff account.' });
    }

    const staffTotp = require('../services/staffTotp');
    const r = await staffTotp.adminReset(pool, employeeId);
    if (!r.ok) return res.status(r.status).json({ error: r.error });

    /* Their authenticator is being cleared because the phone is lost, so any
       session it opened is ended with it. */
    await require('../services/sessionGuard').revokeAccount(pool, { empId: employeeId });

    setImmediate(() => audit.log({
      actorId:    req.user.id,
      actorEmail: req.user.email,
      action:     'employee.2fa_reset',
      entityType: 'employees',
      entityId:   employeeId,
      description: `Admin cleared staff 2FA for ${emp.first_name} ${emp.last_name} (${emp.email}) — PIN login only until re-enrolled`,
      ip:         req.ip,
    }).catch(() => {}));

    res.json({ success: true });
  } catch (err) {
    console.error('/admin/reset-staff-2fa error:', err.message);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

/* ─── POST /api/admin/staff-setup-code ──────────────────────────────────────
   An administrator issues a one-time setup code for a member of staff who has
   no authenticator, and reads it to them. It exists so that setting up does
   not depend on email arriving, and so that somebody who has forgotten their
   PIN is not locked out for good — the old "Reset Staff PIN" form on the
   sign-in page showed "Reset link sent!" and sent nothing.

   The code is returned ONCE, to the administrator on screen, and is stored
   only as a hash. The audit row records that one was issued and by whom, and
   not what it was.
   ──────────────────────────────────────────────────────────────────────── */
router.post('/staff-setup-code', async (req, res) => {
  try {
    const { employeeId } = req.body;
    if (!employeeId) return res.status(400).json({ error: 'employeeId is required.' });

    const { rows } = await pool.query(
      `SELECT id, email, first_name, last_name, status, totp_enabled
         FROM employees WHERE id = $1`, [employeeId]);
    if (!rows[0]) return res.status(404).json({ error: 'Employee not found.' });
    const emp = rows[0];
    if ((emp.status || 'active') !== 'active') {
      return res.status(400).json({ error: 'This staff account is not active.' });
    }
    /* Somebody with an authenticator signs in with it. If they have lost the
       phone, that is "Clear authenticator" first — an explicit, audited act —
       and not something a setup code should be able to slip past. */
    if (emp.totp_enabled) {
      return res.status(400).json({
        error: 'This person already has an authenticator. Clear it first if they have lost their phone.',
      });
    }

    const staffTotp = require('../services/staffTotp');
    const r = await staffTotp.issueSetupCode(pool, emp.id, 'admin');
    if (!r.ok) return res.status(r.status).json({ error: r.error });

    setImmediate(() => audit.log({
      actorId:    req.user.id,
      actorEmail: req.user.email,
      action:     'employee.setup_code_issued',
      entityType: 'employees',
      entityId:   emp.id,
      description: `Issued a one-time setup code to ${emp.first_name} ${emp.last_name} (${emp.email})`,
      ip:         req.ip,
    }).catch(() => {}));

    res.json({ success: true, code: r.code, expiresInMinutes: r.expiresInMinutes });
  } catch (err) {
    console.error('/admin/staff-setup-code error:', err.message);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

/* ─── POST /api/admin/revoke-staff-sessions ─────────────────────────────────
   Signs one member of staff out everywhere, now. For a laptop left on a train
   or somebody who has just left: the token on that machine cannot be recalled,
   so the account's sessions_valid_from is moved past it. They sign in again
   with their authenticator; anybody without it does not.
   ──────────────────────────────────────────────────────────────────────── */
router.post('/revoke-staff-sessions', async (req, res) => {
  try {
    const { employeeId } = req.body;
    if (!employeeId) return res.status(400).json({ error: 'employeeId is required.' });
    const { rows } = await pool.query(
      'SELECT id, email, first_name, last_name FROM employees WHERE id = $1', [employeeId]);
    if (!rows[0]) return res.status(404).json({ error: 'Employee not found.' });
    const emp = rows[0];

    await require('../services/sessionGuard').revokeAccount(pool, { empId: emp.id });

    setImmediate(() => audit.log({
      actorId:    req.user.id,
      actorEmail: req.user.email,
      action:     'employee.sessions_revoked',
      entityType: 'employees',
      entityId:   emp.id,
      description: `Signed ${emp.first_name} ${emp.last_name} (${emp.email}) out of every device`,
      ip:         req.ip,
    }).catch(() => {}));

    res.json({ success: true, self: String(req.user.empId || '') === String(emp.id) });
  } catch (err) {
    console.error('/admin/revoke-staff-sessions error:', err.message);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

/* ─── POST /api/admin/investments/allocate-pools ──────────────────────────
   Matches investments to pools by name (case-insensitive, trimmed).
   Updates pool_id (and pool_name to the canonical pool name) on any
   investment whose pool_id is NULL but whose pool_name matches a known pool.
   Also updates investments that have a mismatched/stale pool_id.
   ─────────────────────────────────────────────────────────────────────── */
/* ════════════════════════════════════════════════════════════════════
   GET  /api/admin/investments/:id/fee-reversal   — what can be done
   POST /api/admin/investments/:id/fee-reversal   — do it

   The 1% platform fee is charged when an investment is placed and there has
   never been a way to undo it. A fee charged in error, a goodwill gesture,
   a pool we said would be fee-free and was not: all of it was a manual
   wallet credit with a note, which is a figure typed by hand into a balance
   with nothing tying it to the fee it cancels.

   The GET is what the screen asks before it offers anything, so staff are
   told what is possible and why rather than finding out by being refused.
   ════════════════════════════════════════════════════════════════════ */
router.get('/investments/:id/fee-reversal', async (req, res) => {
  try {
    const state = await feeReversal.assess(pool, req.params.id);
    res.json({ data: state });
  } catch (err) {
    console.error('[fee-reversal] assess failed:', err.message);
    res.status(500).json({ error: 'Could not read that investment.' });
  }
});

router.post('/investments/:id/fee-reversal', async (req, res) => {
  const { destination, reason } = req.body || {};
  try {
    const out = await feeReversal.reverse({
      investmentId: req.params.id,
      destination,
      reason,
      actor: actorFromRequest(req),
    });
    if (!out.ok) return res.status(409).json({ error: out.reason, alreadyDone: !!out.alreadyDone });

    setImmediate(() => audit.log({
      actorId:     req.user.id,
      actorEmail:  req.user.email,
      actorRole:   req.user.role,
      action:      'investment.platform_fee_reversed',
      entityType:  'investments',
      entityId:    req.params.id,
      description: `Platform fee of R${out.amount} reversed to the `
                 + `${out.destination === 'wallet' ? 'wallet' : 'investment'}. `
                 + `Reason: ${String(reason).slice(0, 200)}`,
      ip:          req.ip,
      metadata:    { amount: out.amount, destination: out.destination,
                     reference: out.reference, became: out.became },
    }).catch(e => console.error('[audit] fee reversal:', e.message)));

    res.json({ data: out });
  } catch (err) {
    /* A bad destination or a missing reason is the caller's mistake and is
       worth saying precisely; anything else is ours. */
    if (/destination must be|reason is required|needs an actor/.test(err.message)) {
      return res.status(400).json({ error: err.message });
    }
    console.error('[fee-reversal] failed:', err.message);
    res.status(500).json({ error: 'Could not reverse that fee.' });
  }
});

router.post('/investments/allocate-pools', async (req, res) => {
  try {
    const { rows: pools } = await pool.query(
      `SELECT id, name FROM investment_pools WHERE name IS NOT NULL`
    );

    // Build a case-insensitive name → pool map
    const poolByName = new Map();
    for (const p of pools) {
      if (p.name) poolByName.set(p.name.trim().toLowerCase(), p);
    }

    // Fetch investments that are unallocated (pool_id IS NULL) and have a pool_name
    const { rows: investments } = await pool.query(
      `SELECT id, pool_name, pool_id
         FROM investments
        WHERE pool_name IS NOT NULL AND pool_name <> ''`
    );

    let matched = 0;
    const unmatched = [];

    for (const inv of investments) {
      const key = (inv.pool_name || '').trim().toLowerCase();
      const matchedPool = poolByName.get(key);
      if (matchedPool && inv.pool_id !== matchedPool.id) {
        await pool.query(
          `UPDATE investments SET pool_id = $1, pool_name = $2, updated_at = NOW() WHERE id = $3`,
          [matchedPool.id, matchedPool.name, inv.id]
        );
        matched++;
      } else if (!matchedPool) {
        unmatched.push(inv.pool_name);
      }
    }

    const uniqueUnmatched = [...new Set(unmatched)].slice(0, 20);

    setImmediate(() => audit.log({
      actorId:    req.user.id,
      actorEmail: req.user.email,
      action:     'investments.allocate_pools',
      entityType: 'investments',
      description: `Allocated ${matched} investments to pools by name matching. ${uniqueUnmatched.length} pool names had no match.`,
      ip:         req.ip,
    }).catch(() => {}));

    res.json({ success: true, matched, unmatched: uniqueUnmatched });
  } catch (err) {
    console.error('/admin/investments/allocate-pools error:', err.message);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

/* ─── POST /api/admin/pools/recalculate ───────────────────────────────────
   Recomputes investor_count, raised_amount, and current_invested for every
   pool from the live investments table.  Safe to run at any time.
   ─────────────────────────────────────────────────────────────────────── */
router.post('/pools/recalculate', async (req, res) => {
  try {
    const { rowCount } = await pool.query(`
      UPDATE investment_pools ip
         SET investor_count   = sub.cnt,
             raised_amount    = sub.raised,
             current_invested = sub.active_amt,
             updated_at       = NOW()
        FROM (
          SELECT
            pool_id,
            COUNT(DISTINCT CASE WHEN sub_account_id IS NOT NULL
                                THEN 'sa:' || sub_account_id
                                ELSE 'inv:' || investor_id END) AS cnt,
            SUM(CASE WHEN status IN ('active','matured','paid_out') THEN amount ELSE 0 END) AS raised,
            SUM(CASE WHEN status = 'active' THEN amount ELSE 0 END)                        AS active_amt
          FROM investments
          WHERE pool_id IS NOT NULL
          GROUP BY pool_id
        ) sub
       WHERE ip.id = sub.pool_id
    `);

    setImmediate(() => audit.log({
      actorId:    req.user.id,
      actorEmail: req.user.email,
      action:     'pools.recalculate',
      entityType: 'investment_pools',
      description: `Recalculated stats for ${rowCount} pools`,
      ip:         req.ip,
    }).catch(() => {}));

    res.json({ success: true, poolsUpdated: rowCount });
  } catch (err) {
    console.error('/admin/pools/recalculate error:', err.message);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

/* ─── POST /api/admin/backfill/fica-from-kyc ──────────────────────────────
   One-shot backfill: any investor whose kyc_status is already 'approved'
   gets fica_status set to 'approved', fica_approved_at stamped (if not
   already set), and their account status promoted to 'active'.
   Also syncs the reverse: fica_status='approved' → kyc_status='approved'.
   Safe to run multiple times — the WHERE guards prevent double-writes.
   ─────────────────────────────────────────────────────────────────────── */
router.post('/backfill/fica-from-kyc', async (req, res) => {
  try {
    // kyc_status approved → set fica_status approved + activate
    const { rowCount: fromKyc } = await pool.query(`
      UPDATE investors
         SET fica_status      = 'approved',
             kyc_status       = 'approved',
             fica_approved_at = COALESCE(fica_approved_at, NOW()),
             status           = CASE WHEN status IN ('pending','pending_fica','fica_submitted','inactive') THEN 'active' ELSE status END,
             updated_at       = NOW()
       WHERE kyc_status = 'approved'
         -- COALESCE: this endpoint exists to repair investors whose fica_status
         -- is out of step, and NULL is the commonest way for it to be. Without
         -- this it skipped exactly the rows it was written to fix.
         AND COALESCE(fica_status, '') <> 'approved'
         AND ${require('../services/ficaReview').noOpenReviewSql('investors')}
    `);

    // fica_status approved → ensure kyc_status is also approved
    const { rowCount: fromFica } = await pool.query(`
      UPDATE investors
         SET kyc_status  = 'approved',
             status      = CASE WHEN status IN ('pending','pending_fica','fica_submitted','inactive') THEN 'active' ELSE status END,
             updated_at  = NOW()
       WHERE fica_status = 'approved'
         AND COALESCE(kyc_status, '') <> 'approved'
         AND ${require('../services/ficaReview').noOpenReviewSql('investors')}
    `);

    const total = fromKyc + fromFica;

    setImmediate(() => audit.log({
      actorId:    req.user.id,
      actorEmail: req.user.email,
      action:     'investors.backfill_fica_from_kyc',
      entityType: 'investors',
      description: `Backfilled FICA approval for ${total} investors (${fromKyc} from KYC, ${fromFica} from FICA sync)`,
      ip:         req.ip,
    }).catch(() => {}));

    res.json({ success: true, updated: total, fromKyc, fromFica });
  } catch (err) {
    console.error('/admin/backfill/fica-from-kyc error:', err.message);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

/* ─── POST /api/admin/reconcile-wallet ────────────────────────────────────────
   Recomputes wallet_balance for one investor (or all investors) from their
   completed transactions so any deposits silently missed by the old PATCH
   credit bug are recovered.

   Body: { investor_id: 'S-XXXXXX' }  — single investor
         { all: true }                 — every investor (slow, use with care)
   ─────────────────────────────────────────────────────────────────────── */
/* ─── POST /api/admin/reconcile-wallet ───────────────────────────────────
   Compares wallet_balance against the ledger. READ-ONLY unless the caller
   explicitly opts in to a write for one named investor.

   Three things were wrong with the previous behaviour:

     · dry_run was opt-in, so omitting it wrote. The safe call was the longer
       one to type.
     · all:true without dry_run rewrote EVERY investor's wallet in a single
       request, with no audit trail.
     · it overwrote using a from-zero sum of the ledger, which cannot
       reconstruct a balance whose opening figure was imported rather than
       accumulated - see services/ledger.js and the wallet audit.

   Now: reporting is the default, writes require apply:true plus a single
   investor_id, mass writes are refused outright, and a write is blocked when
   the investor carries migrated rows, because their wallet_balance already
   contains an imported opening figure that the ledger does not restate.
   ──────────────────────────────────────────────────────────────────────── */
router.post('/reconcile-wallet', async (req, res) => {
  const { investor_id, all, apply } = req.body || {};
  if (!investor_id && !all) {
    return res.status(400).json({ error: 'Provide investor_id or all:true' });
  }
  // Writing is never implied. dry_run is accepted and ignored so that a stale
  // admin client sending dry_run:true still gets a report, and one omitting it
  // no longer writes by accident.
  const wantsWrite = apply === true;
  if (wantsWrite && !investor_id) {
    return res.status(400).json({
      error: 'apply:true requires a single investor_id. Mass reconciliation is not permitted.',
    });
  }

  try {
    const whereClause = investor_id ? 'AND i.investor_id = $1' : '';
    const params      = investor_id ? [investor_id] : [];

    /* Shared cash-movement definition — services/ledger.js */
    const { rows } = await pool.query(`
      SELECT
        i.investor_id,
        COALESCE(SUM(${cashMovementSQL('i.')}), 0) AS computed_balance,
        COUNT(*) FILTER (WHERE i.id LIKE 'TXN-MIGR-%')::int AS migrated_rows
      FROM transactions i
      WHERE i.sub_account_id IS NULL
        AND i.status = 'completed'
        ${whereClause}
      GROUP BY i.investor_id
    `, params);

    let updated = 0;
    const diffs = [];

    for (const r of rows) {
      const computed = parseFloat(r.computed_balance);
      const { rows: cur } = await pool.query(
        'SELECT id, wallet_balance FROM investors WHERE id = $1', [r.investor_id]
      );
      if (!cur[0]) continue;
      const current  = parseFloat(cur[0].wallet_balance);
      const diff     = Math.round((computed - current) * 100) / 100;
      const migrated = r.migrated_rows > 0;

      // Shape kept as { investor_id, current, computed, diff } — the admin
      // console reads diffs[0] and would break otherwise.
      const row = { investor_id: r.investor_id, current, computed, diff, migrated_rows: r.migrated_rows };

      if (wantsWrite && Math.abs(diff) >= 0.01) {
        if (migrated) {
          row.applied = false;
          row.blocked = 'This investor has migrated transactions, so wallet_balance includes '
                      + 'an imported opening figure the ledger does not restate. Overwriting '
                      + 'would discard it.';
        } else {
          await pool.query(
            'UPDATE investors SET wallet_balance = $1, updated_at = NOW() WHERE id = $2',
            [computed, r.investor_id]
          );
          updated++;
          row.applied = true;
          setImmediate(() => audit.log({
            actorId:     req.user && req.user.id,
            actorEmail:  req.user && req.user.email,
            action:      'wallet.reconciled',
            entityType:  'investors',
            entityId:    r.investor_id,
            description: `Wallet reconciled from ledger: ${current} -> ${computed} (${diff >= 0 ? '+' : ''}${diff})`,
            ip:          req.ip,
          }).catch(() => {}));
        }
      } else {
        row.applied = false;
      }
      diffs.push(row);
    }

    res.json({
      success:   true,
      read_only: !wantsWrite,
      checked:   rows.length,
      updated,
      diffs,
      note: wantsWrite
        ? 'wallet_balance is maintained incrementally by each write path. A ledger sum is a '
        + 'cross-check, not a source of truth; apply it only when the difference is understood.'
        : 'Report only — nothing was changed. Send apply:true with a single investor_id to write.',
    });
  } catch (err) {
    console.error('/admin/reconcile-wallet error:', err.message);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

/* ─── POST /api/admin/maturity-wallet-fallbacks/extra-credits/plan ────
   The matured_funds credits the backfill below wrote beside a maturity that
   had been put back from a wallet: on the ledger, in no wallet. Read-only.
   ─────────────────────────────────────────────────────────────────────── */
router.post('/maturity-wallet-fallbacks/extra-credits/plan', async (req, res) => {
  try {
    const { planExtraCredits } = require('../services/walletFallbackReinvest');
    const plan = await planExtraCredits(pool);
    return res.json({
      count: plan.count, total: plan.total, accounts: plan.accounts,
      confirm: plan.count ? `REMOVE ${plan.count} CREDITS` : null,
      rows: plan.rows.map(r => ({
        id: r.id, reference: r.reference, investor_id: r.investor_id, who: r.who,
        amount: r.amount, at: r.at, put_back_reference: r.put_back_reference,
      })),
    });
  } catch (err) {
    console.error('[wallet-fallback-extra-credits-plan]', err.message);
    return res.status(500).json({ error: err.message });
  }
});

/* ─── POST /api/admin/maturity-wallet-fallbacks/extra-credits/remove ──
   Deletes them. No wallet moves; the phrase carries the count, and the count
   is read again under a lock before anything goes. What was removed is
   written whole to the audit log — that is where the record of it lives.
   ─────────────────────────────────────────────────────────────────────── */
router.post('/maturity-wallet-fallbacks/extra-credits/remove', async (req, res) => {
  try {
    const { planExtraCredits, removeExtraCredits } = require('../services/walletFallbackReinvest');
    const plan = await planExtraCredits(pool);
    if (!plan.count) return res.status(400).json({ error: 'Nothing to remove.' });

    const want = `REMOVE ${plan.count} CREDITS`;
    if (String(req.body.confirm || '').trim() !== want) {
      return res.status(400).json({
        error: 'Confirmation does not match what this would do.',
        expected: want,
      });
    }

    const result = await removeExtraCredits(pool, { expectCount: plan.count });

    await audit.log({
      actorId: req.user?.id || null,
      actorEmail: req.user?.email || null,
      actorRole: req.user?.role || null,
      action: 'maturity_wallet_fallback_extra_credits_removed',
      entityType: 'transactions',
      description: `Removed ${result.count} matured-funds credit(s), R${result.total.toFixed(2)}, ` +
                   'that the backfill wrote beside a maturity put back from a wallet. No wallet was changed.',
      before: {
        count: result.count, total: result.total,
        transactions: result.removed.map(r => ({
          id: r.id, reference: r.reference, investor_id: r.investor_id,
          sub_account_id: r.sub_account_id, amount: r.amount, description: r.description,
          investment_id: r.investment_id, pool_id: r.pool_id, notes: r.notes,
          transaction_date: r.at, created_at: r.created_at,
          written_by: r.actor_email || r.actor_id || r.actor_kind || null,
          put_back_reference: r.put_back_reference,
        })),
      },
      after: { removed: result.count, wallets_changed: 0 },
      ip: req.ip || null,
      platform: 'admin',
    });

    return res.json({ count: result.count, total: result.total, accounts: result.accounts });
  } catch (err) {
    console.error('[wallet-fallback-extra-credits-remove]', err.message);
    return res.status(400).json({ error: err.message });
  }
});

/* ─── POST /api/admin/backfill-matured-funds ─────────────────────────────────
   One-shot: creates missing "Matured Funds" credit transactions for all
   historical reinvestments that were processed before this bookkeeping entry
   was introduced. Each reinvestment transaction (reference REINV-*) gets a
   paired matured_funds credit (reference MATF-*) if one doesn't already exist.

   Body: { dry_run: true }  — preview only, no writes
         {}                 — apply the backfill
   ─────────────────────────────────────────────────────────────────────── */
router.post('/backfill-matured-funds', async (req, res) => {
  const { dry_run } = req.body || {};
  try {
    // Find all reinvestment transactions that have no paired matured_funds entry.
    const { rows: missing } = await pool.query(`
      SELECT
        t.id                                           AS reinv_txn_id,
        t.investor_id,
        t.sub_account_id,
        t.amount,
        t.transaction_date,
        t.created_at,
        REPLACE(t.reference, 'REINV-', '')             AS original_inv_id,
        'MATF-' || REPLACE(t.reference, 'REINV-', '') AS matf_ref,
        COALESCE(
          (SELECT pool_name FROM investments
            WHERE id = REPLACE(t.reference, 'REINV-', '')),
          'previous investment'
        )                                              AS pool_name
      FROM transactions t
      WHERE t.type = 'reinvestment'
        AND t.reference LIKE 'REINV-%'
        /* Not a maturity that was put back from a wallet ('REINV-FIX-…').
           That row is a real debit and its other half is the MAT-FALLBACK
           payout; pairing it as well credits the client twice on paper —
           which is what this did to a whole maturity on 1 January 2027. */
        AND t.reference NOT LIKE 'REINV-FIX-%'
        AND NOT EXISTS (
          SELECT 1 FROM transactions t2
          WHERE t2.reference = 'MATF-' || REPLACE(t.reference, 'REINV-', '')
        )
      ORDER BY t.created_at
    `);

    if (dry_run || !missing.length) {
      return res.json({
        dry_run: !!dry_run,
        would_insert: missing.length,
        rows: missing.map(r => ({
          investor_id:     r.investor_id,
          sub_account_id:  r.sub_account_id,
          amount:          parseFloat(r.amount),
          original_inv_id: r.original_inv_id,
          matf_ref:        r.matf_ref,
          pool_name:       r.pool_name,
          date:            r.transaction_date || r.created_at,
        })),
      });
    }

    // Apply backfill — each INSERT is idempotent via ON CONFLICT.
    let inserted = 0;
    for (const r of missing) {
      const written = await recordTransaction(pool, {
        investorId: r.investor_id, subAccountId: r.sub_account_id || null,
        type: 'matured_funds', amount: parseFloat(r.amount), reference: r.matf_ref,
        description: `Matured Funds — ${r.pool_name}`,
        investmentId: r.original_inv_id,
        transactionDate: r.transaction_date || r.created_at,
      }, actorFromRequest(req), { onConflict: 'reference' });
      if (written) inserted++;
    }

    setImmediate(() => audit.log({
      actorId:    req.user.id,
      actorEmail: req.user.email,
      action:     'admin.backfill_matured_funds',
      entityType: 'transactions',
      description: `Backfilled ${inserted} missing matured_funds credit transactions for historical reinvestments.`,
      ip:         req.ip,
    }).catch(() => {}));

    res.json({ success: true, inserted, skipped: missing.length - inserted });
  } catch (err) {
    console.error('/admin/backfill-matured-funds error:', err.message);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

/* ─── POST /api/admin/pools/fix-product-type ──────────────────────────────────
   One-shot: renames product_type = 'smme' → 'short_term' across investment_pools,
   investments, and products tables immediately, without requiring a server restart.
   ─────────────────────────────────────────────────────────────────────── */
router.post('/pools/fix-product-type', async (req, res) => {
  try {
    const { rowCount: poolRows } = await pool.query(
      `UPDATE investment_pools SET product_type = 'short_term', updated_at = NOW() WHERE product_type = 'smme'`
    );
    const { rowCount: invRows } = await pool.query(
      `UPDATE investments SET product_type = 'short_term', updated_at = NOW() WHERE product_type = 'smme'`
    );
    const { rowCount: prodRows } = await pool.query(
      `UPDATE products SET product_type = 'short_term', updated_at = NOW() WHERE product_type = 'smme'`
    ).catch(() => ({ rowCount: 0 }));

    const total = poolRows + invRows + prodRows;

    setImmediate(() => audit.log({
      actorId:    req.user.id,
      actorEmail: req.user.email,
      action:     'admin.fix_product_type_smme',
      entityType: 'investment_pools',
      description: `Renamed product_type smme→short_term: ${poolRows} pools, ${invRows} investments, ${prodRows} products.`,
      ip:         req.ip,
    }).catch(() => {}));

    res.json({ success: true, poolRows, invRows, prodRows, total });
  } catch (err) {
    console.error('/admin/pools/fix-product-type error:', err.message);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

/* ─── POST /api/admin/override-wallet ────────────────────────────────────────
   Directly sets wallet_balance to the specified value without creating any
   transaction record. Admin-only correction tool for balance discrepancies
   that cannot be resolved via normal reconciliation.

   Body: { investorId: 'S-XXXXXX', newBalance: 1234.56, notes: '...' }
   ─────────────────────────────────────────────────────────────────────── */
router.post('/override-wallet', async (req, res) => {
  try {
    const { investorId, newBalance, notes } = req.body;
    const nb = parseFloat(newBalance);
    if (!investorId || isNaN(nb) || nb < 0) {
      return res.status(400).json({ error: 'investorId and a non-negative newBalance are required.' });
    }

    const { rows: [inv] } = await pool.query(
      'SELECT id, first_name, last_name, wallet_balance FROM investors WHERE id = $1',
      [investorId]
    );
    if (!inv) return res.status(404).json({ error: 'Investor not found.' });

    const oldBalance = parseFloat(inv.wallet_balance) || 0;
    const diff = parseFloat((nb - oldBalance).toFixed(2));

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      await client.query(
        'UPDATE investors SET wallet_balance = $1, updated_at = NOW() WHERE id = $2',
        [nb, investorId]
      );

      if (diff !== 0) {
        const isDeposit = diff > 0;
        const txType    = isDeposit ? 'deposit' : 'debit';
        const txRef     = `OVR-${Date.now()}`;
        // Client-visible description is generic; admin reason stored in notes only
        const txDesc    = isDeposit ? 'Wallet balance adjusted' : 'Wallet balance adjusted';
        const adminNote = `Admin balance override — ${isDeposit ? 'deposit' : 'debit'} (R${Math.abs(diff).toFixed(2)} ${isDeposit ? 'added' : 'removed'}). Reason: ${notes || 'none'}`;

        /* A balance override is the single most sensitive write on the
           platform: it moves money with no business event behind it. Of all
           the rows here this is the one that most needed a name on it. */
        await recordTransaction(client, {
          investorId, type: txType, amount: diff, reference: txRef,
          description: txDesc, notes: adminNote,
        }, actorFromRequest(req));
      }

      await client.query('COMMIT');
    } catch (txErr) {
      await client.query('ROLLBACK');
      throw txErr;
    } finally {
      client.release();
    }

    setImmediate(() => audit.log({
      actorId:    req.user.id,
      actorEmail: req.user.email,
      action:     'wallet.balance_override',
      entityType: 'investors',
      entityId:   investorId,
      description: `Admin set wallet balance to R${nb} (was R${oldBalance}) for ${inv.first_name} ${inv.last_name} (${investorId}). Notes: ${notes || 'none'}`,
      ip:         req.ip,
    }).catch(() => {}));

    res.json({ success: true, oldBalance, newBalance: nb, diff });
  } catch (err) {
    console.error('/admin/override-wallet error:', err.message);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

/* ─── POST /api/admin/transactions/:id/reverse  ·  …/reinstate ────────────────
   Changing the status of a transaction that has already completed, because
   it was a mistake. Body: { reason }.

   The status and the wallet move in one database transaction, or neither
   does — see services/transactionReversal.js for why a completed row's
   status cannot simply be edited, and for everything this refuses.

   Admin and director only, like every other route in this file: it moves
   client money with no deposit or withdrawal behind it.
   ────────────────────────────────────────────────────────────────────────── */
const transactionReversal = require('../services/transactionReversal');
for (const [path, move] of [['reverse', transactionReversal.reverse],
                            ['reinstate', transactionReversal.reinstate]]) {
  router.post(`/transactions/:id/${path}`, async (req, res) => {
    try {
      const out = await move(pool, {
        id: req.params.id,
        reason: (req.body || {}).reason,
        actor: actorFromRequest(req),
      });
      res.json({ success: true, ...out });
    } catch (err) {
      if (err instanceof transactionReversal.ReversalError) {
        return res.status(err.status).json({ error: err.message, code: err.code });
      }
      console.error(`/admin/transactions/${path} error:`, err.message);
      res.status(500).json({ error: 'Internal server error.' });
    }
  });
}

/* ────────────────────────────────────────────────────────
   POST /api/admin/invest-on-behalf
   Body: { investorId, poolId, amount, chargeFee: bool }
   Admin creates an investment for an investor, optionally charging
   the 1% platform fee. Deducts from investor's wallet.
   ──────────────────────────────────────────────────────── */
router.post('/invest-on-behalf', async (req, res) => {
  const { investorId, poolId, amount, chargeFee = false } = req.body || {};

  const amt = parseFloat(amount);
  if (!investorId || !poolId || isNaN(amt) || amt <= 0) {
    return res.status(400).json({ error: 'investorId, poolId, and a positive amount are required.' });
  }

  const crypto = require('crypto');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Lock investor row
    const { rows: [inv] } = await client.query(
      'SELECT id, first_name, last_name, email, wallet_balance FROM investors WHERE id = $1 FOR UPDATE',
      [investorId]
    );
    if (!inv) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Investor not found.' });
    }

    // Fetch pool
    const { rows: [poolRow] } = await client.query(
      'SELECT id, name, product_type, annual_rate, min_investment, status, maturity_date FROM investment_pools WHERE id = $1',
      [poolId]
    );
    if (!poolRow) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Pool not found.' });
    }
    if (!['open', 'active', 'filling'].includes(poolRow.status)) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: `Pool is not accepting investments (status: ${poolRow.status}).` });
    }

    const minInv = parseFloat(poolRow.min_investment) || 0;
    if (minInv && amt < minInv) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: `Minimum investment for this pool is R${minInv.toLocaleString('en-ZA')}.` });
    }

    const fee      = chargeFee ? Math.round(amt * 0.01 * 100) / 100 : 0;
    const required = amt + fee;
    const balance  = parseFloat(inv.wallet_balance) || 0;

    if (balance < required - 0.001) {
      await client.query('ROLLBACK');
      return res.status(400).json({
        error: `Insufficient wallet balance. Required: R${required.toLocaleString('en-ZA', { minimumFractionDigits: 2 })} (R${amt.toLocaleString('en-ZA', { minimumFractionDigits: 2 })} investment${chargeFee ? ` + R${fee.toLocaleString('en-ZA', { minimumFractionDigits: 2 })} fee` : ''}), available: R${balance.toLocaleString('en-ZA', { minimumFractionDigits: 2 })}.`,
      });
    }

    // Deduct from wallet
    await client.query(
      `UPDATE investors SET wallet_balance = wallet_balance - $1,
         total_invested = COALESCE(total_invested, 0) + $2,
         updated_at = NOW()
       WHERE id = $3`,
      [required, amt, investorId]
    );

    // Create investment record
    const invId  = 'INV-' + crypto.randomUUID().replace(/-/g, '').slice(0, 10).toUpperCase();
    const now    = new Date();
    const endDate = poolRow.maturity_date || null;
    await client.query(
      `INSERT INTO investments (id, investor_id, pool_id, pool_name, product_type, amount, annual_rate, status, start_date, end_date, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'active',NOW(),$8,NOW(),NOW())`,
      [invId, investorId, poolId, poolRow.name, poolRow.product_type, amt, poolRow.annual_rate || 0, endDate]
    );

    // Optional platform fee transaction
    if (chargeFee && fee > 0) {
      const feeRef = 'FEE-' + crypto.randomUUID().replace(/-/g, '').slice(0, 10).toUpperCase();
      await recordTransaction(client, {
        investorId, type: 'platform_fee', amount: -fee, reference: feeRef,
        description: `Platform fee (1%) for investment in ${poolRow.name}`,
      }, actorFromRequest(req));
    }

    // Deduct investment amount transaction
    const invTxRef = 'INV-TXN-' + crypto.randomUUID().replace(/-/g, '').slice(0, 8).toUpperCase();
    await recordTransaction(client, {
      investorId, type: 'investment', amount: -amt, reference: invTxRef,
      description: `Investment in ${poolRow.name} (admin-created on behalf)`,
    }, actorFromRequest(req));

    await client.query('COMMIT');

    setImmediate(() => audit.log({
      actorId:    req.user.id,
      actorEmail: req.user.email,
      action:     'investment.admin_created',
      entityType: 'investments',
      entityId:   invId,
      description: `Admin created R${amt} investment in "${poolRow.name}" for ${inv.first_name} ${inv.last_name} (${investorId}). Fee charged: ${chargeFee ? `R${fee}` : 'none'}.`,
      ip:         req.ip,
    }).catch(() => {}));

    res.json({
      success: true,
      investmentId: invId,
      amount:       amt,
      fee,
      totalDeducted: required,
      poolName:     poolRow.name,
    });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('/admin/invest-on-behalf error:', err.message);
    res.status(500).json({ error: 'Internal server error.' });
  } finally {
    client.release();
  }
});

/* ─── POST /api/admin/reimport-bank-accounts ──────────────────────────────────
   Accepts a bankAccounts JSON array (from the original Firebase export) and
   updates the dedicated bank columns on investor records.

   Body: { bankAccounts: [...] }
   ─────────────────────────────────────────────────────────────────────── */
router.post('/reimport-bank-accounts', async (req, res) => {
  const bankAccounts = req.body?.bankAccounts;
  if (!Array.isArray(bankAccounts) || !bankAccounts.length) {
    return res.status(400).json({ error: 'bankAccounts must be a non-empty array.' });
  }

  // Build map: userAccountNumber → best active bank account
  const bankByUser = {};
  for (const ba of bankAccounts) {
    if (!ba.userAccountNumber || ba.status !== 'ACTIVE') continue;
    const ex = bankByUser[ba.userAccountNumber];
    const newer = !ex
      || (!ex.defaultAccount && ba.defaultAccount)
      || (ex.defaultAccount === ba.defaultAccount && new Date(ba.dateUpdated || 0) > new Date(ex.dateUpdated || 0));
    if (newer) bankByUser[ba.userAccountNumber] = ba;
  }

  let updated = 0;
  let skipped = 0;
  const errors = [];

  for (const [investorId, ba] of Object.entries(bankByUser)) {
    try {
      const { rowCount } = await pool.query(
        `UPDATE investors
            SET bank_name           = $2,
                bank_account_holder = $3,
                bank_account_number = $4,
                bank_branch_code    = $5,
                bank_account_type   = $6,
                bank_account_status = COALESCE(NULLIF(bank_account_status, ''), 'pending'),
                updated_at          = NOW()
          WHERE id = $1`,
        [
          investorId,
          ba.bankName           || null,
          ba.accountHolderName  || null,
          ba.accountNumber      || null,
          ba.branchNumber       || null,
          (ba.accountType || '').toLowerCase() || null,
        ]
      );
      if (rowCount > 0) updated++;
      else skipped++;
    } catch (e) {
      errors.push(`${investorId}: ${e.message}`);
    }
  }

  setImmediate(() => audit.log({
    actorId:    req.user.id,
    actorEmail: req.user.email,
    action:     'investors.reimport_bank_accounts',
    entityType: 'investors',
    description: `Re-imported bank accounts from JSON upload: ${updated} updated, ${skipped} skipped (no match), ${errors.length} errors.`,
    ip: req.ip,
  }).catch(() => {}));

  res.json({ success: true, total: Object.keys(bankByUser).length, updated, skipped, errors: errors.slice(0, 20) });
});

/* ─── POST /api/admin/promote-bank-from-notes ─────────────────────────────────
   Promotes bank account data already stored in the investors.notes JSON column
   into the dedicated bank_name / bank_account_number / etc. columns.
   Safe to run multiple times — only fills nulls, never overwrites existing data.
   ─────────────────────────────────────────────────────────────────────── */
router.post('/promote-bank-from-notes', async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT id, notes FROM investors
        WHERE notes IS NOT NULL AND notes LIKE '{%'
          AND (bank_name IS NULL OR bank_account_number IS NULL)`
    );

    let updated = 0;
    let skipped = 0;
    const errors = [];

    for (const inv of rows) {
      let bd;
      try { bd = JSON.parse(inv.notes); } catch (_) { skipped++; continue; }

      const bankName   = bd.bank_name      || null;
      const acctNum    = bd.account_number || null;
      const holder     = bd.account_holder || null;
      const branchCode = bd.branch_code    || null;

      if (!bankName && !acctNum) { skipped++; continue; }

      try {
        const { rowCount } = await pool.query(
          `UPDATE investors
              SET bank_name           = COALESCE(bank_name,           $2),
                  bank_account_number = COALESCE(bank_account_number, $3),
                  bank_account_holder = COALESCE(bank_account_holder, $4),
                  bank_branch_code    = COALESCE(bank_branch_code,    $5),
                  bank_account_status = COALESCE(bank_account_status, 'pending'),
                  updated_at          = NOW()
            WHERE id = $1`,
          [inv.id, bankName, acctNum, holder, branchCode]
        );
        if (rowCount > 0) updated++;
        else skipped++;
      } catch (e) {
        errors.push(`${inv.id}: ${e.message}`);
      }
    }

    setImmediate(() => audit.log({
      actorId:    req.user.id,
      actorEmail: req.user.email,
      action:     'investors.promote_bank_from_notes',
      entityType: 'investors',
      description: `Promoted bank account data from notes JSON: ${updated} updated, ${skipped} skipped, ${errors.length} errors.`,
      ip: req.ip,
    }).catch(() => {}));

    res.json({ success: true, checked: rows.length, updated, skipped, errors: errors.slice(0, 20) });
  } catch (err) {
    console.error('/admin/promote-bank-from-notes error:', err.message);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

/* ─── POST /api/admin/bulk-reassign-investments ─── */
/* Moves selected investments from one pool to another */
router.post('/bulk-reassign-investments', async (req, res) => {
  try {
    const { source_pool_id, target_pool_id, investment_ids } = req.body || {};
    if (!source_pool_id)   return res.status(400).json({ error: 'source_pool_id required' });
    if (!target_pool_id)   return res.status(400).json({ error: 'target_pool_id required' });
    if (source_pool_id === target_pool_id) return res.status(400).json({ error: 'Source and target pools must differ' });
    if (!Array.isArray(investment_ids) || !investment_ids.length)
      return res.status(400).json({ error: 'investment_ids array required' });

    const { rows: poolCheck } = await pool.query(
      `SELECT id FROM investment_pools WHERE id = ANY($1)`,
      [[source_pool_id, target_pool_id]]
    );
    if (poolCheck.length < 2) return res.status(404).json({ error: 'One or both pools not found' });

    const { rowCount: moved } = await pool.query(
      `UPDATE investments SET pool_id = $1, pool_name = NULL
       WHERE id = ANY($2::text[])`,
      [target_pool_id, investment_ids]
    );

    setImmediate(() => audit.log({
      actorId:    req.user.id,
      actorEmail: req.user.email,
      action:     'investments.bulk_reassign',
      entityType: 'investment_pools',
      entityId:   target_pool_id,
      description: `Bulk-reassigned ${moved} investment(s) from pool ${source_pool_id} to ${target_pool_id}`,
      ip: req.ip,
    }).catch(() => {}));

    res.json({ moved, source_pool_id, target_pool_id });
  } catch (err) {
    console.error('[bulk-reassign-investments]', err);
    res.status(500).json({ error: err.message });
  }
});

/* ════════════════════════════════════════════════════
   GET /api/admin/tax-cert
   Fetch transaction data for an investor's tax certificate
   Tax year: 1 March (year-1) → last day of February (year)
   ════════════════════════════════════════════════════ */
router.get('/tax-cert', async (req, res) => {
  /* The document itself is built by services/incomeReference, which the
     investor portal renders from too. This route only decides WHOSE. */
  try {
    const { investor_id, year } = req.query;
    if (!investor_id || !year) return res.status(400).json({ error: 'investor_id and year required' });
    const data = await buildIncomeReference(pool, { investorId: investor_id, year });
    res.json(data);
  } catch (err) {
    if (err.code === 'BAD_REQUEST') return res.status(400).json({ error: err.message });
    if (err.code === 'NOT_FOUND')   return res.status(404).json({ error: err.message });
    console.error('[admin/tax-cert]', err);
    res.status(500).json({ error: err.message });
  }
});

/* ════════════════════════════════════════════════════
   GET /api/admin/account-statement
   Full account statement for an investor over any date range.
   Returns opening/closing balances, per-transaction running balance,
   and the current investment portfolio.
   ════════════════════════════════════════════════════ */
router.get('/account-statement', async (req, res) => {
  /* The document itself is built by services/accountStatement, which the
     investor portal renders from too. This route only decides WHOSE. */
  try {
    const { investor_id, from, to } = req.query;
    const data = await buildAccountStatement(pool, { investorId: investor_id, from, to });
    res.json(data);
  } catch (err) {
    if (err.code === 'BAD_REQUEST') return res.status(400).json({ error: err.message });
    if (err.code === 'NOT_FOUND')   return res.status(404).json({ error: err.message });
    console.error('[admin/account-statement]', err);
    res.status(500).json({ error: err.message });
  }
});

/* ─── POST /api/admin/backfill/investor-demographics ──────────────────────
   Backfills gender (from SA ID number) and heard_about_us (parsed from
   the notes column) for any investor missing those values.
   Safe to run multiple times — only rows where the column is NULL are touched.
   ─────────────────────────────────────────────────────────────────────────── */
router.post('/backfill/investor-demographics', async (req, res) => {
  try {
    const { rows: investors } = await pool.query(`
      SELECT id, id_number, notes, gender, heard_about_us
      FROM investors
      WHERE gender IS NULL OR heard_about_us IS NULL
    `);

    if (!investors.length) {
      return res.json({ gender_updated: 0, heard_updated: 0, message: 'Nothing to backfill' });
    }

    let genderUpdated = 0;
    let heardUpdated  = 0;

    for (const inv of investors) {
      let newGender = null;
      let newHeard  = null;

      // ── Derive gender from SA ID (13 digits, digit at index 6: 0-4 = Female, 5-9 = Male)
      if (inv.gender === null && inv.id_number) {
        const id = String(inv.id_number).replace(/\s/g, '');
        if (/^\d{13}$/.test(id)) {
          const d = parseInt(id[6], 10);
          newGender = d >= 5 ? 'Male' : 'Female';
        }
      }

      // ── Parse heard_about_us from notes column
      // Format written by signup: "... Heard: <value>. FICA docs: ..."
      // or "... Heard: other (<free text>). FICA docs: ..."
      if (inv.heard_about_us === null && inv.notes) {
        const match = inv.notes.match(/Heard:\s*([^.]+?)(?:\s*\.|$)/i);
        if (match) {
          newHeard = match[1].trim();
        }
      }

      if (newGender !== null || newHeard !== null) {
        await pool.query(
          `UPDATE investors
           SET gender         = COALESCE($2, gender),
               heard_about_us = COALESCE($3, heard_about_us)
           WHERE id = $1`,
          [inv.id, newGender, newHeard]
        );
        if (newGender !== null) genderUpdated++;
        if (newHeard  !== null) heardUpdated++;
      }
    }

    res.json({ gender_updated: genderUpdated, heard_updated: heardUpdated, total_checked: investors.length });
  } catch (err) {
    console.error('[admin/backfill/investor-demographics]', err);
    res.status(500).json({ error: err.message });
  }
});

/* ─── POST /api/admin/import/heard-about-us ───────────────────────────────
   Accepts the same `users` JSON array from the old platform export and
   ONLY updates heard_about_us for matching investors — nothing else is touched.
   Safe to run multiple times — COALESCE means existing values are never overwritten.
   ─────────────────────────────────────────────────────────────────────────── */
router.post('/import/heard-about-us', requireAuth, requireRole('admin', 'director'), async (req, res) => {
  try {
    const { users } = req.body;
    if (!Array.isArray(users) || !users.length) {
      return res.status(400).json({ error: 'Body must contain a non-empty `users` array' });
    }

    let updated = 0, skipped = 0, notFound = 0;

    for (const u of users) {
      const id = u.userAccountNumber;
      if (!id) { skipped++; continue; }

      const heard = (
        u.WhereDidYouHearAboutUs ||
        u.heardAboutUs || u.heard_about_us || u.howDidYouHearAboutUs ||
        u.how_did_you_hear || u.referralSource || u.referral_source ||
        u.acquisitionSource || u.acquisition_source || null
      );

      if (!heard) { skipped++; continue; }

      const { rowCount } = await pool.query(
        `UPDATE investors
         SET heard_about_us = $2
         WHERE id = $1 AND heard_about_us IS NULL`,
        [id, heard]
      );

      if (rowCount > 0) updated++;
      else skipped++;  // either not found or already had a value
    }

    await audit.log(req.user, 'import_heard_about_us', 'investors', null,
      { updated, skipped, total: users.length });

    res.json({ updated, skipped, total: users.length,
      message: `Updated heard_about_us for ${updated} investor(s). ${skipped} skipped (already set or no value in export).` });
  } catch (err) {
    console.error('[import/heard-about-us]', err);
    res.status(500).json({ error: err.message });
  }
});

/* ─── POST /api/admin/reverse/migration-demographics ──────────────────────
   Clears gender and heard_about_us for ALL investors, undoing what the
   re-import set. Does NOT restore other fields (notes, address, occupation)
   — those require a database backup restore if they were manually edited.
   ─────────────────────────────────────────────────────────────────────────── */
router.post('/reverse/migration-demographics', requireAuth, requireRole('admin', 'director'), async (req, res) => {
  try {
    const { rows } = await pool.query(`
      UPDATE investors
      SET heard_about_us = NULL
      WHERE heard_about_us IS NOT NULL
      RETURNING id
    `);
    const count = rows.length;
    await audit.log(req.user, 'reverse_migration_demographics', 'investors', null,
      { cleared: count });
    res.json({ cleared: count, message: `Cleared heard_about_us for ${count} investor(s).` });
  } catch (err) {
    console.error('[reverse/migration-demographics]', err);
    res.status(500).json({ error: err.message });
  }
});

/* ─── POST /api/admin/restore/investor-statuses ───────────────────────────
   Recovers kyc_status, fica_status, and investor status from tables that
   were NOT overwritten by the migration re-import:
     - kyc_documents: if any document is 'approved' → mark investor approved
     - investments + wallet: if investor has activity → mark status active
   Safe to run multiple times (only upgrades, never downgrades statuses).
   Body: { dry_run: true } — preview counts without writing
   ─────────────────────────────────────────────────────────────────────────── */
router.post('/restore/investor-statuses', async (req, res) => {
  try {
    const dryRun = !!req.body?.dry_run;

    // Count investors with approved KYC docs whose kyc/fica status is not yet approved
    const { rows: kycRows } = await pool.query(`
      SELECT i.id
      FROM investors i
      WHERE (COALESCE(i.kyc_status, '') <> 'approved' OR COALESCE(i.fica_status, '') <> 'approved')
        AND EXISTS (
          SELECT 1 FROM kyc_documents kd
          WHERE kd.investor_id = i.id AND kd.status = 'approved'
        )
    `);

    // Count investors with activity (positive wallet/investment) whose status is not active
    const { rows: statusRows } = await pool.query(`
      SELECT i.id
      FROM investors i
      WHERE COALESCE(i.status, '') <> 'active'
        AND (
          i.wallet_balance > 0
          OR i.total_invested > 0
          OR EXISTS (SELECT 1 FROM investments inv WHERE inv.investor_id = i.id)
          OR EXISTS (SELECT 1 FROM transactions tx WHERE tx.investor_id = i.id AND tx.status = 'completed')
        )
    `);

    let kycRestored = 0, statusRestored = 0;

    if (!dryRun) {
      // Restore kyc_status and fica_status from approved kyc_documents
      const { rowCount: kc } = await pool.query(`
        UPDATE investors i
        SET
          kyc_status       = 'approved',
          fica_status      = 'approved',
          fica_approved_at = COALESCE(i.fica_approved_at,
            (SELECT MAX(reviewed_at) FROM kyc_documents WHERE investor_id = i.id AND status = 'approved'),
            NOW()
          ),
          updated_at = NOW()
        WHERE (COALESCE(i.kyc_status, '') <> 'approved' OR COALESCE(i.fica_status, '') <> 'approved')
          AND ${require('../services/ficaReview').noOpenReviewSql('i')}
          AND EXISTS (
            SELECT 1 FROM kyc_documents kd
            WHERE kd.investor_id = i.id AND kd.status = 'approved'
          )
      `);
      kycRestored = kc;

      // Restore status to active for investors with any completed activity
      const { rowCount: sc } = await pool.query(`
        UPDATE investors i
        SET status = 'active', updated_at = NOW()
        WHERE COALESCE(i.status, '') <> 'active'
          AND (
            i.wallet_balance > 0
            OR i.total_invested > 0
            OR EXISTS (SELECT 1 FROM investments inv WHERE inv.investor_id = i.id)
            OR EXISTS (SELECT 1 FROM transactions tx WHERE tx.investor_id = i.id AND tx.status = 'completed')
          )
      `);
      statusRestored = sc;

      setImmediate(() => audit.log({
        actorId:    req.user.id,
        actorEmail: req.user.email,
        action:     'investors.restore_statuses',
        entityType: 'investors',
        description: `Restored investor statuses from KYC docs and activity: ${kycRestored} KYC/FICA restored, ${statusRestored} status set to active`,
        ip:         req.ip,
      }).catch(() => {}));
    } else {
      kycRestored  = kycRows.length;
      statusRestored = statusRows.length;
    }

    res.json({
      dry_run: dryRun,
      kyc_fica_restored: kycRestored,
      status_restored:   statusRestored,
      message: dryRun
        ? `Preview: ${kycRestored} investor(s) would have KYC/FICA restored, ${statusRestored} would be set active`
        : `Done: ${kycRestored} investor(s) had KYC/FICA restored from documents, ${statusRestored} had status set to active`,
    });
  } catch (err) {
    console.error('[restore/investor-statuses]', err);
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
