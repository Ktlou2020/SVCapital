#!/usr/bin/env node
/* Who was referred, and by whom — the list behind the Referred Investors card.
 *
 * ASKED FOR, by Marketing:
 *   "Kindly enable functionality that allows us to view a list of referred
 *    clients when clicking on the Referred Investors section of the platform.
 *    Currently, the platform only displays the total number of referrals,
 *    without providing details of the referred clients or the investors who
 *    referred them."
 *
 * WHAT WAS THERE: one number on the Analytics view, counted in the browser
 * from however many clients that session had loaded, on a card that opened
 * the entire client list when pressed. There was no way to see a referred
 * client's referrer short of reading `referred_by` off each record and
 * searching for whoever owned that code.
 *
 * WHAT IS HELD HERE, against the real route, the real auth middleware, a real
 * database and the real console script in a real browser:
 *
 *  - WHO SEES IT. Staff, and nobody else. The same file serves an investor
 *    their own referrals with every other client's money reduced to a yes/no;
 *    the staff list carries amounts and email addresses and must not be
 *    reachable with an investor's token.
 *  - WHO REFERRED WHOM. `referred_by` holds what a person typed. A code in
 *    another case or with a space round it still names its owner; a code that
 *    is nobody's is reported as unmatched, not dropped and not pinned on
 *    somebody; and a record that carries its own code refers to no one.
 *  - WHAT "INVESTED" MEANS. Counted from the investments themselves, so a
 *    holding captured by hand counts and investors.total_invested — which
 *    only one of five write paths maintains — is not consulted. Reinvested
 *    money is not new capital, and a cancelled investment is not one.
 *  - THE CARD AND THE LIST AGREE, because they are the same query.
 *  - WHAT THE OPERATOR SEES. The list, the referrer beside each client, the
 *    by-referrer ranking, the search, the drill from a referrer to their
 *    clients, and an export of exactly what is on screen.
 *  - A NAME IS TEXT. A client can type anything into a sign-up form, and the
 *    code field is free text. Neither reaches the page as markup, nor a
 *    spreadsheet as a formula.
 *
 * Requires DATABASE_URL (run-checks gives each check its own cloned database).
 *
 * Run: node server/scripts/check-referrals-list.cjs
 */
'use strict';

const path   = require('path');
const fs     = require('fs');
const http   = require('http');
const { Pool } = require('pg');

const ROOT   = path.join(__dirname, '..', '..');
const CHROME = require(path.join(ROOT, 'scripts', 'lib', 'chromium.cjs')).findChromium();
const read   = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

let pass = 0, fail = 0;
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}${detail ? `\n      ${detail}` : ''}`); }
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

if (!process.env.DATABASE_URL) {
  console.log('  SKIP  DATABASE_URL not set — this check needs a scratch Postgres');
  process.exit(0);
}

const ADMIN_HTML = read('admin/index.html');
const ADMIN_JS   = read('admin/js/admin.js');
/* Code with its comments removed, so that a sentence describing the old
   behaviour is not mistaken for the behaviour. */
const code = s => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

/* The names a sign-up form will accept and a careless page will execute. */
const XSS_NAME = '<img src=x onerror="window.__XSS=1">Zed';
const XSS_CODE = '<b>BOLD</b>';
const FORMULA  = '=HYPERLINK("http://x.test","Click")';

(async () => {
  const db = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: /localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL) ? false : { rejectUnauthorized: false },
  });
  let srv, browser;
  try {
    process.env.JWT_SECRET = process.env.JWT_SECRET || 'check-only-not-a-real-secret';
    delete process.env.SESSION_BINDING;
    const jwt     = require(path.join(ROOT, 'server/node_modules/jsonwebtoken'));
    const express = require(path.join(ROOT, 'server/node_modules/express'));
    const cookieParser = require(path.join(ROOT, 'server/node_modules/cookie-parser'));

    /* ── The book ─────────────────────────────────────────────────────
       This database is this check's own, so every referral in it is one put
       here on purpose. */
    await db.query(`DELETE FROM investments WHERE investor_id LIKE 'RF-%'`);
    await db.query(`DELETE FROM investors WHERE id LIKE 'RF-%'`);
    await db.query(`UPDATE investors SET referred_by = NULL WHERE referred_by IS NOT NULL`);
    await db.query(`DELETE FROM employees WHERE id LIKE 'EMP-RF-%'`);
    await db.query(`DELETE FROM users WHERE email = 'rf-investor@example.test'`);

    const inv = (id, first, last, { code = null, by = null, joined = '2026-01-01', total = 0, archived = false, fica = 'verified' } = {}) =>
      db.query(
        `INSERT INTO investors (id, first_name, last_name, email, status, fica_status, referral_code,
                                referred_by, date_joined, total_invested, archived_at)
         VALUES ($1,$2,$3,$4,'active',$5,$6,$7,$8,$9,$10)`,
        [id, first, last, `${id.toLowerCase()}@example.test`, fica, code, by, joined, total, archived ? '2026-06-01' : null]);
    const holding = (id, investor, amount, status = 'active', reinvest = false, at = '2026-03-01') =>
      db.query(
        `INSERT INTO investments (id, investor_id, amount, status, is_reinvestment, created_at)
         VALUES ($1,$2,$3,$4,$5,$6)`, [id, investor, amount, status, reinvest, at]);

    /* Three investors with codes. Two are used; one never is. */
    await inv('RF-A', 'Thandi', 'Mokoena', { code: 'SVCTHANDI1' });
    await inv('RF-B', 'Sipho', "O'Brien",  { code: 'SVCSIPHO22' });
    await inv('RF-C', 'Nomsa', 'Quiet',    { code: 'SVCNOMSA33' });

    /* Referred by Thandi, code typed as issued. Two real holdings, one
       reinvestment and one cancelled — R7 500,00 of new capital, not R19 999.
       total_invested is left at zero: the report must not be reading it. */
    await inv('RF-1', 'Lerato', 'Dube', { by: 'SVCTHANDI1', joined: '2026-02-10' });
    await holding('RFI-1a', 'RF-1', 5000, 'active',    false, '2026-02-20');
    await holding('RFI-1b', 'RF-1', 2500, 'matured',   false, '2026-04-01');
    await holding('RFI-1c', 'RF-1', 2500, 'active',    true,  '2026-07-01');
    await holding('RFI-1d', 'RF-1', 9999, 'cancelled', false, '2026-02-15');
    /* Referred by Thandi, code typed in lower case with spaces round it. Has
       a running total and no investment: not an investor. */
    await inv('RF-2', 'Kabelo', 'Nkosi', { by: '  svcthandi1 ', joined: '2026-03-05', total: 4000, fica: 'pending_fica' });
    /* Referred by Sipho; invested; since archived. */
    await inv('RF-3', 'Ayanda', 'Zulu', { by: 'SVCSIPHO22', joined: '2026-04-12', archived: true });
    await holding('RFI-3a', 'RF-3', 10000, 'active', false, '2026-04-20');
    /* A campaign code that belongs to nobody, in two cases. */
    await inv('RF-4', 'Pieter', 'Botha',   { by: 'FACEBOOK', joined: '2026-05-01' });
    await inv('RF-5', 'Zanele', 'Khumalo', { by: 'facebook', joined: '2026-05-02' });
    /* Not referred at all: empty, absent, and nothing but spaces. */
    await inv('RF-6', 'Empty',  'Code', { by: '' });
    await inv('RF-7', 'Absent', 'Code', { by: null });
    await inv('RF-8', 'Blank',  'Code', { by: '   ' });
    /* A record carrying its own code. */
    await inv('RF-9', 'Self', 'Referrer', { code: 'SVCSELF999', by: 'SVCSELF999', joined: '2026-01-15' });
    /* Names and codes as hostile as a form allows. */
    await inv('RF-X', XSS_NAME, 'Markup', { by: XSS_CODE,    joined: '2026-06-20' });
    await inv('RF-F', FORMULA,  'Sheet',  { by: 'SVCSIPHO22', joined: '2026-06-25' });

    /* ── Who is asking ── */
    const empMail = id => `${id.toLowerCase()}@svcapital.co.za`;
    /* Marketing reads this list because Marketing has been given the Admin
       Console, where it lives — not because every employee may. EMP-RF-OPS
       is an employee who has not. */
    for (const [id, role, level, apps] of [['EMP-RF-ADM', 'Compliance Officer', 'senior', ['employee', 'admin']],
                                           ['EMP-RF-MKT', 'Marketing Coordinator', 'junior', ['employee', 'admin']],
                                           ['EMP-RF-OPS', 'Junior Analyst', 'junior', ['employee']]]) {
      await db.query(
        `INSERT INTO employees (id, first_name, last_name, email, role, level, status, pin_set, app_access)
         VALUES ($1,'Check',$2,$3,$4,$5,'active',true,$6::TEXT[])`, [id, id, empMail(id), role, level, apps]);
    }
    const { rows: [u] } = await db.query(
      `INSERT INTO users (email, password_hash, role, first_name, last_name, is_active)
       VALUES ('rf-investor@example.test','x','investor','Thandi','Mokoena',true) RETURNING id`);
    const sign = payload => jwt.sign(payload, process.env.JWT_SECRET, { expiresIn: '1h' });
    const ADMIN    = sign({ id: 'EMP-RF-ADM', empId: 'EMP-RF-ADM', role: 'admin', email: empMail('EMP-RF-ADM') });
    const STAFF    = sign({ id: 'EMP-RF-MKT', empId: 'EMP-RF-MKT', role: 'staff', email: empMail('EMP-RF-MKT') });
    const NO_CONSOLE = sign({ id: 'EMP-RF-OPS', empId: 'EMP-RF-OPS', role: 'staff', email: empMail('EMP-RF-OPS') });
    const INVESTOR = sign({ id: u.id, role: 'investor', email: 'rf-investor@example.test', investorId: 'RF-A' });

    /* ── The server: the real route, behind the real middleware, and the
          repository's own files for the browser half. ── */
    let breakIt = false;
    const app = express();
    app.use(express.json());
    app.use(cookieParser());
    app.use('/api/referrals', (req, res, next) =>
      breakIt ? res.status(500).json({ error: 'The database is not answering.' }) : next());
    app.use('/api/referrals', require(path.join(ROOT, 'server/routes/referrals.js')));
    app.use('/api', (_q, res) => res.json({ data: [] }));
    app.get('/__harness.html', (_q, res) => res.type('html').send(harness()));
    app.use(express.static(ROOT, { index: false }));
    srv = await new Promise(r => { const x = app.listen(0, '127.0.0.1', () => r(x)); });
    const BASE = `http://127.0.0.1:${srv.address().port}`;

    const call = (p, token) => new Promise(res => {
      const q = http.request({ host: '127.0.0.1', port: srv.address().port, path: p, method: 'GET',
        headers: token ? { Authorization: `Bearer ${token}` } : {} }, x => {
        let s = ''; x.on('data', c => s += c);
        x.on('end', () => { let b = {}; try { b = JSON.parse(s || '{}'); } catch (_) { b = { raw: s }; } res({ status: x.statusCode, body: b }); });
      });
      q.on('error', e => res({ status: 0, body: { error: e.message } }));
      q.end();
    });

    /* ═══ 1. Who may read it ═══════════════════════════════════════ */
    console.log('\nthe list is for staff');
    let r = await call('/api/referrals/admin');
    ok('with no token it is refused', r.status === 401 && !r.body.referrals, `HTTP ${r.status}`);
    r = await call('/api/referrals/admin', INVESTOR);
    ok('an investor is refused', r.status === 403 && !r.body.referrals && !r.body.totals,
       `HTTP ${r.status} ${JSON.stringify(r.body).slice(0, 120)}`);
    r = await call('/api/referrals/admin?summary=1', INVESTOR);
    ok('and refused the totals too', r.status === 403 && !r.body.totals, `HTTP ${r.status}`);
    r = await call('/api/referrals/admin', STAFF);
    ok('a member of staff who holds the Admin Console can read it, whatever their role says', r.status === 200 && Array.isArray(r.body.referrals), `HTTP ${r.status}`);
    r = await call('/api/referrals/admin', NO_CONSOLE);
    ok('one who does not is refused — it names clients', r.status === 403 && !r.body.referrals && !r.body.totals, `HTTP ${r.status}`);
    r = await call('/api/referrals/admin?summary=1', NO_CONSOLE);
    ok('  and refused the totals too', r.status === 403 && !r.body.totals, `HTTP ${r.status}`);
    r = await call('/api/referrals/admin', ADMIN);
    ok('and so can an administrator', r.status === 200 && Array.isArray(r.body.referrals), `HTTP ${r.status}`);
    const rep = r.body;
    const byId = Object.fromEntries((rep.referrals || []).map(x => [x.id, x]));

    /* The investor's own view is the same file. It names the people they
       invited and says whether each invested — and nothing else. */
    r = await call('/api/referrals/my', INVESTOR);
    const mine = (r.body.referrals || [])[0] || {};
    /* One, not two: the investor's page, their points and their quest all
       count a code typed exactly as issued, as they did before this. The web
       sign-up form upper-cases the code, so the two counts part company only
       for a record edited by hand or brought in from elsewhere — and changing
       one of those three without the other two would have the investor's page
       claim points the sign-up path never awarded. */
    ok('an investor still sees their own referrals, counted as before', r.status === 200 && r.body.total === 1, `HTTP ${r.status}, total ${r.body.total}`);
    ok('and still no amounts, emails or client numbers in them',
       same(Object.keys(mine).sort(), ['firstName', 'invested', 'joinedAt', 'lastName', 'status']),
       `keys: ${Object.keys(mine).join(', ')}`);

    /* ═══ 2. Who was referred ══════════════════════════════════════ */
    console.log('\nit lists everyone who signed up with a code');
    const ids = (rep.referrals || []).map(x => x.id);
    ok('all eight of them', same([...ids].sort(), ['RF-1', 'RF-2', 'RF-3', 'RF-4', 'RF-5', 'RF-9', 'RF-F', 'RF-X']), ids.join(', '));
    ok('and not the three with an empty, absent or blank code',
       !ids.some(i => ['RF-6', 'RF-7', 'RF-8'].includes(i)), ids.join(', '));
    ok('nor the referrers themselves', !ids.some(i => ['RF-A', 'RF-B', 'RF-C'].includes(i)));
    ok('newest first', same(ids, ['RF-F', 'RF-X', 'RF-5', 'RF-4', 'RF-3', 'RF-2', 'RF-1', 'RF-9']), ids.join(', '));
    ok('with the name, email and date an operator needs',
       byId['RF-1'] && byId['RF-1'].firstName === 'Lerato' && byId['RF-1'].lastName === 'Dube'
       && byId['RF-1'].email === 'rf-1@example.test' && String(byId['RF-1'].joinedAt).startsWith('2026-02-'),
       JSON.stringify(byId['RF-1']));
    ok('an archived client is still listed, and marked', byId['RF-3'] && byId['RF-3'].archived === true && byId['RF-1'].archived === false);
    ok('the FICA status travels with them', byId['RF-2'] && byId['RF-2'].status === 'pending_fica', byId['RF-2'] && byId['RF-2'].status);

    /* ═══ 3. By whom ═══════════════════════════════════════════════ */
    console.log('\nand names who referred each of them');
    const who = id => byId[id] && byId[id].referrer && byId[id].referrer.id;
    ok('a code typed as issued finds its owner', who('RF-1') === 'RF-A' && who('RF-3') === 'RF-B', `${who('RF-1')}, ${who('RF-3')}`);
    ok('with the referrer\'s name, email and code',
       byId['RF-1'] && same(byId['RF-1'].referrer, { id: 'RF-A', firstName: 'Thandi', lastName: 'Mokoena', email: 'rf-a@example.test', code: 'SVCTHANDI1' }),
       JSON.stringify(byId['RF-1'] && byId['RF-1'].referrer));
    ok('a code typed in lower case with spaces round it still does', who('RF-2') === 'RF-A', String(who('RF-2')));
    ok('and is shown as it was typed, less the spaces', byId['RF-2'] && byId['RF-2'].codeUsed === 'svcthandi1', byId['RF-2'] && JSON.stringify(byId['RF-2'].codeUsed));
    ok('a code that is nobody\'s is listed with no referrer',
       byId['RF-4'] && byId['RF-4'].referrer === null && byId['RF-4'].codeUsed === 'FACEBOOK', JSON.stringify(byId['RF-4']));
    ok('a record carrying its own code referred itself to no one', byId['RF-9'] && byId['RF-9'].referrer === null, JSON.stringify(byId['RF-9'] && byId['RF-9'].referrer));

    /* ═══ 4. Did they invest ═══════════════════════════════════════ */
    console.log('\n"invested" is counted from the investments');
    ok('two holdings, a reinvestment and a cancellation are two investments',
       byId['RF-1'] && byId['RF-1'].investments === 2 && byId['RF-1'].invested === true, JSON.stringify(byId['RF-1']));
    ok('worth R7 500,00 of new capital — not R10 000,00 with the reinvestment, nor R17 499,00 with the cancellation',
       byId['RF-1'] && byId['RF-1'].capitalInvested === 7500, String(byId['RF-1'] && byId['RF-1'].capitalInvested));
    ok('dated from the first of them', byId['RF-1'] && String(byId['RF-1'].firstInvestedAt).startsWith('2026-02-'), String(byId['RF-1'] && byId['RF-1'].firstInvestedAt));
    ok('a holding counts though total_invested was never written', byId['RF-3'] && byId['RF-3'].invested === true && byId['RF-3'].capitalInvested === 10000);
    ok('a running total with no investment behind it does not',
       byId['RF-2'] && byId['RF-2'].invested === false && byId['RF-2'].capitalInvested === 0 && byId['RF-2'].firstInvestedAt === null,
       JSON.stringify(byId['RF-2']));

    /* ═══ 5. The totals, and the ranking ═══════════════════════════ */
    console.log('\nthe totals add up to the list');
    ok('eight referred, four matched, four not, two invested, R17 500,00, two referrers',
       same(rep.totals, { referred: 8, matched: 4, unmatched: 4, invested: 2, capitalInvested: 17500, referrers: 2 }),
       JSON.stringify(rep.totals));
    r = await call('/api/referrals/admin?summary=1', STAFF);
    ok('the card\'s summary is the same totals', same(r.body.totals, rep.totals), JSON.stringify(r.body.totals));
    ok('and carries no list of clients', !('referrals' in r.body) && !('referrers' in r.body), Object.keys(r.body).join(', '));

    const refA = (rep.referrers || []).find(x => x.id === 'RF-A') || {};
    const refB = (rep.referrers || []).find(x => x.id === 'RF-B') || {};
    ok('each referrer is counted once, with their clients',
       (rep.referrers || []).length === 2 && refA.referred === 2 && refB.referred === 2, JSON.stringify(rep.referrers));
    ok('how many of those invested, and how much', refA.invested === 1 && refA.capitalInvested === 7500 && refB.invested === 1 && refB.capitalInvested === 10000,
       JSON.stringify([refA, refB]));
    ok('and when the latest one joined', String(refA.lastReferralAt).startsWith('2026-03-') && String(refB.lastReferralAt).startsWith('2026-06-'),
       `${refA.lastReferralAt} / ${refB.lastReferralAt}`);
    ok('an investor whose code nobody used is not in the ranking', !(rep.referrers || []).some(x => x.id === 'RF-C'));
    /* Level on referrals and on conversions, so capital decides. */
    ok('level on count and conversions, the larger capital ranks first',
       same((rep.referrers || []).map(x => x.id), ['RF-B', 'RF-A']), (rep.referrers || []).map(x => x.id).join(', '));
    await db.query(`UPDATE investors SET referred_by = 'SVCTHANDI1' WHERE id = 'RF-4'`);
    r = await call('/api/referrals/admin', ADMIN);
    ok('and more referrals outrank more capital', same((r.body.referrers || []).map(x => `${x.id}:${x.referred}`), ['RF-A:3', 'RF-B:2']),
       JSON.stringify((r.body.referrers || []).map(x => `${x.id}:${x.referred}`)));
    await db.query(`UPDATE investors SET referred_by = 'FACEBOOK' WHERE id = 'RF-4'`);

    ok('the codes that are nobody\'s are grouped without regard to case, commonest first',
       (rep.unmatchedCodes || []).length === 3 && rep.unmatchedCodes[0].count === 2 && rep.unmatchedCodes[0].code.toUpperCase() === 'FACEBOOK',
       JSON.stringify(rep.unmatchedCodes));

    /* ═══ 6. The console ═══════════════════════════════════════════ */
    console.log('\nthe card opens it');
    const card = (ADMIN_HTML.match(/<div class="stat-card stat-card--[^>]*>(?:(?!<div class="stat-card stat-card--)[\s\S])*?id="an-referrals"[\s\S]*?Referred Investors<\/div><\/div>/) || [''])[0];
    ok('the Referred Investors card is still on the Analytics view', card.length > 0);
    ok('pressing it opens the referral list', /onclick="openReferralsPanel\(\)"/.test(card), card.slice(0, 200));
    ok('and no longer the whole client list', !/navigate\('investors'/.test(card), card.slice(0, 200));
    ok('it can be reached from the keyboard', /tabindex="0"/.test(card) && /onkeydown="[^"]*openReferralsPanel\(\)/.test(card));
    const loader = code(ADMIN_JS);
    ok('the count on the card is asked of the server',
       /API\._fetch\('GET', 'referrals\/admin', null, \{ summary: 1 \}\)\s*\.then\(r => \{ refEl\.textContent = Number\(r\.totals\.referred\)/.test(loader),
       'it was counted from STATE.investors, which holds only the clients this session has loaded');

    if (!CHROME) {
      ok('a headless browser is available to open the panel', false,
         'none found — nothing the operator sees has been checked');
      throw new Error('no browser');
    }
    const { chromium } = require('playwright');
    browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });

    const open = async (token, width = 1280, height = 900) => {
      const page = await browser.newPage({ viewport: { width, height } });
      const errors = [];
      page.on('pageerror', e => errors.push(String(e.message)));
      /* A failure inside an async handler is an unhandled rejection, which
         is not a pageerror: without this the panel can die halfway through
         drawing and the page reports nothing wrong. */
      await page.addInitScript(() => window.addEventListener('unhandledrejection',
        e => console.error('unhandled: ' + ((e.reason && e.reason.stack) || e.reason))));
      page.on('console', m => { if (m.type() === 'error' && /unhandled: /.test(m.text())) errors.push(m.text()); });
      /* Auth.getToken wants a token of the right shape with a future expiry.
         This one is real: the route behind the panel checks it. */
      await page.addInitScript(t => {
        try {
          localStorage.setItem('svc_token', t);
          localStorage.setItem('svc_user', JSON.stringify({ id: 'EMP-RF-ADM', email: 'x@svcapital.co.za', role: 'admin', first_name: 'Check' }));
        } catch (_) {}
      }, token);
      await page.route('**/*', route => route.request().url().startsWith(BASE) ? route.continue()
        : route.fulfill({ status: 200, contentType: /\.js(\?|$)/.test(route.request().url()) ? 'application/javascript' : 'text/css', body: '' }));
      await page.goto(`${BASE}/__harness.html`, { waitUntil: 'load' });
      await page.waitForFunction(() => typeof openReferralsPanel === 'function', { timeout: 15000 }).catch(() => {});
      /* The record screen is a different part of the console; what matters
         here is that the right client is handed to it. */
      await page.evaluate(() => {
        window.__opened = [];
        window.viewInvestor = id => window.__opened.push(id);
        STATE.investors = [{ id: 'RF-1', first_name: 'Lerato', last_name: 'Dube' }];
      });
      return { page, errors };
    };
    const snap = page => page.evaluate(() => {
      const t = s => (s || '').replace(/\s+/g, ' ').trim();
      const rowsOf = sel => [...document.querySelectorAll(sel + ' tbody tr')].map(tr => ({
        id: tr.dataset.referredId || tr.dataset.referrerId, cells: [...tr.cells].map(c => t(c.innerText)) }));
      return {
        open: document.getElementById('referralsModal').classList.contains('open'),
        text: t(document.getElementById('referralsBody').innerText),
        clients: rowsOf('#referralsClientsTable'), referrers: rowsOf('#referralsReferrersTable'),
        card: t(document.getElementById('an-referrals').textContent),
        note: t((document.getElementById('referralsFilterNote') || {}).innerText),
      };
    });

    {
      const { page, errors } = await open(ADMIN);
      /* As the console writes it — R 7 500,00 — with its non-breaking
         spaces made ordinary ones, as snap() does to everything it reads. */
      const money = v => page.evaluate(n => Utils.rand(n).replace(/\s+/g, ' '), v);
      const cardBefore = await page.evaluate(() => document.getElementById('an-referrals').textContent.trim());
      await page.click('#an-referrals');
      await page.waitForSelector('#referralsClientsTable tbody tr', { timeout: 10000 }).catch(() => {});
      let s = await snap(page);
      ok('pressing the card opens the panel', s.open && s.clients.length > 0, `open ${s.open}, ${s.clients.length} rows ${errors.join(' | ')}`);
      ok('one row for each referred client', s.clients.length === 8 && same(s.clients.map(x => x.id), ids),
         s.clients.map(x => x.id).join(', '));
      ok('the card now shows the server\'s count, not the cache\'s', cardBefore === '—' && s.card === '8', `was "${cardBefore}", now "${s.card}"`);

      /* SHOT_DIR=/some/dir saves what the operator sees at each step, for a
         person to look at. Assertions do not notice an ugly page. */
      const shot = async name => { if (process.env.SHOT_DIR) await page.screenshot({ path: path.join(process.env.SHOT_DIR, name + '.png') }); };
      await shot('referrals-clients');

      console.log('\neach client has their referrer beside them');
      const row = id => (s.clients.find(x => x.id === id) || { cells: [] }).cells;
      ok('the client: name, number and email', /Lerato Dube/.test(row('RF-1')[0]) && /RF-1/.test(row('RF-1')[0]) && /rf-1@example\.test/.test(row('RF-1')[0]), row('RF-1')[0]);
      ok('the referrer: name, number, email, and the code used',
         /Thandi Mokoena/.test(row('RF-1')[4]) && /RF-A/.test(row('RF-1')[4]) && /rf-a@example\.test/.test(row('RF-1')[4]) && /SVCTHANDI1/.test(row('RF-1')[4]),
         row('RF-1')[4]);
      ok('a surname with an apostrophe arrives whole', /Sipho O'Brien/.test(row('RF-3')[4]), row('RF-3')[4]);
      ok('the lower-case code is credited to its owner', /Thandi Mokoena/.test(row('RF-2')[4]) && /svcthandi1/.test(row('RF-2')[4]), row('RF-2')[4]);
      ok('an unmatched code is called unmatched, and shown', /Unmatched/i.test(row('RF-4')[4]) && /FACEBOOK/.test(row('RF-4')[4]), row('RF-4')[4]);
      ok('what they invested, in rand', row('RF-1')[3].includes(await money(7500)) && /2 investments/.test(row('RF-1')[3]), row('RF-1')[3]);
      ok('or that they have not', /Not yet/.test(row('RF-2')[3]), row('RF-2')[3]);
      ok('an archived client says so', /Archived/.test(row('RF-3')[2]) && !/Archived/.test(row('RF-1')[2]), row('RF-3')[2]);
      ok('the four figures across the top are the totals',
         /Referred clients 8 /i.test(s.text) && /Have invested 2 25% of those referred/i.test(s.text)
         && new RegExp('Capital they invested ' + (await money(17500)).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ' ', 'i').test(s.text)
         && /Investors who referred 2 /i.test(s.text), s.text.slice(0, 260));
      ok('and the codes that are nobody\'s are pointed out', /4 of these used a code that matches no other investor/.test(s.text) && /FACEBOOK × 2/i.test(s.text),
         s.text.slice(200, 520));

      console.log('\na name is text');
      const x = await page.evaluate(() => ({
        fired: !!window.__XSS,
        imgs: document.querySelectorAll('#referralsBody img').length,
        bolds: document.querySelectorAll('#referralsBody b').length,
      }));
      ok('markup in a client\'s name is shown, not run', !x.fired && x.imgs === 0 && row('RF-X')[0].includes('<img src=x'), JSON.stringify(x) + ' ' + row('RF-X')[0]);
      ok('and markup in the code they typed', x.bolds === 0 && row('RF-X')[4].includes('<b>BOLD</b>') && s.text.includes('<b>BOLD</b> × 1'), row('RF-X')[4]);

      console.log('\nit can be searched');
      const type = async q => { await page.fill('#referralsSearch', q); await page.waitForTimeout(80); s = await snap(page); };
      await type('lerato');
      ok('by the client\'s name', same(s.clients.map(c => c.id), ['RF-1']), s.clients.map(c => c.id).join(', '));
      await type("o'brien");
      ok('by the referrer\'s name — apostrophe and all', same(s.clients.map(c => c.id).sort(), ['RF-3', 'RF-F']), s.clients.map(c => c.id).join(', '));
      await type('FACEbook');
      ok('by the code, whatever the case', same(s.clients.map(c => c.id).sort(), ['RF-4', 'RF-5']), s.clients.map(c => c.id).join(', '));
      await type('rf-2@example');
      ok('by email', same(s.clients.map(c => c.id), ['RF-2']), s.clients.map(c => c.id).join(', '));
      ok('and the search box keeps what was typed while the table redraws',
         await page.evaluate(() => document.activeElement && document.activeElement.id === 'referralsSearch' && document.activeElement.value === 'rf-2@example'));
      await type('nobody-at-all');
      ok('a search that finds nothing says so', s.clients.length === 0 && /Nothing matches that search/.test(s.text), s.text.slice(-80));
      await type('');
      ok('clearing it brings everyone back', s.clients.length === 8);

      console.log('\nand turned round: who is bringing people in');
      await page.click('[data-ref-act="tab"][data-ref-tab="referrers"]');
      s = await snap(page);
      await shot('referrals-by-referrer');
      ok('one row per referrer, the strongest first', same(s.referrers.map(x => x.id), ['RF-B', 'RF-A']), s.referrers.map(x => x.id).join(', '));
      const a = (s.referrers.find(x => x.id === 'RF-A') || { cells: [] }).cells;
      ok('with their code, how many they referred, how many invested and the conversion',
         /Thandi Mokoena/.test(a[0]) && a[1] === 'SVCTHANDI1' && a[2] === '2' && a[3] === '1' && a[4] === '50%', a.join(' | '));
      ok('and the capital their referrals brought', a[5] === await money(7500), a[5]);
      await page.click('tr[data-referrer-id="RF-A"] [data-ref-act="theirs"]');
      s = await snap(page);
      await shot('referrals-see-who');
      ok('"See who" shows that referrer\'s clients and only theirs', same(s.clients.map(c => c.id).sort(), ['RF-1', 'RF-2']), s.clients.map(c => c.id).join(', '));
      ok('and says whose they are', /2 clients referred by Thandi Mokoena/.test(s.note), s.note);

      console.log('\nwhat is on screen can be taken away');
      let csv = await page.evaluate(() => _refCSV('clients'));
      let lines = csv.text.split('\n');
      ok('the export is the filtered list, not the whole one', csv.count === 2 && lines.length === 3 && /RF-1/.test(csv.text) && !/RF-3/.test(csv.text), `${csv.count} rows`);
      await page.click('[data-ref-act="clear"]');
      s = await snap(page);
      ok('"Show everyone" lifts the filter', s.clients.length === 8 && !s.note, `${s.clients.length} rows`);
      csv = await page.evaluate(() => _refCSV('clients'));
      lines = csv.text.split('\n');
      ok('every client, under a header that names the referrer columns',
         csv.count === 8 && lines.length === 9 && /^Referred client,Client number,Email,Joined,/.test(lines[0]) && /Referred by,Referrer client number,Referrer email$/.test(lines[0]), lines[0]);
      const l1 = lines.find(l => /,RF-1,/.test(l)) || '';
      ok('a row carries the client, what they invested and who referred them',
         l1 === 'Lerato Dube,RF-1,rf-1@example.test,2026-02-10,verified,no,yes,2,7500.00,2026-02-20,SVCTHANDI1,Thandi Mokoena,RF-A,rf-a@example.test', l1);
      ok('an unmatched code is marked as one', /,FACEBOOK,UNMATCHED,,$/.test(lines.find(l => /,RF-4,/.test(l)) || ''), lines.find(l => /,RF-4,/.test(l)));
      const lf = lines.find(l => /,RF-F,/.test(l)) || '';
      ok('a name that is a formula is handed to the spreadsheet as text', lf.startsWith(`"'=HYPERLINK(""http://x.test"",""Click"") Sheet",RF-F,`), lf.slice(0, 70));
      csv = await page.evaluate(() => _refCSV('referrers'));
      ok('the ranking exports too', csv.count === 2 && /^Referrer,Client number,Email,Referral code,Clients referred,/.test(csv.text)
         && csv.text.includes("Sipho O'Brien,RF-B,rf-b@example.test,SVCSIPHO22,2,1,10000.00,2026-06-25"), csv.text);
      const dl = page.waitForEvent('download', { timeout: 5000 }).catch(() => null);
      await page.click('[data-ref-act="csv"]');
      const file = await dl;
      ok('the Export button downloads a dated .csv', !!file && /^referred-clients-\d{4}-\d{2}-\d{2}\.csv$/.test(file.suggestedFilename()), file && file.suggestedFilename());

      console.log('\na row opens the client');
      await page.click('tr[data-referred-id="RF-4"] [data-ref-act="open"]');
      await page.waitForTimeout(150);
      let o = await page.evaluate(() => ({ opened: window.__opened.slice(), open: document.getElementById('referralsModal').classList.contains('open'),
        toast: [...document.querySelectorAll('.toast')].map(e => e.innerText).join(' | ') }));
      ok('a client this session has not loaded is not silently ignored', o.opened.length === 0 && o.open && /RF-4/.test(o.toast) && /Clients/.test(o.toast), JSON.stringify(o));
      await page.click('tr[data-referred-id="RF-1"] [data-ref-act="open"]');
      await page.waitForTimeout(150);
      o = await page.evaluate(() => ({ opened: window.__opened.slice(), open: document.getElementById('referralsModal').classList.contains('open') }));
      ok('one that is loaded opens their record, and the panel gets out of the way', same(o.opened, ['RF-1']) && !o.open, JSON.stringify(o));

      console.log('\nand it can be read');
      await page.click('#an-referrals');
      await page.waitForSelector('#referralsClientsTable tbody tr', { timeout: 10000 }).catch(() => {});
      const look = await page.evaluate(() => {
        const painted = n => {
          for (let e = n; e && e !== document.documentElement; e = e.parentElement) {
            const cs = getComputedStyle(e);
            if (cs.backgroundImage && cs.backgroundImage !== 'none') return 'image';
            if (cs.backgroundColor && cs.backgroundColor !== 'rgba(0, 0, 0, 0)' && cs.backgroundColor !== 'transparent') return cs.backgroundColor;
          }
          return getComputedStyle(document.body).backgroundColor;
        };
        const invisible = [];
        document.querySelectorAll('#referralsBody *').forEach(n => {
          if (![...n.childNodes].some(c => c.nodeType === 3 && c.textContent.trim())) return;
          if (getComputedStyle(n).color === painted(n)) invisible.push(n.innerText.slice(0, 30));
        });
        const head = getComputedStyle(document.querySelector('#referralsClientsTable thead')).backgroundColor;
        const modal = document.querySelector('#referralsModal .modal').getBoundingClientRect();
        return { invisible, head, modalW: modal.width, vw: innerWidth,
                 pageOver: document.documentElement.scrollWidth - document.documentElement.clientWidth };
      });
      ok('no text is the colour of what is behind it', look.invisible.length === 0, look.invisible.join(' | '));
      ok('the header row that stays put has a background to stay put on', look.head !== 'rgba(0, 0, 0, 0)' && look.head !== 'transparent', look.head);
      ok('the panel fits the window', look.modalW <= look.vw && look.pageOver <= 0, JSON.stringify(look));
      ok('the page raised no errors', errors.length === 0, errors.join(' | '));
      await page.close();
    }

    /* ── On a phone-width window, for whoever checks it on the way in ── */
    {
      const { page } = await open(ADMIN, 390, 780);
      await page.click('#an-referrals');
      await page.waitForSelector('#referralsClientsTable tbody tr', { timeout: 10000 }).catch(() => {});
      const m = await page.evaluate(() => {
        const modal = document.querySelector('#referralsModal .modal').getBoundingClientRect();
        const wrap = document.getElementById('referralsClientsTable').parentElement;
        const box = document.querySelector('#referralsModal .modal');
        /* Wider than its box AND allowed to scroll there. The first alone is
           true of a table that simply spills out of it — which is what this
           asserted at first, and a table with its scrolling removed passed. */
        return { w: modal.width, left: modal.left, vw: innerWidth,
                 scrolls: wrap.scrollWidth > wrap.clientWidth && /auto|scroll/.test(getComputedStyle(wrap).overflowX),
                 panelSpill: box.scrollWidth - box.clientWidth,
                 lastCell: (() => { const c = document.querySelector('#referralsClientsTable tbody tr td:last-child').getBoundingClientRect(); return c.width; })(),
                 over: document.documentElement.scrollWidth - document.documentElement.clientWidth };
      });
      ok('at the width of a phone the panel stays inside the screen', m.left >= 0 && m.left + m.w <= m.vw + 1 && m.over <= 0, JSON.stringify(m));
      ok('and the table scrolls sideways within it instead of being cut off', m.scrolls, JSON.stringify(m));
      ok('without the panel itself sliding sideways', m.panelSpill <= 0, JSON.stringify(m));
      ok('and the referrer column keeps a readable width', m.lastCell >= 150, JSON.stringify(m));
      await page.close();
    }

    /* ── A member of staff who is not an administrator ── */
    {
      const { page } = await open(STAFF);
      await page.click('#an-referrals');
      await page.waitForSelector('#referralsClientsTable tbody tr', { timeout: 10000 }).catch(() => {});
      ok('a Marketing login sees the same list', (await snap(page)).clients.length === 8);
      await page.close();
    }

    /* ── When it cannot be loaded ── */
    console.log('\nwhen the list cannot be loaded, it says so');
    {
      breakIt = true;
      const { page } = await open(ADMIN);
      await page.click('#an-referrals');
      await page.waitForSelector('[data-ref-act="reload"]', { timeout: 10000 }).catch(() => {});
      let s = await snap(page);
      ok('the panel says it could not be loaded, and why', /could not be loaded/i.test(s.text) && /not answering/i.test(s.text), s.text);
      ok('and does not put a count on the card that it did not get', s.card === '—', s.card);
      breakIt = false;
      await page.click('[data-ref-act="reload"]');
      await page.waitForSelector('#referralsClientsTable tbody tr', { timeout: 10000 }).catch(() => {});
      s = await snap(page);
      ok('"Try again" loads it once the server answers', s.clients.length === 8, `${s.clients.length} rows`);
      await page.close();
    }

    /* ── When the route's own query fails ──
       The gate above stands in for a server that is down. This is the route
       itself meeting a database error: it has to say so with a 500, because
       an empty list would read as "nobody has been referred", and it has to
       keep the database's own words to the log. */
    {
      const routePool = require(path.join(ROOT, 'server/db/pool'));
      const real = routePool.query;
      routePool.query = async (...a) => {
        if (/FROM investors i\b/.test(String(a[0] && a[0].text || a[0]))) throw new Error('relation "secret_table" does not exist');
        return real.apply(routePool, a);
      };
      const quiet = console.error; console.error = () => {};
      try { r = await call('/api/referrals/admin', ADMIN); }
      finally { routePool.query = real; console.error = quiet; }
      ok('a database error is a 500, not an empty list', r.status === 500 && !r.body.referrals && !r.body.totals, `HTTP ${r.status} ${JSON.stringify(r.body).slice(0, 120)}`);
      ok('and the database\'s own message stays out of the response', !!r.body.error && !/secret_table|relation/.test(JSON.stringify(r.body)), JSON.stringify(r.body));
    }

    /* ── Before anybody has referred anybody ── */
    console.log('\nand with no referrals at all');
    {
      await db.query(`UPDATE investors SET referred_by = NULL WHERE id LIKE 'RF-%'`);
      r = await call('/api/referrals/admin', ADMIN);
      ok('the report is empty rather than broken',
         r.status === 200 && same(r.body.totals, { referred: 0, matched: 0, unmatched: 0, invested: 0, capitalInvested: 0, referrers: 0 })
         && same(r.body.referrals, []) && same(r.body.referrers, []) && same(r.body.unmatchedCodes, []), JSON.stringify(r.body).slice(0, 200));
      const { page, errors } = await open(ADMIN);
      await page.click('#an-referrals');
      await page.waitForFunction(() => /referral code yet/.test(document.getElementById('referralsBody').innerText), { timeout: 10000 }).catch(() => {});
      const s = await snap(page);
      ok('the panel says nobody has signed up with a code yet', /Nobody has signed up with a referral code yet/.test(s.text), s.text);
      ok('the card reads 0', s.card === '0', s.card);
      ok('and nothing threw', errors.length === 0, errors.join(' | '));
      await page.close();
    }
  } catch (e) {
    if (!e || e.message !== 'no browser') ok('the check ran to the end', false, (e && e.stack) || String(e));
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (srv) srv.close();
    await db.query(`DELETE FROM investments WHERE investor_id LIKE 'RF-%'`).catch(() => {});
    await db.query(`DELETE FROM investors WHERE id LIKE 'RF-%'`).catch(() => {});
    await db.query(`DELETE FROM employees WHERE id LIKE 'EMP-RF-%'`).catch(() => {});
    await db.query(`DELETE FROM users WHERE email = 'rf-investor@example.test'`).catch(() => {});
    await db.end().catch(() => {});
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();

/* The card and the panel exactly as admin/index.html has them, with the
   console's own styles and scripts. Cut from the real page rather than
   rewritten here, so that a change to either is a change to what is tested. */
function harness() {
  const cardHtml = (ADMIN_HTML.match(/<div class="stat-card stat-card--[^>]*>(?:(?!<div class="stat-card stat-card--)[\s\S])*?id="an-referrals"[\s\S]*?Referred Investors<\/div><\/div>/) || [''])[0];
  const from = ADMIN_HTML.indexOf('<div class="modal-overlay" id="referralsModal"');
  const to   = ADMIN_HTML.indexOf('<div class="modal-overlay" id="pushSubscribersModal"');
  const modal = from > 0 && to > from ? ADMIN_HTML.slice(from, to) : '';
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="/css/admin.css">
<link rel="stylesheet" href="/css/admin-premium.css">
<link rel="stylesheet" href="/css/admin-v2.css">
</head><body>
<div class="view active" id="view-analytics" style="padding:24px"><div class="stats-row">${cardHtml}</div></div>
${modal}
<script>window.StaffAuth={guard:()=>true,injectWidget(){},logout(){},setSession(){},clearSession(){}};<\/script>
<script src="/js/api.js"><\/script>
<script src="/admin/js/admin.js"><\/script>
</body></html>`;
}
