'use strict';

const router = require('express').Router();
const https  = require('https');
const rateLimit = require('express-rate-limit');

/* Public, and every call is one against a paid quota that is counted by
   the day. The site-wide limit of 2 000 requests a quarter of an hour would
   let one address spend it many times over; somebody typing their address
   makes a few dozen. */
const lookupLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 240,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many address lookups — please type the address in by hand.' },
});

/* Public endpoint — geocoding only, no sensitive data */
router.get('/autocomplete', lookupLimiter, (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 200);
  if (!q || q.length < 3) return res.json({ results: [] });

  const apiKey = process.env.GEOAPIFY_API_KEY;
  if (!apiKey) return res.status(503).json({ error: 'Address service not configured' });

  const params = new URLSearchParams({
    text:   q,
    filter: 'countrycode:za',
    format: 'json',
    apiKey,
    limit:  6,
  });

  const hReq = https.get(
    `https://api.geoapify.com/v1/geocode/autocomplete?${params}`,
    upRes => {
      let data = '';
      upRes.on('data', c => data += c);
      upRes.on('end', () => {
        try { res.json(JSON.parse(data)); }
        catch { res.status(502).json({ error: 'Address service error' }); }
      });
    }
  );
  hReq.on('error', () => res.status(502).json({ error: 'Address service unavailable' }));
});

module.exports = router;
