#!/usr/bin/env node
/* The PIN no longer opens the staff door. A Google Authenticator code does.
 *
 * ASKED FOR: "I want to replace the pin with the google authenticator pin.
 *             This must be enforced for everyone immediately."
 *
 * Before this, /team/login.html traded an email and a 6-digit PIN for a staff
 * session, and the authenticator was an optional second step. Now the six
 * digits ARE the authenticator code, and there is no branch anywhere in which
 * a PIN produces a session.
 *
 * ENFORCED IMMEDIATELY had one unavoidable consequence, and getting it wrong
 * would have been worse than not shipping: NOBODY WAS ENROLLED. Enrolment
 * lived inside the console, so making the code mandatory with no other way in
 * would have locked every member of staff out of production, permanently,
 * with no admin left who could fix it. So the PIN survives in exactly two
 * places, neither of them a login:
 *
 *   · FIRST ENROLMENT — it proves who is claiming the account, and buys a QR
 *     code rather than a session. It is refused the moment that account has
 *     an authenticator, so the window is "until this person enrols", and they
 *     are being asked to do it right now.
 *   · LOST-PHONE RECOVERY — beside a single-use recovery code, so losing a
 *     phone does not reduce the account to one secret.
 *
 * WHAT THIS CHECK HOLDS, and every one of them is a way back to a PIN login:
 *
 *   · No path issues a staff session on a PIN. Asserted by driving the real
 *     routes, not by reading them: a correct PIN at the login endpoint has to
 *     come back without a token.
 *   · The bootstrap closes after enrolment, or the PIN stays a way in forever.
 *   · Recovery is still two secrets.
 *   · Changing phones never leaves an account unenrolled — which, now that the
 *     code is the only credential, is a lockout rather than an inconvenience.
 *   · The password login at /login.html cannot be used to walk around the
 *     whole thing, which it could while admin and director accounts on the
 *     `users` table were handed a console session for a password.
 *   · An investor is NOT dragged into any of it. The mandate is about who can
 *     reach the console, not about every client of the platform.
 *   · A login in progress is not a session: `staff_enrol` and `user_enrol`
 *     join `2fa_pending` as purposes requireAuth refuses.
 *   · The secret never leaves the server.
 *
 * Run: node server/scripts/check-staff-2fa.cjs
 */
'use strict';

const path   = require('path');
const fs     = require('fs');
const crypto = require('crypto');
const { Pool } = require('pg');
const ROOT = path.join(__dirname, '..', '..');

let pass = 0, fail = 0;
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}${detail ? `\n      ${detail}` : ''}`); }
};

const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8');
const AUTH_ROUTES = read('server/routes/auth.js');
const MIDDLEWARE  = read('server/middleware/auth.js');
const TABLES      = read('server/routes/tables.js');
const ADMIN_ROUTE = read('server/routes/manualCredit.js');
const LOGIN_PAGE  = read('team/login.html');
const PW_PAGE     = read('login.html');
const APP_LOGIN   = read('mobile/src/login.html');
const ADMIN_JS    = read('admin/js/admin.js');
const ADMIN_HTML  = read('admin/index.html');
const SETUP       = read('server/db/setup.js');
const SERVICE     = read('server/services/staffTotp.js');

/* An independent HOTP, so the test does not ask the implementation under test
   whether it agrees with itself. RFC 4226 over the base32 secret. */
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function b32Decode(str) {
  str = String(str).toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0, val = 0; const out = [];
  for (const ch of str) {
    const i = B32.indexOf(ch); if (i < 0) continue;
    val = (val << 5) | i; bits += 5;
    if (bits >= 8) { out.push((val >>> (bits - 8)) & 0xff); bits -= 8; }
  }
  return Buffer.from(out);
}
function codeFor(secret, counter) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac('sha1', b32Decode(secret)).update(msg).digest();
  const off = h[19] & 0xf;
  return String(((h.readUInt32BE(off) & 0x7fffffff) % 1_000_000)).padStart(6, '0');
}
const nowCounter = () => Math.floor(Date.now() / 30000);

/* Narrow a source read to one route handler, so an assertion about this route
   cannot be satisfied by the next one along. */
function handler(src, startNeedle, endNeedle) {
  const i = src.indexOf(startNeedle);
  const j = endNeedle ? src.indexOf(endNeedle, i + 1) : -1;
  if (i < 0) return '';
  return src.slice(i, j > i ? j : undefined);
}

(async () => {
  let srv;
  const db = process.env.DATABASE_URL
    ? new Pool({ connectionString: process.env.DATABASE_URL }) : null;
  try {

  /* ─── Source-level invariants ──────────────────────────────────────────── */

  console.log('\n  The PIN is not a login credential any more');

  const tokenFn = handler(AUTH_ROUTES, "router.post('/staff-token'",
                                       "router.post('/staff-enrol/begin'");
  ok('/staff-token reads a code, and never a PIN',
     /req\.body\.code/.test(tokenFn) && !/\bpin\b/.test(tokenFn.replace(/\/\*[\s\S]*?\*\//g, '')),
     'a pin read anywhere in this handler is a pin that can still open the door');

  ok('  and it never consults the PIN hash',
     !/pinMatches/.test(tokenFn),
     'the function that compares PINs has no business in the login path');

  ok('/set-pin is gone',
     !/router\.post\('\/set-pin'/.test(AUTH_ROUTES),
     'it existed to choose the credential this change retires');

  ok('  and exactly one statement writes a staff PIN',
     (AUTH_ROUTES.match(/SET pin_hash/g) || []).length === 1,
     'two writers is two things to keep honest; the seed in setup.js relies on this');

  ok('  which lives in enrolment, not in a login',
     /SET pin_hash/.test(handler(AUTH_ROUTES, "router.post('/staff-enrol/complete'",
                                              "router.post('/staff-2fa/recover'")),
     'the PIN is now chosen on the way to attaching an authenticator');

  console.log('\n  The enrolment bootstrap, and the fact that it closes');

  const beginFn = handler(AUTH_ROUTES, "router.post('/staff-enrol/begin'",
                                       "router.post('/staff-enrol/complete'");
  ok('/staff-enrol/begin refuses an account that already has an authenticator',
     /if \(emp\.totp_enabled\)/.test(beginFn)
     && beginFn.indexOf('proveForEnrolment') > 0
     && beginFn.indexOf('emp.totp_enabled') < beginFn.indexOf('proveForEnrolment'),
     'checked BEFORE the PIN or code, so an enrolled account never even weighs one');

  ok('  and it issues no session, only a setup token',
     !/issueStaffJwt/.test(beginFn) && /purpose: 'staff_enrol'/.test(beginFn),
     'if a PIN could get a session here, nothing above this line would matter');

  const completeFn = handler(AUTH_ROUTES, "router.post('/staff-enrol/complete'",
                                          "router.post('/staff-2fa/recover'");
  ok('/staff-enrol/complete demands a code before it issues anything',
     completeFn.indexOf('staffTotp.completeEnrol') < completeFn.indexOf('issueStaffJwt'),
     'the app has to prove it holds the secret, or enrolment is just a PIN login with extra steps');

  console.log('\n  Lost phone: still two secrets');

  const recoverFn = handler(AUTH_ROUTES, "router.post('/staff-2fa/recover'",
                                         "const _empIdOf");
  ok('recovery needs email, PIN and a recovery code',
     /!email \|\| !pin \|\| !recoveryCode/.test(recoverFn),
     'a recovery code alone would be a one-secret login');

  ok('  and the PIN is checked before the code is spent',
     recoverFn.indexOf('pinMatches') < recoverFn.indexOf('consumeRecoveryCode'),
     'otherwise a wrong PIN still burns one of the eight codes');

  ok('  a wrong recovery code counts against the lockout',
     /consumeRecoveryCode[\s\S]{0,260}?countStaffFailure/.test(recoverFn),
     'eight live codes with unlimited guesses is a different thing entirely');

  console.log('\n  Changing phones never leaves an account unenrolled');

  ok('replacing the authenticator needs a code from BOTH phones',
     /if \(!currentToken \|\| !newSecret \|\| !newToken\)/.test(SERVICE),
     'the current one proves identity, the new one proves the new phone works');

  ok('  and the swap keeps totp_enabled true throughout',
     /UPDATE employees SET totp_secret = \$1, totp_last_counter = \$2\s*\n?\s*WHERE id = \$3 AND totp_enabled = true/.test(SERVICE),
     'disable-then-enrol would leave a gap in which nobody can sign in at all');

  ok('staff cannot switch two-factor off at all',
     /router\.post\('\/staff-2fa\/disable', requireAuth, \(req, res\) => \{\s*res\.status\(403\)/.test(AUTH_ROUTES),
     'with the code as the only credential, "off" is not a setting but a lockout');

  ok('  and the console offers moving phones instead of disabling',
     /tfa-replace-btn/.test(ADMIN_HTML) && /tfaStartReplace/.test(ADMIN_JS),
     'a refused endpoint with a button still pointing at it is a bug report waiting to happen');

  ok('  the Disable button is shown only where 2FA is optional',
     /disableBtn\.style\.display = \(enabled && !mandatory\)/.test(ADMIN_JS)
     && /replaceBtn\.style\.display = \(enabled && mandatory\)/.test(ADMIN_JS),
     'asserting the buttons merely exist says nothing about who is offered which');

  ok('  and "mandatory" means staff, by either door',
     /const mandatory = staff \|\| \['admin', 'director'\]\.includes\(/.test(ADMIN_JS),
     'a staff member on the password door is just as covered as one on the PIN door');

  console.log('\n  The password door cannot be used to walk around it');

  const loginFn = handler(AUTH_ROUTES, "router.post('/login'", "router.get('/check-id'");
  ok('/login refuses a session to an admin or director with no authenticator',
     /\['admin', 'director'\]\.includes\(user\.role\)[\s\S]{0,400}?requiresEnrolment: true/.test(loginFn),
     'the console admits both doors, so a mandate on one door is a formality');

  ok('  and that branch comes before the session is signed',
     loginFn.indexOf('requiresEnrolment') < loginFn.indexOf('signToken'),
     'after signToken the session already exists and the branch is decoration');

  ok('  an INVESTOR is left alone',
     !/\binvestor\b/.test((loginFn.match(/requiresEnrolment[\s\S]{0,300}/) || [''])[0]),
     'this is about reaching the console, not about every client carrying an authenticator');

  const disableFn = handler(AUTH_ROUTES, "router.post('/2fa/disable'", "router.post('/2fa/enrol-complete'");
  ok('/2fa/disable refuses the staff roles the mandate covers',
     /\['admin', 'director'\]\.includes\(req\.user\.role\)/.test(disableFn)
     && disableFn.indexOf("req.user.role") < disableFn.indexOf('totp_secret'),
     'an admin could otherwise turn off the thing that was just made compulsory');

  ok('  while an investor may still turn theirs off',
     /An investor still may/.test(disableFn),
     'optional for clients is the whole distinction being drawn');

  const enrolCompleteFn = handler(AUTH_ROUTES, "router.post('/2fa/enrol-complete'", "router.post('/2fa/recover'");
  ok('/2fa/enrol-complete is for staff roles only',
     /!\['admin', 'director'\]\.includes\(user\.role\)[\s\S]{0,200}?403/.test(enrolCompleteFn),
     'it is reached with a token minted from a password; it must not enrol anybody else');

  console.log('\n  A login in progress is still not a session');

  process.env.JWT_SECRET = process.env.JWT_SECRET || 'check-only-not-a-real-secret';
  const jwt = require('jsonwebtoken');
  const mw  = require(path.join(ROOT, 'server/middleware/auth.js'));
  const sign = payload => jwt.sign(payload, process.env.JWT_SECRET, { expiresIn: '5m' });
  /* Awaited: the middleware became async when it started asking whether a
     session had been revoked, so a synchronous look at `nexted` would see the
     moment before the answer rather than the answer. */
  const drive = async (fn, token) => {
    let status = null, nexted = false;
    const req = { headers: { authorization: `Bearer ${token}` }, cookies: {} };
    const res = { status(c) { status = c; return this; }, json() { return this; } };
    await fn(req, res, () => { nexted = true; });
    return { status, nexted, user: req.user };
  };

  for (const [label, purpose] of [
    ['the 2FA pending token', '2fa_pending'],
    ['the staff enrolment token', 'staff_enrol'],
    ['the password-door enrolment token', 'user_enrol'],
    ['a password-reset token', 'password_reset'],
  ]) {
    const r = await drive(mw.requireAuth, sign({ purpose, userId: 'u-1', empId: 'EMP-1' }));
    ok(`requireAuth refuses ${label}`, r.nexted === false && r.status === 401,
       'the two new enrolment purposes must inherit this, not sit outside it');
  }

  /* No empId and no users id, so there is no account row to consult and this
     stays a test of the purpose rule alone. What a session with a real account
     behind it has to survive is check-session-guard's business. */
  const real = await drive(mw.requireAuth, sign({ id: 'u-1', role: 'admin' }));
  ok('  while a completed session still passes',
     real.nexted === true && real.user && real.user.role === 'admin');

  const viewAs = await drive(mw.requireAuth, sign({ sub: 'INV-1', role: 'investor',
                                                    purpose: 'admin_view_as', investorId: 'INV-1' }));
  ok('  and the admin view-as magic link still opens a session',
     viewAs.nexted === true && viewAs.user && viewAs.user.investorId === 'INV-1',
     'the portal stores that token as svc_token; refusing it breaks View as Investor');

  ok('  the exception is a named allowlist, so a new purpose is refused by default',
     /SESSION_PURPOSES\s*=\s*new Set\(\[\s*'admin_view_as'\s*\]\)/.test(MIDDLEWARE)
     && /!SESSION_PURPOSES\.has\(payload\.purpose\)/.test(MIDDLEWARE),
     'a denylist would have let staff_enrol and user_enrol straight through');

  console.log('\n  The secret never leaves the server');

  const stripEmployees = (TABLES.match(/employees:\s*\[[^\]]*\]/s) || [''])[0];
  ok('employees responses strip totp_secret',
     /totp_secret/.test(stripEmployees));
  ok('  and it is stripped unconditionally, with no role carve-out',
     !/c\s*===\s*'totp_secret'/.test(TABLES));
  ok('  while totp_enabled stays readable',
     !/'totp_enabled'/.test(stripEmployees),
     'who has an authenticator is what the console reports and the login branches on');
  /* Both of these windows have to stop at the handler's own end. A first
     version ran past it into STAFF_COLS, which names pin_hash perfectly
     legitimately, and reported a leak that was not there. */
  const lookupFn = handler(AUTH_ROUTES, "router.post('/staff-lookup'", '/* ─── THE STAFF DOOR');
  ok('the login lookup does not hand out the PIN hash',
     lookupFn.length > 200 && !/pin_hash/.test(lookupFn),
     'it returns the employee row to an unauthenticated caller');
  const publicFn = handler(AUTH_ROUTES, 'const publicStaff = emp', '/* ─── POST /api/auth/staff-token');
  ok('  and the session responses return only display fields',
     publicFn.length > 100 && !/pin_hash|id_number/.test(publicFn),
     'the page needs a name and an avatar colour, not a hash');

  console.log('\n  The screens');

  ok('the staff login posts a code to /staff-token',
     /body: JSON\.stringify\(\{ email: _foundEmployee\.email, code \}\)/.test(LOGIN_PAGE),
     'if it still posted a pin the server would reject it and nobody could sign in');

  ok('  and asks for an authenticator code, not a PIN',
     /Enter your authenticator code/.test(LOGIN_PAGE)
     && !/>Enter your PIN</.test(LOGIN_PAGE),
     'the label is the only thing telling somebody which six digits to type');

  ok('  it carries the enrolment screens',
     /id="stepEnrolPin"/.test(LOGIN_PAGE) && /id="stepEnrolQr"/.test(LOGIN_PAGE)
     && /id="stepCodes"/.test(LOGIN_PAGE),
     'without these the mandate is a locked door — nobody is enrolled yet');

  ok("  and posts to both halves of enrolment, exactly",
     /'\/api\/auth\/staff-enrol\/begin'/.test(LOGIN_PAGE)
     && /'\/api\/auth\/staff-enrol\/complete'/.test(LOGIN_PAGE),
     'a near-miss URL 404s and the only way in stops working');

  ok('  the recovery form collects all three things the server wants',
     /id="fpEmailInput"/.test(LOGIN_PAGE) && /id="fpPinInput"/.test(LOGIN_PAGE)
     && /id="fpCodeInput"/.test(LOGIN_PAGE)
     && /'\/api\/auth\/staff-2fa\/recover'/.test(LOGIN_PAGE),
     'a form missing the PIN field cannot satisfy a route that requires it');

  ok('  and the recovery codes cannot be clicked past without a word',
     /id="codesSaved"/.test(LOGIN_PAGE) && /btnCodesDone'\)\.disabled/.test(LOGIN_PAGE),
     'they are shown once; a redirect on a timer loses them');

  ok('the page it points people at the PIN for is recovery, not sign-in',
     /You will not sign in with it/.test(LOGIN_PAGE),
     'somebody choosing a PIN here will otherwise expect to log in with it');

  ok('the password login handles the enrolment response',
     /data\.requiresEnrolment/.test(PW_PAGE) && /'auth\/2fa\/enrol-complete'/.test(PW_PAGE),
     'requiresEnrolment comes back 200 with no token — unhandled, it stores undefined');

  ok('  and so does the app login, rather than storing an empty session',
     /data\.requiresEnrolment/.test(APP_LOGIN),
     'mobile/src/login.html SHADOWS the shared page, so the web fix does not reach it');

  ok('  both pages can draw a QR code',
     /qrcode\.min\.js/.test(PW_PAGE) && /qrcode\.min\.js/.test(LOGIN_PAGE),
     'the key is typeable as a fallback, but nobody should have to');

  console.log('\n  The schema');

  ok('employees carries a spent-counter column',
     /ALTER TABLE employees ADD COLUMN totp_last_counter BIGINT/.test(SETUP));
  ok('staff recovery codes have their own table',
     /CREATE TABLE IF NOT EXISTS employee_recovery_codes/.test(SETUP)
     && /employee_id TEXT NOT NULL REFERENCES employees\(id\)/.test(SETUP));

  /* ─── Behaviour, against a real database and the real routes ──────────── */

  if (!db) {
    console.log('\n  SKIP  no DATABASE_URL — source checks only');
    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
  }

  const ready = (await db.query(
    `SELECT to_regclass('public.employee_recovery_codes') IS NOT NULL AS a,
            EXISTS (SELECT 1 FROM information_schema.columns
                     WHERE table_name = 'employees'
                       AND column_name = 'totp_last_counter') AS b`)).rows[0];
  if (!ready.a || !ready.b) {
    console.log('\n  SKIP  schema not migrated in this database');
    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
  }

  const staffTotp = require(path.join(ROOT, 'server/services/staffTotp.js'));
  const EMP = 'EMP-2FA-CHK';
  const EMAIL = 'emp-2fa-chk@svcapital.co.za';
  const PIN = '481902';
  const bcrypt = require(path.join(ROOT, 'server/node_modules/bcryptjs'));

  const clean = async () => {
    await db.query('DELETE FROM employee_recovery_codes WHERE employee_id = $1', [EMP]);
    await db.query('DELETE FROM employees WHERE id = $1', [EMP]);
  };
  await clean();
  await db.query(
    `INSERT INTO employees (id, first_name, last_name, email, role, status,
                            pin_set, pin_hash, id_number)
     VALUES ($1,'Thandi','Check',$2,'Operations Analyst','active',true,$3,'9001015800085')`,
    [EMP, EMAIL, await bcrypt.hash(PIN, 10)]
  );

  const express = require('express');
  const app = express();
  app.use(express.json({ limit: '1mb' }));
  app.use('/api/auth', require(path.join(ROOT, 'server/routes/auth.js')));
  srv = await new Promise(r => { const x = app.listen(0, () => r(x)); });

  const call = (p, body) => new Promise(res => {
    const http = require('http');
    const payload = Buffer.from(JSON.stringify(body || {}));
    const q = http.request({ port: srv.address().port, path: p, method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': payload.length } },
      x => { let s = ''; x.on('data', c => s += c);
             x.on('end', () => { let b = {}; try { b = JSON.parse(s || '{}'); } catch (_) { b = { raw: s }; }
                                 res({ status: x.statusCode, body: b }); }); });
    q.on('error', e => res({ status: 0, body: { error: e.message } }));
    q.write(payload); q.end();
  });
  const unlock = () => db.query(
    'UPDATE employees SET login_attempts = 0, login_locked_until = NULL WHERE id = $1', [EMP]);

  console.log('\n  Driving the real door: a PIN gets you nowhere');

  let r = await call('/api/auth/staff-token', { email: EMAIL, code: PIN });
  ok('the correct PIN, typed at the login, is refused',
     r.status === 409 && r.body.requiresEnrolment === true && !r.body.token,
     `got ${r.status} ${JSON.stringify(r.body).slice(0, 160)}`);
  await unlock();

  r = await call('/api/auth/staff-token', { email: EMAIL, code: '000000' });
  ok('  and so is a guessed code, with no session either way',
     !r.body.token, JSON.stringify(r.body).slice(0, 120));
  await unlock();

  console.log('\n  Enrolment is the only way in, and it closes behind you');

  r = await call('/api/auth/staff-enrol/begin', { email: EMAIL, pin: '000000' });
  ok('a wrong PIN does not start enrolment', r.status === 401 && !r.body.secret,
     JSON.stringify(r.body).slice(0, 120));
  await unlock();

  r = await call('/api/auth/staff-enrol/begin', { email: EMAIL, pin: PIN });
  ok('the right PIN hands back a secret and a QR URI',
     r.status === 200 && /^[A-Z2-7]{32}$/.test(r.body.secret || '')
     && /^otpauth:\/\/totp\//.test(r.body.uri || ''),
     JSON.stringify(r.body).slice(0, 160));
  ok('  and no session with it',
     !r.body.token && !!r.body.enrolToken,
     'a token here would make the PIN a login again');
  ok('  and it knows this person already has a PIN',
     r.body.needsPin === false, String(r.body.needsPin));

  const secret = r.body.secret, enrolToken = r.body.enrolToken;

  const stillOff = (await db.query(
    'SELECT totp_enabled, totp_secret FROM employees WHERE id = $1', [EMP])).rows[0];
  ok('  nothing is saved until a code proves the phone holds it',
     stillOff.totp_enabled !== true && stillOff.totp_secret === null,
     'an abandoned setup must leave the account exactly as it was');

  r = await call('/api/auth/staff-enrol/complete',
                 { enrolToken, secret, code: '000000' });
  ok('a wrong code does not finish enrolment', r.status === 400 && !r.body.token,
     JSON.stringify(r.body).slice(0, 120));

  const t0 = nowCounter();
  r = await call('/api/auth/staff-enrol/complete',
                 { enrolToken, secret, code: codeFor(secret, t0) });
  ok('the right code finishes it and issues the session',
     r.status === 200 && !!r.body.token && (r.body.recoveryCodes || []).length === 8,
     JSON.stringify(r.body).slice(0, 200));
  const codes = r.body.recoveryCodes;

  r = await call('/api/auth/staff-enrol/begin', { email: EMAIL, pin: PIN });
  ok('THE BOOTSTRAP IS NOW CLOSED — the PIN buys nothing',
     r.status === 409 && !r.body.secret && !r.body.token,
     'if this ever returns a secret, the PIN is a permanent way in');
  await unlock();

  console.log('\n  The code is the login');

  r = await call('/api/auth/staff-token', { email: EMAIL, code: codeFor(secret, t0) });
  ok('the code used during setup cannot then log in',
     !r.body.token, 'replay protection, through the real route');
  await unlock();

  const t1 = nowCounter() + 1;
  r = await call('/api/auth/staff-token', { email: EMAIL, code: codeFor(secret, t1) });
  ok('a fresh code signs you in', r.status === 200 && !!r.body.token,
     JSON.stringify(r.body).slice(0, 160));
  ok('  and the response carries no secret and no hash',
     !/totp_secret|pin_hash|id_number/.test(JSON.stringify(r.body)),
     JSON.stringify(r.body).slice(0, 200));

  r = await call('/api/auth/staff-token', { email: EMAIL, code: codeFor(secret, t1) });
  ok('  the same code twice is refused', !r.body.token);
  await unlock();

  console.log('\n  Lost phone, through the real route');

  r = await call('/api/auth/staff-2fa/recover',
                 { email: EMAIL, pin: '000000', recoveryCode: codes[0] });
  ok('a valid recovery code with the WRONG PIN is refused',
     r.status === 401 && !r.body.token,
     'this is the assertion that keeps it two secrets');
  await unlock();

  const unspent = (await db.query(
    'SELECT COUNT(*)::int AS n FROM employee_recovery_codes WHERE employee_id = $1 AND used = false',
    [EMP])).rows[0].n;
  ok('  and the code was not spent by the attempt', unspent === 8, String(unspent));

  r = await call('/api/auth/staff-2fa/recover',
                 { email: EMAIL, pin: PIN, recoveryCode: 'ZZZZZ-ZZZZZ' });
  ok('the right PIN with a bogus code is refused too', r.status === 401 && !r.body.token);
  await unlock();

  r = await call('/api/auth/staff-2fa/recover',
                 { email: EMAIL, pin: PIN, recoveryCode: codes[0] });
  ok('both together sign you in', r.status === 200 && !!r.body.token,
     JSON.stringify(r.body).slice(0, 160));
  ok('  and say how many codes are left', r.body.recoveryCodesLeft === 7,
     String(r.body.recoveryCodesLeft));

  r = await call('/api/auth/staff-2fa/recover',
                 { email: EMAIL, pin: PIN, recoveryCode: codes[0] });
  ok('  that code now works for nobody', r.status === 401 && !r.body.token);
  await unlock();

  console.log('\n  Moving to a new phone');

  const begun = await staffTotp.beginReplace(db, EMP);
  ok('a new secret is issued while the old one still works',
     begun.ok && /^[A-Z2-7]{32}$/.test(begun.secret || ''), JSON.stringify(begun).slice(0, 120));

  const stillOn = (await db.query('SELECT totp_enabled FROM employees WHERE id = $1', [EMP])).rows[0];
  ok('  and the account stays enrolled while that is decided',
     stillOn.totp_enabled === true,
     'an unenrolled moment is a moment nobody can sign in');

  /* Wind the spent counter back FIRST. The login tests above deliberately
     spent the current and next windows, which is the state they exist to
     create — and a first version of the bad-swap assertion below ran against
     that state, so the CURRENT code was refused for replay and the assertion
     passed without the new-code logic ever being reached. It then survived a
     mutation that accepted any new code at all. An assertion that passes for
     the wrong reason is worse than one that is missing, because it reports
     cover it does not give. */
  await db.query('UPDATE employees SET totp_last_counter = $1 WHERE id = $2',
                 [nowCounter() - 5, EMP]);
  const n2 = nowCounter();

  /* Nothing is written on a failed swap, so the same current code is still
     unspent for the good swap below. */
  const badSwap = await staffTotp.replaceAuthenticator(
    db, EMP, codeFor(secret, n2), begun.secret, '000000');
  ok('a wrong code from the NEW phone changes nothing',
     !badSwap.ok && /new authenticator/i.test(badSwap.error || '')
     && (await db.query('SELECT totp_secret FROM employees WHERE id = $1', [EMP]))
       .rows[0].totp_secret === secret,
     `must fail ON THE NEW CODE, not for some other reason: ${JSON.stringify(badSwap)}`);
  const goodSwap = await staffTotp.replaceAuthenticator(
    db, EMP, codeFor(secret, n2), begun.secret, codeFor(begun.secret, n2));
  ok('both codes together swap the phone',
     goodSwap.ok && (goodSwap.recoveryCodes || []).length === 8,
     JSON.stringify(goodSwap).slice(0, 160));

  const after = (await db.query(
    'SELECT totp_secret, totp_enabled FROM employees WHERE id = $1', [EMP])).rows[0];
  ok('  the new secret is in place and the account never left enrolled',
     after.totp_secret === begun.secret && after.totp_enabled === true);

  const oldCodeGone = await staffTotp.consumeRecoveryCode(db, EMP, codes[1]);
  ok('  and the old recovery codes went with the old phone',
     !oldCodeGone.ok,
     'they were issued beside a secret that no longer opens anything');

  await clean();

  } catch (e) {
    fail++; console.log(`  ✗ the check could not run\n      ${e.stack || e.message}`);
  } finally {
    if (srv) srv.close();
    if (db) await db.end().catch(() => {});
    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
  }
})();
