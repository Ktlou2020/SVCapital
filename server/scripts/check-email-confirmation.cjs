#!/usr/bin/env node
/* An email address is confirmed by whoever holds it.
 *
 * Anybody could open an account under any address: nothing was ever sent to
 * it that had to come back. So an account could carry a stranger's email;
 * the stranger was told "an account already exists"; and every message
 * about that account — and the way back into it — went to somebody who had
 * never asked.
 *
 * The sign-up form now marks the account and sends a link. This holds:
 *
 *  - THE LINK GOES TO THE ADDRESS, and only its hash is kept.
 *  - OPENING THE LINK CONFIRMS NOTHING. Mail scanners open every link in a
 *    message; the page it opens has a button, and the button confirms.
 *  - ONE USE, THREE DAYS, and asking again replaces it — one a minute, five
 *    a day.
 *  - UNTIL THEN MONEY DOES NOT LEAVE: no withdrawal, no gift. Everything
 *    else works.
 *  - NOBODY WHO ALREADY HAD AN ACCOUNT IS ASKED, nor anybody whose account
 *    staff made. Only the public form.
 *  - A PASSWORD RESET CONFIRMS TOO — it is the same proof by another road.
 *  - THE CLIENT CANNOT CLEAR IT THEMSELVES by any request but the button's.
 *
 * Requires DATABASE_URL (run-checks gives each check its own cloned database).
 *
 * Run: node server/scripts/check-email-confirmation.cjs
 */
'use strict';

const path = require('path');
const fs   = require('fs');
const http = require('http');
const crypto = require('crypto');

const ROOT   = path.join(__dirname, '..', '..');
const CHROME = require(path.join(ROOT, 'scripts', 'lib', 'chromium.cjs')).findChromium();
const read   = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

let pass = 0, fail = 0;
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}${detail ? `\n      ${detail}` : ''}`); }
};

if (!process.env.DATABASE_URL) {
  console.log('  SKIP  DATABASE_URL not set — this check needs a scratch Postgres');
  process.exit(0);
}
process.env.JWT_SECRET     = process.env.JWT_SECRET || 'check-only-not-a-real-secret';
process.env.RESEND_API_KEY = 'check-only-not-a-real-key';
process.env.BASE_URL       = 'https://platform.example.test';
delete process.env.SESSION_BINDING;

/* Every email the platform sends, whole — the link is read out of it. */
const outbox = [];
global.fetch = async (url, opts) => {
  if (/api\.resend\.com/.test(String(url))) {
    try { const m = JSON.parse(opts.body); outbox.push({ to: [].concat(m.to)[0], subject: m.subject, html: m.html || '', text: m.text || '' }); } catch (_) {}
    return { ok: true, status: 200, json: async () => ({ id: 're_check_' + outbox.length }), text: async () => '' };
  }
  return { ok: true, status: 200, json: async () => ({}), text: async () => '' };
};
const LINK = /https:\/\/platform\.example\.test\/confirm-email\.html\?token=([a-f0-9]{64})/;
const confirmMails = to => outbox.filter(m => m.to === to && /Confirm your email address/i.test(m.subject));
const tokenIn = m => ((m && (m.html.match(LINK) || m.text.match(LINK))) || [])[1] || null;

(async () => {
  const db = require(path.join(ROOT, 'server/db/pool'));
  let srv, browser;
  const quiet = { log: console.log, warn: console.warn, error: console.error };
  const hush = () => { console.log = (...a) => { if (/^\s*(✓|✗)|passed|^\n/.test(String(a[0]))) quiet.log(...a); }; console.warn = () => {}; console.error = () => {}; };
  const loud = () => Object.assign(console, quiet);
  const section = t => { loud(); console.log('\n' + t); hush(); };
  try {
    const jwt     = require(path.join(ROOT, 'server/node_modules/jsonwebtoken'));
    const express = require(path.join(ROOT, 'server/node_modules/express'));
    const cookieParser = require(path.join(ROOT, 'server/node_modules/cookie-parser'));
    const EC = require(path.join(ROOT, 'server/services/emailConfirm'));

    console.log('\nthe small parts');
    ok('an address is shown masked', EC.maskEmail('thandi@example.co.za') === 't*****@example.co.za' && EC.maskEmail('') === '');
    ok('three days, one a minute, five a day', EC.TTL_HOURS === 72 && EC.RESEND_SECONDS === 60 && EC.SENDS_PER_DAY === 5);

    hush();
    const wipe = async () => {
      const { rows } = await db.query(`SELECT investor_id FROM users WHERE email LIKE '%@ec.example.test' AND investor_id IS NOT NULL`);
      const ids = rows.map(r => r.investor_id).concat(['EC-OLD']);
      await db.query(`DELETE FROM transactions WHERE investor_id = ANY($1)`, [ids]);
      await db.query(`DELETE FROM accepted_client_documents WHERE investor_id = ANY($1)`, [ids]).catch(() => {});
      await db.query(`DELETE FROM password_reset_tokens WHERE user_id IN (SELECT id FROM users WHERE email LIKE '%@ec.example.test')`).catch(() => {});
      await db.query(`DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE email LIKE '%@ec.example.test')`);
      await db.query(`DELETE FROM users WHERE email LIKE '%@ec.example.test'`);
      await db.query(`DELETE FROM investors WHERE id = ANY($1) OR email LIKE '%@ec.example.test'`, [ids]);
      await db.query(`DELETE FROM audit_events WHERE event_type = 'auth.email_confirmed'`);
    };
    await wipe();

    const app = express();
    app.use(express.json());
    app.use(cookieParser());
    for (const [mount, name] of [['/api/auth', 'auth'], ['/api/email-confirmation', 'emailConfirm'], ['/api/withdrawals', 'withdrawals'],
                                 ['/api/gifts', 'gifts'], ['/api/tables', 'tables'], ['/api/users', 'users']]) {
      app.use(mount, require(path.join(ROOT, 'server/routes', name + '.js')));
    }
    app.get('/confirm-email.html', (_q, res) => res.sendFile(path.join(ROOT, 'portal', 'confirm-email.html')));
    app.get('/__portal.html', (_q, res) => res.type('html').send(portalHarness()));
    app.use(express.static(ROOT, { index: false }));
    /* The fixtures sign up under example.test, which the sign-up form refuses
       by name — nobody can own a mailbox there. Named as reachable here, by
       the one door services/emailReach leaves for a check. */
    require(path.join(ROOT, 'server/services/emailReach')).forChecks({ reachable: ['example.test'] });
    srv = await new Promise(r => { const x = app.listen(0, '127.0.0.1', () => r(x)); });
    const BASE = `http://127.0.0.1:${srv.address().port}`;
    const call = (method, p, token, payload) => new Promise(res => {
      const data = payload === undefined ? null : Buffer.from(JSON.stringify(payload));
      const h = {};
      if (token) h.Authorization = `Bearer ${token}`;
      if (data) { h['Content-Type'] = 'application/json'; h['Content-Length'] = data.length; }
      const q = http.request({ host: '127.0.0.1', port: srv.address().port, path: p, method, headers: h }, x => {
        let s = ''; x.on('data', d => s += d);
        x.on('end', () => { let b = {}; try { b = JSON.parse(s || '{}'); } catch (_) { b = { raw: s }; } res({ status: x.statusCode, body: b, text: s }); });
      });
      q.on('error', e => res({ status: 0, body: { error: e.message } }));
      if (data) q.write(data); q.end();
    });
    const one = async (sql, args) => (await db.query(sql, args)).rows[0];
    const userRow = email => one(`SELECT id, investor_id, email_confirm_pending AS pending, email_confirmed_at AS at, email_confirm_hash AS hash,
                                         email_confirm_expires AS expires, email_confirm_sends AS sends FROM users WHERE email = $1`, [email]);
    const settle = (ms) => new Promise(r => setTimeout(r, ms || 300));
    const waitMail = async (to, n) => { for (let i = 0; i < 80 && confirmMails(to).length < n; i++) await settle(25); return confirmMails(to); };
    const register = (email, extra) => call('POST', '/api/auth/register', null, Object.assign({
      email, password: 'Check-Pass-2026x', firstName: 'New', lastName: 'Client',
      ficaConsent: true, termsAccepted: true, popiaAccepted: true }, extra || {}));
    /* Ready to withdraw in every respect but the one this check is about. */
    const makeReady = id => db.query(
      `UPDATE investors SET wallet_balance = 1000, fica_status = 'approved', kyc_status = 'approved',
              bank_name = 'FNB', bank_account_number = '62001234567', bank_account_status = 'approved' WHERE id = $1`, [id]);
    const wallet = async id => Number((await one('SELECT wallet_balance FROM investors WHERE id = $1', [id])).wallet_balance);
    const later = (email, minutes) => db.query(
      `UPDATE users SET email_confirm_sent_at = email_confirm_sent_at - ($2 || ' minutes')::interval WHERE email = $1`, [email, String(minutes)]);

    /* ═══ 1. Signing up ═════════════════════════════════════════════ */
    section('signing up sends a link to the address, and marks the account until it is used');
    const A = 'thandi@ec.example.test';
    let r = await register(A, { email_confirm_pending: false, emailConfirmPending: false, email_confirmed_at: '2020-01-01' });
    const tokA = r.body.token;
    ok('the account is opened, and the client is signed in as before', r.status === 201 && !!tokA && r.body.user && r.body.user.email === A, `HTTP ${r.status} ${JSON.stringify(r.body).slice(0, 160)}`);
    let u = await userRow(A);
    ok('it is marked "email not yet confirmed" — whatever the request said about that', !!u && u.pending === true && u.at === null && r.body.emailConfirmPending === true, JSON.stringify(u));
    let mails = await waitMail(A, 1);
    await settle();
    u = await userRow(A);
    const t1 = tokenIn(mails[0]);
    ok('a confirmation email goes to that address', mails.length === 1 && /Confirm your email address for SV Capital/.test(mails[0].subject), `${mails.length} sent; ${outbox.map(m => m.subject).join(' | ')}`);
    ok('  carrying a link to the confirmation page', !!t1, (mails[0] || {}).text);
    ok('  in the plain-text part too', !!mails[0] && LINK.test(mails[0].text) && LINK.test(mails[0].html));
    ok('  and saying what to do if you never opened an account', !!mails[0] && /did not open an SV Capital account/i.test(mails[0].html) && /ignore this email/i.test(mails[0].html));
    ok('only the hash of the link is kept', !!u && /^[a-f0-9]{64}$/.test(u.hash || '') && u.hash !== t1 && u.hash === crypto.createHash('sha256').update(String(t1)).digest('hex'), JSON.stringify(u));
    ok('  good for three days', !!u && Math.abs((new Date(u.expires) - Date.now()) / 3600000 - 72) < 0.1, String(u && u.expires));

    r = await call('GET', '/api/email-confirmation', tokA);
    ok('the dashboard is told the address is waiting', r.status === 200 && r.body.pending === true && r.body.email === A, `HTTP ${r.status} ${JSON.stringify(r.body)}`);
    r = await call('GET', '/api/email-confirmation', null);
    ok('  nobody else is', r.status === 401, `HTTP ${r.status}`);

    /* ═══ 2. Until then ═════════════════════════════════════════════ */
    section('an account from before sign-ups were held at the door keeps the first rule: money does not leave it');
    /* A sign-up made now can do nothing at all until its address is confirmed
       — check-signup-hardening holds that. The rule below is the one this
       file was written for, and it still governs every client who signed up
       under it and has not confirmed yet: their account works, and money
       does not leave. So A is made one of them. */
    await db.query(`UPDATE users SET signup_gated = false WHERE email = $1`, [A]);
    await db.query(`UPDATE investors SET status = 'active' WHERE id = $1`, [u.investor_id]);
    require(path.join(ROOT, 'server/services/sessionGuard')).clearCache();
    await makeReady(u.investor_id);
    r = await call('POST', '/api/withdrawals/request', tokA, { amount: 100 });
    ok('a withdrawal is refused, and says why', r.status === 403 && r.body.code === 'email_not_confirmed' && /confirm your email address/i.test(r.body.error || '') && (await wallet(u.investor_id)) === 1000,
       `HTTP ${r.status} ${JSON.stringify(r.body)}`);
    r = await call('POST', '/api/gifts/send', tokA, { recipientEmail: 'friend@ec.example.test', amount: 100 });
    ok('so is a gift', r.status === 403 && r.body.code === 'email_not_confirmed' && (await wallet(u.investor_id)) === 1000, `HTTP ${r.status} ${JSON.stringify(r.body)}`);
    r = await call('GET', '/api/tables/investors', tokA);
    ok('the rest of the account works', r.status === 200 && (r.body.data || []).length === 1, `HTTP ${r.status}`);

    section('and the client cannot simply say it is confirmed');
    r = await call('PATCH', `/api/tables/users/${u.id}`, tokA, { email_confirm_pending: false, email_confirmed_at: new Date().toISOString() });
    const r2 = await call('PUT', `/api/tables/users/${u.id}`, tokA, { email_confirm_pending: false });
    ok('not through the table API', r.status === 403 && r2.status === 403 && (await userRow(A)).pending === true, `${r.status}/${r2.status}`);
    r = await call('GET', `/api/email-confirmation/confirm?token=${t1}`, null);
    ok('not by fetching the confirm address — it answers a button, not a link', r.status === 404 && (await userRow(A)).pending === true, `HTTP ${r.status}`);
    const wrong = [];
    for (const t of [crypto.randomBytes(32).toString('hex'), t1.slice(0, 63), t1.toUpperCase(), '', null, [t1], { token: t1 }, t1 + "' OR 1=1 --"]) {
      const x = await call('POST', '/api/email-confirmation/confirm', null, { token: t });
      if (x.status !== 400) wrong.push(`${JSON.stringify(t).slice(0, 24)} → ${x.status}`);
    }
    ok('and not with a link that is not the one sent', wrong.length === 0 && (await userRow(A)).pending === true, wrong.join(', '));

    /* ═══ 3. The button ═════════════════════════════════════════════ */
    section('pressing the button confirms it, once');
    r = await call('POST', '/api/email-confirmation/confirm', null, { token: t1 });
    u = await userRow(A);
    ok('the address is confirmed', r.status === 200 && r.body.confirmed === true && u.pending === false && !!u.at, `HTTP ${r.status} ${JSON.stringify(r.body)} ${JSON.stringify(u)}`);
    ok('  the answer shows it masked — the page may be open on somebody else\'s screen', r.body.email === 't*****@ec.example.test' && !r.text.includes(A), r.text);
    ok('  the link is spent', u.hash === null && u.expires === null);
    ok('  and it is on the audit log', (await db.query(`SELECT 1 FROM audit_events WHERE event_type = 'auth.email_confirmed' AND user_email = $1`, [A])).rowCount === 1);
    r = await call('POST', '/api/email-confirmation/confirm', null, { token: t1 });
    ok('the same link again does nothing, and says the address may already be confirmed', r.status === 400 && /already been used/i.test(r.body.error || ''), `HTTP ${r.status} ${JSON.stringify(r.body)}`);
    r = await call('GET', '/api/email-confirmation', tokA);
    ok('the dashboard is told it is done', r.status === 200 && r.body.pending === false, JSON.stringify(r.body));
    r = await call('POST', '/api/withdrawals/request', tokA, { amount: 100 });
    ok('and the withdrawal goes through', r.status === 200 && (await wallet(u.investor_id)) === 900, `HTTP ${r.status} ${JSON.stringify(r.body)}`);
    r = await call('POST', '/api/gifts/send', tokA, { recipientEmail: 'friend@ec.example.test', amount: 100 });
    ok('  and the gift', r.status < 300 && (await wallet(u.investor_id)) === 800, `HTTP ${r.status} ${JSON.stringify(r.body).slice(0, 140)}`);

    /* ═══ 4. Asking again ═══════════════════════════════════════════ */
    section('"send it again" replaces the link — one a minute, five a day');
    const B = 'sipho@ec.example.test';
    r = await register(B);
    const tokB = r.body.token;
    mails = await waitMail(B, 1); await settle();
    const b1 = tokenIn(mails[0]);
    r = await call('POST', '/api/email-confirmation/resend', tokB, {});
    await settle();
    ok('asked for again straight away: wait a minute, and nothing more is sent', r.status === 429 && confirmMails(B).length === 1, `HTTP ${r.status} ${JSON.stringify(r.body)}; ${confirmMails(B).length} sent`);
    await later(B, 2);
    r = await call('POST', '/api/email-confirmation/resend', tokB, {});
    mails = await waitMail(B, 2);
    const b2 = tokenIn(mails[1]);
    ok('a minute later it is sent again', r.status === 200 && r.body.sent === true && r.body.to === 's****@ec.example.test' && mails.length === 2 && !!b2 && b2 !== b1,
       `HTTP ${r.status} ${JSON.stringify(r.body)}; ${mails.length} sent`);
    r = await call('POST', '/api/email-confirmation/confirm', null, { token: b1 });
    ok('  the earlier link no longer works', r.status === 400 && (await userRow(B)).pending === true, `HTTP ${r.status}`);
    const sends = [];
    for (let i = 0; i < 5; i++) { await later(B, 2); sends.push((await call('POST', '/api/email-confirmation/resend', tokB, {})).status); }
    await settle();
    ok('five in a day, and then no more until tomorrow', sends.join('/') === '200/200/200/429/429' && (await userRow(B)).sends === 5 && confirmMails(B).length === 5,
       `${sends.join('/')}; ${(await userRow(B)).sends} counted; ${confirmMails(B).length} sent`);
    await later(B, 25 * 60);
    r = await call('POST', '/api/email-confirmation/resend', tokB, {});
    mails = await waitMail(B, 6);
    const b6 = tokenIn(mails[mails.length - 1]);
    ok('the next day the count starts again', r.status === 200 && (await userRow(B)).sends === 1 && mails.length === 6, `HTTP ${r.status}; sends ${(await userRow(B)).sends}`);
    r = await call('POST', '/api/email-confirmation/resend', null, {});
    ok('nobody asks for a link without being signed in', r.status === 401, `HTTP ${r.status}`);
    r = await call('POST', '/api/email-confirmation/resend', tokA, {});
    await settle();
    ok('an address already confirmed is told so, and sent nothing', r.status === 200 && r.body.sent === false && r.body.pending === false && confirmMails(A).length === 1, `HTTP ${r.status} ${JSON.stringify(r.body)}`);

    section('a link more than three days old has expired');
    await db.query(`UPDATE users SET email_confirm_expires = NOW() - INTERVAL '1 minute' WHERE email = $1`, [B]);
    r = await call('POST', '/api/email-confirmation/confirm', null, { token: b6 });
    ok('it is refused, and says to ask for a new one', r.status === 410 && /expired/i.test(r.body.error || '') && (await userRow(B)).pending === true, `HTTP ${r.status} ${JSON.stringify(r.body)}`);

    /* ═══ 5. The other road ═════════════════════════════════════════ */
    section('a password reset is the same proof by another road');
    outbox.length = 0;
    r = await call('POST', '/api/auth/forgot-password', null, { email: B });
    let reset = null;
    for (let i = 0; i < 80 && !reset; i++) { await settle(25); reset = outbox.find(m => m.to === B && /reset-password\.html\?token=/.test(m.html + m.text)); }
    const resetTok = reset ? ((reset.html + ' ' + reset.text).match(/reset-password\.html\?token=([A-Za-z0-9._\-]+)/) || [])[1] : null;
    ok('the reset link is sent to the address', r.status === 200 && !!resetTok, `HTTP ${r.status}; ${outbox.map(m => m.subject).join(' | ')}`);
    ok('  asking for it confirms nothing', (await userRow(B)).pending === true);
    r = await call('POST', '/api/auth/reset-password', null, { token: resetTok, password: 'Another-Pass-2026y' });
    u = await userRow(B);
    ok('completing it confirms the address', r.status === 200 && u.pending === false && !!u.at && u.hash === null, `HTTP ${r.status} ${JSON.stringify(r.body)} ${JSON.stringify(u)}`);

    /* ═══ 6. Who is never asked ═════════════════════════════════════ */
    section('nobody who already had an account is asked, nor anybody staff added');
    await db.query(`INSERT INTO investors (id, first_name, last_name, email, status, wallet_balance) VALUES ('EC-OLD','Old','Client','old@ec.example.test','active',0)`);
    const { rows: [old] } = await db.query(
      `INSERT INTO users (email, password_hash, role, first_name, last_name, is_active, investor_id)
       VALUES ('old@ec.example.test','x','investor','Old','Client',true,'EC-OLD') RETURNING id, email_confirm_pending AS pending`);
    await makeReady('EC-OLD');
    const sign = pl => jwt.sign(pl, process.env.JWT_SECRET, { expiresIn: '1h' });
    const tokOld = sign({ id: old.id, role: 'investor', email: 'old@ec.example.test', investorId: 'EC-OLD' });
    r = await call('GET', '/api/email-confirmation', tokOld);
    ok('an account written without the flag is not pending — that is every account that existed', old.pending === false && r.status === 200 && r.body.pending === false, `${old.pending} ${JSON.stringify(r.body)}`);
    r = await call('POST', '/api/withdrawals/request', tokOld, { amount: 100 });
    ok('  and withdraws as it always did', r.status === 200 && (await wallet('EC-OLD')) === 900, `HTTP ${r.status} ${JSON.stringify(r.body)}`);
    const tokAdmin = sign({ id: 'ec-admin', role: 'admin', email: 'admin@ec.example.test' });
    r = await call('POST', '/api/users', tokAdmin, { email: 'made-by-staff@ec.example.test', password: 'Staff-Made-2026z', role: 'investor', firstName: 'Made', lastName: 'ByStaff' });
    const made = await userRow('made-by-staff@ec.example.test');
    ok('an account a member of staff creates is not asked either', r.status < 300 && !!made && made.pending === false, `HTTP ${r.status} ${JSON.stringify(r.body).slice(0, 120)} ${JSON.stringify(made)}`);
    r = await call('GET', '/api/email-confirmation', tokAdmin);
    ok('a staff session has nothing to confirm', r.status === 200 && r.body.pending === false, `HTTP ${r.status} ${JSON.stringify(r.body)}`);
    const C = 'naledi@ec.example.test';
    r = await register(C);
    await waitMail(C, 1); await settle();
    r = await call('GET', '/api/tables/users?limit=500', tokAdmin);
    const seen = (r.body.data || []).find(x => x.email === C) || {};
    ok('the console sees who is waiting, and never the hash of a link', r.status === 200 && seen.email_confirm_pending === true && !('email_confirm_hash' in seen) && !/"email_confirm_hash"/.test(r.text),
       `HTTP ${r.status} ${JSON.stringify(seen).slice(0, 200)}`);

    /* ═══ 7. The page, and the banner ═══════════════════════════════ */
    section('opening the link confirms nothing; the button does');
    const INDEX = read('server/index.js');
    ok('the page is routed before the catch-all, with its token left on it',
       /app\.get\('\/confirm-email', confirmHandler\);\s*app\.get\('\/confirm-email\.html', confirmHandler\);/.test(INDEX)
       && INDEX.indexOf("app.get('/confirm-email.html'") < INDEX.indexOf("app.get('/register'") && /portal', 'confirm-email\.html'/.test(INDEX));
    ok('the routes are mounted outside /api/auth, away from the sign-in limiter', /app\.use\('\/api\/email-confirmation', require\('\.\/routes\/emailConfirm'\)\);/.test(INDEX));
    const PAGE = read('portal/confirm-email.html');
    ok('the page is kept out of search engines and sends no referrer', /name="robots" content="noindex, nofollow"/.test(PAGE) && /name="referrer" content="no-referrer"/.test(PAGE));
    ok('it loads nothing from anywhere that could read the address bar', !/<script[^>]+src=/.test(PAGE), 'a third-party script on this page would be handed the token');

    if (!CHROME) {
      ok('a headless browser is available to open the page', false, 'none found — nothing the client sees has been checked');
      throw new Error('no browser');
    }
    const { chromium } = require('playwright');
    browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
    const tokC = tokenIn(confirmMails(C).pop());
    const openPage = async (url, width = 390) => {
      const page = await browser.newPage({ viewport: { width, height: 800 } });
      const errors = [], posts = [];
      page.on('pageerror', e => errors.push(String(e.message)));
      page.on('request', q => { if (q.method() === 'POST') posts.push(q.url()); });
      await page.route('**/*', route => route.request().url().startsWith(BASE) ? route.continue()
        : route.fulfill({ status: 200, contentType: 'text/css', body: '' }));
      await page.goto(url, { waitUntil: 'load' });
      return { page, errors, posts };
    };
    const state = page => page.evaluate(() => ({
      on: [...document.querySelectorAll('.state.on')].map(e => e.id).join(','),
      text: document.querySelector('.state.on') ? document.querySelector('.state.on').innerText.replace(/\s+/g, ' ').trim() : '',
      search: location.search, spill: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    }));
    {
      const { page, errors, posts } = await openPage(`${BASE}/confirm-email.html?token=${tokC}`);
      await settle(600);
      let s = await state(page);
      ok('the page asks, with one button', s.on === 'askState' && /Confirm your email address/.test(s.text) && (await page.locator('#confirmBtn').count()) === 1, JSON.stringify(s));
      ok('  it has sent nothing, and the address is still unconfirmed — a mail scanner that opens the link changes nothing', posts.length === 0 && (await userRow(C)).pending === true,
         `${posts.length} posts; pending ${(await userRow(C)).pending}`);
      ok('  it tells somebody who never opened an account not to press it', /did not open an SV Capital account/i.test(s.text) && /do not press/i.test(s.text), s.text);
      ok('  the link is taken out of the address bar', s.search === '', s.search);
      ok('  and it fits a phone', s.spill <= 0, String(s.spill));
      await page.click('#confirmBtn');
      await page.waitForSelector('#doneState.on', { timeout: 10000 }).catch(() => {});
      s = await state(page);
      ok('pressing the button confirms it', s.on === 'doneState' && (await userRow(C)).pending === false && posts.length === 1, `${JSON.stringify(s)}; pending ${(await userRow(C)).pending}`);
      ok('  and says so, with the address masked', /n\*+@ec\.example\.test is confirmed/.test(s.text) && !s.text.includes(C), s.text);
      ok('  nothing on the page broke', errors.length === 0, errors.join(' | '));
      await page.close();
    }
    {
      const { page, errors } = await openPage(`${BASE}/confirm-email.html?token=${tokC}`);
      await page.click('#confirmBtn');
      await page.waitForSelector('#failState.on', { timeout: 10000 }).catch(() => {});
      let s = await state(page);
      ok('a link that has been used says so, and offers the way to a new one', s.on === 'failState' && /already been used/i.test(s.text) && /Send it again/i.test(s.text), JSON.stringify(s));
      await page.close();
      const bad = await openPage(`${BASE}/confirm-email.html?token=not-a-token`);
      s = await state(bad.page);
      ok('a link that is not whole shows that at once, with no button to press', s.on === 'failState' && bad.posts.length === 0 && errors.length === 0 && bad.errors.length === 0, JSON.stringify(s));
      await bad.page.close();
    }

    section('the dashboard says so until it is done');
    const CORE = read('js/portal-core.js');
    ok('the dashboard draws the banner when it draws the rest', /\/\/ ── Email address not yet confirmed ─+\s*svcEmailConfirmBanner\(\);/.test(CORE));
    const D = 'zodwa@ec.example.test';
    r = await register(D);
    const tokD = r.body.token;
    await waitMail(D, 1); await settle();
    const openPortal = async (token) => {
      const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
      const errors = [];
      page.on('pageerror', e => errors.push(String(e.message)));
      await page.addInitScript(t => { try { localStorage.setItem('svc_token', t); localStorage.setItem('svc_user', JSON.stringify({ role: 'investor' })); } catch (_) {} }, token);
      await page.route('**/*', route => route.request().url().startsWith(BASE) ? route.continue()
        : route.fulfill({ status: 200, contentType: /\.js(\?|$)/.test(route.request().url()) ? 'application/javascript' : 'text/css', body: '' }));
      await page.goto(`${BASE}/__portal.html`, { waitUntil: 'load' });
      await page.waitForFunction(() => typeof svcEmailConfirmBanner === 'function', { timeout: 15000 }).catch(() => {});
      return { page, errors };
    };
    const banner = page => page.evaluate(() => {
      const b = document.getElementById('emailConfirmBanner');
      return { there: !!b, text: b ? b.innerText.replace(/\s+/g, ' ').trim() : '', toasts: window.__toasts.slice(),
               afterWelcome: !!b && b.previousElementSibling && b.previousElementSibling.id === 'welcomeBanner',
               imgs: b ? b.querySelectorAll('img').length : 0 };
    });
    {
      /* An address is text. Sign-up refuses markup in one now, but the
         banner prints whatever the row holds, and rows are older than rules. */
      await db.query(`UPDATE users SET email = $2 WHERE email = $1`, [D, '<img src=x onerror=window.__xss=1>@ec.example.test']);
      const x = await openPortal(tokD);
      await x.page.evaluate(() => svcEmailConfirmBanner());
      await x.page.waitForSelector('#emailConfirmBanner', { timeout: 10000 }).catch(() => {});
      const shown = await x.page.evaluate(() => ({ ran: window.__xss === 1, imgs: document.querySelectorAll('#emailConfirmBanner img').length,
                                                   text: (document.getElementById('emailConfirmBanner') || {}).innerText || '' }));
      ok('an address that is markup is printed as text, not run', !shown.ran && shown.imgs === 0 && shown.text.includes('<img src=x'), JSON.stringify(shown));
      await x.page.close();
      await db.query(`UPDATE users SET email = $1 WHERE email LIKE '<img%'`, [D]);
    }
    {
      const { page, errors } = await openPortal(tokD);
      await page.evaluate(() => svcEmailConfirmBanner());
      await page.waitForSelector('#emailConfirmBanner', { timeout: 10000 }).catch(() => {});
      let b = await banner(page);
      ok('a new client sees "Confirm your email address", with the address it went to', b.there && /Confirm your email address/.test(b.text) && b.text.includes(D) && b.afterWelcome, JSON.stringify(b));
      ok('  and that withdrawals and gifts wait for it', /withdrawals and gifts unlock/i.test(b.text), b.text);
      await later(D, 2);
      await page.click('#emailConfirmResend');
      await page.waitForFunction(() => window.__toasts.length > 0, { timeout: 10000 }).catch(() => {});
      b = await banner(page);
      await waitMail(D, 2);
      ok('"Send it again" sends it, and says where to', /Sent to z\*+@ec\.example\.test/.test((b.toasts[0] || {}).msg || '') && confirmMails(D).length === 2, `${JSON.stringify(b.toasts)}; ${confirmMails(D).length} sent`);
      await page.click('#emailConfirmResend');
      await page.waitForFunction(() => window.__toasts.length > 1, { timeout: 10000 }).catch(() => {});
      b = await banner(page);
      ok('  pressed again at once, it says to give it a minute', (b.toasts[1] || {}).kind === 'error' && /minute/i.test((b.toasts[1] || {}).msg || ''), JSON.stringify(b.toasts));
      /* Confirmed elsewhere — on the phone, say — while this tab is open. */
      await call('POST', '/api/email-confirmation/confirm', null, { token: tokenIn(confirmMails(D).pop()) });
      await page.click('#emailConfirmResend');
      await page.waitForFunction(() => !document.getElementById('emailConfirmBanner'), { timeout: 10000 }).catch(() => {});
      b = await banner(page);
      ok('once it has been confirmed elsewhere, the button says so and the banner goes', !b.there && /already confirmed/i.test((b.toasts[2] || {}).msg || ''), JSON.stringify(b));
      ok('  nothing on the page broke', errors.length === 0, errors.join(' | '));
      await page.close();
    }
    {
      const { page, errors } = await openPortal(tokOld);
      await page.evaluate(() => svcEmailConfirmBanner());
      await settle(800);
      const b = await banner(page);
      ok('a client who already had an account sees no banner at all', !b.there && errors.length === 0, JSON.stringify(b));
      await page.close();
    }

    await wipe();
    loud();
  } catch (err) {
    Object.assign(console, quiet);
    if (err.message !== 'no browser') { fail++; console.log(`  ✗ the check itself failed: ${err.stack || err.message}`); }
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (srv) await new Promise(r => srv.close(r));
    await db.end().catch(() => {});
  }
  console.log(`\n  ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();

/* The dashboard's own script, with the little of the page the banner needs.
   _esc lives in the per-surface portal.js, so the shipped one is lifted out
   of it rather than a stand-in written here. */
function portalHarness() {
  const esc = require(path.join(ROOT, 'scripts/lib/lift-esc.cjs')).asPageRuns(read('portal/js/portal.js'));
  if (!esc) throw new Error('portal/js/portal.js no longer defines _esc as a const statement');
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="/portal/css/portal-premium.css">
</head><body>
<div class="welcome-banner" id="welcomeBanner">Welcome</div>
<script>window.__toasts = [];<\/script>
<script src="/js/api.js"><\/script>
<script>
  /* The portal's own Toast, listened to: what it is asked to say is recorded
     and it still says it. */
  for (const kind of ['success', 'error', 'info']) {
    const real = Toast[kind] && Toast[kind].bind(Toast);
    Toast[kind] = (m, ...rest) => { window.__toasts.push({ kind, msg: String(m) }); try { return real && real(m, ...rest); } catch (_) {} };
  }
<\/script>
<script>${esc}<\/script>
<script src="/js/portal-core.js"><\/script>
</body></html>`;
}
