'use strict';
/* ─── What a signed token cannot say about itself ───────────────────────────
   A JWT proves one thing: that this server signed it, some time ago. It does
   not know whether the person has since signed out, changed their password,
   been deactivated, or had the token copied off their machine. Until this
   file existed nothing else knew either — requireAuth checked the signature
   and stopped, so a staff token was good for eight hours no matter what
   happened in them, and /logout carried a TODO saying so.

   Two questions are asked here on every authenticated request.

   1. HAS IT BEEN REVOKED?
      · sessions_valid_from on the account — a token issued before it is dead.
        That is "sign out everywhere", a password reset, an admin clearing
        somebody's authenticator, a recovery-code sign-in.
      · the account itself — a deactivated employee or user holds no session,
        whatever their token says. Their role is IN the token, so without this
        a dismissed admin stayed an admin until the token ran out.
      · revoked_tokens — this one token, by its jti. That is "sign out" on one
        device, which must not sign the others out.

   2. IS IT BEING USED WHERE IT WAS ISSUED?
      The browser keeps the token in localStorage, where any script on the
      page can read it, and the content policy has to allow inline scripts. So
      one injected script anywhere could lift a token and replay it from
      another machine for the rest of its life. A token issued to a browser
      now carries the hash of a random value held in an httpOnly cookie — which
      script cannot read — and is refused without that cookie beside it. The
      token can still be copied. It is no use anywhere else.

   Both answers are cached for a few seconds per token. A revocation made in
   this process clears the cache at once; another instance learns within the
   TTL, which is the price of not asking the database on every request.
   ──────────────────────────────────────────────────────────────────────── */
const crypto = require('crypto');

const TTL_MS      = 15 * 1000;
const BIND_COOKIE = 'svc_bind';
const IS_PROD     = process.env.NODE_ENV === 'production';
const UUID_RE     = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/* The app's WebView talks to the API from another origin, where this cookie is
   a third-party one and is not sent back. Its tokens are therefore never bound;
   they also do not sit in a browser beside the rest of the web. */
const NATIVE_ORIGINS = new Set(['capacitor://localhost', 'https://localhost',
                                'http://localhost', 'ionic://localhost']);

const cache = new Map();          // key -> { at, verdict }
function clearCache() { cache.clear(); }

/* ─── Revocation ─────────────────────────────────────────────────────────── */

/* Which account a session token belongs to. A staff token names an employee;
   anything else with a users id names a user. A token with neither — the
   15-minute admin view-as link — has no account row to ask and is checked
   only against revoked_tokens. */
function subjectOf(payload) {
  if (payload && payload.empId) return { table: 'employees', id: String(payload.empId) };
  if (payload && payload.id && UUID_RE.test(String(payload.id))) {
    return { table: 'users', id: String(payload.id) };
  }
  return null;
}

async function lookup(pool, payload) {
  const subject = subjectOf(payload);
  const jobs = [];

  jobs.push(payload.jti
    ? pool.query('SELECT 1 FROM revoked_tokens WHERE jti = $1', [String(payload.jti)])
        .then(r => r.rowCount > 0)
    : Promise.resolve(false));

  jobs.push(!subject ? Promise.resolve(undefined)
    : subject.table === 'employees'
      ? pool.query(
          `SELECT (COALESCE(status, 'active') = 'active') AS active, sessions_valid_from
             FROM employees WHERE id = $1`, [subject.id]).then(r => r.rows[0] || null)
      : pool.query(
          /* unconfirmed: a sign-up whose address nobody has confirmed. Not a
             reason to refuse the session — it is how the sign-up page finishes
             its work — but the middleware lets it do nothing else. See
             services/signupGate. */
          `SELECT (is_active IS NOT FALSE) AS active, sessions_valid_from,
                  (signup_gated IS TRUE AND email_confirm_pending IS TRUE) AS unconfirmed
             FROM users WHERE id = $1`, [subject.id]).then(r => r.rows[0] || null));

  const [tokenRevoked, account] = await Promise.all(jobs);

  if (tokenRevoked) return { ok: false, reason: 'signed_out' };
  if (account === undefined) return { ok: true };          // no account to ask
  /* The row is gone. For staff that is a dismissal by deletion, and the token
     still says "admin"; it must not outlive the person's record. A client's
     token is left to run out instead — it lasts thirty minutes, names no
     privileged role, and every route it could reach looks the account up and
     finds nothing. */
  if (account === null) {
    return subject.table === 'employees'
      ? { ok: false, reason: 'no_account' }
      : { ok: true };
  }
  if (!account.active) return { ok: false, reason: 'inactive' };
  if (account.sessions_valid_from) {
    /* Whole seconds on both sides: iat is in seconds, so a token minted in the
       same second as the revocation that preceded it — a password reset that
       signs you straight back in — must not be caught by its own broom. */
    const validFromSec = Math.floor(new Date(account.sessions_valid_from).getTime() / 1000);
    if (!payload.iat || payload.iat < validFromSec) return { ok: false, reason: 'revoked' };
  }
  if (account.unconfirmed) return { ok: true, limited: true };
  return { ok: true };
}

/* Throws only when the database cannot be asked AND nothing is cached — the
   caller turns that into a 503, not a 401, so a blip does not read as "you
   have been signed out" and throw everybody back to the login page. */
async function check(pool, payload) {
  const subject = subjectOf(payload);
  const key = `${subject ? subject.table + ':' + subject.id : '-'}|${payload.iat || 0}|${payload.jti || ''}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.verdict;
  let verdict;
  try {
    verdict = await lookup(pool, payload);
  } catch (err) {
    if (hit) return hit.verdict;      // stale beats nothing, for a few seconds
    throw err;
  }
  cache.set(key, { at: Date.now(), verdict });
  if (cache.size > 5000) {
    const cutoff = Date.now() - TTL_MS;
    for (const [k, v] of cache) if (v.at < cutoff) cache.delete(k);
  }
  return verdict;
}

/* End every session an account has. The time comes from THIS clock, the one
   that stamps iat, and not from the database's NOW(): two clocks a second
   apart would have this refusing the token issued right after it. */
async function revokeAccount(pool, { userId, empId } = {}) {
  const at = new Date(Math.floor(Date.now() / 1000) * 1000);
  if (empId) {
    await pool.query('UPDATE employees SET sessions_valid_from = $1 WHERE id = $2', [at, String(empId)]);
  }
  if (userId && UUID_RE.test(String(userId))) {
    await pool.query('UPDATE users SET sessions_valid_from = $1 WHERE id = $2', [at, String(userId)]);
    await pool.query('DELETE FROM sessions WHERE user_id = $1', [String(userId)]).catch(() => {});
  }
  clearCache();
}

/* End one session: this token and no other. */
async function revokeToken(pool, payload) {
  if (!payload || !payload.jti || !payload.exp) return false;
  await pool.query(
    `INSERT INTO revoked_tokens (jti, expires_at) VALUES ($1, to_timestamp($2))
     ON CONFLICT (jti) DO NOTHING`, [String(payload.jti), Number(payload.exp)]);
  /* Tidy as we go — a row is dead weight once its token would have expired. */
  pool.query('DELETE FROM revoked_tokens WHERE expires_at < NOW()').catch(() => {});
  clearCache();
  return true;
}

/* ─── Binding ────────────────────────────────────────────────────────────── */

const bindingOff = () => process.env.SESSION_BINDING === 'off';
const hashOf = v => crypto.createHash('sha256').update(String(v)).digest('base64url').slice(0, 32);
const isNative = req => NATIVE_ORIGINS.has(String((req.headers && req.headers.origin) || ''));

/* Hands every browser the cookie, so that by the time it signs in it has had
   the chance to send it back. Mounted on /api/. */
function seedBindCookie(req, res, next) {
  try {
    if (!bindingOff() && !isNative(req) && !(req.cookies && req.cookies[BIND_COOKIE])) {
      res.cookie(BIND_COOKIE, crypto.randomBytes(32).toString('base64url'), {
        httpOnly: true, secure: IS_PROD, sameSite: 'lax', path: '/',
        maxAge: 365 * 24 * 60 * 60 * 1000,
      });
    }
  } catch (_) { /* a cookie we could not set only means an unbound token */ }
  next();
}

/* The claim to put in a token being issued on this request, or null.

   PROOF BEFORE BINDING. A token is bound only when the request that asks for
   it ARRIVED WITH the cookie — that is, only when this browser has already
   shown it sends the cookie back. Binding on the strength of a cookie being
   set in the same response would lock out every browser that then failed to
   return it, and there would be no way to know from here which those are. A
   first sign-in from a browser that has never called the API is therefore
   unbound, and becomes bound at its next refresh or sign-in. */
function bindClaim(req) {
  if (bindingOff() || !req || isNative(req)) return null;
  const v = req.cookies && req.cookies[BIND_COOKIE];
  return v ? hashOf(v) : null;
}

/* Is this token being presented by the browser it was issued to? A token with
   no claim was issued unbound and is accepted as before. */
function bindingOk(req, payload) {
  if (!payload || !payload.bnd || bindingOff()) return true;
  const v = req.cookies && req.cookies[BIND_COOKIE];
  if (!v) return false;
  const a = Buffer.from(hashOf(v)), b = Buffer.from(String(payload.bnd));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/* The claims every session token carries: an id of its own, so it can be
   signed out singly, and the binding where one has been earned. */
function sessionClaims(req) {
  const bnd = bindClaim(req);
  return Object.assign({ jti: crypto.randomUUID() }, bnd ? { bnd } : {});
}

module.exports = {
  check, revokeAccount, revokeToken, clearCache, subjectOf,
  seedBindCookie, bindClaim, bindingOk, sessionClaims,
  BIND_COOKIE, TTL_MS,
};
