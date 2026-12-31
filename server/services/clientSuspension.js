/* ═══════════════════════════════════════════════════════════════════════
   Suspending a client, and putting them back

   "Suspended" has been a status on the client record for a long time, and a
   filter in the console. It was a word and nothing else: setting it left the
   login on and every open session running, so a client marked suspended
   could carry on exactly as before. The only time it was ever made to mean
   something was by hand, for the accounts in the incident of 13 December
   (services/incident20261213).

   SUSPEND is one act, in one transaction:

     · the record says 'suspended', with who, when and why;
     · every login that belongs to the client is switched off;
     · every session those logins hold ends — the token in a browser now, the
       refresh token behind it too.

   After it, signing in is refused and nothing the client could do for
   themselves can be done. NOTHING ELSE CHANGES. The wallet, the investments
   and the documents are exactly as they were; returns and maturities are
   still paid to it; staff can still act on the record. Suspension stops a
   person, not their money — taking money is a different decision and is
   never a side effect of this one.

   REINSTATE puts back what suspend changed and no more: the status the
   record had before, and the logins THIS suspension switched off. A login
   that was already off for another reason — an erasure request, say — stays
   off. The client signs in again; their old sessions do not come back.

   Admin and director only (the route), and a reason is required both ways:
   the audit log is where anybody will look to learn why a client could not
   sign in.
   ═══════════════════════════════════════════════════════════════════════ */
'use strict';

const audit        = require('./audit');
const sessionGuard = require('./sessionGuard');

const MIN_REASON = 5, MAX_REASON = 500;

class SuspensionError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code || 'refused';
  }
}

function reasonOf(reason, what) {
  const text = String(reason == null ? '' : reason).replace(/\s+/g, ' ').trim();
  if (text.length < MIN_REASON) {
    throw new SuspensionError(400, `Please say why this client is being ${what} — it is what the audit log will show.`, 'reason_required');
  }
  return text.slice(0, MAX_REASON);
}

const nameOf = inv => [inv.first_name, inv.last_name].filter(Boolean).join(' ').trim() || inv.id;
const who    = actor => (actor && (actor.email || actor.id)) || 'staff';

async function inTransaction(db, work) {
  const client = db.connect ? await db.connect() : db;
  const own = !!db.connect;
  try {
    await client.query('BEGIN');
    const out = await work(client);
    await client.query('COMMIT');
    return out;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    if (own) client.release();
  }
}

/* The client's own logins. By the link, and by the address as well: the two
   have drifted apart before (routes/tables repairs it on sight), and a login
   missed here is a suspended client who can still sign in. Never a staff
   login — an admin whose address is also on a client record is not switched
   off by suspending the client. */
async function loginsOf(client, inv) {
  const { rows } = await client.query(
    `SELECT id, is_active FROM users
      WHERE role = 'investor'
        AND (investor_id = $1 OR ($2 <> '' AND LOWER(email) = LOWER($2)))
      FOR UPDATE`, [inv.id, String(inv.email || '')]);
  return rows;
}

async function suspend(db, { investorId, reason, actor } = {}) {
  const why = reasonOf(reason, 'suspended');
  const out = await inTransaction(db, async client => {
    const { rows: [inv] } = await client.query(
      'SELECT id, first_name, last_name, email, status FROM investors WHERE id = $1 FOR UPDATE', [String(investorId || '')]);
    if (!inv) throw new SuspensionError(404, 'No such client.', 'not_found');
    if (inv.status === 'suspended') {
      throw new SuspensionError(409, `${nameOf(inv)} is already suspended.`, 'already_suspended');
    }

    const logins = await loginsOf(client, inv);
    const switchedOff = logins.filter(u => u.is_active !== false).map(u => String(u.id));
    /* The clock that stamps a token's issue time, not the database's: see
       sessionGuard.revokeAccount. And the NEXT whole second, not this one.
       A token is spared if it was issued in the same second as the
       revocation — that rule exists so a password reset does not sign out
       the session it has just issued. Here nothing is issued, and sparing
       means a client who signed in during the second they were suspended
       would have that session back on the day they were reinstated. */
    const at = new Date((Math.floor(Date.now() / 1000) + 1) * 1000);
    if (logins.length) {
      const ids = logins.map(u => u.id);
      await client.query(
        'UPDATE users SET is_active = false, sessions_valid_from = $2, updated_at = NOW() WHERE id = ANY($1)', [ids, at]);
      await client.query('DELETE FROM sessions WHERE user_id = ANY($1)', [ids]);
    }
    await client.query(
      `UPDATE investors
          SET status = 'suspended', status_before_suspension = $2,
              suspended_at = NOW(), suspended_by = $3, suspended_reason = $4,
              suspended_logins = $5::jsonb, updated_at = NOW()
        WHERE id = $1`,
      [inv.id, inv.status || 'active', who(actor), why, JSON.stringify(switchedOff)]);
    return { inv, logins: logins.length, switchedOff };
  });

  /* Every instance asks the database within its cache's few seconds; this
     one stops believing the old answer now. */
  sessionGuard.clearCache();

  await audit.log({
    actorId: actor && actor.id, actorEmail: actor && actor.email, actorRole: actor && actor.role,
    action: 'investor.suspended', entityType: 'investors', entityId: out.inv.id,
    description: `${nameOf(out.inv)} (${out.inv.id}) suspended by ${who(actor)}: ${why}`,
    before: { status: out.inv.status || 'active' },
    after:  { status: 'suspended', reason: why, loginsSwitchedOff: out.switchedOff.length },
    ip: actor && actor.ip,
  }).catch(() => {});

  return {
    investorId: out.inv.id, name: nameOf(out.inv), status: 'suspended',
    was: out.inv.status || 'active', logins: out.logins, loginsSwitchedOff: out.switchedOff.length,
  };
}

async function reinstate(db, { investorId, reason, actor } = {}) {
  const why = reasonOf(reason, 'reinstated');
  const out = await inTransaction(db, async client => {
    const { rows: [inv] } = await client.query(
      `SELECT id, first_name, last_name, email, status, status_before_suspension, suspended_logins
         FROM investors WHERE id = $1 FOR UPDATE`, [String(investorId || '')]);
    if (!inv) throw new SuspensionError(404, 'No such client.', 'not_found');
    if (inv.status !== 'suspended') {
      throw new SuspensionError(409, `${nameOf(inv)} is not suspended.`, 'not_suspended');
    }

    const back = inv.status_before_suspension && inv.status_before_suspension !== 'suspended'
      ? inv.status_before_suspension : 'active';

    /* The logins this suspension switched off. A record suspended before
       this existed carries no list — by hand, or by the incident service —
       and for it every login the client has is put back, because nothing
       says which were off before. */
    const logins = await loginsOf(client, inv);
    const listed = Array.isArray(inv.suspended_logins) ? inv.suspended_logins.map(String) : null;
    const turnOn = logins.filter(u => u.is_active === false && (listed === null || listed.includes(String(u.id))))
                         .map(u => u.id);
    if (turnOn.length) {
      await client.query('UPDATE users SET is_active = true, updated_at = NOW() WHERE id = ANY($1)', [turnOn]);
    }
    await client.query(
      `UPDATE investors
          SET status = $2, status_before_suspension = NULL,
              suspended_at = NULL, suspended_by = NULL, suspended_reason = NULL,
              suspended_logins = NULL, updated_at = NOW()
        WHERE id = $1`, [inv.id, back]);
    return { inv, back, turnedOn: turnOn.length };
  });

  sessionGuard.clearCache();

  await audit.log({
    actorId: actor && actor.id, actorEmail: actor && actor.email, actorRole: actor && actor.role,
    action: 'investor.reinstated', entityType: 'investors', entityId: out.inv.id,
    description: `${nameOf(out.inv)} (${out.inv.id}) reinstated by ${who(actor)}: ${why}`,
    before: { status: 'suspended' },
    after:  { status: out.back, reason: why, loginsSwitchedOn: out.turnedOn },
    ip: actor && actor.ip,
  }).catch(() => {});

  return { investorId: out.inv.id, name: nameOf(out.inv), status: out.back, loginsSwitchedOn: out.turnedOn };
}

module.exports = { suspend, reinstate, SuspensionError, MIN_REASON, MAX_REASON };
