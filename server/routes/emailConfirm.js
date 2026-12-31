/* ═══════════════════════════════════════════════════════════
   /api/email-confirmation

   GET  /          — is my address still waiting to be confirmed?
   POST /resend    — send me the link again
   POST /confirm   — the button on the page the link opens (no sign-in:
                     the link may be opened on another device)

   Not under /api/auth, deliberately. Everything there shares the sign-in
   limiter — twenty requests a quarter of an hour from one connection — and
   the portal asks the first of these every time it loads.

   What it is for, and why a button rather than a bare link, is in
   services/emailConfirm.js.
   ═══════════════════════════════════════════════════════════ */
'use strict';

const router    = require('express').Router();
const rateLimit = require('express-rate-limit');
const pool      = require('../db/pool');
const { requireAuth } = require('../middleware/auth');
const emailConfirm = require('../services/emailConfirm');
const emailService = require('../services/email');
const audit        = require('../services/audit');
const signupGate   = require('../services/signupGate');

/* Guessing a 256-bit token is not a plan, but nobody needs thirty tries. */
const confirmLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, max: 30, standardHeaders: true, legacyHeaders: false,
  message: { error: 'Too many attempts from this connection. Please try again in a few minutes.' },
});

router.get('/', requireAuth, async (req, res) => {
  try {
    const { rows: [u] } = await pool.query(
      'SELECT email, email_confirm_pending FROM users WHERE id::text = $1', [String(req.user.id)]);
    /* A staff session has no row here and nothing to confirm. */
    return res.json({ pending: !!(u && u.email_confirm_pending), email: u ? u.email : null });
  } catch (err) {
    console.error('[emailConfirm] status failed:', err.message);
    return res.status(500).json({ error: 'Could not check that just now.' });
  }
});

router.post('/resend', requireAuth, async (req, res) => {
  try {
    const out = await emailConfirm.issue(pool, req.user.id);
    if (out.refused) {
      return res.status(out.status).json(out.already ? { sent: false, pending: false, message: out.error } : { error: out.error });
    }
    await emailService.sendEmailConfirmation(out.email, { firstName: out.firstName, token: out.token });
    return res.json({ sent: true, to: emailConfirm.maskEmail(out.email) });
  } catch (err) {
    console.error('[emailConfirm] resend failed:', err.message);
    return res.status(500).json({ error: 'Could not send that just now. Please try again.' });
  }
});

router.post('/confirm', confirmLimiter, async (req, res) => {
  try {
    const out = await emailConfirm.confirm(pool, req.body && req.body.token);
    if (!out.ok) return res.status(out.status).json({ error: out.error });
    await audit.log({
      actorId: out.userId, actorEmail: out.email, actorRole: 'investor',
      action: 'auth.email_confirmed', entityType: 'users', entityId: out.userId,
      description: `${out.email} confirmed by the link sent to it.`,
    }).catch(() => {});
    /* The account becomes a client's: the record goes active, the welcome is
       sent, the referrer has their points. Never in the way of the answer —
       the address IS confirmed, whatever happens here. */
    await signupGate.completed(pool, out.userId, { emailService })
      .catch(err => console.error('[emailConfirm] could not complete the sign-up:', err.message));
    return res.json({ confirmed: true, email: emailConfirm.maskEmail(out.email) });
  } catch (err) {
    console.error('[emailConfirm] confirm failed:', err.message);
    return res.status(500).json({ error: 'Could not confirm that just now. Please try again.' });
  }
});

module.exports = router;
