/* ═══════════════════════════════════════════════════════
   FICA / KYC Automation Routes

   GET  /api/fica/status/:investorId  — check history + next due date
   POST /api/fica/trigger/:investorId — manual admin trigger
   GET  /api/fica/queue               — investors due for (re-)check,
                                        including the sanctions backfill
   GET  /api/fica/providers           — which verification provider is live
   GET  /api/fica/checks/:investorId  — automated check results, staff only
   POST /api/fica/checks/:checkId/decision — approve / decline a review
   GET  /api/fica/flags/:investorId   — PEP / watch-list banner, staff only
   POST /api/fica/checks/:checkId/reverse  — a director reverses a decline
   POST /api/fica/webhook/smile       — Smile Identity async callback
   POST /api/fica/webhook/stitch      — Stitch async callback
   ═══════════════════════════════════════════════════════ */
'use strict';

const router      = require('express').Router();
const pool        = require('../db/pool');
const { requireAuth, requireRole } = require('../middleware/auth');
const { runFicaCheck } = require('../services/ficaService');
const POLICY = require('../services/ficaPolicy');
const smile       = require('../services/smileIdentity');
const datanamix   = require('../services/datanamix');
const ficaReview  = require('../services/ficaReview');
const audit       = require('../services/audit');
const crypto      = require('crypto');

/* ── What a Smile callback has to be, beyond signed ──────────────────────
   Smile signs a callback with the time it was sent and our partner id —
   nothing else. The signature says "Smile, at this moment"; it does not
   cover the person, the job or the result. So one genuine callback, copied
   from a log or a database row, could be sent back with any client's id and
   any verdict in it, for ever: the handler below set kyc_status='verified'
   on whoever it named.

   Three things the signature cannot give, asked for here:
     FRESH    sent within the last hour, and not from the future;
     ONCE     this signature has not been acted on before;
     EXPECTED the client it names has a check of ours from the last day
              for it to be the answer to.
   Returns the reason it is refused, or null. */
const SMILE_MAX_AGE_MS = 60 * 60 * 1000;
const SMILE_SKEW_MS    = 5 * 60 * 1000;
const smileReceipt = sig => crypto.createHash('sha256').update(String(sig)).digest('hex');

async function smileCallbackRefusal(payload, sig, investorId, now = Date.now()) {
  const sent = Date.parse(payload && payload.timestamp);
  if (!Number.isFinite(sent)) return 'no readable timestamp';
  if (now - sent > SMILE_MAX_AGE_MS) return 'older than an hour';
  if (sent - now > SMILE_SKEW_MS) return 'dated in the future';

  const { rows: seen } = await pool.query(
    `SELECT 1 FROM audit_events WHERE event_type = 'fica.smile_callback' AND entity_id = $1 LIMIT 1`,
    [smileReceipt(sig)]);
  if (seen.length) return 'this signature has been used before';

  const { rows: waiting } = await pool.query(
    `SELECT 1 FROM fica_checks
      WHERE investor_id = $1 AND check_date > NOW() - INTERVAL '24 hours' LIMIT 1`, [investorId]);
  if (!waiting.length) return 'no check of ours for it to answer';
  return null;
}

/* ═══════════════════════════════════════════════════════
   GET /api/fica/status/:investorId
   Returns check history, current status, and next due date.
   Accessible by the investor themselves or admin/director/fund_manager.
   ═══════════════════════════════════════════════════════ */
router.get('/status/:investorId', requireAuth, async (req, res) => {
  const { investorId } = req.params;
  const { role, investorId: userInvId } = req.user;

  const allowed = ['admin', 'director', 'fund_manager'].includes(role)
    || (role === 'investor' && userInvId === investorId);
  if (!allowed) return res.status(403).json({ error: 'Access denied.' });

  try {
    const { rows: inv } = await pool.query(
      `SELECT id, first_name, last_name, kyc_status, last_auto_fica_check, fica_auto_status,
              last_sanctions_check, fica_manual_reason
       FROM investors WHERE id = $1`,
      [investorId]
    );
    if (!inv.length) return res.status(404).json({ error: 'Investor not found.' });

    const { rows: checks } = await pool.query(
      `SELECT id, trigger, id_check_status, bank_check_status, sanctions_check_status,
              address_check_status, overall_status, check_date
       FROM fica_checks
       WHERE investor_id = $1
       ORDER BY check_date DESC
       LIMIT 20`,
      [investorId]
    );

    /* Next annual check due date */
    const lastCheck = inv[0].last_auto_fica_check;
    const nextDue   = lastCheck
      ? new Date(new Date(lastCheck).setFullYear(new Date(lastCheck).getFullYear() + 1))
      : null;
    const daysUntil = nextDue
      ? Math.ceil((nextDue - Date.now()) / 86_400_000)
      : null;

    /* What the sanctions screen found, and why a person was sent for manual
       review, is for the compliance team. Telling the client is tipping off. */
    if (role === 'investor') {
      delete inv[0].fica_manual_reason;
      delete inv[0].last_sanctions_check;
      for (const c of checks) delete c.sanctions_check_status;
    }

    res.json({
      investor:   inv[0],
      checks,
      nextCheckDue: nextDue,
      daysUntilNextCheck: daysUntil,
    });
  } catch (err) {
    console.error('FICA status error:', err.message);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

/* ═══════════════════════════════════════════════════════
   POST /api/fica/trigger/:investorId
   Manually kick off a FICA check (admin / fund_manager only).
   Body: { trigger: 'manual' } (optional)
   ═══════════════════════════════════════════════════════ */
router.post(
  '/trigger/:investorId',
  requireAuth,
  requireRole('admin', 'director', 'fund_manager'),
  async (req, res) => {
    const { investorId } = req.params;
    try {
      const { rows } = await pool.query(
        'SELECT * FROM investors WHERE id = $1',
        [investorId]
      );
      if (!rows.length) return res.status(404).json({ error: 'Investor not found.' });

      /* A STAFF MEMBER ASKING IS NOT A SWEEP. The twelve-month window and
         the R2 000 threshold govern what runs on its own; this endpoint is
         somebody deciding to run one, usually right after a client fixed
         the detail that failed, and making them wait out the window would
         be a year. ficaPolicy still refuses a non-resident. */
      const result = await runFicaCheck(rows[0], req.body?.trigger || 'manual',
                                        { force: true });
      res.json({ success: true, ...result });
    } catch (err) {
      console.error('FICA trigger error:', err.message);
      res.status(500).json({ error: 'Internal server error.' });
    }
  }
);

/* ═══════════════════════════════════════════════════════
   GET /api/fica/queue
   Returns investors due for annual re-check or never checked after deposit.
   Admin / director / fund_manager only.
   ═══════════════════════════════════════════════════════ */
router.get(
  '/queue',
  requireAuth,
  requireRole('admin', 'director', 'fund_manager'),
  async (req, res) => {
    try {
      const { rows: annual } = await pool.query(`
        SELECT id, first_name, last_name, kyc_status, last_auto_fica_check, fica_auto_status,
               last_sanctions_check, fica_manual_reason
        FROM investors
        WHERE last_auto_fica_check IS NOT NULL
          AND last_auto_fica_check < NOW() - INTERVAL '1 year'
          AND COALESCE(status, '') <> 'suspended'
        ORDER BY last_auto_fica_check ASC
        LIMIT 100
      `);

      /* THIS QUERY WAS A FIFTH COPY OF THE RULE, and it listed depositors —
         so staff reading the pipeline saw a queue of people the sweep was
         never going to check. The basis is an investment over the
         threshold, and the threshold comes from ficaPolicy rather than
         being typed here again. */
      const { rows: firstInvestment } = await pool.query(`
        SELECT i.id, i.first_name, i.last_name, i.kyc_status,
               i.last_auto_fica_check, i.fica_auto_status, i.last_sanctions_check,
               i.fica_manual_reason
        FROM investors i
        WHERE i.last_auto_fica_check IS NULL
          AND EXISTS (
            SELECT 1 FROM investments v
            WHERE v.investor_id = i.id
              AND COALESCE(v.amount, 0) >= $1
              AND COALESCE(v.status, '') NOT IN ('cancelled', 'rejected')
          )
          AND COALESCE(i.status, '') <> 'suspended'
          AND COALESCE(i.residency_status, 'resident') <> 'non_resident'
        LIMIT 100
      `, [POLICY.AUTO_MIN_INVESTMENT]);

      /* Approved and never screened — what the nightly backfill works
         through. Staff asking "who is approved without a sanctions check"
         had nowhere to read the answer. */
      const { rows: neverScreened } = await pool.query(`
        SELECT i.id, i.first_name, i.last_name, i.kyc_status,
               i.last_auto_fica_check, i.fica_auto_status, i.last_sanctions_check,
               i.fica_manual_reason
        FROM investors i
        WHERE i.last_sanctions_check IS NULL
          AND (i.kyc_status IN ('approved','verified') OR i.fica_status = 'approved')
          AND COALESCE(i.status, '') <> 'suspended'
          AND COALESCE(i.residency_status, 'resident') <> 'non_resident'
        ORDER BY i.last_auto_fica_check ASC NULLS LAST
        LIMIT 100
      `);

      res.json({
        annualRecheck:    annual,
        firstInvestment:  firstInvestment,
        neverScreened:    neverScreened,
        threshold:        POLICY.AUTO_MIN_INVESTMENT,
        totalPending:     annual.length + firstInvestment.length + neverScreened.length,
      });
    } catch (err) {
      console.error('FICA queue error:', err.message);
      res.status(500).json({ error: 'Internal server error.' });
    }
  }
);

/* ═══════════════════════════════════════════════════════
   GET /api/fica/providers
   Which provider each step of an automated check will use, and whether it
   can run. The answer to "why is nobody being verified" without reading
   environment variables. Never returns a key.
   ═══════════════════════════════════════════════════════ */
router.get(
  '/providers',
  requireAuth,
  requireRole('admin', 'director', 'fund_manager'),
  (req, res) => {
    const dnx = datanamix.describe();
    const smileReady  = !!(process.env.SMILE_PARTNER_ID && process.env.SMILE_API_KEY);
    const stitchReady = !!(process.env.STITCH_CLIENT_ID && process.env.STITCH_CLIENT_SECRET);
    res.json({
      datanamix: dnx,
      steps: {
        sa_id:     dnx.enabled ? 'datanamix' : 'smile',
        passport:  'smile',
        bank:      dnx.enabled ? 'datanamix' : 'stitch',
        sanctions: dnx.enabled ? 'datanamix' : 'none',
        address_check: dnx.enabled ? 'datanamix' : 'none',
      },
      smile:  { configured: smileReady },
      stitch: { configured: stitchReady },
    });
  }
);

/* ═══════════════════════════════════════════════════════
   GET /api/fica/checks/:investorId
   What each automated check found, step by step: provider, outcome and the
   reasons — including any sanctions / PEP matches.

   Staff only, and deliberately not part of /status: that one is readable by
   the investor themselves, and a possible watch-list match is not something
   a client is told by a status page. Raw provider responses stay in the
   database; this returns what a reviewer acts on.
   ═══════════════════════════════════════════════════════ */
function _step(status, result) {
  const r = result || {};
  return {
    status:   status || 'skipped',
    provider: r.provider || null,
    product:  r.product || null,
    reasons:  Array.isArray(r.reasons) ? r.reasons.slice(0, 10) : [],
    error:    r.error || null,
  };
}

router.get(
  '/checks/:investorId',
  requireAuth,
  requireRole('admin', 'director', 'fund_manager'),
  async (req, res) => {
    try {
      const { rows: inv } = await pool.query(
        `SELECT id, first_name, last_name, kyc_status, fica_auto_status,
                last_auto_fica_check, last_sanctions_check, fica_manual_reason
           FROM investors WHERE id = $1`, [req.params.investorId]);
      if (!inv.length) return res.status(404).json({ error: 'Investor not found.' });

      const { rows } = await pool.query(
        `SELECT id, trigger, check_date, overall_status,
                id_check_status, id_result, bank_check_status, bank_result,
                sanctions_check_status, sanctions_result,
                address_check_status, address_result,
                review_decision, review_note, reviewed_by, reviewed_by_role, reviewed_at, match_outcome,
                reversed_by, reversed_by_role, reversed_at, reversal_note
           FROM fica_checks
          WHERE investor_id = $1
          ORDER BY check_date DESC
          LIMIT 20`, [req.params.investorId]);

      const checks = rows.map(c => {
        const sanctions = _step(c.sanctions_check_status, c.sanctions_result);
        const m = c.sanctions_result && Array.isArray(c.sanctions_result.matches)
          ? c.sanctions_result.matches : [];
        sanctions.matches = m.slice(0, 20).map(x => ({
          name: x.name, score: x.score, list: x.list,
          programmes: x.programmes || [], dob: x.dob || [], nationality: x.nationality || [],
          remarks: x.remarks || null, id: x.id || null,
        }));
        return {
          id: c.id, trigger: c.trigger, check_date: c.check_date, overall: c.overall_status,
          id_check:  _step(c.id_check_status, c.id_result),
          bank:      _step(c.bank_check_status, c.bank_result),
          sanctions,
          address_check: (() => {
            const a = _step(c.address_check_status, c.address_result);
            const r = c.address_result || {};
            a.onFile = r.onFile || null;
            a.bureau = Array.isArray(r.bureau) ? r.bureau.slice(0, 5) : [];
            a.matchedOn = r.matchedOn || null;
            a.safps = !!r.safps;
            return a;
          })(),
          review: c.review_decision ? {
            decision: c.review_decision, note: c.review_note, by: c.reviewed_by,
            role: c.reviewed_by_role, at: c.reviewed_at, matchOutcome: c.match_outcome || null,
            reversal: c.reversed_at ? { by: c.reversed_by, role: c.reversed_by_role, at: c.reversed_at, note: c.reversal_note } : null,
          } : null,
        };
      });

      /* Only the latest check can be decided; say which, so the panel puts
         the buttons on that one alone. */
      const open = await ficaReview.openReview(req.params.investorId);
      res.json({
        investor: inv[0], checks,
        openReviewId: open ? open.id : null,
        viewer: ficaReview.permissions(req.user),
        watchlist: await ficaReview.watchlistFlag(req.params.investorId),
        /* A declined review no director has reversed: the client is held
           rejected until one does. */
        heldBy: await (async () => {
          const d = await ficaReview.standingDecline(req.params.investorId);
          return d ? { checkId: d.id, by: d.reviewed_by, role: d.reviewed_by_role, at: d.reviewed_at, note: d.review_note } : null;
        })(),
      });
    } catch (err) {
      console.error('FICA checks error:', err.message);
      res.status(500).json({ error: 'Internal server error.' });
    }
  }
);

/* ═══════════════════════════════════════════════════════
   POST /api/fica/checks/:checkId/reverse
   Body: { note }
   A director reverses a declined review. The client goes back to pending,
   to be approved in the ordinary way. The decline and its reversal both
   stay on the check.
   ═══════════════════════════════════════════════════════ */
router.post(
  '/checks/:checkId/reverse',
  requireAuth,
  requireRole('admin', 'director', 'fund_manager'),
  async (req, res) => {
    try {
      const result = await ficaReview.reverse({
        checkId: req.params.checkId, note: req.body && req.body.note, user: req.user,
      });
      res.json({ success: true, ...result });
    } catch (err) {
      if (err instanceof ficaReview.ReviewError) return res.status(err.status).json({ error: err.message });
      console.error('FICA reverse error:', err.message);
      res.status(500).json({ error: 'Internal server error.' });
    }
  }
);

/* ═══════════════════════════════════════════════════════
   GET /api/fica/flags/:investorId
   Whether a client is a confirmed or possible PEP / watch-list match, for
   the banner on their profile. Staff only — the client is never shown it.
   ═══════════════════════════════════════════════════════ */
router.get(
  '/flags/:investorId',
  requireAuth,
  requireRole('admin', 'director', 'fund_manager'),
  async (req, res) => {
    try {
      res.json({ watchlist: await ficaReview.watchlistFlag(req.params.investorId) });
    } catch (err) {
      console.error('FICA flags error:', err.message);
      res.status(500).json({ error: 'Internal server error.' });
    }
  }
);

/* ═══════════════════════════════════════════════════════
   POST /api/fica/checks/:checkId/decision
   Body: { decision: 'approve' | 'decline', note }
   Closes a check held for review. Approving a possible sanctions/PEP match
   is a director's decision; the rest are in services/ficaReview.js.
   ═══════════════════════════════════════════════════════ */
router.post(
  '/checks/:checkId/decision',
  requireAuth,
  requireRole('admin', 'director', 'fund_manager'),
  async (req, res) => {
    try {
      const result = await ficaReview.decide({
        checkId:  req.params.checkId,
        decision: req.body && req.body.decision,
        note:     req.body && req.body.note,
        matchOutcome: req.body && req.body.matchOutcome,
        user:     req.user,
      });
      res.json({ success: true, ...result });
    } catch (err) {
      if (err instanceof ficaReview.ReviewError) return res.status(err.status).json({ error: err.message });
      console.error('FICA decision error:', err.message);
      res.status(500).json({ error: 'Internal server error.' });
    }
  }
);

/* ═══════════════════════════════════════════════════════
   POST /api/fica/webhook/smile
   Smile Identity async result callback.
   Smile retries if no 200 within 10 s — always acknowledge first.
   ═══════════════════════════════════════════════════════ */
router.post('/webhook/smile', async (req, res) => {
  res.sendStatus(200); // acknowledge immediately

  try {
    const payload   = req.body;
    const sigHeader = req.headers['x-smile-signature'] || payload.signature || '';

    if (!smile.verifyWebhook(payload, sigHeader)) {
      console.warn('[Smile Webhook] Invalid signature — ignored.');
      require('../services/attackAlerts').note({ kind: 'forged_callback', source: req.ip, method: req.method,
        path: String(req.originalUrl || '').split('?')[0], ua: req.headers['user-agent'], host: req.hostname });
      return;
    }

    /* Smile embeds the investor ID we passed as partner_params.user_id */
    const investorId = payload.PartnerParams?.user_id || payload.partner_params?.user_id;
    if (!investorId) {
      console.warn('[Smile Webhook] No user_id in PartnerParams — ignored.');
      return;
    }

    const _refusal = await smileCallbackRefusal(payload, sigHeader, investorId);
    if (_refusal) {
      console.warn(`[Smile Webhook] signed but not acted on for ${investorId} — ${_refusal}.`);
      return;
    }
    /* Spent before it is used: a second copy arriving now finds this row. */
    await audit.log({
      actorEmail: 'system', action: 'fica.smile_callback',
      entityType: 'fica_checks', entityId: smileReceipt(sigHeader),
      description: `Smile callback for ${investorId}, sent ${payload.timestamp}`,
    });

    const status = smile.mapResult(payload);

    /* Update the most recent fica_check for this investor */
    await pool.query(
      `UPDATE fica_checks
       SET overall_status = $1, id_result = id_result || $2::jsonb
       WHERE investor_id = $3
         AND id = (SELECT id FROM fica_checks WHERE investor_id = $3 ORDER BY check_date DESC LIMIT 1)`,
      [status, JSON.stringify({ smile_callback: payload }), investorId]
    );

    /* Mirror result to investor record */
    if (status === 'pass') {
      await pool.query(
        `UPDATE investors SET kyc_status='verified', fica_auto_status='pass', updated_at=NOW() WHERE id=$1`,
        [investorId]
      );
    } else if (status === 'fail') {
      await pool.query(
        `UPDATE investors SET kyc_status='rejected', fica_auto_status='fail', updated_at=NOW() WHERE id=$1`,
        [investorId]
      );
    }

    console.log(`[Smile Webhook] ${investorId} → ${status}`);
  } catch (err) {
    console.error('[Smile Webhook] Error:', err.message);
  }
});

/* ═══════════════════════════════════════════════════════
   POST /api/fica/webhook/stitch
   Stitch async result callback (for async bank verification flows).
   ═══════════════════════════════════════════════════════ */
router.post('/webhook/stitch', async (req, res) => {
  // TODO(security): Implement Stitch webhook signature verification
  // The Stitch docs describe HMAC-SHA256 signing. Verify before processing:
  // const sig = req.headers['x-stitch-signature'];
  // if (!sig || !verifyStitchSignature(req.rawBody, sig)) return res.status(401).json({ error: 'Invalid signature' });
  // For now, only process if a STITCH_WEBHOOK_SECRET env var is set:
  if (!process.env.STITCH_WEBHOOK_SECRET) {
    console.warn('[fica] STITCH_WEBHOOK_SECRET not set — rejecting Stitch webhook');
    return res.status(500).json({ error: 'Webhook verification not configured' });
  }
  res.sendStatus(200);
  console.log('[Stitch Webhook] Received:', JSON.stringify(req.body).slice(0, 300));
  /* Extend here if using Stitch async flows */
});

module.exports = router;
module.exports.smileCallbackRefusal = smileCallbackRefusal;
