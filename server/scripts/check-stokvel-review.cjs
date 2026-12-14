#!/usr/bin/env node
/* A group's money, and the six ways the review found round its rules.
 *
 * The stokvel routes all ask "is this caller in this group?" — none was
 * missing that. What the review of December 2026 found were places where
 * being in, or looking as though you should be, was enough to do more than
 * the group had agreed to:
 *
 *  1. JOINING. An invitation is addressed to an email address or a cell
 *     number, and was claimed by signing in to an account that listed it.
 *     Nothing checks that an account's contact belongs to its holder — a
 *     phone can be edited to anything — so anybody could claim one. Joining
 *     now takes a code sent to the invitation's own contact.
 *  2. A PAYOUT, AFTER IT WAS APPROVED, could still be changed: by fining a
 *     member (their share went back to the pot), by letting somebody new in
 *     (an equal share for nothing), and by settling one deposit twice.
 *  3. A SIGNATORY could be anybody the founder nominated, including
 *     accounts of the founder's own. (Held in check-stokvel-founding-mandate.)
 *  4. SIGNATORIES APPROVED A BANK'S NAME, not an account.
 *  5. EVERY MEMBER WAS SENT EVERY OTHER MEMBER'S PHONE NUMBER.
 *  6. A CLOSED OR SUSPENDED GROUP still did everything.
 *
 * Requires DATABASE_URL (run-checks gives each check its own cloned database).
 *
 * Run: node server/scripts/check-stokvel-review.cjs
 */
'use strict';

const fs   = require('fs');
const path = require('path');
const http = require('http');

const ROOT = path.join(__dirname, '..', '..');
let pass = 0, fail = 0;
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}${detail ? `\n      ${detail}` : ''}`); }
};
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8');

if (!process.env.DATABASE_URL) {
  console.log('  SKIP  DATABASE_URL not set — this check needs a scratch Postgres');
  process.exit(0);
}
process.env.JWT_SECRET     = process.env.JWT_SECRET || 'check-only-not-a-real-secret';
process.env.RESEND_API_KEY = 'check-only-not-a-real-key';
delete process.env.SESSION_BINDING;

/* Every message the platform tries to send, by channel — and an SMS service
   that can be switched off, because a server with no SMS is a real one. */
const sent = { email: [], push: [], sms: [] };
let smsOn = true;
function stub(record, extra) {
  return new Proxy({}, {
    get(_t, k) {
      if (extra && k in extra) return extra[k]();
      if (typeof k !== 'string' || k === 'then' || k === 'inspect') return undefined;
      return (...args) => { record.push({ fn: k, args }); return Promise.resolve({ ok: true }); };
    },
  });
}
function preload(rel, exports) {
  const p = path.join(ROOT, 'server', 'services', rel);
  require.cache[p] = { id: p, filename: p, loaded: true, children: [], paths: [], exports };
}
preload('email.js',       stub(sent.email));
preload('pushService.js', stub(sent.push));
preload('sms.js',         stub(sent.sms, { ENABLED: () => smsOn }));

const G = 'SR-G1';

(async () => {
  const db = require(path.join(ROOT, 'server/db/pool'));
  let srv;
  const quiet = { log: console.log, warn: console.warn, error: console.error };
  const hush = () => { console.log = (...a) => { if (/^\s*(✓|✗)|passed|^\n/.test(String(a[0]))) quiet.log(...a); }; console.warn = () => {}; console.error = () => {}; };
  const loud = () => Object.assign(console, quiet);
  const section = t => { loud(); console.log('\n' + t); hush(); };
  try {
    const jwt     = require(path.join(ROOT, 'server/node_modules/jsonwebtoken'));
    const express = require(path.join(ROOT, 'server/node_modules/express'));
    const invites = require(path.join(ROOT, 'server/services/stokvelInvites'));

    hush();
    const clean = async () => {
      for (const t of ['stokvel_withdrawal_requests', 'stokvel_contributions', 'stokvel_invites', 'stokvel_members']) {
        await db.query(`DELETE FROM ${t} WHERE sub_account_id LIKE 'SR-%'`);
      }
      await db.query(`DELETE FROM transactions WHERE investor_id LIKE 'SR-%'`);
      await db.query(`DELETE FROM sub_accounts WHERE id LIKE 'SR-%'`);
      await db.query(`DELETE FROM investors WHERE id LIKE 'SR-%'`);
    };
    await clean();
    const people = {
      'SR-CHAIR':  ['chair@sr.example.test',  '0725550001'],
      'SR-SEC':    ['sec@sr.example.test',    '0725550002'],
      'SR-MEM':    ['mem@sr.example.test',    '0725550003'],
      'SR-INVITEE':['invitee@sr.example.test','0725550004'],   // the person really asked
      'SR-THIEF':  ['thief@sr.example.test',  '0725550009'],   // somebody who was not
      'SR-LATE':   ['late@sr.example.test',   '0725550005'],
      'SR-NOBODY': ['nobody@sr.example.test', '0725550006'],   // in no group
    };
    for (const [id, [email, phone]] of Object.entries(people)) {
      await db.query(
        `INSERT INTO investors (id, first_name, last_name, email, phone, status, wallet_balance, fica_status, kyc_status)
         VALUES ($1,$2,'Member',$3,$4,'active',1000,'approved','approved')`, [id, id.replace('SR-', ''), email, phone]);
    }
    await db.query(
      `INSERT INTO sub_accounts (id, parent_investor_id, account_type, name, wallet_balance, kyc_status, status, stokvel_quorum, share_basis, mandate_adopted_at)
       VALUES ($1,'SR-CHAIR','stokvel','Review Savings Club',10000,'approved','active',2,'equal',NOW())`, [G]);
    const member = (inv, role, sig) => db.query(
      `INSERT INTO stokvel_members (id, sub_account_id, investor_id, role, is_signatory, status, joined_at)
       VALUES ($1,$2,$3,$4,$5,'active',NOW())`, ['SM-SR-' + inv.slice(3), G, inv, role, sig]);
    await member('SR-CHAIR', 'chairperson', true);
    await member('SR-SEC',   'secretary',   true);
    await member('SR-MEM',   'member',      false);

    const app = express();
    app.use(express.json());
    app.use('/api/stokvels',    require(path.join(ROOT, 'server/routes/stokvels.js')));
    app.use('/api/withdrawals', require(path.join(ROOT, 'server/routes/withdrawals.js')));
    srv = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
    const tok = id => jwt.sign({ id: 'u-' + id, role: 'investor', investorId: id }, process.env.JWT_SECRET, { expiresIn: '1h' });
    const call = (method, p, who, body) => new Promise(res => {
      const payload = body ? Buffer.from(JSON.stringify(body)) : null;
      const r = http.request({ host: '127.0.0.1', port: srv.address().port, path: p, method,
        headers: Object.assign({ Authorization: `Bearer ${tok(who)}` },
          payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.length } : {}) },
        x => { let s = ''; x.on('data', c => s += c);
               x.on('end', () => { let b = {}; try { b = JSON.parse(s || '{}'); } catch (_) {} res({ status: x.statusCode, body: b, text: s }); }); });
      r.on('error', e => res({ status: 0, body: { error: e.message } }));
      if (payload) r.write(payload);
      r.end();
    });
    const one = async (sql, args) => (await db.query(sql, args)).rows[0];
    const isMember = async inv => !!(await one(`SELECT 1 AS x FROM stokvel_members WHERE sub_account_id = $1 AND investor_id = $2 AND status = 'active'`, [G, inv]));
    const invite = body => call('POST', `/api/stokvels/${G}/invites`, 'SR-CHAIR', body);
    const accept = (who, vid, body) => call('POST', `/api/stokvels/invites/${vid}/accept`, who, body || {});
    const mark = () => ({ e: sent.email.length, s: sent.sms.length });
    const codeMsgs = m => [...sent.email.slice(m.e).map(c => Object.assign({ ch: 'email' }, c)), ...sent.sms.slice(m.s).map(c => Object.assign({ ch: 'sms' }, c))]
      .filter(c => c.fn === 'sendStokvelInviteCode');
    const waitCode = async (m) => {
      for (let i = 0; i < 120 && !codeMsgs(m).length; i++) await new Promise(r => setTimeout(r, 25));
      return codeMsgs(m);
    };
    const quietly = () => new Promise(r => setTimeout(r, 250));
    /* A minute passes, as far as the invitation's resend clock is concerned. */
    const later = vid => db.query(`UPDATE stokvel_invites SET proof_sent_at = proof_sent_at - INTERVAL '2 minutes' WHERE id = $1`, [vid]);

    /* ═══ 1. Joining takes proof that the invitation reached you ═════ */
    section('an invitation is claimed by whoever holds the contact it was sent to');
    /* The chair invites a person by cell number — somebody with no account
       under that number yet. The thief edits their own profile to it. */
    let r = await invite({ name: 'Zodwa', cell: '0827770001' });
    const V1 = r.body.data && r.body.data.id;
    ok('the committee invites somebody by cell number', r.status === 201 && !!V1, `HTTP ${r.status} ${JSON.stringify(r.body).slice(0, 160)}`);
    await db.query(`UPDATE investors SET phone = '0827770001' WHERE id = 'SR-THIEF'`);
    r = await call('GET', '/api/stokvels/invites/mine', 'SR-THIEF');
    ok('somebody who edits their profile to that number is shown the invitation — as before', r.status === 200 && (r.body.data || []).some(v => v.id === V1), JSON.stringify(r.body).slice(0, 120));

    let m = mark();
    r = await accept('SR-THIEF', V1);
    let msgs = await waitCode(m);
    ok('but accepting it asks for a code, and they are not in', r.status === 428 && r.body.code === 'proof_required' && !(await isMember('SR-THIEF')),
       `HTTP ${r.status} ${JSON.stringify(r.body).slice(0, 160)}`);
    ok('  the code went to the number ON THE INVITATION', msgs.length === 1 && msgs[0].ch === 'sms' && /0?827770001$/.test(String(msgs[0].args[0]).replace(/\D/g, '')), JSON.stringify(msgs.map(x => [x.ch, x.args[0]])));
    ok('  and nowhere the account that asked could read it', !sent.email.some(c => /thief@/.test(JSON.stringify(c.args))) && !sent.push.some(c => /SR-THIEF/.test(JSON.stringify(c.args))));
    ok('  the message says only that a code was sent, and to what — masked', /6-digit code/.test(r.body.error || '') && /\*\*\* \*\*\* 0001/.test(r.body.error || '') && !/0827770001/.test(r.text), r.body.error);
    const realCode = String(msgs[0].args[1].code);
    ok('  six digits, and not kept in the clear', /^\d{6}$/.test(realCode)
       && (await one('SELECT proof_code_hash AS h FROM stokvel_invites WHERE id = $1', [V1])).h !== realCode
       && !JSON.stringify(await one('SELECT * FROM stokvel_invites WHERE id = $1', [V1])).includes(realCode));

    const guesses = [];
    for (let i = 0; i < 5; i++) guesses.push(await accept('SR-THIEF', V1, { code: String((Number(realCode) + 1 + i) % 1000000).padStart(6, '0') }));
    ok('five wrong codes are each refused, and counted', guesses.every(x => x.status === 400) && /4 tries left/.test(guesses[0].body.error || '') && /last try/.test(guesses[4].body.error || ''),
       guesses.map(x => `${x.status} ${x.body.error}`).join(' | '));
    r = await accept('SR-THIEF', V1, { code: realCode });
    ok('after which even the right one is not taken — a new one has to be asked for', r.status === 429 && !(await isMember('SR-THIEF')), `HTTP ${r.status} ${JSON.stringify(r.body)}`);

    /* The person really invited signs up with the number, and asks. */
    await db.query(`UPDATE investors SET phone = '0827770001' WHERE id = 'SR-INVITEE'`);
    await later(V1);
    m = mark();
    r = await accept('SR-INVITEE', V1);
    msgs = await waitCode(m);
    ok('the person who holds the number asks, and is sent a code of their own', r.status === 428 && msgs.length === 1, `HTTP ${r.status}, ${msgs.length} sent`);
    const theirs = msgs.length ? String(msgs[0].args[1].code) : '';
    r = await accept('SR-THIEF', V1, { code: theirs });
    ok('  which does not work for anybody else, even read over their shoulder', r.status !== 200 && !(await isMember('SR-THIEF')), `HTTP ${r.status} ${JSON.stringify(r.body)}`);
    r = await accept('SR-INVITEE', V1, { code: ` ${theirs.slice(0, 3)} ${theirs.slice(3)} ` });
    ok('  typed back in — spaces and all — they are in', r.status === 200 && r.body.data.joined === true && (await isMember('SR-INVITEE')), `HTTP ${r.status} ${JSON.stringify(r.body)}`);
    const row1 = await one('SELECT status, accepted_by, proved_by_investor, proof_code_hash FROM stokvel_invites WHERE id = $1', [V1]);
    ok('  as an ordinary member, with who proved it on the record', row1.status === 'accepted' && row1.accepted_by === 'SR-INVITEE' && row1.proved_by_investor === 'SR-INVITEE' && row1.proof_code_hash === null,
       JSON.stringify(row1));
    r = await accept('SR-THIEF', V1, { code: theirs });
    ok('  and the invitation is spent', r.status === 409 && !(await isMember('SR-THIEF')), `HTTP ${r.status}`);

    section('a code is short-lived, rationed, and sent to every contact the invitation has');
    r = await invite({ name: 'Late', email: 'late@sr.example.test', cell: '0725550005' });
    const V2 = r.body.data.id;
    m = mark();
    r = await accept('SR-LATE', V2);
    msgs = await waitCode(m); await quietly();
    msgs = codeMsgs(m);
    ok('an invitation by email AND cell sends the code to both', r.status === 428 && msgs.length === 2 && msgs.map(x => x.ch).sort().join() === 'email,sms'
       && msgs[0].args[1].code === msgs[1].args[1].code && msgs.find(x => x.ch === 'email').args[0] === 'late@sr.example.test', JSON.stringify(msgs.map(x => [x.ch, x.args[0]])));
    const c1 = String(msgs[0].args[1].code);
    m = mark();
    r = await accept('SR-LATE', V2);
    const again = await accept('SR-LATE', V2, { resend: true });
    await quietly();
    ok('tapping Accept again, or "send a new code" within a minute, sends nothing more', r.status === 428 && again.status === 428 && codeMsgs(m).length === 0, `${r.status}/${again.status}, ${codeMsgs(m).length} sent`);
    await later(V2);
    m = mark();
    r = await accept('SR-LATE', V2, { resend: true });
    msgs = await waitCode(m);
    const c2 = msgs.length ? String(msgs[0].args[1].code) : '';
    ok('after a minute, "send a new code" sends a new one', r.status === 428 && msgs.length >= 1 && /^\d{6}$/.test(c2), `HTTP ${r.status}, ${msgs.length} sent`);
    if (c1 !== c2) {
      r = await accept('SR-LATE', V2, { code: c1 });
      ok('  and the old one no longer works', r.status === 400 && !(await isMember('SR-LATE')), `HTTP ${r.status} ${JSON.stringify(r.body)}`);
    } else ok('  and the old one no longer works', true);
    await db.query(`UPDATE stokvel_invites SET proof_expires_at = NOW() - INTERVAL '1 minute' WHERE id = $1`, [V2]);
    r = await accept('SR-LATE', V2, { code: c2 });
    ok('a code more than fifteen minutes old has expired', r.status === 400 && /expired/i.test(r.body.error || '') && !(await isMember('SR-LATE')), `HTTP ${r.status} ${JSON.stringify(r.body)}`);
    const sends = [];
    for (let i = 0; i < 6; i++) { await later(V2); m = mark(); const x = await accept('SR-LATE', V2, { resend: true }); sends.push(x.status); if (x.status === 428) await waitCode(m); }
    const sentCount = (await one('SELECT proof_sends AS n FROM stokvel_invites WHERE id = $1', [V2])).n;
    ok('five codes an invitation, and then no more — it is not a way to text somebody all day', sentCount === 5 && sends.filter(s => s === 429).length >= 3, `${sentCount} sent; ${sends.join('/')}`);
    ok('the rules are the ones the invitation service states', invites.PROOF_MINUTES === 15 && invites.PROOF_MAX_TRIES === 5 && invites.PROOF_MAX_SENDS === 5 && invites.PROOF_RESEND_SECS === 60);

    section('where no message can be sent, the account that held the contact when it was sent');
    smsOn = false;
    /* By cell only, on a server with no SMS: there is nothing to prove with. */
    await db.query(`UPDATE investors SET phone = '0725550006' WHERE id = 'SR-NOBODY'`);
    r = await invite({ name: 'Nobody', cell: '0725550006' });
    const V3 = r.body.data.id;
    const matched = (await one('SELECT matched_investor_id AS m FROM stokvel_invites WHERE id = $1', [V3])).m;
    await db.query(`UPDATE investors SET phone = '0725550006' WHERE id = 'SR-THIEF'`);
    r = await accept('SR-THIEF', V3);
    ok('somebody who changes their number to it AFTERWARDS is refused', matched === 'SR-NOBODY' && r.status === 403 && !(await isMember('SR-THIEF')), `matched ${matched}; HTTP ${r.status} ${JSON.stringify(r.body).slice(0, 140)}`);
    m = mark();
    r = await accept('SR-NOBODY', V3);
    await quietly();
    ok('the account it was sent to joins, and no code is asked for that could not arrive', r.status === 200 && (await isMember('SR-NOBODY')) && codeMsgs(m).length === 0, `HTTP ${r.status} ${JSON.stringify(r.body)}`);
    smsOn = true;
    await db.query(`UPDATE investors SET phone = '0725550009' WHERE id = 'SR-THIEF'`);
    const tables = read('server/routes/tables.js');
    ok('the hash of a code is stripped from the console\'s reader, like every other one',
       /stokvel_invites:\s*\['proof_code_hash'\]/.test(tables));

    /* ═══ 2. Nothing changes a payout after it is approved ══════════ */
    section('a payout the signatories approved is the payout that is made');
    const req = (id, kind, extra) => db.query(
      `INSERT INTO stokvel_withdrawal_requests (id, sub_account_id, requested_by, amount, bank_name, bank_account_number, quorum_required, status, expires_at, kind, exit_investor_id)
       VALUES ($1,$2,'SR-CHAIR',$3,$4,$5,2,$6,NOW() + ($7 || ' days')::interval,$8,$9)`,
      [id, G, (extra && extra.amount) || 100, (extra && extra.bank) || null, (extra && extra.acct) || null,
       (extra && extra.status) || 'approved', String((extra && extra.days) || 7), kind, (extra && extra.exit) || null]);
    const fine = (who, target, amount) => call('POST', `/api/stokvels/${G}/fines`, who, { investor_id: target, amount: amount || 50, note: 'Late to the meeting' });
    r = await fine('SR-SEC', 'SR-MEM');
    ok('the committee can fine a member', r.status === 201, `HTTP ${r.status} ${JSON.stringify(r.body)}`);
    await req('SWR-SR-EXIT', 'exit', { exit: 'SR-MEM', status: 'approved' });
    r = await fine('SR-SEC', 'SR-MEM', 9000);
    ok('not once that member\'s exit has been approved and is waiting to be settled', r.status === 409 && /exit/i.test(r.body.error || ''), `HTTP ${r.status} ${JSON.stringify(r.body)}`);
    r = await fine('SR-SEC', 'SR-INVITEE');
    ok('  another member still can be', r.status === 201, `HTTP ${r.status} ${JSON.stringify(r.body)}`);
    await db.query(`UPDATE stokvel_withdrawal_requests SET status = 'pending' WHERE id = 'SWR-SR-EXIT'`);
    r = await fine('SR-SEC', 'SR-MEM', 9000);
    ok('  nor while it is still being voted on', r.status === 409, `HTTP ${r.status}`);
    await db.query(`UPDATE stokvel_withdrawal_requests SET status = 'used' WHERE id = 'SWR-SR-EXIT'`);
    r = await fine('SR-SEC', 'SR-MEM');
    ok('  once it has been settled, they can', r.status === 201, `HTTP ${r.status} ${JSON.stringify(r.body)}`);

    await req('SWR-SR-PAY', 'payout', { status: 'approved' });
    const blocked = [];
    for (const target of ['SR-MEM', 'SR-INVITEE', 'SR-CHAIR']) { const x = await fine('SR-SEC', target, 500); if (x.status !== 409 || !/payout/i.test(x.body.error || '')) blocked.push(`${target} → ${x.status}`); }
    ok('while a payout is waiting to be made, nobody can be fined — it would change every share', blocked.length === 0, blocked.join(', '));

    /* The group shares equally: a new member is a new share. */
    r = await invite({ name: 'Late', email: 'latecomer@sr.example.test' });
    const V4 = r.body.data && r.body.data.id;
    await db.query(`UPDATE investors SET email = 'latecomer@sr.example.test' WHERE id = 'SR-LATE'`);
    m = mark();
    r = await accept('SR-LATE', V4);
    msgs = await waitCode(m);
    const c4 = msgs.length ? String(msgs[0].args[1].code) : '';
    r = await accept('SR-LATE', V4, { code: c4 });
    ok('and in a group that shares equally nobody new is let in', r.status === 409 && /payout/i.test(r.body.error || '') && !(await isMember('SR-LATE')), `HTTP ${r.status} ${JSON.stringify(r.body)}`);
    ok('  the code they entered is not wasted', (await one('SELECT proved_by_investor AS p, status FROM stokvel_invites WHERE id = $1', [V4])).p === 'SR-LATE');
    await db.query(`UPDATE stokvel_withdrawal_requests SET status = 'used' WHERE id = 'SWR-SR-PAY'`);
    m = mark();
    r = await accept('SR-LATE', V4);
    await quietly();
    ok('  once the payout has been made they join, without being asked for another', r.status === 200 && (await isMember('SR-LATE')) && codeMsgs(m).length === 0, `HTTP ${r.status} ${JSON.stringify(r.body)}`);
    await req('SWR-SR-OLD', 'payout', { status: 'approved', days: -1 });
    r = await fine('SR-SEC', 'SR-MEM');
    ok('an approval that has lapsed holds nothing up', r.status === 201, `HTTP ${r.status} ${JSON.stringify(r.body)}`);

    const cash = read('server/services/stokvelCash.js');
    const settle = cash.slice(cash.indexOf('async function settle('), cash.indexOf('async function settle(') + 2600);
    ok('one deposit is settled by one settlement at a time: the group\'s row is locked before what is left of the deposit is read',
       /SELECT id FROM sub_accounts WHERE id = \$1 FOR UPDATE/.test(settle)
       && settle.indexOf('FOR UPDATE') < settle.indexOf("AND status = 'settled'") && settle.indexOf('FOR UPDATE') < settle.indexOf('FROM transactions'),
       'two settlements started together each read "nothing used yet" and settled against the whole deposit');

    /* ═══ 4. Signatories see the account ════════════════════════════ */
    section('a signatory is shown the account they are approving, not only the bank');
    await req('SWR-SR-W', 'withdrawal', { status: 'pending', amount: 2500, bank: 'FNB', acct: '62845001122' });
    r = await call('GET', `/api/stokvels/${G}/withdrawal-requests`, 'SR-SEC');
    const w = (r.body.data || []).find(x => x.id === 'SWR-SR-W') || {};
    ok('the request list carries the account number', r.status === 200 && w.bank_name === 'FNB' && w.bank_account_number === '62845001122', JSON.stringify(w).slice(0, 200));
    const notify = require(path.join(ROOT, 'server/services/stokvelNotify'));
    const said = notify.describe({ kind: 'withdrawal', amount: 2500, bank_name: 'FNB', bank_account_number: '62845001122' });
    ok('and so does the message asking for the vote', /FNB/.test(said) && /62845001122/.test(said), said);
    const core = read('js/portal-core.js');
    ok('the portal prints it beside the bank\'s name, as text',
       /\(r\.bank_name \? ' · ' \+ _esc\(r\.bank_name\) : ''\)\s*\+ \(r\.bank_account_number \? ' · account ' \+ _esc\(r\.bank_account_number\) : ''\)/.test(core));
    ok('and the member who carries an approved withdrawal out sends that account', /bank_account_number: r\.bank_account_number \|\| undefined,/.test(core));

    /* ═══ 5. Phone numbers ══════════════════════════════════════════ */
    section('a member\'s phone number is for the committee');
    await db.query(`UPDATE stokvel_contributions SET due_date = CURRENT_DATE - 10 WHERE sub_account_id = $1`, [G]);
    r = await call('GET', `/api/stokvels/${G}/contributions`, 'SR-MEM');
    ok('an ordinary member reads the group\'s contributions', r.status === 200 && (r.body.data || []).length >= 3, `HTTP ${r.status}, ${(r.body.data || []).length} rows`);
    ok('  with nobody\'s phone number in any of it', !(r.body.data || []).some(x => 'phone' in x) && !/072555|082777/.test(r.text), r.text.slice(0, 200));
    r = await call('GET', `/api/stokvels/${G}/contributions`, 'SR-SEC');
    ok('the committee\'s list has none either', r.status === 200 && !(r.body.data || []).some(x => 'phone' in x));
    ok('  but who is behind, which is theirs to chase, still has the number to chase them on',
       (r.body.arrears || []).length > 0 && (r.body.arrears || []).some(a => /^0\d{9}$|^\+?\d{9,}$/.test(String(a.phone || ''))), JSON.stringify(r.body.arrears || []).slice(0, 240));

    /* ═══ 6. Closed and suspended ═══════════════════════════════════ */
    section('a suspended group can be read, and nothing in it can be changed');
    await db.query(`UPDATE sub_accounts SET status = 'suspended' WHERE id = $1`, [G]);
    const tries = [
      ['POST',   `/api/stokvels/${G}/fines`, 'SR-SEC', { investor_id: 'SR-MEM', amount: 10, note: 'x' }],
      ['POST',   `/api/stokvels/${G}/invites`, 'SR-CHAIR', { name: 'X', email: 'x@sr.example.test' }],
      ['POST',   `/api/stokvels/${G}/pay-in`, 'SR-MEM', { amount: 100 }],
      ['POST',   `/api/stokvels/${G}/withdrawal-requests`, 'SR-CHAIR', { amount: 100, bank_name: 'FNB', bank_account_number: '1' }],
      ['POST',   `/api/stokvels/${G}/withdrawal-requests/SWR-SR-W/vote`, 'SR-SEC', { vote: 'approve' }],
      ['POST',   `/api/stokvels/${G}/payouts`, 'SR-CHAIR', { label: 'December' }],
      ['POST',   `/api/stokvels/${G}/exits`, 'SR-MEM', {}],
      ['PUT',    `/api/stokvels/${G}/schedule`, 'SR-CHAIR', { amount: 100 }],
      ['DELETE', `/api/stokvels/${G}/invites/${V4}`, 'SR-CHAIR', null],
      ['POST',   `/api/stokvels/${G}/dissolve`, 'SR-CHAIR', {}],
    ];
    let wrong = [];
    for (const [meth, p, who, body] of tries) { const x = await call(meth, p, who, body); if (x.status !== 409 || x.body.code !== 'group_suspended') wrong.push(`${meth} ${p.split('/').slice(4).join('/')} → ${x.status}`); }
    ok(`every change is refused, whoever asks (${tries.length} tried)`, wrong.length === 0, wrong.join(', '));
    const wallet0 = Number((await one('SELECT wallet_balance AS b FROM sub_accounts WHERE id = $1', [G])).b);
    ok('  and its money has not moved', wallet0 === 10000 && Number((await one(`SELECT wallet_balance AS b FROM investors WHERE id = 'SR-MEM'`)).b) === 1000);
    const reads = [];
    for (const p of ['', '/members', '/contributions', '/withdrawal-requests', '/shares', '/transactions']) { const x = await call('GET', `/api/stokvels/${G}${p}`, 'SR-MEM'); if (x.status !== 200) reads.push(`${p || '/'} → ${x.status}`); }
    ok('its members can still read all of it', reads.length === 0, reads.join(', '));
    r = await call('POST', `/api/stokvels/${G}/fines`, 'SR-NOBODY2', { investor_id: 'SR-MEM', amount: 10, note: 'x' });
    const outsider = await call('POST', `/api/stokvels/${G}/pay-in`, 'SR-THIEF', { amount: 100 });
    ok('to somebody who is not in it, it still does not exist — suspended is not something they are told', outsider.status === 404 && r.status === 404, `${outsider.status} / ${r.status}`);
    r = await invite({ name: 'Y', email: 'y@sr.example.test' });
    await db.query(`UPDATE sub_accounts SET status = 'active' WHERE id = $1`, [G]);
    r = await invite({ name: 'Thief', email: 'thief@sr.example.test' });
    const V5 = r.body.data && r.body.data.id;
    await db.query(`UPDATE stokvel_invites SET proved_by_investor = 'SR-THIEF', proved_at = NOW() WHERE id = $1`, [V5]);
    await db.query(`UPDATE sub_accounts SET status = 'suspended' WHERE id = $1`, [G]);
    r = await accept('SR-THIEF', V5);
    ok('and an invitation sent before it was suspended lets nobody in', r.status === 409 && !(await isMember('SR-THIEF')), `HTTP ${r.status} ${JSON.stringify(r.body)}`);

    section('and a closed one the same');
    await db.query(`UPDATE sub_accounts SET status = 'closed' WHERE id = $1`, [G]);
    wrong = [];
    for (const [meth, p, who, body] of tries.slice(0, 5)) { const x = await call(meth, p, who, body); if (x.status !== 409 || x.body.code !== 'group_closed') wrong.push(`${meth} ${p.split('/').slice(4).join('/')} → ${x.status} ${x.body.code}`); }
    ok('a closed group invites nobody and takes no money in', wrong.length === 0, wrong.join(', '));
    r = await accept('SR-THIEF', V5);
    ok('  and nobody joins it', r.status === 409 && !(await isMember('SR-THIEF')), `HTTP ${r.status}`);
    r = await call('GET', `/api/stokvels/${G}`, 'SR-CHAIR');
    ok('  it can still be read by whoever was in it', r.status === 200, `HTTP ${r.status}`);

    section('a frozen account of any kind pays nothing out and invests nothing');
    await db.query(
      `INSERT INTO sub_accounts (id, parent_investor_id, account_type, name, wallet_balance, kyc_status, status, sa_bank_name, sa_bank_number, sa_bank_status)
       VALUES ('SR-TRUST','SR-CHAIR','trust','A Family Trust',5000,'approved','suspended','FNB','620123','approved')`);
    r = await call('POST', '/api/withdrawals/request', 'SR-CHAIR', { amount: 500, sub_account_id: 'SR-TRUST' });
    ok('a suspended trust\'s withdrawal is refused', r.status === 409 && /suspended/i.test(r.body.error || '') && Number((await one(`SELECT wallet_balance AS b FROM sub_accounts WHERE id = 'SR-TRUST'`)).b) === 5000, `HTTP ${r.status} ${JSON.stringify(r.body)}`);
    await db.query(`UPDATE sub_accounts SET status = 'closed' WHERE id = 'SR-TRUST'`);
    r = await call('POST', '/api/withdrawals/request', 'SR-CHAIR', { amount: 500, sub_account_id: 'SR-TRUST' });
    ok('  and a closed one\'s', r.status === 409 && /closed/i.test(r.body.error || ''), `HTTP ${r.status} ${JSON.stringify(r.body)}`);
    await db.query(`UPDATE sub_accounts SET status = 'active' WHERE id = 'SR-TRUST'`);
    r = await call('POST', '/api/withdrawals/request', 'SR-CHAIR', { amount: 500, sub_account_id: 'SR-TRUST' });
    ok('  an active one\'s still goes through', r.status === 200 && Number((await one(`SELECT wallet_balance AS b FROM sub_accounts WHERE id = 'SR-TRUST'`)).b) === 4500, `HTTP ${r.status} ${JSON.stringify(r.body)}`);
    const invBranch = tables.slice(tables.indexOf('s.wallet_balance, s.account_type, s.stokvel_quorum, s.status'), tables.indexOf('s.wallet_balance, s.account_type, s.stokvel_quorum, s.status') + 2200);
    ok('and a client cannot invest from a closed or suspended account either',
       /if \(_asInvestor && \['closed', 'suspended'\]\.includes\(String\(sa\[0\]\.status \|\| ''\)\)\) \{\s*await _invClient\.query\('ROLLBACK'\);\s*return res\.status\(409\)/.test(invBranch)
       && invBranch.indexOf("['closed', 'suspended']") < invBranch.indexOf('walletBal = parseFloat(sa[0].wallet_balance)'), 'server/routes/tables.js, the investment branch');

    await clean();
    loud();
  } catch (err) {
    Object.assign(console, quiet);
    fail++;
    console.log(`  ✗ the check itself failed: ${err.stack || err.message}`);
  } finally {
    if (srv) await new Promise(r => srv.close(r));
    await db.end().catch(() => {});
  }
  console.log(`\n  ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
