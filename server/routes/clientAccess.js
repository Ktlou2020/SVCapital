/* ═══════════════════════════════════════════════════════════════════════
   /api/admin — who may use the platform

   POST /clients/:id/suspend     — services/clientSuspension
   POST /clients/:id/reinstate
   GET  /signups/unconfirmed     — sign-ups still waiting on their link, and
                                   when each will be removed (services/signupPurge)

   Admin and director only. The guard is on each route and not on the router:
   this is mounted at /api/admin beside several others, and a router-wide
   guard here would answer for paths that are theirs.
   ═══════════════════════════════════════════════════════════════════════ */
'use strict';

const router = require('express').Router();
const pool   = require('../db/pool');
const { requireAuth, requireRole } = require('../middleware/auth');
const { actorFromRequest } = require('../services/ledger');
const clientSuspension = require('../services/clientSuspension');
const signupPurge      = require('../services/signupPurge');
const signupGate       = require('../services/signupGate');

const staff = [requireAuth, requireRole('admin', 'director')];

for (const [path, move] of [['suspend', clientSuspension.suspend],
                            ['reinstate', clientSuspension.reinstate]]) {
  router.post(`/clients/:id/${path}`, ...staff, async (req, res) => {
    try {
      const out = await move(pool, {
        investorId: req.params.id,
        reason: (req.body || {}).reason,
        actor: actorFromRequest(req),
      });
      res.json({ success: true, ...out });
    } catch (err) {
      if (err instanceof clientSuspension.SuspensionError) {
        return res.status(err.status).json({ error: err.message, code: err.code });
      }
      console.error(`/admin/clients/${path} error:`, err.message);
      res.status(500).json({ error: 'Internal server error.' });
    }
  });
}

router.get('/signups/unconfirmed', ...staff, async (req, res) => {
  try {
    const rows = await signupPurge.waiting(pool);
    res.json({
      data: rows,
      total: rows.length,
      removeAfterHours: signupGate.REMOVE_AFTER_HOURS,
    });
  } catch (err) {
    console.error('/admin/signups/unconfirmed error:', err.message);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

module.exports = router;
