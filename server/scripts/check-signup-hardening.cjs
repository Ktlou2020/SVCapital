/* ═══════════════════════════════════════════════════════════════════════
 * A sign-up is not an account until its address is confirmed — and a client
 * who is suspended is suspended.
 *
 * WHAT HAPPENED. On 30 December 2026 one source opened three accounts on
 * production in an hour, each under an address at example.com, and used the
 * sessions they came with for four and a half hours to try every staff route
 * on the platform. Everything was refused. But the session that let them ask
 * was handed over for an address no person can hold, three client records
 * were left in the list for staff to puzzle over, and the only way to "deal
 * with" them was a status called Suspended that changed a word and left the
 * login on.
 *
 * WHAT THIS HOLDS, by driving the real routes against a real database:
 *
 *  - AN ADDRESS THAT CANNOT RECEIVE MAIL NEVER BECOMES A ROW. Reserved
 *    domains, throwaway inboxes, domains with no mail server. A DNS that
 *    cannot be asked refuses nobody.
 *  - AN UNCONFIRMED SIGN-UP CAN FINISH SIGNING UP AND NOTHING ELSE. Five
 *    requests, listed; everything else is 401 — never 403, which would be
 *    counted as an attack by a client who merely opened the portal early.
 *  - IT DOES NOT SIGN IN, is not in the client list, and its documents are
 *    not in the FICA queue. Confirming lifts all of it, in the same session.
 *  - THE WELCOME, THE REFERRER'S POINTS AND THE STAFF NOTICE follow the
 *    confirmation, once — not the form.
 *  - ONE CONNECTION HOLDS THREE WAITING, not three a day.
 *  - NEVER CONFIRMED, IT IS REMOVED after three days, whole — unless money
 *    moved or a person suspended it.
 *  - WHOEVER HAD AN ACCOUNT BEFORE THIS is not touched by any of it.
 *  - SUSPEND switches the record, the login and every session together, by
 *    admin or director with a reason; REINSTATE puts back exactly that.
 *
 * Requires DATABASE_URL (run-checks gives each check its own cloned database).
 *
 * Run: node server/scripts/check-signup-hardening.cjs
 * ═══════════════════════════════════════════════════════════════════════ */
'use strict';

const path = require('path');
const fs   = require('fs');
const http = require('http');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..', '..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');
const code = f => read(f).replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/^\s*\/\/.*$/gm, ' ');

let pass = 0, fail = 0;
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}${detail ? `\n      ${detail}` : ''}`); }
};

/* ─── What needs no database ───────────────────────────────────────────── */
const REACH = require(path.join(ROOT, 'server/services/emailReach'));
const GATE  = require(path.join(ROOT, 'server/services/signupGate'));
const EC    = require(path.join(ROOT, 'server/services/emailConfirm'));

/* A resolver that never touches the network. What each made-up domain
   "is" is in its name. */
const dnsError = c => Object.assign(new Error(c), { code: c });
const stubResolver = {
  mx: async d => {
    if (/^nomx\./.test(d))    throw dnsError('ENODATA');
    if (/^nothing\./.test(d)) throw dnsError('ENOTFOUND');
    if (/^nullmx\./.test(d))  return [{ exchange: '', priority: 0 }];
    if (/^down\./.test(d))    throw dnsError('ESERVFAIL');
    if (/^slow\./.test(d))    throw dnsError('ETIMEOUT');
    if (/^broken\./.test(d))  throw new Error('resolver fell over');
    return [{ exchange: 'mx.' + d, priority: 10 }];
  },
  host: async d => {
    /* A domain that publishes the null exchanger usually has a website:
       the address is there, and it is the record that says "no mail". */
    if (/^(nomx|nullmx)\./.test(d)) return ['192.0.2.10'];
    if (/^nothing\./.test(d)) throw dnsError('ENOTFOUND');
    return [];
  },
};

(async () => {
  console.log('\nan address that cannot receive mail is refused by its name');
  REACH.forChecks({ resolver: stubResolver });
  const verdict = async e => { const v = await REACH.check(e); return v.ok ? 'ok' : v.reason; };
  const warn = console.warn; console.warn = () => {};
  ok('a domain reserved for examples — where the three accounts of 30 December came from',
     (await verdict('i55.probe@example.com')) === 'reserved' && (await verdict('x@mail.example.org')) === 'reserved'
     && (await verdict('x@example.net')) === 'reserved');
  ok('anything under .test, .invalid, .example, .localhost or .local',
     (await Promise.all(['a@b.test', 'a@b.invalid', 'a@b.example', 'a@b.localhost', 'a@printer.local'].map(verdict))).every(v => v === 'reserved'));
  ok('a name with no domain to speak of', (await verdict('a@localhost')) === 'reserved' && (await verdict('nobody')) === 'reserved' && (await verdict('')) === 'reserved');
  ok('a throwaway inbox, and a subdomain of one',
     (await verdict('a@mailinator.com')) === 'throwaway' && (await verdict('a@in.yopmail.com')) === 'throwaway' && (await verdict('A@GuerrillaMail.com')) === 'throwaway');
  ok('  and says to use a permanent address, not that it "cannot receive mail"',
     (await REACH.check('a@mailinator.com')).error === REACH.NOT_PERMANENT && (await REACH.check('a@example.com')).error === REACH.UNREACHABLE);
  ok('a lookalike is not caught by a suffix match', (await verdict('a@notmailinator.com')) === 'ok' && (await verdict('a@example.com.sv-clients.co.za')) === 'ok');

  console.log('\nand by asking whether its domain takes mail');
  ok('a domain with a mail server is accepted', (await verdict('a@sv-clients.co.za')) === 'ok' && (await REACH.check('a@sv-clients.co.za')).looked === true);
  ok('one with no mail record but an address of its own is accepted — mail goes to the address', (await verdict('a@nomx.co.za')) === 'ok');
  ok('one that does not exist is refused', (await verdict('a@nothing.co.za')) === 'no_mail');
  ok('one that says in so many words it takes no mail is refused', (await verdict('a@nullmx.co.za')) === 'no_mail');
  ok('A LOOKUP THAT FAILS REFUSES NOBODY — a server error', (await verdict('a@down.co.za')) === 'ok' && (await REACH.check('a@down.co.za')).looked === false);
  ok('  a timeout', (await verdict('a@slow.co.za')) === 'ok');
  ok('  a resolver that throws something unrecognised', (await verdict('a@broken.co.za')) === 'ok');
  console.warn = warn;

  console.log('\nthe door left for the checks is only a door for the checks');
  {
    const callers = [];
    const walk = dir => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (e.name === 'node_modules' || e.name === 'scripts') continue;
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.(c?js)$/.test(e.name) && /forChecks\s*\(/.test(code(path.relative(ROOT, p)))) callers.push(path.relative(ROOT, p));
      }
    };
    walk(path.join(ROOT, 'server'));
    ok('nothing the server runs calls it, other than the file that defines it',
       callers.length === 1 && callers[0] === path.join('server', 'services', 'emailReach.js'), callers.join(', '));
    ok('and no request can reach it: it reads no header, query or body', !/req\.|process\.env/.test(code('server/services/emailReach.js')));
  }

  console.log('\nwhat an unconfirmed sign-up may do is a short list');
  {
    const req = (method, url) => ({ method, originalUrl: url });
    const may = [['GET', '/api/email-confirmation'], ['POST', '/api/email-confirmation/resend'], ['POST', '/api/tables/kyc_documents'],
                 ['POST', '/api/tables/support_tickets'], ['POST', '/api/gifts/claim/abc123']];
    ok('five requests: is it confirmed, send it again, a document, the ticket, a gift', GATE.ALLOWED.length === 5 && may.every(([m, u]) => GATE.allows(req(m, u))),
       may.filter(([m, u]) => !GATE.allows(req(m, u))).map(x => x.join(' ')).join(', '));
    ok('  with a query string, a trailing slash or capitals, still those',
       GATE.allows(req('POST', '/api/tables/kyc_documents?x=1')) && GATE.allows(req('post', '/API/Tables/kyc_documents/')));
    const mayNot = [['GET', '/api/tables/kyc_documents'], ['PATCH', '/api/tables/kyc_documents'], ['POST', '/api/tables/kyc_documents/123'],
                    ['POST', '/api/tables/kyc_documents/../investors'], ['POST', '/api/tables/investments'], ['GET', '/api/tables/investors'],
                    ['POST', '/api/email-confirmation/confirm/x'], ['POST', '/api/gifts/send'], ['POST', '/api/gifts/claim/a/b'],
                    ['GET', '/api/gifts/claim/abc'], ['POST', '/api/gifts/claim/'], ['GET', '/api/auth/me'], ['POST', '/api/withdrawals/request'],
                    ['GET', '/api/admin/signups/unconfirmed'], ['POST', '/api/tables/users?next=/api/tables/kyc_documents'], ['POST', '/x/api/tables/kyc_documents']];
    ok('  and nothing near them', mayNot.every(([m, u]) => !GATE.allows(req(m, u))), mayNot.filter(([m, u]) => GATE.allows(req(m, u))).map(x => x.join(' ')).join(', '));
    ok('the refusal is a 401 with its own code, and never a 403',
       /status\(401\)\.json\(\{ error: signupGate\.MESSAGE, code: signupGate\.CODE \}\)/.test(code('server/middleware/auth.js')) && GATE.CODE === 'email_unconfirmed');
    ok('a sign-up is removed when its link dies, and not before', GATE.REMOVE_AFTER_HOURS === EC.TTL_HOURS && GATE.REMOVE_AFTER_HOURS === 72);
    ok('one connection holds three waiting, counted over a day', GATE.MAX_WAITING_PER_CONNECTION === 3 && GATE.WAITING_WINDOW_HOURS === 24);
  }

  console.log('\nthe sign-up page says what is left to do, and stays');
  {
    const PAGE = read('signup.html');
    const after = PAGE.slice(PAGE.indexOf('const regData = await Auth.register('), PAGE.indexOf('function launchConfetti'));
    ok('it no longer forwards into the portal, which would turn the new client out', !/location\.href\s*=[^;]*portal/.test(after.replace(/\/\*[\s\S]*?\*\//g, ' ')), 'the four-second forward is back');
    ok('it shows the address the link went to, as the server masked it', /regData\.emailSentTo/.test(after) && !/\$\{email\}/.test(after));
    ok('it offers to send the link again', /id="resendConfirmBtn"/.test(PAGE) && /API\._fetch\('POST', 'email-confirmation\/resend'\)/.test(after));
    ok('and its heading is the thing to do, not "Account Created!"', /One step left: confirm your email/.test(PAGE) && !/Account Created!/.test(PAGE));
    ok('the cleanup is scheduled, and watched like every other job',
       /startSignupPurgeCron\(\)/.test(code('server/index.js')) && /require\('\.\/_watched'\)/.test(read('server/jobs/signupPurgeCron.js')) && !/require\('node-cron'\)/.test(read('server/jobs/signupPurgeCron.js')));
    ok('a mailing to "all clients" leaves unconfirmed sign-ups out', (read('server/routes/broadcast.js').match(/NOT IN \('archived', 'unconfirmed'\)/g) || []).length >= 4 && !/<> 'archived'/.test(code('server/routes/broadcast.js')));
    ok('a standing instruction does not invest for a suspended client', /recurring_enabled = true[\s\S]{0,400}COALESCE\(i\.status, ''\) <> 'suspended'/.test(code('server/jobs/recurringCron.js')));
    const ALERTS = require(path.join(ROOT, 'server/services/attackAlerts'));
    const kinds = ALERTS.KINDS || {};
    ok('a made-up address is counted for the morning summary, not emailed at once', !ALERTS.KINDS
       ? /signup_fake:\s*\{ weight: 2,\s*serious: false, now: false/.test(read('server/services/attackAlerts.js'))
       : !!kinds.signup_fake && kinds.signup_fake.now === false && kinds.signup_fake.serious === false);
  }

  if (!process.env.DATABASE_URL) {
    console.log('\n  SKIP  DATABASE_URL not set — the routes need a scratch Postgres');
    console.log(`\n  ${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
  }

  /* ─── The routes ─────────────────────────────────────────────────────── */
  process.env.JWT_SECRET     = process.env.JWT_SECRET || 'check-only-not-a-real-secret';
  process.env.RESEND_API_KEY = 'check-only-not-a-real-key';
  process.env.BASE_URL       = 'https://platform.example.test';
  delete process.env.SESSION_BINDING;

  /* outbox is emptied between sections so each can count its own; SENT is
     everything, for finding the link that is live now. */
  const outbox = [], SENT = [];
  global.fetch = async (url, opts) => {
    if (/api\.resend\.com/.test(String(url))) {
      try {
        const m = JSON.parse(opts.body);
        const mail = { to: [].concat(m.to)[0], subject: m.subject, html: m.html || '', text: m.text || '' };
        outbox.push(mail); SENT.push(mail);
      } catch (_) {}
      return { ok: true, status: 200, json: async () => ({ id: 're_check_' + outbox.length }), text: async () => '' };
    }
    return { ok: true, status: 200, json: async () => ({}), text: async () => '' };
  };
  const LINK = /https:\/\/platform\.example\.test\/confirm-email\.html\?token=([a-f0-9]{64})/;
  const mailsTo = (to, re) => outbox.filter(m => m.to === to && re.test(m.subject));
  const confirmMails = to => mailsTo(to, /Confirm your email address/i);
  const welcomeMails = to => mailsTo(to, /^Welcome to SV Capital/i);
  const staffNotices = () => outbox.filter(m => /New KYC document submitted/i.test(m.subject));
  const tokenIn = m => ((m && (m.html.match(LINK) || m.text.match(LINK))) || [])[1] || null;

  const db = require(path.join(ROOT, 'server/db/pool'));
  let srv;
  const quiet = { log: console.log, warn: console.warn, error: console.error };
  const hush = () => { console.log = (...a) => { if (/^\s*(✓|✗)|passed|^\n/.test(String(a[0]))) quiet.log(...a); }; console.warn = () => {}; console.error = () => {}; };
  const loud = () => Object.assign(console, quiet);
  const section = t => { loud(); console.log('\n' + t); hush(); };
  try {
    const jwt     = require(path.join(ROOT, 'server/node_modules/jsonwebtoken'));
    const express = require(path.join(ROOT, 'server/node_modules/express'));
    const cookieParser = require(path.join(ROOT, 'server/node_modules/cookie-parser'));
    const GUARD = require(path.join(ROOT, 'server/services/sessionGuard'));
    const PURGE = require(path.join(ROOT, 'server/services/signupPurge'));
    const { REFERRAL_XP } = require(path.join(ROOT, 'server/routes/quests'));
    hush();

    /* example.test for the fixtures; every other made-up domain goes to the
       stub resolver above. */
    REACH.forChecks({ resolver: stubResolver, reachable: ['sh.example.test'] });

    const flags = [];           // what each response told services/attackAlerts
    const app = express();
    app.set('trust proxy', 1);  // as server/index.js: the connection is the forwarded one
    app.use(express.json({ limit: '2mb' }));
    app.use(cookieParser());
    app.use((req, res, next) => {
      res.on('finish', () => flags.push({ path: req.originalUrl.split('?')[0], status: res.statusCode,
                                          kind: res.locals.attackKind || null, staffOnly: !!res.locals.staffOnly }));
      next();
    });
    for (const [mount, name] of [['/api/auth', 'auth'], ['/api/email-confirmation', 'emailConfirm'], ['/api/withdrawals', 'withdrawals'],
                                 ['/api/gifts', 'gifts'], ['/api/payments', 'payments'], ['/api/tables', 'tables'],
                                 ['/api/admin', 'clientAccess'], ['/api/quests', 'quests'], ['/api/referrals', 'referrals']]) {
      app.use(mount, require(path.join(ROOT, 'server/routes', name + '.js')));
    }
    srv = await new Promise(r => { const x = app.listen(0, '127.0.0.1', () => r(x)); });

    /* `from` is the connection: one address per person, as a proxy reports it. */
    const call = (method, p, token, payload, { from = '198.51.100.1', cookie } = {}) => new Promise(res => {
      const data = payload === undefined ? null : Buffer.from(JSON.stringify(payload));
      const h = { 'X-Forwarded-For': from };
      if (token) h.Authorization = `Bearer ${token}`;
      if (cookie) h.Cookie = cookie;
      if (data) { h['Content-Type'] = 'application/json'; h['Content-Length'] = data.length; }
      const q = http.request({ host: '127.0.0.1', port: srv.address().port, path: p, method, headers: h }, x => {
        let s = ''; x.on('data', d => s += d);
        x.on('end', () => {
          let b = {}; try { b = JSON.parse(s || '{}'); } catch (_) { b = { raw: s }; }
          const set = [].concat(x.headers['set-cookie'] || []);
          const refresh = (set.map(c => (c.match(/^svc_refresh=([^;]+)/) || [])[1]).filter(Boolean)[0]) || null;
          res({ status: x.statusCode, body: b, text: s, refresh });
        });
      });
      q.on('error', e => res({ status: 0, body: { error: e.message } }));
      if (data) q.write(data); q.end();
    });
    const one = async (sql, args) => (await db.query(sql, args)).rows[0];
    const userRow = email => one(
      `SELECT u.id, u.investor_id, u.email_confirm_pending AS pending, u.signup_gated AS gated, u.signup_ip AS ip, u.is_active AS active,
              i.status, i.xp_points AS xp
         FROM users u LEFT JOIN investors i ON i.id = u.investor_id WHERE u.email = $1`, [email]);
    const settle = ms => new Promise(r => setTimeout(r, ms || 300));
    const waitFor = async (fn, n) => { for (let i = 0; i < 80 && fn().length < n; i++) await settle(25); return fn(); };
    const PASSWORD = 'Check-Pass-2026x';
    let seq = 0;
    const register = (email, { from, extra } = {}) => call('POST', '/api/auth/register', null, Object.assign({
      email, password: PASSWORD, firstName: 'Signup', lastName: 'Number' + (++seq),
      ficaConsent: true, termsAccepted: true, popiaAccepted: true }, extra || {}), { from: from || '198.51.100.1' });
    const login = (email, { from, password } = {}) => call('POST', '/api/auth/login', null, { email, password: password || PASSWORD }, { from: from || '203.0.113.200' });
    /* The link that works now: of everything sent to the address, the one
       whose hash the account holds. */
    const liveLink = async email => {
      for (let i = 0; i < 80; i++) {
        const { h } = await one(`SELECT email_confirm_hash AS h FROM users WHERE email = $1`, [email]);
        const t = SENT.filter(m => m.to === email).map(tokenIn).filter(Boolean)
          .find(x => crypto.createHash('sha256').update(x).digest('hex') === h);
        if (t) return t;
        await settle(25);
      }
      return null;
    };
    const confirmLink = async email => call('POST', '/api/email-confirmation/confirm', null, { token: await liveLink(email) });
    const backdate = (email, hours) => db.query(
      `UPDATE users SET created_at = created_at - ($2 || ' hours')::interval WHERE email = $1`, [email, String(hours)]);
    const sign = payload => jwt.sign(payload, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' });
    const tokAdmin    = sign({ id: 'sh-admin',    role: 'admin',        email: 'admin@sh.example.test' });
    const tokDirector = sign({ id: 'sh-director', role: 'director',     email: 'director@sh.example.test' });
    const tokManager  = sign({ id: 'sh-manager',  role: 'fund_manager', email: 'manager@sh.example.test' });
    const tokReferrer = sign({ id: 'sh-referrer', role: 'investor', investorId: 'SH-REF', email: 'referrer@sh.example.test' });
    const referred = async () => ({
      listed: ((await call('GET', '/api/referrals/my', tokReferrer)).body.referrals || []).length,
      counted: (await call('GET', '/api/quests/my', tokReferrer)).body.referralCount,
      staff: ((await call('GET', '/api/referrals/admin', tokAdmin)).body.referrals || []).length,
    });
    const PDF = 'data:application/pdf;base64,' + Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n').toString('base64');
    const countUsers = async () => (await one(`SELECT COUNT(*)::int AS n FROM users`)).n;
    const countInvestors = async () => (await one(`SELECT COUNT(*)::int AS n FROM investors`)).n;

    /* Somebody who referred the first sign-up. */
    await db.query(`INSERT INTO investors (id, first_name, last_name, email, status, wallet_balance, referral_code, xp_points)
                    VALUES ('SH-REF', 'Refer', 'Rer', 'referrer@sh.example.test', 'active', 0, 'SHREF1', 40)`);
    const referrerXp = async () => (await one(`SELECT xp_points FROM investors WHERE id = 'SH-REF'`)).xp_points;

    /* ═══ 1. Who is turned away at the form ══════════════════════════ */
    section('an address that cannot receive mail does not become an account');
    const usersBefore = await countUsers(), investorsBefore = await countInvestors();
    let r = await register('i55.probe.a@example.com', { from: '198.51.100.9' });
    ok('the address the probe used is refused', r.status === 400 && r.body.code === 'email_unreachable' && r.body.error === REACH.UNREACHABLE, `HTTP ${r.status} ${JSON.stringify(r.body)}`);
    ok('  and counted as an attempt — nobody is at example.com by accident', flags.some(f => f.path === '/api/auth/register' && f.kind === 'signup_fake'), JSON.stringify(flags.slice(-1)));
    flags.length = 0;
    r = await register('someone@mailinator.com', { from: '198.51.100.9' });
    ok('a throwaway inbox is refused', r.status === 400 && r.body.code === 'email_unreachable' && r.body.error === REACH.NOT_PERMANENT, `HTTP ${r.status} ${JSON.stringify(r.body)}`);
    r = await register('someone@nothing.co.za', { from: '198.51.100.9' });
    ok('so is a mistyped domain that does not exist', r.status === 400 && r.body.code === 'email_unreachable', `HTTP ${r.status} ${JSON.stringify(r.body)}`);
    ok('  neither of those is counted as an attempt: people mistype, and people use throwaway inboxes', !flags.some(f => f.kind), JSON.stringify(flags));
    ok('NOTHING WAS WRITTEN for any of the three', (await countUsers()) === usersBefore && (await countInvestors()) === investorsBefore && outbox.length === 0,
       `${await countUsers()} users, ${await countInvestors()} investors, ${outbox.length} emails`);
    r = await register('real.person@down.co.za', { from: '198.51.100.10' });
    ok('an address whose domain could not be looked up is let through to the link', r.status === 201, `HTTP ${r.status} ${JSON.stringify(r.body).slice(0, 140)}`);

    /* ═══ 2. What a sign-up holds ═══════════════════════════════════ */
    section('a sign-up is opened, and is not yet a client');
    const A = 'first@sh.example.test';
    r = await register(A, { from: '198.51.100.20', extra: { referredBy: 'SHREF1' } });
    const tokA = r.body.token, refreshA = r.refresh;
    let u = await userRow(A);
    ok('the form is answered, with a session for the documents it is about to upload', r.status === 201 && !!tokA && !!refreshA, `HTTP ${r.status} ${JSON.stringify(r.body).slice(0, 160)}`);
    ok('  told that the address must be confirmed, and where the link went — masked', r.body.confirmBeforeUse === true && r.body.emailSentTo === 'f****@sh.example.test', JSON.stringify(r.body));
    ok('the login is marked as a sign-up, with the connection it came from', !!u && u.gated === true && u.pending === true && u.ip === '198.51.100.20', JSON.stringify(u));
    ok('the client record is "unconfirmed", not "active"', !!u && u.status === 'unconfirmed', String(u && u.status));
    await waitFor(() => confirmMails(A), 1); await settle();
    ok('the link is sent', confirmMails(A).length === 1 && !!tokenIn(confirmMails(A)[0]));
    ok('THE WELCOME EMAIL IS NOT — it would be a welcome to whoever owns that mailbox', welcomeMails(A).length === 0, outbox.map(m => m.subject).join(' | '));
    ok('and the referrer has no points yet for a client who may not exist', (await referrerXp()) === 40, String(await referrerXp()));
    let refs = await referred();
    ok('  nor a "friend who joined": not on their list, not counted towards the quest, not on the staff report',
       refs.listed === 0 && refs.counted === 0 && refs.staff === 0, JSON.stringify(refs));
    r = await call('POST', '/api/quests/complete', tokReferrer, { questId: 'first_referral' });
    ok('  so "Refer your first friend" cannot be claimed on a form nobody confirmed', r.status === 403, `HTTP ${r.status} ${JSON.stringify(r.body).slice(0, 120)}`);

    section('its session can finish the sign-up');
    r = await call('GET', '/api/email-confirmation', tokA);
    ok('ask whether the address is confirmed', r.status === 200 && r.body.pending === true, `HTTP ${r.status} ${JSON.stringify(r.body)}`);
    r = await call('POST', '/api/tables/kyc_documents', tokA, { investor_id: u.investor_id, doc_type: 'id_document', status: 'pending', file_name: 'id.pdf', file_data: PDF, notes: 'Submitted at registration.' });
    ok('upload a document chosen on the form', r.status === 201 && r.body.investor_id === u.investor_id, `HTTP ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
    r = await call('POST', '/api/tables/support_tickets', tokA, { investor_id: u.investor_id, subject: 'FICA Documents Submitted', category: 'kyc', priority: 'high', status: 'open', message: 'Submitted FICA docs: id.' });
    ok('raise the "documents submitted" ticket', r.status === 201, `HTTP ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
    await settle();
    ok('STAFF ARE NOT EMAILED ABOUT IT YET', staffNotices().length === 0, staffNotices().map(m => m.to).join(', '));

    section('and can do nothing else at all');
    flags.length = 0;
    const tries = [
      ['GET',   '/api/tables/investors'],
      ['GET',   `/api/tables/investors/${u.investor_id}`],
      ['PATCH', `/api/tables/investors/${u.investor_id}`, { phone: '+27810000001' }],
      ['GET',   '/api/tables/investment_pools'],
      ['GET',   '/api/tables/users'],
      ['GET',   '/api/tables/platform_settings'],
      ['GET',   '/api/tables/kyc_documents'],
      ['POST',  '/api/tables/investments', { pool_id: 'x', amount: 500 }],
      ['GET',   '/api/auth/me'],
      ['PUT',   '/api/auth/change-password', { currentPassword: PASSWORD, newPassword: 'Another-Pass-2026y' }],
      ['POST',  '/api/auth/2fa/setup', { localQr: true }],
      ['POST',  '/api/withdrawals/request', { amount: 100 }],
      ['POST',  '/api/gifts/send', { recipientEmail: 'friend@sh.example.test', amount: 100 }],
      ['POST',  '/api/payments/ozow-hash', { amount: '1.00', transactionRef: 'probe' }],
      ['GET',   '/api/admin/signups/unconfirmed'],
      ['POST',  `/api/admin/clients/${u.investor_id}/reinstate`, { reason: 'let me in please' }],
    ];
    const got = [];
    for (const [m, p, body] of tries) { const x = await call(m, p, tokA, body); got.push({ m, p, status: x.status, code: x.body.code }); }
    const wrong = got.filter(g => !(g.status === 401 && g.code === 'email_unconfirmed'));
    ok(`all ${tries.length} of the things the probe tried, and the portal's own first requests, are refused`, wrong.length === 0, wrong.map(g => `${g.m} ${g.p} → ${g.status} ${g.code || ''}`).join('; '));
    ok('  every one a 401 — not one 403 for the attack alerts to count against a client who opened the portal early',
       flags.length === tries.length && flags.every(f => f.status === 401 && !f.kind && !f.staffOnly), JSON.stringify(flags.filter(f => f.status !== 401)));
    ok('  and the answer says what to do', /confirm your email address/i.test(GATE.MESSAGE) && got.every(g => g.code === GATE.CODE));

    section('it is held to a sign-up\'s worth of documents');
    const uploads = [];
    for (let i = 0; i < GATE.CAPS.kyc_documents + 1; i++) {
      uploads.push((await call('POST', '/api/tables/kyc_documents', tokA, { investor_id: u.investor_id, doc_type: 'proof_of_address', status: 'pending', file_name: `p${i}.pdf`, file_data: PDF })).status);
    }
    const docCount = (await one(`SELECT COUNT(*)::int AS n FROM kyc_documents WHERE investor_id = $1`, [u.investor_id])).n;
    ok('the ninth is refused, and eight are kept', docCount === GATE.CAPS.kyc_documents && uploads.slice(-2).join('/') === '429/429' && uploads.slice(0, -2).every(s => s === 201), `${uploads.join('/')}; ${docCount} kept`);
    r = await call('POST', '/api/tables/support_tickets', tokA, { investor_id: u.investor_id, subject: 'Second', category: 'kyc', message: 'again' });
    const r3 = await call('POST', '/api/tables/support_tickets', tokA, { investor_id: u.investor_id, subject: 'Third', category: 'kyc', message: 'again' });
    ok('and a third ticket', r.status === 201 && r3.status === 429 && r3.body.code === 'signup_cap', `${r.status}/${r3.status}`);

    /* ═══ 3. Signing in ═════════════════════════════════════════════ */
    section('it does not sign in');
    outbox.length = 0;
    r = await login(A, { password: 'Wrong-Pass-2026x' });
    ok('a wrong password is told nothing about the address', r.status === 401 && r.body.code === undefined && !/confirm/i.test(r.body.error || ''), `HTTP ${r.status} ${JSON.stringify(r.body)}`);
    await db.query(`UPDATE users SET email_confirm_sent_at = email_confirm_sent_at - INTERVAL '2 minutes' WHERE email = $1`, [A]);
    r = await login(A);
    await waitFor(() => confirmMails(A), 1); await settle();
    ok('the right password is refused, and says why', r.status === 403 && r.body.code === 'email_unconfirmed' && !r.body.token && /confirm your email address before signing in/i.test(r.body.error || ''), `HTTP ${r.status} ${JSON.stringify(r.body)}`);
    ok('  the link is sent again, so it is there when they look', r.body.resent === true && confirmMails(A).length === 1 && r.body.emailSentTo === 'f****@sh.example.test', `${confirmMails(A).length} sent ${JSON.stringify(r.body)}`);
    r = await login(A);
    await settle();
    ok('  but not twice in a minute', r.status === 403 && r.body.resent === false && confirmMails(A).length === 1, `${confirmMails(A).length} sent ${JSON.stringify(r.body)}`);
    r = await call('POST', '/api/auth/refresh', null, {}, { cookie: `svc_refresh=${refreshA}` });
    ok('its session is not extended either', r.status === 401 && r.body.code === 'email_unconfirmed' && !r.body.token, `HTTP ${r.status} ${JSON.stringify(r.body)}`);

    /* ═══ 4. What staff see ═════════════════════════════════════════ */
    section('staff do not see it among the clients');
    const ids = async (p, tok) => ((await call('GET', p, tok || tokAdmin)).body.data || []);
    ok('it is not in the client list', !(await ids('/api/tables/investors?limit=5000')).some(i => i.id === u.investor_id));
    ok('  nor found by searching for it', !(await ids('/api/tables/investors?search=first%40sh')).some(i => i.id === u.investor_id));
    ok('its documents are not in the FICA queue', !(await ids('/api/tables/kyc_documents?limit=5000')).some(d => d.investor_id === u.investor_id));
    ok('nor its ticket in the support queue', !(await ids('/api/tables/support_tickets?limit=5000')).some(t => t.investor_id === u.investor_id));
    ok('asked for by status, it is there', (await ids('/api/tables/investors?status=unconfirmed')).some(i => i.id === u.investor_id));
    r = await call('GET', '/api/admin/signups/unconfirmed', tokAdmin);
    const listed = (r.body.data || []).find(x => x.investor_id === u.investor_id);
    ok('and the console\'s "Unconfirmed sign-ups" lists it: who, from where, with how many documents',
       r.status === 200 && !!listed && listed.email === A && listed.signup_ip === '198.51.100.20' && listed.documents === GATE.CAPS.kyc_documents, JSON.stringify(listed));
    ok('  and when it will be removed — three days after it was made',
       !!listed && listed.held === null && Math.abs((new Date(listed.remove_at) - new Date(listed.created_at)) / 3600000 - 72) < 0.01 && listed.overdue === false, JSON.stringify(listed));
    r = await call('GET', '/api/admin/signups/unconfirmed', tokManager);
    ok('  an admin or director only', r.status === 403 && (await call('GET', '/api/admin/signups/unconfirmed', tokDirector)).status === 200 && (await call('GET', '/api/admin/signups/unconfirmed', null)).status === 401, `HTTP ${r.status}`);
    r = await call('PATCH', `/api/tables/investors/${u.investor_id}`, tokAdmin, { status: 'active' });
    const rPut = await call('PUT', `/api/tables/investors/${u.investor_id}`, tokAdmin, { status: 'active' });
    ok('nobody makes it a client by typing over the status', r.status === 409 && r.body.code === 'signup_unconfirmed' && rPut.status === 409 && (await userRow(A)).status === 'unconfirmed', `${r.status}/${rPut.status} ${JSON.stringify(r.body)}`);

    /* ═══ 5. Confirming ═════════════════════════════════════════════ */
    section('opening the link makes it a client\'s account');
    outbox.length = 0;
    const liveToken = await liveLink(A);   // the one sent again at sign-in, above
    r = await call('POST', '/api/email-confirmation/confirm', null, { token: liveToken });
    u = await userRow(A);
    ok('the address is confirmed', r.status === 200 && r.body.confirmed === true && u.pending === false, `HTTP ${r.status} ${JSON.stringify(r.body)}`);
    ok('the client record is active', u.status === 'active', u.status);
    await waitFor(() => welcomeMails(A), 1); await waitFor(staffNotices, 1); await settle();
    ok('the welcome email is sent now, once', welcomeMails(A).length === 1, outbox.map(m => m.subject).join(' | '));
    ok('the referrer has their points, once', (await referrerXp()) === 40 + REFERRAL_XP, String(await referrerXp()));
    refs = await referred();
    ok('  and their friend, on the list and counted', refs.listed === 1 && refs.counted === 1 && refs.staff === 1, JSON.stringify(refs));
    ok('staff are told about the documents — one notice each, not one per upload',
       staffNotices().length >= 1 && new Set(staffNotices().map(m => m.to)).size === staffNotices().length, staffNotices().map(m => m.to).join(', '));
    r = await call('GET', '/api/tables/investors', tokA);
    ok('THE SAME SESSION NOW WORKS, without signing in again', r.status === 200 && (r.body.data || []).length === 1 && r.body.data[0].id === u.investor_id, `HTTP ${r.status} ${JSON.stringify(r.body).slice(0, 120)}`);
    r = await call('POST', '/api/auth/refresh', null, {}, { cookie: `svc_refresh=${refreshA}` });
    ok('  and is extended', r.status === 200 && !!r.body.token, `HTTP ${r.status} ${JSON.stringify(r.body).slice(0, 100)}`);
    r = await login(A);
    ok('signing in works', r.status === 200 && !!r.body.token, `HTTP ${r.status} ${JSON.stringify(r.body).slice(0, 140)}`);
    ok('staff see the client', (await ids('/api/tables/investors?limit=5000')).some(i => i.id === u.investor_id));
    ok('  and the documents, and the ticket',
       (await ids('/api/tables/kyc_documents?limit=5000')).filter(d => d.investor_id === u.investor_id).length === GATE.CAPS.kyc_documents
       && (await ids('/api/tables/support_tickets?limit=5000')).some(t => t.investor_id === u.investor_id));
    r = await call('GET', '/api/admin/signups/unconfirmed', tokAdmin);
    ok('  and it has left the unconfirmed list', !(r.body.data || []).some(x => x.email === A));
    r = await call('POST', '/api/email-confirmation/confirm', null, { token: liveToken });
    await settle();
    ok('the link pressed again awards nothing twice', r.status === 400 && (await referrerXp()) === 40 + REFERRAL_XP && welcomeMails(A).length === 1, `HTTP ${r.status}; xp ${await referrerXp()}; ${welcomeMails(A).length} welcomes`);

    section('a password reset is the same proof by another road');
    const B = 'second@sh.example.test';
    r = await register(B, { from: '198.51.100.21' });
    outbox.length = 0;
    r = await call('POST', '/api/auth/forgot-password', null, { email: B }, { from: '198.51.100.21' });
    let reset = null;
    for (let i = 0; i < 80 && !reset; i++) { await settle(25); reset = outbox.find(m => m.to === B && /reset-password\.html\?token=/.test(m.html + m.text)); }
    const resetTok = reset ? ((reset.html + ' ' + reset.text).match(/reset-password\.html\?token=([A-Za-z0-9._\-]+)/) || [])[1] : null;
    r = await call('POST', '/api/auth/reset-password', null, { token: resetTok, password: 'Another-Pass-2026y' });
    u = await userRow(B);
    await waitFor(() => welcomeMails(B), 1);
    ok('completing one makes the sign-up a client\'s account too', r.status === 200 && u.pending === false && u.status === 'active' && welcomeMails(B).length === 1, `HTTP ${r.status} ${JSON.stringify(u)}`);
    r = await login(B, { password: 'Another-Pass-2026y' });
    ok('  who can sign in', r.status === 200 && !!r.body.token, `HTTP ${r.status}`);

    /* ═══ 6. One connection ═════════════════════════════════════════ */
    section('one connection holds three sign-ups waiting, and no more');
    const HOME = '198.51.100.30';
    const W = n => `waiting${n}@sh.example.test`;
    const st = [];
    for (let n = 1; n <= 4; n++) st.push((await register(W(n), { from: HOME })));
    ok('three are opened', st.slice(0, 3).every(x => x.status === 201), st.map(x => x.status).join('/'));
    ok('the fourth is refused, and says to finish one of them', st[3].status === 429 && st[3].body.code === 'signups_waiting' && /still waiting to be confirmed/i.test(st[3].body.error || '') && !(await userRow(W(4))),
       `HTTP ${st[3].status} ${JSON.stringify(st[3].body)}`);
    r = await register('elsewhere@sh.example.test', { from: '198.51.100.31' });
    ok('another connection is not affected', r.status === 201, `HTTP ${r.status}`);
    r = await confirmLink(W(1));
    const again = await register(W(4), { from: HOME });
    ok('WHEN ONE OF THEM CONFIRMS, THE NEXT PERSON THERE CAN SIGN UP — it is not "three a day"', r.status === 200 && again.status === 201, `confirm ${r.status}, sign-up ${again.status} ${JSON.stringify(again.body).slice(0, 120)}`);
    r = await register(W(5), { from: HOME });
    ok('  and the place is taken again', r.status === 429, `HTTP ${r.status}`);
    await backdate(W(2), 25);
    r = await register(W(5), { from: HOME });
    ok('a sign-up from yesterday no longer counts against today', r.status === 201, `HTTP ${r.status} ${JSON.stringify(r.body).slice(0, 120)}`);

    /* ═══ 7. Who is not asked ═══════════════════════════════════════ */
    section('a client from before this is not touched by any of it');
    await db.query(`INSERT INTO investors (id, first_name, last_name, email, status, wallet_balance) VALUES ('SH-OLD','Earlier','Client','earlier@sh.example.test','active',0)`);
    const bcrypt = require(path.join(ROOT, 'server/node_modules/bcryptjs'));
    const { rows: [old] } = await db.query(
      `INSERT INTO users (email, password_hash, role, first_name, last_name, is_active, investor_id, email_confirm_pending, created_at)
       VALUES ('earlier@sh.example.test', $1, 'investor', 'Earlier', 'Client', true, 'SH-OLD', true, NOW() - INTERVAL '10 days')
       RETURNING id, signup_gated`, [await bcrypt.hash(PASSWORD, 4)]);
    ok('an account made any other way is not marked as a sign-up', old.signup_gated === false);
    r = await login('earlier@sh.example.test');
    ok('unconfirmed under the first rule, it still signs in', r.status === 200 && !!r.body.token, `HTTP ${r.status} ${JSON.stringify(r.body).slice(0, 140)}`);
    const tokOld = r.body.token;
    r = await call('GET', '/api/tables/investors', tokOld);
    ok('  and its account works', r.status === 200 && (r.body.data || []).length === 1, `HTTP ${r.status}`);
    ok('  and is in the client list', (await ids('/api/tables/investors?limit=5000')).some(i => i.id === 'SH-OLD'));

    /* ═══ 8. Three days ═════════════════════════════════════════════ */
    section('a sign-up never confirmed is removed after three days');
    /* Waiting now: waiting2 (25h old), waiting3, waiting4, waiting5, elsewhere, real.person. */
    const GONE = W(3), MONEY = W(4), HELD = W(5);
    const gone = await userRow(GONE);
    const tokGone = st[2].body.token;
    await call('POST', '/api/tables/kyc_documents', tokGone, { investor_id: gone.investor_id, doc_type: 'id_document', status: 'pending', file_name: 'id.pdf', file_data: PDF });
    await call('POST', '/api/tables/support_tickets', tokGone, { investor_id: gone.investor_id, subject: 'Docs', category: 'kyc', message: 'docs' });
    const money = await userRow(MONEY), held = await userRow(HELD);
    await db.query(`UPDATE investors SET wallet_balance = 250 WHERE id = $1`, [money.investor_id]);
    r = await call('POST', `/api/admin/clients/${held.investor_id}/suspend`, tokAdmin, { reason: 'made-up address, kept as evidence' });
    ok('(a sign-up can be suspended before it is ever confirmed)', r.status === 200 && r.body.was === 'unconfirmed', `HTTP ${r.status} ${JSON.stringify(r.body)}`);

    let out = await PURGE.purge(db, { log: { error() {}, warn() {} } });
    ok('before three days are up, nothing is removed', out.removed === 0 && out.due === 0 && !!(await userRow(GONE)), JSON.stringify(out));
    const dependents = async inv => ({
      docs: (await one(`SELECT COUNT(*)::int AS n FROM kyc_documents WHERE investor_id = $1`, [inv])).n,
      tickets: (await one(`SELECT COUNT(*)::int AS n FROM support_tickets WHERE investor_id = $1`, [inv])).n,
      consents: (await one(`SELECT COUNT(*)::int AS n FROM accepted_client_documents WHERE investor_id = $1`, [inv])).n,
    });
    const before = await dependents(gone.investor_id);
    const sessionsBefore = (await one(`SELECT COUNT(*)::int AS n FROM sessions WHERE user_id = $1`, [gone.id])).n;
    ok('(it has a document, a ticket, its consents and a session to remove)', before.docs === 1 && before.tickets === 1 && before.consents >= 4 && sessionsBefore === 1, JSON.stringify({ before, sessionsBefore }));

    const in73h = new Date(Date.now() + 73 * 3600 * 1000);
    r = await call('GET', '/api/admin/signups/unconfirmed', tokAdmin);
    const row = e => (r.body.data || []).find(x => x.email === e) || {};
    ok('the console says which are kept, and why', row(MONEY).held === 'holds money' && row(MONEY).remove_at === null && row(HELD).held === 'suspended by staff' && row(GONE).held === null, JSON.stringify([row(MONEY).held, row(HELD).held, row(GONE).held]));
    out = await PURGE.purge(db, { now: in73h, log: { error() {}, warn() {} } });
    const after = await dependents(gone.investor_id);
    ok('after three days it is gone: the login', !(await one(`SELECT 1 AS x FROM users WHERE email = $1`, [GONE])), JSON.stringify(out));
    ok('  the client record', !(await one(`SELECT 1 AS x FROM investors WHERE id = $1`, [gone.investor_id])));
    ok('  its documents, its ticket and its consents', after.docs === 0 && after.tickets === 0 && after.consents === 0, JSON.stringify(after));
    ok('  and its session', (await one(`SELECT COUNT(*)::int AS n FROM sessions WHERE user_id = $1`, [gone.id])).n === 0);
    const audit = await one(`SELECT description, entity_id FROM audit_events WHERE event_type = 'signup.unconfirmed_removed' AND entity_id = $1`, [gone.investor_id]);
    ok('  with a line in the audit log saying who it was', !!audit && audit.description.includes(GONE) && /never confirmed/.test(audit.description), JSON.stringify(audit));
    r = await call('GET', '/api/email-confirmation', tokGone);
    ok('  whose token is now nobody\'s', r.status !== 200 || r.body.email === null, `HTTP ${r.status} ${JSON.stringify(r.body)}`);
    ok('ONE THAT HOLDS MONEY IS KEPT, exactly as it was', (await userRow(MONEY) || {}).status === 'unconfirmed' && Number((await one(`SELECT wallet_balance AS w FROM investors WHERE id = $1`, [money.investor_id])).w) === 250);
    ok('one a person suspended is kept', (await userRow(HELD) || {}).status === 'suspended');
    ok('the count says so', out.removed >= 3 && out.kept === 2 && out.failed === 0, JSON.stringify(out));
    ok('A CONFIRMED CLIENT IS NOT TOUCHED', (await userRow(A)).status === 'active' && (await userRow(B)).status === 'active' && (await userRow(W(1))).status === 'active');
    ok('nor one from before the rule, unconfirmed for ten days', !!(await userRow('earlier@sh.example.test')));
    ok('nor the referrer, or anybody who never signed up here', !!(await one(`SELECT 1 AS x FROM investors WHERE id = 'SH-REF'`)));
    out = await PURGE.purge(db, { now: in73h, log: { error() {}, warn() {} } });
    ok('a second run removes nothing more', out.removed === 0 && out.kept === 2, JSON.stringify(out));
    ok('it stops at a number in one night, and leaves the rest with a warning', PURGE.MAX_PER_RUN === 200 && /out\.capped/.test(code('server/services/signupPurge.js')));

    /* ═══ 9. Suspending ═════════════════════════════════════════════ */
    section('suspending a client is one act: the record, the login, every session');
    u = await userRow(A);
    await db.query(`UPDATE investors SET wallet_balance = 500 WHERE id = $1`, [u.investor_id]);
    const inA = await login(A);
    const tokA2 = inA.body.token, refreshA2 = inA.refresh;
    ok('(the client is signed in, on a token and a refresh token)', (await call('GET', '/api/tables/investors', tokA2)).status === 200 && !!refreshA2);
    r = await call('POST', `/api/admin/clients/${u.investor_id}/suspend`, tokAdmin, {});
    ok('it needs a reason', r.status === 400 && r.body.code === 'reason_required' && (await userRow(A)).status === 'active', `HTTP ${r.status} ${JSON.stringify(r.body)}`);
    r = await call('POST', `/api/admin/clients/${u.investor_id}/suspend`, tokAdmin, { reason: '   x  ' });
    ok('  a real one', r.status === 400, `HTTP ${r.status}`);
    flags.length = 0;
    r = await call('POST', `/api/admin/clients/SH-OLD/suspend`, tokA2, { reason: 'a client suspending somebody else' });
    ok('A CLIENT CANNOT DO IT', r.status === 403 && (await one(`SELECT status FROM investors WHERE id = 'SH-OLD'`)).status === 'active', `HTTP ${r.status}`);
    ok('  and trying is marked as reaching for a staff function', flags.some(f => f.status === 403 && f.staffOnly), JSON.stringify(flags));
    r = await call('POST', `/api/admin/clients/${u.investor_id}/suspend`, tokManager, { reason: 'a fund manager trying' });
    ok('nor staff below admin', r.status === 403 && (await userRow(A)).status === 'active', `HTTP ${r.status}`);
    r = await call('POST', `/api/admin/clients/${u.investor_id}/suspend`, null, { reason: 'nobody at all' });
    ok('nor anybody not signed in', r.status === 401);

    r = await call('POST', `/api/admin/clients/${u.investor_id}/suspend`, tokAdmin, { reason: 'Not a real client — see the alert of 30 December' });
    const rec = await one(`SELECT status, status_before_suspension AS was, suspended_at, suspended_by, suspended_reason, suspended_logins, wallet_balance FROM investors WHERE id = $1`, [u.investor_id]);
    ok('an admin can', r.status === 200 && r.body.status === 'suspended' && r.body.loginsSwitchedOff === 1, `HTTP ${r.status} ${JSON.stringify(r.body)}`);
    ok('the record says suspended, by whom, when and why', rec.status === 'suspended' && rec.suspended_by === 'admin@sh.example.test' && !!rec.suspended_at && /30 December/.test(rec.suspended_reason) && rec.was === 'active', JSON.stringify(rec));
    ok('the login is switched off', (await userRow(A)).active === false);
    r = await call('GET', '/api/tables/investors', tokA2);
    ok('THE SESSION THEY HAD OPEN ENDS AT ONCE', r.status === 401 && /^session_/.test(r.body.code || ''), `HTTP ${r.status} ${JSON.stringify(r.body)}`);
    r = await call('POST', '/api/auth/refresh', null, {}, { cookie: `svc_refresh=${refreshA2}` });
    ok('  and cannot be extended', r.status === 401 && !r.body.token && (await one(`SELECT COUNT(*)::int AS n FROM sessions WHERE user_id = $1`, [u.id])).n === 0, `HTTP ${r.status}`);
    r = await login(A);
    ok('signing in is refused', r.status === 403 && !r.body.token, `HTTP ${r.status} ${JSON.stringify(r.body)}`);
    ok('THE WALLET IS NOT TOUCHED — suspension stops a person, not their money', Number(rec.wallet_balance) === 500);
    ok('it is on the audit log with the reason', !!(await one(`SELECT 1 AS x FROM audit_events WHERE event_type = 'investor.suspended' AND entity_id = $1 AND description LIKE '%30 December%'`, [u.investor_id])));
    r = await call('POST', `/api/admin/clients/${u.investor_id}/suspend`, tokAdmin, { reason: 'and again for luck' });
    ok('suspending twice is refused, not done twice', r.status === 409 && r.body.code === 'already_suspended', `HTTP ${r.status}`);
    r = await call('POST', `/api/admin/clients/SVC-NOBODY/suspend`, tokAdmin, { reason: 'no such client here' });
    ok('a client that does not exist is not found', r.status === 404);

    section('and the word cannot be typed onto a record any more');
    r = await call('PATCH', `/api/tables/investors/${u.investor_id}`, tokAdmin, { status: 'active' });
    const p2 = await call('PUT', `/api/tables/investors/${u.investor_id}`, tokAdmin, { status: 'active' });
    ok('a suspended client is not un-suspended by editing the status — the login would stay off', r.status === 409 && r.body.code === 'use_suspend' && p2.status === 409 && (await userRow(A)).status === 'suspended', `${r.status}/${p2.status} ${JSON.stringify(r.body)}`);
    r = await call('PATCH', `/api/tables/investors/SH-OLD`, tokAdmin, { status: 'suspended' });
    const p3 = await call('PUT', `/api/tables/investors/SH-OLD`, tokAdmin, { status: 'suspended' });
    ok('nor is a client "suspended" by it — the login would stay on', r.status === 409 && r.body.code === 'use_suspend' && p3.status === 409 && (await one(`SELECT status FROM investors WHERE id = 'SH-OLD'`)).status === 'active', `${r.status}/${p3.status}`);
    r = await call('PATCH', `/api/tables/investors/SH-OLD`, tokAdmin, { phone: '+27110000000', status: 'active' });
    ok('an ordinary edit that sends the status it already has still saves', r.status === 200, `HTTP ${r.status} ${JSON.stringify(r.body).slice(0, 120)}`);

    section('reinstating puts back what the suspension changed, and no more');
    r = await call('POST', `/api/admin/clients/${u.investor_id}/reinstate`, tokDirector, {});
    ok('it needs a reason too', r.status === 400 && (await userRow(A)).status === 'suspended');
    r = await call('POST', `/api/admin/clients/${u.investor_id}/reinstate`, tokManager, { reason: 'a fund manager trying' });
    ok('and an admin or director', r.status === 403 && (await userRow(A)).status === 'suspended');
    r = await call('POST', `/api/admin/clients/${u.investor_id}/reinstate`, tokDirector, { reason: 'Identity confirmed by telephone' });
    const rec2 = await one(`SELECT status, suspended_at, suspended_by, suspended_reason, suspended_logins, wallet_balance FROM investors WHERE id = $1`, [u.investor_id]);
    ok('the record goes back to what it was', r.status === 200 && r.body.status === 'active' && rec2.status === 'active' && rec2.suspended_at === null && rec2.suspended_reason === null && rec2.suspended_logins === null, `HTTP ${r.status} ${JSON.stringify(rec2)}`);
    ok('the login is back on', (await userRow(A)).active === true && r.body.loginsSwitchedOn === 1);
    r = await call('GET', '/api/tables/investors', tokA2);
    ok('THE OLD SESSION DOES NOT COME BACK', r.status === 401, `HTTP ${r.status}`);
    r = await login(A);
    ok('they sign in again as usual', r.status === 200 && !!r.body.token, `HTTP ${r.status} ${JSON.stringify(r.body).slice(0, 120)}`);
    ok('it is on the audit log', !!(await one(`SELECT 1 AS x FROM audit_events WHERE event_type = 'investor.reinstated' AND entity_id = $1 AND description LIKE '%telephone%'`, [u.investor_id])));
    r = await call('POST', `/api/admin/clients/${u.investor_id}/reinstate`, tokDirector, { reason: 'and again for luck' });
    ok('a client who is not suspended cannot be reinstated', r.status === 409 && r.body.code === 'not_suspended');

    section('it switches off the client\'s logins and only those');
    /* A login that was already off, and a member of staff with the same address. */
    await db.query(`INSERT INTO investors (id, first_name, last_name, email, status, wallet_balance) VALUES ('SH-OFF','Already','Off','off@sh.example.test','pending',0)`);
    const { rows: [offLogin] } = await db.query(
      `INSERT INTO users (email, password_hash, role, first_name, last_name, is_active, investor_id) VALUES ('off@sh.example.test','x','investor','Already','Off',false,'SH-OFF') RETURNING id`);
    await db.query(`INSERT INTO investors (id, first_name, last_name, email, status, wallet_balance) VALUES ('SH-STAFF','Also','Staff','both@sh.example.test','active',0)`);
    const { rows: [staffLogin] } = await db.query(
      `INSERT INTO users (email, password_hash, role, first_name, last_name, is_active) VALUES ('both@sh.example.test','x','admin','Also','Staff',true) RETURNING id`);
    r = await call('POST', `/api/admin/clients/SH-OFF/suspend`, tokAdmin, { reason: 'suspended while already switched off' });
    ok('a login that was already off is not claimed by the suspension', r.status === 200 && r.body.loginsSwitchedOff === 0 && r.body.was === 'pending', JSON.stringify(r.body));
    r = await call('POST', `/api/admin/clients/SH-OFF/reinstate`, tokAdmin, { reason: 'reinstated again afterwards' });
    const offNow = await one(`SELECT is_active FROM users WHERE id = $1`, [offLogin.id]);
    ok('  SO REINSTATING DOES NOT SWITCH IT ON', r.status === 200 && offNow.is_active === false && r.body.loginsSwitchedOn === 0, JSON.stringify({ body: r.body, offNow }));
    ok('  and the record goes back to "pending", not to "active"', r.body.status === 'pending' && (await one(`SELECT status FROM investors WHERE id = 'SH-OFF'`)).status === 'pending');
    r = await call('POST', `/api/admin/clients/SH-STAFF/suspend`, tokAdmin, { reason: 'a client who is also on the staff' });
    ok('a staff login with the client\'s address is left on', r.status === 200 && (await one(`SELECT is_active FROM users WHERE id = $1`, [staffLogin.id])).is_active === true, JSON.stringify(r.body));

    section('a client suspended before any of this can be reinstated too');
    await db.query(`INSERT INTO investors (id, first_name, last_name, email, status, wallet_balance) VALUES ('SH-LEGACY','Before','Hand','legacy@sh.example.test','suspended',0)`);
    const { rows: [legacy] } = await db.query(
      `INSERT INTO users (email, password_hash, role, first_name, last_name, is_active, investor_id) VALUES ('legacy@sh.example.test',$1,'investor','Before','Hand',false,'SH-LEGACY') RETURNING id`,
      [await bcrypt.hash(PASSWORD, 4)]);
    r = await call('POST', `/api/admin/clients/SH-LEGACY/reinstate`, tokAdmin, { reason: 'suspended by hand, months ago' });
    ok('with no record of which logins it switched off, their login is put back', r.status === 200 && r.body.status === 'active' && (await one(`SELECT is_active FROM users WHERE id = $1`, [legacy.id])).is_active === true, JSON.stringify(r.body));
    r = await login('legacy@sh.example.test');
    ok('  and they can sign in', r.status === 200 && !!r.body.token, `HTTP ${r.status}`);

    section('a client already confirmed is not welcomed, or paid for, twice');
    {
      /* Every completed password reset asks whether there is a sign-up to
         finish. For a client there is not. */
      const welcomes = SENT.filter(m => m.to === A && /^Welcome to SV Capital/i.test(m.subject)).length;
      const notices  = SENT.filter(m => /New KYC document submitted/i.test(m.subject)).length;
      outbox.length = 0;
      await call('POST', '/api/auth/forgot-password', null, { email: A }, { from: '198.51.100.22' });
      let mail = null;
      for (let i = 0; i < 80 && !mail; i++) { await settle(25); mail = outbox.find(m => m.to === A && /reset-password\.html\?token=/.test(m.html + m.text)); }
      const tok = mail ? ((mail.html + ' ' + mail.text).match(/reset-password\.html\?token=([A-Za-z0-9._\-]+)/) || [])[1] : null;
      r = await call('POST', '/api/auth/reset-password', null, { token: tok, password: 'Third-Pass-2026z' });
      await settle(500);
      ok('they reset their password', r.status === 200, `HTTP ${r.status} ${JSON.stringify(r.body).slice(0, 120)}`);
      ok('  and are not sent a second welcome', SENT.filter(m => m.to === A && /^Welcome to SV Capital/i.test(m.subject)).length === welcomes && welcomes === 1);
      ok('  their referrer is not paid again', (await referrerXp()) === 40 + REFERRAL_XP, String(await referrerXp()));
      ok('  and staff are not told about the same documents again', SENT.filter(m => /New KYC document submitted/i.test(m.subject)).length === notices);
    }

    section('the console offers it where the client\'s access is shown');
    const ADMIN = read('admin/js/admin.js'), SHELL = read('admin/index.html');
    ok('Suspend and Reinstate are under Account Access, for admin and director', /_clientAccessControl\(investorId\)/.test(ADMIN) && /id="clientSuspendBtn"/.test(ADMIN) && /id="clientReinstateBtn"/.test(ADMIN)
       && /const _mayManageClientAccess = \(\) => \['admin', 'director'\]\.includes/.test(ADMIN));
    ok('they post to the route, with the reason', /API\._fetch\('POST', `admin\/clients\/\$\{encodeURIComponent\(investorId\)\}\/\$\{move\}`, \{ reason \}\)/.test(ADMIN));
    ok('the dialog refuses an empty reason before the server has to', /reason\.length < 5/.test(ADMIN.slice(ADMIN.indexOf('function _askClientAccessReason'), ADMIN.indexOf('async function moveClientAccess'))));
    ok('"Unconfirmed sign-ups" is on the Clients page', /id="unconfirmedSignupsBtn"/.test(SHELL) && /closest\('#unconfirmedSignupsBtn'\)\) openUnconfirmedSignups\(\)/.test(ADMIN) && /API\._fetch\('GET', 'admin\/signups\/unconfirmed'\)/.test(ADMIN));
    ok('every name and address in that list is escaped', (() => {
      const fn = ADMIN.slice(ADMIN.indexOf('async function openUnconfirmedSignups'), ADMIN.indexOf('/* ═══════════════════════════════════════════════\n   ACTIVITY TAB'));
      /* Each is written through _esc, and with those calls taken out none
         is left written straight into the page. */
      const bare = fn.replace(/_esc\([^)]*\)/g, '');
      return /_esc\(r\.email/.test(fn) && /_esc\(r\.signup_ip/.test(fn) && /_esc\(`\$\{r\.first_name/.test(fn) && /_esc\(r\.held\)/.test(fn) && /_esc\(r\.investor_id/.test(fn)
        && !/\$\{r\.(email|first_name|last_name|signup_ip|held|investor_id|phone)\s*(\|\|[^}]*)?\}/.test(bare);
    })());
    void GUARD;
  } catch (err) {
    loud();
    console.error('\n  ✗ threw:', err.stack || err.message);
    fail++;
  } finally {
    loud();
    if (srv) await new Promise(r => srv.close(r));
    await db.end().catch(() => {});
  }
  console.log(`\n  ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
