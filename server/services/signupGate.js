/* ═══════════════════════════════════════════════════════════════════════
   A sign-up is not an account until its address is confirmed

   WHAT HAPPENED. Email confirmation, as first built, let a new account do
   everything except move money out: "a new client can look round, upload
   documents, invest". On 30 December 2026 somebody opened three accounts in
   an hour under addresses at example.com and spent four and a half hours
   using those sessions to try every staff route there is. Each was refused —
   but the session that let them ask was given away for nothing, to an
   address no person can hold, and three client records were left behind for
   staff to wonder about.

   THE RULE. An account made by the public form holds a session that can
   finish signing up and nothing else, until the link sent to its address has
   been opened. What "finish signing up" means is the list below, and it is
   the whole of what the sign-up page does after the account exists.

   Three other things follow from the same fact, and live here with it:

     · it does not sign in. The password is right and the answer is still no,
       with the link sent again.
     · its client record is 'unconfirmed', not 'active'. Staff lists leave it
       out, and so does everything that already asks for active clients.
     · one connection holds only a few of them at a time.

   WHO IS NOT ASKED. users.signup_gated is what the rule reads, and only the
   sign-up form sets it. Every account from before this — including a client
   who signed up under the first version and has not confirmed — keeps what
   it had. See db/setup.js beside the column.

   THE ANSWER IS 401, NOT 403. A 403 to a client session is counted by
   services/attackAlerts as somebody reaching for what is not theirs, and a
   new client whose browser wanders into the portal before they have opened
   their email is nothing of the kind. A 401 is also what every installed
   build of the app already knows how to survive: it goes back to its sign-in
   page, where the refusal explains itself.
   ═══════════════════════════════════════════════════════════════════════ */
'use strict';

const CODE = 'email_unconfirmed';
const MESSAGE = 'Please confirm your email address to start using your account. '
              + 'We sent you a link when you signed up — open it and press Confirm.';

/* How many sign-ups one connection may have waiting on their link at once,
   and for how long one counts. Not "three sign-ups a day": several real
   people do sign up from one connection — a household, a group meeting on
   one Wi-Fi, everybody on a mobile network that shares an address — and
   each of them frees their place the moment they open their email. What it
   stops is a queue of accounts nobody is ever going to confirm. */
const MAX_WAITING_PER_CONNECTION = 3;
const WAITING_WINDOW_HOURS       = 24;

/* An unconfirmed sign-up is removed after this long. The same as the life
   of the link (services/emailConfirm TTL_HOURS): once the link is dead there
   is nothing left for the account to wait for. */
const REMOVE_AFTER_HOURS = 72;

/* Everything the sign-up page does with the session it is handed, and what
   the "check your inbox" page asks. Method and path, the whole path.

   Adding to this list gives every unconfirmed address on the internet
   another thing it can do. The portal is not on it and must not be. */
const ALLOWED = [
  ['GET',  /^\/api\/email-confirmation$/],            // am I confirmed yet?
  ['POST', /^\/api\/email-confirmation\/resend$/],    // send the link again
  ['POST', /^\/api\/tables\/kyc_documents$/],         // the FICA documents chosen on the form
  ['POST', /^\/api\/tables\/support_tickets$/],       // "documents submitted", for the compliance queue
  ['POST', /^\/api\/gifts\/claim\/[^/]+$/],           // a sign-up that began from a gift link
];

/* And how much of each. The form offers four documents and raises one
   ticket; this is that with room for a retry, and no more — every document is
   a file kept on the platform for an address nobody has confirmed. */
const CAPS = { kyc_documents: 8, support_tickets: 2 };
const CAP_REACHED = 'That is as much as can be added before your email address is confirmed. '
                  + 'Open the link we sent you, and you can add the rest from your account.';

/* Returns a refusal, or null. `investorId` is the one the row is pinned to. */
async function capRefusal(db, table, investorId) {
  const cap = CAPS[table];
  if (!cap) return null;
  const { rows: [r] } = await db.query(
    `SELECT COUNT(*)::int AS n FROM ${table} WHERE investor_id = $1`, [String(investorId || '')]);
  return (r && r.n >= cap) ? { status: 429, error: CAP_REACHED, code: 'signup_cap' } : null;
}

/* For a staff list of one of these tables: leave out what belongs to a
   sign-up nobody has confirmed. It appears, whole, the moment they do. */
function notUnconfirmedSQL(table) {
  return `NOT EXISTS (SELECT 1 FROM investors sg_i
                       WHERE sg_i.id = ${table}.investor_id AND sg_i.status = 'unconfirmed')`;
}

function pathOf(req) {
  const raw = String((req && (req.originalUrl || req.url)) || '');
  return raw.split('?')[0].replace(/\/+$/, '').toLowerCase();
}

function allows(req) {
  const method = String((req && req.method) || '').toUpperCase();
  const path   = pathOf(req);
  return ALLOWED.some(([m, re]) => m === method && re.test(path));
}

/* The condition, in one place, for every query that needs it. */
function waitingSQL(alias) {
  const a = alias ? alias + '.' : '';
  return `(${a}signup_gated IS TRUE AND ${a}email_confirm_pending IS TRUE)`;
}

async function isWaiting(db, userId) {
  if (userId == null) return false;
  const { rows: [u] } = await db.query(
    `SELECT ${waitingSQL()} AS waiting FROM users WHERE id::text = $1`, [String(userId)]);
  return !!(u && u.waiting);
}

/* How many sign-ups from this connection are still waiting. */
async function waitingFrom(db, ip) {
  if (!ip) return 0;
  const { rows: [r] } = await db.query(
    `SELECT COUNT(*)::int AS n FROM users
      WHERE signup_ip = $1 AND ${waitingSQL()}
        AND created_at > NOW() - ($2 || ' hours')::interval`,
    [String(ip), String(WAITING_WINDOW_HOURS)]);
  return r ? r.n : 0;
}

const TOO_MANY_WAITING = 'Several sign-ups from this connection are still waiting to be confirmed. '
  + 'Open the link we emailed to finish one of them, or try again tomorrow.';

/* ─── When the address is confirmed ───────────────────────────────────────
   The client record becomes active, and the two things a sign-up used to do
   at once now happen here, once, for an address somebody has shown is
   theirs: the welcome email, and the referrer's points.

   Safe to call for any account and any number of times: everything hangs
   off the one UPDATE that moves the record out of 'unconfirmed', and that
   moves it once. */
async function completed(db, userId, { emailService } = {}) {
  if (userId == null) return { activated: false };
  const { rows: [inv] } = await db.query(
    `UPDATE investors i
        SET status = 'active', updated_at = NOW()
       FROM users u
      WHERE u.id::text = $1 AND i.id = u.investor_id AND i.status = 'unconfirmed'
      RETURNING i.id, i.email, i.first_name, i.last_name, i.referred_by`, [String(userId)]);
  if (!inv) return { activated: false };

  if (inv.referred_by) {
    try {
      const { rows: [referrer] } = await db.query(
        'SELECT id, xp_points FROM investors WHERE referral_code = $1 LIMIT 1', [inv.referred_by]);
      if (referrer) {
        const { getLevelForXP, REFERRAL_XP } = require('../routes/quests');
        const xp = (referrer.xp_points || 0) + REFERRAL_XP;
        await db.query(
          'UPDATE investors SET xp_points = $1, xp_level = $2, updated_at = NOW() WHERE id = $3',
          [xp, getLevelForXP(xp).id, referrer.id]);
        console.log(`[referral] +${REFERRAL_XP}XP to ${referrer.id} — ${inv.id} confirmed their address`);
      }
    } catch (err) { console.error('[referral] XP award failed:', err.message); }
  }

  const mailer = emailService || require('./email');
  setImmediate(() => Promise.resolve()
    .then(() => mailer.sendWelcome({ id: inv.id, email: inv.email, first_name: inv.first_name }))
    .catch(err => console.error('[email] welcome failed:', err.message)));

  /* Staff are told about the documents now, once, and not as each one was
     uploaded by an address that might have been nobody's. */
  setImmediate(async () => {
    try {
      const { rows: docs } = await db.query(
        'SELECT doc_type FROM kyc_documents WHERE investor_id = $1 ORDER BY created_at', [inv.id]);
      if (!docs.length) return;
      const { staffRecipients } = require('./staffRecipients');
      const { to } = await staffRecipients();
      const investorName = [inv.first_name, inv.last_name].filter(Boolean).join(' ') || inv.id;
      for (const admin of to) {
        await mailer.sendKycDocumentReceived(admin, {
          investorName, investorId: inv.id,
          docType: docs.map(d => d.doc_type).join(', '),
        });
      }
    } catch (err) { console.error('[email] sign-up documents notice failed:', err.message); }
  });

  return { activated: true, investorId: inv.id };
}

module.exports = { CAPS, CAP_REACHED, capRefusal, notUnconfirmedSQL,
                   CODE, MESSAGE, ALLOWED, allows, pathOf, waitingSQL, isWaiting, waitingFrom, completed,
                   MAX_WAITING_PER_CONNECTION, WAITING_WINDOW_HOURS, REMOVE_AFTER_HOURS, TOO_MANY_WAITING };
