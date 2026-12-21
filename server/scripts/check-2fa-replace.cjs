#!/usr/bin/env node
/* A client whose two-factor key was sent out is asked to replace it, and can.
 *
 * Until 21 December 2026 the client portal drew the two-factor setup code by
 * asking an outside QR service for it, with the secret in the request
 * (scripts/check-2fa-secret-stays-home.cjs has that story). Stopping it did
 * nothing for the keys already sent. This is the other half: the people
 * holding one are asked to replace it.
 *
 * WHAT HAD TO BE TRUE, and is asserted here against the real routes, a real
 * database, and the real portal script in a real browser:
 *
 *  - THE RIGHT PEOPLE ARE ASKED. A client with two-factor on and a key from
 *    before the fix; nobody whose key was set since; nobody with it off; no
 *    member of staff, whose keys were always drawn in the browser.
 *
 *  - TWO-FACTOR IS NEVER OFF. The only way to change a key used to be to
 *    turn it off and on again — an account with a password and nothing else
 *    in between, asked of exactly the clients whose key may be known.
 *
 *  - REPLACING IT CANNOT BE USED AGAINST THE CLIENT. It needs a code from
 *    the key in use; the ticket it issues works for that account, that old
 *    key and that new key only, for ten minutes, once.
 *
 *  - IT ACTUALLY PUTS THEM BEYOND THE OLD KEY. New backup codes, the old
 *    ones dead; every other session ended; the old key's codes refused.
 *
 *  - AN OLD APP CANNOT SEND THE NEW KEY OUT TOO. App build 95 and earlier
 *    carry the old script and would hand any setup address they are given
 *    to the outside service. They are given none.
 *
 *  - IT ASKS, AND DOES NOT LOCK. "Remind me later" closes it until tomorrow;
 *    the notice on the profile stays until it is done.
 *
 * Run: node server/scripts/check-2fa-replace.cjs      (needs DATABASE_URL)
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

const AUTH = read('server/routes/auth.js');
const CORE = read('js/portal-core.js');

/* An authenticator app, written here rather than borrowed from the server,
   so the server's arithmetic is checked against something that is not it. */
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function b32(str) {
  let bits = 0, val = 0; const out = [];
  for (const ch of str) { val = (val << 5) | B32.indexOf(ch); bits += 5; if (bits >= 8) { out.push((val >>> (bits - 8)) & 0xff); bits -= 8; } }
  return Buffer.from(out);
}
function codeFor(secret, offset = 0) {
  const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000) + offset));
  const h = crypto.createHmac('sha1', b32(secret)).update(msg).digest(); const o = h[19] & 0xf;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1000000).padStart(6, '0');
}
const newSecret = () => Array.from(crypto.randomBytes(32), b => B32[b & 31]).join('');
const sha = v => crypto.createHash('sha256').update(String(v)).digest('hex');
const wait = ms => new Promise(r => setTimeout(r, ms));

function lift(src, name) {
  const at = src.search(new RegExp(`(?:async\\s+)?function\\s+${name}\\s*\\(`));
  if (at < 0) return null;
  let i = src.indexOf('{', src.indexOf(')', at)), depth = 0;
  for (; i < src.length; i++) { if (src[i] === '{') depth++; else if (src[i] === '}' && --depth === 0) return src.slice(at, i + 1); }
  return null;
}
const route = name => { const at = AUTH.indexOf(`router.post('${name}'`); return at < 0 ? '' : AUTH.slice(at, AUTH.indexOf('\nrouter.', at + 10)); };

let db = null, srv = null, browser = null;
(async () => {
  try {

  console.log('how it is built');
  {
    const begin = route('/2fa/replace/begin'), complete = route('/2fa/replace/complete');
    ok('both steps exist', begin.length > 200 && complete.length > 500);
    ok('both need a signed-in session and are rate-limited like sign-in codes',
       /^router\.post\('\/2fa\/replace\/begin', requireAuth, twoFaLimiter,/.test(begin) && /^router\.post\('\/2fa\/replace\/complete', requireAuth, twoFaLimiter,/.test(complete));
    ok('neither step ever turns two-factor off', !/totp_enabled\s*=\s*false/.test(begin + complete) && !/totp_secret\s*=\s*NULL/.test(begin + complete));
    ok('the first step changes nothing', !/UPDATE|DELETE|INSERT/.test(begin));
    ok('the swap, and the new backup codes, are one transaction', /BEGIN[\s\S]*UPDATE users SET totp_secret[\s\S]*DELETE FROM totp_recovery_codes[\s\S]*COMMIT/.test(complete) && /ROLLBACK/.test(complete));
    ok('the key is swapped only if it is still the one the client proved', /AND totp_secret = \$3/.test(complete));
    ok('the ticket holds neither key', /was: sha\(user\.totp_secret\), next: sha\(secret\)/.test(begin) && !/jwt\.sign\(\s*\{[^}]*\bsecret\b\s*[,}]/.test(begin));
    ok('who is asked is decided in one place', (AUTH.match(/function totpResetDue/g) || []).length === 1 && /resetDue: totpResetDue\(rows\[0\]\)/.test(AUTH));
    ok('turning two-factor on, by either door, records when', (AUTH.match(/totp_enabled = true, totp_set_at = NOW\(\)/g) || []).length === 2);
    ok('the portal says it draws the code itself, on first setup and on replacement',
       /API\._fetch\('POST', 'auth\/2fa\/setup', \{ localQr: true \}\)/.test(CORE) && /'auth\/2fa\/replace\/begin', \{ token: code, localQr: true \}/.test(CORE));
    const fns = ['open2FAReplaceModal', '_tfaReplaceStep1', '_tfaReplaceBegin', '_tfaReplaceStep2', '_tfaReplaceComplete', '_tfaReplaceDone', '_render2FAResetNotice', '_prompt2FAReset', 'later2FAReplace'];
    const flow = fns.map(f => lift(CORE, f) || '').join('\n');
    ok('the whole flow is in the shared script', fns.every(f => lift(CORE, f)), fns.filter(f => !lift(CORE, f)).join(', '));
    ok('…so the app has it without a line of its own', fns.every(f => read('mobile/www/js/portal-core.js').includes(`function ${f}(`))
       && !fns.some(f => new RegExp(`function ${f}\\(`).test(read('mobile/src/js/portal.js') + read('portal/js/portal.js'))));
    for (const page of ['portal/index.html', 'mobile/src/index.html']) {
      const html = read(page);
      ok(`${page} has the dialog and the status row it is drawn into`,
         ['twoFAModal', 'twoFAModalBody', 'twoFAModalFooter', 'twoFAStatusText', 'twoFAStatusBadge'].every(id => html.includes(`id="${id}"`)) && /id="twoFAModal"[\s\S]{0,200}class="modal__title"/.test(html));
    }
    ok('the flow puts the new key in no address', !/https?:\/\//.test(flow) && !/encodeURIComponent/.test(flow));
    ok('the new code is drawn by the same local drawer as first setup', /_draw2FAQr\(document\.getElementById\('qrCodeCanvas'\), data\.uri\)/.test(lift(CORE, '_tfaReplaceStep2') || ''));
    ok('what the server sends back is escaped before it is shown', /Utils\.esc\(secret\)/.test(lift(CORE, '_tfaKeyBlock') || '') && /_tfaKeyBlock\('tfaReplaceKey', data\.secret\)/.test(flow) && /Utils\.esc\(c\)/.test(flow) && /Utils\.esc\(message\)/.test(flow));
    ok('it carries no purple', !/#eda5ff|purple/i.test(flow));
  }

  db = process.env.DATABASE_URL ? new Pool({ connectionString: process.env.DATABASE_URL }) : null;
  if (!db) { console.log('\n  SKIP  no DATABASE_URL — source checks only'); return; }
  const ready = (await db.query(
    `SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='users' AND column_name='totp_set_at') AS a,
            to_regclass('public.totp_recovery_codes') IS NOT NULL AS b`)).rows[0];
  ok('the database has somewhere to record when a key was set', ready.a === true && ready.b === true, 'users.totp_set_at is missing');
  if (!ready.a || !ready.b) return;

  process.env.JWT_SECRET = process.env.JWT_SECRET || 'check-only-not-a-real-secret';
  delete process.env.SESSION_BINDING;
  const jwt          = require(path.join(ROOT, 'server/node_modules/jsonwebtoken'));
  const bcrypt       = require(path.join(ROOT, 'server/node_modules/bcryptjs'));
  const express      = require(path.join(ROOT, 'server/node_modules/express'));
  const cookieParser = require(path.join(ROOT, 'server/node_modules/cookie-parser'));
  const guard        = require(path.join(ROOT, 'server/services/sessionGuard.js'));

  /* The limiter is five tries in five minutes from one address, and this
     makes far more than five from one address. Stood in for by one that lets
     everything through and writes down what it was asked to guard. */
  const limited = [];
  {
    const id = require.resolve(path.join(ROOT, 'server/node_modules/express-rate-limit'));
    require(id);
    const stub = opts => (req, _res, next) => { limited.push({ path: req.path, max: opts.max, windowMs: opts.windowMs }); next(); };
    stub.rateLimit = stub; stub.default = stub;
    require.cache[id].exports = stub;
  }

  const P = { old: 'tr-old@example.test', other: 'tr-other@example.test', recent: 'tr-recent@example.test', off: 'tr-off@example.test',
              staff: 'tr-staff@example.test', seen: 'tr-seen@example.test', quiet: 'tr-quiet@example.test' };
  const ID = Object.fromEntries(Object.keys(P).map(k => [k, crypto.randomUUID()]));
  const KEY = Object.fromEntries(Object.keys(P).map(k => [k, newSecret()]));
  const clean = async () => {
    await db.query(`DELETE FROM totp_recovery_codes WHERE user_id IN (SELECT id FROM users WHERE email LIKE 'tr-%@example.test')`);
    await db.query(`DELETE FROM audit_events WHERE user_email LIKE 'tr-%@example.test'`).catch(() => {});
    await db.query(`DELETE FROM users WHERE email LIKE 'tr-%@example.test'`);
  };
  await clean();
  const mk = (k, role, on, setAt) => db.query(
    `INSERT INTO users (id, email, password_hash, role, first_name, last_name, is_active, totp_enabled, totp_secret, totp_set_at)
     VALUES ($1,$2,'x',$3,'Thabo','Check',true,$4,$5,$6)`, [ID[k], P[k], role, on, on ? KEY[k] : null, setAt]);
  await mk('old', 'investor', true, null);       // a key from before the fix
  await mk('other', 'investor', true, null);     // another such client
  await mk('recent', 'investor', true, new Date());
  await mk('off', 'investor', false, null);
  await mk('staff', 'admin', true, null);
  await mk('seen', 'investor', true, null);      // driven in the browser
  await mk('quiet', 'investor', true, new Date());
  const OLD_BACKUP = 'AAAAA-BBBBB';
  await db.query('INSERT INTO totp_recovery_codes (user_id, code_hash) VALUES ($1,$2)', [ID.old, await bcrypt.hash(OLD_BACKUP, 4)]);

  const app = express();
  app.use(express.json({ limit: '1mb' }));
  app.use(cookieParser());
  app.use('/api/', guard.seedBindCookie);
  app.use('/api/auth', require(path.join(ROOT, 'server/routes/auth.js')));
  /* The page the browser half opens: the portal's own dialog and status row,
     its own two scripts, and nothing else. */
  const PORTAL_PAGE = read('portal/index.html');
  const cut = (from, to) => { const a = PORTAL_PAGE.indexOf(from); return PORTAL_PAGE.slice(a, PORTAL_PAGE.indexOf(to, a)); };
  const fragment = `<div class="panel"><div class="panel__body" style="display:flex;flex-direction:column;gap:8px">${cut('<!-- 2FA status row -->', '<div id="loginHistorySection"')}</div></div>`
                 + cut('<div class="modal-overlay" id="twoFAModal"', '<div class="modal-overlay" id="disable2FAModal"');
  app.get('/page', (_q, res) => res.type('html').send(`<!doctype html><html><head><meta charset="utf-8"></head><body>${fragment}
    <script src="/js/vendor/qrcode.js"></script><script src="/js/api.js"></script>
    <script>var PORTAL = {}; var _2faSecret = null;</script><script src="/js/portal-core.js"></script></body></html>`));
  app.use('/js', express.static(path.join(ROOT, 'js')));
  srv = await new Promise(r => { const x = app.listen(0, '127.0.0.1', () => r(x)); });
  const base = `http://127.0.0.1:${srv.address().port}`;

  const call = (method, p, { body, token } = {}) => new Promise(res => {
    const payload = body ? Buffer.from(JSON.stringify(body)) : null;
    const headers = {};
    if (payload) { headers['Content-Type'] = 'application/json'; headers['Content-Length'] = payload.length; }
    if (token) headers.Authorization = `Bearer ${token}`;
    const q = http.request({ host: '127.0.0.1', port: srv.address().port, path: p, method, headers }, x => {
      let s = ''; x.on('data', c => s += c);
      x.on('end', () => { let b = {}; try { b = JSON.parse(s || '{}'); } catch (_) { b = { raw: s }; } res({ status: x.statusCode, body: b }); });
    });
    q.on('error', e => res({ status: 0, body: { error: e.message } }));
    if (payload) q.write(payload); q.end();
  });
  const tokenFor = (k, role = 'investor', ageSec = 30) => jwt.sign(
    { iat: Math.floor(Date.now() / 1000) - ageSec, id: ID[k], email: P[k], role }, process.env.JWT_SECRET, { expiresIn: '1h' });
  const T = { old: tokenFor('old'), other: tokenFor('other'), recent: tokenFor('recent'), off: tokenFor('off'), staff: tokenFor('staff', 'admin') };
  const row = async k => (await db.query('SELECT totp_enabled, totp_secret, totp_set_at, sessions_valid_from FROM users WHERE id = $1', [ID[k]])).rows[0];
  const status = async (k, token) => (await call('GET', '/api/auth/2fa/status', { token: token || T[k] })).body;

  /* ═══ who is asked ════════════════════════════════════════════════════ */
  console.log('\nwho is asked');
  let s = await status('old');
  ok('a client with two-factor on and a key from before the fix', s.enabled === true && s.resetDue === true, JSON.stringify(s));
  s = await status('recent');
  ok('not a client whose key was set since', s.enabled === true && s.resetDue === false, JSON.stringify(s));
  s = await status('off');
  ok('not a client with two-factor off', s.enabled === false && s.resetDue === false, JSON.stringify(s));
  s = await status('staff');
  ok('not a member of staff', s.enabled === true && s.resetDue === false, JSON.stringify(s));

  /* ═══ an old app is not handed a setup address ════════════════════════ */
  console.log('\nan app that would send the key out is not given the means');
  let r = await call('POST', '/api/auth/2fa/setup', { token: T.off });
  ok('first setup, asked the old way: a key, and no setup address', r.status === 200 && /^[A-Z2-7]{32}$/.test(r.body.secret || '') && !('uri' in r.body), JSON.stringify(r.body).slice(0, 160));
  ok('…so what the old script sends out is the word "undefined"', encodeURIComponent(r.body.uri) === 'undefined');
  r = await call('POST', '/api/auth/2fa/setup', { token: T.off, body: { localQr: 'true' } });
  ok('saying so loosely is not enough', r.status === 200 && !('uri' in r.body));
  r = await call('POST', '/api/auth/2fa/setup', { token: T.off, body: { localQr: true } });
  ok('the fixed portal, which draws the code itself, gets the address', r.status === 200 && r.body.uri === `otpauth://totp/${encodeURIComponent('SV Capital:' + P.off)}?secret=${r.body.secret}&issuer=SV%20Capital&digits=6&period=30`, r.body.uri);

  /* Turning it on now records when — so this client is never asked. */
  const offKey = r.body.secret;
  r = await call('POST', '/api/auth/2fa/enable', { token: T.off, body: { secret: offKey, token: codeFor(offKey) } });
  s = await status('off');
  ok('a client who turns two-factor on today is not asked tomorrow', r.status === 200 && s.enabled === true && s.resetDue === false && (await row('off')).totp_set_at !== null, JSON.stringify([r.body.error, s]));
  r = await call('POST', '/api/auth/2fa/disable', { token: T.off, body: { token: codeFor(offKey) } });
  ok('turning it off clears the date with the key', r.status === 200 && (await row('off')).totp_set_at === null && (await row('off')).totp_secret === null);

  /* ═══ step one ════════════════════════════════════════════════════════ */
  console.log('\nstep one: a code from the key in use');
  r = await call('POST', '/api/auth/2fa/replace/begin', { body: { token: codeFor(KEY.old) } });
  ok('not without a session', r.status === 401 && !r.body.ticket, `${r.status}`);
  r = await call('POST', '/api/auth/2fa/replace/begin', { token: T.old, body: { token: '000000', localQr: true } });
  ok('not with a wrong code', r.status === 400 && !r.body.ticket && !r.body.secret, `${r.status} ${JSON.stringify(r.body).slice(0, 120)}`);
  r = await call('POST', '/api/auth/2fa/replace/begin', { token: T.old, body: { localQr: true } });
  ok('not with no code', r.status === 400 && !r.body.ticket);
  r = await call('POST', '/api/auth/2fa/replace/begin', { token: T.old, body: { token: codeFor(KEY.other), localQr: true } });
  ok('not with a code from somebody else\'s key', r.status === 400 && !r.body.ticket);
  r = await call('POST', '/api/auth/2fa/replace/begin', { token: T.off, body: { token: '123456' } });
  ok('not on an account with two-factor off', r.status === 400 && !r.body.ticket && /not on/.test(r.body.error || ''));

  r = await call('POST', '/api/auth/2fa/replace/begin', { token: T.old, body: { token: codeFor(KEY.old) } });
  ok('with the right code, asked the old way: a new key and a ticket, and no setup address',
     r.status === 200 && !!r.body.ticket && /^[A-Z2-7]{32}$/.test(r.body.secret || '') && !('uri' in r.body), JSON.stringify(r.body).slice(0, 160));
  r = await call('POST', '/api/auth/2fa/replace/begin', { token: T.old, body: { token: codeFor(KEY.old), localQr: true } });
  const first = r.body;
  ok('with the right code, from the fixed portal: the address too', r.status === 200 && !!first.ticket && /^otpauth:\/\/totp\//.test(first.uri || '') && first.uri.includes(`secret=${first.secret}`));
  ok('the new key is not the old one', first.secret !== KEY.old);
  const month = new Date().toLocaleDateString('en-ZA', { month: 'short', year: 'numeric' });
  ok('the new entry is named with the month, to tell it from the old', first.label === month && decodeURIComponent(first.uri).includes(`${P.old} (${month})`), `${first.label} | ${first.uri}`);
  ok('the ticket lasts ten minutes', first.minutes === 10 && (() => { const d = jwt.decode(first.ticket); return d.exp - d.iat === 600; })());
  ok('the ticket carries neither key', !JSON.stringify(jwt.decode(first.ticket)).includes(first.secret) && !JSON.stringify(jwt.decode(first.ticket)).includes(KEY.old));
  let now = await row('old');
  ok('nothing has changed yet: same key, still on, still to be replaced', now.totp_secret === KEY.old && now.totp_enabled === true && now.totp_set_at === null);
  ok('the first step went through the limiter, five tries in five minutes', limited.some(l => l.path === '/2fa/replace/begin' && l.max === 5 && l.windowMs === 300000), JSON.stringify(limited.slice(-2)));

  /* ═══ step two: what it refuses ═══════════════════════════════════════ */
  console.log('\nstep two: what is refused');
  const done = (token, body) => call('POST', '/api/auth/2fa/replace/complete', { token, body });
  const unchanged = async () => { const x = await row('old'); return x.totp_secret === KEY.old && x.totp_enabled === true && x.totp_set_at === null; };

  r = await done(null, { ticket: first.ticket, secret: first.secret, token: codeFor(first.secret) });
  ok('no session', r.status === 401 && await unchanged());
  r = await done(T.old, { ticket: first.ticket, secret: first.secret, token: codeFor(KEY.old) });
  ok('a code from the OLD entry — and the client is told that is what it was', r.status === 400 && /OLD entry/.test(r.body.error || '') && !r.body.restart && await unchanged(), JSON.stringify(r.body));
  r = await done(T.old, { ticket: first.ticket, secret: first.secret, token: '000000' });
  ok('a wrong code — try again, no need to start over', r.status === 400 && !r.body.restart && !/OLD/.test(r.body.error || '') && await unchanged());
  const mine = newSecret();
  r = await done(T.old, { ticket: first.ticket, secret: mine, token: codeFor(mine) });
  ok('a key other than the one this server offered, with a correct code for it', r.status === 400 && r.body.restart === true && await unchanged(), JSON.stringify(r.body));
  r = await done(T.old, { ticket: first.ticket, secret: 'not a key', token: '123456' });
  ok('something that is not a key at all', r.status === 400 && await unchanged());

  const theirs = (await call('POST', '/api/auth/2fa/replace/begin', { token: T.other, body: { token: codeFor(KEY.other), localQr: true } })).body;
  r = await done(T.old, { ticket: theirs.ticket, secret: theirs.secret, token: codeFor(theirs.secret) });
  ok('another client\'s ticket', r.status === 401 && r.body.restart === true && await unchanged(), `${r.status} ${JSON.stringify(r.body)}`);
  r = await done(T.other, { ticket: first.ticket, secret: first.secret, token: codeFor(first.secret) });
  ok('this client\'s ticket in another client\'s session', r.status === 401 && (await row('other')).totp_secret === KEY.other);

  const forged = (payload, opts) => jwt.sign(payload, process.env.JWT_SECRET, opts || { expiresIn: '10m' });
  r = await done(T.old, { ticket: forged({ purpose: '2fa_pending', userId: ID.old, was: sha(KEY.old), next: sha(first.secret) }), secret: first.secret, token: codeFor(first.secret) });
  ok('a token issued for something else — the one sign-in hands out', r.status === 401 && await unchanged());
  r = await done(T.old, { ticket: jwt.sign({ purpose: '2fa_replace', userId: ID.old, was: sha(KEY.old), next: sha(first.secret) }, 'somebody-elses-secret', { expiresIn: '10m' }), secret: first.secret, token: codeFor(first.secret) });
  ok('a ticket nobody here signed', r.status === 401 && await unchanged());
  r = await done(T.old, { ticket: forged({ purpose: '2fa_replace', userId: ID.old, was: sha(KEY.old), next: sha(first.secret), iat: Math.floor(Date.now() / 1000) - 700, exp: Math.floor(Date.now() / 1000) - 100 }, {}), secret: first.secret, token: codeFor(first.secret) });
  ok('a ticket older than ten minutes — told to start again', r.status === 401 && r.body.restart === true && /ten minutes/.test(r.body.error || '') && await unchanged(), JSON.stringify(r.body));
  r = await done(T.old, { ticket: first.ticket, secret: first.secret });
  ok('no code', r.status === 400 && await unchanged());
  ok('every one of those went through the limiter', limited.filter(l => l.path === '/2fa/replace/complete' && l.max === 5).length >= 10);

  /* ═══ step two: the swap ══════════════════════════════════════════════ */
  console.log('\nstep two: the swap');
  /* A second ticket, taken out before the first is used: only one may win. */
  const second = (await call('POST', '/api/auth/2fa/replace/begin', { token: T.old, body: { token: codeFor(KEY.old), localQr: true } })).body;
  await wait(1100);   // so "every other session" has a clear before and after
  r = await done(T.old, { ticket: first.ticket, secret: first.secret, token: codeFor(first.secret) });
  ok('the new key and a code from it: done', r.status === 200 && r.body.success === true, `${r.status} ${JSON.stringify(r.body).slice(0, 160)}`);
  const swapped = r.body;
  now = await row('old');
  ok('the account now holds the new key', now.totp_secret === first.secret);
  ok('two-factor is on', now.totp_enabled === true);
  ok('the date is written — so this client is not asked again', now.totp_set_at !== null && Date.now() - new Date(now.totp_set_at).getTime() < 60000);
  ok('eight new backup codes are handed over, once', Array.isArray(swapped.recoveryCodes) && swapped.recoveryCodes.length === 8 && new Set(swapped.recoveryCodes).size === 8 && swapped.recoveryCodes.every(c => /^[0-9A-F]{5}-[0-9A-F]{5}$/.test(c)));
  const stored = (await db.query('SELECT code_hash, used FROM totp_recovery_codes WHERE user_id = $1', [ID.old])).rows;
  ok('…stored hashed, and they are the only ones', stored.length === 8 && stored.every(x => !x.used && !swapped.recoveryCodes.includes(x.code_hash))
     && await bcrypt.compare(swapped.recoveryCodes[0], (await Promise.all(stored.map(async x => (await bcrypt.compare(swapped.recoveryCodes[0], x.code_hash)) ? x.code_hash : null))).find(Boolean) || 'none'));
  const oldStill = (await Promise.all(stored.map(x => bcrypt.compare(OLD_BACKUP, x.code_hash)))).some(Boolean);
  ok('the old backup code is gone', oldStill === false);

  s = await status('old', T.old);
  ok('the session it was done from, as it was, is ended with all the others', !('enabled' in s), JSON.stringify(s));
  ok('…and this device is handed a new one that works', typeof swapped.token === 'string' && (await status('old', swapped.token)).enabled === true);
  s = await status('old', swapped.token);
  ok('the client is no longer asked', s.enabled === true && s.resetDue === false, JSON.stringify(s));

  const pending = k => jwt.sign({ purpose: '2fa_pending', userId: ID[k] }, process.env.JWT_SECRET, { expiresIn: '5m' });
  r = await call('POST', '/api/auth/2fa/verify-login', { body: { pending2FAToken: pending('old'), token: codeFor(KEY.old) } });
  ok('at sign-in, a code from the OLD key is refused', r.status === 401, `${r.status}`);
  r = await call('POST', '/api/auth/2fa/verify-login', { body: { pending2FAToken: pending('old'), token: codeFor(first.secret) } });
  ok('…and a code from the new key signs them in', r.status === 200 && !!r.body.token, `${r.status} ${JSON.stringify(r.body).slice(0, 100)}`);

  r = await done(swapped.token, { ticket: first.ticket, secret: first.secret, token: codeFor(first.secret) });
  ok('the ticket cannot be used twice', r.status === 409 && r.body.restart === true);
  r = await done(swapped.token, { ticket: second.ticket, secret: second.secret, token: codeFor(second.secret) });
  ok('nor can the other ticket taken out against the old key', r.status === 409 && (await row('old')).totp_secret === first.secret, `${r.status}`);

  await wait(300);
  const log = (await db.query(`SELECT event_type, description FROM audit_events WHERE user_email = $1 ORDER BY created_at DESC`, [P.old])).rows;
  ok('it is in the audit log, saying it was asked for', log.some(l => l.event_type === 'user.2fa_replaced' && /replaced their two-factor key/.test(l.description) && /asked to/.test(l.description)), JSON.stringify(log.slice(0, 2)));
  ok('…and the log holds no key', !log.some(l => (l.description || '').includes(first.secret) || (l.description || '').includes(KEY.old)));

  /* A client NOT asked may still replace theirs — a new phone, say. */
  const rec = (await call('POST', '/api/auth/2fa/replace/begin', { token: T.recent, body: { token: codeFor(KEY.recent), localQr: true } })).body;
  r = await done(T.recent, { ticket: rec.ticket, secret: rec.secret, token: codeFor(rec.secret) });
  ok('a client who was not asked can replace theirs too', r.status === 200 && (await row('recent')).totp_secret === rec.secret);

  /* ═══ in the portal ═══════════════════════════════════════════════════ */
  console.log('\nin the portal, in a browser');
  const CHROME = require(path.join(ROOT, 'scripts/lib/chromium.cjs')).findChromium();
  let pw = null; try { pw = require('playwright'); } catch (_) {}
  if (!CHROME || !pw) {
    console.log('\n  SKIP  no headless Chromium — the prompt was not driven');
    ok('a browser was available to drive the prompt in', false, 'what the client is shown, and that the buttons do what they say, is only proved in a browser');
  } else {
    browser = await pw.chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
    const open = async (k, storage = {}, expect = 'stays shut') => {
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
      const left = [], errors = [];
      await ctx.route('**/*', rt => { const u = rt.request().url(); if (u.startsWith(base) || u.startsWith('data:')) return rt.continue(); left.push(u); return rt.abort(); });
      await ctx.addInitScript(([token, user, extra]) => {
        localStorage.setItem('svc_token', token); localStorage.setItem('svc_user', JSON.stringify(user));
        for (const [a, b] of Object.entries(extra)) localStorage.setItem(a, b);
      }, [tokenFor(k), { id: ID[k], email: P[k], role: 'investor' }, storage]);
      const page = await ctx.newPage();
      page.on('pageerror', e => errors.push(e.message));
      await page.goto(base + '/page');
      await page.evaluate(() => load2FAStatus());
      /* The prompt waits for the screen to have been clear for about three
         seconds before it opens, so as not to land on another dialog. */
      await page.waitForTimeout(expect === 'opens' ? 0 : 3700);
      if (expect === 'opens') await page.locator('#twoFAModal.open').waitFor({ timeout: 8000 }).catch(() => {});
      return { ctx, page, left, errors };
    };
    const look = page => page.evaluate(() => ({
      open: document.getElementById('twoFAModal').classList.contains('open'),
      title: (document.querySelector('#twoFAModal .modal__title') || {}).textContent,
      body: document.getElementById('twoFAModalBody').innerText,
      buttons: [...document.querySelectorAll('#twoFAModalFooter button')].map(b => b.innerText.trim()),
      notice: !!document.getElementById('twoFAResetNotice'),
      noticeText: (document.getElementById('twoFAResetNotice') || {}).innerText || '',
      status: document.getElementById('twoFAStatusText').textContent,
      badge: document.getElementById('twoFAStatusBadge').innerText.trim(),
      error: (document.getElementById('tfaReplaceError') || {}).innerText || '',
      later: localStorage.getItem('svc_2fa_reset_later'),
    }));

    /* Somebody who is not asked sees nothing at all. */
    let v = await open('quiet');
    let seen = await look(v.page);
    ok('a client who is not asked sees no prompt and no notice', seen.open === false && seen.notice === false && /Enabled/.test(seen.badge) && /protected/.test(seen.status), JSON.stringify(seen).slice(0, 200));
    ok('…and the page ran without an error', v.errors.length === 0, v.errors.join(' | '));
    await v.ctx.close();

    /* Somebody who is. */
    const t0 = Date.now();
    v = await open('seen', {}, 'opens');
    seen = await look(v.page);
    ok('…after a pause, not the instant the page loads', Date.now() - t0 >= 2500, `${Date.now() - t0} ms`);
    ok('a client who is asked: the prompt opens by itself', seen.open === true && seen.title === 'Please set up two-factor again', JSON.stringify(seen).slice(0, 200));
    ok('it says, plainly, what happened and what is being asked', /outside service/.test(seen.body) && /sent outside SV Capital/.test(seen.body) && /replace the key/.test(seen.body) && /authenticator app/.test(seen.body));
    ok('it offers to do it now, or later', JSON.stringify(seen.buttons) === JSON.stringify(['Remind me later', 'Set it up again']), seen.buttons.join(' | '));
    ok('the profile carries a notice, and the status row says so', seen.notice === true && /Set up two-factor again/.test(seen.noticeText) && /set it up again/.test(seen.status) && /Set up again/.test(seen.badge));

    await v.page.locator('#twoFAModalFooter button', { hasText: 'Remind me later' }).click();
    await v.page.waitForTimeout(150);
    seen = await look(v.page);
    ok('"Remind me later" closes it', seen.open === false && seen.later === new Date().toISOString().slice(0, 10), JSON.stringify([seen.open, seen.later]));
    ok('…and the notice stays', seen.notice === true);
    await v.page.evaluate(() => load2FAStatus());
    await v.page.waitForTimeout(3700);
    ok('it does not open again when the status is refreshed', (await look(v.page)).open === false);
    ok('nothing is locked: two-factor is still on and the key untouched', (await row('seen')).totp_secret === KEY.seen && (await row('seen')).totp_enabled === true);
    await v.ctx.close();

    v = await open('seen', { svc_2fa_reset_later: new Date().toISOString().slice(0, 10) });
    ok('opening the portal again the same day: not asked again', (await look(v.page)).open === false && (await look(v.page)).notice === true);
    await v.ctx.close();
    v = await open('seen', { svc_2fa_reset_later: new Date(Date.now() - 86400000).toISOString().slice(0, 10) }, 'opens');
    ok('the next day: asked again', (await look(v.page)).open === true);
    await v.page.locator('#twoFAModalFooter button', { hasText: 'Remind me later' }).click();

    /* From the notice, all the way through. */
    await v.page.locator('#twoFAResetNotice button').click();
    await v.page.locator('#twoFAModalFooter button', { hasText: 'Set it up again' }).click();
    seen = await look(v.page);
    ok('the notice\'s button opens it; step one asks for a code from the app as it is', seen.open && /Step 1 of 2/.test(seen.title) && /Lost the phone/.test(seen.body), seen.title);
    await v.page.fill('#tfaReplaceCurrent', '12');
    await v.page.locator('#tfaReplaceBeginBtn').click();
    ok('fewer than six digits is caught before anything is sent', /6 digits/.test((await look(v.page)).error));
    await v.page.fill('#tfaReplaceCurrent', '000000');
    await v.page.locator('#tfaReplaceBeginBtn').click();
    await v.page.waitForTimeout(400);
    seen = await look(v.page);
    ok('a wrong code: told so, and still on step one', /not right/.test(seen.error) && /Step 1 of 2/.test(seen.title), seen.error);
    await v.page.fill('#tfaReplaceCurrent', codeFor(KEY.seen));
    await v.page.locator('#tfaReplaceBeginBtn').click();
    await v.page.locator('#tfaReplaceKey').waitFor({ timeout: 5000 }).catch(() => {});
    await v.page.waitForTimeout(400);
    seen = await look(v.page);
    const shown = await v.page.evaluate(() => { const i = document.querySelector('#qrCodeCanvas img'); return { key: (document.getElementById('tfaReplaceKey') || {}).textContent, img: i ? i.src.slice(0, 22) : null, w: i ? i.naturalWidth : 0 }; });
    ok('the right code: step two shows a new key', /Step 2 of 2/.test(seen.title) && /^[A-Z2-7]{32}$/.test(shown.key || '') && shown.key !== KEY.seen, JSON.stringify([seen.title, shown]));
    ok('…as a QR code drawn in the page', shown.img === 'data:image/png;base64,' && shown.w === 180, JSON.stringify(shown));
    ok('…says how to tell the new entry from the old', seen.body.includes(month) && /second SV Capital entry/.test(seen.body));
    ok('…and that nothing has changed yet', /Nothing has changed yet/.test(seen.body) && (await row('seen')).totp_secret === KEY.seen);

    await v.page.fill('#tfaReplaceNew', codeFor(KEY.seen));
    await v.page.locator('#tfaReplaceDoBtn').click();
    await v.page.waitForTimeout(400);
    seen = await look(v.page);
    ok('a code from the old entry: told which entry to use, and can try again', /OLD entry/.test(seen.error) && /Step 2 of 2/.test(seen.title) && await v.page.locator('#tfaReplaceDoBtn').isEnabled(), seen.error);
    const before = await v.page.evaluate(() => localStorage.getItem('svc_token'));
    await wait(1100);
    await v.page.fill('#tfaReplaceNew', codeFor(shown.key));
    await v.page.locator('#tfaReplaceDoBtn').click();
    await v.page.locator('#twoFAModalFooter button', { hasText: 'saved my backup codes' }).waitFor({ timeout: 5000 }).catch(() => {});
    seen = await look(v.page);
    const codes = await v.page.evaluate(() => [...document.querySelectorAll('#twoFAModalBody div')].map(d => d.textContent.trim()).filter(t => /^[0-9A-F]{5}-[0-9A-F]{5}$/.test(t)));
    ok('a code from the new entry: replaced', /has been replaced/.test(seen.title) && (await row('seen')).totp_secret === shown.key, seen.title + ' ' + seen.error);
    ok('eight backup codes are shown', codes.length === 8, `${codes.length}`);
    ok('the notice behind the dialog is already gone — the dialog can be closed by its cross as well', seen.notice === false && /protected/.test(seen.status));
    ok('the client is told to delete the old entry, which to keep, and that the old backup codes are dead',
       /Delete the old SV Capital entry/.test(seen.body) && seen.body.includes(month) && /old backup codes have stopped working/.test(seen.body) && /signed out on every other device/.test(seen.body));
    const after = await v.page.evaluate(() => localStorage.getItem('svc_token'));
    /* Asked from the browser, not from here: the new session is tied to this
       browser's cookie, which is the point of it, so the same token carried
       off to another client is refused. Both halves are asserted. */
    const fromHere = await v.page.evaluate(() => API._fetch('GET', 'auth/2fa/status').catch(e => ({ error: e.message })));
    ok('this device carries on, on its new session', !!after && after !== before && fromHere.enabled === true, JSON.stringify(fromHere));
    ok('…a session that is no use copied to another machine', !('enabled' in await status('seen', after)));
    ok('…and the session it had before is over', !('enabled' in await status('seen', before)));
    ok('"later" is forgotten', seen.later === null);
    await v.page.locator('#twoFAModalFooter button', { hasText: 'saved my backup codes' }).click();
    await v.page.waitForTimeout(400);
    seen = await look(v.page);
    ok('closing it: the notice is gone and the status reads as protected', seen.open === false && seen.notice === false && /protected/.test(seen.status) && /Enabled/.test(seen.badge), JSON.stringify(seen).slice(0, 220));
    await v.page.evaluate(() => { PORTAL._tfaResetAsked = false; return load2FAStatus(); });
    await v.page.waitForTimeout(3700);
    ok('and the client is not asked again', (await look(v.page)).open === false);
    ok('nothing left the page for any other server, start to finish', v.left.length === 0, v.left.join(', '));
    ok('no script error, start to finish', v.errors.length === 0, v.errors.join(' | '));

    /* Other things open by themselves when the portal loads. */
    console.log('\nnot on top of another dialog, nor under one');
    {
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
      await ctx.addInitScript(([token, user]) => { localStorage.setItem('svc_token', token); localStorage.setItem('svc_user', JSON.stringify(user)); }, [tokenFor('other'), { id: ID.other, email: P.other, role: 'investor' }]);
      const page = await ctx.newPage();
      await page.goto(base + '/page');
      await page.evaluate(() => {
        const d = document.createElement('div'); d.id = 'depositPromptModal'; d.className = 'modal-overlay open'; document.body.appendChild(d);
        return load2FAStatus();
      });
      await page.waitForTimeout(4200);
      ok('while another dialog is open, it waits', (await look(page)).open === false && (await look(page)).notice === true);
      await page.evaluate(() => document.getElementById('depositPromptModal').classList.remove('open'));
      await page.waitForTimeout(1200);
      ok('…and does not jump in the moment that one closes', (await look(page)).open === false);
      await page.locator('#twoFAModal.open').waitFor({ timeout: 6000 }).catch(() => {});
      ok('…then asks, once the screen has stayed clear', (await look(page)).open === true);
      const dep = (lift(CORE, 'checkFirstDepositPrompt') || '');
      ok('the first-deposit prompt, for its part, does not open over a dialog', /if \(_svcDialogOpen\(\)\) return;[\s\S]{0,200}depositPromptModal/.test(dep));

      /* Closed by its cross, with nothing said about later: it is not thrown
         back up by the next thing that refreshes the status. */
      await page.evaluate(() => { Modal.close('twoFAModal'); return load2FAStatus(); });
      await page.waitForTimeout(3700);
      ok('closed by its cross, it is not reopened by the next refresh of the status', (await look(page)).open === false && (await look(page)).later === null);

      /* Something changes the key between the two steps — a second browser
         finishing first, say. The client must be taken back to the start
         and told, not left typing codes into a step that can never succeed. */
      await page.evaluate(() => open2FAReplaceModal());
      await page.locator('#twoFAModalFooter button', { hasText: 'Set it up again' }).click();
      await page.fill('#tfaReplaceCurrent', codeFor(KEY.other));
      await page.locator('#tfaReplaceBeginBtn').click();
      await page.locator('#tfaReplaceKey').waitFor({ timeout: 5000 }).catch(() => {});
      const offered = await page.evaluate(() => (document.getElementById('tfaReplaceKey') || {}).textContent);
      const elsewhere = newSecret();
      await db.query('UPDATE users SET totp_secret = $1 WHERE id = $2', [elsewhere, ID.other]);
      await page.fill('#tfaReplaceNew', codeFor(offered));
      await page.locator('#tfaReplaceDoBtn').click();
      await page.locator('#tfaReplaceCurrent').waitFor({ timeout: 5000 }).catch(() => {});
      const back = await look(page);
      ok('if the key changes between the two steps, the client is taken back to step one and told why',
         /Step 1 of 2/.test(back.title) && /changed since you started/.test(back.error) && (await row('other')).totp_secret === elsewhere, JSON.stringify([back.title, back.error]));
      await db.query('UPDATE users SET totp_secret = $1 WHERE id = $2', [KEY.other, ID.other]);
      await ctx.close();

      /* The guided tour is not a dialog of the usual kind; it must count. */
      const ctx2 = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      await ctx2.addInitScript(([token, user]) => { localStorage.setItem('svc_token', token); localStorage.setItem('svc_user', JSON.stringify(user)); }, [tokenFor('other'), { id: ID.other, email: P.other, role: 'investor' }]);
      const page2 = await ctx2.newPage();
      await page2.goto(base + '/page');
      await page2.evaluate(() => { const t = document.createElement('div'); t.id = 'tourOverlay'; t.style.display = 'block'; document.body.appendChild(t); return load2FAStatus(); });
      await page2.waitForTimeout(4200);
      ok('while the guided tour is running, it waits', (await look(page2)).open === false);
      await page2.evaluate(() => { document.getElementById('tourOverlay').style.display = 'none'; });
      await page2.locator('#twoFAModal.open').waitFor({ timeout: 6000 }).catch(() => {});
      ok('…and asks once the tour is over', (await look(page2)).open === true);
      await ctx2.close();
    }

    /* An address is not always given (a server older than the page, say):
       the key alone must still be usable. */
    /* ═══ the key can be copied ═════════════════════════════════════════ */
    console.log('\nthe key can be copied');
    {
      /* On a phone the authenticator app is on the same screen as the QR
         code, so there is nothing to scan it with: the client switches apps
         and pastes. Thirty-two characters typed by hand is where this goes
         wrong. */
      const K = 'KRSXG5DJNZTSA2LTEBUGC4TEEB2G6IDU';
      await v.ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base });
      await v.page.evaluate(async key => {
        await _tfaReplaceStep2({ secret: key, label: 'Dec 2026' });
        window.__reads = 0;
        const c = navigator.clipboard, read = c.readText.bind(c);
        Object.defineProperty(c, 'readText', { configurable: true, value: (...a) => { window.__reads++; return read(...a); } });
        await c.writeText('something the client copied earlier');
      }, K);
      const btn = v.page.locator('#twoFAModalBody button', { hasText: 'Copy key' });
      ok('step two offers to copy the key', await btn.count() === 1 && (await v.page.evaluate(() => document.getElementById('tfaReplaceKey').textContent)) === K);
      await btn.click();
      await v.page.waitForTimeout(200);
      const reads = await v.page.evaluate(() => window.__reads);
      const got = await v.page.evaluate(() => ({ label: document.querySelector('#twoFAModalBody button span').textContent, hint: document.getElementById('tfaReplaceKeyHint').textContent,
        hintShown: getComputedStyle(document.getElementById('tfaReplaceKeyHint')).display }));
      ok('copying never asks to READ the clipboard', reads === 0, `${reads} read(s) — in a browser that is a permission prompt in the middle of a security step`);
      ok('the whole key is on the clipboard, and nothing else', (await v.page.evaluate(() => navigator.clipboard.readText())) === K);
      ok('the button says it worked, and the client is told what to do with it', got.label === 'Copied' && got.hintShown === 'block' && /paste/i.test(got.hint), JSON.stringify(got));
      ok('the key is not left in an address, a cookie or storage by copying it', await v.page.evaluate(key => !location.href.includes(key) && !document.cookie.includes(key) && !JSON.stringify(Object.assign({}, localStorage, sessionStorage)).includes(key), K));

      /* First setup has the same button. */
      const first = await v.page.evaluate(async () => { await open2FASetupModal(); await new Promise(r => setTimeout(r, 400));
        const el = document.getElementById('tfaSetupKey'); const b = [...document.querySelectorAll('#twoFAModalBody button')].find(x => /Copy key/.test(x.textContent));
        if (b) b.click(); await new Promise(r => setTimeout(r, 250));
        return { key: el ? el.textContent : null, button: !!b, clip: await navigator.clipboard.readText(), qr: !!document.querySelector('#qrCodeCanvas img') }; });
      ok('first setup offers it too, beside its QR code', first.button && first.qr && /^[A-Z2-7]{32}$/.test(first.key || ''), JSON.stringify(first));
      ok('…and it copies that screen\'s key, not the last one', first.clip === first.key && first.key !== K);

      /* A WebView with no clipboard API: the older route. */
      const old = await v.page.evaluate(async key => {
        await _tfaReplaceStep2({ secret: key });
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
        let seenValue = null; const real = document.execCommand.bind(document);
        document.execCommand = cmd => { if (cmd === 'copy') { seenValue = (document.activeElement || {}).value; return true; } return real(cmd); };
        const r = await _tfaCopyKey('tfaReplaceKey', document.querySelector('#twoFAModalBody button'));
        return { r, seenValue, label: document.querySelector('#twoFAModalBody button span').textContent, left: document.querySelectorAll('body > textarea').length };
      }, K);
      ok('where there is no clipboard API, it copies the older way', old.r === true && old.seenValue === K && old.label === 'Copied', JSON.stringify(old));
      ok('…and leaves nothing holding the key in the page', old.left === 0);

      /* Nothing can copy at all. */
      const none = await v.page.evaluate(async key => {
        await _tfaReplaceStep2({ secret: key });
        document.execCommand = () => false;
        const r = await _tfaCopyKey('tfaReplaceKey', document.querySelector('#twoFAModalBody button'));
        return { r, label: document.querySelector('#twoFAModalBody button span').textContent, hint: document.getElementById('tfaReplaceKeyHint').textContent,
                 selected: String(window.getSelection()).replace(/\s/g, '') };
      }, K);
      ok('where nothing can copy, it does not say it did', none.r === false && none.label === 'Copy key', JSON.stringify(none));
      ok('…it selects the key and says how to copy it by hand', none.selected === K && /could not copy/i.test(none.hint) && /selected/.test(none.hint), JSON.stringify(none));
      await v.page.evaluate(() => { delete navigator.clipboard; });
      const fn = lift(CORE, '_tfaCopyKey') || '';
      ok('the copier is written so that it cannot read the clipboard', !/readText/.test(fn) && /writeText: t => real\.writeText\(t\)/.test(fn));
      ok('the key can also be selected whole with one tap', /user-select:all/.test(lift(CORE, '_tfaKeyBlock') || ''));
    }

    const bare = await v.page.evaluate(async () => { await _tfaReplaceStep2({ secret: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567' });
      return { qr: !!document.getElementById('qrCodeCanvas'), key: document.getElementById('tfaReplaceKey').textContent, input: !!document.getElementById('tfaReplaceNew') }; });
    ok('with no setup address, the key is shown to type in and no empty box is left', bare.qr === false && bare.key === 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567' && bare.input === true);
    const xss = await v.page.evaluate(async () => { await _tfaReplaceStep2({ secret: '<img src=x onerror="window.pwned=1">', label: '<b id="lbl">x</b>' }); _tfaReplaceStep1('<img src=x onerror="window.pwned=2">');
      await new Promise(r => setTimeout(r, 100)); return { pwned: window.pwned || 0, lbl: !!document.getElementById('lbl') }; });
    ok('markup in what the server sends is shown as text', xss.pwned === 0 && xss.lbl === false, JSON.stringify(xss));
    await v.ctx.close();
  }

  await clean();

  } catch (e) {
    fail++; console.log(`  ✗ the check could not run\n      ${e.stack || e.message}`);
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (srv) srv.close();
    if (db) await db.end().catch(() => {});
    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
  }
})();
