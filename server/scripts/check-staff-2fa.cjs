#!/usr/bin/env node
/* Google Authenticator on the door staff actually use.
 *
 * ASKED FOR: "I want to add google authenticator to the admin login."
 *
 * The console had TWO doors and only one of them had a second factor:
 *
 *   /login.html      email + password  -> users      -> 2FA enforced
 *   /team/login.html email + 6-dig PIN -> employees  -> nothing at all
 *
 * Staff reach /admin/ through the second one. The TOTP service, the
 * employees.totp_secret column and the console's whole enrolment panel all
 * existed already — setup.js even labelled the columns "reserved for next
 * phase" — so the maths was never the missing part. What was missing was a
 * door that asks. This check holds the parts that make it ask, and the three
 * ways the asking can be got round.
 *
 * WHAT THIS HOLDS:
 *
 *  - THE PIN STOPS BEING ENOUGH. Once somebody is enrolled, /staff-token
 *    hands back a pending token and no session. If this regresses, the PIN
 *    alone opens the console again and nothing else here matters.
 *
 *  - A HALF-FINISHED LOGIN IS NOT A SESSION. The pending token is signed with
 *    the same secret as a real one, so requireAuth has to refuse it. It did
 *    not: every requireAuth-only route accepted a token minted after the
 *    password but before the code — /2fa/enable among them, which took any
 *    secret and did not check whether 2FA was already on. Password alone was
 *    therefore enough to REPLACE a victim's authenticator with your own and
 *    then log in properly. Both halves of that are asserted below.
 *
 *  - A CODE IS SPENT WHEN IT IS USED. A TOTP code is valid for ~90 seconds
 *    across three windows, so without a spent-counter one observed code can
 *    be replayed for the rest of its life. The counter is written by the same
 *    statement that checks it, because reading it and then writing it leaves
 *    two requests room to both pass with one code.
 *
 *  - THE SECRET NEVER LEAVES THE SERVER. It is a password that generates
 *    valid codes forever. users and investors already stripped it; employees
 *    did not, because the column was dormant when that list was written.
 *
 *  - THERE IS A WAY BACK IN, AND IT IS NOT A BACK DOOR. Eight single-use
 *    recovery codes, and an admin reset that refuses to run on yourself —
 *    otherwise a hijacked session could drop the second factor without ever
 *    producing a code, which is exactly what /staff-2fa/disable prevents.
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
const ADMIN_JS    = read('admin/js/admin.js');
const SETUP       = read('server/db/setup.js');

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

(async () => {
  /* ─── Source-level invariants, which need no database ─────────────────── */

  console.log('\n  The PIN stops being enough');

  /* The gate itself. Narrowed to the staff-token handler so a totp_enabled
     test belonging to the users login cannot satisfy it. */
  const staffTokenFn = AUTH_ROUTES.slice(
    AUTH_ROUTES.indexOf("router.post('/staff-token'"),
    AUTH_ROUTES.indexOf("router.post('/set-pin'")
  );
  ok('/staff-token refuses to issue a session when 2FA is on',
     /if\s*\(\s*emp\.totp_enabled\s*\)/.test(staffTokenFn)
     && /requires2FA:\s*true/.test(staffTokenFn)
     && staffTokenFn.indexOf('emp.totp_enabled')
        < staffTokenFn.indexOf('issueStaffJwt'),
     'the branch must come BEFORE the JWT is issued, or the session is already out');

  ok('  and it reads totp_enabled off the employee row it just checked',
     /totp_enabled/.test(staffTokenFn.slice(0, staffTokenFn.indexOf('const emp = rows[0]'))),
     'the SELECT has to fetch the column, else emp.totp_enabled is always undefined');

  ok('  the pending token it hands out is scoped to one purpose',
     /purpose:\s*'staff_2fa_pending'/.test(staffTokenFn)
     && /expiresIn:\s*'5m'/.test(staffTokenFn),
     'a pending token must not be a general-purpose credential, nor a long-lived one');

  ok('  and only /staff-2fa/* will accept it',
     /payload\.purpose\s*!==\s*'staff_2fa_pending'/.test(AUTH_ROUTES),
     'the exchange routes must check the purpose, not merely the signature');

  console.log('\n  A half-finished login is not a session');

  /* Driven, not read. A first version of this scanned the source for
     "payload.purpose" and was satisfied by the COMMENT explaining the check
     even with the check itself removed — so it is exercised instead. */
  process.env.JWT_SECRET = process.env.JWT_SECRET || 'check-only-not-a-real-secret';
  const jwt = require('jsonwebtoken');
  const mw  = require(path.join(ROOT, 'server/middleware/auth.js'));
  const sign = payload => jwt.sign(payload, process.env.JWT_SECRET, { expiresIn: '5m' });
  const drive = (fn, token) => {
    let status = null, nexted = false;
    const req = { headers: { authorization: `Bearer ${token}` }, cookies: {} };
    const res = { status(c) { status = c; return this; }, json() { return this; } };
    fn(req, res, () => { nexted = true; });
    return { status, nexted, user: req.user };
  };

  const pendingUser  = sign({ purpose: '2fa_pending', userId: 'u-1' });
  const pendingStaff = sign({ purpose: 'staff_2fa_pending', empId: 'EMP-1' });
  const realSession  = sign({ id: 'u-1', email: 'x@y.test', role: 'admin', empId: 'EMP-1' });

  const r1 = drive(mw.requireAuth, pendingUser);
  ok('requireAuth refuses a token minted before the code was given',
     r1.nexted === false && r1.status === 401,
     'every requireAuth-only route accepted one of these — /2fa/enable included');

  const r2 = drive(mw.requireAuth, pendingStaff);
  ok('  the staff pending token likewise',
     r2.nexted === false && r2.status === 401,
     'the new PIN-door token must not inherit the hole it was built beside');

  const r3 = drive(mw.requireAuth, realSession);
  ok('  while a completed session still passes',
     r3.nexted === true && r3.status === null && r3.user && r3.user.role === 'admin',
     'refusing a purpose must not refuse everybody');

  /* THE EXCEPTION, asserted so the rule cannot quietly swallow it. The admin
     "View as Investor" magic link is minted with a purpose and then stored by
     the portal AS the session token, so a blanket "no purpose may pass" would
     have silently killed that feature. It nearly shipped that way. */
  const viewAs = sign({ sub: 'INV-1', email: 'c@y.test', role: 'investor',
                        purpose: 'admin_view_as', investorId: 'INV-1' });
  const rv = drive(mw.requireAuth, viewAs);
  ok('  and the admin view-as magic link still opens a session',
     rv.nexted === true && rv.user && rv.user.investorId === 'INV-1',
     'the portal stores this token as svc_token; refusing it breaks View as Investor');

  ok('  the exception is a named allowlist, so a new purpose is refused by default',
     /SESSION_PURPOSES\s*=\s*new Set\(\[\s*'admin_view_as'\s*\]\)/.test(MIDDLEWARE)
     && /!SESSION_PURPOSES\.has\(payload\.purpose\)/.test(MIDDLEWARE),
     'a denylist would let the next purpose through unnoticed');

  const rpw = drive(mw.requireAuth, sign({ sub: 'u-1', purpose: 'password_reset', jti: 'j1' }));
  ok('  while a password-reset token is still not a session',
     rpw.nexted === false && rpw.status === 401,
     'it is verified by the reset route, and is not a way into the API');

  const r4 = drive(mw.optionalAuth, pendingUser);
  ok('optionalAuth will not set req.user from one either',
     r4.nexted === true && r4.user === undefined,
     'anything treating a present req.user as proof of identity would be fooled');

  const r5 = drive(mw.optionalAuth, realSession);
  ok('  but still does for a real session',
     r5.user && r5.user.id === 'u-1');

  /* Narrowed to the /2fa/enable handler, and asserting the CONDITION rather
     than the message: the message survived the guard being removed. */
  const enableFn = AUTH_ROUTES.slice(
    AUTH_ROUTES.indexOf("router.post('/2fa/enable'"),
    AUTH_ROUTES.indexOf("router.post('/2fa/disable'")
  );
  ok('/2fa/enable refuses to overwrite a secret already in use',
     /SELECT totp_enabled FROM users WHERE id = \$1/.test(enableFn)
     && /if\s*\(cur\[0\]\?\.totp_enabled\)/.test(enableFn)
     && enableFn.indexOf('cur[0]?.totp_enabled') < enableFn.indexOf('UPDATE users SET totp_secret'),
     'password alone could otherwise replace a victim\'s authenticator with your own');

  console.log('\n  The secret never leaves the server');

  const stripEmployees = (TABLES.match(/employees:\s*\[[^\]]*\]/s) || [''])[0];
  ok('employees responses strip totp_secret',
     /totp_secret/.test(stripEmployees),
     'users and investors already did; employees was written while the column was dormant');

  ok('  and it is stripped unconditionally, with no role carve-out',
     !/c\s*===\s*'totp_secret'/.test(TABLES),
     'an admin has no more use for a raw secret than anybody else');

  ok('  while totp_enabled stays readable',
     !/'totp_enabled'/.test(stripEmployees),
     'who has a second factor is the one thing the console needs to report');

  console.log('\n  There is a way back in, and it is not a back door');

  const resetFn = ADMIN_ROUTE.slice(ADMIN_ROUTE.indexOf("router.post('/reset-staff-2fa'"));
  ok('the admin reset refuses to run on your own account',
     /req\.user\.empId\s*&&\s*String\(req\.user\.empId\)\s*===\s*String\(employeeId\)/
       .test(resetFn.slice(0, 2000)),
     'it asks for no code, so a self-reset would undo what /staff-2fa/disable protects');

  ok('  and it is audited as the weakening it is',
     /employee\.2fa_reset/.test(resetFn),
     'an act that drops an account to PIN-only must leave a record');

  /* The URL is matched to its closing quote. Without that, renaming the
      endpoint to staff-2fa/recover-DISABLED still satisfied a bare
      /staff-2fa\/recover/ — the page would call nothing and the check
      would not notice. */
  ok('the login page offers the recovery path',
     /'\/api\/auth\/staff-2fa\/recover'/.test(LOGIN_PAGE)
     && /I don.t have my phone/.test(LOGIN_PAGE),
     'a lost phone must not mean waiting on another admin');

  ok('  and the code step posts to the verify endpoint, exactly',
     /'\/api\/auth\/staff-2fa\/verify-login'/.test(LOGIN_PAGE),
     'a near-miss URL would 404 and the PIN door would simply never open');

  /* verifyAt, directly. The replay tests further down go through
     staffTotp.verifyLoginCode, which ALSO guards on its UPDATE — so with
     verifyAt's own replay check removed, those tests still passed. Two guards
     are the right design and the wrong test: this one holds the inner layer on
     its own, so the outer one is not quietly carrying it. */
  const { verifyAt: _vat, generateSecret: _gs } = require(path.join(ROOT, 'server/services/totp.js'));
  const probe = _gs();
  const pc = nowCounter();
  ok('verifyAt returns the counter a code matched',
     _vat(probe, codeFor(probe, pc)) === pc,
     'the caller cannot record what was spent without being told which it was');
  ok('  and refuses that same counter once it is spent',
     _vat(probe, codeFor(probe, pc), pc) === null,
     'this is the layer that makes a code single-use');
  ok('  and refuses an earlier window too',
     _vat(probe, codeFor(probe, pc - 1), pc) === null,
     'a code from the previous window is inside the ~90s span and must not pass');
  ok('  while a newer window is still accepted',
     _vat(probe, codeFor(probe, pc + 1), pc) === pc + 1,
     'spending one code must not lock the account out of the next');

  console.log('\n  The console arms the door you came through');

  ok('the enrolment panel picks its endpoint from the session type',
     /_staffSession\(\)\s*\?\s*'\/api\/auth\/staff-2fa'\s*:\s*'\/api\/auth\/2fa'/.test(ADMIN_JS),
     'a second factor on the table you do not log in against protects nothing');

  ok('  and no 2FA call is hard-wired to the users endpoints any more',
     !/'\/api\/auth\/2fa\//.test(ADMIN_JS),
     'one missed call would enrol a staff member on the wrong table');

  ok('the staff table reports the PIN door separately from the password door',
     /2FA · PIN login/.test(ADMIN_JS) && /2FA · password/.test(ADMIN_JS),
     'one merged column read "On" for people whose actual door had nothing on it');

  ok('  and tells "no staff record" apart from "off"',
     /No staff record/.test(ADMIN_JS),
     'an account with no PIN login is not an account missing a second factor');

  console.log('\n  The schema');

  ok('employees carries a spent-counter column',
     /ALTER TABLE employees ADD COLUMN totp_last_counter BIGINT/.test(SETUP),
     'replay protection has nowhere to record what was spent without it');

  ok('staff recovery codes have their own table',
     /CREATE TABLE IF NOT EXISTS employee_recovery_codes/.test(SETUP)
     && /employee_id TEXT NOT NULL REFERENCES employees\(id\)/.test(SETUP),
     'totp_recovery_codes.user_id is a UUID on users; an employee id is TEXT');

  ok('  and the dormant-column comment is gone',
     !/reserved for next phase/.test(SETUP),
     'it described the gap this change closes');

  /* ─── Behaviour, against a real database ──────────────────────────────── */

  if (!process.env.DATABASE_URL) {
    console.log('\n  SKIP  no DATABASE_URL — source checks only');
    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
  }

  const db = new Pool({ connectionString: process.env.DATABASE_URL });
  try {
    const ready = (await db.query(
      `SELECT to_regclass('public.employee_recovery_codes') IS NOT NULL AS a,
              EXISTS (SELECT 1 FROM information_schema.columns
                       WHERE table_name = 'employees'
                         AND column_name = 'totp_last_counter') AS b`)).rows[0];
    if (!ready.a || !ready.b) {
      console.log('\n  SKIP  schema not migrated in this database');
      return;
    }

    const staffTotp = require(path.join(ROOT, 'server/services/staffTotp.js'));
    const EMP = 'EMP-2FA-CHK';
    const clean = async () => {
      await db.query(`DELETE FROM employee_recovery_codes WHERE employee_id = $1`, [EMP]);
      await db.query(`DELETE FROM employees WHERE id = $1`, [EMP]);
    };
    await clean();
    await db.query(
      `INSERT INTO employees (id, first_name, last_name, email, role, status, pin_set)
       VALUES ($1, 'Thandi', 'Check', 'emp-2fa-chk@svcapital.co.za',
               'Operations Analyst', 'active', true)`,
      [EMP]
    );

    console.log('\n  Enrolment, against the database');

    const begun = await staffTotp.beginEnrol(db, EMP);
    ok('enrolment hands back a secret and an otpauth URI',
       begun.ok && /^[A-Z2-7]{32}$/.test(begun.secret || '')
       && /^otpauth:\/\/totp\//.test(begun.uri || ''),
       JSON.stringify(begun).slice(0, 200));

    const stillOff = (await db.query(
      'SELECT totp_enabled, totp_secret FROM employees WHERE id = $1', [EMP])).rows[0];
    ok('  and saves nothing until a code proves the phone holds it',
       stillOff.totp_enabled !== true && stillOff.totp_secret === null,
       'an abandoned setup must leave the account exactly as it was');

    const secret = begun.secret;
    const t0 = nowCounter();
    const enrolled = await staffTotp.completeEnrol(db, EMP, secret, codeFor(secret, t0));
    ok('a correct code completes enrolment',
       enrolled.ok && Array.isArray(enrolled.recoveryCodes)
       && enrolled.recoveryCodes.length === 8,
       JSON.stringify(enrolled).slice(0, 200));

    ok('  and the code just used is already spent',
       (await db.query('SELECT totp_last_counter FROM employees WHERE id = $1', [EMP]))
         .rows[0].totp_last_counter !== null,
       'otherwise the code typed during setup would still log you in');

    const reEnrol = await staffTotp.completeEnrol(db, EMP, 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
                                                  codeFor('AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', nowCounter()));
    ok('  enrolling again is refused while 2FA is on',
       !reEnrol.ok && reEnrol.status === 400,
       'it would swap out the authenticator currently guarding the account');

    console.log('\n  A code is spent when it is used');

    const replay = await staffTotp.verifyLoginCode(db, EMP, codeFor(secret, t0));
    ok('the code used at enrolment cannot then log in',
       !replay.ok && replay.status === 401,
       'the ~90s window would otherwise leave it live');

    const t1 = nowCounter() + 1;
    const fresh = await staffTotp.verifyLoginCode(db, EMP, codeFor(secret, t1));
    ok('a fresh code does log in', fresh.ok, JSON.stringify(fresh));

    const again = await staffTotp.verifyLoginCode(db, EMP, codeFor(secret, t1));
    ok('  and that one is spent too — the same code twice is refused',
       !again.ok && again.status === 401,
       'this is the whole point of the counter');

    const older = await staffTotp.verifyLoginCode(db, EMP, codeFor(secret, t1 - 1));
    ok('  an older code inside the window is refused as well',
       !older.ok,
       'a code observed a minute ago must not still work');

    ok('  and the counter is checked in the same statement that writes it',
       /WHERE id = \$2 AND \(totp_last_counter IS NULL OR totp_last_counter < \$1\)/
         .test(read('server/services/staffTotp.js')),
       'read-then-write leaves two requests room to both pass with one code');

    const wrong = await staffTotp.verifyLoginCode(db, EMP, '000000');
    ok('a wrong code is refused',
       !wrong.ok || codeFor(secret, nowCounter()) === '000000',
       'guessing must not work');

    console.log('\n  Recovery codes');

    const codes = enrolled.recoveryCodes;
    const stored = (await db.query(
      'SELECT code_hash FROM employee_recovery_codes WHERE employee_id = $1', [EMP])).rows;
    ok('they are stored hashed, never in the clear',
       stored.length === 8 && stored.every(r => !codes.includes(r.code_hash))
       && stored.every(r => /^\$2[aby]\$/.test(r.code_hash)),
       'a dump of this table must not be a set of working second factors');

    const used = await staffTotp.consumeRecoveryCode(db, EMP, codes[0]);
    ok('one gets you in', used.ok && used.recoveryCodesLeft === 7, JSON.stringify(used));

    const reused = await staffTotp.consumeRecoveryCode(db, EMP, codes[0]);
    ok('  and works exactly once', !reused.ok && reused.status === 401,
       'a reusable recovery code is a password that never changes');

    /* The test above is satisfied by the SELECT's own `used = false` filter, so
       it kept passing with the UPDATE's condition removed. The condition is
       what closes the race — two requests arriving with the same code — which
       no sequential test can reach, so it is asserted at the source. */
    ok('  and is marked used by a statement that re-checks it was not',
       /UPDATE employee_recovery_codes SET used = true, used_at = NOW\(\) WHERE id = \$1 AND used = false/
         .test(read('server/services/staffTotp.js')),
       'without the re-check, two requests could both spend one code');

    ok('  lower case and stray spaces still match',
       (await staffTotp.consumeRecoveryCode(db, EMP, `  ${codes[1].toLowerCase()} `)).ok,
       'these are read off paper or a screenshot; case is not a security boundary');

    ok('  a code from nowhere is refused',
       !(await staffTotp.consumeRecoveryCode(db, EMP, 'ZZZZZ-ZZZZZ')).ok);

    console.log('\n  Turning it off');

    /* The replay tests above deliberately spent the current and next windows,
       which is the state they exist to create. Wind the spent counter back so
       that "the code on the phone right now" is genuinely unspent — otherwise
       this would be testing replay again rather than the disable rule. */
    await db.query('UPDATE employees SET totp_last_counter = $1 WHERE id = $2',
                   [nowCounter() - 5, EMP]);

    const noCode = await staffTotp.disable(db, EMP, '000001');
    ok('disabling needs a current code',
       !noCode.ok || codeFor(secret, nowCounter()) === '000001',
       'a hijacked session must not be able to remove the thing in its way');

    const offNow = await staffTotp.disable(db, EMP, codeFor(secret, nowCounter()));
    ok('  and a correct one turns it off', offNow.ok, JSON.stringify(offNow));

    const after = (await db.query(
      `SELECT e.totp_enabled, e.totp_secret, e.totp_last_counter,
              (SELECT COUNT(*)::int FROM employee_recovery_codes WHERE employee_id = e.id) AS n
         FROM employees e WHERE e.id = $1`, [EMP])).rows[0];
    ok('  which clears the secret, the counter and every recovery code',
       after.totp_enabled === false && after.totp_secret === null
       && after.totp_last_counter === null && after.n === 0,
       'a stale code left behind would open an account that no longer expects one');

    const statusOff = await staffTotp.status(db, EMP);
    ok('status reports it off again',
       statusOff.ok && statusOff.enabled === false && statusOff.recoveryCodesLeft === 0,
       JSON.stringify(statusOff));

    await clean();
  } catch (e) {
    fail++; console.log(`  ✗ the check could not run\n      ${e.stack || e.message}`);
  } finally {
    await db.end().catch(() => {});
    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
  }
})();
