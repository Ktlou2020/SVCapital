#!/usr/bin/env node
/* A session ends when it is ended, a copied token is no use elsewhere, an ID
 * number opens nothing, and no API call can write somebody's credentials.
 *
 * ASKED FOR, after "what needs to be done to make sure we do not get hacked":
 *   "Do items 3, 4, 5 and 6" — patch the dependencies, make sessions revocable
 *   and harder to steal, replace the new-employee temporary PIN, and remove a
 *   fallback signing secret.
 *
 * WHAT WAS TRUE BEFORE, and each of these is asserted against the real routes:
 *
 *  - A TOKEN COULD NOT BE CANCELLED. requireAuth checked the signature and
 *    stopped. "Sign out" cleared two cookies and left the token good for up to
 *    eight hours; "sign out all devices" deleted refresh tokens staff do not
 *    have; a deactivated employee kept an admin token until it ran out, because
 *    the role is IN the token.
 *
 *  - A TOKEN COULD BE CARRIED OFF. It sits in localStorage, where any script
 *    on the page can read it, and the content policy has to allow inline
 *    scripts. One injected script was a session on somebody else's machine.
 *
 *  - A NEW EMPLOYEE'S FIRST CREDENTIAL WAS THE LAST FOUR DIGITS OF THEIR ID
 *    NUMBER. Ten thousand possibilities, printed on a document other people
 *    hold copies of.
 *
 *  - ANY ADMIN SESSION COULD WRITE ANOTHER PERSON'S AUTHENTICATOR. Found while
 *    doing the above: the table API stripped four columns from a write and
 *    totp_secret was not one. With the authenticator code now the whole staff
 *    login, a PATCH was all it took to sign in as the director.
 *
 * Run: node server/scripts/check-session-guard.cjs
 */
'use strict';

const path   = require('path');
const fs     = require('fs');
const http   = require('http');
const crypto = require('crypto');
const { Pool } = require('pg');
const ROOT = path.join(__dirname, '..', '..');

let pass = 0, fail = 0;
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}${detail ? `\n      ${detail}` : ''}`); }
};
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8');

const AUTH    = read('server/routes/auth.js');
const MW      = read('server/middleware/auth.js');
const INDEX   = read('server/index.js');
const TABLES  = read('server/routes/tables.js');
const ADMIN   = read('server/routes/manualCredit.js');
const GUARD   = read('server/services/sessionGuard.js');
const LOGIN   = read('team/login.html');
const DIRECTOR= read('team/js/director.js');
const ADMINJS = read('admin/js/admin.js');
const PKG     = JSON.parse(read('server/package.json'));
const LOCK    = JSON.parse(read('server/package-lock.json'));

/* An independent HOTP — the check does not ask the code under test for codes. */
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
  const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac('sha1', b32Decode(secret)).update(msg).digest();
  const off = h[19] & 0xf;
  return String(((h.readUInt32BE(off) & 0x7fffffff) % 1_000_000)).padStart(6, '0');
}
const nowCounter = () => Math.floor(Date.now() / 30000);
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  let srv;
  const db = process.env.DATABASE_URL
    ? new Pool({ connectionString: process.env.DATABASE_URL }) : null;
  try {

  /* ─── What can be read off the source ──────────────────────────────────── */

  console.log('\n  No fallback secret, and patched dependencies');

  ok("nothing that ships signs with a literal fallback secret",
     !/process\.env\.JWT_SECRET\s*\|\|/.test(read('server/routes/emailLogs.js'))
     && !/'dev-secret'/.test(read('server/routes/emailLogs.js').replace(/\/\*[\s\S]*?\*\//g, '')),
     "emailLogs.js signed password-reset links with 'dev-secret' if the variable was missing");

  const cmp = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number);
    for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0); return 0; };
  const locked = name => Object.entries(LOCK.packages || {})
    .filter(([k]) => k === `node_modules/${name}` || k.endsWith(`/node_modules/${name}`))
    .map(([, v]) => v.version);
  /* The first version of each that the advisories named as fixed. */
  for (const [name, fixed] of [['multer', '2.0.2'], ['compression', '1.8.1'], ['body-parser', '1.20.4'],
                               ['proxy-addr', '2.0.8'], ['uuid', '11.1.1']]) {
    const vs = locked(name);
    ok(`${name} is locked at a patched version`,
       vs.length > 0 && vs.every(v => cmp(v, fixed) >= 0),
       `locked at ${vs.join(', ') || 'nothing'}, needs >= ${fixed}`);
  }
  ok('  and uuid is pinned for the cron library that bundles its own',
     PKG.overrides && /11\.|1[2-9]\./.test(String(PKG.overrides.uuid || '')),
     'node-cron carried a vulnerable uuid of its own; an override is what reaches it');

  console.log('\n  Where sessions are issued and checked');

  ok('every session token is minted with an id of its own',
     /\.\.\.sessionGuard\.sessionClaims\(req\)/.test(AUTH)
     && /\.\.\.sessionGuard\.sessionClaims\(res\.req\)/.test(AUTH)
     && /jti: crypto\.randomUUID\(\)/.test(GUARD),
     'without a jti there is nothing to name when one device signs out');

  const bare = (AUTH.match(/signToken\([^)]*\)/g) || [])
    .filter(c => !/^signToken\(user, req\) *$/.test(c) && !/, req\)$/.test(c));
  ok('  and no caller issues one without the request it is issued on',
     bare.length === 0,
     `these would be unbound and could never earn a binding: ${bare.join(' | ')}`);

  ok('the middleware asks both questions after the signature',
     /sessionGuard\.bindingOk\(req, verified\)/.test(MW)
     && /await sessionGuard\.check\(pool\(\), verified\)/.test(MW)
     && MW.indexOf('jwt.verify') < MW.indexOf('sessionGuard.bindingOk'),
     'a good signature says who issued the token, not whether it is still good');

  ok('  and nothing else in the server verifies a session for itself',
     fs.readdirSync(path.join(ROOT, 'server/routes')).every(f => {
       const src = read('server/routes/' + f);
       return f === 'auth.js' || !/jwt\.verify\(/.test(src);
     }),
     'a route that checked its own tokens would be a way round revocation');

  ok('the cookie is handed out before anybody signs in',
     /app\.use\('\/api\/', require\('\.\/services\/sessionGuard'\)\.seedBindCookie\)/.test(INDEX)
     && INDEX.indexOf('app.use(cookieParser())') < INDEX.indexOf('seedBindCookie'),
     'seeded after cookie-parser, or it could not tell whether the browser already has one');

  ok("/logout no longer carries a TODO where the revocation should be",
     !/TODO\(security\): JWT denylist/.test(AUTH) && /sessionGuard\.revokeToken\(pool, payload\)/.test(AUTH));

  console.log('\n  The credential columns cannot be written through the table API');

  const protectedSet = (TABLES.match(/const ALWAYS_PROTECTED_COLS = new Set\(\[([\s\S]*?)\]\)/) || ['', ''])[1];
  for (const col of ['totp_secret', 'totp_last_counter', 'pin_set', 'pin_hash', 'totp_enabled',
                     'setup_code_hash', 'setup_code_expires', 'sessions_valid_from',
                     'login_attempts', 'login_locked_until']) {
    ok(`${col} is write-protected for every role`, new RegExp(`'${col}'`).test(protectedSet));
  }
  ok('the list is applied on create, replace and update alike',
     (TABLES.match(/ALWAYS_PROTECTED_COLS\.forEach\(c => delete body\[c\]\)/g) || []).length === 3,
     'one unguarded verb is all it takes');
  ok('the setup code hash is stripped from what the API returns',
     /'setup_code_hash'/.test((TABLES.match(/employees:\s*\[[\s\S]*?\],\n/) || [''])[0]),
     'six digits is a small enough space that the hash is as good as the code');

  console.log('\n  The screens say what is now true');

  ok('the sign-in page asks for a setup code, not part of an ID number',
     /staff-enrol\/request-code/.test(LOGIN) && /id="enrolSetupCode"/.test(LOGIN)
     && !/last 4 digits of your ID number\./i.test(LOGIN.replace(/<!--[\s\S]*?-->/g, '')),
     'the screen is where a new member of staff learns what to type');
  ok('  and offers a way through for somebody who has forgotten their PIN',
     /id="btnForgotPinEnrol"/.test(LOGIN) && /enrolWithCode\(false\)/.test(LOGIN),
     'the old "Reset Staff PIN" form said "Reset link sent!" and sent nothing');
  ok('the director no longer resets a PIN by writing to the table API',
     !/patch\(`tables\/employees\/\$\{empId\}`, \{ pin_set: false/.test(DIRECTOR)
     && /admin\/staff-setup-code/.test(DIRECTOR),
     'that PATCH now changes nothing; left in place it would say "PIN reset" and lie');
  ok('  nor tells anyone the ID number is a PIN',
     !/Temporary PIN is last 4 digits|become the employee\\'s default login PIN|Used as temporary PIN/.test(DIRECTOR)
     && !/determines your login PIN/.test(read('team/js/employee.js')));
  ok('the admin console lists staff from the employees table',
     /THE STAFF TABLE IS BUILT FROM `employees`/.test(ADMINJS)
     && /API\.list\('employees', \{ limit: 500 \}\),\s*\n\s*API\.list\('users'/.test(ADMINJS),
     'built from `users`, it listed nobody on production: staff have no users row');
  ok('  with the three things an admin can do for somebody',
     /adminIssueSetupCode/.test(ADMINJS) && /adminResetStaff2FA/.test(ADMINJS)
     && /adminRevokeStaffSessions/.test(ADMINJS));
  ok('an issued setup code is not written to the audit log',
     !/description:[^\n]*\$\{r\.code\}/.test(ADMIN) && /employee\.setup_code_issued/.test(ADMIN),
     'the log records that one was issued and by whom, not what it was');

  /* ─── Behaviour, against the real routes and a real database ───────────── */

  if (!db) {
    console.log('\n  SKIP  no DATABASE_URL — source checks only');
    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
  }
  const ready = (await db.query(
    `SELECT to_regclass('public.revoked_tokens') IS NOT NULL AS a,
            EXISTS (SELECT 1 FROM information_schema.columns
                     WHERE table_name='employees' AND column_name='setup_code_hash') AS b,
            EXISTS (SELECT 1 FROM information_schema.columns
                     WHERE table_name='users' AND column_name='sessions_valid_from') AS c`)).rows[0];
  if (!ready.a || !ready.b || !ready.c) {
    console.log('\n  SKIP  schema not migrated in this database');
    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
  }

  process.env.JWT_SECRET = process.env.JWT_SECRET || 'check-only-not-a-real-secret';
  delete process.env.SESSION_BINDING;
  const jwt          = require(path.join(ROOT, 'server/node_modules/jsonwebtoken'));
  const bcrypt       = require(path.join(ROOT, 'server/node_modules/bcryptjs'));
  const express      = require(path.join(ROOT, 'server/node_modules/express'));
  const cookieParser = require(path.join(ROOT, 'server/node_modules/cookie-parser'));
  const guard        = require(path.join(ROOT, 'server/services/sessionGuard.js'));
  const staffTotp    = require(path.join(ROOT, 'server/services/staffTotp.js'));
  const emailService = require(path.join(ROOT, 'server/services/email.js'));

  /* The one outbound call. Captured, so the check can read the code a real
     member of staff would have read in their inbox. */
  const mail = [];
  let mailWorks = true;
  emailService.sendStaffSetupCode = async (to, _first, code, minutes) => {
    if (!mailWorks) return false;
    mail.push({ to, code, minutes }); return true;
  };

  const NEW = 'EMP-SG-NEW', OLD = 'EMP-SG-OLD', BOSS = 'EMP-SG-BOSS';
  const mailOf = id => `${id.toLowerCase()}@svcapital.co.za`;
  const USER_ID = crypto.randomUUID();
  const clean = async () => {
    await db.query(`DELETE FROM employee_recovery_codes WHERE employee_id LIKE 'EMP-SG-%'`);
    await db.query(`DELETE FROM employees WHERE id LIKE 'EMP-SG-%'`);
    await db.query(`DELETE FROM users WHERE email = 'sg-user@example.test'`);
    await db.query(`DELETE FROM revoked_tokens WHERE jti LIKE 'sg-%'`);
  };
  await clean();
  /* NEW has never chosen a PIN and carries a real-looking ID number.
     OLD has a PIN and no authenticator. BOSS is who does the administering. */
  await db.query(
    `INSERT INTO employees (id, first_name, last_name, email, role, level, status, pin_set, id_number)
     VALUES ($1,'Naledi','New',$2,'Analyst','junior','active',false,'9001015800085')`, [NEW, mailOf(NEW)]);
  await db.query(
    `INSERT INTO employees (id, first_name, last_name, email, role, level, status, pin_set, pin_hash)
     VALUES ($1,'Olwethu','Old',$2,'Analyst','junior','active',true,$3)`,
    [OLD, mailOf(OLD), await bcrypt.hash('481902', 10)]);
  await db.query(
    `INSERT INTO employees (id, first_name, last_name, email, role, level, status, pin_set, pin_hash, app_access)
     VALUES ($1,'Busi','Boss',$2,'Director','executive','active',true,$3,$4::TEXT[])`,
    [BOSS, mailOf(BOSS), await bcrypt.hash('593017', 10), ['employee', 'admin', 'director']]);
  await db.query(
    `INSERT INTO users (id, email, password_hash, role, first_name, last_name, is_active)
     VALUES ($1,'sg-user@example.test','x','investor','Sipho','User',true)`, [USER_ID]);

  const app = express();
  app.use(express.json({ limit: '1mb' }));
  app.use(cookieParser());
  app.use('/api/', guard.seedBindCookie);
  app.use('/api/auth',   require(path.join(ROOT, 'server/routes/auth.js')));
  app.use('/api/tables', require(path.join(ROOT, 'server/routes/tables.js')));
  app.use('/api/admin',  require(path.join(ROOT, 'server/routes/manualCredit.js')));
  srv = await new Promise(r => { const x = app.listen(0, () => r(x)); });

  const call = (method, p, { body, token, cookie, origin } = {}) => new Promise(res => {
    const payload = body ? Buffer.from(JSON.stringify(body)) : null;
    const headers = {};
    if (payload) { headers['Content-Type'] = 'application/json'; headers['Content-Length'] = payload.length; }
    if (token)  headers.Authorization = `Bearer ${token}`;
    if (cookie) headers.Cookie = cookie;
    if (origin) headers.Origin = origin;
    const q = http.request({ port: srv.address().port, path: p, method, headers }, x => {
      let s = ''; x.on('data', c => s += c);
      x.on('end', () => { let b = {}; try { b = JSON.parse(s || '{}'); } catch (_) { b = { raw: s }; }
        res({ status: x.statusCode, body: b, setCookie: x.headers['set-cookie'] || [] }); });
    });
    q.on('error', e => res({ status: 0, body: { error: e.message }, setCookie: [] }));
    if (payload) q.write(payload); q.end();
  });
  const unlock = id => db.query(
    'UPDATE employees SET login_attempts = 0, login_locked_until = NULL WHERE id = $1', [id]);
  const sign = (payload, ageSec = 0) => jwt.sign(
    Object.assign({ iat: Math.floor(Date.now() / 1000) - ageSec }, payload),
    process.env.JWT_SECRET, { expiresIn: '1h' });
  const staffToken = (id, extra = {}, ageSec = 0) =>
    sign(Object.assign({ id, empId: id, role: 'admin', email: mailOf(id) }, extra), ageSec);
  const probe = (token, opts = {}) => call('GET', '/api/auth/staff-2fa/status', Object.assign({ token }, opts));

  /* ═══ ITEM 5 — the ID number opens nothing ════════════════════════════ */
  console.log('\n  A new member of staff: the ID number is not a credential');

  let r = await call('POST', '/api/auth/staff-enrol/begin', { body: { email: mailOf(NEW), pin: '0085' } });
  ok('the last four digits of their ID number are refused',
     r.status === 401 && !r.body.secret && !r.body.enrolToken,
     `this WAS the credential: ${r.status} ${JSON.stringify(r.body).slice(0, 140)}`);
  await unlock(NEW);

  mailWorks = false;
  r = await call('POST', '/api/auth/staff-enrol/request-code', { body: { email: mailOf(NEW) } });
  ok('when the email cannot be sent, the page is told so',
     r.status === 503 && /administrator/i.test(r.body.error || ''),
     `a screen that says "on its way" when it is not leaves somebody waiting: ${r.status}`);
  let row = (await db.query('SELECT setup_code_hash FROM employees WHERE id = $1', [NEW])).rows[0];
  ok('  and no code is left live that nobody received', row.setup_code_hash === null);
  mailWorks = true;

  r = await call('POST', '/api/auth/staff-enrol/request-code', { body: { email: mailOf(NEW) } });
  ok('asking for a code emails one to the work address',
     r.status === 200 && mail.length === 1 && mail[0].to === mailOf(NEW) && /^\d{6}$/.test(mail[0].code),
     JSON.stringify({ status: r.status, mail }).slice(0, 200));
  ok('  and the response does not carry it',
     !JSON.stringify(r.body).includes(mail[0] ? mail[0].code : '------'),
     'the code goes to the mailbox; a response that echoed it would make the mailbox unnecessary');
  row = (await db.query(
    'SELECT setup_code_hash, setup_code_expires, setup_code_source FROM employees WHERE id = $1', [NEW])).rows[0];
  ok('  it is stored as a hash, with an expiry of minutes',
     /^\$2[aby]\$/.test(row.setup_code_hash || '') && row.setup_code_source === 'email'
     && new Date(row.setup_code_expires) - Date.now() < 16 * 60 * 1000
     && new Date(row.setup_code_expires) > new Date(),
     JSON.stringify({ s: row.setup_code_source, e: row.setup_code_expires }));

  r = await call('POST', '/api/auth/staff-enrol/request-code', { body: { email: mailOf(NEW) } });
  ok('  asking again inside a minute sends nothing more', r.status === 200 && mail.length === 1,
     `mails sent: ${mail.length}`);

  const generic = r.body;
  r = await call('POST', '/api/auth/staff-enrol/request-code', { body: { email: 'nobody-at-all@svcapital.co.za' } });
  ok('an address that is not staff gets the same answer, and no email',
     r.status === 200 && JSON.stringify(r.body) === JSON.stringify(generic) && mail.length === 1,
     'a different answer would say who works here');
  r = await call('POST', '/api/auth/staff-enrol/request-code', { body: { email: mailOf(OLD) } });
  ok('somebody who HAS a PIN cannot have a code emailed over it',
     r.status === 200 && mail.length === 1
     && (await db.query('SELECT setup_code_hash FROM employees WHERE id = $1', [OLD])).rows[0].setup_code_hash === null,
     'a mailbox alone must not displace a PIN');

  const emailed = mail[0].code;
  r = await call('POST', '/api/auth/staff-enrol/begin', { body: { email: mailOf(NEW), pin: emailed } });
  ok('the emailed code begins enrolment',
     r.status === 200 && /^[A-Z2-7]{32}$/.test(r.body.secret || '') && !!r.body.enrolToken,
     JSON.stringify(r.body).slice(0, 160));
  ok('  buys no session', !r.body.token);
  ok('  and they will choose a PIN on the way through', r.body.needsPin === true);
  const newSecret = r.body.secret, newEnrol = r.body.enrolToken;

  const t0 = nowCounter();
  r = await call('POST', '/api/auth/staff-enrol/complete',
                 { body: { enrolToken: newEnrol, secret: newSecret, code: codeFor(newSecret, t0) } });
  ok('enrolment will not finish without the PIN being chosen',
     r.status === 400 && !r.body.token, JSON.stringify(r.body).slice(0, 120));

  /* No cookie on this request, so the token issued must be UNBOUND. */
  r = await call('POST', '/api/auth/staff-enrol/complete',
                 { body: { enrolToken: newEnrol, secret: newSecret, code: codeFor(newSecret, t0), newPin: '274915' } });
  ok('with a PIN and a code from the app, they are in',
     r.status === 200 && !!r.body.token && (r.body.recoveryCodes || []).length === 8,
     JSON.stringify(r.body).slice(0, 160));
  const unboundToken = r.body.token;
  row = (await db.query(
    'SELECT pin_set, pin_hash, setup_code_hash, totp_enabled FROM employees WHERE id = $1', [NEW])).rows[0];
  ok('  the PIN is theirs, and the setup code is spent',
     row.pin_set === true && await bcrypt.compare('274915', row.pin_hash)
     && row.setup_code_hash === null && row.totp_enabled === true);

  console.log('\n  Somebody who has forgotten their PIN');

  const issued = await staffTotp.issueSetupCode(db, OLD, 'admin');
  r = await call('POST', '/api/auth/staff-enrol/begin', { body: { email: mailOf(OLD), pin: issued.code } });
  ok("an administrator's code gets them past it",
     r.status === 200 && !!r.body.enrolToken && r.body.needsPin === true,
     JSON.stringify(r.body).slice(0, 160));
  ok('  and the token says they came in on a code, so the server need not be told',
     jwt.decode(r.body.enrolToken || '') && jwt.decode(r.body.enrolToken).viaCode === true);
  r = await call('POST', '/api/auth/staff-enrol/begin', { body: { email: mailOf(OLD), pin: '481902' } });
  ok('their PIN, if they remember it after all, still works', r.status === 200 && r.body.needsPin === false);

  await db.query(`UPDATE employees SET setup_code_expires = NOW() - INTERVAL '1 minute' WHERE id = $1`, [OLD]);
  r = await call('POST', '/api/auth/staff-enrol/begin', { body: { email: mailOf(OLD), pin: issued.code } });
  ok('an expired code is refused', r.status === 401 && !r.body.enrolToken);
  await unlock(OLD);

  const bossToken = staffToken(BOSS, { role: 'director' });
  r = await call('POST', '/api/admin/staff-setup-code', { token: bossToken, body: { employeeId: OLD } });
  ok('an administrator can issue one from the console',
     r.status === 200 && /^\d{6}$/.test(r.body.code || '') && r.body.expiresInMinutes === 60,
     JSON.stringify(r.body).slice(0, 140));
  const adminCode = r.body.code;
  r = await call('POST', '/api/admin/staff-setup-code', { token: bossToken, body: { employeeId: NEW } });
  ok('  but not for somebody who already has an authenticator',
     r.status === 400, 'a setup code must not be a way past an authenticator');

  /* A pin-less account holding an admin-issued code: pressing "send me a code"
     must not overwrite what they were just told over the phone. */
  await db.query(`UPDATE employees SET pin_set = false, pin_hash = NULL WHERE id = $1`, [OLD]);
  const before = (await db.query('SELECT setup_code_hash FROM employees WHERE id = $1', [OLD])).rows[0].setup_code_hash;
  r = await call('POST', '/api/auth/staff-enrol/request-code', { body: { email: mailOf(OLD) } });
  const after = (await db.query('SELECT setup_code_hash FROM employees WHERE id = $1', [OLD])).rows[0].setup_code_hash;
  ok("a code an administrator issued is not overwritten from the sign-in page",
     r.body.channel === 'issued' && before === after && mail.length === 1,
     'otherwise anyone who knew the address could keep invalidating it');
  r = await call('POST', '/api/auth/staff-enrol/begin', { body: { email: mailOf(OLD), pin: adminCode } });
  ok('  and that code still works', r.status === 200 && !!r.body.enrolToken);

  /* ═══ ITEM 4a — revocation ═════════════════════════════════════════════ */
  console.log('\n  A session ends when it is ended');

  const claims = jwt.decode(unboundToken);
  ok('a token issued by the real sign-in carries an id of its own', !!claims.jti, JSON.stringify(claims).slice(0, 160));
  ok('  and, issued to a browser that had not shown the cookie, no binding', !claims.bnd,
     'binding without proof would lock out a browser that never sends the cookie back');

  r = await probe(unboundToken);
  ok('it works', r.status === 200, `${r.status} ${JSON.stringify(r.body)}`);

  const other = staffToken(NEW, { jti: 'sg-other' }, 30);
  r = await call('POST', '/api/auth/logout', { token: unboundToken });
  ok('signing out succeeds', r.status === 200);
  r = await probe(unboundToken);
  ok('  and that token is dead from that moment',
     r.status === 401 && r.body.code === 'session_signed_out',
     `it used to stay good for eight hours: ${r.status} ${JSON.stringify(r.body)}`);
  r = await probe(other);
  ok("  while the same person's other device is untouched", r.status === 200,
     'signing out here must not sign out everywhere');

  r = await call('POST', '/api/auth/signout-all', { token: other });
  ok('"sign out all devices" succeeds', r.status === 200);
  r = await probe(other);
  ok('  and ends the session it was called from, along with every other',
     r.status === 401 && r.body.code === 'session_revoked',
     `staff have no refresh token, so this used to end nothing: ${r.status} ${JSON.stringify(r.body)}`);
  await sleep(1100);
  r = await probe(staffToken(NEW));
  ok('  a sign-in after it is a new session, and works', r.status === 200, `${r.status}`);

  console.log('\n  An account that is switched off holds no session');

  const live = staffToken(OLD);
  ok('an active employee is let in', (await probe(live)).status === 200);
  await db.query(`UPDATE employees SET status = 'inactive' WHERE id = $1`, [OLD]);
  guard.clearCache();           // stands in for the cache TTL running out
  r = await probe(live);
  ok('deactivated, the same token is refused',
     r.status === 401 && r.body.code === 'session_inactive',
     `the role is IN the token — a dismissed admin stayed an admin: ${r.status}`);
  ok('  within seconds, not hours', guard.TTL_MS <= 30000, `cache holds a verdict for ${guard.TTL_MS}ms`);
  await db.query(`UPDATE employees SET status = 'active' WHERE id = $1`, [OLD]);
  guard.clearCache();
  ok('  and reactivated, it is good again', (await probe(live)).status === 200);

  r = await call('POST', '/api/admin/revoke-staff-sessions', { token: bossToken, body: { employeeId: OLD } });
  ok('an administrator can sign somebody out everywhere', r.status === 200 && r.body.self === false,
     JSON.stringify(r.body));
  r = await probe(staffToken(OLD, {}, 30));
  ok('  and a token they held before that is refused', r.status === 401 && r.body.code === 'session_revoked');

  const ghost = staffToken('EMP-SG-GHOST');
  r = await probe(ghost);
  ok('a staff token for a record that no longer exists is refused',
     r.status === 401 && r.body.code === 'session_no_account',
     'a deleted employee must not go on being an admin until the token expires');

  const userTok = sign({ id: USER_ID, role: 'investor', email: 'sg-user@example.test' }, 30);
  ok('a client session works', (await call('GET', '/api/auth/me', { token: userTok })).status === 200);
  await guard.revokeAccount(db, { userId: USER_ID });
  r = await call('GET', '/api/auth/me', { token: userTok });
  ok('  and ends when their sessions are revoked — a password reset does this',
     r.status === 401 && r.body.code === 'session_revoked', `${r.status} ${JSON.stringify(r.body)}`);
  ok('  the reset and the change routes both call it',
     /revokeAccount\(pool, \{ userId: payload\.sub \}\)/.test(AUTH)
     && /revokeAccount\(pool, \{ userId: req\.user\.id \}\)/.test(AUTH),
     'a reset that left an intruder signed in would fix the lock and leave them inside');
  await db.query('UPDATE users SET sessions_valid_from = NULL, is_active = false WHERE id = $1', [USER_ID]);
  guard.clearCache();
  r = await call('GET', '/api/auth/me', { token: sign({ id: USER_ID, role: 'investor' }) });
  ok('  and a deactivated client is refused too', r.status === 401 && r.body.code === 'session_inactive');

  const realCheck = guard.check;
  guard.check = async () => { throw new Error('connection refused'); };
  r = await probe(staffToken(BOSS));
  guard.check = realCheck;
  ok('if the database cannot be asked, the answer is "try again", not "signed out"',
     r.status === 503,
     `a 401 here would throw every user back to the login page over a blip: ${r.status}`);

  /* ═══ ITEM 4b — binding ════════════════════════════════════════════════ */
  console.log('\n  A copied token is no use on another machine');

  r = await call('POST', '/api/auth/staff-lookup', { body: { email: mailOf(BOSS) } });
  const set = (r.setCookie.find(c => c.startsWith('svc_bind=')) || '');
  ok('the first call a browser makes is handed the cookie', !!set, JSON.stringify(r.setCookie));
  ok('  which script cannot read', /HttpOnly/i.test(set) && /SameSite=Lax/i.test(set) && /Path=\//.test(set), set);
  const cookie = set.split(';')[0];
  r = await call('POST', '/api/auth/staff-lookup', { body: { email: mailOf(BOSS) }, cookie });
  ok('  and a browser that has it is not handed another',
     !r.setCookie.some(c => c.startsWith('svc_bind=')));
  r = await call('POST', '/api/auth/staff-lookup', { body: { email: mailOf(BOSS) }, origin: 'capacitor://localhost' });
  ok('  the phone app is not given one — it could not send it back',
     !r.setCookie.some(c => c.startsWith('svc_bind=')));

  /* A real sign-in, this time from a browser that sends the cookie. */
  await db.query('UPDATE employees SET totp_last_counter = $1 WHERE id = $2', [nowCounter() - 5, NEW]);
  r = await call('POST', '/api/auth/staff-token',
                 { body: { email: mailOf(NEW), code: codeFor(newSecret, nowCounter()) }, cookie });
  ok('signing in with the cookie present', r.status === 200 && !!r.body.token, JSON.stringify(r.body).slice(0, 140));
  const bound = r.body.token;
  ok('  issues a token bound to it', !!(jwt.decode(bound || '') || {}).bnd);
  ok('  that does not contain the cookie itself',
     !String(bound).includes(cookie.split('=')[1])
     && !JSON.stringify(jwt.decode(bound || '') || {}).includes(cookie.split('=')[1]),
     'the token is the thing that gets stolen; the cookie value must not be inside it');

  r = await probe(bound, { cookie });
  ok('in the browser it was issued to, it works', r.status === 200, `${r.status} ${JSON.stringify(r.body)}`);
  r = await probe(bound);
  ok('carried to a machine without the cookie, it is refused',
     r.status === 401 && r.body.code === 'session_binding',
     `this is the stolen-token case: ${r.status} ${JSON.stringify(r.body)}`);
  r = await probe(bound, { cookie: 'svc_bind=' + crypto.randomBytes(32).toString('base64url') });
  ok("  and with another browser's cookie, refused as well", r.status === 401 && r.body.code === 'session_binding');
  r = await probe(staffToken(BOSS));
  ok('a token that was never bound is accepted as before', r.status === 200,
     'the app, and any browser that has not yet proved the cookie, must not be locked out');

  process.env.SESSION_BINDING = 'off';
  ok('there is a switch that turns binding off without a deploy',
     (await probe(bound)).status === 200
     && !guard.sessionClaims({ cookies: { svc_bind: 'x' }, headers: {} }).bnd,
     'if it ever locks people out, it has to be possible to stop it at once');
  delete process.env.SESSION_BINDING;

  /* ═══ The table API cannot write credentials ═══════════════════════════ */
  console.log('\n  An admin session cannot rewrite somebody else\'s sign-in');

  const beforeRow = (await db.query(
    `SELECT totp_secret, pin_set, pin_hash, totp_enabled, setup_code_hash, sessions_valid_from,
            totp_last_counter, login_attempts FROM employees WHERE id = $1`, [NEW])).rows[0];
  r = await call('PATCH', `/api/tables/employees/${NEW}`, { token: bossToken, body: {
    first_name: 'Renamed',
    totp_secret: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', totp_enabled: false, totp_last_counter: 0,
    pin_set: false, pin_hash: 'x', setup_code_hash: await bcrypt.hash('000000', 4),
    setup_code_expires: new Date(Date.now() + 3600e3).toISOString(),
    sessions_valid_from: null, login_attempts: 0, login_locked_until: null,
  } });
  const afterRow = (await db.query(
    `SELECT first_name, totp_secret, pin_set, pin_hash, totp_enabled, setup_code_hash, sessions_valid_from,
            totp_last_counter, login_attempts FROM employees WHERE id = $1`, [NEW])).rows[0];
  ok('the ordinary field in the same request is written', r.status === 200 && afterRow.first_name === 'Renamed',
     `the write must have gone through for the rest to mean anything: ${r.status} ${JSON.stringify(r.body).slice(0, 120)}`);
  ok('THE AUTHENTICATOR SECRET IS NOT',
     afterRow.totp_secret === beforeRow.totp_secret && afterRow.totp_secret === newSecret,
     'with the code as the whole staff login, this PATCH was a way to sign in as anybody');
  ok('  nor whether they have one, nor the spent-code counter',
     afterRow.totp_enabled === true && String(afterRow.totp_last_counter) === String(beforeRow.totp_last_counter));
  ok('  nor their PIN, nor whether they have chosen one',
     afterRow.pin_set === true && afterRow.pin_hash === beforeRow.pin_hash);
  ok('  nor a setup code of the caller\'s choosing', afterRow.setup_code_hash === null);
  ok('  nor the moment their sessions were revoked',
     String(afterRow.sessions_valid_from) === String(beforeRow.sessions_valid_from)
     && beforeRow.sessions_valid_from !== null);
  ok('  and the response hands back neither secret nor hash',
     !/totp_secret|setup_code_hash|pin_hash/.test(JSON.stringify(r.body)), JSON.stringify(r.body).slice(0, 200));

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
