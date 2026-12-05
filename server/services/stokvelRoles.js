'use strict';
/* Who holds an office in a stokvel, and who may say so.
 *
 * THE OFFICES EXISTED AND NOTHING COULD GIVE THEM OUT. stokvel_members.role
 * has four values, and about ten endpoints gate on three of them — inviting
 * a member, levying a fine, planning a payout, asking the group to close,
 * proposing a change to the mandate. But the only writes of that column
 * anywhere in the codebase were:
 *
 *   · 'chairperson' to whoever opened the group        (routes/tables.js)
 *   · 'chairperson' to an heir when the chair exits    (services/stokvelShares)
 *   · 'member', hardcoded, to everyone who accepts     (services/stokvelInvites)
 *
 * So TREASURER AND SECRETARY WERE UNREACHABLE STATES. Every sentence the
 * platform shows a group — "The chairperson, secretary or treasurer sets
 * this" on the setup checklist, "Only the chairperson, secretary or
 * treasurer can levy a fine" on a refusal — named two offices nobody could
 * be given. Every committee power rested on one person, who could not
 * share it and could not delegate it while they were away.
 *
 * ── THE CHAIR IS NOT ASSIGNABLE HERE ──────────────────────────────────
 * The one rule in this file worth arguing for. A stokvel's chairperson is
 * also the sub-account's parent_investor_id: groupForCaller grants access
 * on that column, and mayInvite reads it directly. Writing role =
 * 'chairperson' here without moving the account would leave TWO people
 * holding the chair's powers, and the group's money owned by the one who
 * no longer holds the office.
 *
 * Handing the chair over is succession. It moves the account, and
 * services/stokvelShares.settleExit already does both halves together when
 * a chairperson leaves. What this file does is DELEGATION — the chair
 * giving a member the standing to help run the group, and taking it back.
 * The two are different acts and only one of them is asked for here.
 *
 * ── AND IT IS NOT THE MANDATE ─────────────────────────────────────────
 * An office is not a signature. is_signatory is granted by the member's
 * own act through services/stokvelFoundingMandate, to the quorum, and
 * nothing in this file touches it. A treasurer who cannot sign is normal;
 * a treasurer this file could make a signatory would be a way round the
 * mandate, which is the thing the console's own roster refuses to be.
 */

/* The offices this file can give and take. 'member' is in the list
   because taking an office back is the same act as giving one, and a
   chairperson who can appoint but not un-appoint has a committee they
   cannot change. */
const ASSIGNABLE = ['treasurer', 'secretary', 'member'];

/* Only the chair. NOT the committee: a treasurer who could appoint
   treasurers is a committee that grows itself, and the group never
   decided that. The group chose a chairperson; the chairperson chooses
   who helps. i_opened_it is read as well as the role because that is the
   chair's row on a group whose roster predates its member record — the
   same pair every other officer check in this codebase reads. */
function mayAssignRoles(group) {
  if (!group) return false;
  return !!(group.i_opened_it || String(group.my_role || '') === 'chairperson');
}

/* A label for a sentence shown to a person. */
function label(role) {
  const r = String(role || '').trim();
  return r === 'member' ? 'a member' : r ? `the ${r}` : 'a member';
}

/**
 * Give `targetInvestorId` the office `role` in `group`.
 *
 * Returns { member, previous } or { error, status }. Every refusal is a
 * sentence the chairperson can act on, because this is reached from a
 * phone and the alternative is a member asking why nothing happened.
 */
async function assign(client, group, actorInvestorId, targetInvestorId, role) {
  if (!mayAssignRoles(group)) {
    return { status: 403,
             error: 'Only the chairperson can change who holds an office in this group.' };
  }

  const want = String(role || '').trim().toLowerCase();
  if (want === 'chairperson') {
    /* Named separately from "not a role we know", because it IS a role we
       know and the reason it is refused is worth saying. */
    return { status: 400,
             error: 'The chairperson cannot be appointed here. The chair also owns the '
                  + 'group’s account, so handing it over moves the account as well — '
                  + 'speak to us and we will move both together.' };
  }
  if (!ASSIGNABLE.includes(want)) {
    return { status: 400, error: 'That is not an office this group has.' };
  }

  const target = String(targetInvestorId || '').trim();
  if (!target) return { status: 400, error: 'Choose a member.' };

  /* NOT YOURSELF, in either direction. A chairperson who made themselves
     the treasurer would leave the group with no chair and no way back:
     the power to undo it is the office they just gave up. */
  if (target === String(actorInvestorId)) {
    return { status: 400,
             error: 'You cannot change your own office. Standing down as chairperson '
                  + 'is something we do with you, so the group is never left without one.' };
  }

  const { rows: [member] } = await client.query(
    `SELECT m.investor_id, m.role, i.first_name, i.last_name
       FROM stokvel_members m
       JOIN investors i ON i.id = m.investor_id
      WHERE m.sub_account_id = $1 AND m.investor_id = $2 AND m.status = 'active'
      FOR UPDATE OF m`,
    [group.id, target]);
  if (!member) {
    /* 'invited' lands here too, and should: somebody who has not accepted
       is not in the group yet, and an office waiting for them is an office
       nobody holds. */
    return { status: 404,
             error: 'That person is not an active member of this group.' };
  }

  /* THE CHAIR'S OWN ROW IS NOT TOUCHED, even by another chairperson on a
     group that somehow has two. Demoting the chair is the succession
     problem again, from the other end. */
  if (String(member.role) === 'chairperson') {
    return { status: 400,
             error: 'That member is the chairperson. The chair cannot be changed here, '
                  + 'because it owns the group’s account as well.' };
  }

  if (String(member.role) === want) {
    return { status: 400,
             error: `${member.first_name} is already ${label(want)}.` };
  }

  const previous = String(member.role);
  const { rows: [updated] } = await client.query(
    `UPDATE stokvel_members
        SET role = $3, updated_at = NOW()
      WHERE sub_account_id = $1 AND investor_id = $2 AND status = 'active'
      RETURNING investor_id, role, is_signatory, status`,
    [group.id, target, want]);
  if (!updated) return { status: 409, error: 'That member’s record changed. Try again.' };

  return {
    previous,
    member: Object.assign({}, updated, {
      first_name: member.first_name,
      last_name:  member.last_name,
    }),
  };
}

module.exports = { ASSIGNABLE, mayAssignRoles, assign, label };
