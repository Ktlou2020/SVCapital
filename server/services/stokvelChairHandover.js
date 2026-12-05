'use strict';
/* Handing the chair over, without a staff member typing it in.
 *
 * A stokvel's chairperson is TWO things at once: the office, in
 * stokvel_members.role, and the account, in sub_accounts.parent_investor_id.
 * groupForCaller grants access on that column and mayInvite reads it, so
 * moving one without the other leaves either two people holding the chair's
 * standing or a group whose account belongs to somebody who no longer runs
 * it. That coupling is why services/stokvelRoles refuses to write the chair
 * at all, and it is the whole reason this file exists: here both move, in
 * one transaction, or neither does.
 *
 * ── WHY THE NOMINEE HAS TO ACCEPT ─────────────────────────────────────
 * The offer and the act are kept apart, the same way the mandate keeps
 * them apart for signatories. stokvelInvites says it plainly — "an
 * invitation does not confer signatory status or any office" — and the
 * grant lives in the nominee's own confirmSignatory and nowhere else.
 *
 * The same reasoning is stronger here. Accepting the chair means an
 * account holding other people's savings appears under your name, and the
 * duty to run the group comes with it. Nobody should wake up owning that
 * because somebody else tapped a row. So the chair makes an OFFER
 * (chair_nominated_at), and the group's account moves only when the
 * nominee takes it.
 *
 * ── WHY THE SIGNATORIES DO NOT VOTE ON IT ─────────────────────────────
 * Because the chair cannot spend the money, and routes/withdrawals.js says
 * so where it refuses to ask: "the chairperson owns it, and 'the
 * chairperson can empty it alone' is the fear the whole product exists to
 * answer. So a stokvel withdrawal must quote an authority the signatories
 * granted." What the chair holds is administrative standing — invite,
 * fine, plan a payout, propose — and what moves money is the mandate,
 * which this file does not touch. A quorum vote here would be stricter
 * than the platform's own exit path, which hands the account to an heir
 * with no vote at all because somebody must hold it.
 *
 * ── AND WHY EVERYTHING IS RE-CHECKED AT ACCEPTANCE ────────────────────
 * A nomination is a standing offer, and the roster moves under it. The
 * chair who made it can exit, in which case stokvelShares.settleExit has
 * already handed the account to an heir — and an unaccepted offer from the
 * previous chair must not then take the group off the new one. So accept()
 * verifies that the person who offered is STILL the owner, and that the
 * nominee is still an active member, before anything moves.
 */

/* Who may offer. The sitting chair, read the same way every other officer
   check in this codebase reads it: the role, or the row of whoever owns
   the account. */
function mayHandOver(group) {
  if (!group) return false;
  return !!(group.i_opened_it || String(group.my_role || '') === 'chairperson');
}

/* The offer standing in this group, if any. */
async function pending(db, groupId) {
  const { rows } = await db.query(
    `SELECT m.investor_id, m.chair_nominated_at, m.chair_nominated_by,
            i.first_name, i.last_name,
            b.first_name AS by_first_name, b.last_name AS by_last_name
       FROM stokvel_members m
       JOIN investors i ON i.id = m.investor_id
  LEFT JOIN investors b ON b.id = m.chair_nominated_by
      WHERE m.sub_account_id = $1
        AND m.chair_nominated_at IS NOT NULL
        AND m.status = 'active'
      LIMIT 1`, [groupId]);
  return rows[0] || null;
}

/* ── The offer ─────────────────────────────────────────────────────── */
async function nominate(client, group, actorInvestorId, targetInvestorId) {
  if (!mayHandOver(group)) {
    return { status: 403, error: 'Only the chairperson can hand the chair over.' };
  }
  const target = String(targetInvestorId || '').trim();
  if (!target) return { status: 400, error: 'Choose a member.' };
  if (target === String(actorInvestorId)) {
    return { status: 400, error: 'You are already the chairperson of this group.' };
  }

  const { rows: [member] } = await client.query(
    `SELECT investor_id, role, status FROM stokvel_members
      WHERE sub_account_id = $1 AND investor_id = $2 AND status = 'active'
      FOR UPDATE`, [group.id, target]);
  if (!member) {
    return { status: 404, error: 'That person is not an active member of this group.' };
  }

  /* ONE OFFER AT A TIME. Two standing offers would be a race to accept,
     and the group would learn who its chairperson was by finding out. */
  const open = await pending(client, group.id);
  if (open && String(open.investor_id) !== target) {
    return { status: 409,
             error: `${open.first_name} has already been asked to take the chair. `
                  + 'Withdraw that first if you have changed your mind.' };
  }
  if (open) {
    return { status: 409, error: `${open.first_name} has already been asked.` };
  }

  await client.query(
    `UPDATE stokvel_members
        SET chair_nominated_at = NOW(), chair_nominated_by = $3, updated_at = NOW()
      WHERE sub_account_id = $1 AND investor_id = $2 AND status = 'active'`,
    [group.id, target, String(actorInvestorId)]);

  return { nominee: member };
}

/* ── Withdrawing it, or turning it down ────────────────────────────── */
async function clear(client, groupId, investorId) {
  await client.query(
    `UPDATE stokvel_members
        SET chair_nominated_at = NULL, chair_nominated_by = NULL, updated_at = NOW()
      WHERE sub_account_id = $1 AND investor_id = $2`, [groupId, investorId]);
}

async function cancel(client, group, actorInvestorId) {
  if (!mayHandOver(group)) {
    return { status: 403, error: 'Only the chairperson can withdraw that offer.' };
  }
  const open = await pending(client, group.id);
  if (!open) return { status: 404, error: 'There is no offer to withdraw.' };
  await clear(client, group.id, open.investor_id);
  return { nominee: open };
}

async function decline(client, group, investorId) {
  const open = await pending(client, group.id);
  if (!open || String(open.investor_id) !== String(investorId)) {
    return { status: 404, error: 'You have not been asked to take the chair.' };
  }
  await clear(client, group.id, investorId);
  return { nominee: open };
}

/* ── The act ───────────────────────────────────────────────────────── */
/**
 * The nominee takes the chair. Moves the office AND the account, together.
 * Returns { from, to } or { error, status }.
 */
async function accept(client, group, investorId) {
  const me = String(investorId);

  /* THE ACCOUNT ROW IS LOCKED FIRST, and everything is judged against it
     rather than against the group object the request came in with. That
     object was read before this transaction opened; the owner it names
     may already have exited and been replaced by an heir. */
  const { rows: [account] } = await client.query(
    `SELECT id, name, parent_investor_id FROM sub_accounts
      WHERE id = $1 AND account_type = 'stokvel' FOR UPDATE`, [group.id]);
  if (!account) return { status: 404, error: 'No such stokvel.' };

  const { rows: [mine] } = await client.query(
    `SELECT investor_id, status, chair_nominated_at, chair_nominated_by
       FROM stokvel_members
      WHERE sub_account_id = $1 AND investor_id = $2 FOR UPDATE`, [group.id, me]);
  if (!mine || mine.status !== 'active') {
    return { status: 403, error: 'Only an active member of this group can do that.' };
  }
  if (!mine.chair_nominated_at) {
    return { status: 403, error: 'You have not been asked to take the chair of this group.' };
  }

  /* THE OFFER MUST STILL BE THE SITTING CHAIR'S. If the chairperson who
     made it has since left, stokvelShares.settleExit has already handed
     the account to an heir — and a stale offer from the person who left
     must not take the group off the person who now runs it. The offer is
     cleared rather than kept, so it does not sit there looking live. */
  if (String(mine.chair_nominated_by || '') !== String(account.parent_investor_id)) {
    await clear(client, group.id, me);
    return { status: 409,
             error: 'The chairperson who asked you is no longer the chairperson of this '
                  + 'group, so that offer has lapsed. The new chairperson can ask you again.' };
  }

  const outgoing = String(account.parent_investor_id);
  if (outgoing === me) {
    await clear(client, group.id, me);
    return { status: 409, error: 'You are already the chairperson of this group.' };
  }

  /* BOTH HALVES, IN THIS TRANSACTION. The account and the office move
     together or the group ends up with one person owning it and another
     running it, which is the exact state stokvelRoles refuses to create. */
  await client.query(
    'UPDATE sub_accounts SET parent_investor_id = $2, updated_at = NOW() WHERE id = $1',
    [group.id, me]);
  await client.query(
    `UPDATE stokvel_members
        SET role = 'chairperson', chair_nominated_at = NULL, chair_nominated_by = NULL,
            updated_at = NOW()
      WHERE sub_account_id = $1 AND investor_id = $2`, [group.id, me]);

  /* THE OUTGOING CHAIR STAYS IN THE GROUP, as an ordinary member. They
     keep their share and everything they have paid in: standing down is
     not leaving, and the exit path is a different act with a settlement
     attached. Their signatory status is untouched for the same reason —
     who signs is the mandate's business, not this file's. */
  const { rows: [stood] } = await client.query(
    `UPDATE stokvel_members
        SET role = 'member', updated_at = NOW()
      WHERE sub_account_id = $1 AND investor_id = $2 AND status = 'active'
        AND role = 'chairperson'
      RETURNING investor_id`, [group.id, outgoing]);

  return { from: outgoing, to: me, name: account.name, stoodDown: !!stood };
}

module.exports = { mayHandOver, pending, nominate, cancel, decline, accept };
