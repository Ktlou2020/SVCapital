/* ═══════════════════════════════════════════════════════════
   An email address, confirmed by whoever holds it.

   Anybody could register under any address. Nothing was ever sent to it
   that had to come back, so "this account's email" meant "an email somebody
   typed". Three things followed:

     - a stranger's address could be registered by whoever got there first,
       and its owner was then told an account already existed;
     - everything the platform sent about that account — statements, "your
       withdrawal has been sent" — went to somebody who had never asked;
     - the address is the way back into an account (the password reset
       link), so the account's recovery belonged to a person who did not
       hold it, or did not know it existed.

   WHAT HAPPENS NOW. The sign-up form marks the account "email not yet
   confirmed" and a link is sent to the address. Opening the link shows a
   page with one button; pressing it confirms. Until then the account works
   — a new client can look round, upload documents, invest — but money does
   not LEAVE it: no withdrawal and no gift.

   A BUTTON, NOT JUST A LINK. Mail scanners open every link in a message to
   see where it goes. If opening the link confirmed, a scanner in the real
   owner's mailbox would confirm an account somebody else had opened under
   their address. So the link only shows the page, and the page asks.

   WHO IS NEVER ASKED. Every account that existed before this, and every
   account not made by the public form. The flag is "pending" and false by
   default: see the note on the columns in db/setup.js.

   The token is 32 random bytes; only its hash is stored. Three days to use
   it, one send a minute, five a day.
   ═══════════════════════════════════════════════════════════ */
'use strict';

const crypto = require('crypto');

const TTL_HOURS      = 72;
const RESEND_SECONDS = 60;
const SENDS_PER_DAY  = 5;

const hashOf = token => crypto.createHash('sha256').update(String(token)).digest('hex');
const TOKEN  = /^[a-f0-9]{64}$/;

function maskEmail(email) {
  const [user, domain] = String(email || '').split('@');
  if (!user || !domain) return '';
  return `${user.slice(0, 1)}${'*'.repeat(Math.max(1, user.length - 1))}@${domain}`;
}

/* Is this account still waiting to be confirmed? */
async function isPending(db, userId) {
  if (!userId) return false;
  const { rows } = await db.query('SELECT email_confirm_pending FROM users WHERE id::text = $1', [String(userId)]);
  return !!(rows[0] && rows[0].email_confirm_pending);
}

/* A new link for this account. Replaces any earlier one: only the latest
   message works, which is what somebody who asked twice expects.
   Returns { token, email, firstName } or { refused, status, error }. */
async function issue(db, userId, { now } = {}) {
  const at = now ? new Date(now) : new Date();
  const { rows: [u] } = await db.query(
    `SELECT id, email, first_name, email_confirm_pending, email_confirm_sent_at, email_confirm_sends
       FROM users WHERE id::text = $1`, [String(userId)]);
  if (!u) return { refused: true, status: 404, error: 'No such account.' };
  if (!u.email_confirm_pending) return { refused: true, already: true, status: 200, error: 'This email address is already confirmed.' };

  const last = u.email_confirm_sent_at ? new Date(u.email_confirm_sent_at) : null;
  if (last && (at - last) < RESEND_SECONDS * 1000) {
    return { refused: true, status: 429, error: 'A link was sent a moment ago. Give it a minute, and check your spam folder.' };
  }
  /* The count is of the last day: it starts again once a day has passed. */
  const within = last && (at - last) < 24 * 3600 * 1000;
  const sends  = within ? (u.email_confirm_sends || 0) : 0;
  if (sends >= SENDS_PER_DAY) {
    return { refused: true, status: 429, error: 'Several links have been sent today. Please look for the latest one, or try again tomorrow.' };
  }

  const token = crypto.randomBytes(32).toString('hex');
  await db.query(
    `UPDATE users
        SET email_confirm_hash = $2,
            email_confirm_expires = $3::timestamptz + ($4 || ' hours')::interval,
            email_confirm_sent_at = $3::timestamptz,
            email_confirm_sends = $5,
            updated_at = NOW()
      WHERE id = $1`, [u.id, hashOf(token), at.toISOString(), String(TTL_HOURS), sends + 1]);
  return { token, email: u.email, firstName: u.first_name };
}

/* The button on the page. One use: the hash is cleared as it is matched. */
async function confirm(db, token) {
  if (typeof token !== 'string' || !TOKEN.test(token)) {
    return { ok: false, status: 400, error: 'That link is not complete. Open it again from the email.' };
  }
  const { rows: [u] } = await db.query(
    `UPDATE users
        SET email_confirm_pending = false, email_confirmed_at = NOW(),
            email_confirm_hash = NULL, email_confirm_expires = NULL, updated_at = NOW()
      WHERE email_confirm_hash = $1 AND email_confirm_expires > NOW()
      RETURNING id, email, signup_gated`, [hashOf(token)]);
  if (u) {
    /* The session this account already holds stops being a sign-up session
       now, not when the cache next asks. */
    require('./sessionGuard').clearCache();
    return { ok: true, userId: u.id, email: u.email, wasGated: !!u.signup_gated };
  }

  const { rows: [old] } = await db.query('SELECT 1 FROM users WHERE email_confirm_hash = $1', [hashOf(token)]);
  return old
    ? { ok: false, status: 410, error: 'That link has expired. Sign in and ask for a new one — it takes a moment.' }
    : { ok: false, status: 400, error: 'That link has already been used, or a newer one was sent. If your address is already confirmed there is nothing more to do.' };
}

/* Proof of holding the address by another road — the password reset link.
   Whoever completes one has read mail sent to it. */
function confirmedByResetSQL() {
  return `email_confirm_pending = false,
          email_confirmed_at = COALESCE(email_confirmed_at, NOW()),
          email_confirm_hash = NULL, email_confirm_expires = NULL`;
}

/* For the routes money leaves by. Returns the refusal, or null. */
async function refusal(db, userId) {
  if (!(await isPending(db, userId))) return null;
  return { status: 403, code: 'email_not_confirmed',
    error: 'Please confirm your email address first. We sent you a link when you signed up — open it and press Confirm. '
         + 'You can ask for a new one from your dashboard.' };
}

module.exports = { issue, confirm, isPending, refusal, maskEmail, hashOf, confirmedByResetSQL,
                   TTL_HOURS, RESEND_SECONDS, SENDS_PER_DAY };
