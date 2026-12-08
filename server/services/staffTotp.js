'use strict';
/* ─── Google Authenticator for the staff PIN login ──────────────────────────
   The admin console is reached through /team/login.html, which trades a staff
   email and 6-digit PIN for a staff JWT at /api/auth/staff-token. A PIN is one
   factor and it is six digits, so this adds a second: a 30-second code from an
   authenticator app, held against employees.totp_secret.

   This is deliberately separate from the 2FA on the `users` table. That one
   keys off users(id), a UUID, and an employee id is TEXT — the two identities
   are not interchangeable, so a staff member's second factor and recovery
   codes live on their own rows. A member of staff who logs in both ways
   therefore enrols twice; that is the honest consequence of two account
   tables, not an oversight.

   Everything here takes `pool` as its first argument so the checks can drive it
   against a scratch database.
   ──────────────────────────────────────────────────────────────────────── */
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { generateSecret, verifyAt, otpauthUri } = require('./totp');

const RECOVERY_CODE_COUNT = 8;

/* A refusal the route can turn straight into a response. Separate from a thrown
   Error so an expected "wrong code" never looks like a server fault in the log. */
const no = (status, error) => ({ ok: false, status, error });
const yes = (extra = {}) => ({ ok: true, ...extra });

function makeRecoveryCodes() {
  const codes = [];
  for (let i = 0; i < RECOVERY_CODE_COUNT; i++) {
    const raw = crypto.randomBytes(5).toString('hex').toUpperCase();
    codes.push(`${raw.slice(0, 5)}-${raw.slice(5)}`);
  }
  return codes;
}

async function replaceRecoveryCodes(pool, empId) {
  const codes = makeRecoveryCodes();
  await pool.query('DELETE FROM employee_recovery_codes WHERE employee_id = $1', [empId]);
  for (const code of codes) {
    await pool.query(
      'INSERT INTO employee_recovery_codes (employee_id, code_hash) VALUES ($1, $2)',
      [empId, await bcrypt.hash(code, 10)]
    );
  }
  return codes;
}

async function status(pool, empId) {
  const { rows } = await pool.query(
    'SELECT totp_enabled FROM employees WHERE id = $1', [empId]
  );
  if (!rows[0]) return no(404, 'Employee not found.');
  const { rows: codes } = await pool.query(
    'SELECT COUNT(*)::int AS n FROM employee_recovery_codes WHERE employee_id = $1 AND used = false',
    [empId]
  );
  return yes({ enabled: !!rows[0].totp_enabled, recoveryCodesLeft: codes[0].n });
}

/* Hands back a fresh secret and the otpauth:// URI the QR code is drawn from.
   Saves NOTHING: an enrolment that is started and abandoned must leave the
   account exactly as it was, or a half-finished setup would lock somebody out. */
async function beginEnrol(pool, empId) {
  const { rows } = await pool.query(
    'SELECT email, totp_enabled FROM employees WHERE id = $1', [empId]
  );
  if (!rows[0]) return no(404, 'Employee not found.');
  if (rows[0].totp_enabled) {
    return no(400, 'Two-factor authentication is already on. Turn it off first to move to a new phone.');
  }
  const secret = generateSecret();
  return yes({ secret, uri: otpauthUri(secret, rows[0].email) });
}

/* Saves the secret only once a code proves the phone actually holds it. The
   counter that code matched is stored as spent, so the code just typed cannot
   then be used to log in. */
async function completeEnrol(pool, empId, secret, token) {
  if (!secret || !token) return no(400, 'Secret and authenticator code are required.');
  const { rows } = await pool.query(
    'SELECT totp_enabled FROM employees WHERE id = $1', [empId]
  );
  if (!rows[0]) return no(404, 'Employee not found.');
  if (rows[0].totp_enabled) {
    return no(400, 'Two-factor authentication is already on. Turn it off first to move to a new phone.');
  }
  const counter = verifyAt(secret, token);
  if (counter === null) return no(400, 'That code is not right. Check the 6 digits and try again.');
  await pool.query(
    `UPDATE employees SET totp_secret = $1, totp_enabled = true, totp_last_counter = $2
      WHERE id = $3`,
    [secret, counter, empId]
  );
  return yes({ recoveryCodes: await replaceRecoveryCodes(pool, empId) });
}

/* A new secret for somebody who already has one, WITHOUT turning theirs off
   first. Changing phones used to mean disable-then-enrol, which leaves the
   account with no second factor in between — and now that staff cannot sign in
   without one, that gap is a lockout waiting to happen. */
async function beginReplace(pool, empId) {
  const { rows } = await pool.query(
    'SELECT email, totp_enabled FROM employees WHERE id = $1', [empId]
  );
  if (!rows[0]) return no(404, 'Employee not found.');
  if (!rows[0].totp_enabled) {
    return no(400, 'There is no authenticator on this account yet — set one up instead.');
  }
  const secret = generateSecret();
  return yes({ secret, uri: otpauthUri(secret, rows[0].email) });
}

/* Swap the old phone for the new one in a single write. BOTH codes are
   required: the current one proves it is really this person, the new one
   proves the new phone works before the old one stops being accepted. Get the
   second wrong and nothing changes, which is the whole point — the alternative
   is an account whose only second factor is on a phone that is already in a
   drawer somewhere. */
async function replaceAuthenticator(pool, empId, currentToken, newSecret, newToken) {
  if (!currentToken || !newSecret || !newToken) {
    return no(400, 'A code from your current authenticator and one from the new one are both required.');
  }
  const { rows } = await pool.query(
    'SELECT totp_secret, totp_enabled, totp_last_counter FROM employees WHERE id = $1', [empId]
  );
  if (!rows[0]) return no(404, 'Employee not found.');
  if (!rows[0].totp_enabled) {
    return no(400, 'There is no authenticator on this account yet — set one up instead.');
  }
  const last = rows[0].totp_last_counter === null ? -1 : Number(rows[0].totp_last_counter);
  if (verifyAt(rows[0].totp_secret, currentToken, last) === null) {
    return no(401, 'The code from your current authenticator is not right.');
  }
  const counter = verifyAt(newSecret, newToken);
  if (counter === null) {
    return no(400, 'The code from the new authenticator is not right. Check the 6 digits and try again.');
  }
  await pool.query(
    `UPDATE employees SET totp_secret = $1, totp_last_counter = $2
      WHERE id = $3 AND totp_enabled = true`,
    [newSecret, counter, empId]
  );
  /* Old recovery codes go with the old phone: they were handed out alongside a
     secret that no longer opens anything. */
  return yes({ recoveryCodes: await replaceRecoveryCodes(pool, empId) });
}

/* Switching 2FA off needs a current code, so a stolen console session cannot
   quietly remove the thing protecting it. Staff cannot reach this any more —
   the route refuses them, because an employee with no authenticator has no way
   to sign in. It stays for the admin reset, which goes through adminReset. */
async function disable(pool, empId, token) {
  if (!token) return no(400, 'Authenticator code required.');
  const { rows } = await pool.query(
    'SELECT totp_secret, totp_enabled, totp_last_counter FROM employees WHERE id = $1', [empId]
  );
  if (!rows[0]) return no(404, 'Employee not found.');
  if (!rows[0].totp_enabled) return no(400, 'Two-factor authentication is not on.');
  const last = rows[0].totp_last_counter === null ? -1 : Number(rows[0].totp_last_counter);
  if (verifyAt(rows[0].totp_secret, token, last) === null) {
    return no(401, 'That code is not right.');
  }
  await pool.query(
    `UPDATE employees SET totp_secret = NULL, totp_enabled = false, totp_last_counter = NULL
      WHERE id = $1`, [empId]
  );
  await pool.query('DELETE FROM employee_recovery_codes WHERE employee_id = $1', [empId]);
  return yes();
}

/* The login check. Spending the counter is the same statement that checks it:
   the WHERE clause refuses a counter that is not strictly newer than the one on
   the row, so two requests arriving with the same code in the same window
   cannot both win — the second updates no rows and is refused. Reading the
   counter and then writing it would leave exactly that gap open. */
async function verifyLoginCode(pool, empId, token) {
  if (!token) return no(400, 'Authenticator code required.');
  const { rows } = await pool.query(
    'SELECT totp_secret, totp_enabled, totp_last_counter FROM employees WHERE id = $1', [empId]
  );
  if (!rows[0] || !rows[0].totp_enabled || !rows[0].totp_secret) {
    return no(400, 'Two-factor authentication is not set up for this account.');
  }
  const last = rows[0].totp_last_counter === null ? -1 : Number(rows[0].totp_last_counter);
  const counter = verifyAt(rows[0].totp_secret, token, last);
  if (counter === null) return no(401, 'That code is not right or has already been used.');
  const spent = await pool.query(
    `UPDATE employees SET totp_last_counter = $1
      WHERE id = $2 AND (totp_last_counter IS NULL OR totp_last_counter < $1)`,
    [counter, empId]
  );
  if (spent.rowCount !== 1) return no(401, 'That code has already been used.');
  return yes();
}

/* The way back in when the phone is gone. Each code works once; marking it used
   is again a conditional UPDATE so the same code cannot be spent twice. */
async function consumeRecoveryCode(pool, empId, code) {
  if (!code) return no(400, 'Recovery code required.');
  const { rows } = await pool.query(
    'SELECT id, code_hash FROM employee_recovery_codes WHERE employee_id = $1 AND used = false',
    [empId]
  );
  const offered = String(code).trim().toUpperCase();
  let matched = null;
  for (const row of rows) {
    if (await bcrypt.compare(offered, row.code_hash)) { matched = row.id; break; }
  }
  if (!matched) return no(401, 'That recovery code is not valid, or has already been used.');
  const spent = await pool.query(
    'UPDATE employee_recovery_codes SET used = true, used_at = NOW() WHERE id = $1 AND used = false',
    [matched]
  );
  if (spent.rowCount !== 1) return no(401, 'That recovery code has already been used.');
  return yes({ recoveryCodesLeft: rows.length - 1 });
}

/* An admin clearing somebody's 2FA — the last resort when the phone and the
   recovery codes are both gone. It leaves the account on PIN only, so it is an
   act that weakens security and the route that calls it audits it. */
async function adminReset(pool, empId) {
  const { rowCount } = await pool.query(
    `UPDATE employees SET totp_secret = NULL, totp_enabled = false, totp_last_counter = NULL
      WHERE id = $1`, [empId]
  );
  if (!rowCount) return no(404, 'Employee not found.');
  await pool.query('DELETE FROM employee_recovery_codes WHERE employee_id = $1', [empId]);
  return yes();
}

/* ─── One-time setup codes ──────────────────────────────────────────────────
   What a member of staff with no PIN of their own proves themselves with, in
   order to begin enrolment. It used to be the last four digits of their ID
   number, which is not a secret — it is printed on a document that HR, a bank
   and a landlord all hold copies of, and there are only ten thousand of them.

   A setup code is random, held only as a hash, expires, and comes from one of
   three places: emailed to the work address when the person asks for it,
   issued by an administrator and passed on by voice, or written by a seed. It
   is spent when enrolment completes.
   ──────────────────────────────────────────────────────────────────────── */
const SETUP_CODE_TTL_MIN = { email: 15, admin: 60, seed: 30 * 24 * 60 };

const newSetupCode = () => String(crypto.randomInt(0, 1000000)).padStart(6, '0');

/* Stores the hash of `code` (generated here unless one is supplied, which is
   how a seed keeps a code its operator chose) and returns the plain code to
   the one caller who is about to hand it to somebody. */
async function issueSetupCode(pool, empId, source, code) {
  if (!SETUP_CODE_TTL_MIN[source]) throw new Error(`unknown setup code source: ${source}`);
  const plain = code || newSetupCode();
  const { rowCount } = await pool.query(
    `UPDATE employees
        SET setup_code_hash    = $1,
            setup_code_expires = NOW() + ($2 || ' minutes')::interval,
            setup_code_source  = $3,
            setup_code_sent_at = NOW(),
            /* An administrator issuing a code is also clearing the way for it
               to be used. A code somebody emailed THEMSELVES must not do the
               same, or asking for a new one would be a way to wipe a lockout
               earned by guessing at the last. */
            login_attempts     = CASE WHEN $3 = 'email' THEN login_attempts ELSE 0 END,
            login_locked_until = CASE WHEN $3 = 'email' THEN login_locked_until ELSE NULL END
      WHERE id = $4`,
    [await bcrypt.hash(plain, 10), String(SETUP_CODE_TTL_MIN[source]), source, empId]
  );
  if (!rowCount) return no(404, 'Employee not found.');
  return yes({ code: plain, expiresInMinutes: SETUP_CODE_TTL_MIN[source] });
}

/* True only for the right code, on a row that still holds one, before it
   expires. Takes the employee row so the route that already loaded it does not
   ask the database twice. */
async function setupCodeMatches(emp, code) {
  if (!emp || !emp.setup_code_hash || !emp.setup_code_expires) return false;
  if (new Date(emp.setup_code_expires) <= new Date()) return false;
  return bcrypt.compare(String(code || ''), emp.setup_code_hash);
}

const hasLiveSetupCode = emp =>
  !!(emp && emp.setup_code_hash && emp.setup_code_expires
     && new Date(emp.setup_code_expires) > new Date());

async function clearSetupCode(pool, empId) {
  await pool.query(
    `UPDATE employees SET setup_code_hash = NULL, setup_code_expires = NULL,
                          setup_code_source = NULL WHERE id = $1`, [empId]);
}

module.exports = {
  status, beginEnrol, completeEnrol, disable,
  beginReplace, replaceAuthenticator,
  verifyLoginCode, consumeRecoveryCode, adminReset,
  issueSetupCode, setupCodeMatches, hasLiveSetupCode, clearSetupCode, SETUP_CODE_TTL_MIN,
  makeRecoveryCodes, RECOVERY_CODE_COUNT,
};
