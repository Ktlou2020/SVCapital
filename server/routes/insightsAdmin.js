'use strict';
/* ═══════════════════════════════════════════════════════════
   /api/admin/insights — what the console needs that the public
   article routes must not expose.

   PREVIEW RENDERS THROUGH THE PUBLISHED GATE, deliberately. The console
   already normalises what its editor produces so an author sees roughly
   what will be stored, but services/articleMarkup.js is what decides what
   a reader actually gets, and the two are allowed to disagree — the
   normaliser is a convenience and the gate is the rule. A preview drawn
   by the editor would therefore show the author the editor's opinion,
   which is the one thing already visible on screen.

   So the body is posted here and comes back as the exact HTML the public
   page will emit. A construct the gate refuses shows up in the preview as
   the words it falls back to, before publishing rather than after.

   It writes nothing. The article is saved the way it always was, through
   /api/tables/insights.
   ═══════════════════════════════════════════════════════════ */

const router = require('express').Router();
const { requireAuth, requireRole } = require('../middleware/auth');
const { renderArticleBody } = require('../services/articleMarkup');

router.use(requireAuth, require('../middleware/staffOnly').requireConsole);

/* The same ceiling the console's own save path is given (index.js raises
   the json limit for /api/tables/insights to 8mb), so an article that can
   be saved can also be previewed. */
router.post('/preview', require('express').json({ limit: '8mb' }), (req, res) => {
  const body = (req.body && req.body.body);
  if (typeof body !== 'string') {
    return res.status(400).json({ error: 'Send the article body as a string.' });
  }
  try {
    return res.json({ html: renderArticleBody(body) });
  } catch (err) {
    console.error('[insights/preview]', err.message);
    return res.status(500).json({ error: 'Could not render the preview.' });
  }
});

module.exports = router;
