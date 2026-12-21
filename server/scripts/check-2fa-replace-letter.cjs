#!/usr/bin/env node
/* The letter to clients whose two-factor key was sent out goes to the right
 * people, once, from production only — and is not a letter a fraudster could
 * have written.
 *
 * The portal asks these clients to replace their key when they next open it
 * (check-2fa-replace.cjs). A client who does not sign in is not asked, so
 * the directors chose to write to them too: fourteen people, on
 * 21 December 2026.
 *
 * It is sent by the server as it starts. A letter to real clients about
 * their security, sent by a machine with nobody watching, has more ways to
 * go wrong than most things here, and each is asserted against a real
 * database:
 *
 *  - TO THE WRONG PEOPLE: only a client with two-factor on, a key from
 *    before the fix, and an open account. Not staff, not a client who has
 *    already replaced it, not one who turned it on since.
 *  - TWICE: a restart, a second server starting alongside, a redeploy.
 *  - FROM THE WRONG PLACE: staging, Future Developments, a laptop, a check.
 *  - TO EVERYBODY: a mistake in the question that lists them.
 *  - SAYING THE WRONG THING: it asks somebody to sign in and change a
 *    security setting, which is what a phishing email asks. It carries no
 *    link and says so; it holds no key, no code and nothing personal beyond
 *    a first name.
 *
 * Run: node server/scripts/check-2fa-replace-letter.cjs   (needs DATABASE_URL)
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

let db = null;
(async () => {
  try {

  const SVC = read('server/services/totpReplaceNotice.js');
  const INDEX = read('server/index.js');
  const TABLES = read('server/routes/tables.js');

  console.log('how it is wired');
  {
    ok('it runs when the server starts, and is not waited for', /require\('\.\/services\/totpReplaceNotice'\)\s*\.run\(\{[^}]*sendTotpReplaceNotice\(u\)[^}]*\}\)\s*\.catch\(/.test(INDEX) && !/await require\('\.\/services\/totpReplaceNotice'\)/.test(INDEX));
    ok('…after the database has been set up, so the columns exist', INDEX.indexOf('await autoSetup()') > 0 && INDEX.indexOf('await autoSetup()') < INDEX.indexOf("require('./services/totpReplaceNotice')"));
    ok('nothing else in the server sends it', fs.readdirSync(path.join(ROOT, 'server/routes')).concat(fs.readdirSync(path.join(ROOT, 'server/jobs')).map(f => '../jobs/' + f))
       .filter(f => f.endsWith('.js')).every(f => !/sendTotpReplaceNotice|totpReplaceNotice/.test(read('server/routes/' + f))));
    ok('no address is written to the server log', !/log\([^)]*\$\{[^}]*email/.test(SVC) && !/console\.log\([^)]*u\.email/.test(SVC));
    const protectedSet = (TABLES.match(/const ALWAYS_PROTECTED_COLS = new Set\(\[([\s\S]*?)\]\)/) || ['', ''])[1];
    ok('neither date can be written through the table API', /'totp_set_at'/.test(protectedSet) && /'totp_replace_emailed_at'/.test(protectedSet));
  }

  /* ═══ the letter itself ═══════════════════════════════════════════════ */
  console.log('\nthe letter');
  process.env.JWT_SECRET = process.env.JWT_SECRET || 'check-only-not-a-real-secret';
  delete process.env.RESEND_API_KEY;
  db = process.env.DATABASE_URL ? new Pool({ connectionString: process.env.DATABASE_URL }) : null;
  const email = require(path.join(ROOT, 'server/services/email.js'));
  const notice = require(path.join(ROOT, 'server/services/totpReplaceNotice.js'));

  /* What would be handed to the mail provider, without a mail provider. */
  const realFetch = global.fetch;
  const outbox = [];
  global.fetch = async (url, opts) => {
    if (String(url).includes('api.resend.com')) { outbox.push(JSON.parse(opts.body)); return { ok: true, status: 200, json: async () => ({ id: 'check-' + outbox.length }) }; }
    return realFetch(url, opts);
  };
  process.env.RESEND_API_KEY = 're_check_only';
  let sent = await email.sendTotpReplaceNotice({ email: 'nomsa@example.test', first_name: 'Nomsa' });
  const m = outbox[0] || {};
  ok('it is sent, and says whether it went', sent === true && outbox.length === 1);
  ok('to the client, and to nobody else', JSON.stringify(m.to) === JSON.stringify(['nomsa@example.test']) && !m.cc && !m.bcc);
  ok('the subject says what is being asked', m.subject === 'Please set up two-factor authentication again on your SV Capital account' && m.subject === email.TOTP_REPLACE_SUBJECT);
  const html = m.html || '', text = m.text || '';
  const body = html.slice(html.indexOf('<div class="bdy">'));
  ok('it greets them by first name', /Dear Nomsa,/.test(html) && /^Dear Nomsa,/.test(text));
  ok('it says what happened, plainly', /drawn for us by an outside service/.test(html) && /sent outside SV Capital/.test(html) && /21 December 2026/.test(html));
  ok('it says what that means, without alarm and without pretending', /still needs your password as well as a code/.test(html) && /should be replaced/.test(html));
  ok('it lists the five steps', (body.match(/<strong>\d\.<\/strong>/g) || []).length === 5 && /Profile, then Security/.test(html) && /old backup codes stop working/.test(html) && /Delete the old SV Capital entry/.test(html));
  const month = new Date().toLocaleDateString('en-ZA', { month: 'short', year: 'numeric', timeZone: 'Africa/Johannesburg' });
  ok('it names the new entry the way the portal does', html.includes(`\u201C${month}\u201D`), month);
  ok('it says they will be signed out elsewhere', /signed out on any other device/.test(html));

  /* Not a letter a fraudster could have written. */
  const anchors = body.match(/<a\b[^>]*>/gi) || [];
  ok('there is no link in it at all', anchors.length === 0 && !/href=/i.test(body), anchors.join(' '));
  ok('…nor a web address written out for a mail program to turn into one', !/https?:\/\//i.test(body.replace(/<img[^>]*>/g, '')) && !/platform\.svcapital|svcapital\.co\.za\//i.test(body.replace(/support@svcapital\.co\.za/g, '')) && !/https?:\/\/|www\./i.test(text));
  ok('…nor a button', !/class="btn"/.test(body));
  ok('it says so, and says what we will never ask for', /deliberately not included a sign-in link/.test(html) && /never ask you for your password, your codes or your backup codes/.test(html) && /deliberately not included a sign-in link/.test(text));
  ok('it gives one way to reach us', (html.match(/support@svcapital\.co\.za/g) || []).length === 1);
  ok('it holds no key, no code and no account detail', !/[A-Z2-7]{32}/.test(html + text) && !/\b\d{6}\b/.test(text.replace(/21 December 2026/g, '')) && !/SVC-[A-Z0-9]{6}/.test(html));
  ok('the plain-text copy says the same things', ['outside service', 'What'.toUpperCase(), 'backup codes', 'support@svcapital.co.za', 'The SV Capital Team'].every(t => text.includes(t)) && (text.match(/^\d\. /gm) || []).length === 5);
  ok('it is signed, and carries the licence number', /The SV Capital Team/.test(html) && /FSP 52449/.test(html));
  ok('it is logged under its own type, so staff can find who it went to', m && /type: 'totp_replace_notice'/.test(read('server/services/email.js')));

  /* Every other message keeps its footer link; only this one loses it. */
  outbox.length = 0;
  await email.sendLoginAlert({ email: 'nomsa@example.test', first_name: 'Nomsa' }, { ip: '1.2.3.4', time: new Date().toISOString() });
  ok('other messages are unchanged — the footer link is dropped for this one only', outbox.length === 1 && /<div class="ftr">[^<]*SV Capital \(Pty\) Ltd[^<]*<a href=/.test(outbox[0].html));

  outbox.length = 0;
  sent = await email.sendTotpReplaceNotice({ email: 'x@example.test', first_name: '<img src=x onerror=alert(1)>' });
  ok('a name with markup in it is shown as text', outbox.length === 1 && !/<img src=x/.test(outbox[0].html.slice(outbox[0].html.indexOf('<div class="bdy">'))) && /&lt;img/.test(outbox[0].html));
  outbox.length = 0;
  await email.sendTotpReplaceNotice({ email: 'y@example.test', first_name: '' });
  ok('with no first name it still reads as a letter', outbox.length === 1 && /Dear client,/.test(outbox[0].html));
  ok('with no address it sends nothing', (await email.sendTotpReplaceNotice({ first_name: 'Nobody' })) === false && (await email.sendTotpReplaceNotice(null)) === false && outbox.length === 1);
  global.fetch = realFetch;
  delete process.env.RESEND_API_KEY;

  /* ═══ who, where, and how often ═══════════════════════════════════════ */
  if (!db) { console.log('\n  SKIP  no DATABASE_URL — the sending rules were not run'); return; }
  const ready = (await db.query(
    `SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='users' AND column_name='totp_replace_emailed_at') AS a,
            EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='users' AND column_name='totp_set_at') AS b`)).rows[0];
  ok('the database can record who has been written to', ready.a === true && ready.b === true);
  if (!ready.a || !ready.b) return;

  const clean = async () => {
    await db.query(`DELETE FROM users WHERE email LIKE 'tl-%@example.test'`);
    await db.query(`DELETE FROM investors WHERE id LIKE 'SVC-TL%'`).catch(() => {});
  };
  await clean();
  /* Anybody already in this database who would be due is set aside, so the
     counts below are about the people made here. Put back at the end. */
  const parked = (await db.query(`UPDATE users SET totp_replace_emailed_at = '2000-01-01' WHERE totp_enabled AND totp_set_at IS NULL AND totp_replace_emailed_at IS NULL RETURNING id`)).rows.map(r => r.id);

  const mk = async (tag, { role = 'investor', on = true, setAt = null, active = true, first = 'Thabo', told = null, mail } = {}) => {
    const id = crypto.randomUUID();
    await db.query(
      `INSERT INTO users (id, email, password_hash, role, first_name, last_name, is_active, totp_enabled, totp_secret, totp_set_at, totp_replace_emailed_at)
       VALUES ($1,$2,'x',$3,$4,'Check',$5,$6,$7,$8,$9)`,
      [id, mail === undefined ? `tl-${tag}@example.test` : mail, role, first, active, on, on ? 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP' : null, setAt, told]);
    return id;
  };
  const DUE1 = await mk('due1', { first: 'Ayanda' });
  const DUE2 = await mk('due2', { first: 'Bongani' });
  const DUE3 = await mk('due3', { first: 'Chipo' });
  const DONE = await mk('replaced', { setAt: new Date() });
  const OFF  = await mk('off', { on: false });
  const STAFF = await mk('staff', { role: 'admin' });
  const DIR  = await mk('director', { role: 'director' });
  const SHUT = await mk('closed', { active: false });
  const TOLD = await mk('told', { told: new Date() });

  const told = async id => (await db.query('SELECT totp_replace_emailed_at FROM users WHERE id = $1', [id])).rows[0].totp_replace_emailed_at;
  const runWith = async (envName, sendImpl) => {
    const got = [], lines = [];
    const out = await notice.run({ pool: db, env: envName === undefined ? {} : { RAILWAY_ENVIRONMENT_NAME: envName },
      log: l => lines.push(l), send: async u => { got.push(u); return sendImpl ? sendImpl(u, got.length) : true; } });
    return { out, got, lines };
  };

  console.log('\nonly production writes to clients');
  for (const [name, label] of [['staging', 'staging'], ['Future Developments', 'Future Developments'], [undefined, 'a server with no environment name'], ['', 'an empty name'], ['production-eu', 'a name that merely contains "production"']]) {
    const r = await runWith(name);
    ok(`${label}: nobody is written to`, r.got.length === 0 && r.out.sent === 0 && r.out.sentFromHere === false, JSON.stringify(r.out));
    if (name === 'staging') {
      ok('…it says how many it would have written to, and that it did not', r.out.due === 3 && /3 client\(s\) would be written to — NOT sent, this is staging/.test(r.lines.join('\n')), r.lines.join(' | '));
      ok('…and marks nobody as told, so production still writes to them', (await told(DUE1)) === null && (await told(DUE2)) === null);
    }
  }
  ok('the rule is "production", exactly', notice.sendsFromHere({ RAILWAY_ENVIRONMENT_NAME: 'production' }) === true && notice.sendsFromHere({ RAILWAY_ENVIRONMENT_NAME: ' Production ' }) === true
     && notice.sendsFromHere({}) === false && notice.sendsFromHere({ RAILWAY_ENVIRONMENT_NAME: 'prod' }) === false);

  console.log('\nnever to a crowd');
  {
    const extra = [];
    for (let i = 0; i < notice.MOST_AT_ONCE - 2; i++) extra.push(await mk(`crowd${i}`));   // 3 + (MOST - 2) = MOST + 1
    const r = await runWith('production');
    ok(`more than ${notice.MOST_AT_ONCE} listed: nobody is written to`, r.got.length === 0 && r.out.held === true && r.out.due === notice.MOST_AT_ONCE + 1, JSON.stringify(r.out));
    ok('…and it says so, loudly', /NOBODY was written to/.test(r.lines.join('\n')));
    ok('…and nobody is marked as told', (await told(DUE1)) === null);
    await db.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [extra]).catch(async () => { await db.query(`DELETE FROM users WHERE email LIKE 'tl-crowd%@example.test'`); });
    await db.query(`DELETE FROM users WHERE email LIKE 'tl-crowd%@example.test'`);
    ok('the limit is one a real list of fourteen fits under', notice.MOST_AT_ONCE >= 14 && notice.MOST_AT_ONCE <= 50);
  }

  console.log('\nproduction: the right people, once');
  {
    /* The second send fails, as a mail provider sometimes does. */
    const r = await runWith('production', (_u, n) => n !== 2);
    const ids = r.got.map(u => u.id);
    ok('the three clients with an old key are written to', ids.length === 3 && [DUE1, DUE2, DUE3].every(i => ids.includes(i)), ids.join(','));
    ok('not the client who has replaced theirs', !ids.includes(DONE));
    ok('not the client with two-factor off', !ids.includes(OFF));
    ok('not staff', !ids.includes(STAFF) && !ids.includes(DIR));
    ok('not a closed account', !ids.includes(SHUT));
    ok('not somebody already written to', !ids.includes(TOLD));
    ok('each letter is given the address and the first name, and nothing more', r.got.every(u => JSON.stringify(Object.keys(u).sort()) === JSON.stringify(['email', 'first_name', 'id'])) && r.got.find(u => u.id === DUE1).first_name === 'Ayanda');
    const failed = r.got[1].id, went = r.got.filter((_u, i) => i !== 1).map(u => u.id);
    ok('the two that went are marked as told', (await told(went[0])) !== null && (await told(went[1])) !== null);
    ok('the one that failed is NOT — so it is tried again', (await told(failed)) === null);
    ok('the count says two sent and one to try again', r.out.sent === 2 && r.out.failed === 1 && /2 sent, 1 could not be sent and will be tried at the next start/.test(r.lines.join('\n')), r.lines.join(' | '));
    ok('the log names nobody', !/@|Ayanda|Bongani|Chipo/.test(r.lines.join('\n')));

    const again = await runWith('production');
    ok('the next start writes only to the one that failed', again.got.length === 1 && again.got[0].id === failed && again.out.sent === 1);
    const third = await runWith('production');
    ok('the start after that writes to nobody', third.got.length === 0 && third.out.due === 0 && /nobody left to write to/.test(third.lines.join('\n')));
  }

  console.log('\ntwo servers starting together');
  {
    await db.query('UPDATE users SET totp_replace_emailed_at = NULL WHERE id = ANY($1::uuid[])', [[DUE1, DUE2, DUE3]]);
    const slow = () => new Promise(r => setTimeout(() => r(true), 60));
    const [a, b] = await Promise.all([runWith('production', slow), runWith('production', slow)]);
    const all = a.got.concat(b.got).map(u => u.id);
    ok('between them, each client is written to exactly once', all.length === 3 && new Set(all).size === 3, `${all.length} letters to ${new Set(all).size} clients`);
    /* How many each listed depends on which read the table first; what must
       add up is that everything listed was either sent once or passed over. */
    ok('…and whatever one of them listed and did not send, it passed over rather than failed',
       a.out.sent + b.out.sent === 3 && a.out.failed + b.out.failed === 0 && a.out.skipped + b.out.skipped === a.out.due + b.out.due - 3, JSON.stringify([a.out, b.out]));
  }

  console.log('\nsomebody who replaces their key first is not written to');
  {
    await db.query('UPDATE users SET totp_replace_emailed_at = NULL WHERE id = ANY($1::uuid[])', [[DUE1, DUE2, DUE3]]);
    /* Replaced while the letters are going out: after the list is read,
       before this client's turn. */
    const r = await runWith('production', async (u, n) => { if (n === 1) await db.query('UPDATE users SET totp_set_at = NOW() WHERE id = $1', [DUE3]); return true; });
    ok('they are passed over', !r.got.slice(1).some(u => u.id === DUE3) || r.got[0].id === DUE3, r.got.map(u => u.id).join(','));
    ok('and are not marked as told about something they have done', r.got[0].id === DUE3 || (await told(DUE3)) === null);
    await db.query('UPDATE users SET totp_set_at = NULL WHERE id = $1', [DUE3]);
  }

  console.log('\na send that throws');
  {
    await db.query('UPDATE users SET totp_replace_emailed_at = NULL WHERE id = ANY($1::uuid[])', [[DUE1, DUE2, DUE3]]);
    const r = await runWith('production', () => { throw new Error('provider down'); });
    ok('is a failure, not a crash, and nobody is marked as told', r.out.failed === 3 && r.out.sent === 0 && (await told(DUE1)) === null && (await told(DUE2)) === null && (await told(DUE3)) === null, JSON.stringify(r.out));
    const r2 = await runWith('production', () => 'yes');
    ok('and only a plain "it went" counts as going', r2.out.sent === 0 && r2.out.failed === 3 && (await told(DUE1)) === null);
  }

  await clean();
  if (parked.length) await db.query('UPDATE users SET totp_replace_emailed_at = NULL WHERE id = ANY($1::uuid[])', [parked]).catch(() => {});

  } catch (e) {
    fail++; console.log(`  ✗ the check could not run\n      ${e.stack || e.message}`);
  } finally {
    if (db) await db.end().catch(() => {});
    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
  }
})();
