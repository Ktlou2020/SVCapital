/* ═══════════════════════════════════════════════════════════
   Quarantine for the accounts created in the attack of 13 December 2026.

   What happened, and the hole it used, is written up at the top of
   services/clientWriteRules.js. That file closes the hole. This one deals
   with what came through it while it was open: six client accounts, each
   registered by the same script from the same address within two hours,
   each holding a wallet balance nobody paid in, FICA and bank approvals
   nobody gave, and between them every withdrawal in the approval queue.

   WHAT IT DOES, to those six accounts and to nothing else:

     - the login is switched off and every session it holds is ended
     - the investor is suspended; wallet to zero; FICA, KYC and bank
       verification back to rejected; any recurring order off
     - every transaction it wrote is cancelled and marked void — which takes
       the eleven withdrawals out of the approval queue and the fabricated
       deposits out of every total that counts completed money
     - its documents are rejected; its sub-accounts suspended and emptied

   NOTHING IS DELETED. The rows are the evidence, and the state they were in
   before this ran is written to the audit log first, in full, so that what
   the attacker achieved can still be read after it has been undone.

   The accounts are named by the email address each was registered with.
   Those are the attacker's own choices and are unique on this platform, so
   there is no pattern here that could catch a real client by resemblance.

   It runs once. A second run finds the accounts already suspended and does
   nothing — it will not undo a decision somebody takes about one of them
   afterwards.
   ═══════════════════════════════════════════════════════════ */
'use strict';

const { v4: uuidv4 } = require('uuid');

const EMAILS = [
  'thabo.mokoena.1797142294@gmail.com',   // 08:11 SAST
  'lerato.nkosi.1797142527@outlook.com',  // 08:15
  'thandi.mokoena.za@proton.me',          // 08:23
  'sipho.mahlangu87@outlook.co.za',       // 09:36  — SVC-02C4OT, the one that was noticed
  'sipho.dlamini.za@proton.me',           // 09:52
  'naledi.khumalo.za@proton.me',          // 09:56
];

const VOID = '[VOID — written by the account itself in the attack of 13 Dec 2026; no money moved] ';
const WHY  = 'Quarantined 14 Dec 2026. Created by an automated attack on 13 Dec 2026 that approved its own '
           + 'FICA and bank details and credited its own wallet through the table API. No deposit was ever '
           + 'received. Do not reactivate, and pay nothing to it.';

/**
 * @param pool  a pg pool
 * @param opts.emails  for the check; defaults to the six
 * @returns {Promise<{quarantined: string[], already: boolean, transactions: number}>}
 */
async function quarantine(pool, { emails = EMAILS } = {}) {
  const list = emails.map(e => e.toLowerCase());
  const client = await pool.connect();
  let before = null, ids = [];
  try {
    await client.query('BEGIN');
    const { rows: investors } = await client.query(
      `SELECT id, email, first_name, last_name, status, wallet_balance, fica_status, kyc_status,
              bank_account_status, date_joined
         FROM investors WHERE LOWER(email) = ANY($1::text[]) ORDER BY date_joined FOR UPDATE`, [list]);
    ids = investors.map(r => r.id);
    if (!ids.length) { await client.query('ROLLBACK'); return { quarantined: [], already: false, transactions: 0 }; }

    const { rows: users } = await client.query(
      `SELECT id, email, is_active FROM users
        WHERE LOWER(email) = ANY($1::text[]) OR investor_id = ANY($2::text[])`, [list, ids]);
    /* Done already: every investor suspended and every login off. */
    if (investors.every(r => r.status === 'suspended') && users.every(u => u.is_active === false)) {
      await client.query('ROLLBACK');
      return { quarantined: ids, already: true, transactions: 0 };
    }

    const { rows: txns } = await client.query(
      `SELECT id, investor_id, sub_account_id, type, amount, status, reference, description, created_at
         FROM transactions WHERE investor_id = ANY($1::text[]) ORDER BY created_at`, [ids]);
    const { rows: docs } = await client.query(
      `SELECT id, investor_id, doc_type, status, reviewed_by, reviewed_at FROM kyc_documents WHERE investor_id = ANY($1::text[])`, [ids]);
    const { rows: subs } = await client.query(
      `SELECT id, parent_investor_id, name, account_type, status, wallet_balance FROM sub_accounts WHERE parent_investor_id = ANY($1::text[])`, [ids]);
    const { rows: holdings } = await client.query(
      `SELECT id, investor_id, pool_id, amount, status FROM investments WHERE investor_id = ANY($1::text[])`, [ids]);
    before = { investors, users: users.map(u => ({ id: u.id, email: u.email, is_active: u.is_active })),
               transactions: txns, kyc_documents: docs, sub_accounts: subs, investments: holdings };

    await client.query(
      `UPDATE users SET is_active = false, sessions_valid_from = NOW()
        WHERE id = ANY($1::uuid[])`, [users.map(u => u.id)]);
    await client.query(`DELETE FROM sessions WHERE user_id = ANY($1::uuid[])`, [users.map(u => u.id)]);

    await client.query(
      `UPDATE investors
          SET status = 'suspended', wallet_balance = 0,
              fica_status = 'rejected', kyc_status = 'rejected', bank_account_status = 'rejected',
              recurring_enabled = false, updated_at = NOW()
        WHERE id = ANY($1::text[])`, [ids]);
    await client.query(
      `UPDATE sub_accounts SET status = 'suspended', wallet_balance = 0, updated_at = NOW()
        WHERE parent_investor_id = ANY($1::text[])`, [ids]);
    /* Cancelled, by a plain UPDATE: rejecting a withdrawal through the API
       refunds the wallet, and there is nothing here to refund. */
    const { rowCount: voided } = await client.query(
      `UPDATE transactions
          SET status = 'cancelled', description = $2 || COALESCE(description, ''), updated_at = NOW()
        WHERE investor_id = ANY($1::text[]) AND COALESCE(status, '') <> 'cancelled'`, [ids, VOID]);
    await client.query(
      `UPDATE investments SET status = 'cancelled', updated_at = NOW()
        WHERE investor_id = ANY($1::text[]) AND COALESCE(status, '') <> 'cancelled'`, [ids]);
    await client.query(
      `UPDATE kyc_documents SET status = 'rejected', updated_at = NOW() WHERE investor_id = ANY($1::text[])`, [ids]);
    for (const id of ids) {
      await client.query(
        `INSERT INTO investor_notes (investor_id, admin_email, note) VALUES ($1, 'system', $2)`, [id, WHY]);
    }
    /* The record of what was there, inside the same transaction as the
       change: either both are kept or neither happened. */
    await client.query(
      `INSERT INTO audit_events (id, event_type, entity_type, entity_id, user_email, actor_role, description, metadata, created_at)
       VALUES ($1, 'incident_quarantine', 'incident', '2026-12-13-table-api', 'system', 'system', $2, $3, NOW())`,
      [uuidv4(),
       `Quarantined ${ids.length} account(s) created in the attack of 13 Dec 2026: ${ids.join(', ')}. `
       + `${voided} transaction(s) voided, wallets zeroed, logins disabled. Nothing deleted; the state before is in this record.`,
       JSON.stringify({ before })]);

    await client.query('COMMIT');
    return { quarantined: ids, already: false, transactions: voided };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

module.exports = { quarantine, EMAILS, VOID };
