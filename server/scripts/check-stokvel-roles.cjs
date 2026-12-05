#!/usr/bin/env node
/* The chairperson can give a member an office, and take it back.
 *
 * ASKED FOR: "For groups give the chairperson the ability to allocate
 * roles to the members so they can also administer the stokvel."
 *
 * THE OFFICES EXISTED AND NOTHING COULD GIVE THEM OUT.
 * stokvel_members.role has four values and about ten endpoints gate on
 * three of them - inviting a member, levying a fine, planning a payout,
 * asking the group to close, proposing a mandate change. But the only
 * writes of that column anywhere were:
 *
 *   'chairperson' to whoever opened the group        routes/tables.js
 *   'chairperson' to an heir when the chair exits    services/stokvelShares
 *   'member', hardcoded, to everyone who accepts     services/stokvelInvites
 *
 * So TREASURER AND SECRETARY WERE UNREACHABLE STATES. The platform told
 * every group "The chairperson, secretary or treasurer sets this" on its
 * own setup checklist while neither of the last two could exist, and
 * every committee power rested on one person who could not share it.
 *
 * THE THREE RULES THAT MATTER, each a way to lose control of a group:
 *   - only the CHAIR may assign. A treasurer who could appoint treasurers
 *     is a committee that grows itself, and the group never decided that.
 *   - the CHAIR IS NOT ASSIGNABLE. A stokvel's chairperson is also the
 *     sub-account's parent_investor_id: groupForCaller grants access on
 *     that column and mayInvite reads it, so a role written here without
 *     moving the account would leave two people holding the chair's
 *     powers and the money owned by the one who no longer holds it.
 *   - an office is NOT a signature. is_signatory is granted by the
 *     member's own act to the quorum, and nothing here may touch it.
 *
 * Run: node server/scripts/check-stokvel-roles.cjs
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

const SRC    = fs.readFileSync(path.join(ROOT, 'server/services/stokvelRoles.js'), 'utf8');
const PORTAL = fs.readFileSync(path.join(ROOT, 'js/portal-core.js'), 'utf8');
const NOTIFY = fs.readFileSync(path.join(ROOT, 'server/services/stokvelNotify.js'), 'utf8');

(async () => {
  if (!process.env.DATABASE_URL) { console.log('\n  SKIP  no DATABASE_URL'); process.exit(0); }
  const db = new Pool({ connectionString: process.env.DATABASE_URL });
  let srv;
  try {
    const r = (await db.query(
      `SELECT to_regclass('public.stokvel_members') IS NOT NULL AS ready`)).rows[0];
    if (!r.ready) { console.log('\n  SKIP  no stokvel_members table here'); return; }

    const CHAIR = 'INV-ROLE-CHAIR', M1 = 'INV-ROLE-M1', M2 = 'INV-ROLE-M2',
          INVITED = 'INV-ROLE-INV', OUTSIDER = 'INV-ROLE-OUT';
    const GID = 'SA-ROLE-CHK';
    const clean = async () => {
      await db.query(`DELETE FROM stokvel_members WHERE sub_account_id LIKE 'SA-ROLE-CHK%'`);
      await db.query(`DELETE FROM sub_accounts    WHERE id LIKE 'SA-ROLE-CHK%'`);
      await db.query(`DELETE FROM investors       WHERE id LIKE 'INV-ROLE-%'`);
    };
    await clean();

    const mkInv = (id, first) => db.query(
      `INSERT INTO investors (id, first_name, last_name, email, status, kyc_status)
       VALUES ($1,$2,'Test',$3,'active','approved')`,
      [id, first, `${id.toLowerCase()}@example.test`]);
    await mkInv(CHAIR, 'Razia'); await mkInv(M1, 'Thabo'); await mkInv(M2, 'Nandi');
    await mkInv(INVITED, 'Sipho'); await mkInv(OUTSIDER, 'Lerato');

    await db.query(
      `INSERT INTO sub_accounts (id, parent_investor_id, account_type, name, wallet_balance, status)
       VALUES ($1,$2,'stokvel','Ingcebo Test',0,'active')`, [GID, CHAIR]);
    const mkMember = (inv, role, status) => db.query(
      `INSERT INTO stokvel_members (id, sub_account_id, investor_id, role, is_signatory, status, joined_at)
       VALUES ($1,$2,$3,$4,false,$5,NOW())`,
      ['SM-ROLE-' + inv.slice(-6), GID, inv, role, status]);
    /* A SECOND GROUP WHOSE OPENER'S ROW IS NOT 'chairperson'. This is
       the case that makes the self-check real: mayAssignRoles admits
       i_opened_it on its own, so an opener whose roster row says
       'member' passes the permission gate and is NOT caught by the
       "that member is the chairperson" guard. Without the self-check
       they could appoint themselves. routes/stokvels reads the same
       pair, which is why it exists at all. */
    const GID2 = 'SA-ROLE-CHK-2';
    await db.query(
      `INSERT INTO sub_accounts (id, parent_investor_id, account_type, name, wallet_balance, status)
       VALUES ($1,$2,'stokvel','Opener Test',0,'active')`, [GID2, M2]);
    await db.query(
      `INSERT INTO stokvel_members (id, sub_account_id, investor_id, role, is_signatory, status, joined_at)
       VALUES ('SM-ROLE-O1',$1,$2,'member',false,'active',NOW()),
              ('SM-ROLE-O2',$1,$3,'member',false,'active',NOW())`, [GID2, M2, M1]);

    await mkMember(CHAIR, 'chairperson', 'active');
    await mkMember(M1, 'member', 'active');
    await mkMember(M2, 'member', 'active');
    await mkMember(INVITED, 'member', 'invited');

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
    const setRole = (who, target, role) =>
      call('PUT', `/api/stokvels/${GID}/members/${target}/role`, tok(who), { role });
    const roleOf = async inv => (await db.query(
      `SELECT role FROM stokvel_members WHERE sub_account_id = $1 AND investor_id = $2`,
      [GID, inv])).rows[0].role;
    const sigOf = async inv => (await db.query(
      `SELECT is_signatory FROM stokvel_members WHERE sub_account_id = $1 AND investor_id = $2`,
      [GID, inv])).rows[0].is_signatory;

    console.log('\nthe chairperson can appoint a treasurer and a secretary');
    {
      const a = await setRole(CHAIR, M1, 'treasurer');
      ok('THE APPOINTMENT IS ACCEPTED', a.status === 200,
         `${a.status} ${JSON.stringify(a.body).slice(0, 200)}`);
      ok('  AND THE ROLE IS ACTUALLY WRITTEN',
         await roleOf(M1) === 'treasurer', await roleOf(M1));
      ok('  and the response says what they now are',
         a.body.data && a.body.data.role === 'treasurer', JSON.stringify(a.body));

      const b = await setRole(CHAIR, M2, 'secretary');
      ok('and a secretary too', b.status === 200 && await roleOf(M2) === 'secretary',
         `${b.status} ${await roleOf(M2)}`);

      /* THE WHOLE POINT: the office has to carry the committee powers,
         or it is a label. mayInvite is the one gate the other nine
         endpoints read. */
      const invites = require(path.join(ROOT, 'server/services/stokvelInvites.js'));
      ok('AND THE OFFICE CARRIES THE COMMITTEE POWERS',
         invites.mayInvite({ my_role: 'treasurer' }) === true
         && invites.mayInvite({ my_role: 'secretary' }) === true,
         'an office that does not let them administer anything is a label');
      ok('  which a plain member still does not have',
         invites.mayInvite({ my_role: 'member' }) === false);
    }

    console.log('\nand can take it back');
    {
      const a = await setRole(CHAIR, M1, 'member');
      ok('STANDING SOMEBODY DOWN WORKS', a.status === 200 && await roleOf(M1) === 'member',
         `${a.status} ${await roleOf(M1)}`);
      const ROLES = require(path.join(ROOT, 'server/services/stokvelRoles.js'));
      ok('  a chairperson who could appoint but not un-appoint has a committee '
         + 'they cannot change', ROLES.ASSIGNABLE.includes('member'));
      /* The list itself, not only the branch that reads it: the explicit
         chairperson refusal is checked first, so an ASSIGNABLE that
         quietly grew the chair would never show until that branch moved. */
      ok('  AND THE ASSIGNABLE LIST ITSELF EXCLUDES THE CHAIR',
         !ROLES.ASSIGNABLE.includes('chairperson'),
         ROLES.ASSIGNABLE.join(', '));
      await setRole(CHAIR, M1, 'treasurer');
    }

    console.log('\nbut the chair is not handed over here, because it owns the account');
    {
      const before = await roleOf(M2);
      const a = await setRole(CHAIR, M2, 'chairperson');
      ok('APPOINTING A CHAIRPERSON IS REFUSED', a.status === 400,
         `${a.status} ${JSON.stringify(a.body)}`);
      ok('  saying why, and what to do instead',
         /owns the group/i.test(a.body.error || '') && /speak to us/i.test(a.body.error || ''),
         a.body.error);
      ok('  AND NOTHING MOVED', await roleOf(M2) === before, await roleOf(M2));

      /* From the other end: the chair's own row is not demotable either. */
      const b = await setRole(CHAIR, CHAIR, 'member');
      ok('AND THE CHAIR CANNOT STAND THEMSELVES DOWN', b.status === 400,
         `${b.status} ${JSON.stringify(b.body)}`);
      ok('  so a group is never left without one',
         await roleOf(CHAIR) === 'chairperson', await roleOf(CHAIR));

      /* The account's owner is untouched throughout, which is the thing
         the refusal exists to protect. */
      const { rows: [sa] } = await db.query(
        'SELECT parent_investor_id FROM sub_accounts WHERE id = $1', [GID]);
      ok('  and the group’s account still belongs to the chair',
         sa.parent_investor_id === CHAIR, sa.parent_investor_id);
    }

    console.log('\nand an opener cannot quietly appoint themselves');
    {
      /* mayAssignRoles admits i_opened_it alone, so this person passes
         the permission gate while their roster row says 'member'. The
         "already the chairperson" guard does not catch them, because
         they are not one. Only the self-check does. */
      const mine = (target, role) =>
        call('PUT', `/api/stokvels/${GID2}/members/${target}/role`, tok(M2), { role });
      const before = (await db.query(
        `SELECT role FROM stokvel_members WHERE sub_account_id = $1 AND investor_id = $2`,
        [GID2, M2])).rows[0].role;
      const a = await mine(M2, 'treasurer');
      ok('AN OPENER CANNOT GIVE THEMSELVES AN OFFICE', a.status === 400,
         `${a.status} ${JSON.stringify(a.body)}`);
      ok('  and their row is untouched',
         (await db.query(`SELECT role FROM stokvel_members WHERE sub_account_id = $1 AND investor_id = $2`,
           [GID2, M2])).rows[0].role === before, before);
      /* But they CAN appoint somebody else: opening the group is the
         chair's row on a group whose roster predates its member record,
         and refusing them entirely would leave that group with nobody
         who can appoint. */
      const b = await mine(M1, 'treasurer');
      ok('  though they can still appoint another member', b.status === 200,
         `${b.status} ${JSON.stringify(b.body)}`);
    }

    console.log('\nand a sitting chairperson cannot be stood down by another');
    {
      /* The role column's CHECK permits two chairpersons, so the guard
         has to hold for somebody else's row, not only the caller's. */
      await db.query(
        `INSERT INTO stokvel_members (id, sub_account_id, investor_id, role, is_signatory, status, joined_at)
         VALUES ('SM-ROLE-CO',$1,$2,'chairperson',false,'active',NOW())`, [GID, OUTSIDER]);
      const a = await setRole(CHAIR, OUTSIDER, 'member');
      ok('ANOTHER CHAIRPERSON\u2019S ROW IS REFUSED TOO', a.status === 400,
         `${a.status} ${JSON.stringify(a.body)}`);
      ok('  for the same reason: the chair owns the account',
         /owns the group/i.test(a.body.error || ''), a.body.error);
      ok('  and they are still the chairperson',
         await roleOf(OUTSIDER) === 'chairperson', await roleOf(OUTSIDER));
      await db.query(`DELETE FROM stokvel_members WHERE id = 'SM-ROLE-CO'`);
    }

    console.log('\nand only the chairperson may do it');
    {
      /* M1 is the treasurer by now: a committee member, and still not
         allowed. This is the rule that stops a committee growing itself. */
      const before = await roleOf(M2);
      const a = await setRole(M1, M2, 'treasurer');
      ok('A TREASURER CANNOT APPOINT ANYBODY', a.status === 403,
         `${a.status} ${JSON.stringify(a.body)}`);
      ok('  and is told it is the chairperson’s to do',
         /only the chairperson/i.test(a.body.error || ''), a.body.error);
      ok('  with nothing changed', await roleOf(M2) === before);

      const b = await setRole(OUTSIDER, M1, 'member');
      ok('AND SOMEBODY NOT IN THE GROUP SEES NO SUCH GROUP', b.status === 404,
         `${b.status} ${JSON.stringify(b.body)}`);
      ok('  with nothing changed', await roleOf(M1) === 'treasurer');
    }

    console.log('\nand an office goes only to somebody actually in the group');
    {
      const a = await setRole(CHAIR, INVITED, 'treasurer');
      ok('AN INVITED MEMBER WHO HAS NOT ACCEPTED CANNOT HOLD ONE', a.status === 404,
         `${a.status} ${JSON.stringify(a.body)}`);
      ok('  and their row is untouched', await roleOf(INVITED) === 'member');

      const b = await setRole(CHAIR, OUTSIDER, 'treasurer');
      ok('nor can somebody who was never a member', b.status === 404, `${b.status}`);

      const c = await setRole(CHAIR, M2, 'auditor');
      ok('and an office the group does not have is refused', c.status === 400,
         `${c.status} ${JSON.stringify(c.body)}`);
      const d = await setRole(CHAIR, M2, '');
      ok('  as is none at all', d.status === 400, `${d.status}`);
    }

    console.log('\nand an office is never a signature');
    {
      /* THE LINE THAT MUST NOT BE CROSSED. Who signs for the group's
         money is the mandate, granted by the member's own act to the
         quorum. A route that could make a treasurer a signatory would be
         a way round it. */
      ok('APPOINTING SOMEBODY DOES NOT MAKE THEM A SIGNATORY',
         await sigOf(M1) === false && await sigOf(M2) === false,
         `${await sigOf(M1)} / ${await sigOf(M2)}`);
      ok('  and the service never writes that column',
         !/is_signatory\s*=/.test(SRC),
         'who signs is services/stokvelFoundingMandate and nowhere else');
      ok('  nor the status column, so this cannot remove anybody',
         !/SET[\s\S]{0,80}status\s*=/.test(SRC), SRC.slice(0, 1));

      /* BELT AND BRACES, asserted because that is the only way to see
         them. Both guard a race this check cannot stage: the row is
         locked while it is read, and the write re-states the status it
         was selected on, so a membership that ends between the two does
         not get an office anyway. */
      ok('  the row is locked while it is read',
         /FOR UPDATE OF m/.test(SRC),
         'two appointments at once would otherwise read the same row');
      ok('  and the write re-states the status it selected on',
         /UPDATE stokvel_members[\s\S]{0,200}WHERE sub_account_id = \$1 AND investor_id = \$2 AND status = 'active'/
           .test(SRC),
         'so a membership that ends between the read and the write takes '
         + 'no office with it');
    }

    console.log('\nand the group is told, not just the person appointed');
    {
      /* EXPORTED, not merely defined, and matched whole: a probe for
         /async function roleChanged/ passes just as happily on
         roleChangedUnused, which the route would never call. */
      const NOTIFY_MOD = require(path.join(ROOT, 'server/services/stokvelNotify.js'));
      ok('there is a notification for it',
         typeof NOTIFY_MOD.roleChanged === 'function',
         Object.keys(NOTIFY_MOD).join(', '));
      ok('  and the route calls it by that name',
         /n\.roleChanged\(/.test(
           fs.readFileSync(path.join(ROOT, 'server/routes/stokvels.js'), 'utf8')));
      ok('  sent to every other active member',
         /roleChanged[\s\S]{0,2200}status = 'active' AND m\.investor_id <> \$2/.test(NOTIFY),
         'an office spends the other members’ standing; they are the ones who need to know');
      ok('  and it says the mandate is unchanged',
         /roleChanged[\s\S]{0,3000}who signs is the/.test(NOTIFY),
         'otherwise a member reads "treasurer" as "can take the money out"');
      ok('AND THE ROUTE AUDITS IT',
         /stokvel\.role_changed/.test(
           fs.readFileSync(path.join(ROOT, 'server/routes/stokvels.js'), 'utf8')),
         'a committee change with no record is the one nobody can unpick later');
    }

    console.log('\nand the roster offers the control to the chair alone');
    {
      ok('the roster has a role cell', /function _svRoleCell/.test(PORTAL));
      ok('  shown as plain text to anybody but the chair',
         /if \(!iAmChair \|\| role === 'chairperson' \|\| m\.is_me/.test(PORTAL),
         'offering a control the server always refuses is worse than offering none');
      ok('  and the chair is read the same way the server reads it',
         /g\.i_opened_it \|\| String\(g\.my_role \|\| ''\) === 'chairperson'/.test(PORTAL),
         'the portal and the route must agree on who the chair is');
      ok('  the select offers no chairperson option',
         !/\['chairperson', 'Chairperson'\]/.test(PORTAL),
         'the server refuses it, so the UI must not ask for it');
      ok('AND THE CONFIRMATION SAYS WHAT THE OFFICE CARRIES',
         /invite members, record fines and plan a payout/.test(PORTAL),
         'a select on a roster is one mis-tap from giving somebody the standing '
         + 'to fine the others');
      ok('  and that it is not a signature',
         /does NOT let them sign/i.test(PORTAL), PORTAL.slice(0, 1));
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
