'use strict';
/* ─────────────────────────────────────────────────────────────────────────
   transactionReversal — changing the status of a transaction that has
   already completed, when it was a mistake.

   ASKED FOR BY A DIRECTOR, with the Transactions page in hand: "Give me the
   ability to change the status once it has been completed in case a mistake
   is made." The example was a client credited R43 000 twice by two members
   of staff, and then debited R43 000 by a third entry to put the wallet
   right — three rows, all reading COMPLETED, for one deposit.

   ── WHAT A STATUS IS ────────────────────────────────────────────────────

   "Completed" is not a label. Every figure on this platform that is built
   from transactions — a client's statement, the opening balance on it, the
   ledger-gap report, the totals on the console — reads `status =
   'completed'` as "this row moved money". And the wallet has ALREADY moved:
   almost every write path applies its effect to wallet_balance as it writes
   the row (see services/ledger.js).

   So a completed row's status cannot simply be changed. Flip a mistaken
   R43 000 deposit to "failed" and the statement stops counting it while the
   wallet still holds it: the client's statement no longer ties, and the
   money is still there to be withdrawn. The tables API allowed exactly that
   — it has always let staff PATCH a status — and the console only never
   offered it. The status and the wallet have to move TOGETHER, in one
   database transaction, or not at all. That is what this is.

   ── WHAT IT DOES ────────────────────────────────────────────────────────

   reverse():   completed → reversed. The row's effect on the wallet is
                undone (a deposit is taken back out, a debit is put back),
                and the row stays on the ledger marked reversed, with who
                did it, when and why. It is not deleted and no second row is
                written: a reversed row counts for nothing anywhere, because
                everything counts completed rows only.

   reinstate(): reversed → completed. The opposite, for a reversal that was
                itself the mistake.

   ── WHAT IT REFUSES, AND WHY EACH ───────────────────────────────────────

   · Anything but a deposit or a debit. Those two are the rows whose ONLY
     effect was on a wallet. An investment also made an investment record
     and moved a pool's total; a withdrawal sent money to a bank; a payout,
     a fee, a gift and a transfer each have another half somewhere. Undoing
     the wallet half of one of those would leave the other half standing,
     which is a worse mistake than the one being corrected. Each has, or
     needs, its own way back.

   · A card payment (a row a gateway put here). The money is at Paystack.
     It comes back by a refund there, and the platform records that itself
     when Paystack says so — services/reversals.js.

   · A reversal the wallet cannot cover. If the client has since invested
     or withdrawn the money, taking it back would drive the wallet below
     zero. A negative wallet is a number no screen here can explain, so it
     says what the wallet holds and stops. What is owed is then a decision
     for a person, not something to invent an overdraft for.

   · A reversal with no reason. This moves client money with no business
     event behind it, exactly as a balance override does.
   ───────────────────────────────────────────────────────────────────────── */

const audit = require('./audit');

const round2 = n => Math.round((Number(n) || 0) * 100) / 100;
const rand   = n => 'R' + round2(n).toFixed(2);

/* The sign of each reversible type's effect on the wallet it was written
   against. The amount is read through Math.abs: an override debit stores
   its amount negative and a deposit stores it positive, and the TYPE is
   what says which way the money went. */
const EFFECT = { deposit: +1, debit: -1 };

const MIN_REASON = 5, MAX_REASON = 500;

class ReversalError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code || 'refused';
  }
}

/* The signed amount this row put into (or, negative, took out of) its
   wallet while it was completed. */
function walletEffect(txn) {
  const sign = EFFECT[String((txn && txn.type) || '')];
  if (!sign) return 0;
  return round2(sign * Math.abs(Number(txn.amount) || 0));
}

/* Why this row's status cannot be changed here, or null if it can. The
   console draws its control from the same rule (admin.js _txnStatusMove),
   and this is the one that is enforced. `to` is 'reversed' or 'completed'. */
function refusal(txn, to) {
  if (!txn) return new ReversalError(404, 'Transaction not found.', 'not_found');
  const status = String(txn.status || '');
  const type = String(txn.type || '');

  if (!EFFECT[type]) {
    return new ReversalError(409,
      `A ${type.replace(/_/g, ' ') || 'transaction of this kind'} cannot be reversed here. `
      + 'Only a deposit or a wallet debit can: those are the rows whose only effect was on a wallet. '
      + 'An investment, withdrawal, payout, fee, gift or transfer has another half elsewhere, '
      + 'and undoing the wallet alone would leave that half standing.', 'type');
  }
  if (txn.gateway) {
    return new ReversalError(409,
      `This is a card payment taken through ${txn.gateway}. The money is with them, so it is `
      + 'given back by a refund there; the platform records the reversal itself when they confirm it.',
      'gateway');
  }
  if (!txn.investor_id) {
    return new ReversalError(409, 'This transaction names no investor, so there is no wallet to correct.', 'no_wallet');
  }
  if (to === 'reversed' && status !== 'completed') {
    return new ReversalError(409,
      status === 'reversed' ? 'This transaction has already been reversed.'
        : `Only a completed transaction can be reversed; this one is ${status || 'pending'}.`,
      'status');
  }
  if (to === 'completed' && status !== 'reversed') {
    return new ReversalError(409,
      status === 'completed' ? 'This transaction is already completed.'
        : `Only a reversed transaction can be put back; this one is ${status || 'pending'}.`,
      'status');
  }
  return null;
}

function cleanReason(reason) {
  const text = String(reason == null ? '' : reason).replace(/\s+/g, ' ').trim();
  if (text.length < MIN_REASON) {
    throw new ReversalError(400,
      'Say why. This moves a client\'s money with no deposit or withdrawal behind it, '
      + 'and the reason is the only record of what the mistake was.', 'reason');
  }
  return text.slice(0, MAX_REASON);
}

/* One move, both directions. `to` is the status the row is being given. */
async function _move(pool, { id, to, reason, actor }) {
  if (!id) throw new ReversalError(400, 'A transaction id is required.', 'id');
  const why = cleanReason(reason);
  const by  = (actor && (actor.email || actor.id)) || 'staff';

  const client = await pool.connect();
  let out;
  try {
    await client.query('BEGIN');

    /* The row first, locked: two people pressing the button at once must not
       both find it completed and both take the money back. */
    const { rows: [txn] } = await client.query(
      `SELECT id, investor_id, sub_account_id, type, amount, status, reference,
              description, gateway, notes
         FROM transactions WHERE id = $1 FOR UPDATE`, [id]);
    const no = refusal(txn, to);
    if (no) throw no;

    /* The wallet this row was written against — the sub-account's when it
       names one, never both. Locked, so a withdrawal or an investment
       landing at the same moment cannot spend the balance between reading
       it and changing it. */
    let owner, before, ownerName;
    if (txn.sub_account_id) {
      const { rows: [sa] } = await client.query(
        'SELECT id, name, status, wallet_balance FROM sub_accounts WHERE id = $1 FOR UPDATE',
        [txn.sub_account_id]);
      if (!sa) throw new ReversalError(409, 'The sub-account this was paid into no longer exists.', 'no_wallet');
      /* Closing a sub-account sweeps its wallet and settles it. */
      if (sa.status === 'closed') {
        throw new ReversalError(409,
          `${sa.name} is closed. Closing a sub-account sweeps its wallet and settles what was in it, `
          + 'so there is nothing here left to correct.', 'closed');
      }
      owner = { kind: 'sub_account', table: 'sub_accounts', id: sa.id };
      before = round2(sa.wallet_balance); ownerName = sa.name;
    } else {
      const { rows: [inv] } = await client.query(
        'SELECT id, first_name, last_name, wallet_balance FROM investors WHERE id = $1 FOR UPDATE',
        [txn.investor_id]);
      if (!inv) throw new ReversalError(409, 'The investor this belongs to no longer exists.', 'no_wallet');
      owner = { kind: 'investor', table: 'investors', id: inv.id };
      before = round2(inv.wallet_balance);
      ownerName = [inv.first_name, inv.last_name].filter(Boolean).join(' ').trim() || inv.id;
    }

    /* Reversing takes the row's effect away; putting it back applies it. */
    const effect = walletEffect(txn);
    const delta  = to === 'reversed' ? round2(-effect) : effect;
    const after  = round2(before + delta);

    if (after < 0) {
      const taking = rand(Math.abs(delta));
      throw new ReversalError(409,
        `${ownerName}'s wallet holds ${rand(before)} and this would take ${taking} out of it. `
        + (to === 'reversed'
            ? 'The money has already been used — invested or withdrawn — so it cannot be taken back from the wallet.'
            : 'The wallet no longer holds enough for this debit to stand.')
        + ' Nothing was changed.', 'insufficient');
    }

    /* `owner.table` is one of two literals set above, never input. */
    await client.query(
      `UPDATE ${owner.table} SET wallet_balance = wallet_balance + $1, updated_at = NOW() WHERE id = $2`,
      [delta, owner.id]);

    /* The history of the row stays ON the row, in the staff-only notes, so
       it survives being reversed and put back again. */
    const stamp = `[${new Date().toISOString().slice(0, 16).replace('T', ' ')} `
      + `${to === 'reversed' ? 'reversed' : 'put back to completed'} by ${by}: ${why}]`;
    const notes = [txn.notes, stamp].filter(Boolean).join('\n');

    const { rowCount } = to === 'reversed'
      ? await client.query(
          `UPDATE transactions
              SET status = 'reversed', reversed_at = NOW(), reversed_by = $2,
                  reversal_reason = $3, notes = $4, updated_at = NOW()
            WHERE id = $1 AND status = 'completed'`, [txn.id, by, why, notes])
      : await client.query(
          `UPDATE transactions
              SET status = 'completed', reversed_at = NULL, reversed_by = NULL,
                  reversal_reason = NULL, notes = $2, updated_at = NOW()
            WHERE id = $1 AND status = 'reversed'`, [txn.id, notes]);
    /* The lock above makes this unreachable; if it is ever reached the
       wallet must not have moved for a row that did not. */
    if (rowCount !== 1) throw new ReversalError(409, 'The transaction changed while this was being done. Nothing was changed; reload and try again.', 'raced');

    await client.query('COMMIT');
    out = { id: txn.id, status: to, type: txn.type, reference: txn.reference,
            amount: round2(Math.abs(Number(txn.amount) || 0)),
            investorId: txn.investor_id, subAccountId: txn.sub_account_id || null,
            wallet: { owner: owner.kind, id: owner.id, name: ownerName, before, after, moved: delta },
            reason: why, by };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  /* After the commit, so the audit trail never describes a change the
     database rolled back. Awaited by the caller's response only loosely:
     the row itself already carries who and why. */
  audit.log({
    actorId: actor && actor.id, actorEmail: actor && actor.email, actorRole: actor && actor.role,
    action: to === 'reversed' ? 'transaction.reversed' : 'transaction.reinstated',
    entityType: 'transactions', entityId: out.id,
    description: `${by} ${to === 'reversed' ? 'reversed' : 'put back to completed'} the ${out.type} of `
      + `${rand(out.amount)} (${out.reference || out.id}) for ${out.wallet.name}. `
      + `Wallet ${rand(out.wallet.before)} → ${rand(out.wallet.after)}. Reason: ${why}`,
    ip: actor && actor.ip,
  }).catch(() => {});

  return out;
}

const reverse   = (pool, args) => _move(pool, { ...args, to: 'reversed' });
const reinstate = (pool, args) => _move(pool, { ...args, to: 'completed' });

module.exports = { reverse, reinstate, refusal, walletEffect, ReversalError, EFFECT, MIN_REASON };
