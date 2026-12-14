'use strict';
/* ═══════════════════════════════════════════════════════════
   Who gets told, when a stokvel's money is asked for.

   The mandate was built over three releases and then sat idle, because
   nothing told anybody it was waiting. A signatory found out that R10 000
   was pending by happening to open the app. A mandate is only as fast as its
   notifications, and a treasurer who has to phone three people to say
   "please go and tap approve" has a worse system than a bank form.

   Five moments, and no others:

     · ASKED      a request is raised        → the other signatories
     · PROGRESS   somebody voted, not yet carried → whoever raised it
     · CARRIED    the mandate is satisfied   → whoever raised it, and the signatories
     · REFUSED    a signatory said no        → whoever raised it, and the signatories
     · SPENT      the authority was used     → the signatories, and whoever raised it

   SPENT is the one that is easy to leave out and the one that matters most.
   An approval is a promise about money; a signatory who approves R10 000 and
   never learns where it went has been asked to trust the platform rather
   than to authorise something. It is also the only message that catches an
   authority used in a way nobody expected, while it is still recent.

   WHAT IS DELIBERATELY NOT HERE. A notification per vote to every signatory,
   which is three people told twice about a thing they are already doing; a
   notification when a contribution is paid, which is the normal case; and
   anything at all to staff, who have the console.

   RULES THIS FILE KEEPS.

   · IT CANNOT BREAK THE MONEY. Every function catches everything and returns
     a summary; none of them throws, and all of them are called AFTER the
     commit that moved the money. A failed email must never roll back a
     withdrawal.
   · IT RUNS OUTSIDE THE MONEY'S TRANSACTION, on the plain pool, so a slow
     mail provider cannot hold a row lock.
   · RECIPIENTS COME FROM THE MANDATE'S OWN DEFINITION of a signatory
     (active, named), so the people told are exactly the people whose
     approval counts. Reimplementing "who is a signatory" here is how the
     two drift, and the version that drifts is the one telling people.
   · THE PERSON WHO ACTED IS NOT TOLD WHAT THEY JUST DID.
   ═══════════════════════════════════════════════════════════ */

const defaultPool = require('../db/pool');
const mandate     = require('./stokvelMandate');
const invites     = require('./stokvelInvites');

const fmtR = v => 'R' + Number(v || 0).toLocaleString('en-ZA',
  { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/* Lazily required so a missing mail key or push config cannot stop this file
   from loading inside the money path. */
function services() {
  let email = null, push = null, outbox = null;
  try { email = require('./email'); } catch (_) {}
  try { push  = require('./pushService'); } catch (_) {}
  /* The durable path for the email half — see services/emailQueue.js. Still
     required lazily, like the other two, because a check that stubs one of
     them must not be forced to stand up the rest. */
  try { outbox = require('./emailQueue'); } catch (_) {}
  return { email, push, outbox };
}

/* The authority, the group it belongs to and the pool it names, in one read.
   Returns null when any of it is missing — a notification about a request
   that is not there is worse than none. */
async function _load(db, groupId, authorityId) {
  const { rows } = await db.query(
    `SELECT r.*,
            a.name            AS stokvel_name,
            a.stokvel_quorum  AS stokvel_quorum,
            p.name            AS pool_name,
            i.first_name      AS raised_by_name,
            x.first_name      AS exit_name,
            po.label          AS payout_label,
            nf.name           AS fund_name
       FROM stokvel_withdrawal_requests r
       JOIN sub_accounts a ON a.id = r.sub_account_id
       LEFT JOIN investment_pools p ON p.id = r.pool_id
       LEFT JOIN investors i ON i.id = r.requested_by
       LEFT JOIN investors x ON x.id = r.exit_investor_id
       LEFT JOIN stokvel_payouts po ON po.id = r.payout_id
       LEFT JOIN notice_funds nf ON nf.id = r.pool_id
      WHERE r.id = $1 AND r.sub_account_id = $2`,
    [authorityId, groupId]);
  return rows[0] || null;
}

/* Signatories who count right now, with what a message needs. The id set
   comes from the mandate; this only adds the names and addresses. */
async function _signatories(db, groupId) {
  const ids = await mandate.currentSignatories(db, groupId);
  if (!ids.size) return [];
  const { rows } = await db.query(
    `SELECT id, email, first_name FROM investors WHERE id = ANY($1::text[])`,
    [[...ids]]);
  return rows;
}

async function _person(db, investorId) {
  if (!investorId) return null;
  const { rows } = await db.query(
    'SELECT id, email, first_name FROM investors WHERE id = $1', [investorId]);
  return rows[0] || null;
}

/* What the request is for, in one phrase a person can act on. The
   DESTINATION is in it on purpose: "R10 000" tells a signatory nothing they
   can check, and the destination is the half of the request the mandate
   exists to pin down. */
function _removalSubject(authority) {
  if (String(authority.kind || '') !== 'mandate') return null;
  let c = authority.mandate_change;
  if (typeof c === 'string') { try { c = JSON.parse(c); } catch (_) { c = null; } }
  return (c && c.remove_signatory) || null;
}

function describe(authority) {
  const amount = fmtR(authority.amount);
  const kind = String(authority.kind || 'withdrawal');
  if (kind === 'investment') return `${amount} into ${authority.pool_name || 'a pool'}`;
  if (kind === 'notice_deposit') return `${amount} into ${authority.fund_name || 'the 30-day notice fund'}`;
  /* An exit names the PERSON, not an account. "R4 200 to a bank account"
     would be the one description a signatory could not act on, because what
     they are being asked to authorise is somebody's membership ending. */
  if (kind === 'exit') return `${amount} to settle ${authority.exit_name || 'a member'}\u2019s exit`;
  /* A payout names the distribution, not a destination: what a signatory is
     agreeing to is that the whole group is paid out, not that a sum goes
     somewhere. */
  if (kind === 'payout') return `a payout of the whole group \u2014 ${authority.payout_label || 'the planned distribution'}`;
  /* A change to the mandate moves no money; what a signatory approves is
     the change itself, spelt out, so "R0" never appears in a message. */
  if (kind === 'mandate') {
    let c = authority.mandate_change;
    if (typeof c === 'string') { try { c = JSON.parse(c); } catch (_) { c = null; } }
    return `a change to the mandate: ${(c && c.summary) || 'see the request'}`;
  }
  /* The account as well as the bank: "to FNB" is not something a signatory
     can check against anything. */
  return `${amount} to ${authority.bank_name || 'a bank account'}`
       + (authority.bank_account_number ? `, account ${authority.bank_account_number}` : '');
}

/* WHERE A NOTIFICATION POINTS.
   
   Every message used to carry url: '/portal/' — the dashboard. A signatory
   told that R10 000 needs their approval arrived at a summary screen and
   had to find Sub-accounts, then the group, then the panel. The badge made
   that tolerable; it never made it good.
   
   The url is the single carrier: pushService puts it in the web-push
   payload AND in FCM's data, so one value serves both, and the app parses
   the same string rather than needing a field of its own. */
/* WHERE IN THE GROUP, not just which group.
 *
 * This returned /portal/?stokvel=<id> for every notification, so a
 * signatory told "it needs your approval — yours is one of them" landed on
 * the group's Overview and had to go looking for the Decisions tab. The
 * one thing that holds a group's money up is a signature, and the message
 * asking for it put the person two taps away from giving it.
 *
 * `section` is a SECTION key, the same ones svWorkspaceTab takes; the
 * portal checks it against the sections it knows and falls back to the
 * Overview, so a stale or mistyped link still opens the group. */
function hubUrl(groupId, section) {
  if (!groupId) return '/portal/';
  const at = section ? `&tab=${encodeURIComponent(section)}` : '';
  return `/portal/?stokvel=${encodeURIComponent(groupId)}${at}`;
}

/* One recipient, both channels. Push and email fail in different ways and
   for different people — a member who never granted push and a member whose
   address bounces are not the same member — so neither is a fallback for the
   other and a failure of one never stops the other. */
async function _tell(person, { title, body, email: mail, url }) {
  if (!person) return null;
  const { email, push, outbox } = services();

  /* THE EMAIL FIRST, AND THROUGH THE OUTBOX. It used to call the email
     service directly and catch the failure into a console line, so a
     request for a signature got one attempt and silence while a monthly
     statement — which already went through the queue — got three attempts
     and a dead-letter row. The one that holds up a group's money had the
     weaker delivery of the two.
     
     enqueueAndSend writes the row before it tries, so the message survives
     a failed send AND a process that dies mid-fan-out, which is what a
     redeploy looks like from here. It sends immediately, so nothing waits
     for the two-minute cron, and it never rejects. */
  if (mail && person.email) {
    if (outbox && outbox.enqueueAndSend) {
      await outbox.enqueueAndSend(person.email, 'sendStokvelMandate', [person, mail]);
    } else if (email) {
      await Promise.resolve(email.sendStokvelMandate(person, mail))
        .catch(e => console.warn('[stokvelNotify] email failed:', e.message));
    }
  }

  /* Push afterwards and best-effort, deliberately. It needs a permission
     this member may never have granted and there is nothing to retry into
     — a subscription that is gone is gone, and pushService prunes it. The
     email is the channel that has to be durable. */
  if (push && person.id) {
    await push.sendPushToInvestor(person.id, {
      title, body, url: url || '/portal/', tag: 'sv-stokvel',
      icon: '/assets/logo.png', badge: '/assets/logo.png',
    }).catch(e => console.warn('[stokvelNotify] push failed:', e.message));
  }
  return person.id;
}

/* ─── TELLING SEVERAL PEOPLE ───────────────────────────────────────
 *
 * Every group-wide notice walked its roster with `for (… ) await _tell(…)`,
 * so a fifteen-member payout was fifteen round trips end to end, each a
 * send and a push. The caller is a floating promise — routes fire
 * `n.paidOut(…).catch(…)` without awaiting — so the longer that tail, the
 * more of it a restart takes with it. On a platform that redeploys several
 * times a day that is not a hypothetical.
 *
 * Bounded, not unbounded: five at a time keeps the tail short without
 * opening fifteen connections to the mail provider at once and being rate
 * limited into the retries this change exists to avoid.
 */
async function _tellAll(people, message) {
  const LANES = 5;
  const list = (people || []).filter(Boolean);
  const told = [];
  for (let i = 0; i < list.length; i += LANES) {
    const lane = list.slice(i, i + LANES);
    told.push(...await Promise.all(lane.map(p => _tell(p, message(p)))));
  }
  return told;
}

/* ─── ASKED ────────────────────────────────────────────────────────
   Everybody whose approval the request needs, except whoever raised it. */
async function approvalNeeded({ groupId, authorityId, db } = {}) {
  const pool = db || defaultPool;
  try {
    const a = await _load(pool, groupId, authorityId);
    if (!a) return { notified: [], reason: 'no such authority' };
    const required = Math.max(
      Number(a.quorum_required) || 0, Number(a.stokvel_quorum) || 0, mandate.MIN_QUORUM);
    const what = describe(a);
    const who  = a.raised_by_name || 'A member';
    const told = [];
    for (const s of await _signatories(pool, groupId)) {
      if (s.id === a.requested_by) continue;
      /* A signatory cannot vote on their own removal, so asking them to is
         asking for something the platform will refuse. */
      if (_removalSubject(a) === s.id) continue;
      told.push(await _tell(s, {
        url: hubUrl(groupId, 'approvals'),
        title: a.stokvel_name || 'Your group',
        body:  `${who} asked for ${what}. It needs ${required} signatory approvals — yours is one of them.`,
        email: {
          subject: `${a.stokvel_name}: ${what} needs your approval`,
          heading: 'A request is waiting for you',
          lead: `${who} has asked for <strong>${what}</strong> out of <strong>${a.stokvel_name}</strong>. `
              + `It cannot go ahead until ${required} signatories approve it, and you are one of them.`,
          rows: _rows(a, required),
          note: a.reason ? `Reason given: ${a.reason}` : null,
          action: 'Open the group in the app, read the request, and approve or reject it. '
                + 'A rejection ends it outright — a mandate is not a majority, so it would have to be raised again.',
        },
      }));
    }
    return { notified: told.filter(Boolean) };
  } catch (err) {
    console.error('[stokvelNotify] approvalNeeded failed:', err.message);
    return { notified: [], error: err.message };
  }
}

/* ─── PROGRESS · CARRIED · REFUSED ─────────────────────────────────
   One entry point, because the caller knows a vote happened and should not
   have to work out which of the three it was. */
async function decided({ groupId, authorityId, voterId, decision, db } = {}) {
  const pool = db || defaultPool;
  try {
    const a = await _load(pool, groupId, authorityId);
    if (!a) return { notified: [], reason: 'no such authority' };
    const what   = describe(a);
    const raiser = await _person(pool, a.requested_by);
    const voter  = await _person(pool, voterId);
    const byWhom = (voter && voter.first_name) || 'A signatory';
    const sigs   = await _signatories(pool, groupId);
    const told   = [];

    if (decision === 'reject') {
      /* The person who asked, and the rest of the mandate — a dead request
         that still looks pending to the other signatories is how three
         people go on waiting to vote on nothing. */
      if (raiser && raiser.id !== voterId) {
        told.push(await _tell(raiser, {
          url: hubUrl(groupId, 'approvals'),
          title: a.stokvel_name,
          body:  `${byWhom} rejected your request for ${what}. It has been closed.`,
          email: {
            subject: `${a.stokvel_name}: your request for ${what} was rejected`,
            heading: 'Your request was rejected',
            lead: `${byWhom} rejected the request for <strong>${what}</strong>.`,
            rows: _rows(a, null),
            note: 'A mandate is not a majority: one rejection ends a request rather than being out-voted. '
                + 'If the group still wants this, it has to be raised again.',
          },
        }));
      }
      for (const s of sigs) {
        if (s.id === voterId || (raiser && s.id === raiser.id)) continue;
        told.push(await _tell(s, {
          url: hubUrl(groupId, 'approvals'),
          title: a.stokvel_name,
          body:  `${byWhom} rejected the request for ${what}. Nothing more is needed from you.`,
          /* A final answer goes by email too. Push needs a permission this
             member may never have granted, and "stop waiting, it is dead"
             is not a message to deliver only to the people who happened to
             allow notifications. Progress, below, is push alone — an email
             per vote is the noise that gets the useful ones muted. */
          email: {
            subject: `${a.stokvel_name}: ${what} was rejected`,
            heading: 'The request was rejected',
            lead: `${byWhom} rejected the request for <strong>${what}</strong>, so nothing more is needed from you.`,
            rows: _rows(a, null),
            note: 'A mandate is not a majority: one rejection ends a request rather than being out-voted.',
          },
        }));
      }
      return { notified: told.filter(Boolean), outcome: 'rejected' };
    }

    const evaluated = await mandate.evaluate(pool, a, { id: groupId, stokvel_quorum: a.stokvel_quorum });
    /* A carried mandate change is applied and spent in the same vote, so it
       reads as 'used' by the time anybody is told. It was carried; say so. */
    const isMandate = String(a.kind || 'withdrawal') === 'mandate';
    const state = (isMandate && a.status === 'used')
      ? Object.assign({}, evaluated, { satisfied: true }) : evaluated;

    if (state.satisfied) {
      const next = isMandate
        ? 'The change is now in force.'
        : String(a.kind || 'withdrawal') === 'investment'
        ? 'Any member can now place it from the marketplace.'
        : String(a.kind || 'withdrawal') === 'notice_deposit'
        ? 'Any member can now move it into the fund from the group\u2019s Investments section.'
        : 'It will be paid out once the notice period has run.';
      if (raiser) {
        told.push(await _tell(raiser, {
          url: hubUrl(groupId, 'approvals'),
          title: a.stokvel_name,
          body:  `Your request for ${what} has been approved. ${next}`,
          email: {
            subject: `${a.stokvel_name}: ${what} is approved`,
            heading: 'The signatories have approved it',
            lead: `The request for <strong>${what}</strong> has reached the ${state.required} approvals it needed.`,
            rows: _rows(a, state.required),
            note: next,
          },
        }));
      }
      for (const s of sigs) {
        if (raiser && s.id === raiser.id) continue;
        told.push(await _tell(s, {
          url: hubUrl(groupId, 'approvals'),
          title: a.stokvel_name,
          body:  `${what} now has all ${state.required} approvals. ${next}`,
          email: {
            subject: `${a.stokvel_name}: ${what} is approved`,
            heading: 'The mandate is satisfied',
            lead: `<strong>${what}</strong> has the ${state.required} approvals it needed, `
                + 'so nothing more is needed from you.',
            rows: _rows(a, state.required),
            note: next,
          },
        }));
      }
      return { notified: told.filter(Boolean), outcome: 'approved' };
    }

    /* Still short. Only the person waiting on it hears about this — telling
       the signatories that a signatory voted is telling them what they are
       in the middle of doing. */
    if (raiser && raiser.id !== voterId) {
      told.push(await _tell(raiser, {
        url: hubUrl(groupId, 'approvals'),
        title: a.stokvel_name,
        body:  `${byWhom} approved ${what}. ${state.approvals} of ${state.required} so far.`,
      }));
    }
    return { notified: told.filter(Boolean), outcome: 'pending' };
  } catch (err) {
    console.error('[stokvelNotify] decided failed:', err.message);
    return { notified: [], error: err.message };
  }
}

/* ─── SPENT ────────────────────────────────────────────────────────
   The money moved, under an authority these people granted. Everyone who
   approved it, and whoever raised it.

   This is the message that makes an approval mean something rather than
   being a step in a workflow: it closes the loop on a promise about money,
   and it is the only chance anybody has to notice an authority that was
   used in a way they did not expect while it is still recent. */
async function spent({ groupId, authorityId, reference, db } = {}) {
  const pool = db || defaultPool;
  try {
    const a = await _load(pool, groupId, authorityId);
    if (!a) return { notified: [], reason: 'no such authority' };
    const isInv = String(a.kind || 'withdrawal') === 'investment';
    const what  = describe(a);
    const line  = isInv
      ? `${fmtR(a.amount)} you approved has been invested in ${a.pool_name || 'the pool'}.`
      : `${fmtR(a.amount)} you approved is on its way to ${a.bank_name || 'the bank account'}.`;
    const raiser = await _person(pool, a.requested_by);
    const sigs   = await _signatories(pool, groupId);
    const seen   = new Set();
    const told   = [];
    for (const person of [...sigs, raiser].filter(Boolean)) {
      if (seen.has(person.id)) continue;
      seen.add(person.id);
      told.push(await _tell(person, {
        url: hubUrl(groupId, 'transactions'),
        title: a.stokvel_name,
        body:  line,
        email: {
          subject: `${a.stokvel_name}: ${what} has gone through`,
          heading: 'The authority has been used',
          lead: line,
          rows: _rows(a, null, reference),
          note: 'This authority is now spent — it cannot be used a second time. '
              + 'If this is not what you approved, tell us straight away.',
        },
      }));
    }
    return { notified: told.filter(Boolean) };
  } catch (err) {
    console.error('[stokvelNotify] spent failed:', err.message);
    return { notified: [], error: err.message };
  }
}

/* ─── INVITED ──────────────────────────────────────────────────────
   Somebody has been asked to join. There is no link in the message, so this
   has to do two jobs: tell them it happened, and tell them how to find it —
   sign in (or sign up) as the person who holds the contact it was sent to,
   and the invitation is at the top of the dashboard and under My Groups.

   THREE CHANNELS, because this is the one message sent to somebody who may
   not be a user at all. Email where there is an address, SMS where there is
   a number, push where the contact already belongs to an account. A stokvel
   treasurer typing in a cousin's cell number has given us the only way to
   reach them. */
async function invited({ inviteId, db } = {}) {
  const pool = db || defaultPool;
  try {
    const { rows: [v] } = await pool.query(
      `SELECT v.*, a.name AS stokvel_name, i.first_name AS invited_by_name,
              a.stokvel_quorum, a.share_basis, a.withdrawal_date
         FROM stokvel_invites v
         JOIN sub_accounts a ON a.id = v.sub_account_id
         LEFT JOIN investors i ON i.id = v.invited_by
        WHERE v.id = $1`, [inviteId]);
    if (!v) return { reached: [], reason: 'no such invitation' };

    const who   = v.invited_by_name || 'A member';
    const group = v.stokvel_name || 'a group';
    const line  = `${who} has invited you to join ${group} on SV Capital.`;
    const find  = v.matched_investor_id
      ? 'They already have an account: the invitation is at the top of their dashboard and under My groups.'
      : 'They do not have an account yet. Once they sign up with this email address or cell number, '
        + 'the invitation will be at the top of their dashboard.';
    /* THE RULES GO OUT WITH THE INVITATION. A group's founding mandate is set
       by whoever starts it and approved by nobody; the only thing between
       that and a member's savings is that they were told the rules before
       agreeing to them. So the mandate is in the message, not only on the
       screen they reach later. */
    const fm    = require('./stokvelFoundingMandate');
    const terms = fm.disclosureLine(fm.disclosure(v), !!v.as_signatory);
    const reached = [];

    const { email, push } = services();
    if (email && v.email) {
      await Promise.resolve(email.sendStokvelInvite(v.email, {
        inviteeName: v.invitee_name, inviterName: who, stokvelName: group,
        expiresAt: v.expires_at, alreadyAUser: !!v.matched_investor_id,
        terms, asSignatory: !!v.as_signatory, inviteId: v.id,
      })).then(() => reached.push('email'))
        .catch(e => console.warn('[stokvelNotify] invite email failed:', e.message));
    }
    if (v.cell) {
      let sms = null;
      try { sms = require('./sms'); } catch (_) {}
      if (sms && sms.sendStokvelInvite) {
        /* Invitations store a cell as its LAST NINE DIGITS, the only form
           every South African way of writing a number agrees on. The SMS
           transport is generic and knows nothing about that convention —
           it turns a leading 0 into +27 and gives up on anything else — so
           nine bare digits would be dropped in silence, leaving the
           invitation recorded and the SMS never sent. Restored here, where
           the storage convention is known. */
        const dialable = invites.dialable(v.cell);
        await Promise.resolve(sms.sendStokvelInvite(dialable,
          { inviterName: who, stokvelName: group, terms, alreadyAUser: !!v.matched_investor_id, inviteId: v.id }))
          .then(() => reached.push('sms'))
          .catch(e => console.warn('[stokvelNotify] invite sms failed:', e.message));
      }
    }
    if (push && v.matched_investor_id) {
      await push.sendPushToInvestor(v.matched_investor_id, {
        title: group, body: `${line} Tap to see the group's rules and accept it.`,
        /* Not the group's hub: they are not a member yet and the hub would
           refuse them. My groups holds the invitation card, with the rules. */
        url: '/portal/?view=groups', tag: 'sv-stokvel-invite',
        icon: '/assets/logo.png', badge: '/assets/logo.png',
      }).then(() => reached.push('push'))
        .catch(e => console.warn('[stokvelNotify] invite push failed:', e.message));
    }
    return { reached, find };
  } catch (err) {
    console.error('[stokvelNotify] invited failed:', err.message);
    return { reached: [], error: err.message };
  }
}

/* ─── THE CODE THAT PROVES AN INVITATION REACHED YOU ───────────────────
   Sent to the contact ON THE INVITATION — never to the contact on the
   account that asked for it, which is the thing being proved. Every channel
   the invitation has. */
async function inviteCode({ inviteId, code, db } = {}) {
  const pool = db || defaultPool;
  const { rows: [v] } = await pool.query(
    `SELECT v.id, v.email, v.cell, a.name AS stokvel_name
       FROM stokvel_invites v JOIN sub_accounts a ON a.id = v.sub_account_id
      WHERE v.id = $1`, [inviteId]);
  if (!v) return { reached: [] };
  const group = v.stokvel_name || 'a group';
  const reached = [];
  const { email } = services();
  if (email && email.sendStokvelInviteCode && v.email) {
    await Promise.resolve(email.sendStokvelInviteCode(v.email, { code, stokvelName: group, minutes: invites.PROOF_MINUTES }))
      .then(() => reached.push('email'))
      .catch(e => console.warn('[stokvelNotify] invite code email failed:', e.message));
  }
  if (v.cell) {
    let sms = null;
    try { sms = require('./sms'); } catch (_) {}
    if (sms && sms.ENABLED && sms.sendStokvelInviteCode) {
      await Promise.resolve(sms.sendStokvelInviteCode(invites.dialable(v.cell), { code, stokvelName: group, minutes: invites.PROOF_MINUTES }))
        .then(() => reached.push('sms'))
        .catch(e => console.warn('[stokvelNotify] invite code sms failed:', e.message));
    }
  }
  return { reached };
}

/* ─── JOINED ───────────────────────────────────────────────────────
   They accepted. The person who invited them is told, because an invitation
   sent into silence is indistinguishable from one that went to the wrong
   address — and that distinction is the whole weakness of an addressed
   invitation. Nobody else is told: a roster that grows is on the roster. */
async function inviteAccepted({ groupId, investorId, invitedBy, db } = {}) {
  const pool = db || defaultPool;
  try {
    if (!invitedBy || invitedBy === investorId) return { notified: [] };
    const { rows: [row] } = await pool.query(
      `SELECT a.name AS stokvel_name, j.first_name AS joiner_name, j.last_name AS joiner_surname
         FROM sub_accounts a, investors j
        WHERE a.id = $1 AND j.id = $2`, [groupId, investorId]);
    if (!row) return { notified: [] };
    const inviter = await _person(pool, invitedBy);
    const name = [row.joiner_name, row.joiner_surname].filter(Boolean).join(' ') || 'Somebody you invited';
    const told = await _tell(inviter, {
      url: hubUrl(groupId, 'members'),
      title: row.stokvel_name,
      body:  `${name} accepted your invitation and is now a member.`,
      email: {
        subject: `${row.stokvel_name}: ${name} has joined`,
        heading: 'Your invitation was accepted',
        lead: `<strong>${name}</strong> accepted your invitation to <strong>${row.stokvel_name}</strong> `
            + 'and is now an active member.',
        rows: [['Group', row.stokvel_name], ['Joined', name]],
        note: 'They join as an ordinary member. Signing power is a change to the mandate \u2014 '
            + 'it is not something an invitation can grant, and it is not something one person '
            + 'can arrange alone. Talk to us if the group has elected a new signatory.',
      },
    });
    return { notified: [told].filter(Boolean) };
  } catch (err) {
    console.error('[stokvelNotify] inviteAccepted failed:', err.message);
    return { notified: [], error: err.message };
  }
}

/* ─── EXIT SETTLED ─────────────────────────────────────────────────
   Somebody has left and been paid. Told to them, because it is their money,
   and to the signatories, because they authorised it.

   The message says what was PAID and what is still OWED, separately. An exit
   can outrun the group's cash — the pot may be in an eighteen-month cattle
   pool — and "R600 paid, R3 600 to follow as investments mature" is the one
   thing the person leaving needs to know. A message that reported only the
   R600 would read as the whole settlement and start the argument this
   feature exists to end. */
async function exitSettled({ groupId, investorId, settlement, db } = {}) {
  const pool = db || defaultPool;
  try {
    const s = settlement || {};
    const { rows: [row] } = await pool.query(
      `SELECT a.name AS stokvel_name FROM sub_accounts a WHERE a.id = $1`, [groupId]);
    if (!row) return { notified: [] };
    const leaver = await _person(pool, investorId);
    const owed = Number(s.queued) || 0;
    const tail = owed > 0
      ? ` ${fmtR(owed)} is still owed to you and will be paid as the group's investments mature.`
      : '';

    const rows = [
      ['Group', row.stokvel_name],
      ['Your share', fmtR(s.gross)],
    ];
    if (Number(s.arrears) > 0) rows.push(['Less contributions owed', fmtR(s.arrears)]);
    rows.push(['Settled', fmtR(s.net)]);
    rows.push(['Paid to your wallet', fmtR(s.paid)]);
    if (owed > 0) rows.push(['Still owed to you', fmtR(owed)]);

    const told = [await _tell(leaver, {
      url: hubUrl(groupId, 'members'),
      title: row.stokvel_name,
      body:  `Your membership has ended. ${fmtR(s.paid)} is in your wallet.${tail}`,
      email: {
        subject: `${row.stokvel_name}: your exit has been settled`,
        heading: 'Your membership has ended',
        lead: `The signatories approved your exit from <strong>${row.stokvel_name}</strong> and it has been settled.`,
        rows,
        note: owed > 0
          ? 'The group holds part of its money in investments that have not matured. The balance '
            + 'owed to you is recorded against the group and paid automatically as cash becomes '
            + 'available — it is not forgotten, and it does not need chasing.'
          : 'Contributions you still owed were kept by the group, as its constitution provides.',
      },
    })];

    for (const sig of await _signatories(pool, groupId)) {
      if (sig.id === investorId) continue;
      told.push(await _tell(sig, {
        url: hubUrl(groupId, 'members'),
        title: row.stokvel_name,
        body:  `${(leaver && leaver.first_name) || 'A member'} has left. ${fmtR(s.paid)} paid out`
             + (owed > 0 ? `, ${fmtR(owed)} still owed to them.` : '.'),
      }));
    }
    return { notified: told.filter(Boolean) };
  } catch (err) {
    console.error('[stokvelNotify] exitSettled failed:', err.message);
    return { notified: [], error: err.message };
  }
}

/* ─── PAID OUT ─────────────────────────────────────────────────────
   The group has paid itself out. Every member is told what THEY received,
   not what the group distributed — a message saying "R84 000 was paid out"
   leaves fifteen people working out their own share from it, which is the
   arithmetic the platform exists to do for them.

   What was still owed is said separately where there is any. A member who
   reads "R2 400 paid" and later finds another R600 arriving has been told
   half of something. */
async function paidOut({ groupId, payout, db } = {}) {
  const pool = db || defaultPool;
  try {
    const p = payout || {};
    const { rows: [row] } = await pool.query(
      `SELECT name FROM sub_accounts WHERE id = $1`, [groupId]);
    if (!row) return { notified: [] };

    /* Everybody who was paid, in lanes rather than one at a time: this is
       the biggest fan-out a group has and the one most likely to be cut
       short by a restart. See _tellAll. */
    const lines = [];
    for (const line of (p.lines || [])) {
      const person = await _person(pool, line.investor_id);
      if (person) lines.push({ person, line });
    }
    const told = await _tellAll(lines.map(x => x.person), person => {
      const { line } = lines.find(x => x.person.id === person.id);
      const queued = Number(line.queued) || 0;
      const tail = queued > 0
        ? ` ${fmtR(queued)} is still owed to you and follows as the group\u2019s investments mature.`
        : '';
      const rows = [
        ['Group', row.name],
        ['Payout', p.label || '\u2014'],
        ['Your share', fmtR(line.gross)],
      ];
      if (Number(line.arrears) > 0) rows.push(['Less contributions owed', fmtR(line.arrears)]);
      rows.push(['Paid to your wallet', fmtR(line.paid)]);
      if (queued > 0) rows.push(['Still owed to you', fmtR(queued)]);

      return {
        url: hubUrl(groupId, 'payouts'),
        title: row.name,
        body: `${p.label || 'The payout'}: ${fmtR(line.paid)} is in your wallet.${tail}`,
        email: {
          subject: `${row.name}: your ${p.label || ''} payout`.trim(),
          heading: 'The group has paid out',
          lead: `<strong>${row.name}</strong> has paid out, and your share has been credited `
              + 'to your SV Capital wallet. You can withdraw it from there whenever you like, '
              + 'subject to the usual notice.',
          rows,
          note: queued > 0
            ? 'Part of the group\u2019s money is committed to an investment that has not matured. '
              + 'The balance owed to you is recorded against the group and paid automatically '
              + 'as cash becomes available \u2014 it does not need chasing.'
            : 'You are still a member and the group carries on; contributions continue as scheduled.',
        },
      };
    });
    return { notified: told.filter(Boolean) };
  } catch (err) {
    console.error('[stokvelNotify] paidOut failed:', err.message);
    return { notified: [], error: err.message };
  }
}

/* ─── FINED ────────────────────────────────────────────────────────
   Told straight away and with the reason on it. A fine a member finds out
   about when their arrears do not add up is the thing that ends stokvels;
   one they are told about, with what it is for, is their committee applying
   rules they agreed to. */
async function fined({ groupId, investorId, amount, note, db } = {}) {
  const pool = db || defaultPool;
  try {
    const { rows: [row] } = await pool.query(
      `SELECT name FROM sub_accounts WHERE id = $1`, [groupId]);
    if (!row) return { notified: [] };
    const person = await _person(pool, investorId);
    const told = await _tell(person, {
      url: hubUrl(groupId, 'contributions'),
      title: row.name,
      body: `A fine of ${fmtR(amount)} has been recorded against you: ${note || ''}`.trim(),
      email: {
        subject: `${row.name}: a fine of ${fmtR(amount)}`,
        heading: 'A fine has been recorded',
        lead: `Your group\u2019s committee has recorded a fine of <strong>${fmtR(amount)}</strong> `
            + 'against you, under the group\u2019s own rules.',
        rows: [['Group', row.name], ['Amount', fmtR(amount)], ['What it is for', note || '\u2014']],
        note: 'It is added to what you owe the group and settles like a contribution \u2014 '
            + 'oldest first when you pay in, or off your share if the group pays out or you '
            + 'leave. SV Capital does not set or enforce a group\u2019s penalties; if you think '
            + 'this is wrong, it is your committee to take it up with.',
      },
    });
    return { notified: [told].filter(Boolean) };
  } catch (err) {
    console.error('[stokvelNotify] fined failed:', err.message);
    return { notified: [], error: err.message };
  }
}

/* The facts of the request, as label/value pairs. Every message carries the
   same ones, so a reader comparing two emails is comparing like with like. */
function _rows(a, required, reference) {
  const isInv = String(a.kind || 'withdrawal') === 'investment';
  const out = [
    ['Stokvel', a.stokvel_name],
    [isInv ? 'Into' : 'To',
     isInv ? (a.pool_name || a.pool_id || '—')
           : (String(a.kind) === 'exit' ? (a.exit_name || 'a member') : (a.bank_name || '—'))],
    ['Amount', fmtR(a.amount)],
    ['Requested by', a.raised_by_name || '—'],
  ];
  if (isInv) {
    /* Said out loud, because it is the one number that differs from the one
       being approved: the fee is charged on top of what reaches the pool. */
    const spend = Math.round(Number(a.amount) * 1.01 * 100) / 100;
    out.push(['Leaves the wallet', `${fmtR(spend)} (including the 1% fee)`]);
  }
  if (required) out.push(['Approvals needed', String(required)]);
  if (reference) out.push(['Reference', reference]);
  return out;
}

/* ─── THE CONTRIBUTION CHANGED ────────────────────────────────────────
   Every member, except whoever set it, because it is what each of them now
   owes every month. Said with the month it starts and the reassurance that
   matters most: what they already owe has not changed. */
async function scheduleChanged({ groupId, actorId, schedule, previous, db } = {}) {
  const pool = db || defaultPool;
  try {
    /* ONE DEFINITION OF WHAT THE RULE SAYS. This built its own sentence —
       "a month, due on day N" — so the moment a group could collect weekly
       or fortnightly, the email telling every member about it said monthly.
       describe() is the same function the portal and the console print. */
    const SCHED = require('./stokvelSchedule');
    const { rows: [g] } = await pool.query(`SELECT name FROM sub_accounts WHERE id = $1`, [groupId]);
    const actor = await _person(pool, actorId);
    const { rows: members } = await pool.query(
      `SELECT i.id, i.email, i.first_name FROM stokvel_members m JOIN investors i ON i.id = m.investor_id
        WHERE m.sub_account_id = $1 AND m.status = 'active' AND m.investor_id <> $2`, [groupId, actorId]);
    const who = (actor && actor.first_name) || 'The committee';
    const from = SCHED.firstPeriodLabel(schedule);
    const now = SCHED.describe(schedule);
    const every = (SCHED.CADENCE[String(schedule.cadence || 'monthly')] || SCHED.CADENCE.monthly).every;
    const body = previous
      ? `${who} changed the contribution from ${fmtR(previous.amount)} to ${now}, from ${from}. What you already owe is unchanged.`
      : `${who} set the contribution: ${now}, from ${from}.`;
    /* The same message to every member, so it is built once and the lanes
       only differ in who receives it. */
    const told = await _tellAll(members, () => ({
        url: hubUrl(groupId, 'contributions'), title: (g && g.name) || 'Your group', body,
        email: {
          subject: `${(g && g.name) || 'Your group'}: the contribution is now ${fmtR(schedule.amount)} ${every}`,
          heading: previous ? 'The contribution has changed' : 'The contribution is set',
          lead: body,
          rows: [['Group', (g && g.name) || ''], ['Each member pays', `${fmtR(schedule.amount)} ${every}`],
                 ['Due', SCHED.duePhrase(schedule)], ['From', from], ['Set by', who]],
          note: 'Contributions raised before this keep the amount they were raised at. '
              + 'If you think this is wrong, raise it with your committee.',
        },
    }));
    return { notified: told.filter(Boolean) };
  } catch (err) {
    console.error('[stokvelNotify] scheduleChanged failed:', err.message);
    return { notified: [], error: err.message };
  }
}

/* ─── An office changed hands ──────────────────────────────────────
   Told to EVERY member, not only the person appointed. An office carries
   the power to invite members, to levy fines against them and to plan a
   payout of their money; the people whose money it is are the ones with
   a reason to know who holds it. A committee that changes without the
   members hearing is the thing that ends groups.

   The person appointed gets the same message as everybody else, with
   their own name in it, rather than a private one — so what they were
   told and what the group was told cannot differ. */
async function roleChanged({ groupId, actorId, investorId, role, previous, db } = {}) {
  const pool = db || defaultPool;
  try {
    const ROLES = require('./stokvelRoles');
    const { rows: [g] } = await pool.query('SELECT name FROM sub_accounts WHERE id = $1', [groupId]);
    const actor   = await _person(pool, actorId);
    const subject = await _person(pool, investorId);
    const group   = (g && g.name) || 'Your group';
    const who     = (actor && actor.first_name) || 'The chairperson';
    const name    = subject
      ? `${subject.first_name} ${subject.last_name || ''}`.trim()
      : 'A member';

    /* Taking an office back reads differently from giving one, and a
       member who is told "X is now a member" with no other words would
       not know anything had been taken away. */
    const given = String(role) !== 'member';
    const body  = given
      ? `${who} made ${name} ${ROLES.label(role)} of ${group}.`
      : `${who} stood ${name} down as ${ROLES.label(previous)}. They are still a member of ${group}.`;

    const { rows: members } = await pool.query(
      `SELECT i.id, i.email, i.first_name FROM stokvel_members m JOIN investors i ON i.id = m.investor_id
        WHERE m.sub_account_id = $1 AND m.status = 'active' AND m.investor_id <> $2`,
      [groupId, actorId]);

    const told = await _tellAll(members, () => ({
      url: hubUrl(groupId, 'members'), title: group, body,
      email: {
        subject: given ? `${group}: ${name} is now ${ROLES.label(role)}`
                       : `${group}: ${name} is no longer ${ROLES.label(previous)}`,
        heading: given ? 'Your committee has changed' : 'Your committee has changed',
        lead: body,
        rows: [['Group', group], ['Member', name],
               ['Office now', ROLES.label(role)], ['Before', ROLES.label(previous)],
               ['Changed by', who]],
        /* Said plainly, because this is the part a member is entitled to
           weigh: what the office lets the holder do. */
        note: given
          ? 'An office lets that member invite people, record fines and plan a payout. '
            + 'It does NOT let them sign for the group\u2019s money — who signs is the '
            + 'mandate, and it is unchanged. If you think this is wrong, raise it with '
            + 'your chairperson.'
          : 'They keep their share and everything they have paid in. Only the office has '
            + 'changed.',
      },
    }));
    return { notified: told.filter(Boolean) };
  } catch (err) {
    console.error('[stokvelNotify] roleChanged failed:', err.message);
    return { notified: [], error: err.message };
  }
}

/* ─── The chair, offered and handed over ───────────────────────────
   Three moments, and the group hears all three. A chairperson changing
   is the single biggest thing that can happen to a group's admin: the
   account moves with the office. A member who finds out by noticing the
   roster has changed has been told nothing. */

/* The offer. Told to the NOMINEE, because they are the one who has to
   answer it, and separately to the group, because the group is entitled
   to know the chair is being passed on before it happens. */
async function chairOffered({ groupId, actorId, investorId, db } = {}) {
  const pool = db || defaultPool;
  try {
    const { rows: [g] } = await pool.query('SELECT name FROM sub_accounts WHERE id = $1', [groupId]);
    const group   = (g && g.name) || 'Your group';
    const actor   = await _person(pool, actorId);
    const nominee = await _person(pool, investorId);
    const who     = (actor && actor.first_name) || 'The chairperson';
    const name    = nominee ? `${nominee.first_name} ${nominee.last_name || ''}`.trim() : 'a member';

    const toldNominee = nominee ? await _tell(nominee, {
      url: hubUrl(groupId, 'members'), title: group,
      body: `${who} has asked you to take the chair of ${group}. Nothing moves until you accept.`,
      email: {
        subject: `${group}: you have been asked to take the chair`,
        heading: 'You have been asked to take the chair',
        lead: `${who} has asked you to become the chairperson of ${group}.`,
        rows: [['Group', group], ['Asked by', who]],
        note: 'If you accept, the group\u2019s account moves to you along with the office, '
            + 'and you will be able to invite members, record fines and plan a payout. '
            + 'It does NOT let you take the group\u2019s money out on your own \u2014 that is the '
            + 'mandate, and it does not change. Nothing happens unless you accept.',
      },
    }) : null;

    const { rows: others } = await pool.query(
      `SELECT i.id, i.email, i.first_name FROM stokvel_members m JOIN investors i ON i.id = m.investor_id
        WHERE m.sub_account_id = $1 AND m.status = 'active'
          AND m.investor_id <> $2 AND m.investor_id <> $3`,
      [groupId, actorId, investorId]);
    const toldRest = await _tellAll(others, () => ({
      url: hubUrl(groupId, 'members'), title: group,
      body: `${who} has asked ${name} to take the chair of ${group}. It happens only if they accept.`,
      email: {
        subject: `${group}: the chair has been offered to ${name}`,
        heading: 'Your chairperson is handing over',
        lead: `${who} has asked ${name} to take the chair of ${group}.`,
        rows: [['Group', group], ['Offered to', name], ['By', who]],
        note: 'Nothing moves unless they accept. Who may sign for the group\u2019s money is '
            + 'unchanged either way.',
      },
    }));
    return { notified: [toldNominee, ...toldRest].filter(Boolean) };
  } catch (err) {
    console.error('[stokvelNotify] chairOffered failed:', err.message);
    return { notified: [], error: err.message };
  }
}

/* Turned down. Only the chairperson is told: a declined offer is between
   the two of them, and announcing it to the group would make a private
   no into a public one. */
async function chairDeclined({ groupId, investorId, db } = {}) {
  const pool = db || defaultPool;
  try {
    const { rows: [g] } = await pool.query(
      'SELECT name, parent_investor_id FROM sub_accounts WHERE id = $1', [groupId]);
    if (!g) return { notified: [] };
    const chair   = await _person(pool, g.parent_investor_id);
    const nominee = await _person(pool, investorId);
    if (!chair) return { notified: [] };
    const name = nominee ? `${nominee.first_name} ${nominee.last_name || ''}`.trim() : 'The member';
    const told = await _tell(chair, {
      url: hubUrl(groupId, 'members'), title: g.name || 'Your group',
      body: `${name} has turned down the chair of ${g.name || 'your group'}. You are still the chairperson.`,
      email: {
        subject: `${g.name || 'Your group'}: ${name} turned down the chair`,
        heading: 'That offer was declined',
        lead: `${name} has turned down the chair of ${g.name || 'your group'}.`,
        rows: [['Group', g.name || ''], ['Declined by', name]],
        note: 'Nothing has changed. You are still the chairperson, and you can ask somebody else.',
      },
    });
    return { notified: [told].filter(Boolean) };
  } catch (err) {
    console.error('[stokvelNotify] chairDeclined failed:', err.message);
    return { notified: [], error: err.message };
  }
}

/* Done. EVERY member, the outgoing chair included, because this is the
   moment the group's account changed hands. */
async function chairHandedOver({ groupId, fromId, toId, db } = {}) {
  const pool = db || defaultPool;
  try {
    const { rows: [g] } = await pool.query('SELECT name FROM sub_accounts WHERE id = $1', [groupId]);
    const group = (g && g.name) || 'Your group';
    const from  = await _person(pool, fromId);
    const to    = await _person(pool, toId);
    const outgoing = from ? `${from.first_name} ${from.last_name || ''}`.trim() : 'The previous chairperson';
    const incoming = to   ? `${to.first_name} ${to.last_name || ''}`.trim()     : 'A member';
    const body = `${incoming} is now the chairperson of ${group}. ${outgoing} stays in the group as a member.`;

    const { rows: members } = await pool.query(
      `SELECT i.id, i.email, i.first_name FROM stokvel_members m JOIN investors i ON i.id = m.investor_id
        WHERE m.sub_account_id = $1 AND m.status = 'active'`, [groupId]);
    const told = await _tellAll(members, () => ({
      url: hubUrl(groupId, 'members'), title: group, body,
      email: {
        subject: `${group}: ${incoming} is now the chairperson`,
        heading: 'Your group has a new chairperson',
        lead: body,
        rows: [['Group', group], ['New chairperson', incoming], ['Stood down', outgoing]],
        note: 'The group\u2019s account moved with the office, so the group now appears under '
            + `${incoming}. Everybody\u2019s share and everything paid in is unchanged, and who `
            + 'may sign for the group\u2019s money is unchanged \u2014 that is the mandate, and this '
            + 'did not touch it.',
      },
    }));
    return { notified: told.filter(Boolean) };
  } catch (err) {
    console.error('[stokvelNotify] chairHandedOver failed:', err.message);
    return { notified: [], error: err.message };
  }
}

module.exports = { approvalNeeded, decided, spent, invited, inviteAccepted, inviteCode, exitSettled, paidOut, fined, describe,
                   scheduleChanged, roleChanged, chairOffered, chairDeclined, chairHandedOver };
