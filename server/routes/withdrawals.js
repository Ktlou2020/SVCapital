/* ═══════════════════════════════════════════════════════
   Withdrawal Approval Workflow
   POST /api/withdrawals/request           — investor
   POST /api/withdrawals/:txId/approve     — admin | director
   POST /api/withdrawals/:txId/reject      — admin | director
   ═══════════════════════════════════════════════════════ */
'use strict';

const router       = require('express').Router();
const pool         = require('../db/pool');
const { requireAuth, requireRole } = require('../middleware/auth');
const access = require('../services/withdrawalAccess');
const emailService = require('../services/email');
const smsService   = require('../services/sms');
const audit        = require('../services/audit');
const { recordTransaction, actorFromRequest } = require('../services/ledger');
const FOREIGN      = require('../services/foreignInvestor');

/* Lazy-load push service and SSE broadcast */
let _broadcast = null;
function getBroadcast() {
  if (!_broadcast) { try { _broadcast = require('./events').broadcast; } catch (_) {} }
  return _broadcast;
}
let _push = null;
function getPush() {
  if (!_push) { try { _push = require('../services/pushService'); } catch (_) {} }
  return _push;
}

/* ─── POST /api/withdrawals/request ─── */
router.post('/request', requireAuth, async (req, res) => {
  try {
    const investorId = req.user.investorId || req.user.investor_id;
    if (!investorId) {
      return res.status(403).json({ error: 'This endpoint is only available to investor accounts.' });
    }

    const { amount, bank_account_number, bank_name, notes, sub_account_id,
            payout_currency } = req.body;
    /* An account whose email address nobody has confirmed pays nothing
       out. Everything about a withdrawal is told to that address. */
    {
      const _unconfirmed = await require('../services/emailConfirm').refusal(pool, req.user.id);
      if (_unconfirmed) return res.status(_unconfirmed.status).json({ error: _unconfirmed.error, code: _unconfirmed.code });
    }
    /* Whole cents, and a number: Infinity is not NaN. */
    const numAmount = Math.round(parseFloat(amount) * 100) / 100;
    if (!amount || !Number.isFinite(numAmount) || numAmount <= 0) {
      return res.status(400).json({ error: 'amount must be a positive number.' });
    }

    const reference = 'WD-' + require('crypto').randomUUID().replace(/-/g, '').slice(0, 12).toUpperCase();

    // ── Sub-account withdrawal ──────────────────────────────────────────────
    if (sub_account_id) {
      const client = await pool.connect();
      let investor;
      /* Declared out here so it survives the transaction block: the people
         who approved this are told after the commit, not inside it. */
      let _spentAuthority = null;
      let _reconcileStokvel = null;
      try {
        await client.query('BEGIN');

        const { rows: [saRow] } = await client.query(
          'SELECT * FROM sub_accounts WHERE id=$1 AND parent_investor_id=$2 FOR UPDATE',
          [sub_account_id, investorId]
        );
        if (!saRow) {
          await client.query('ROLLBACK');
          return res.status(404).json({ error: 'Sub-account not found or does not belong to you.' });
        }
        /* An account that has been closed or frozen pays nothing out. */
        if (['closed', 'suspended'].includes(String(saRow.status || ''))) {
          await client.query('ROLLBACK');
          return res.status(409).json({ error: saRow.status === 'closed'
            ? `${saRow.name} has been closed.`
            : `${saRow.name} is suspended \u2014 please contact SV Capital.` });
        }
        /* The same question, asked of the account rather than of its
           owner: a sub-account's documents are its own. The message now
           names it, because "your FICA verification" sent the owner to
           their own screen, where there was nothing to fix. */
        const _saRefusal = access.ficaRefusal(saRow, { accountName: saRow.name });
        if (_saRefusal) {
          await client.query('ROLLBACK');
          return res.status(403).json({ error: _saRefusal });
        }
        /* WHERE IT GOES. A group's destination is the one its signatories
           approved, and the mandate below holds it to that. Every other
           account pays to its own verified bank account — the one on the
           row — and to nowhere the request names. The portal has always
           refused to open this screen without one; the route took the
           request's word for both the account and its having been checked. */
        const _isGroup = saRow.account_type === 'stokvel';
        if (!_isGroup && (String(saRow.sa_bank_status || '') !== 'approved' || !saRow.sa_bank_number)) {
          await client.query('ROLLBACK');
          return res.status(403).json({ error: `The bank account for ${saRow.name} has not been verified yet. Withdrawals open once it has been approved.` });
        }
        const _destName   = _isGroup ? bank_name           : saRow.sa_bank_name;
        const _destNumber = _isGroup ? bank_account_number : saRow.sa_bank_number;
        if (parseFloat(saRow.wallet_balance) < numAmount) {
          await client.query('ROLLBACK');
          return res.status(400).json({ error: `Insufficient sub-account wallet balance. Available: R${parseFloat(saRow.wallet_balance).toFixed(2)}.` });
        }

        /* ── The mandate ────────────────────────────────────────────────
           Everything above this point asked whether the caller owns the
           sub-account. For a stokvel that is the wrong question: the
           chairperson owns it, and "the chairperson can empty it alone" is
           the fear the whole product exists to answer.

           So a stokvel withdrawal must quote an authority the signatories
           granted, and the authority must match what is about to happen —
           the amount AND the destination. Approving a sum and letting the
           carrier choose where it lands is not a mandate.

           The request is consumed inside this transaction, so one authority
           cannot fund two withdrawals even if both are sent at once; the
           FOR UPDATE below is what makes that true rather than likely.
           ────────────────────────────────────────────────────────────── */
        if (saRow.account_type === 'stokvel') {
          /* The mandate. Everything above asked whether the caller owns the
             sub-account; for a stokvel that is the wrong question, because
             the chairperson owns it and "the chairperson can empty it
             alone" is the fear the product exists to answer.

             The matching lives in services/stokvelMandate so the investment
             gate in routes/tables.js cannot drift from this one — two
             answers to "is this authorised" is one answer too many. */
          const mandate = require('../services/stokvelMandate');
          const { authority, error } = await mandate.authorityFor(
            client, saRow, req.body.authority_id,
            { kind: 'withdrawal', amount: numAmount, bankAccount: bank_account_number });
          if (error) {
            await client.query('ROLLBACK');
            return res.status(/No such authority/.test(error) ? 404 : 403).json({ error });
          }
          await mandate.consume(client, authority, reference);
          /* Remembered for after the commit. The signatories are told the
             authority they granted has been spent, and on what — an
             approval nobody hears the end of asks them to trust the
             platform rather than to authorise something, and this is also
             the only chance anyone has to notice an authority used in a way
             they did not expect while it is still recent. */
          _spentAuthority = authority.id;
          _reconcileStokvel = sub_account_id;
        }

        const description = `Sub-account withdrawal (${saRow.name})${_destName ? ` to ${_destName}` : ''}${_destNumber ? ` (${_destNumber})` : ''}`;
        /* Stamped now, honoured later. Wallets bear interest and notice is
           what pays for it; a set withdrawal date raises the floor further.
           Writing it on the row means a later change to the notice setting
           cannot move a date this client has already been given. */
        const saAvailableAt = await access.availableAt(client, saRow);
        await recordTransaction(client, {
          investorId, subAccountId: sub_account_id, type: 'withdrawal',
          amount: numAmount, status: 'pending', reference, description,
          notes: notes || null, availableAt: saAvailableAt,
        }, actorFromRequest(req));
        await client.query(
          'UPDATE sub_accounts SET wallet_balance = wallet_balance - $1, updated_at = NOW() WHERE id = $2',
          [numAmount, sub_account_id]
        );
        if (_reconcileStokvel) {
          /* The money has left the group wallet; the share ledger has to
             hear about it in the same transaction. A withdrawal approved by
             the signatories is spent on the group's behalf, so it is a cost
             shared pro-rata — unless it was an exit settlement, which
             writes its own payout allocation and never reaches here. */
          try {
            await require('../services/stokvelShares')
              .reconcile(client, _reconcileStokvel, { reason: 'Group withdrawal', reference });
          } catch (e) { console.warn('[withdrawals] stokvel reconcile failed:', e.message); }
        }
        await client.query('COMMIT');

        if (_spentAuthority) {
          let n = null;
          try { n = require('../services/stokvelNotify'); } catch (_) {}
          if (n) n.spent({ groupId: sub_account_id, authorityId: _spentAuthority, reference })
                  .catch(e => console.warn('[withdrawals] notify failed:', e.message));
        }

        const { rows: [invRow] } = await pool.query('SELECT * FROM investors WHERE id=$1', [investorId]).catch(() => ({ rows: [] }));
        investor = invRow;
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
      if (investor) {
        setImmediate(() => emailService.sendWithdrawalRequested(investor, { amount: numAmount, reference })
          .catch(err => console.error('[email] sendWithdrawalRequested (SA) failed:', err.message)));
      }
      return res.json({ success: true, reference });
    }

    // ── Investor wallet withdrawal ──────────────────────────────────────────
    /* Written once the client's own row has been read: the destination is
       the verified account on file, not one the request names. */
    let description;

    // Use a serializable transaction + FOR UPDATE to prevent double-spend race conditions
    const client = await pool.connect();
    let investor;
    try {
      await client.query('BEGIN');

      const { rows: [row] } = await client.query(
        /* withdrawal_date is in the list because the access terms are
           decided from this row. It was not, and the effect was silent: a
           client who had committed their money until a date got the
           ordinary 48 hours instead, because an absent column reads as no
           date rather than as a missing one. */
        'SELECT id, first_name, last_name, email, wallet_balance, fica_status, kyc_status, status, withdrawal_date, '
        + 'bank_name, bank_account_number, bank_account_status, '
        + 'residency_status, country_of_residence, foreign_bank_name, foreign_bank_country, '
        + 'foreign_swift_bic, foreign_iban, foreign_account_number, foreign_payout_currency '
        + 'FROM investors WHERE id = $1 FOR UPDATE',
        [investorId]
      );
      if (!row) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'Investor record not found.' });
      }
      investor = row;

      /* THE ONE QUESTION. This read fica='approved' OR kyc='verified' and
         so refused a client whose documents were approved, because that
         writes kyc='approved' and this line did not accept it. The portal
         posts here, so the strictest of the three gates was the live one.
         See ficaCleared in services/withdrawalAccess. */
      const _ficaRefusal = access.ficaRefusal(investor);
      if (_ficaRefusal) {
        await client.query('ROLLBACK');
        return res.status(403).json({ error: _ficaRefusal });
      }

      /* A VERIFIED ACCOUNT, AND THAT ONE. The portal will not open the
         withdrawal screen until the bank account has been approved; this
         route asked only about FICA, and wrote down whatever bank name and
         account number the request carried. Somebody holding a client's
         session could ask for the wallet to be paid to an account of their
         own, and the request in the approval queue would say so in the
         same words as a genuine one. */
      if (String(investor.bank_account_status || '') !== 'approved') {
        await client.query('ROLLBACK');
        return res.status(403).json({
          error: 'Your bank account has not been verified yet. Withdrawals open once it has been approved.',
          code: 'bank_not_verified' });
      }
      description = `Withdrawal request${investor.bank_name ? ` to ${investor.bank_name}` : ''}`
        + `${investor.bank_account_number ? ` (${investor.bank_account_number})` : ''}`;

      if (parseFloat(investor.wallet_balance) < numAmount) {
        await client.query('ROLLBACK');
        return res.status(400).json({
          error: `Insufficient wallet balance. Available: R${parseFloat(investor.wallet_balance).toFixed(2)}.`,
        });
      }

      const availableAt = await access.availableAt(client, investor);
      /* ── Paying a non-resident ──────────────────────────────────────
       * The process says the investor chooses the payout currency and the
       * payment goes out under BOP 510/02. Both are recorded ON THE ROW,
       * because the instruction given to the bank has to be reconstructable
       * from the transaction months later — a currency agreed in an email is
       * not a record of what was paid.
       *
       * The CODE is not a choice: a disinvestment by a non-resident is that
       * category, and offering a box to type one in is how it becomes
       * something else. Resident withdrawals carry neither field. */
      const _foreign = FOREIGN.isNonResident(row);
      const _payoutCurrency = _foreign
        ? String(payout_currency || row.foreign_payout_currency || 'ZAR').trim().toUpperCase().slice(0, 3)
        : null;

      await recordTransaction(client, {
        investorId, type: 'withdrawal', amount: numAmount, status: 'pending',
        reference,
        description: _foreign
          ? `${description} — ${_payoutCurrency}, ${FOREIGN.bopLabel(FOREIGN.BOP_OUTFLOW)}`
          : description,
        notes: notes || null, availableAt,
        bopCategory: _foreign ? FOREIGN.bopLabel(FOREIGN.BOP_OUTFLOW) : null,
        payoutCurrency: _payoutCurrency,
      }, actorFromRequest(req));

      await client.query(
        'UPDATE investors SET wallet_balance = wallet_balance - $1, updated_at = NOW() WHERE id = $2',
        [numAmount, investorId]
      );

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }

    // Fire-and-forget email + SSE broadcast
    setImmediate(() => {
      emailService.sendWithdrawalRequested(investor, { amount: numAmount, reference })
        .catch(err => console.error('[email] sendWithdrawalRequested failed:', err.message));
      try {
        const bcast = getBroadcast();
        if (bcast) bcast('withdrawal_requested', {
          investor_name: `${investor.first_name || ''} ${investor.last_name || ''}`.trim(),
          amount: numAmount,
          reference,
        });
      } catch (_) {}
    });

    res.json({ success: true, reference });
  } catch (err) {
    console.error('/withdrawals/request error:', err.message);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

/* ─── POST /api/withdrawals/:txId/approve ─── */
router.post('/:txId/approve', requireAuth, requireRole('admin', 'director'), async (req, res) => {
  try {
    const { txId } = req.params;

    let tx, investor;
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      // Lock the row and guard against concurrent approvals
      const { rows } = await client.query(
        `SELECT * FROM transactions WHERE id = $1 AND type = 'withdrawal' AND status = 'pending' FOR UPDATE`,
        [txId]
      );
      if (!rows[0]) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'Withdrawal not found or already processed' });
      }
      tx = rows[0];

      /* Notice is only notice if it is checked when the money would move.
         Refused rather than silently deferred: an admin pressing approve
         should be told the date, not left wondering why nothing happened.
         Reject is deliberately NOT gated — a client who changes their mind
         should not have to wait out a notice period to do it. */
      const tooEarly = access.blockedUntil(tx.available_at);
      if (tooEarly) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: tooEarly });
      }

      const { rows: [invRow] } = await client.query(
        `SELECT id, email, first_name, last_name, phone, bank_name FROM investors WHERE id = $1`,
        [tx.investor_id]
      );
      if (!invRow) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'Investor record not found.' });
      }
      investor = invRow;

      // Mark as completed with status guard
      await client.query(
        `UPDATE transactions SET status = 'completed', updated_at = NOW() WHERE id = $1 AND status = 'pending'`,
        [txId]
      );

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }

    // Fire-and-forget notifications
    setImmediate(async () => {
      try {
        await emailService.sendWithdrawalProcessed(investor, {
          amount: tx.amount, reference: tx.reference, bankName: investor.bank_name || null,
        });
      } catch (err) { console.error('[email] sendWithdrawalProcessed failed:', err.message); }
      try {
        await smsService.sendWithdrawalProcessed(investor.phone, investor.first_name, tx.amount);
      } catch (err) { console.error('[sms] sendWithdrawalProcessed failed:', err.message); }
      try {
        const ps = getPush();
        if (ps && investor.id) {
          await ps.sendPushToInvestor(investor.id, {
            title: 'Withdrawal processed',
            body:  `R${Number(tx.amount).toLocaleString('en-ZA')} has been sent to your bank account.`,
            url:   '/portal/',
            tag:   'withdrawal.approved',
          });
        }
      } catch (err) { console.error('[push] withdrawal.approved failed:', err.message); }
    });

    // Audit
    setImmediate(() => audit.log({
      actorId:    req.user.id,
      actorEmail: req.user.email,
      action:     'withdrawal.approved',
      entityType: 'transactions',
      entityId:   txId,
      description: `Withdrawal ${tx.reference} (R${tx.amount}) approved for investor ${tx.investor_id}`,
      ip:         req.ip,
    }).catch(() => {}));

    res.json({ success: true });
  } catch (err) {
    console.error('/withdrawals/:txId/approve error:', err.message);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

/* ─── POST /api/withdrawals/:txId/reject ─── */
router.post('/:txId/reject', requireAuth, requireRole('admin', 'director'), async (req, res) => {
  try {
    const { txId } = req.params;
    const { reason } = req.body;

    let tx, investor;
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      // Lock the row and guard against concurrent rejections
      const { rows } = await client.query(
        `SELECT * FROM transactions WHERE id = $1 AND type = 'withdrawal' AND status = 'pending' FOR UPDATE`,
        [txId]
      );
      if (!rows[0]) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'Withdrawal not found or already processed' });
      }
      tx = rows[0];

      const { rows: [invRow] } = await client.query(
        `SELECT id, email, first_name, last_name, phone FROM investors WHERE id = $1`,
        [tx.investor_id]
      );
      if (!invRow) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'Investor record not found.' });
      }
      investor = invRow;

      // Mark as rejected and store reason with status guard
      await client.query(
        `UPDATE transactions SET status = 'rejected', notes = $1, updated_at = NOW() WHERE id = $2 AND status = 'pending'`,
        [reason || null, txId]
      );

      // Refund wallet — use absolute value in case amount is stored as negative
      await client.query(
        'UPDATE investors SET wallet_balance = wallet_balance + $1, updated_at = NOW() WHERE id = $2',
        [Math.abs(parseFloat(tx.amount)), tx.investor_id]
      );

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }

    // Fire-and-forget notifications
    setImmediate(async () => {
      try {
        await emailService.sendWithdrawalRejected(investor, {
          amount: tx.amount, reference: tx.reference, reason: reason || null,
        });
      } catch (err) { console.error('[email] sendWithdrawalRejected failed:', err.message); }
      try {
        await smsService.sendWithdrawalRejected(investor.phone, investor.first_name, tx.amount);
      } catch (err) { console.error('[sms] sendWithdrawalRejected failed:', err.message); }
      try {
        const ps = getPush();
        if (ps && investor.id) {
          await ps.sendPushToInvestor(investor.id, {
            title: 'Withdrawal request declined',
            body:  `Your withdrawal of R${Number(tx.amount).toLocaleString('en-ZA')} was declined. Funds returned to your wallet.`,
            url:   '/portal/',
            tag:   'withdrawal.rejected',
          });
        }
      } catch (err) { console.error('[push] withdrawal.rejected failed:', err.message); }
    });

    // Audit
    setImmediate(() => audit.log({
      actorId:    req.user.id,
      actorEmail: req.user.email,
      action:     'withdrawal.rejected',
      entityType: 'transactions',
      entityId:   txId,
      description: `Withdrawal ${tx.reference} (R${tx.amount}) rejected for investor ${tx.investor_id}. Reason: ${reason || 'none'}`,
      ip:         req.ip,
    }).catch(() => {}));

    res.json({ success: true });
  } catch (err) {
    console.error('/withdrawals/:txId/reject error:', err.message);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

module.exports = router;
