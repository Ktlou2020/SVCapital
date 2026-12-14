#!/usr/bin/env node
/* A stokvel is seen by its members, and by nobody else.
 *
 * Until now a stokvel was a sub_accounts row owned by one investor — the
 * chairperson who opened it — and member_count was a bare integer. Nobody
 * else could log in and see it, which is the whole reason a stokvel banks
 * somewhere that lets three signatories hold the account together.
 *
 * stokvel_members makes the group the account holder. The interesting part is
 * not that members can now see it; it is everything that must stay invisible
 * while they can:
 *
 *  · A STRANGER SEES NOTHING, and is not told the stokvel exists. 404, not
 *    403 — a 403 confirms the id.
 *  · AN INVITED MEMBER IS NOT YET A MEMBER. Added to the roster, not
 *    accepted, sees nothing.
 *  · AN EXITED MEMBER STOPS SEEING IT. That is what the status is for.
 *  · THE ROSTER IS NAMES AND ROLES. Being in a stokvel with somebody does not
 *    hand you their investor record.
 *  · THE GENERIC TABLE READER CANNOT SERVE IT. A table with no INVESTOR_COLS
 *    entry is readable by every signed-in investor, so a new table is open by
 *    default — every stokvel's roster on the platform, one request away.
 *    That is why stokvel_members is admin-only there and the membership check
 *    lives in a route that does the join.
 *
 * And one that is about honesty rather than access: is_signatory records what
 * the constitution says and authorises NOTHING yet. The approval that makes it
 * bite is the next phase. A flag that looks like permission and is not is
 * worse than no flag, so this refuses to let one appear quietly.
 *
 * Run: DATABASE_URL=… DATABASE_SSL=false node server/scripts/check-stokvel-membership.cjs
 */
'use strict';

const fs   = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');

let pass = 0, fail = 0;
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}${detail ? `\n      ${detail}` : ''}`); }
};
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8');

const ROUTE  = read('server/routes/stokvels.js');
const TABLES = read('server/routes/tables.js');
const SETUP  = read('server/db/setup.js');

console.log('\nthe table cannot be read the easy way');
{
  ok('stokvel_members is admin-only in the generic reader',
     /ADMIN_ONLY_TABLES[\s\S]{0,900}'stokvel_members'/.test(TABLES),
     'a table with no INVESTOR_COLS entry is readable by every signed-in investor');
  /* The object literal, not the identifier. The first draft of this searched
     forward from any mention of INVESTOR_COLS and matched the comment beside
     the admin-only entry, which names it — an assertion failing on the
     sentence that explains it. */
  const investorCols = (TABLES.match(/const INVESTOR_COLS = \{[\s\S]*?\n\};/) || [''])[0];
  ok('and it is not scoped there instead',
     investorCols.length > 0 && !/stokvel_members/.test(investorCols),
     'scoping by one column cannot express "the group I am a member of"');
}

console.log('\nthe route resolves membership before it answers');
{
  ok('there is one guard', /async function groupForCaller/.test(ROUTE));
  ok('it requires an ACTIVE membership or having opened it',
     /m\.status\s*=\s*'active'/.test(ROUTE)
     && /m\.id IS NOT NULL OR \(?s\.parent_investor_id/.test(ROUTE));
  /* And having opened it is not enough once you have gone.
     parent_investor_id grants access on its own, which is right while the
     person who opened the account is still in the group and wrong the
     moment they are not — a chairperson could exit, take their share, and
     keep seeing the wallet, the roster and every member's share, and keep
     inviting people, because mayInvite reads the same column. */
  ok('but somebody who has LEFT gets nothing, however they opened it',
     /x\.status = 'exited'/.test(ROUTE)
     && (ROUTE.match(/x\.status = 'exited'/g) || []).length >= 2,
     'the guard and the list both read that column, so both have to say it');
  /* Every route that takes a stokvel id, not merely every GET — phase 2
     added POSTs that take one, and an endpoint that accepts an id without
     asking whether it is the caller's is the hole this whole file is about. */
  /* router.use('/:id') is counted with them: the guard that stops a closed or
     suspended group being changed takes an id and asks the same question. */
  const idRoutes = (ROUTE.match(/router\.(?:get|post|put|patch|delete|use)\('\/:id/g) || []).length;
  const guarded  = (ROUTE.match(/await groupForCaller\(/g) || []).length;
  ok('and every endpoint taking an id goes through it',
     idRoutes > 0 && guarded === idRoutes, `${idRoutes} such routes, ${guarded} guarded`);
  /* The distinction phase 2 made necessary: NOT BEING IN the stokvel is a
     404, because a 403 confirms the id exists. Being in it and lacking
     authority — not a signatory, no mandate on file — is a 403, which tells
     a member something true about themselves and nothing about anybody
     else. So the rule is not "never 403"; it is that the membership failure
     is never one. */
  const membershipRefusals = ROUTE.match(/No such stokvel/g) || [];
  const refusedAs404 = ROUTE.match(/status\(404\)\.json\(\{ error: 'No such stokvel/g) || [];
  ok('not being a member is a 404, never a 403',
     membershipRefusals.length > 0 && refusedAs404.length === membershipRefusals.length,
     `${membershipRefusals.length} refusals, ${refusedAs404.length} of them 404`);
  ok('the whole router needs a login', /router\.use\(requireAuth\)/.test(ROUTE));
}

console.log('\nand it grants nothing it has not earned');
{
  /* Phase 1 said "nothing here writes". Phase 2 writes AUTHORITY — a request
     and the votes against it — and that is the point of it. What has not
     changed, and is the thing worth pinning, is that it never writes MONEY:
     no balance, no transaction. The permission slip and the payment stay in
     different files, so the gate can be reasoned about on its own and a bug
     here withholds money rather than releasing it. */
  /* READING the balance is the transparency this feature exists for — every
     member can see what the group holds. The first draft of this forbade the
     column outright and failed on exactly that. What may not happen is a
     WRITE. */
  /* NARROWED, deliberately, and it is worth saying why because loosening a
     safety assertion to fit a new feature is exactly the move that deserves
     suspicion.
     
     The rule this states is "never writes MONEY: no balance, no
     transaction". The MECHANISM was broader than the rule — it banned any
     UPDATE of sub_accounts at all, which was a fine proxy while the route
     only ever read that table. Winding a group up writes
     `status = 'closed'`, which is not money, and the endpoint refuses
     outright if the wallet holds anything.
     
     So the money bans stay exactly as they were, and the sub_accounts write
     is bounded by naming the only columns it may touch. A wallet write is
     now caught twice. */
  const saWrites = [...ROUTE.matchAll(/UPDATE\s+sub_accounts\s+SET\s+([\s\S]{0,160}?)WHERE/gi)]
    .map(m => m[1]);
  const ALLOWED_SA_COLS = ['status', 'closed_at', 'updated_at'];
  const strayCol = saWrites.flatMap(w => (w.match(/\b([a-z_]+)\s*=/g) || [])
      .map(c => c.replace(/\s*=$/, '')))
    .find(c => !ALLOWED_SA_COLS.includes(c));
  ok('and a sub_accounts write touches only the group\u2019s state',
     !strayCol, `${strayCol} — this route closes a group; it does not bank for one`);
  ok('it writes authority, never money',
     !/INSERT INTO transactions/i.test(ROUTE)
     && !/UPDATE\s+investors\b/i.test(ROUTE)
     && !/SET[^;]{0,200}wallet_balance/i.test(ROUTE),
     'the request is a permission slip; withdrawals.js is the only thing that moves a rand');
  ok('is_signatory is recorded but authorises nothing',
     /is_signatory/.test(ROUTE)
     && !/if\s*\([^)]*is_signatory/.test(ROUTE)
     && !/is_signatory\s*(===|==)\s*true/.test(ROUTE),
     'a flag that looks like permission and is not is worse than no flag');
  ok('the schema says so too',
     /ENFORCE NOTHING YET|enforce nothing yet/i.test(SETUP));
}

if (!process.env.DATABASE_URL) {
  console.log('\n  SKIP  the rest needs DATABASE_URL');
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

/* ── Driven for real ────────────────────────────────────────────── */
const http = require('http');
const { Pool } = require('pg');
const db = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_SSL === 'false' ? false : { rejectUnauthorized: false },
});

(async () => {
  let srv;
  try {
    const { rows: ready } = await db.query(
      `SELECT to_regclass('public.stokvel_members') IS NOT NULL AS ok`);
    if (!ready[0].ok) { console.log('\n  SKIP  no stokvel_members table here'); return; }

    const clean = async () => {
      await db.query(`DELETE FROM stokvel_members WHERE sub_account_id LIKE 'SA-SV-%'`);
      await db.query(`DELETE FROM sub_accounts    WHERE id LIKE 'SA-SV-%'`);
      await db.query(`DELETE FROM investors       WHERE id LIKE 'INV-SV-%'`);
    };
    await clean();

    const investor = async id => db.query(
      `INSERT INTO investors (id, first_name, last_name, email, status, wallet_balance, total_returns)
       VALUES ($1,$2,'Member',$3,'active',0,0)`,
      [id, id.replace('INV-SV-', ''), `${id.toLowerCase()}@example.test`]);

    for (const id of ['INV-SV-CHAIR','INV-SV-ACTIVE','INV-SV-INVITED',
                      'INV-SV-EXITED','INV-SV-STRANGER']) await investor(id);

    await db.query(
      `INSERT INTO sub_accounts (id, parent_investor_id, account_type, name,
                                 wallet_balance, stokvel_reg_number, member_count, status)
       VALUES ('SA-SV-1','INV-SV-CHAIR','stokvel','Ubuntu Savings Club',
               25000,'NAS-12345',4,'active')`);
    /* A second stokvel the first one's members have nothing to do with. */
    await db.query(
      `INSERT INTO sub_accounts (id, parent_investor_id, account_type, name,
                                 wallet_balance, status)
       VALUES ('SA-SV-2','INV-SV-STRANGER','stokvel','Somebody Else''s Club',9000,'active')`);

    const member = (inv, role, status, sig) => db.query(
      `INSERT INTO stokvel_members (id, sub_account_id, investor_id, role, is_signatory, status, joined_at)
       VALUES ($1,'SA-SV-1',$2,$3,$4,$5, CASE WHEN $5='active' THEN NOW() ELSE NULL END)`,
      [`SM-${inv}`, inv, role, sig, status]);
    await member('INV-SV-ACTIVE',  'treasurer', 'active',  true);
    await member('INV-SV-INVITED', 'member',    'invited', false);
    await member('INV-SV-EXITED',  'member',    'exited',  false);

    process.env.JWT_SECRET = process.env.JWT_SECRET || 'check-only-secret';
    const jwt = require(path.join(ROOT, 'server', 'node_modules', 'jsonwebtoken'));
    const express = require('express');
    const app = express();
    app.use(express.json());
    app.use('/api/stokvels', require(path.join(ROOT, 'server', 'routes', 'stokvels.js')));
    srv = await new Promise(r => { const s = app.listen(0, () => r(s)); });

    /* investorId, camelCase — the shape server/routes/auth.js signToken
       actually issues. Signing investor_id instead tested a token the
       platform never mints, and hid a route that read the wrong field and
       answered "no stokvels" to every real client. */
    const asInvestor = id => jwt.sign(
      { id: 'u-' + id, role: 'investor', investorId: id }, process.env.JWT_SECRET,
      { expiresIn: '1h' });

    const get = (p, token) => new Promise(res => {
      http.get({ port: srv.address().port, path: p,
                 headers: { Authorization: `Bearer ${token}` } },
        x => { let s = ''; x.on('data', c => s += c);
               x.on('end', () => res({ status: x.statusCode, body: JSON.parse(s || '{}') })); });
    });

    console.log('\nwhat a member sees');
    const mine = await get('/api/stokvels', asInvestor('INV-SV-ACTIVE'));
    ok('their stokvel is listed', mine.status === 200 && mine.body.data.length === 1,
       JSON.stringify(mine.body));
    ok('and only theirs', (mine.body.data[0] || {}).id === 'SA-SV-1',
       JSON.stringify(mine.body.data));
    ok('with their own role on it', (mine.body.data[0] || {}).my_role === 'treasurer');
    ok('and the group balance, which is the point',
       Number((mine.body.data[0] || {}).wallet_balance) === 25000);

    const detail = await get('/api/stokvels/SA-SV-1', asInvestor('INV-SV-ACTIVE'));
    ok('they can open it', detail.status === 200, String(detail.status));

    const roster = await get('/api/stokvels/SA-SV-1/members', asInvestor('INV-SV-ACTIVE'));
    ok('and read the roster', roster.status === 200 && roster.body.data.length === 2,
       JSON.stringify(roster.body.data));
    ok('which excludes whoever has left',
       !roster.body.data.some(r => r.investor_id === 'INV-SV-EXITED'));
    ok('and carries names and roles, not investor records',
       roster.body.data.every(r => r.first_name && r.role &&
         !('wallet_balance' in r) && !('id_number' in r) && !('email' in r)),
       JSON.stringify(roster.body.data[0]));

    console.log('\nand what everybody else sees');
    const cases = [
      ['INV-SV-STRANGER', 'a stranger'],
      ['INV-SV-INVITED',  'somebody invited but not yet accepted'],
      ['INV-SV-EXITED',   'somebody who has left'],
    ];
    for (const [id, who] of cases) {
      const t = asInvestor(id);
      const list = await get('/api/stokvels', t);
      const inIt = (list.body.data || []).some(g => g.id === 'SA-SV-1');
      ok(`${who} does not see it listed`, !inIt, JSON.stringify(list.body.data));
      const d = await get('/api/stokvels/SA-SV-1', t);
      ok(`${who} cannot open it`, d.status === 404, `${d.status}`);
      const m = await get('/api/stokvels/SA-SV-1/members', t);
      ok(`${who} cannot read the roster`, m.status === 404, `${m.status}`);
    }

    console.log('\nand the chairperson keeps what they had');
    const chair = await get('/api/stokvels/SA-SV-1', asInvestor('INV-SV-CHAIR'));
    ok('the investor who opened it can still see it', chair.status === 200,
       'membership is additional to opening it, not a replacement');

    await clean();
  } catch (err) {
    console.error('\n  ✗ threw:', err.message);
    fail++;
  } finally {
    if (srv) srv.close();
    await db.end().catch(() => {});
    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
  }
})();
