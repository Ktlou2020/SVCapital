/* ═══════════════════════════════════════════
   Auth Middleware — JWT verification
   ═══════════════════════════════════════════ */
'use strict';

const jwt = require('jsonwebtoken');
const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET) console.error('[auth] CRITICAL: JWT_SECRET env var is not set — all authenticated requests will be rejected');

/* Purposes that are nevertheless real sessions. See requireAuth below. */
const SESSION_PURPOSES = new Set(['admin_view_as']);

/**
 * Verify JWT from Authorization header or cookie.
 * Sets req.user = { id, email, role, ... }
 */
function requireAuth(req, res, next) {
  const authHeader = req.headers['authorization'];
  const tokenFromHeader = authHeader && authHeader.startsWith('Bearer ')
    ? authHeader.slice(7)
    : null;
  const tokenFromCookie = req.cookies && req.cookies['svc_token'];
  const token = tokenFromHeader || tokenFromCookie;

  if (!token) {
    return res.status(401).json({ error: 'Unauthorised — no token provided.' });
  }

  try {
    const payload = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] });
    /* A HALF-FINISHED LOGIN IS NOT A SESSION.
       The 2FA step issues a short-lived token carrying a `purpose` — the password
       or PIN was right, but the second factor has not been given yet. It is signed
       with the same secret as a real session token, so without this check it
       satisfies every route gated on requireAuth alone, and one factor is enough
       to reach them. Password-reset tokens carry a purpose for the same reason and
       are likewise verified by the routes that expect them, never here.

       The list is of purposes that ARE sessions, not of ones that are not, so a
       purpose added later is refused until somebody decides otherwise. One token
       is deliberately both: the admin "View as Investor" magic link is minted as a
       purpose and then stored as the session token by the portal, so it is named
       here rather than broken. */
    if (payload && payload.purpose && !SESSION_PURPOSES.has(payload.purpose)) {
      return res.status(401).json({ error: 'Unauthorised — this token is not a session.' });
    }
    req.user = payload;
    next();
  } catch (err) {
    return res.status(401).json({ error: 'Unauthorised — invalid or expired token.' });
  }
}

/**
 * Require one of the listed roles.
 * Usage: requireRole('admin','director')
 */
function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: 'Unauthorised.' });
    if (!roles.includes(req.user.role)) {
      return res.status(403).json({ error: `Forbidden — requires role: ${roles.join(' | ')}.` });
    }
    next();
  };
}

/**
 * Optional auth — attaches req.user if token is valid, but doesn't block.
 */
function optionalAuth(req, res, next) {
  const authHeader = req.headers['authorization'];
  const token = (authHeader && authHeader.startsWith('Bearer '))
    ? authHeader.slice(7)
    : (req.cookies && req.cookies['svc_token']);
  if (token) {
    try {
      const payload = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] });
      /* Same rule as requireAuth: a `purpose` token is a login in progress, not a
         signed-in person, so it must not become req.user for anything downstream
         that treats a present req.user as proof of identity. */
      if (!payload.purpose || SESSION_PURPOSES.has(payload.purpose)) req.user = payload;
    } catch (_) {}
  }
  next();
}

module.exports = { requireAuth, requireRole, optionalAuth };
