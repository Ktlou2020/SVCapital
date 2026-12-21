'use strict';
/* Tells each client whose two-factor key was sent out that they are asked to
 * replace it — once.
 *
 * The portal asks when the client next opens it (routes/auth.js,
 * totpResetDue). A client who does not sign in for a month is not asked for
 * a month, and all that while holds a key that has been outside the
 * building. So on 21 December 2026 the directors chose to write to them as
 * well. This is that letter, sent by the platform because the platform is
 * the only thing that knows who they are.
 *
 * It is a letter to real clients about a security matter, sent by a server
 * starting up, so it is hedged every way a mistake could go:
 *
 *  - ONLY PRODUCTION SENDS. The environment must say it is production. A
 *    missing name is NOT taken for production here (the opposite of the
 *    attack alerts, which must never be silenced): a letter to clients is
 *    the thing that must never go out by accident. Everywhere else it says
 *    how many it would have written to, and writes to nobody.
 *  - ONCE EACH. users.totp_replace_emailed_at is claimed for a client BEFORE
 *    their letter is sent, in one statement, so two servers starting
 *    together cannot both write. If the send fails the claim is released
 *    and the next start tries again. A crash between the two means that
 *    client is not written to — the portal still asks them — which is the
 *    right way round for it to fail.
 *  - NEVER TO A CROWD. Fourteen clients were due when this was written. If
 *    the list is ever longer than MOST_AT_ONCE something is wrong with the
 *    question being asked, and nobody is written to until a person has
 *    looked.
 *  - ONLY THOSE STILL DUE. A client who has already replaced their key is
 *    not told to.
 *
 * It finishes by itself: nobody can become due after the fix, so once the
 * last of them has been written to this finds nothing at every start.
 */

const MOST_AT_ONCE = 40;

/* The same people /auth/2fa/status answers resetDue for, who have not been
   written to, and whose account is open. */
const DUE = `
  SELECT u.id, u.email, COALESCE(NULLIF(u.first_name, ''), i.first_name) AS first_name
    FROM users u
    LEFT JOIN investors i ON i.id = u.investor_id
   WHERE u.totp_enabled = true
     AND u.totp_set_at IS NULL
     AND u.role NOT IN ('admin', 'director')
     AND COALESCE(u.is_active, true) = true
     AND u.totp_replace_emailed_at IS NULL
     AND u.email IS NOT NULL AND u.email <> ''
   ORDER BY u.created_at, u.id`;

function environmentName(env = process.env) {
  return String(env.RAILWAY_ENVIRONMENT_NAME || '').trim().toLowerCase();
}
function sendsFromHere(env = process.env) {
  return environmentName(env) === 'production';
}

async function run({ pool, send, env = process.env, log = console.log } = {}) {
  const { rows: due } = await pool.query(DUE);
  const where = environmentName(env) || 'an unnamed environment';
  const out = { due: due.length, sent: 0, failed: 0, skipped: 0, held: false, sentFromHere: sendsFromHere(env) };

  if (!due.length) { log('✉️  Two-factor replacement letter: nobody left to write to.'); return out; }

  if (!out.sentFromHere) {
    log(`✉️  Two-factor replacement letter: ${due.length} client(s) would be written to — NOT sent, this is ${where} and only production writes to clients.`);
    return out;
  }
  if (due.length > MOST_AT_ONCE) {
    out.held = true;
    log(`⚠️  Two-factor replacement letter: ${due.length} clients are listed, more than the ${MOST_AT_ONCE} this will write to without somebody looking. NOBODY was written to.`);
    return out;
  }

  for (const u of due) {
    /* Claim first. Still due, and not claimed by anybody else, or leave it. */
    const { rowCount } = await pool.query(
      `UPDATE users SET totp_replace_emailed_at = NOW()
        WHERE id = $1 AND totp_replace_emailed_at IS NULL AND totp_enabled = true AND totp_set_at IS NULL`, [u.id]);
    if (!rowCount) { out.skipped++; continue; }
    let went = false;
    try { went = (await send(u)) === true; } catch (_) { went = false; }
    if (went) { out.sent++; continue; }
    out.failed++;
    await pool.query('UPDATE users SET totp_replace_emailed_at = NULL WHERE id = $1', [u.id]).catch(() => {});
  }
  /* Counts only. Who was written to is in the email log, where staff can
     see it; an address has no business in a server log. */
  log(`✉️  Two-factor replacement letter: ${out.sent} sent`
    + (out.failed ? `, ${out.failed} could not be sent and will be tried at the next start` : '')
    + (out.skipped ? `, ${out.skipped} no longer needed one` : '') + '.');
  return out;
}

module.exports = { run, sendsFromHere, environmentName, MOST_AT_ONCE, DUE };
