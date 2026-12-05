#!/usr/bin/env node
/* The chair is handed over by the group, not by us — and only to
 * somebody who says yes.
 *
 * ASKED FOR: "Add chairperson handover as a self-service act."
 *
 * A stokvel's chairperson is TWO things at once: the office, in
 * stokvel_members.role, and the account, in sub_accounts.parent_investor_id.
 * groupForCaller grants access on that column and mayInvite reads it. Move
 * one without the other and the group has either two people with the
 * chair's standing or an account belonging to somebody who no longer runs
 * it. That coupling is why services/stokvelRoles refuses to write the chair
 * at all; this is the one place both move, together.
 *
 * THE FIVE THINGS THIS HOLDS, each a way to lose a group:
 *
 *  - NOTHING MOVES WITHOUT THE NOMINEE'S OWN ACT. An account holding other
 *    people's savings must not land on somebody because another person
 *    tapped a row. The platform already separates the offer from the act
 *    for signatories - "an invitation does not confer signatory status or
 *    any office" - and the reasoning is stronger here.
 *  - BOTH HALVES MOVE IN ONE TRANSACTION, or neither does.
 *  - A LAPSED OFFER CANNOT STEAL THE GROUP. The chair who offered may have
 *    exited, in which case settleExit has already handed the account to an
 *    heir. An old offer accepted afterwards must not take the group off
 *    the person who now runs it.
 *  - THE OUTGOING CHAIR STAYS A MEMBER, with their share. Standing down is
 *    not leaving.
 *  - THE MANDATE IS UNTOUCHED. Who may sign for the money is the
 *    signatories' business and nothing here writes is_signatory. The chair
 *    cannot spend the money anyway - routes/withdrawals.js refuses to ask
 *    whether the caller owns a stokvel, because "the chairperson can empty
 *    it alone" is the fear the product exists to answer.
 *
 * Run: node server/scripts/check-stokvel-chair-handover.cjs
 */
'use strict';

const path = require('path');
const fs   = require('fs');
const { Pool } = require('pg');
const ROOT = path.join(__dirname, '..', '..');

let pass = 0, fail = 0;
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}${detail ? `\n      ${detail}` : ''}`); }
};

const SRC    = fs.readFileSync(path.join(ROOT, 'server/services/stokvelChairHandover.js'), 'utf8');
const PORTAL = fs.readFileSync(path.join(ROOT, 'js/portal-core.js'), 'utf8');
const ROUTES = fs.readFileSync(path.join(ROOT, 'server/routes/stokvels.js'), 'utf8');

(async () => {
  if (!process.env.DATABASE_URL) { console.log('\n  SKIP  no DATABASE_URL'); process.exit(0); }
  const db = new Pool({ connectionString: process.env.DATABASE_URL });
  let srv;
  try {
    const r = (await db.query(
      `SELECT to_regclass('public.stokvel_members') IS NOT NULL AS ready`)).rows[0];
    if (!r.ready) { console.log('\n  SKIP  no stokvel_members table here'); return; }
    const col = (await db.query(
      `SELECT COUNT(*)::int AS n FROM information_schema.columns
        WHERE table_name = 'stokvel_members' AND column_name = 'chair_nominated_at'`)).rows[0];
    ok('the offer column exists', col.n === 1,
       'added beside signatory_nominated_at, for the same reason');

    const CHAIR = 'INV-CH-CHAIR', HEIR = 'INV-CH-HEIR', M1 = 'INV-CH-M1',
          OUT = 'INV-CH-OUT', INVITED = 'INV-CH-INV';
    const GID = 'SA-CH-CHK';
    const clean = async () => {
      await db.query(`DELETE FROM stokvel_members WHERE sub_account_id LIKE 'SA-CH-CHK%'`);
      await db.query(`DELETE FROM sub_accounts    WHERE id LIKE 'SA-CH-CHK%'`);
      await db.query(`DELETE FROM investors       WHERE id LIKE 'INV-CH-%'`);
    };
    await clean();
    for (const [id, nm] of [[CHAIR, 'Razia'], [HEIR, 'Thabo'], [M1, 'Nandi'],
                            [OUT, 'Lerato'], [INVITED, 'Sipho']]) {
      await db.query(
        `INSERT INTO investors (id, first_name, last_name, email, status, kyc_status)
         VALUES ($1,$2,'Test',$3,'active','approved')`, [id, nm, `${id.toLowerCase()}@example.test`]);
    }
    const reset = async () => {
      await db.query(`DELETE FROM stokvel_members WHERE sub_account_id = $1`, [GID]);
      await db.query(`DELETE FROM sub_accounts WHERE id = $1`, [GID]);
      await db.query(
        `INSERT INTO sub_accounts (id, parent_investor_id, account_type, name, wallet_balance, status)
         VALUES ($1,$2,'stokvel','Ingcebo Handover',0,'active')`, [GID, CHAIR]);
      const mk = (inv, role, status, sig) => db.query(
        `INSERT INTO stokvel_members (id, sub_account_id, investor_id, role, is_signatory, status, joined_at)
         VALUES ($1,$2,$3,$4,$5,$6,NOW())`,
        ['SM-CH-' + inv.slice(-5), GID, inv, role, !!sig, status]);
      await mk(CHAIR, 'chairperson', 'active', true);
      await mk(HEIR, 'member', 'active', true);
      await mk(M1, 'treasurer', 'active', false);
      await mk(INVITED, 'member', 'invited', false);
    };
    await reset();

    const express = require('express');
    process.env.JWT_SECRET = process.env.JWT_SECRET || 'check-only-secret';
    const jwt = require(path.join(ROOT, 'server', 'node_modules', 'jsonwebtoken'));
    const app = express();
    app.use(express.json({ limit: '2mb' }));
    app.use('/api/stokvels', require(path.join(ROOT, 'server/routes/stokvels.js')));
    srv = await new Promise(res => { const x = app.listen(0, () => res(x)); });

    const call = (method, p, token, body) => new Promise(res => {
      const http = require('http');
      const payload = body ? Buffer.from(JSON.stringify(body)) : null;
      const q = http.request({ port: srv.address().port, path: p, method,
        headers: Object.assign({ Authorization: `Bearer ${token}` },
          payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.length } : {}) },
        x => { let s = ''; x.on('data', c => s += c);
               x.on('end', () => { let b = {}; try { b = JSON.parse(s || '{}'); } catch (_) { b = { raw: s }; }
                                   res({ status: x.statusCode, body: b }); }); });
      q.on('error', e => res({ status: 0, body: { error: e.message } }));
      if (payload) q.write(payload); q.end();
    });
    const tok = id => jwt.sign({ id: 'u-' + id, role: 'investor', investorId: id },
                               process.env.JWT_SECRET);
    const offer   = (who, to) => call('POST',   `/api/stokvels/${GID}/chair-handover`, tok(who), { investor_id: to });
    const accept  = who => call('POST',   `/api/stokvels/${GID}/chair-handover/accept`,  tok(who), {});
    const decline = who => call('POST',   `/api/stokvels/${GID}/chair-handover/decline`, tok(who), {});
    const withdraw= who => call('DELETE', `/api/stokvels/${GID}/chair-handover`, tok(who), {});
    const owner = async () => (await db.query(
      'SELECT parent_investor_id FROM sub_accounts WHERE id = $1', [GID])).rows[0].parent_investor_id;
    const roleOf = async inv => {
      const { rows } = await db.query(
        `SELECT role FROM stokvel_members WHERE sub_account_id = $1 AND investor_id = $2`, [GID, inv]);
      return rows[0] && rows[0].role;
    };
    const offered = async () => (await db.query(
      `SELECT investor_id FROM stokvel_members
        WHERE sub_account_id = $1 AND chair_nominated_at IS NOT NULL`, [GID])).rows.map(x => x.investor_id);

    console.log('\nthe offer moves nothing on its own');
    {
      const a = await offer(CHAIR, HEIR);
      ok('THE CHAIR CAN OFFER IT', a.status === 201, `${a.status} ${JSON.stringify(a.body)}`);
      ok('  and it is recorded against the nominee',
         (await offered()).join() === HEIR, (await offered()).join());
      /* THE WHOLE POINT OF SEPARATING THE TWO. */
      ok('BUT THE ACCOUNT HAS NOT MOVED', await owner() === CHAIR, await owner());
      ok('  and neither has the office',
         await roleOf(CHAIR) === 'chairperson' && await roleOf(HEIR) === 'member',
         `${await roleOf(CHAIR)} / ${await roleOf(HEIR)}`);
    }

    console.log('\nand the nominee taking it moves both halves together');
    {
      const a = await accept(HEIR);
      ok('ACCEPTING WORKS', a.status === 200, `${a.status} ${JSON.stringify(a.body)}`);
      ok('THE ACCOUNT MOVES', await owner() === HEIR, await owner());
      ok('AND THE OFFICE MOVES WITH IT', await roleOf(HEIR) === 'chairperson', await roleOf(HEIR));
      /* One without the other is the state stokvelRoles refuses to create. */
      ok('  so the owner and the chairperson are the same person',
         await owner() === HEIR && await roleOf(HEIR) === 'chairperson');
      ok('THE OUTGOING CHAIR STAYS, AS A MEMBER',
         await roleOf(CHAIR) === 'member', await roleOf(CHAIR));
      ok('  and is still active, not exited',
         (await db.query(`SELECT status FROM stokvel_members WHERE sub_account_id = $1 AND investor_id = $2`,
           [GID, CHAIR])).rows[0].status === 'active');
      ok('  and the offer is cleared', (await offered()).length === 0, (await offered()).join());

      /* THE MANDATE IS NOT THIS FILE'S BUSINESS. */
      const { rows: sigs } = await db.query(
        `SELECT investor_id, is_signatory FROM stokvel_members WHERE sub_account_id = $1
          AND investor_id IN ($2,$3,$4)`, [GID, CHAIR, HEIR, M1]);
      ok('AND WHO MAY SIGN IS UNCHANGED',
         sigs.find(x => x.investor_id === CHAIR).is_signatory === true
         && sigs.find(x => x.investor_id === HEIR).is_signatory === true
         && sigs.find(x => x.investor_id === M1).is_signatory === false,
         JSON.stringify(sigs));
      ok('  and the service never writes that column', !/is_signatory/.test(SRC));
    }

    console.log('\nand a lapsed offer cannot take the group off its new chairperson');
    {
      /* THE RACE THAT MATTERS. The chair offers, then leaves; settleExit
         hands the account to an heir. The old offer must not then move
         the group off the person who now runs it. */
      await reset();
      await offer(CHAIR, M1);
      ok('an offer is standing', (await offered()).join() === M1);
      /* The chair exits and the account passes on, as settleExit does it. */
      await db.query(`UPDATE sub_accounts SET parent_investor_id = $2 WHERE id = $1`, [GID, HEIR]);
      await db.query(`UPDATE stokvel_members SET role = 'chairperson' WHERE sub_account_id = $1 AND investor_id = $2`, [GID, HEIR]);
      await db.query(`UPDATE stokvel_members SET status = 'exited', role = 'member' WHERE sub_account_id = $1 AND investor_id = $2`, [GID, CHAIR]);

      const a = await accept(M1);
      ok('ACCEPTING A LAPSED OFFER IS REFUSED', a.status === 409,
         `${a.status} ${JSON.stringify(a.body)}`);
      ok('  saying the offer lapsed, and who can ask again',
         /no longer the chairperson/i.test(a.body.error || ''), a.body.error);
      ok('AND THE NEW CHAIRPERSON KEEPS THE GROUP',
         await owner() === HEIR && await roleOf(HEIR) === 'chairperson',
         `${await owner()} / ${await roleOf(HEIR)}`);
      ok('  and the stale offer is cleared rather than left looking live',
         (await offered()).length === 0, (await offered()).join());
    }

    console.log('\nand only the chair offers, only the nominee accepts');
    {
      await reset();
      const a = await offer(M1, HEIR);
      ok('A TREASURER CANNOT OFFER THE CHAIR', a.status === 403, `${a.status} ${JSON.stringify(a.body)}`);
      const b = await offer(OUT, HEIR);
      ok('nor can somebody outside the group', b.status === 404, `${b.status}`);
      ok('  with nothing offered', (await offered()).length === 0);

      await offer(CHAIR, HEIR);
      const c = await accept(M1);
      ok('SOMEBODY NOT ASKED CANNOT ACCEPT', c.status === 403, `${c.status} ${JSON.stringify(c.body)}`);
      ok('  and the account has not moved', await owner() === CHAIR, await owner());
      const d = await accept(CHAIR);
      ok('and the sitting chair cannot accept their own offer', d.status === 403, `${d.status}`);
      ok('  account still theirs', await owner() === CHAIR);
    }

    console.log('\nand an offer can be withdrawn, or turned down');
    {
      const a = await withdraw(M1);
      ok('ONLY THE CHAIR WITHDRAWS IT', a.status === 403, `${a.status} ${JSON.stringify(a.body)}`);
      ok('  so it is still standing', (await offered()).join() === HEIR);

      /* SOMEBODY ELSE'S OFFER IS NOT YOURS TO TURN DOWN. A member who
         could decline for the nominee could quietly keep the chair where
         it is. */
      const z = await decline(M1);
      ok('ANOTHER MEMBER CANNOT DECLINE IT FOR THEM', z.status === 404,
         `${z.status} ${JSON.stringify(z.body)}`);
      ok('  so the offer still stands', (await offered()).join() === HEIR);

      const b = await decline(HEIR);
      ok('THE NOMINEE CAN TURN IT DOWN', b.status === 200, `${b.status} ${JSON.stringify(b.body)}`);
      ok('  and it is gone', (await offered()).length === 0);
      ok('  with nothing moved', await owner() === CHAIR && await roleOf(CHAIR) === 'chairperson');

      await offer(CHAIR, HEIR);
      const c = await withdraw(CHAIR);
      ok('AND THE CHAIR CAN WITHDRAW IT', c.status === 200 && (await offered()).length === 0,
         `${c.status} ${(await offered()).join()}`);
      const d = await decline(HEIR);
      ok('  after which there is nothing to decline', d.status === 404, `${d.status}`);
    }

    console.log('\nand the obvious ways to ask for nonsense are refused');
    {
      await reset();
      const a = await offer(CHAIR, CHAIR);
      ok('the chair cannot offer it to themselves', a.status === 400, `${a.status}`);
      const b = await offer(CHAIR, INVITED);
      ok('nor to somebody who has not accepted their invitation', b.status === 404, `${b.status}`);
      const c = await offer(CHAIR, OUT);
      ok('nor to somebody who was never a member', c.status === 404, `${c.status}`);
      const d = await offer(CHAIR, '');
      ok('nor to nobody at all', d.status === 400, `${d.status}`);
      ok('  and none of that offered anything', (await offered()).length === 0);

      await offer(CHAIR, HEIR);
      const e = await offer(CHAIR, M1);
      ok('ONLY ONE OFFER AT A TIME', e.status === 409, `${e.status} ${JSON.stringify(e.body)}`);
      ok('  naming who already has it', /Thabo/.test(e.body.error || ''), e.body.error);
      /* And saying what to do about it. Offering to somebody ELSE while
         an offer stands is a different situation from offering the same
         person twice, and only one of them has a next step. */
      ok('  AND SAYING HOW TO CHANGE YOUR MIND',
         /withdraw that first/i.test(e.body.error || ''), e.body.error);
      ok('  and the first offer is untouched', (await offered()).join() === HEIR);
    }

    console.log('\nand the service refuses what the route would never reach');
    {
      /* groupForCaller turns an exited member away with 404 before
         accept() is reached, so these guards cannot be driven over HTTP.
         They are defence in depth and they are tested where they live:
         a membership can end between the offer and the acceptance, and
         the thing that would move is the group's account. */
      await reset();
      const HANDOVER = require(path.join(ROOT, 'server/services/stokvelChairHandover.js'));
      const client = await db.connect();
      try {
        await client.query('BEGIN');
        const group = { id: GID, my_role: 'chairperson', i_opened_it: true };
        await HANDOVER.nominate(client, group, CHAIR, HEIR);
        await client.query(
          `UPDATE stokvel_members SET status = 'exited' WHERE sub_account_id = $1 AND investor_id = $2`,
          [GID, HEIR]);

        const out = await HANDOVER.accept(client, group, HEIR);
        ok('A MEMBER WHO HAS LEFT CANNOT TAKE THE CHAIR', out.status === 403,
           `${out.status} ${out.error}`);
        const { rows: [acc] } = await client.query(
          'SELECT parent_investor_id FROM sub_accounts WHERE id = $1', [GID]);
        ok('  and the account stayed where it was', acc.parent_investor_id === CHAIR,
           acc.parent_investor_id);
      } finally {
        await client.query('ROLLBACK').catch(() => {});
        client.release();
      }

      /* The lock, asserted because a race cannot be staged here. Both
         rows are locked before anything is judged, so two acceptances
         arriving together cannot both read the old owner. */
      ok('the account row is locked before the move is judged',
         /FROM sub_accounts\s*\n\s*WHERE id = \$1 AND account_type = 'stokvel' FOR UPDATE/.test(SRC),
         'the owner is re-read under lock, not taken from the request');
      ok('  and so is the member row',
         /FROM stokvel_members\s*\n\s*WHERE sub_account_id = \$1 AND investor_id = \$2 FOR UPDATE/.test(SRC));
    }

    console.log('\nand the group hears about it at both ends');
    {
      const N = require(path.join(ROOT, 'server/services/stokvelNotify.js'));
      ok('the offer is notified', typeof N.chairOffered === 'function');
      ok('and so is the handover', typeof N.chairHandedOver === 'function');
      ok('and a decline reaches the chairperson', typeof N.chairDeclined === 'function');
      /* A declined offer is between the two of them; announcing it to the
         group would make a private no into a public one. */
      /* The function's own body, by its bounds. A fixed-width window
         after the name runs straight into chairHandedOver, which does
         tell everybody — so the probe was reading the next function and
         reporting it as this one. */
      const NOTIFY_SRC = fs.readFileSync(path.join(ROOT, 'server/services/stokvelNotify.js'), 'utf8');
      const declineBody = (() => {
        const a = NOTIFY_SRC.indexOf('async function chairDeclined(');
        const b = a >= 0 ? NOTIFY_SRC.indexOf('\n}', a) : -1;
        return a >= 0 && b > a ? NOTIFY_SRC.slice(a, b) : '';
      })();
      ok('the decline notice is findable', !!declineBody, `${declineBody.length} chars`);
      ok('  but a decline is NOT announced to the group',
         !/_tellAll/.test(declineBody) && /_tell\(/.test(declineBody),
         'only the chairperson is told: announcing a private no to the whole '
         + 'group makes it a public one');
      ok('AND THE HANDOVER IS AUDITED',
         /stokvel\.chair_handed_over/.test(ROUTES) && /stokvel\.chair_offered/.test(ROUTES),
         'the group’s account changing hands with no record is unpickable later');
      ok('  the record saying the account moved too',
         /The account moved with it/.test(ROUTES), 'so a reader knows what changed');
    }

    console.log('\nand the screen says what accepting means before it is accepted');
    {
      const panelBody = (() => {
        const a = PORTAL.indexOf('function _svChairHandoverPanel(');
        const b = a >= 0 ? PORTAL.indexOf('\n}', a) : -1;
        return a >= 0 && b > a ? PORTAL.slice(a, b) : '';
      })();
      ok('there is a panel for the offer', !!panelBody, `${panelBody.length} chars`);
      /* THE PANEL IS WHAT THEY READ FIRST \u2014 before any dialog. A nominee
         who taps Accept having been told only "you have been asked" has
         not been told what they are accepting. */
      ok('  AND IT TELLS THE NOMINEE THE ACCOUNT MOVES TO THEM',
         /account moves to you/i.test(panelBody),
         'the dialog says it too, but this is the screen they read first');
      ok('  the nominee is offered accept and decline',
         /svAcceptChair\(/.test(PORTAL) && /svDeclineChair\(/.test(PORTAL));
      ok('  the chair can withdraw it', /svWithdrawChairOffer\(/.test(PORTAL));
      /* THE CONFIRMATION ITSELF, by its own bounds. The phrase appears
         in the panel too, so a probe over the whole file passes while
         the dialog that actually takes the account says nothing. */
      const acceptBody = (() => {
        const a = PORTAL.indexOf('async function svAcceptChair(');
        const b = a >= 0 ? PORTAL.indexOf('\n}', a) : -1;
        return a >= 0 && b > a ? PORTAL.slice(a, b) : '';
      })();
      ok('the accept confirmation is findable', !!acceptBody, `${acceptBody.length} chars`);
      ok('AND ACCEPTING SAYS THE ACCOUNT MOVES',
         /account moves to you/i.test(acceptBody),
         'this is what a member is taking on, and it is other people’s savings');
      ok('  and that they become responsible for the group',
         /responsible for running it/i.test(acceptBody), acceptBody.slice(0, 80));
      ok('  and that it is not a key to the money',
         /does NOT\s*<\/strong>?\s*let you take|does NOT let you take/i.test(PORTAL)
         || /not.{0,40}let you take the group/i.test(PORTAL),
         'otherwise "chairperson" reads as "can withdraw"');
      ok('  and the offer is shown to the rest of the group too',
         /The chair has been offered to/.test(PORTAL),
         'the account is about to change hands; the group is entitled to know');
    }

    await clean();
  } catch (e) {
    fail++; console.log(`  ✗ the check could not run\n      ${e.stack || e.message}`);
  } finally {
    if (srv) srv.close();
    await db.end().catch(() => {});
    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
  }
})();
