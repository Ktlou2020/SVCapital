/* ═══════════════════════════════════════════
   Auth Middleware — JWT verification
   ═══════════════════════════════════════════ */
'use strict';

const jwt = require('jsonwebtoken');
const sessionGuard = require('../services/sessionGuard');
const signupGate   = require('../services/signupGate');
const JWT_SECRET = process.env.JWT_SECRET;

/* Required lazily: db/pool opens a connection pool on load, and this file is
   also loaded by scripts that have no database to open one against. */
let _pool = null;
const pool = () => (_pool || (_pool = require('../db/pool')));
if (!JWT_SECRET) console.error('[auth] CRITICAL: JWT_SECRET env var is not set — all authenticated requests will be rejected');

/* Purposes that are nevertheless real sessions. See requireAuth below. */
const SESSION_PURPOSES = new Set(['admin_view_as']);

/**
 * Verify JWT from Authorization header or cookie.
 * Sets req.user = { id, email, role, ... }
 */
async function requireAuth(req, res, next) {
  const authHeader = req.headers['authorization'];
  const tokenFromHeader = authHeader && authHeader.startsWith('Bearer ')
    ? authHeader.slice(7)
    : null;
  const tokenFromCookie = req.cookies && req.cookies['svc_token'];
  const token = tokenFromHeader || tokenFromCookie;

  if (!token) {
    return res.status(401).json({ error: 'Unauthorised — no token provided.' });
  }

  let verified;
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
    verified = payload;
  } catch (err) {
    return res.status(401).json({ error: 'Unauthorised — invalid or expired token.' });
  }

  /* A GOOD SIGNATURE IS NOT THE END OF IT. The signature says this server
     issued the token; it cannot say whether the person has since signed out,
     been deactivated, or had the token copied to another machine. See
     services/sessionGuard for both questions. */
  if (!sessionGuard.bindingOk(req, verified)) {
    return res.status(401).json({
      error: 'Unauthorised — this session belongs to another browser. Please sign in again.',
      code: 'session_binding',
    });
  }
  let verdict;
  try {
    verdict = await sessionGuard.check(pool(), verified);
  } catch (err) {
    /* 503, not 401. The database could not be asked, which is not the same as
       the answer being no — a 401 here would sign everybody out of a platform
       that is merely having a bad second. */
    console.error('[auth] could not verify session state:', err.message);
    return res.status(503).json({ error: 'Could not verify your session just now. Please try again.' });
  }
  if (!verdict.ok) {
    return res.status(401).json({
      error: 'Unauthorised — this session has ended. Please sign in again.',
      code: 'session_' + verdict.reason,
    });
  }
  /* A SIGN-UP THAT HAS NOT CONFIRMED ITS ADDRESS can finish signing up and
     do nothing else. Asked here, of the account and not of the token, so it
     holds for every token the account could come by and lifts by itself the
     moment the link is opened. See services/signupGate. */
  if (verdict.limited && !signupGate.allows(req)) {
    return res.status(401).json({ error: signupGate.MESSAGE, code: signupGate.CODE });
  }
  /* For the few routes it may reach, which hold it to a sign-up's worth. */
  if (verdict.limited) req.signupOnly = true;
  req.user = verified;
  next();
}

/**
 * Require one of the listed roles.
 * Usage: requireRole('admin','director')
 */
function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: 'Unauthorised.' });
    if (!roles.includes(req.user.role)) {
      /* Read by services/attackAlerts: a CLIENT turned away from a function
         that is not for clients is worth more than an ordinary refusal.
         Marking it must never be able to break the refusal itself. */
      if (!roles.includes('investor') && res.locals) res.locals.staffOnly = true;
      return res.status(403).json({ error: `Forbidden — requires role: ${roles.join(' | ')}.` });
    }
    next();
  };
}

/**
 * Optional auth — attaches req.user if token is valid, but doesn't block.
 */
async function optionalAuth(req, res, next) {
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
      if (!payload.purpose || SESSION_PURPOSES.has(payload.purpose)) {
        /* A revoked or misplaced token is treated as no token at all here:
           this middleware never blocks, it only declines to say who you are. */
        /* And an unconfirmed sign-up is nobody yet, unless this is one of
           the few things it may do. */
        if (sessionGuard.bindingOk(req, payload)) {
          const verdict = await sessionGuard.check(pool(), payload);
          if (verdict.ok && (!verdict.limited || signupGate.allows(req))) req.user = payload;
        }
      }
    } catch (_) {}
  }
  next();
}

module.exports = { requireAuth, requireRole, optionalAuth };
