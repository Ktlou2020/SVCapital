/* ═══════════════════════════════════════════════════════════════════════
   Removing sign-ups that were never confirmed

   A sign-up whose link is never opened is a client record, a login and
   perhaps four identity documents, kept for an address nobody has shown to
   be anybody's. The link dies after three days (services/emailConfirm); so
   does the sign-up. That is the answer to "ghost accounts" that does not
   depend on anybody noticing them, and it is also what the privacy law asks
   for: documents nobody is going to act on are not kept.

   WHAT IS REMOVED is only what could not be anything else:

     · made by the public form, under the confirm-first rule (signup_gated);
     · still unconfirmed, and older than signupGate.REMOVE_AFTER_HOURS;
     · NO MONEY HAS EVER MOVED. A wallet above zero, any transaction, any
       investment, a sub-account, a seat in a group — any one of those and it
       is left exactly as it is, for a person to look at. A sign-up that
       began from a gift link can hold money before it is confirmed, and
       money is never deleted by a timer.

   An account from before the rule is never touched, confirmed or not.

   Each removal is one transaction and is written to the audit log first —
   the id, the address and when it signed up — because the row that would
   have said so is about to be gone. Nothing here sends anything.

   At most MAX_PER_RUN in one run. A night that finds more than that has
   found something else, and should be looked at before it is cleared.
   ═══════════════════════════════════════════════════════════════════════ */
'use strict';

const signupGate = require('./signupGate');
const audit      = require('./audit');

const MAX_PER_RUN = 200;

/* Rows held under a client id with no foreign key to take them along. */
const BY_INVESTOR = ['invest_funnel_events', 'investment_waitlist', 'investor_notes',
                     'investor_statements', 'investment_agreements'];
const BY_USER     = ['sessions', 'password_reset_tokens', 'user_login_events'];

/* Why a sign-up is being kept, or null if nothing holds it. */
const HELD_SQL = `
  CASE
    WHEN i.id IS NULL THEN NULL
    /* Suspended by a person, who may want it kept as it is: evidence. */
    WHEN i.status = 'suspended' THEN 'suspended by staff'
    WHEN COALESCE(i.wallet_balance, 0) <> 0 THEN 'holds money'
    WHEN EXISTS (SELECT 1 FROM transactions t WHERE t.investor_id = i.id) THEN 'has a transaction'
    WHEN EXISTS (SELECT 1 FROM investments v WHERE v.investor_id = i.id) THEN 'has an investment'
    WHEN EXISTS (SELECT 1 FROM sub_accounts s WHERE s.parent_investor_id = i.id) THEN 'has a sub-account'
    WHEN EXISTS (SELECT 1 FROM stokvel_members m WHERE m.investor_id = i.id) THEN 'belongs to a group'
    ELSE NULL
  END`;

/* Every sign-up still waiting, newest first, with when it will be removed
   and what (if anything) is keeping it. For the console. */
async function waiting(db, { now } = {}) {
  const at = now ? new Date(now) : new Date();
  const { rows } = await db.query(
    `SELECT u.id AS user_id, u.email, u.first_name, u.last_name, u.created_at, u.signup_ip,
            u.email_confirm_sent_at, u.email_confirm_sends,
            i.id AS investor_id, i.phone,
            (SELECT COUNT(*)::int FROM kyc_documents k WHERE k.investor_id = i.id) AS documents,
            ${HELD_SQL} AS held
       FROM users u
       LEFT JOIN investors i ON i.id = u.investor_id
      WHERE ${signupGate.waitingSQL('u')}
      ORDER BY u.created_at DESC
      LIMIT 500`);
  return rows.map(r => {
    const removeAt = new Date(new Date(r.created_at).getTime() + signupGate.REMOVE_AFTER_HOURS * 3600 * 1000);
    return { ...r, remove_at: r.held ? null : removeAt, overdue: !r.held && removeAt <= at };
  });
}

async function removeOne(db, row) {
  const client = db.connect ? await db.connect() : db;
  const own = !!db.connect;
  try {
    await client.query('BEGIN');
    /* Asked again, inside the transaction and with the row locked: a link
       opened a second ago, or a gift claimed, must win. */
    const { rows: [still] } = await client.query(
      `SELECT u.id, ${HELD_SQL} AS held
         FROM users u LEFT JOIN investors i ON i.id = u.investor_id
        WHERE u.id = $1 AND ${signupGate.waitingSQL('u')}
        FOR UPDATE OF u`, [row.user_id]);
    if (!still || still.held) { await client.query('ROLLBACK'); return false; }

    for (const t of BY_USER) await client.query(`DELETE FROM ${t} WHERE user_id::text = $1`, [String(row.user_id)]);
    if (row.investor_id) {
      for (const t of BY_INVESTOR) await client.query(`DELETE FROM ${t} WHERE investor_id = $1`, [row.investor_id]);
    }
    await client.query('DELETE FROM users WHERE id = $1', [row.user_id]);
    /* Documents, tickets, consents and the rest go with the client record
       by their own foreign keys. */
    if (row.investor_id) await client.query('DELETE FROM investors WHERE id = $1', [row.investor_id]);
    await client.query('COMMIT');
    return true;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    if (own) client.release();
  }
}

/* Returns { due, removed, kept, failed, capped }. */
async function purge(db, { now, log = console } = {}) {
  const at = now ? new Date(now) : new Date();
  const { rows: due } = await db.query(
    `SELECT u.id AS user_id, u.email, u.created_at, u.signup_ip, i.id AS investor_id, ${HELD_SQL} AS held
       FROM users u
       LEFT JOIN investors i ON i.id = u.investor_id
      WHERE ${signupGate.waitingSQL('u')}
        AND u.created_at < $1::timestamptz - ($2 || ' hours')::interval
      ORDER BY u.created_at
      LIMIT $3`,
    [at.toISOString(), String(signupGate.REMOVE_AFTER_HOURS), MAX_PER_RUN + 1]);

  const out = { due: due.length, removed: 0, kept: 0, failed: 0, capped: due.length > MAX_PER_RUN };
  for (const row of due.slice(0, MAX_PER_RUN)) {
    if (row.held) { out.kept++; continue; }
    try {
      /* The record of it first: once the rows are gone, this is all there is. */
      await audit.log({
        actorId: 'system', actorEmail: 'system', actorRole: 'system',
        action: 'signup.unconfirmed_removed', entityType: 'investors', entityId: row.investor_id || String(row.user_id),
        description: `Sign-up ${row.investor_id || row.user_id} (${row.email}) was never confirmed and was removed. `
                   + `Signed up ${new Date(row.created_at).toISOString()}`
                   + (row.signup_ip ? ` from ${row.signup_ip}.` : '.'),
        before: { email: row.email, signedUpAt: row.created_at, signupIp: row.signup_ip || null },
      }).catch(() => {});
      if (await removeOne(db, row)) out.removed++; else out.kept++;
    } catch (err) {
      out.failed++;
      log.error(`[signupPurge] could not remove ${row.investor_id || row.user_id}: ${err.message}`);
    }
  }
  if (out.capped) {
    log.warn(`[signupPurge] more than ${MAX_PER_RUN} unconfirmed sign-ups were due — the rest are left for the next run. That many is worth a look.`);
  }
  return out;
}

module.exports = { purge, waiting, MAX_PER_RUN, BY_INVESTOR, BY_USER };
