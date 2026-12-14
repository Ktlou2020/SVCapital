'use strict';
/* ═══════════════════════════════════════════════════════════
   Stokvels — what a member of a group may see.

   A stokvel is a sub_accounts row of type 'stokvel'. Before this, the only
   person who could see one was the investor in parent_investor_id: the
   chairperson, who opened it. The generic table reader scopes an investor to
   sub_accounts.parent_investor_id and can express nothing else, because it
   filters on ONE column — and "the group I am a member of" is not a column,
   it is a join.

   That is why these are hand-written endpoints rather than another entry in
   that map. Every one of them resolves the caller's membership first and
   answers from the group it found, so there is no request shape in which a
   stokvel id supplied by the caller reaches a query without having been
   checked against them.

   Phase 1 was read-only. Phase 2 adds the mandate: a request to take money
   out, and the signatory votes against it. These endpoints write, but they
   write AUTHORITY, never money — the request is a permission slip and the
   existing withdrawal route is still the only thing that moves a rand. That
   separation is deliberate: the gate can be reasoned about on its own, and
   a bug here withholds money rather than releasing it.
   ═══════════════════════════════════════════════════════════ */

const router = require('express').Router();
const pool   = require('../db/pool');
const { requireAuth } = require('../middleware/auth');
const mandate = require('../services/stokvelMandate');
const crypto  = require('crypto');
const contributions = require('../services/stokvelContributions');
const invites       = require('../services/stokvelInvites');
const founding    = require('../services/stokvelFoundingMandate');
const shares        = require('../services/stokvelShares');
const mandateChange = require('../services/stokvelMandateChange');
const proposals     = require('../services/stokvelProposals');
const groupDocs     = require('../services/stokvelDocuments');
const schedules     = require('../services/stokvelSchedule');
const noticeFund    = require('../services/noticeFund');
const cash          = require('../services/stokvelCash');
const { actorFromRequest } = require('../services/ledger');
const audit = require('../services/audit');
const roles = require('../services/stokvelRoles');
const handover = require('../services/stokvelChairHandover');
/* Lazily required, and never awaited in a way that can fail a request: a
   mandate that cannot send an email must still record the vote. */
let _notify = null;
function notify() {
  if (!_notify) { try { _notify = require('../services/stokvelNotify'); } catch (_) {} }
  return _notify;
}

router.use(requireAuth);

/* The caller's own investor id. Staff carry no investor_id, and a stokvel is
   a client-facing view — staff read the same data through the admin console,
   which has its own routes and its own audit. */
function callerInvestorId(req) {
  /* investorId, camelCase, is what signToken actually puts in the JWT.
     This read investor_id alone, which is undefined on every real token —
     so every endpoint in this file answered "no stokvels" to everybody,
     and the checks passed because they signed a token shape the platform
     does not issue. Both spellings are accepted, as everywhere else in
     server/routes, because a token minted before a rename is still a
     token somebody is holding. */
  const id = req.user && (req.user.investorId || req.user.investor_id);
  return id ? String(id) : null;
}

/* ─── The membership guard ─────────────────────────────────────────────
   One definition, used by every endpoint below that takes an :id. Returns
   the group when the caller may see it and null when they may not, and the
   two cases the caller may see it in are the two that exist:

     · they are an ACTIVE member of it, or
     · they opened it, which is the chairperson's row today.

   'invited' is not 'active'. Somebody who has been added but has not accepted
   can see nothing; somebody who has exited stops seeing it the moment their
   row says so. Both are the point of having a status at all.
   ──────────────────────────────────────────────────────────────────── */
async function groupForCaller(investorId, groupId) {
  if (!investorId || !groupId) return null;
  const { rows } = await pool.query(
    `SELECT s.*,
            m.role          AS my_role,
            m.is_signatory  AS my_is_signatory,
            (s.parent_investor_id = $1) AS i_opened_it
       FROM sub_accounts s
       LEFT JOIN stokvel_members m
              ON m.sub_account_id = s.id
             AND m.investor_id    = $1
             AND m.status         = 'active'
      /* AND HAS NOT LEFT. parent_investor_id grants access on its own,
         which is right while the person who opened the account is still in
         the group and wrong the moment they are not: a chairperson could
         exit, be paid out, and keep seeing the wallet, the roster, every
         member's share — and keep inviting people, because mayInvite reads
         the same column. Ownership moves on exit (stokvelShares.settleExit),
         so this is belt and braces; it is here because the cost of the
         belt failing is somebody who left watching the group's money. */
      WHERE s.id = $2
        AND s.account_type = 'stokvel'
        AND (m.id IS NOT NULL OR (s.parent_investor_id = $1 AND NOT EXISTS (
              SELECT 1 FROM stokvel_members x
               WHERE x.sub_account_id = s.id AND x.investor_id = $1
                 AND x.status = 'exited')))`,
    [investorId, groupId]
  );
  return rows[0] || null;
}

/* When an investment into this pool would come back: the pool's own
   maturity date when it has one, otherwise today plus its term. A date
   string, or null when neither is known. */
function maturityOf(p) {
  if (!p) return null;
  if (p.maturity_date) return new Date(p.maturity_date).toISOString().slice(0, 10);
  const months = Number(p.term_months) || 0;
  if (!months) return null;
  const d = new Date();
  d.setMonth(d.getMonth() + months);
  return d.toISOString().slice(0, 10);
}

/* The sentence a signatory needs when money would still be invested on the
   day the group has locked it until — the day it means to pay out. */
function lockDateWarning(lockDate, maturity) {
  if (!lockDate || !maturity) return null;
  const lock = new Date(lockDate).toISOString().slice(0, 10);
  if (maturity <= lock) return null;
  return `This investment matures around ${maturity}, after the group’s lock date of ${lock}. `
       + 'The money will not be back in the wallet in time for a payout on that date.';
}

/* ─── GET /api/stokvels — the groups I am in ─────────────────────────── */
router.get('/', async (req, res) => {
  const me = callerInvestorId(req);
  if (!me) return res.json({ data: [] });
  try {
    const { rows } = await pool.query(
      `SELECT s.id, s.name, s.stokvel_reg_number, s.status,
              s.wallet_balance, s.total_invested, s.total_returns,
              s.savings_goal, s.savings_goal_label,
              m.role         AS my_role,
              m.is_signatory AS my_is_signatory,
              (s.parent_investor_id = $1) AS i_opened_it,
              (SELECT COUNT(*)::int FROM stokvel_members x
                WHERE x.sub_account_id = s.id AND x.status = 'active') AS active_members,
              /* What this member has to DO, on the card, before they open
                 anything. Push and email both fail silently and for
                 different people — one never granted permission, the other's
                 address bounces — and the app is the one surface that
                 cannot. A request waiting on somebody who is holding the
                 phone should be visible on it.

                 Counted only where their vote would count (a signatory who
                 has not yet voted on a live request), so the number is
                 always something they can act on rather than news. */
              (SELECT COUNT(*)::int
                 FROM stokvel_withdrawal_requests r
                WHERE r.sub_account_id = s.id
                  AND r.status = 'pending'
                  AND r.expires_at > NOW()
                  AND m.is_signatory = true
                  AND NOT EXISTS (SELECT 1 FROM stokvel_request_approvals v
                                   WHERE v.request_id = r.id AND v.investor_id = $1)
              ) AS awaiting_my_vote,
              (SELECT COALESCE(SUM(c.amount_due - c.amount_paid), 0)
                 FROM stokvel_contributions c
                WHERE c.sub_account_id = s.id
                  AND c.investor_id = $1
                  AND c.status = 'due'
                  AND (c.amount_due - c.amount_paid) > 0
              ) AS my_outstanding
         FROM sub_accounts s
         LEFT JOIN stokvel_members m
                ON m.sub_account_id = s.id
               AND m.investor_id    = $1
               AND m.status         = 'active'
        WHERE s.account_type = 'stokvel'
          AND (m.id IS NOT NULL OR (s.parent_investor_id = $1 AND NOT EXISTS (
                SELECT 1 FROM stokvel_members x
                 WHERE x.sub_account_id = s.id AND x.investor_id = $1
                   AND x.status = 'exited')))
        ORDER BY s.name ASC`,
      [me]
    );
    return res.json({ data: rows });
  } catch (err) {
    console.error('[stokvels] list failed:', err.message);
    return res.status(500).json({ error: 'Could not load your groups.' });
  }
});

/* ═══ Invitations ═══════════════════════════════════════════════════
   Declared BEFORE the /:id routes below. Express matches in order, and
   '/invites/mine' would otherwise be a candidate for anything shaped like
   '/:id/...' as those patterns grow — a bug that would present as "my
   invitations endpoint returns a stokvel".

   The flow has no link in it. An invitation is ADDRESSED to an email or a
   cell number, and the invitee finds it by signing in as the person who
   holds that contact; see services/stokvelInvites.js for why a forwardable
   link was the wrong shape for money.
   ═══════════════════════════════════════════════════════════════════ */

/* The signed-in investor, with the contacts an invitation is matched on. */
async function callerContacts(req) {
  const me = callerInvestorId(req);
  if (!me) return null;
  const { rows } = await pool.query(
    'SELECT id, first_name, email, phone FROM investors WHERE id = $1', [me]);
  return rows[0] || null;
}

/* ─── GET /api/stokvels/invites/mine ─────────────────────────────────
   What has been asked of me. The only way an invitation is discovered, so
   it has to be on a screen the invitee already opens. */
router.get('/invites/mine', async (req, res) => {
  try {
    const investor = await callerContacts(req);
    if (!investor) return res.json({ data: [] });
    const rows = await invites.forInvestor(pool, investor);
    /* The mandate goes out with the invitation. A group's founding mandate is
       set by whoever starts it and is checked by nobody — the only thing
       standing between that and somebody's savings is that they were TOLD
       the rules before they agreed to them. So this is not decoration. */
    return res.json({ data: rows.map(v => {
      const d = founding.disclosure(v);
      return {
        id: v.id, stokvel_name: v.stokvel_name, stokvel_reg_number: v.stokvel_reg_number,
        invited_by_name: v.invited_by_name, active_members: v.active_members,
        invitee_name: v.invitee_name, expires_at: v.expires_at, created_at: v.created_at,
        as_signatory: !!v.as_signatory,
        mandate: d,
        mandate_line: founding.disclosureLine(d, !!v.as_signatory),
      };
    }) });
  } catch (err) {
    console.error('[stokvels] invites/mine failed:', err.message);
    return res.status(500).json({ error: 'Could not load your invitations.' });
  }
});

/* ─── POST /api/stokvels/invites/:vid/accept ──────────────────────────
   Accepting is the invitee's own act. Being added to a savings club by
   somebody else, silently, is not joining one.

   What comes out of this is always an ordinary member: never a signatory,
   never an office. The rule lives in the service, where there is no
   parameter that could change it. */
router.post('/invites/:vid/accept', async (req, res) => {
  const client = await pool.connect();
  try {
    const investor = await callerContacts(req);
    /* No release here: the finally below owns it. Releasing twice is an
       error pg throws on the SECOND release, which surfaces as a failure in
       whatever ran next rather than here. */
    if (!investor) return res.status(403).json({ error: 'Investor accounts only.' });
    await client.query('BEGIN');
    const { rows: [invite] } = await client.query(
      'SELECT * FROM stokvel_invites WHERE id = $1 FOR UPDATE', [req.params.vid]);
    if (!invite) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'No such invitation.' });
    }
    /* Addressed to them, still open — and then PROVED: a code sent to the
       invitation's own contact, typed back in. See stokvelInvites.prove. */
    const _no = invites.notAcceptable(invite, investor);
    if (_no) {
      await client.query('ROLLBACK');
      return res.status(_no.status).json({ error: _no.error });
    }
    let _smsOn = false;
    try { _smsOn = !!require('../services/sms').ENABLED; } catch (_) {}
    const proof = await invites.prove(client, invite, investor, {
      code: req.body && req.body.code, resend: !!(req.body && req.body.resend), smsEnabled: _smsOn });
    if (!proof.ok) {
      /* A counted wrong try and a newly issued code are both kept. */
      await client.query(proof.keep ? 'COMMIT' : 'ROLLBACK');
      if (proof.send) {
        const n0 = notify();
        if (n0 && n0.inviteCode) {
          n0.inviteCode({ inviteId: invite.id, code: proof.send })
            .catch(e => console.warn('[stokvels] invite code not sent:', e.message));
        }
      }
      return res.status(proof.status || 400).json({
        error: proof.error, code: proof.status === 428 ? 'proof_required' : undefined });
    }

    const out = await invites.accept(client, invite, investor);
    if (out.error) {
      /* What prove() wrote is kept: a code entered correctly does not have
         to be entered again because the group had a payout waiting. */
      await client.query('COMMIT');
      return res.status(out.status || 400).json({ error: out.error });
    }
    await client.query('COMMIT');

    const n = notify();
    if (n) n.inviteAccepted({ groupId: invite.sub_account_id, investorId: investor.id,
                              invitedBy: invite.invited_by })
            .catch(e => console.warn('[stokvels] notify failed:', e.message));

    return res.json({ data: { id: invite.sub_account_id, joined: true } });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[stokvels] accept failed:', err.message);
    return res.status(500).json({ error: 'Could not accept that invitation.' });
  } finally {
    client.release();
  }
});

/* ─── POST /api/stokvels/invites/:vid/decline ─────────────────────── */
router.post('/invites/:vid/decline', async (req, res) => {
  try {
    const investor = await callerContacts(req);
    if (!investor) return res.status(403).json({ error: 'Investor accounts only.' });
    const { rows: [invite] } = await pool.query(
      'SELECT * FROM stokvel_invites WHERE id = $1', [req.params.vid]);
    if (!invite) return res.status(404).json({ error: 'No such invitation.' });
    const out = await invites.decline(pool, invite, investor);
    if (out.error) return res.status(out.status || 400).json({ error: out.error });
    return res.json({ data: { declined: true } });
  } catch (err) {
    console.error('[stokvels] decline failed:', err.message);
    return res.status(500).json({ error: 'Could not decline that invitation.' });
  }
});

/* ─── A CLOSED OR SUSPENDED GROUP DOES NOTHING ────────────────────────
   Reading is untouched: members of a group that has ended can still see
   what it was and where its money went. But nothing above this line asked
   what state a group was in before changing it. A closed group could still
   invite, and be paid into — money into a group with no signatories left to
   let it out. A suspended one could still vote, pay out and settle exits,
   which is the freeze not freezing anything.

   Members only: to anybody else a group does not exist, closed or not, and
   the route below says so in its own words. */
router.use('/:id', async (req, res, next) => {
  if (req.method === 'GET' || req.method === 'HEAD' || req.params.id === 'invites') return next();
  try {
    const group = await groupForCaller(callerInvestorId(req), req.params.id);
    const state = group && String(group.status || '');
    if (state === 'closed') {
      return res.status(409).json({ error: 'This group has been closed.', code: 'group_closed' });
    }
    if (state === 'suspended') {
      return res.status(409).json({ error: 'This group is suspended \u2014 please contact SV Capital.', code: 'group_suspended' });
    }
  } catch (err) {
    console.error('[stokvels] could not read the group\u2019s state:', err.message);
    return res.status(500).json({ error: 'Could not do that just now.' });
  }
  next();
});

/* ─── POST /api/stokvels/:id/invites ─────────────────────────────────
   The committee asks somebody to join, by name and contact rather than by
   investor id. The staff console path still exists and still works; this is
   what stops onboarding being a staff typing job. */
router.post('/:id/invites', async (req, res) => {
  const me = callerInvestorId(req);
  const client = await pool.connect();
  try {
    const group = await groupForCaller(me, req.params.id);
    if (!group) return res.status(404).json({ error: 'No such stokvel.' });
    await client.query('BEGIN');
    const out = await invites.create(client, group, me, {
      name:  (req.body && req.body.name)  || '',
      email: (req.body && req.body.email) || '',
      cell:  (req.body && req.body.cell)  || '',
      /* A nomination, which confers nothing — see the service. Only offered
         while the group is still founding: once the mandate is in force,
         adding a signatory is a vote, and an invitation that implied
         otherwise would be a promise the platform then refuses to keep. */
      asSignatory: !!(req.body && req.body.as_signatory)
                   && (await founding.state(client, group)).founding,
    });
    if (out.error) {
      await client.query('ROLLBACK');
      return res.status(out.status || 400).json({ error: out.error });
    }
    await client.query('COMMIT');

    /* Sent after the commit, so an invitation that is recorded is never one
       nobody was told about and an invitation somebody was told about is
       never one that rolled back. */
    const n = notify();
    if (n) n.invited({ inviteId: out.invite.id })
            .catch(e => console.warn('[stokvels] notify failed:', e.message));

    return res.status(201).json({ data: {
      id: out.invite.id,
      invitee_name: out.invite.invitee_name,
      contact: invites.maskContact(out.invite),
      already_on_the_platform: !!out.matched,
      expires_at: out.invite.expires_at,
    } });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[stokvels] invite failed:', err.message);
    return res.status(500).json({ error: 'Could not send that invitation.' });
  } finally {
    client.release();
  }
});

/* ─── Cash, recorded at the meeting ──────────────────────────────────
 *
 * See services/stokvelCash.js for why this is two steps and why recording
 * one moves nothing. In short: the money is in the treasurer's hands, not
 * in the group's account, and a share ledger that counted it would be
 * false in the one way this ledger must never be false.
 *
 * RECORDING IS THE COMMITTEE'S, and SETTLING is too — but settling is
 * bounded by a real deposit, so the committee cannot conjure a share out
 * of it. Reading is every member's: a receipt the group cannot see is a
 * treasurer's private note, which is the thing this replaces.
 */
router.get('/:id/cash', async (req, res) => {
  const me = callerInvestorId(req);
  try {
    const group = await groupForCaller(me, req.params.id);
    if (!group) return res.status(404).json({ error: 'No such stokvel.' });
    return res.json({ data: await cash.list(pool, group.id),
                      can_record: invites.mayInvite(group) });
  } catch (err) {
    console.error('[stokvels] cash list failed:', err.message);
    return res.status(500).json({ error: 'Could not load what has been recorded.' });
  }
});

router.post('/:id/cash', async (req, res) => {
  const me = callerInvestorId(req);
  const client = await pool.connect();
  try {
    const group = await groupForCaller(me, req.params.id);
    if (!group) return res.status(404).json({ error: 'No such stokvel.' });
    if (!invites.mayInvite(group)) {
      return res.status(403).json({ error: 'Only the committee can record a payment.' });
    }
    await client.query('BEGIN');
    const out = await cash.record(client, {
      subAccount: group,
      investorId: (req.body && req.body.investor_id) || '',
      amount: req.body && req.body.amount,
      receivedOn: (req.body && req.body.received_on) || '',
      method: (req.body && req.body.method) || 'cash',
      note: (req.body && req.body.note) || '',
      recordedBy: me,
    });
    if (out.error) { await client.query('ROLLBACK'); return res.status(400).json({ error: out.error }); }
    await client.query('COMMIT');
    await audit.log({
      actorId: req.user && req.user.id, actorEmail: req.user && req.user.email,
      actorRole: req.user && req.user.role,
      action: 'stokvel.cash_recorded',
      entityType: 'stokvel_cash_receipts', entityId: out.receipt.id,
      description: `Recorded R${Number(out.receipt.amount).toFixed(2)} received from `
                 + `${req.body.investor_id} for ${group.id} on ${out.receipt.received_on}`,
    }).catch(() => {});
    return res.status(201).json({ data: out.receipt });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[stokvels] cash record failed:', err.message);
    return res.status(500).json({ error: 'Could not record that payment.' });
  } finally {
    client.release();
  }
});

router.delete('/:id/cash/:cid', async (req, res) => {
  const me = callerInvestorId(req);
  const client = await pool.connect();
  try {
    const group = await groupForCaller(me, req.params.id);
    if (!group) return res.status(404).json({ error: 'No such stokvel.' });
    if (!invites.mayInvite(group)) {
      return res.status(403).json({ error: 'Only the committee can call a record back.' });
    }
    await client.query('BEGIN');
    const out = await cash.cancel(client, { subAccount: group, receiptId: req.params.cid, by: me });
    if (out.error) { await client.query('ROLLBACK'); return res.status(400).json({ error: out.error }); }
    await client.query('COMMIT');
    return res.json({ data: out });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[stokvels] cash cancel failed:', err.message);
    return res.status(500).json({ error: 'Could not call that record back.' });
  } finally {
    client.release();
  }
});

/* The money has arrived. Match what was recorded to it, oldest first, and
   never for more than the deposit brought in. */
router.post('/:id/cash/settle', async (req, res) => {
  const me = callerInvestorId(req);
  const client = await pool.connect();
  try {
    const group = await groupForCaller(me, req.params.id);
    if (!group) return res.status(404).json({ error: 'No such stokvel.' });
    if (!invites.mayInvite(group)) {
      return res.status(403).json({ error: 'Only the committee can settle against a deposit.' });
    }
    await client.query('BEGIN');
    const out = await cash.settle(client, {
      subAccount: group,
      reference: (req.body && req.body.reference) || '',
      actor: [req.user && req.user.firstName, req.user && req.user.lastName]
               .filter(Boolean).join(' ') || 'the committee',
    });
    if (out.error) { await client.query('ROLLBACK'); return res.status(400).json({ error: out.error }); }
    await client.query('COMMIT');
    await audit.log({
      actorId: req.user && req.user.id, actorEmail: req.user && req.user.email,
      actorRole: req.user && req.user.role,
      action: 'stokvel.cash_settled',
      entityType: 'sub_accounts', entityId: group.id,
      description: `Settled ${out.settled.length} recorded payment(s) totalling `
                 + `R${Number(out.total).toFixed(2)} against deposit ${out.deposit.reference}`,
    }).catch(() => {});
    return res.json({ data: out });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[stokvels] cash settle failed:', err.message);
    return res.status(500).json({ error: 'Could not settle those payments.' });
  } finally {
    client.release();
  }
});

/* ─── POST /api/stokvels/:id/invites/bulk ────────────────────────────
 *
 * A STOKVEL ARRIVES WITH A ROSTER. It has existed for nine years; the
 * members are in a WhatsApp group or a book. Asking a committee to type
 * twenty invitations one at a time, each with a name, an email and a cell
 * number, is the difference between "we did it at the meeting" and "we will
 * do it sometime", and sometime does not come.
 *
 * EACH ROW IS ITS OWN TRANSACTION, deliberately. One duplicate or one
 * malformed address in a pasted list must not roll back the nineteen that
 * were fine — the committee would have no way to tell which had been sent
 * and would paste the lot again. Every row comes back as sent or as
 * skipped with the reason, in the order given, so the screen can show what
 * happened line by line.
 *
 * NO SIGNATORY NOMINATIONS HERE. One at a time, a nomination is a
 * deliberate act with the founding state checked in front of the person
 * doing it; twenty at a time it is a checkbox nobody read. The committee
 * nominates signatories individually, which is also how the mandate screen
 * already works.
 */
router.post('/:id/invites/bulk', async (req, res) => {
  const me = callerInvestorId(req);
  const client = await pool.connect();
  try {
    const group = await groupForCaller(me, req.params.id);
    if (!group) return res.status(404).json({ error: 'No such stokvel.' });
    if (!invites.mayInvite(group)) {
      return res.status(403).json({ error: 'Only the committee can invite members.' });
    }

    const rows = Array.isArray(req.body && req.body.people) ? req.body.people : null;
    if (!rows || !rows.length) return res.status(400).json({ error: 'Give at least one person.' });
    /* A cap, not a page. Fifty is larger than any stokvel we have seen and
       small enough that a mistaken paste cannot send a thousand. */
    if (rows.length > 50) {
      return res.status(400).json({ error: 'Fifty at a time is the most. Send the rest after these.' });
    }

    const sent = [], skipped = [];
    for (let i = 0; i < rows.length; i += 1) {
      const p = rows[i] || {};
      try {
        await client.query('BEGIN');
        const out = await invites.create(client, group, me, {
          name:  p.name  || '',
          email: p.email || '',
          cell:  p.cell  || '',
          asSignatory: false,
        });
        if (out.error) {
          await client.query('ROLLBACK');
          skipped.push({ at: i, name: p.name || '', reason: out.error });
          continue;
        }
        await client.query('COMMIT');
        sent.push({ at: i, id: out.invite.id, invitee_name: out.invite.invitee_name,
                    contact: invites.maskContact(out.invite),
                    already_on_the_platform: !!out.matched });
      } catch (e) {
        await client.query('ROLLBACK').catch(() => {});
        skipped.push({ at: i, name: p.name || '', reason: 'Could not send this one.' });
        console.error('[stokvels] bulk invite row failed:', e.message);
      }
    }

    /* After every commit, as the single invite does: an invitation that is
       recorded is never one nobody was told about. */
    const n = notify();
    if (n) for (const s of sent) {
      n.invited({ inviteId: s.id }).catch(e => console.warn('[stokvels] notify failed:', e.message));
    }

    return res.status(sent.length ? 201 : 400).json({ data: { sent, skipped } });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[stokvels] bulk invite failed:', err.message);
    return res.status(500).json({ error: 'Could not send those invitations.' });
  } finally {
    client.release();
  }
});

/* ─── GET /api/stokvels/:id/invites ──────────────────────────────────
   Who has been asked, visible to every member. The same reason the
   contribution list is: a group that cannot see who was invited cannot see
   who is about to have a say in its money.

   Contacts are MASKED for everyone — the roster being public is not a
   reason to publish an address. The committee sees whether an invitation
   can still be acted on, which is what lets them notice that somebody was
   invited at an address they do not use. */
router.get('/:id/invites', async (req, res) => {
  const me = callerInvestorId(req);
  try {
    const group = await groupForCaller(me, req.params.id);
    if (!group) return res.status(404).json({ error: 'No such stokvel.' });
    const { rows } = await pool.query(
      `SELECT v.id, v.invitee_name, v.email, v.cell, v.status, v.expires_at, v.created_at,
              v.matched_investor_id IS NOT NULL AS already_on_the_platform,
              i.first_name AS invited_by_name
         FROM stokvel_invites v
         LEFT JOIN investors i ON i.id = v.invited_by
        WHERE v.sub_account_id = $1
        ORDER BY (v.status = 'pending') DESC, v.created_at DESC
        LIMIT 100`, [group.id]);
    return res.json({ data: rows.map(v => ({
      id: v.id, invitee_name: v.invitee_name,
      contact: invites.maskContact(v),
      status: new Date(v.expires_at) <= new Date() && v.status === 'pending' ? 'expired' : v.status,
      already_on_the_platform: v.already_on_the_platform,
      invited_by_name: v.invited_by_name,
      expires_at: v.expires_at, created_at: v.created_at,
    })), can_invite: invites.mayInvite(group) });
  } catch (err) {
    console.error('[stokvels] invites failed:', err.message);
    return res.status(500).json({ error: 'Could not load the invitations.' });
  }
});

/* ─── DELETE /api/stokvels/:id/invites/:vid ──────────────────────── */
router.delete('/:id/invites/:vid', async (req, res) => {
  const me = callerInvestorId(req);
  try {
    const group = await groupForCaller(me, req.params.id);
    if (!group) return res.status(404).json({ error: 'No such stokvel.' });
    const out = await invites.revoke(pool, group, req.params.vid);
    if (out.error) return res.status(out.status || 400).json({ error: out.error });
    return res.json({ data: { revoked: true } });
  } catch (err) {
    console.error('[stokvels] revoke failed:', err.message);
    return res.status(500).json({ error: 'Could not withdraw that invitation.' });
  }
});

/* ─── GET /api/stokvels/:id ──────────────────────────────────────────── */
router.get('/:id', async (req, res) => {
  const me = callerInvestorId(req);
  try {
    const group = await groupForCaller(me, req.params.id);
    /* 404, not 403. A caller who is not in this stokvel learns nothing from
       the answer — not even that the id names a real one. */
    if (!group) return res.status(404).json({ error: 'No such stokvel.' });

    return res.json({
      data: {
        id: group.id,
        name: group.name,
        stokvel_reg_number: group.stokvel_reg_number,
        status: group.status,
        wallet_balance: group.wallet_balance,
        total_invested: group.total_invested,
        total_returns: group.total_returns,
        savings_goal: group.savings_goal,
        savings_goal_label: group.savings_goal_label,
        /* The mandate, so a screen can tell a group that has agreed one
           from a group that has not. Without it the workspace's first-run
           state — which asks whether there is a quorum — would treat every
           stokvel as though it had never started. */
        stokvel_quorum: group.stokvel_quorum,
        /* The date the group's money is locked until, if it has set one.
           Shown on the workspace so every member can see it, and changed
           only by a mandate change the signatories approve. */
        lock_date: group.withdrawal_date || null,
        share_basis: group.share_basis,
        my_role: group.my_role || (group.i_opened_it ? 'chairperson' : null),
        i_opened_it: group.i_opened_it,
        /* Where the group stands on its mandate: none yet, still gathering
           confirmations, or in force. The workspace needs all three to tell
           a group what to do next instead of only refusing its withdrawals. */
        mandate_state: await founding.state(pool, group),
        /* The two setup steps the group cannot complete itself yet: the
           contribution schedule (set by staff) and the group's own
           verification. Reported so the setup checklist can say where each
           stands instead of leaving a group to find out from a refusal. */
        setup: await (async () => {
          const { rows: [sc] } = await pool.query(
            `SELECT s.amount, s.cadence, s.due_day, s.starts_on, i.first_name AS set_by_name
               FROM stokvel_contribution_schedules s
               LEFT JOIN investors i ON i.id = s.set_by
              WHERE s.sub_account_id = $1 AND s.active LIMIT 1`, [group.id]);
          /* THE SENTENCE IS BUILT HERE, not on the screen. The portal used
             to print `${amount} a month, due on day ${due_day}` itself,
             which says "a month" about a weekly contribution. One
             definition, in services/stokvelSchedule.js, and both front
             doors print what it returns. */
          const schedule = sc ? Object.assign({}, sc, {
            label:     schedules.describe(sc),
            due_label: schedules.duePhrase(sc),
            from:      schedules.firstPeriodLabel(sc),
          }) : null;
          return { schedule, verification: group.kyc_status || 'pending' };
        })(),
        i_am_signatory: !!group.my_is_signatory,
        i_am_nominated: await (async () => {
          const { rows: [m] } = await pool.query(
            `SELECT signatory_nominated_at IS NOT NULL AND NOT is_signatory AS yes
               FROM stokvel_members WHERE sub_account_id = $1 AND investor_id = $2
                AND status = 'active'`, [group.id, me]);
          return !!(m && m.yes);
        })(),
      },
    });
  } catch (err) {
    console.error('[stokvels] detail failed:', err.message);
    return res.status(500).json({ error: 'Could not load that stokvel.' });
  }
});

/* ─── GET /api/stokvels/:id/members ──────────────────────────────────
   The roster every member can see. Transparency is the product: a stokvel
   argument is almost always about who is in and who has paid, and a list
   everybody reads from settles the first half of that.

   What it does NOT return is the rest of a member's investor record. Being
   in a stokvel with somebody tells you their name and their role in it, and
   nothing else about them. ─────────────────────────────────────────── */
router.get('/:id/members', async (req, res) => {
  const me = callerInvestorId(req);
  try {
    const group = await groupForCaller(me, req.params.id);
    if (!group) return res.status(404).json({ error: 'No such stokvel.' });

    const { rows } = await pool.query(
      `SELECT m.id, m.investor_id, m.role, m.is_signatory, m.status,
              m.joined_at, m.invited_at,
              /* The standing offer of the chair, carried on the roster so
                 the People tab can show it to the three people it concerns
                 \u2014 the chair who made it, the member who has to answer it,
                 and the group \u2014 without a second request. */
              m.chair_nominated_at, m.chair_nominated_by,
              i.first_name, i.last_name,
              (m.investor_id = $2) AS is_me
         FROM stokvel_members m
         JOIN investors i ON i.id = m.investor_id
        WHERE m.sub_account_id = $1
          AND m.status <> 'exited'
        ORDER BY CASE m.role WHEN 'chairperson' THEN 0 WHEN 'treasurer' THEN 1
                             WHEN 'secretary'   THEN 2 ELSE 3 END,
                 i.first_name ASC`,
      [group.id, me]
    );
    return res.json({ data: rows });
  } catch (err) {
    console.error('[stokvels] members failed:', err.message);
    return res.status(500).json({ error: 'Could not load the members.' });
  }
});


/* ─── PUT /api/stokvels/:id/members/:investorId/role ─────────────────
   The chairperson gives a member an office, or takes it back.

   WHY THIS EXISTS: the roles this file gates on could not be given out.
   mayInvite admits the chairperson, secretary and treasurer, and so do
   fines, payouts, closure requests and mandate proposals — but the only
   writes of stokvel_members.role anywhere were 'chairperson' to whoever
   opened the group and 'member' to everybody else. The platform told
   groups "the chairperson, secretary or treasurer sets this" while
   neither of the last two could exist, and one person carried every
   committee power alone.

   The rules, and the reason the chair is not among them, are in
   services/stokvelRoles. The group is told: an office carries the power
   to invite, to fine and to plan a payout, and a committee that changes
   without the members hearing about it is the thing that ends groups.
   ──────────────────────────────────────────────────────────────────── */
router.put('/:id/members/:investorId/role', async (req, res) => {
  const me = callerInvestorId(req);
  const client = await pool.connect();
  try {
    const group = await groupForCaller(me, req.params.id);
    /* No release here: the finally below owns it, and releasing twice
       throws out of the handler. */
    if (!group) return res.status(404).json({ error: 'No such stokvel.' });

    await client.query('BEGIN');
    const out = await roles.assign(client, group, me, req.params.investorId,
                                   req.body && req.body.role);
    if (out.error) {
      await client.query('ROLLBACK');
      return res.status(out.status || 400).json({ error: out.error });
    }
    await client.query('COMMIT');

    const who = `${out.member.first_name} ${out.member.last_name || ''}`.trim();
    await audit.log({
      actorId: req.user && req.user.id, actorEmail: req.user && req.user.email,
      actorRole: req.user && req.user.role,
      action: 'stokvel.role_changed',
      entityType: 'stokvel_members', entityId: out.member.investor_id,
      description: `${who} (${out.member.investor_id}) is now ${roles.label(out.member.role)} `
                 + `of ${group.id}, was ${roles.label(out.previous)}. Changed by ${me}.`,
    }).catch(() => {});

    /* TOLD TO THE WHOLE GROUP, not just the person appointed. An office
       carries the power to spend other people's money's worth of
       decisions; the members whose money it is are the ones who need to
       know who holds it. */
    const n = notify();
    if (n && n.roleChanged) {
      n.roleChanged({ groupId: group.id, actorId: me, investorId: out.member.investor_id,
                      role: out.member.role, previous: out.previous })
        .catch(e => console.warn('[stokvels] notify failed:', e.message));
    }

    return res.json({ data: out.member });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[stokvels] role change failed:', err.message);
    return res.status(500).json({ error: 'Could not change that member\u2019s office.' });
  } finally {
    client.release();
  }
});


/* ─── The chair, handed over ─────────────────────────────────────────
   Four endpoints for one act, because the act has two parties.

   The chair OFFERS (POST .../chair-handover), and may withdraw the offer
   (DELETE). The nominee ACCEPTS (POST .../chair-handover/accept) or turns
   it down (POST .../chair-handover/decline). Nothing moves until the
   acceptance, and the acceptance moves the office AND the account in one
   transaction — services/stokvelChairHandover says why both, and why the
   signatories do not vote on it.
   ──────────────────────────────────────────────────────────────────── */
router.post('/:id/chair-handover', async (req, res) => {
  const me = callerInvestorId(req);
  const client = await pool.connect();
  try {
    const group = await groupForCaller(me, req.params.id);
    if (!group) return res.status(404).json({ error: 'No such stokvel.' });

    await client.query('BEGIN');
    const out = await handover.nominate(client, group, me,
                                        req.body && req.body.investor_id);
    if (out.error) {
      await client.query('ROLLBACK');
      return res.status(out.status || 400).json({ error: out.error });
    }
    await client.query('COMMIT');

    await audit.log({
      actorId: req.user && req.user.id, actorEmail: req.user && req.user.email,
      actorRole: req.user && req.user.role,
      action: 'stokvel.chair_offered',
      entityType: 'sub_accounts', entityId: group.id,
      description: `${me} offered the chair of ${group.id} to ${out.nominee.investor_id}.`,
    }).catch(() => {});

    const n = notify();
    if (n && n.chairOffered) {
      n.chairOffered({ groupId: group.id, actorId: me, investorId: out.nominee.investor_id })
        .catch(e => console.warn('[stokvels] notify failed:', e.message));
    }
    return res.status(201).json({ data: { nominee: out.nominee.investor_id } });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[stokvels] chair offer failed:', err.message);
    return res.status(500).json({ error: 'Could not make that offer.' });
  } finally { client.release(); }
});

router.delete('/:id/chair-handover', async (req, res) => {
  const me = callerInvestorId(req);
  const client = await pool.connect();
  try {
    const group = await groupForCaller(me, req.params.id);
    if (!group) return res.status(404).json({ error: 'No such stokvel.' });
    await client.query('BEGIN');
    const out = await handover.cancel(client, group, me);
    if (out.error) {
      await client.query('ROLLBACK');
      return res.status(out.status || 400).json({ error: out.error });
    }
    await client.query('COMMIT');
    return res.json({ data: { withdrawn: out.nominee.investor_id } });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[stokvels] chair offer withdrawal failed:', err.message);
    return res.status(500).json({ error: 'Could not withdraw that offer.' });
  } finally { client.release(); }
});

router.post('/:id/chair-handover/decline', async (req, res) => {
  const me = callerInvestorId(req);
  const client = await pool.connect();
  try {
    const group = await groupForCaller(me, req.params.id);
    if (!group) return res.status(404).json({ error: 'No such stokvel.' });
    await client.query('BEGIN');
    const out = await handover.decline(client, group, me);
    if (out.error) {
      await client.query('ROLLBACK');
      return res.status(out.status || 400).json({ error: out.error });
    }
    await client.query('COMMIT');
    const n = notify();
    if (n && n.chairDeclined) {
      n.chairDeclined({ groupId: group.id, investorId: me })
        .catch(e => console.warn('[stokvels] notify failed:', e.message));
    }
    return res.json({ data: { declined: true } });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[stokvels] chair decline failed:', err.message);
    return res.status(500).json({ error: 'Could not decline that.' });
  } finally { client.release(); }
});

router.post('/:id/chair-handover/accept', async (req, res) => {
  const me = callerInvestorId(req);
  const client = await pool.connect();
  try {
    const group = await groupForCaller(me, req.params.id);
    if (!group) return res.status(404).json({ error: 'No such stokvel.' });

    await client.query('BEGIN');
    const out = await handover.accept(client, group, me);
    if (out.error) {
      /* COMMITTED, NOT ROLLED BACK, where accept() cleared a lapsed
         offer: the clearing is the useful half of that answer and
         throwing it away would leave the stale offer on the screen. */
      if (out.status === 409) { await client.query('COMMIT'); }
      else { await client.query('ROLLBACK'); }
      return res.status(out.status || 400).json({ error: out.error });
    }
    await client.query('COMMIT');

    await audit.log({
      actorId: req.user && req.user.id, actorEmail: req.user && req.user.email,
      actorRole: req.user && req.user.role,
      action: 'stokvel.chair_handed_over',
      entityType: 'sub_accounts', entityId: group.id,
      description: `The chair of ${group.id} (${out.name}) moved from ${out.from} to `
                 + `${out.to}. The account moved with it.`,
    }).catch(() => {});

    const n = notify();
    if (n && n.chairHandedOver) {
      n.chairHandedOver({ groupId: group.id, fromId: out.from, toId: out.to })
        .catch(e => console.warn('[stokvels] notify failed:', e.message));
    }
    return res.json({ data: { chairperson: out.to } });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[stokvels] chair handover failed:', err.message);
    return res.status(500).json({ error: 'Could not hand the chair over.' });
  } finally { client.release(); }
});


/* ─── POST /api/stokvels/:id/withdrawal-requests ─────────────────────
   Ask the signatories for authority to take an amount out, to a named
   destination. Raising one moves nothing and reserves nothing.

   Any active member may ask. Only signatories may answer — the two are
   different on purpose: the person who needs the money is often not one of
   the people who authorise it, and a stokvel where only signatories can
   raise a request simply pushes the conversation off the platform.
   ──────────────────────────────────────────────────────────────────── */
router.post('/:id/withdrawal-requests', async (req, res) => {
  const me = callerInvestorId(req);
  try {
    const group = await groupForCaller(me, req.params.id);
    if (!group) return res.status(404).json({ error: 'No such stokvel.' });

    /* Two kinds of money leaving the group wallet, one mandate. A
       withdrawal names a bank account; an investment names a pool. Either
       way the DESTINATION is part of what is approved — without it the
       signatories authorise a sum and whoever carries it out chooses where
       it lands, which is a mandate in name only. */
    const kind = String((req.body && req.body.kind) || 'withdrawal');
    if (!['withdrawal', 'investment', 'exit', 'payout', 'mandate', 'notice_deposit', 'dissolve'].includes(kind)) {
      return res.status(400).json({ error: 'kind must be withdrawal, investment, exit, payout, mandate, notice_deposit or dissolve.' });
    }

    /* A mandate change and a wind-up move no money, so they are the two
       kinds without an amount; every other kind must name one. */
    const NO_AMOUNT = ['mandate', 'dissolve'];
    const amount = NO_AMOUNT.includes(kind) ? 0
      : Math.round((parseFloat(req.body && req.body.amount) || 0) * 100) / 100;
    if (!NO_AMOUNT.includes(kind) && !(amount > 0)) return res.status(400).json({ error: 'An amount is required.' });

    /* Who may ASK to wind the group up: the same people who may ask for a
       change to the mandate. Asking grants nothing — the signatories
       decide — but it should not be something any member can put in front
       of the whole group on a whim. */
    if (kind === 'dissolve') {
      const sigs = await mandate.currentSignatories(pool, group.id);
      if (!invites.mayInvite(group) && !sigs.has(me)) {
        return res.status(403).json({
          error: 'Only the chairperson, secretary, treasurer or a signatory can ask the group to close.' });
      }
    }

    let bankName = '', bankAcct = '', poolId = null, exitInvestorId = null, payoutId = null;
    let change = null, summary = null, lockWarning = null, proposalId = null;
    if (kind === 'mandate') {
      /* Who may ASK: the committee, or a signatory. Who may DECIDE is the
         same as for money — the signatories, to the quorum. Asking grants
         nothing, so this is an administrative bound, not a financial one. */
      const sigs = await mandate.currentSignatories(pool, group.id);
      if (!invites.mayInvite(group) && !sigs.has(me)) {
        return res.status(403).json({
          error: 'Only the chairperson, secretary, treasurer or a signatory can propose a change to the mandate.' });
      }
      const parsed = mandateChange.parse(req.body);
      if (parsed.error) return res.status(400).json({ error: parsed.error });
      const v = await mandateChange.validate(pool, group, parsed.change);
      if (v.error) return res.status(400).json({ error: v.error });
      change = Object.assign({}, parsed.change, { summary: v.summary });
      summary = v.summary;
    } else if (kind === 'notice_deposit') {
      /* Into the 30-day notice fund: money leaving the wallet for an
         investment, so the signatories approve the amount AND the fund. */
      if (!(await noticeFund.isLive(pool))) return res.status(403).json({ error: 'The notice fund is not available yet.' });
      const fund = await noticeFund.openFund(pool);
      if (!fund) return res.status(400).json({ error: 'The notice fund is not taking money at the moment.' });
      if (amount + 0.0001 < Number(fund.min_deposit || 0)) {
        return res.status(400).json({ error: `The fund takes R${Number(fund.min_deposit).toFixed(2)} or more at a time.` });
      }
      poolId = fund.id;
    } else if (kind === 'investment') {
      poolId = String((req.body && req.body.pool_id) || '').trim();
      if (!poolId) {
        return res.status(400).json({
          error: 'The pool must be part of the request — signatories approve a product, not just an amount.' });
      }
      const { rows: pool_ } = await pool.query(
        `SELECT id, name, term_months, maturity_date FROM investment_pools WHERE id = $1`, [poolId]);
      if (!pool_.length) return res.status(400).json({ error: 'No such pool.' });
      /* Money that is still invested on the group's lock date is money the
         group cannot pay out on it. Not refused — a group may decide to
         invest past December — but said, to the person raising it and to
         every signatory asked to approve it. */
      lockWarning = lockDateWarning(group.withdrawal_date, maturityOf(pool_[0]));
      /* Raised from a proposal the members carried? Then it must be the
         same pool and amount they voted for, and only once. The proposal
         is context for the signatories, not an authority: they still
         approve this request to the quorum like any other. */
      proposalId = String((req.body && req.body.proposal_id) || '').trim() || null;
      if (proposalId) {
        const { rows: [pr] } = await pool.query(
          `SELECT * FROM stokvel_proposals WHERE id = $1 AND sub_account_id = $2`, [proposalId, group.id]);
        if (!pr) return res.status(400).json({ error: 'No such proposal in this group.' });
        if (pr.status !== 'carried') return res.status(400).json({ error: 'Only a carried proposal can be put to the signatories.' });
        if (pr.request_id) return res.status(409).json({ error: 'That proposal has already been put to the signatories.' });
        if (String(pr.pool_id || '') !== poolId
            || Math.round(parseFloat(pr.amount) * 100) !== Math.round(amount * 100)) {
          return res.status(400).json({ error: 'The request must be for the pool and amount the members voted for.' });
        }
      }
    } else if (kind === 'payout') {
      /* What is approved is the DISTRIBUTION, named by its id. The amount on
         the request is the pot as it stood when it was raised, shown to the
         signatories so they know the order of what they are agreeing to;
         what is actually paid is worked out on the day. */
      payoutId = String((req.body && req.body.payout_id) || '').trim();
      const { rows: po } = await pool.query(
        `SELECT 1 FROM stokvel_payouts
          WHERE id = $1 AND sub_account_id = $2 AND status = 'planned'`,
        [payoutId, group.id]);
      if (!po.length) return res.status(400).json({ error: 'No such payout is planned for this group.' });
    } else if (kind === 'exit') {
      /* The member being settled is the destination of an exit, the way a
         bank account is the destination of a withdrawal — so it is part of
         what the signatories approve. A member may ask to leave themselves;
         the committee may also raise it for somebody. Either way the
         signatories decide, because an exit takes money out of the pot. */
      exitInvestorId = String((req.body && req.body.exit_investor_id) || me);
      const { rows: m } = await pool.query(
        `SELECT 1 FROM stokvel_members
          WHERE sub_account_id = $1 AND investor_id = $2 AND status = 'active'`,
        [group.id, exitInvestorId]);
      if (!m.length) return res.status(400).json({ error: 'That person is not an active member of this group.' });
      if (exitInvestorId !== me && !invites.mayInvite(group)) {
        return res.status(403).json({
          error: 'Only the chairperson, secretary or treasurer can raise an exit for somebody else.' });
      }
    } else if (kind === 'dissolve') {
      /* NOTHING TO PIN. Closing the group moves no money and has no
         destination: what the signatories agree to is that it should end,
         and the /dissolve route refuses to close a group that still holds
         anything. Who may ask is checked above.

         THIS BRANCH IS THE WHOLE FIX. Without it a dissolve fell through to
         the withdrawal branch below and was refused — "the bank name and
         account number must be part of the request" — so winding a group up
         could not even be ASKED FOR. Every other piece of it existed: the
         form, the permission gate, the approval, the button that carries it
         out, the route behind that button. The request could never be made,
         and the message said nothing a committee could act on. */
    } else {
      bankName = String((req.body && req.body.bank_name) || '').trim();
      bankAcct = String((req.body && req.body.bank_account_number) || '').trim();
      if (!bankName || !bankAcct) {
        return res.status(400).json({
          error: 'The bank name and account number must be part of the request — signatories approve a destination, not just an amount.' });
      }
    }

    const quorum = Number(group.stokvel_quorum) || 0;
    if (quorum < mandate.MIN_QUORUM) {
      return res.status(400).json({
        error: 'This group has no mandate on file. Capture the signatories and how many must approve before the group\u2019s money can move.' });
    }

    const id = 'SWR-' + crypto.randomUUID().replace(/-/g, '').slice(0, 14).toUpperCase();
    await pool.query(
      `INSERT INTO stokvel_withdrawal_requests
         (id, sub_account_id, requested_by, amount, kind, bank_name, bank_account_number,
          pool_id, exit_investor_id, payout_id, reason, quorum_required, status, expires_at,
          mandate_change, proposal_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'pending', NOW() + INTERVAL '7 days', $13, $14)`,
      [id, group.id, me, amount, kind, bankName || null, bankAcct || null, poolId,
       exitInvestorId, payoutId,
       String((req.body && req.body.reason) || '').slice(0, 500) || summary || null, quorum,
       change ? JSON.stringify(change) : null, proposalId]
    );
    if (proposalId) {
      await pool.query(
        `UPDATE stokvel_proposals SET request_id = $2, updated_at = NOW() WHERE id = $1`, [proposalId, id]);
    }
    /* The signatories are told now. Until this existed the mandate was a
       queue nobody was watching: a treasurer raised a request and then had
       to phone three people to ask them to go and tap approve. Fired after
       the insert and never awaited, so a mail outage cannot lose the
       request that is already recorded. */
    const n = notify();
    if (n) n.approvalNeeded({ groupId: group.id, authorityId: id })
            .catch(e => console.warn('[stokvels] notify failed:', e.message));

    return res.status(201).json({ data: { id, amount, kind, quorum_required: quorum,
                                          change_summary: summary, lock_warning: lockWarning } });
  } catch (err) {
    console.error('[stokvels] request failed:', err.message);
    return res.status(500).json({ error: 'Could not raise that request.' });
  }
});

/* ─── GET /api/stokvels/:id/withdrawal-requests ──────────────────────
   Every member sees every request and where it stands. A mandate that only
   the signatories can see is a committee, not a mandate.

   AND WHO VOTED. The register was stored from the first release and never
   shown: members saw "2 of 3" and never which two. For a product whose
   whole claim is that several named people must agree, that is the wrong
   way round — and an anonymous rejection is worse than a named one,
   because a request dies and nobody can talk about why. Shown to every
   member, rejections included. */
router.get('/:id/withdrawal-requests', async (req, res) => {
  const me = callerInvestorId(req);
  try {
    const group = await groupForCaller(me, req.params.id);
    if (!group) return res.status(404).json({ error: 'No such stokvel.' });

    /* The pool's NAME, not only its id. An authority that reads
       "R10 000 · POOL-7Q2F" asks a signatory to approve a primary key;
       the name is what they actually recognise. */
    const { rows } = await pool.query(
      `SELECT r.*, i.first_name AS requested_by_name, p.name AS pool_name,
              p.term_months AS pool_term_months, p.maturity_date AS pool_maturity_date,
              nf.name AS fund_name,
              x.first_name AS exit_name, po.label AS payout_label
         FROM stokvel_withdrawal_requests r
         JOIN investors i ON i.id = r.requested_by
         LEFT JOIN investment_pools p ON p.id = r.pool_id
         LEFT JOIN notice_funds nf ON nf.id = r.pool_id
         LEFT JOIN investors x ON x.id = r.exit_investor_id
         LEFT JOIN stokvel_payouts po ON po.id = r.payout_id
        WHERE r.sub_account_id = $1
        ORDER BY r.created_at DESC
        LIMIT 100`,
      [group.id]
    );
    /* One query for the whole register rather than one per request. */
    const { rows: votes } = await pool.query(
      `SELECT v.request_id, v.investor_id, v.decision, v.decided_at,
              i.first_name, i.last_name,
              EXISTS (SELECT 1 FROM stokvel_members m
                       WHERE m.sub_account_id = $1 AND m.investor_id = v.investor_id
                         AND m.status = 'active' AND m.is_signatory = true) AS still_counts
         FROM stokvel_request_approvals v
         JOIN investors i ON i.id = v.investor_id
        WHERE v.request_id IN (SELECT id FROM stokvel_withdrawal_requests WHERE sub_account_id = $1)
        ORDER BY v.decided_at ASC`, [group.id]);
    const register = new Map();
    for (const v of votes) {
      if (!register.has(v.request_id)) register.set(v.request_id, []);
      register.get(v.request_id).push({
        investor_id: v.investor_id,
        name: [v.first_name, v.last_name].filter(Boolean).join(' '),
        decision: v.decision, at: v.decided_at,
        /* A vote from somebody who is no longer a signatory is kept on the
           record and stops counting. Showing it without saying so would
           make the tally look wrong to anybody adding the names up. */
        counts: v.still_counts,
        is_me: v.investor_id === me,
      });
    }

    const out = [];
    for (const r of rows) {
      const state = await mandate.evaluate(pool, r, group);
      out.push({
        id: r.id, amount: r.amount, kind: r.kind || 'withdrawal',
        bank_name: r.bank_name,
        /* The account, and not only the bank. A signatory was shown "to
           FNB" and asked to approve it — every member banks somewhere. And
           the member carrying an approved withdrawal out reads the account
           from this list to send it: without the number the mandate
           refused every one as "approved for a different bank account". */
        bank_account_number: r.bank_account_number,
        pool_id: r.pool_id, pool_name: r.pool_name, fund_name: r.fund_name,
        exit_investor_id: r.exit_investor_id, exit_name: r.exit_name,
        payout_id: r.payout_id, payout_label: r.payout_label,
        change_summary: (mandateChange.changeOf(r) || {}).summary || null,
        /* WHY THIS PERSON MAY NOT VOTE ON THIS ONE, in the words the vote
           route would refuse them with. There is exactly one such case —
           a signatory voting on their own removal — and the form that
           raises the change says so in its own intro. The server enforced
           it and the screen still drew Approve and Reject, so the person
           being removed pressed a button and got an error about a rule the
           product had already told her. One definition, mandateChange
           .voteRefusal, answering both doors rather than the client
           growing a second opinion about who may vote. */
        vote_refusal: mandateChange.voteRefusal(r, me) || null,
        proposal_id: r.proposal_id || null,
        lock_warning: (r.kind === 'investment' && r.status === 'pending')
          ? lockDateWarning(group.withdrawal_date,
              maturityOf({ term_months: r.pool_term_months, maturity_date: r.pool_maturity_date }))
          : null,
        reason: r.reason,
        status: r.status, expires_at: r.expires_at,
        requested_by_name: r.requested_by_name,
        approvals: state.approvals, required: state.required,
        satisfied: state.satisfied, blocked_because: state.reason,
        votes: register.get(r.id) || [],
      });
    }
    return res.json({ data: out });
  } catch (err) {
    console.error('[stokvels] requests failed:', err.message);
    return res.status(500).json({ error: 'Could not load the requests.' });
  }
});

/* ─── POST /api/stokvels/:id/withdrawal-requests/:rid/vote ───────────
   A signatory approves or rejects. One vote each, enforced by the unique
   index rather than by a check-then-insert that two taps could race. */
router.post('/:id/withdrawal-requests/:rid/vote', async (req, res) => {
  const me = callerInvestorId(req);
  const decision = String((req.body && req.body.decision) || '').toLowerCase();
  if (decision !== 'approve' && decision !== 'reject') {
    return res.status(400).json({ error: 'decision must be approve or reject.' });
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const group = await groupForCaller(me, req.params.id);
    if (!group) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'No such stokvel.' }); }

    /* Only a signatory votes. Membership got the caller this far; the mandate
       decides whether their answer counts for anything. */
    const signatories = await mandate.currentSignatories(client, group.id);
    if (!signatories.has(me)) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'Only a signatory named in the mandate can approve a withdrawal.' });
    }

    const { rows: [request] } = await client.query(
      `SELECT * FROM stokvel_withdrawal_requests
        WHERE id = $1 AND sub_account_id = $2 FOR UPDATE`,
      [req.params.rid, group.id]
    );
    if (!request) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'No such request.' }); }
    if (request.status !== 'pending') {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: `That request is already ${request.status}.` });
    }
    const own = mandateChange.voteRefusal(request, me);
    if (own) { await client.query('ROLLBACK'); return res.status(403).json({ error: own }); }

    try {
      await client.query(
        `INSERT INTO stokvel_request_approvals (id, request_id, investor_id, decision)
         VALUES ($1,$2,$3,$4)`,
        ['SRA-' + crypto.randomUUID().replace(/-/g, '').slice(0, 14).toUpperCase(),
         request.id, me, decision]);
    } catch (e) {
      await client.query('ROLLBACK');
      if (e.code === '23505') return res.status(409).json({ error: 'You have already voted on this request.' });
      throw e;
    }

    const state = await mandate.evaluate(client, request, group);
    /* A rejection ends it outright. A mandate is not a majority: a signatory
       who says no has said no, and the request is raised again rather than
       out-voted. */
    let status = request.status;
    if (decision === 'reject')      status = 'rejected';
    else if (state.satisfied)       status = 'approved';
    if (status !== request.status) {
      await client.query(
        `UPDATE stokvel_withdrawal_requests SET status = $2, updated_at = NOW() WHERE id = $1`,
        [request.id, status]);
    }
    /* A carried mandate change takes effect NOW, inside this transaction,
       and the request is spent. Nobody has to press a second button, and
       it cannot be applied twice. If the roster has moved so far that the
       change no longer makes a valid mandate, the vote is not recorded. */
    let applied = null;
    if (status === 'approved' && String(request.kind) === 'mandate') {
      applied = await mandateChange.apply(client, group, request);
      if (applied.error) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: applied.error });
      }
      status = 'used';
    }
    await client.query('COMMIT');

    /* After the commit, on the plain pool. Whoever is waiting on this hears
       what happened: the person who raised it either way, and the other
       signatories when the answer is final — a dead or carried request that
       still reads as pending to them is how three people go on waiting to
       vote on nothing. */
    const n = notify();
    if (n) n.decided({ groupId: group.id, authorityId: request.id, voterId: me, decision })
            .catch(e => console.warn('[stokvels] notify failed:', e.message));

    return res.json({ data: { id: request.id, status,
                              approvals: state.approvals, required: state.required,
                              satisfied: status === 'approved' || !!(applied && applied.applied),
                              applied: !!(applied && applied.applied) } });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[stokvels] vote failed:', err.message);
    return res.status(500).json({ error: 'Could not record that vote.' });
  } finally {
    client.release();
  }
});


/* ─── Fines ──────────────────────────────────────────────────────────
   Effectively every stokvel constitution has them and the platform had
   none. A fine is an OBLIGATION, carried on stokvel_contributions with
   kind = 'fine', so arrears, the chase, paying in oldest-first and the
   deduction at exit or payout all work on it unchanged.

   Levied by the committee, never by us: a penalty is a thing the group's
   own rules provide for, and a platform that could impose one would be
   enforcing somebody else's constitution. Reversible while unpaid, because
   a committee that fined the wrong member must be able to say so.
   ──────────────────────────────────────────────────────────────────── */
router.post('/:id/fines', async (req, res) => {
  const me = callerInvestorId(req);
  try {
    const group = await groupForCaller(me, req.params.id);
    if (!group) return res.status(404).json({ error: 'No such stokvel.' });
    if (!invites.mayInvite(group)) {
      return res.status(403).json({ error: 'Only the chairperson, secretary or treasurer can levy a fine.' });
    }
    const investorId = String((req.body && req.body.investor_id) || '').trim();
    const amount = Math.round((parseFloat(req.body && req.body.amount) || 0) * 100) / 100;
    const note = String((req.body && req.body.note) || '').trim().slice(0, 200);
    if (!(amount > 0)) return res.status(400).json({ error: 'An amount is required.' });
    if (!note) {
      /* Required. A fine a member cannot see the reason for is the thing
         that ends stokvels, and the reason has to be on the row rather than
         in somebody's memory of the meeting. */
      return res.status(400).json({ error: 'Say what the fine is for \u2014 the member will see it.' });
    }
    const { rows: m } = await pool.query(
      `SELECT 1 FROM stokvel_members
        WHERE sub_account_id = $1 AND investor_id = $2 AND status = 'active'`,
      [group.id, investorId]);
    if (!m.length) return res.status(400).json({ error: 'That person is not an active member of this group.' });

    /* NOT WHILE THE SIGNATORIES' DECISION IS STILL TO BE CARRIED OUT.
       What a member is owed is taken off their payout, and off what they
       leave with. So one committee member, with no vote and no limit, could
       levy a fine AFTER the signatories had approved a payout or this
       member's exit and change what that approval paid — the signatories
       had agreed to one distribution and a different one ran. A fine waits
       until the payment it would alter has been made. */
    const { rows: pendingPay } = await pool.query(
      `SELECT kind FROM stokvel_withdrawal_requests
        WHERE sub_account_id = $1 AND status IN ('pending', 'approved') AND expires_at > NOW()
          AND ( kind = 'payout' OR (kind = 'exit' AND exit_investor_id = $2) )
        LIMIT 1`, [group.id, investorId]);
    if (pendingPay.length) {
      return res.status(409).json({ error: pendingPay[0].kind === 'payout'
        ? 'A payout is waiting to be made. A fine would change what the signatories approved — levy it once the payout has been paid.'
        : 'This member\u2019s exit is waiting to be settled. A fine would change what the signatories approved — it cannot be added now.' });
    }

    const id = 'SCF-' + crypto.randomUUID().replace(/-/g, '').slice(0, 14).toUpperCase();
    await pool.query(
      `INSERT INTO stokvel_contributions
         (id, sub_account_id, investor_id, period_label, amount_due, amount_paid,
          due_date, status, kind, note, levied_by)
       VALUES ($1,$2,$3,$4,$5,0,CURRENT_DATE,'due','fine',$6,$7)`,
      [id, group.id, investorId, 'FINE-' + id.slice(4), amount, note, me]);

    const n = notify();
    if (n) n.fined({ groupId: group.id, investorId, amount, note })
            .catch(e => console.warn('[stokvels] notify failed:', e.message));

    return res.status(201).json({ data: { id, amount, note } });
  } catch (err) {
    console.error('[stokvels] fine failed:', err.message);
    return res.status(500).json({ error: 'Could not record that fine.' });
  }
});

/* Called off. Only while unpaid — a fine the member has settled is history,
   and reversing it would take money the group has already shared out. */
router.delete('/:id/fines/:fid', async (req, res) => {
  const me = callerInvestorId(req);
  try {
    const group = await groupForCaller(me, req.params.id);
    if (!group) return res.status(404).json({ error: 'No such stokvel.' });
    if (!invites.mayInvite(group)) {
      return res.status(403).json({ error: 'Only the chairperson, secretary or treasurer can withdraw a fine.' });
    }
    const { rowCount } = await pool.query(
      `DELETE FROM stokvel_contributions
        WHERE id = $1 AND sub_account_id = $2 AND kind = 'fine'
          AND status = 'due' AND amount_paid = 0`,
      [req.params.fid, group.id]);
    if (!rowCount) {
      return res.status(404).json({ error: 'No unpaid fine with that id. A fine that has been paid cannot be withdrawn.' });
    }
    return res.json({ data: { withdrawn: true } });
  } catch (err) {
    console.error('[stokvels] withdraw fine failed:', err.message);
    return res.status(500).json({ error: 'Could not withdraw that fine.' });
  }
});

/* ─── POST /api/stokvels/:id/pay-in ──────────────────────────────────
   Extra money into the pot, from the member's own wallet.

   This exists so that there is no OTHER way for a member to put money in.
   The ordinary deposit flow credits a sub-account wallet with nothing
   recording whose money it was, and stokvelShares.reconcile then shares the
   increase across every member pro-rata — correct for interest and for a
   maturity, badly wrong for a treasurer banking R5 000 of their own, who
   would get back their share of it and no more. Routing a member's money
   through their own wallet keeps the attribution, and keeps it in the same
   transaction as the money.

   Any active member may pay in; nobody needs approval to make the group
   better off. Taking money OUT is what the mandate guards. */
router.post('/:id/pay-in', async (req, res) => {
  const me = callerInvestorId(req);
  const client = await pool.connect();
  try {
    const group = await groupForCaller(me, req.params.id);
    if (!group) return res.status(404).json({ error: 'No such stokvel.' });

    const amount = Math.round((parseFloat(req.body && req.body.amount) || 0) * 100) / 100;
    if (!(amount > 0)) return res.status(400).json({ error: 'An amount is required.' });

    await client.query('BEGIN');
    const out = await contributions.payIn(client, {
      subAccount: group, investorId: me, amount,
      note: (req.body && req.body.note) || '',
      actor: actorFromRequest(req),
    });
    await client.query('COMMIT');
    return res.json({ data: out });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    /* The service throws sentences a member can act on — not enough in your
       wallet, an amount is required — so they are passed through rather
       than flattened into a 500. */
    const known = /Not enough in your wallet|An amount is required|No such member/.test(err.message || '');
    if (!known) console.error('[stokvels] pay-in failed:', err.message);
    return res.status(known ? 400 : 500)
      .json({ error: known ? err.message : 'Could not pay that in.' });
  } finally {
    client.release();
  }
});

/* ─── GET /api/stokvels/:id/shares ───────────────────────────────────
   What everybody's share is, visible to everybody — the same rule as the
   contribution list. A share each member can see only their own of is a
   treasurer's spreadsheet with extra steps; the point of putting it here is
   that the whole group reads the same numbers.

   Reconciled on read, so opening the screen cannot show a share that has
   fallen behind the wallet. It is idempotent — a reconcile with nothing to
   place writes nothing. */
router.get('/:id/shares', async (req, res) => {
  const me = callerInvestorId(req);
  const client = await pool.connect();
  try {
    const group = await groupForCaller(me, req.params.id);
    if (!group) return res.status(404).json({ error: 'No such stokvel.' });

    await client.query('BEGIN');
    await shares.reconcile(client, group.id, { reason: 'Shared out on read' });
    const out = await shares.sharesOf(client, group.id);
    const { rows: names } = await client.query(
      `SELECT m.investor_id, i.first_name, i.last_name
         FROM stokvel_members m JOIN investors i ON i.id = m.investor_id
        WHERE m.sub_account_id = $1 AND m.status = 'active'`, [group.id]);
    const { rows: debts } = await client.query(
      `SELECT d.investor_id, i.first_name,
              (d.amount_owed - d.amount_paid) AS owed
         FROM stokvel_exit_debts d JOIN investors i ON i.id = d.investor_id
        WHERE d.sub_account_id = $1 AND d.status = 'owing'`, [group.id]);

    /* ── MONEY THE SIGNATORIES HAVE ALREADY RELEASED ──────────────────
     *
     * An authority that is approved and not yet spent is money promised.
     * It is still in the wallet, so every figure on every screen counted
     * it as the group's to spend again — and the payout request asked the
     * signatories to pay out a pot that already owed R2 000 to a funeral.
     * Approving the same rand twice is not a thing a mandate should allow.
     *
     * ONLY 'approved'. A pending request is a question, not a commitment;
     * showing it as committed would make an unanswered request shrink the
     * pot, which is the opposite error.
     *
     * THE FEE IS PART OF THE COMMITMENT for anything that pays one. An
     * investment of R10 000 takes R10 100 out of the wallet, and a
     * commitment that understates itself is the one direction that lets
     * the wallet go short.
     *
     * PAYOUT AND EXIT ARE LEFT OUT, on purpose. A payout's amount IS the
     * whole pot, so counting it would net the pot against itself; an
     * exit's figure is what the member's share stood at when it was
     * raised, settled at whatever it comes to on the day. Both are
     * reported separately rather than folded in as a number. */
    const { rows: [cm] } = await client.query(
      `SELECT COALESCE(SUM(amount), 0) AS plain,
              COALESCE(SUM(amount) FILTER (WHERE kind IN ('investment','notice_deposit')), 0) AS feebearing,
              COUNT(*) AS n
         FROM stokvel_withdrawal_requests
        WHERE sub_account_id = $1
          AND status = 'approved'
          AND kind IN ('withdrawal', 'investment', 'notice_deposit')`, [group.id]);
    const { PLATFORM_FEE_PCT } = require('../services/poolFees');
    const committed = Math.round(
      (Number(cm.plain) + Number(cm.feebearing) * PLATFORM_FEE_PCT) * 100) / 100;
    await client.query('COMMIT');

    const byId = new Map(names.map(n => [n.investor_id, n]));
    return res.json({
      data: {
        basis: out.basis,
        net_assets: out.assets.total,
        wallet: out.assets.wallet,
        invested: out.assets.invested,
        owed_to_former_members: out.assets.owed,
        /* Approved and not yet carried out — see above. `uncommitted` is
           what the group may still decide to spend, and it is the figure a
           payout should be raised for. */
        committed,
        committed_count: Number(cm.n) || 0,
        uncommitted: Math.round((Number(out.assets.total) - committed) * 100) / 100,
        my_share: (out.shares.find(x => x.investor_id === me) || {}).share || 0,
        shares: out.shares.map(x => ({
          investor_id: x.investor_id,
          first_name: (byId.get(x.investor_id) || {}).first_name || '',
          last_name:  (byId.get(x.investor_id) || {}).last_name  || '',
          is_me: x.investor_id === me,
          share: x.share, gross: x.gross, arrears: x.arrears,
        })),
        exit_debts: debts.map(d => ({ first_name: d.first_name, owed: d.owed })),
      },
    });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[stokvels] shares failed:', err.message);
    return res.status(500).json({ error: 'Could not work out the shares.' });
  } finally {
    client.release();
  }
});

/* ─── GET /api/stokvels/:id/transactions ─────────────────────────────
   The group's own ledger, for the group's own screen.

   NOT through the generic table reader: routes/tables.js scopes both
   transactions and investments by investor_id, and a stokvel's rows carry
   the CHAIRPERSON's id, so an ordinary member cannot read them there — and
   should not be handed a way to. Members read their group through this
   router, where groupForCaller decides.

   The running balance is computed with the ledger's own definition of what
   moves cash, so the group's ledger and its statement cannot disagree about
   a platform fee the way two hand-written lists once did. */
router.get('/:id/transactions', async (req, res) => {
  const me = callerInvestorId(req);
  try {
    const group = await groupForCaller(me, req.params.id);
    if (!group) return res.status(404).json({ error: 'No such stokvel.' });

    const { cashMovementSQL } = require('../services/ledger');
    const { rows } = await pool.query(
      `SELECT id, type, amount, status, reference, description,
              COALESCE(transaction_date, created_at) AS at,
              ${cashMovementSQL()} AS cash_effect
         FROM transactions
        WHERE sub_account_id = $1 AND status = 'completed'
        ORDER BY COALESCE(transaction_date, created_at) DESC, created_at DESC
        LIMIT 300`, [group.id]);

    /* ANCHORED TO THE WALLET, not accumulated from zero.
    
       Not every movement on a group wallet writes a row against the group.
       A payout debits sub_accounts.wallet_balance and writes the
       transaction against each MEMBER; so do an exit settlement and the
       paying down of an exit debt. Summing this table from zero therefore
       does not reach the wallet, and a treasurer reading a closing balance
       that disagrees with the balance above it would be right to stop
       trusting the screen.
    
       So the newest row IS the wallet, and each older row is the wallet
       with the movements since it unwound — the same anchoring
       services/accountStatement.js does, and for the same reason. */
    let running = Math.round(Number(group.wallet_balance || 0) * 100) / 100;
    for (const r of rows) {
      r.running_balance = running;
      running = Math.round((running - Number(r.cash_effect)) * 100) / 100;
    }

    return res.json({ data: rows, wallet: group.wallet_balance });
  } catch (err) {
    console.error('[stokvels] transactions failed:', err.message);
    return res.status(500).json({ error: 'Could not load the transactions.' });
  }
});

/* ─── GET /api/stokvels/:id/investments ──────────────────────────────
   What the group holds, and where. Same reasoning as above: scoped by
   sub_account_id, behind the membership guard. */
router.get('/:id/investments', async (req, res) => {
  const me = callerInvestorId(req);
  try {
    const group = await groupForCaller(me, req.params.id);
    if (!group) return res.status(404).json({ error: 'No such stokvel.' });

    const { rows } = await pool.query(
      `SELECT i.id, i.amount, i.status, i.annual_rate, i.term_months,
              i.expected_return, i.actual_return,
              COALESCE(i.start_date, i.created_at::date) AS start_date,
              i.end_date AS maturity_date,
              COALESCE(i.pool_name, p.name) AS pool_name,
              COALESCE(i.product_type, p.product_type) AS product_type
         FROM investments i
         LEFT JOIN investment_pools p ON p.id = i.pool_id
        WHERE i.sub_account_id = $1
        ORDER BY (i.status = 'active') DESC, i.created_at DESC
        LIMIT 200`, [group.id]);

    const sum = (f, only) => Math.round(rows
      .filter(r => !only || r.status === only)
      .reduce((n, r) => n + (Number(r[f]) || 0), 0) * 100) / 100;

    /* The maturity calendar: what comes back to the group, and when. A
       savings club needs to know whether the money is home before its
       payout; an investment group needs to know what it has to decide on
       next. The projection is the pool's target, not a promise, and the
       screen says so. */
    const upcoming = rows
      .filter(r => r.status === 'active' && r.maturity_date)
      .map(r => new Date(r.maturity_date).toISOString().slice(0, 10))
      .sort();
    return res.json({
      data: rows,
      totals: { active: sum('amount', 'active'), all: sum('amount'),
                returns: sum('actual_return'),
                expected_active: sum('expected_return', 'active'),
                next_maturity: upcoming[0] || null },
      lock_date: group.withdrawal_date ? new Date(group.withdrawal_date).toISOString().slice(0, 10) : null,
    });
  } catch (err) {
    console.error('[stokvels] investments failed:', err.message);
    return res.status(500).json({ error: 'Could not load the investments.' });
  }
});

/* ─── Payouts ────────────────────────────────────────────────────────
   The December payout: the group pays itself out on a date, everybody at
   once, and carries on afterwards. Planned by the committee, approved by
   the signatories as ONE distribution rather than one withdrawal per
   member, and then run. ──────────────────────────────────────────────── */

/* GET — what is planned, and what has been paid before. Every member sees
   it: a distribution the group has decided on is the single most important
   thing on a member's screen, and the line they care about is their own. */
router.get('/:id/payouts', async (req, res) => {
  const me = callerInvestorId(req);
  const client = await pool.connect();
  try {
    const group = await groupForCaller(me, req.params.id);
    if (!group) return res.status(404).json({ error: 'No such stokvel.' });

    const { rows } = await client.query(
      `SELECT p.*, (SELECT COUNT(*)::int FROM stokvel_payout_lines l WHERE l.payout_id = p.id) AS members
         FROM stokvel_payouts p
        WHERE p.sub_account_id = $1
        ORDER BY (p.status = 'planned') DESC, p.pay_on DESC
        LIMIT 20`, [group.id]);

    /* What this member would receive if the planned one ran now. Worked out
       rather than stored, because it moves with every credit the group
       takes until the day it runs. */
    let mine = null;
    const planned = rows.find(r => r.status === 'planned');
    if (planned) {
      await client.query('BEGIN');
      await shares.reconcile(client, group.id, { reason: 'Shared out on read' });
      const basis   = await shares.sharesOf(client, group.id);
      const arrears = await shares.arrearsOf(client, group.id);
      await client.query('COMMIT');
      const row = basis.shares.find(x => x.investor_id === me);
      if (row) {
        mine = Math.round(Math.max(0, row.gross - (arrears.get(me) || 0)) * 100) / 100;
      }
    }

    const { rows: lines } = await client.query(
      `SELECT l.payout_id, l.share, l.arrears, l.net, l.paid, l.queued
         FROM stokvel_payout_lines l
         JOIN stokvel_payouts p ON p.id = l.payout_id
        WHERE p.sub_account_id = $1 AND l.investor_id = $2`, [group.id, me]);
    const byPayout = new Map(lines.map(l => [l.payout_id, l]));

    return res.json({ data: rows.map(r => ({
      id: r.id, label: r.label, pay_on: r.pay_on, status: r.status,
      authority_id: r.authority_id, members: r.members, paid_at: r.paid_at,
      my_line: byPayout.get(r.id) || null,
    })), my_share_now: mine, can_plan: invites.mayInvite(group) });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[stokvels] payouts failed:', err.message);
    return res.status(500).json({ error: 'Could not load the payouts.' });
  } finally {
    client.release();
  }
});

/* POST — plan one. The committee decides there will be a distribution and
   when; the signatories then approve it. */
router.post('/:id/payouts', async (req, res) => {
  const me = callerInvestorId(req);
  try {
    const group = await groupForCaller(me, req.params.id);
    if (!group) return res.status(404).json({ error: 'No such stokvel.' });
    if (!invites.mayInvite(group)) {
      return res.status(403).json({ error: 'Only the chairperson, secretary or treasurer can plan a payout.' });
    }
    const label = String((req.body && req.body.label) || '').trim().slice(0, 80);
    const payOn = String((req.body && req.body.pay_on) || '').trim();
    if (!label) return res.status(400).json({ error: 'Give the payout a name, such as \u201cDecember 2026\u201d.' });
    if (!/^\d{4}-\d{2}-\d{2}$/.test(payOn)) return res.status(400).json({ error: 'A pay-on date is required (YYYY-MM-DD).' });

    const id = 'SPO-' + crypto.randomUUID().replace(/-/g, '').slice(0, 14).toUpperCase();
    try {
      await pool.query(
        `INSERT INTO stokvel_payouts (id, sub_account_id, label, pay_on, created_by)
         VALUES ($1,$2,$3,$4,$5)`, [id, group.id, label, payOn, me]);
    } catch (e) {
      /* The partial unique index. A group with two open distributions has
         not decided anything, and the second would be approved against a
         pot the first is about to empty. */
      if (e.code === '23505') {
        return res.status(409).json({ error: 'This group already has a payout planned. Run or cancel that one first.' });
      }
      throw e;
    }
    return res.status(201).json({ data: { id, label, pay_on: payOn } });
  } catch (err) {
    console.error('[stokvels] plan payout failed:', err.message);
    return res.status(500).json({ error: 'Could not plan that payout.' });
  }
});

/* DELETE — call it off. Only while it is still planned; a distribution that
   has run is history, not a decision. */
router.delete('/:id/payouts/:pid', async (req, res) => {
  const me = callerInvestorId(req);
  try {
    const group = await groupForCaller(me, req.params.id);
    if (!group) return res.status(404).json({ error: 'No such stokvel.' });
    if (!invites.mayInvite(group)) {
      return res.status(403).json({ error: 'Only the chairperson, secretary or treasurer can cancel a payout.' });
    }
    const { rowCount } = await pool.query(
      `UPDATE stokvel_payouts SET status = 'cancelled', updated_at = NOW()
        WHERE id = $1 AND sub_account_id = $2 AND status = 'planned'`,
      [req.params.pid, group.id]);
    if (!rowCount) return res.status(404).json({ error: 'No payout is planned with that id.' });
    return res.json({ data: { cancelled: true } });
  } catch (err) {
    console.error('[stokvels] cancel payout failed:', err.message);
    return res.status(500).json({ error: 'Could not cancel that payout.' });
  }
});

/* POST /run — carry out an approved distribution. The authority does the
   deciding; any member may press it, as with an approved investment. */
router.post('/:id/payouts/:pid/run', async (req, res) => {
  const me = callerInvestorId(req);
  const client = await pool.connect();
  try {
    const group = await groupForCaller(me, req.params.id);
    if (!group) return res.status(404).json({ error: 'No such stokvel.' });

    await client.query('BEGIN');
    const { authority, error } = await mandate.authorityFor(
      client, group, req.body && req.body.authority_id,
      { kind: 'payout', payoutId: req.params.pid });
    if (error) {
      await client.query('ROLLBACK');
      return res.status(/No such authority/.test(error) ? 404 : 403).json({ error });
    }
    await client.query(
      `UPDATE stokvel_payouts SET authority_id = $2, updated_at = NOW() WHERE id = $1`,
      [req.params.pid, authority.id]);

    const out = await shares.payOut(client, { payoutId: req.params.pid,
                                             actor: actorFromRequest(req) });
    if (out.error) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: out.error });
    }
    await mandate.consume(client, authority, out.reference);
    await client.query('COMMIT');

    const n = notify();
    if (n) n.paidOut({ groupId: group.id, payout: out })
            .catch(e => console.warn('[stokvels] notify failed:', e.message));

    return res.json({ data: out });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[stokvels] run payout failed:', err.message);
    return res.status(500).json({ error: 'Could not run that payout.' });
  } finally {
    client.release();
  }
});

/* ─── POST /api/stokvels/:id/exits ───────────────────────────────────
   Settle an approved exit. The authority does the deciding; this carries it
   out, and will not do so without one — an exit takes money out of the pot,
   so no single person ends a membership and draws the share.

   Any member may execute an approved authority, exactly as with an approved
   investment. The approval is the control, not who taps the button. */
router.post('/:id/exits', async (req, res) => {
  const me = callerInvestorId(req);
  const client = await pool.connect();
  try {
    const group = await groupForCaller(me, req.params.id);
    if (!group) return res.status(404).json({ error: 'No such stokvel.' });

    await client.query('BEGIN');
    /* Reconciled first: a share settled against a stale ledger pays out the
       wrong number, and this is the one place that number becomes cash. */
    await shares.reconcile(client, group.id, { reason: 'Shared out before an exit',
                                              actor: actorFromRequest(req) });

    const authorityId = req.body && req.body.authority_id;
    const { rows: [auth] } = await client.query(
      `SELECT exit_investor_id FROM stokvel_withdrawal_requests WHERE id = $1`,
      [authorityId || null]);
    const leaving = auth ? auth.exit_investor_id : null;

    const settleAmount = await shares.shareFor(client, group.id, leaving || '');
    const { authority, error } = await mandate.authorityFor(
      client, group, authorityId,
      { kind: 'exit', amount: settleAmount, investorId: leaving });
    if (error) {
      await client.query('ROLLBACK');
      return res.status(/No such authority/.test(error) ? 404 : 403).json({ error });
    }

    const out = await shares.settleExit(client, {
      subAccountId: group.id, investorId: leaving,
      authorityId: authority.id,
      actor: actorFromRequest(req),
    });
    /* settleExit refuses when the person leaving opened the account and
       there is nobody to hand it to. Nothing has been written at that
       point, but the mandate authority must not be consumed either. */
    if (out.error) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: out.error });
    }
    await mandate.consume(client, authority, out.reference);
    await client.query('COMMIT');

    const n = notify();
    if (n) n.exitSettled({ groupId: group.id, investorId: leaving, settlement: out })
            .catch(e => console.warn('[stokvels] notify failed:', e.message));

    return res.json({ data: out });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[stokvels] exit failed:', err.message);
    return res.status(500).json({ error: 'Could not settle that exit.' });
  } finally {
    client.release();
  }
});

/* ─── GET /api/stokvels/:id/contributions ────────────────────────────
   Who owes what, for everybody, visible to everybody.

   This is the dispute-killer and the reason the endpoint does not filter to
   the caller. A stokvel argument is almost always some version of "I paid
   and you did not", and it is settled by one list that every member reads
   from rather than by the treasurer's memory. Keeping it private to each
   member would reproduce the problem it exists to end.
   ──────────────────────────────────────────────────────────────────── */
router.get('/:id/contributions', async (req, res) => {
  const me = callerInvestorId(req);
  try {
    const group = await groupForCaller(me, req.params.id);
    if (!group) return res.status(404).json({ error: 'No such stokvel.' });

    const { rows } = await pool.query(
      `SELECT c.id, c.investor_id, c.period_label, c.amount_due, c.amount_paid,
              c.due_date, c.status, c.paid_at, c.kind, c.note,
              i.first_name, i.last_name, i.phone,
              (c.investor_id = $2) AS is_me,
              (c.status = 'due' AND c.due_date < CURRENT_DATE) AS overdue
         FROM stokvel_contributions c
         JOIN investors i ON i.id = c.investor_id
        WHERE c.sub_account_id = $1
        ORDER BY c.period_label DESC, i.first_name ASC
        LIMIT 500`,
      [group.id, me]
    );

    /* Arrears per member, which is the number anybody actually wants.
     *
     * THE NUMBER TO CHASE ON GOES TO THE COMMITTEE ONLY. The platform sends
     * one reminder per obligation and no more, deliberately — the rest is
     * the treasurer's conversation (see jobs/stokvelContributionCron). It
     * was a conversation they had to go and find a number for, so the phone
     * rides along with the arrears for whoever may chase.
     *
     * Not for everybody: a member's cell handed to all nine people in a
     * group is a different thing from one handed to the treasurer, and the
     * same test that says who may invite says who may chase. */
    const mayChase = invites.mayInvite(group);
    const arrears = {};
    for (const r of rows) {
      if (r.status !== 'due') continue;
      const owed = Math.round((Number(r.amount_due) - Number(r.amount_paid)) * 100) / 100;
      if (owed <= 0) continue;
      const k = r.investor_id;
      arrears[k] = arrears[k] || {
        investor_id: k, name: r.first_name, owed: 0, periods: 0,
        phone: mayChase && !r.is_me ? (r.phone || null) : null,
      };
      arrears[k].owed = Math.round((arrears[k].owed + owed) * 100) / 100;
      arrears[k].periods += 1;
    }
    /* Whether this member has their contribution collected automatically,
       and whether they even could — the toggle is meaningless without a
       card already on the account, and offering it to somebody who has
       never paid by card is offering them an error message. */
    const { rows: [state] } = await pool.query(
      `SELECT m.autopay_enabled,
              EXISTS (SELECT 1 FROM paystack_authorizations p
                       WHERE p.investor_id = $2) AS has_card,
              (SELECT last4 FROM paystack_authorizations p
                WHERE p.investor_id = $2
                ORDER BY updated_at DESC NULLS LAST, created_at DESC LIMIT 1) AS last4
         FROM stokvel_members m
        WHERE m.sub_account_id = $1 AND m.investor_id = $2`,
      [group.id, me]);

    /* ── WHAT EACH OF THEM HAS PUT IN, ALL TOLD ──────────────────────
     *
     * Asked for beside the arrears, so a treasurer looking at who is
     * behind can see whether this is somebody who has paid for two years
     * and missed one month, or somebody who has never paid at all. Those
     * are different conversations and the arrears figure alone does not
     * tell them apart.
     *
     * ITS OWN AGGREGATE, NOT A SUM OF THE ROWS ABOVE. That query is
     * LIMIT 500, which is plenty for showing a ledger and silently wrong
     * for a total: a group with more contribution rows than that would
     * have under-reported what its members had paid, on the screen whose
     * whole job is to say who is behind. A number that is quietly too low
     * is worse than no number, because nobody checks it. */
    const { rows: paidRows } = await pool.query(
      `SELECT investor_id, COALESCE(SUM(amount_paid), 0) AS contributed
         FROM stokvel_contributions
        WHERE sub_account_id = $1
        GROUP BY investor_id`, [group.id]);
    const contributed = {};
    for (const r of paidRows)
      contributed[r.investor_id] = Math.round(Number(r.contributed) * 100) / 100;
    const arrearsOut = Object.values(arrears).map(a =>
      Object.assign({}, a, { contributed: contributed[a.investor_id] || 0 }));

    return res.json({
      /* Without the phone numbers. They are read above for the committee's
         arrears list, which is the one place a number is for; this is the
         list every member is sent, and it carried every other member's. */
      data: rows.map(({ phone, ...row }) => row),
      arrears: arrearsOut,
      autopay: {
        enabled:  !!(state && state.autopay_enabled),
        has_card: !!(state && state.has_card),
        last4:    (state && state.last4) || null,
      },
    });
  } catch (err) {
    console.error('[stokvels] contributions failed:', err.message);
    return res.status(500).json({ error: 'Could not load the contributions.' });
  }
});

/* ─── PUT /api/stokvels/:id/autopay ──────────────────────────────────
   Have your contribution taken from the card on your main account, on the
   day it falls due.

   YOUR OWN ONLY, and the route takes no investor id for that reason: a
   treasurer who could switch this on for other members would be arranging
   debits against other people's cards, which is not a thing a stokvel
   mandate can authorise and not a thing this platform will offer.
   ──────────────────────────────────────────────────────────────────── */
router.put('/:id/autopay', async (req, res) => {
  const me = callerInvestorId(req);
  try {
    const group = await groupForCaller(me, req.params.id);
    if (!group) return res.status(404).json({ error: 'No such stokvel.' });

    const want = !!(req.body && req.body.enabled);

    if (want) {
      const { rows: [card] } = await pool.query(
        'SELECT 1 FROM paystack_authorizations WHERE investor_id = $1 LIMIT 1', [me]);
      if (!card) {
        return res.status(400).json({
          error: 'There is no card on your account yet. Top your wallet up by card once, '
               + 'and we can use the same card for this.' });
      }
    }

    const { rows } = await pool.query(
      `UPDATE stokvel_members
          SET autopay_enabled = $3,
              autopay_enabled_at = CASE WHEN $3 THEN NOW() ELSE NULL END,
              updated_at = NOW()
        WHERE sub_account_id = $1 AND investor_id = $2 AND status = 'active'
        RETURNING autopay_enabled`,
      [group.id, me, want]);
    if (!rows[0]) return res.status(404).json({ error: 'You are not a member of this group.' });

    return res.json({ data: { enabled: rows[0].autopay_enabled } });
  } catch (err) {
    console.error('[stokvels] autopay toggle failed:', err.message);
    return res.status(500).json({ error: 'Could not change that setting.' });
  }
});

/* ─── POST /api/stokvels/:id/contributions/:cid/pay ──────────────────
   Pay your own, from your own wallet.

   Only your own: a member paying somebody else's contribution would move
   money between two people's records on one person's say-so, and the row
   would then say the other member had paid when they had not. If a stokvel
   wants that, it is a gift between members followed by a payment, and both
   halves should be visible.
   ──────────────────────────────────────────────────────────────────── */
router.post('/:id/contributions/:cid/pay', async (req, res) => {
  const me = callerInvestorId(req);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const group = await groupForCaller(me, req.params.id);
    if (!group) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'No such stokvel.' }); }

    const { rows: [contribution] } = await client.query(
      `SELECT * FROM stokvel_contributions
        WHERE id = $1 AND sub_account_id = $2 FOR UPDATE`,
      [req.params.cid, group.id]);
    if (!contribution) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'No such contribution.' }); }
    if (contribution.investor_id !== me) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'You can only pay your own contribution.' });
    }

    const amount = req.body && req.body.amount != null
      ? parseFloat(req.body.amount)
      : Number(contribution.amount_due) - Number(contribution.amount_paid);

    let result;
    try {
      result = await contributions.pay(client, {
        contribution, investorId: me, subAccount: group, amount,
        actor: actorFromRequest(req) });
    } catch (e) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: e.message });
    }
    await client.query('COMMIT');
    return res.json({ data: result });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[stokvels] pay failed:', err.message);
    return res.status(500).json({ error: 'Could not record that payment.' });
  } finally {
    client.release();
  }
});

/* ─── The 30-day notice fund ─────────────────────────────────────────
   services/noticeFund.js has the rules. Money IN spends an authority the
   signatories approved; money OUT goes only to the group's own wallet, after
   the notice, and is asked for by the committee or a signatory. */
async function _noticeGate(req, res, group) {
  const me = callerInvestorId(req);
  if (!group) { res.status(404).json({ error: 'No such stokvel.' }); return null; }
  if (!(await noticeFund.isLive(pool))) { res.status(403).json({ error: 'The notice fund is not available yet.' }); return null; }
  const fund = await noticeFund.openFund(pool);
  if (!fund) { res.status(400).json({ error: 'The notice fund is not open at the moment.' }); return null; }
  return { me, group, fund };
}

router.get('/:id/notice', async (req, res) => {
  const me = callerInvestorId(req);
  try {
    const group = await groupForCaller(me, req.params.id);
    if (!group) return res.status(404).json({ error: 'No such stokvel.' });
    if (!(await noticeFund.isLive(pool))) return res.json({ data: { available: false } });
    const fund = await noticeFund.openFund(pool);
    if (!fund) return res.json({ data: { available: false } });
    const position = await noticeFund.position(pool, fund.id, group.id);
    const { rows: orders } = await pool.query(
      `SELECT id, kind, status, amount, all_units, units, unit_price, price_date, proceeds,
              requested_at, payable_at, completed_at
         FROM notice_fund_orders WHERE fund_id = $1 AND sub_account_id = $2
        ORDER BY requested_at DESC LIMIT 20`, [fund.id, group.id]);
    const sigs = await mandate.currentSignatories(pool, group.id);
    return res.json({ data: {
      available: true,
      fund: { id: fund.id, name: fund.name, notice_days: fund.notice_days,
              min_deposit: Number(fund.min_deposit), description: fund.description,
              fee_pct: 1 },
      /* The projected monthly rate for this month and next, as declared. A
         projection: the screen says so. */
      projected: await noticeFund.projected(pool, fund.id),
      position, orders,
      may_redeem: invites.mayInvite(group) || sigs.has(me),
    } });
  } catch (err) {
    console.error('[stokvels] notice fund failed:', err.message);
    return res.status(500).json({ error: 'Could not load the notice fund.' });
  }
});

/* Spend an approved authority: the money leaves the wallet now and buys
   units at the next price. Any member may carry out what the signatories
   approved, as with an investment. */
router.post('/:id/notice/subscribe', async (req, res) => {
  const client = await pool.connect();
  try {
    const gate = await _noticeGate(req, res, await groupForCaller(callerInvestorId(req), req.params.id));
    if (!gate) return;
    const { group, fund } = gate;
    await client.query('BEGIN');
    /* The amount is the one the signatories approved, read off the
       authority; the matcher then checks kind, fund and quorum as it does
       for every movement. */
    const authorityId = String((req.body && req.body.authority_id) || '');
    const { rows: [approved] } = await client.query(
      `SELECT amount FROM stokvel_withdrawal_requests WHERE id = $1 AND sub_account_id = $2`, [authorityId, group.id]);
    const { authority, error } = await mandate.authorityFor(client, group, authorityId,
      { kind: 'notice_deposit', amount: approved ? Number(approved.amount) : 0, fundId: fund.id });
    if (error) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error });
    }
    const out = await noticeFund.subscribe(client, { group, fund, amount: authority.amount,
      authorityId: authority.id, actor: actorFromRequest(req) });
    if (out.error) { await client.query('ROLLBACK'); return res.status(400).json({ error: out.error }); }
    await mandate.consume(client, authority, out.order.id);
    await client.query('COMMIT');
    return res.status(201).json({ data: out.order });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[stokvels] notice subscribe failed:', err.message);
    return res.status(500).json({ error: 'Could not move that into the fund.' });
  } finally {
    client.release();
  }
});

router.post('/:id/notice/redeem', async (req, res) => {
  try {
    const gate = await _noticeGate(req, res, await groupForCaller(callerInvestorId(req), req.params.id));
    if (!gate) return;
    const { me, group, fund } = gate;
    const sigs = await mandate.currentSignatories(pool, group.id);
    if (!invites.mayInvite(group) && !sigs.has(me)) {
      return res.status(403).json({ error: 'Only the chairperson, secretary, treasurer or a signatory can take money out of the fund.' });
    }
    const all = req.body && (req.body.all === true || req.body.all === 'true');
    const out = await noticeFund.requestRedemption(pool, { group, fund, amount: req.body && req.body.amount, all, actorId: me });
    if (out.error) return res.status(400).json({ error: out.error });
    return res.status(201).json({ data: out.order });
  } catch (err) {
    console.error('[stokvels] notice redeem failed:', err.message);
    return res.status(500).json({ error: 'Could not ask for that withdrawal.' });
  }
});

router.post('/:id/notice/redeem/:oid/cancel', async (req, res) => {
  try {
    const gate = await _noticeGate(req, res, await groupForCaller(callerInvestorId(req), req.params.id));
    if (!gate) return;
    const { me, group } = gate;
    const sigs = await mandate.currentSignatories(pool, group.id);
    if (!invites.mayInvite(group) && !sigs.has(me)) {
      return res.status(403).json({ error: 'Only the chairperson, secretary, treasurer or a signatory can cancel it.' });
    }
    const out = await noticeFund.cancelRedemption(pool, { group, orderId: req.params.oid, actorId: me });
    if (out.error) return res.status(404).json({ error: out.error });
    return res.json({ data: out });
  } catch (err) {
    console.error('[stokvels] notice cancel failed:', err.message);
    return res.status(500).json({ error: 'Could not cancel that.' });
  }
});

/* ─── The contribution schedule ──────────────────────────────────────
   The committee sets what each member pays and the day it is due; every
   member is told. What is already owed keeps its amount
   (services/stokvelSchedule.js). */
router.put('/:id/schedule', async (req, res) => {
  const me = callerInvestorId(req);
  const client = await pool.connect();
  try {
    const group = await groupForCaller(me, req.params.id);
    if (!group) return res.status(404).json({ error: 'No such stokvel.' });
    if (!invites.mayInvite(group)) {
      return res.status(403).json({ error: 'Only the chairperson, secretary or treasurer can set the contribution.' });
    }
    const parsed = schedules.parse(req.body);
    if (parsed.error) return res.status(400).json({ error: parsed.error });
    await client.query('BEGIN');
    const out = await schedules.set(client, group, me, parsed.schedule);
    if (out.error) { await client.query('ROLLBACK'); return res.status(409).json({ error: out.error }); }
    await client.query('COMMIT');

    const n = notify();
    if (n && n.scheduleChanged) n.scheduleChanged({ groupId: group.id, actorId: me,
      schedule: out.schedule, previous: out.previous })
      .catch(e => console.warn('[stokvels] notify failed:', e.message));

    const s = out.schedule;
    return res.json({ data: { amount: s.amount, due_day: s.due_day, cadence: s.cadence,
      starts_on: s.starts_on,
      /* first_month is what the installed app reads out in its success
         toast. It cannot be updated until the next release, so it stays —
         and for a weekly or fortnightly schedule it would read oddly, which
         is why first_period carries the right words beside it and the
         portal uses that one. */
      first_month:  schedules.monthLabel(new Date(s.starts_on).toISOString()),
      first_period: schedules.firstPeriodLabel(s),
      label:        schedules.describe(s),
      replaced: !!out.previous } });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[stokvels] set schedule failed:', err.message);
    return res.status(500).json({ error: 'Could not set the contribution.' });
  } finally {
    client.release();
  }
});

/* ─── The group's documents ──────────────────────────────────────────
   Constitution, proof of bank account, signatories' IDs. Every member sees
   what has been sent and where it stands; only the committee or a
   signatory sends one; nobody downloads them here
   (services/stokvelDocuments.js). */
router.get('/:id/documents', async (req, res) => {
  const me = callerInvestorId(req);
  try {
    const group = await groupForCaller(me, req.params.id);
    if (!group) return res.status(404).json({ error: 'No such stokvel.' });
    const rows = await groupDocs.list(pool, group.id);
    const sigs = await mandate.currentSignatories(pool, group.id);
    const { rows: people } = await pool.query(
      `SELECT sm.investor_id, i.first_name, i.last_name, sm.is_signatory,
              (sm.signatory_nominated_at IS NOT NULL) AS nominated
         FROM stokvel_members sm JOIN investors i ON i.id = sm.investor_id
        WHERE sm.sub_account_id = $1 AND sm.status = 'active'
          AND (sm.is_signatory OR sm.signatory_nominated_at IS NOT NULL)
        ORDER BY i.first_name`, [group.id]);
    return res.json({
      data: rows.map(r => ({
        id: r.id, doc_type: r.doc_type, label: (groupDocs.TYPES[r.doc_type] || {}).label || r.doc_type,
        file_name: r.file_name, status: r.status, submitted_at: r.submitted_at,
        uploaded_by_name: r.uploaded_by_name,
        signatory_name: [r.signatory_first_name, r.signatory_last_name].filter(Boolean).join(' ') || null,
        /* The reviewer's note is shown only when it is the reason a document
           was refused; on anything else it is our own internal description. */
        reason: r.status === 'rejected' ? r.notes : null,
      })),
      requirements: groupDocs.requirements(rows, group).items,
      verification: group.kyc_status || 'pending',
      may_upload: invites.mayInvite(group) || sigs.has(me),
      signatories: people.map(p => ({ investor_id: p.investor_id,
        name: [p.first_name, p.last_name].filter(Boolean).join(' '),
        is_signatory: p.is_signatory, nominated: p.nominated })),
    });
  } catch (err) {
    console.error('[stokvels] documents failed:', err.message);
    return res.status(500).json({ error: 'Could not load the group\u2019s documents.' });
  }
});

router.post('/:id/documents', async (req, res) => {
  const me = callerInvestorId(req);
  try {
    const group = await groupForCaller(me, req.params.id);
    if (!group) return res.status(404).json({ error: 'No such stokvel.' });
    const sigs = await mandate.currentSignatories(pool, group.id);
    if (!invites.mayInvite(group) && !sigs.has(me)) {
      return res.status(403).json({ error: 'Only the chairperson, secretary, treasurer or a signatory can send the group\u2019s documents.' });
    }
    if (group.kyc_status === 'approved') {
      return res.status(409).json({ error: 'The group is already verified. If a document has changed, talk to us.' });
    }
    const parsed = groupDocs.parseUpload(req.body);
    if (parsed.error) return res.status(400).json({ error: parsed.error });
    const out = await groupDocs.upload(pool, group, me, parsed.doc);
    if (out.error) return res.status(400).json({ error: out.error });

    /* Staff are told, as for any FICA document, and after the write so a
       mail outage cannot lose the upload. */
    (async () => {
      try {
        const { staffRecipients } = require('../services/staffRecipients');
        const email = require('../services/email');
        const { to } = await staffRecipients();
        for (const s of to) {
          await email.sendKycDocumentReceived(s, { investorName: `${group.name} (group)`,
            docType: parsed.doc.docType, investorId: group.id }).catch(() => {});
        }
      } catch (e) { console.warn('[stokvels] document notify failed:', e.message); }
    })();
    return res.status(201).json({ data: out });
  } catch (err) {
    console.error('[stokvels] document upload failed:', err.message);
    return res.status(500).json({ error: 'Could not store that document.' });
  }
});

/* ─── Proposals ──────────────────────────────────────────────────────
   The members' say before the signatories' approval. Any active member may
   propose and every active member may vote; nothing here moves money or
   grants an authority (services/stokvelProposals.js). */
router.get('/:id/proposals', async (req, res) => {
  const me = callerInvestorId(req);
  try {
    const group = await groupForCaller(me, req.params.id);
    if (!group) return res.status(404).json({ error: 'No such stokvel.' });
    const { rows } = await pool.query(
      `SELECT p.*, i.first_name AS raised_by_name, ip.name AS pool_name,
              (SELECT vote FROM stokvel_proposal_votes v WHERE v.proposal_id = p.id AND v.investor_id = $2) AS my_vote
         FROM stokvel_proposals p
         JOIN investors i ON i.id = p.raised_by
         LEFT JOIN investment_pools ip ON ip.id = p.pool_id
        WHERE p.sub_account_id = $1
        ORDER BY (p.status = 'open') DESC, p.created_at DESC
        LIMIT 50`, [group.id, me]);
    const out = [];
    for (const p of rows) {
      const status = await proposals.settle(pool, p);
      const t = await proposals.tally(pool, p.id, group.id);
      out.push({
        id: p.id, title: p.title, details: p.details,
        amount: p.amount, pool_id: p.pool_id, pool_name: p.pool_name,
        status, closes_at: p.closes_at, decided_at: p.decided_at,
        raised_by_name: p.raised_by_name, i_raised_it: p.raised_by === me,
        request_id: p.request_id, my_vote: p.my_vote,
        tally: t,
      });
    }
    return res.json({ data: out, may_withdraw_any: invites.mayInvite(group) });
  } catch (err) {
    console.error('[stokvels] proposals failed:', err.message);
    return res.status(500).json({ error: 'Could not load the proposals.' });
  }
});

router.post('/:id/proposals', async (req, res) => {
  const me = callerInvestorId(req);
  try {
    const group = await groupForCaller(me, req.params.id);
    if (!group) return res.status(404).json({ error: 'No such stokvel.' });
    const parsed = proposals.parseNew(req.body);
    if (parsed.error) return res.status(400).json({ error: parsed.error });
    const p = parsed.proposal;
    if (p.pool_id) {
      const { rows } = await pool.query(`SELECT 1 FROM investment_pools WHERE id = $1`, [p.pool_id]);
      if (!rows.length) return res.status(400).json({ error: 'No such pool.' });
    }
    const id = 'SPR-' + crypto.randomUUID().replace(/-/g, '').slice(0, 14).toUpperCase();
    await pool.query(
      `INSERT INTO stokvel_proposals (id, sub_account_id, raised_by, title, details, amount, pool_id, closes_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7, NOW() + ($8 || ' days')::interval)`,
      [id, group.id, me, p.title, p.details, p.amount, p.pool_id, String(p.days)]);
    return res.status(201).json({ data: { id, status: 'open' } });
  } catch (err) {
    console.error('[stokvels] propose failed:', err.message);
    return res.status(500).json({ error: 'Could not raise that proposal.' });
  }
});

router.post('/:id/proposals/:pid/vote', async (req, res) => {
  const me = callerInvestorId(req);
  const vote = String((req.body && req.body.vote) || '').toLowerCase();
  if (!proposals.VOTES.includes(vote)) return res.status(400).json({ error: 'vote must be yes, no or abstain.' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const group = await groupForCaller(me, req.params.id);
    if (!group) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'No such stokvel.' }); }
    /* A vote belongs to a MEMBER. Opening the account does not make
       somebody a member of it, and only members decide. */
    const { rows: m } = await client.query(
      `SELECT 1 FROM stokvel_members WHERE sub_account_id = $1 AND investor_id = $2 AND status = 'active'`,
      [group.id, me]);
    if (!m.length) { await client.query('ROLLBACK'); return res.status(403).json({ error: 'Only an active member of the group can vote.' }); }
    const { rows: [p] } = await client.query(
      `SELECT * FROM stokvel_proposals WHERE id = $1 AND sub_account_id = $2 FOR UPDATE`,
      [req.params.pid, group.id]);
    if (!p) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'No such proposal.' }); }
    const before = await proposals.settle(client, p);
    if (before !== 'open') {
      await client.query('COMMIT');
      return res.status(409).json({ error: `Voting has closed: the proposal was ${before}.` });
    }
    await client.query(
      `INSERT INTO stokvel_proposal_votes (proposal_id, investor_id, vote) VALUES ($1,$2,$3)
       ON CONFLICT (proposal_id, investor_id) DO UPDATE SET vote = EXCLUDED.vote, voted_at = NOW()`,
      [p.id, me, vote]);
    const status = await proposals.settle(client, p);
    const t = await proposals.tally(client, p.id, group.id);
    await client.query('COMMIT');
    return res.json({ data: { id: p.id, status, tally: t } });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[stokvels] proposal vote failed:', err.message);
    return res.status(500).json({ error: 'Could not record that vote.' });
  } finally {
    client.release();
  }
});

/* Withdrawn by whoever raised it, or by the committee, while it is open. */
router.post('/:id/proposals/:pid/withdraw', async (req, res) => {
  const me = callerInvestorId(req);
  try {
    const group = await groupForCaller(me, req.params.id);
    if (!group) return res.status(404).json({ error: 'No such stokvel.' });
    const { rows: [p] } = await pool.query(
      `SELECT * FROM stokvel_proposals WHERE id = $1 AND sub_account_id = $2`, [req.params.pid, group.id]);
    if (!p) return res.status(404).json({ error: 'No such proposal.' });
    if (p.raised_by !== me && !invites.mayInvite(group)) {
      return res.status(403).json({ error: 'Only the person who raised it, or the committee, can withdraw a proposal.' });
    }
    const { rowCount } = await pool.query(
      `UPDATE stokvel_proposals SET status = 'withdrawn', decided_at = NOW(), updated_at = NOW()
        WHERE id = $1 AND status = 'open'`, [p.id]);
    if (!rowCount) return res.status(409).json({ error: `That proposal is already ${p.status}.` });
    return res.json({ data: { id: p.id, status: 'withdrawn' } });
  } catch (err) {
    console.error('[stokvels] withdraw proposal failed:', err.message);
    return res.status(500).json({ error: 'Could not withdraw that proposal.' });
  }
});

/* ─── POST /api/stokvels/:id/founding-mandate ────────────────────────
   The first mandate, set by the committee rather than typed in by staff.

   The rules and the reasoning are in services/stokvelFoundingMandate: this
   can only be done ONCE, only before the group has a mandate, and it sets
   the numbers — never who signs, because nobody can be made a signatory by
   somebody else.
   ──────────────────────────────────────────────────────────────────── */
router.post('/:id/founding-mandate', async (req, res) => {
  const me = callerInvestorId(req);
  const client = await pool.connect();
  try {
    const group = await groupForCaller(me, req.params.id);
    if (!group) return res.status(404).json({ error: 'No such stokvel.' });
    await client.query('BEGIN');
    const out = await founding.setFounding(client, group, me, req.body || {});
    if (out.error) {
      await client.query('ROLLBACK');
      return res.status(out.status || 400).json({ error: out.error });
    }
    await client.query('COMMIT');

    /* Audited after the commit. This is the one mandate nobody voted on, so
       the record of who set it and what it said is the only account of it. */
    require('../services/audit').log({
      actorId: me, actorEmail: (req.user && req.user.email) || null, actorRole: 'investor',
      action: 'stokvel_founding_mandate_set',
      entityType: 'sub_account', entityId: group.id,
      description: `Founding mandate set for ${group.name}: `
        + `${out.mandate.quorum} signatories must approve, pot divides by `
        + `${out.mandate.share_basis}`
        + (out.mandate.lock_date ? `, locked until ${out.mandate.lock_date}` : '')
        + '. Set by the committee before any signatory existed; every member who '
        + 'joins is shown it in their invitation.',
      after: out.mandate,
    }).catch(() => {});

    const st = await founding.state(pool, Object.assign({}, group, {
      stokvel_quorum: out.mandate.quorum, mandate_adopted_at: null }));
    return res.status(201).json({ data: { mandate: out.mandate, mandate_state: st } });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[stokvels] founding mandate failed:', err.message);
    return res.status(500).json({ error: 'Could not set that mandate.' });
  } finally {
    client.release();
  }
});

/* ─── POST /api/stokvels/:id/signatory-confirmation ───────────────────
   A nominee accepting their own appointment. The only way somebody becomes a
   signatory without a vote, and it is their own act: an invitation cannot do
   it (Terms 26.3) and neither can the chairperson.

   Only while the group is founding. The moment confirmations reach the
   quorum the window shuts for good and signatories change by vote.
   ──────────────────────────────────────────────────────────────────── */
router.post('/:id/signatory-confirmation', async (req, res) => {
  const me = callerInvestorId(req);
  const client = await pool.connect();
  try {
    const group = await groupForCaller(me, req.params.id);
    if (!group) return res.status(404).json({ error: 'No such stokvel.' });
    await client.query('BEGIN');
    const out = await founding.confirmSignatory(client, group, me);
    if (out.error) {
      await client.query('ROLLBACK');
      return res.status(out.status || 400).json({ error: out.error });
    }
    await client.query('COMMIT');

    require('../services/audit').log({
      actorId: me, actorEmail: (req.user && req.user.email) || null, actorRole: 'investor',
      action: 'stokvel_signatory_confirmed',
      entityType: 'sub_account', entityId: group.id,
      description: `Confirmed their own appointment as a signatory of ${group.name} `
        + `(${out.signatories} of ${out.quorum})`
        + (out.adopted ? '. The mandate is now in force; further changes need a vote.' : '.'),
      after: { signatories: out.signatories, quorum: out.quorum, adopted: out.adopted },
    }).catch(() => {});

    return res.json({ data: out });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[stokvels] signatory confirmation failed:', err.message);
    return res.status(500).json({ error: 'Could not confirm that.' });
  } finally {
    client.release();
  }
});

/* ─── POST /api/stokvels/:id/dissolve ────────────────────────────────
   Winding the group up.

   Members could leave one at a time and the pot could be paid out, but
   nothing ended the group — so a stokvel that had finished its life stayed
   open for ever, collecting nothing and owed to nobody, and the only way
   to be rid of it was to ask us.

   IT NEEDS THE SIGNATORIES, like every other decision that matters. This
   is the largest one a group takes, and it is the one a chairperson acting
   alone must least be able to take.

   IT DOES NOT MOVE MONEY, and that is deliberate. Paying the pot out is
   already a flow, with its own authority and its own per-member split; a
   second route that emptied a wallet while closing it would be a second
   way to distribute money and the two would eventually disagree. So this
   REFUSES while there is anything left, and says what to do instead.
──────────────────────────────────────────────────────────────────── */
router.post('/:id/dissolve', async (req, res) => {
  const me = callerInvestorId(req);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const group = await groupForCaller(me, req.params.id);
    if (!group) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'No such stokvel.' });
    }

    const { rows: [row] } = await client.query(
      `SELECT id, name, status, COALESCE(wallet_balance, 0) AS wallet_balance
         FROM sub_accounts WHERE id = $1 FOR UPDATE`, [group.id]);
    if (!row) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'No such stokvel.' });
    }
    if (row.status === 'closed') {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'That group is already closed.' });
    }

    const { authority, error } = await mandate.authorityFor(
      client, group, req.body && req.body.authority_id, { kind: 'dissolve' });
    if (error) {
      await client.query('ROLLBACK');
      return res.status(/No such authority/.test(error) ? 404 : 403).json({ error });
    }

    /* Live investments first: closing a group around money that is still in
       a pool leaves holdings belonging to a group that no longer exists,
       and nobody goes looking for those. */
    const { rows: [live] } = await client.query(
      `SELECT COUNT(*)::int AS n FROM investments
        WHERE sub_account_id = $1 AND COALESCE(status, '') IN ('active', 'pending')`,
      [group.id]);
    if (live.n > 0) {
      await client.query('ROLLBACK');
      return res.status(409).json({
        error: `The group still holds ${live.n} investment${live.n === 1 ? '' : 's'}. `
             + 'Wait for them to mature, or withdraw them, before closing it.' });
    }

    const left = Math.round((Number(row.wallet_balance) || 0) * 100) / 100;
    if (left > 0) {
      await client.query('ROLLBACK');
      return res.status(409).json({
        error: `There is still R${left.toFixed(2)} in the group wallet. Pay the members out `
             + 'first — the payout splits it by each member\'s share, which closing it here '
             + 'would not. Then close the group.' });
    }

    await client.query(
      `UPDATE sub_accounts SET status = 'closed', closed_at = NOW(), updated_at = NOW()
        WHERE id = $1`, [group.id]);
    /* Membership ends with the group. The rows stay — who was in it is part
       of its record — but nobody is an ACTIVE member of a group that has
       been wound up, so it stops appearing on their My Groups. */
    await client.query(
      `UPDATE stokvel_members SET status = 'ended', updated_at = NOW()
        WHERE sub_account_id = $1 AND status = 'active'`, [group.id]);
    /* Anything still waiting on a signature is moot. */
    await client.query(
      `UPDATE stokvel_withdrawal_requests SET status = 'expired', updated_at = NOW()
        WHERE sub_account_id = $1 AND status = 'pending' AND id <> $2`, [group.id, authority.id]);

    await mandate.consume(client, authority, 'DISSOLVE-' + group.id);
    await client.query('COMMIT');

    const actor = actorFromRequest(req);
    await audit.log({
      actorId: actor.id, actorEmail: actor.email, actorRole: actor.role,
      action: 'stokvel.dissolved', entityType: 'sub_accounts', entityId: group.id,
      description: `${row.name} was wound up on the signatories' authority ${authority.id}`,
      ip: actor.ip,
    }).catch(() => {});

    const n = notify();
    if (n && n.dissolved) {
      n.dissolved({ groupId: group.id }).catch(e => console.warn('[stokvels] notify failed:', e.message));
    }

    return res.json({ data: { closed: true, id: group.id, name: row.name } });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[stokvels] dissolve failed:', err.message);
    return res.status(500).json({ error: 'Could not close the group.' });
  } finally {
    client.release();
  }
});

module.exports = router;
