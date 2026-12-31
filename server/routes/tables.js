/* ═══════════════════════════════════════════════════════
   Generic Table API — matches existing frontend API calls
   GET    /api/tables/:table
   GET    /api/tables/:table/:id
   POST   /api/tables/:table
   PUT    /api/tables/:table/:id
   PATCH  /api/tables/:table/:id
   DELETE /api/tables/:table/:id
   ═══════════════════════════════════════════════════════ */
'use strict';

const router = require('express').Router();
const pool   = require('../db/pool');
const { v4: uuidv4 } = require('uuid');
const { requireAuth } = require('../middleware/auth');
const emailService = require('../services/email');
const { KYC_TICKET_MATCH, KYC_TICKET_OPEN } = require('../services/kycTickets');
const smsService   = require('../services/sms');
const audit        = require('../services/audit');
const { validateStoredFile } = require('../services/uploadedFile');
const { staffRecipients, warnIfNotUsers } = require('../services/staffRecipients');
const { recordTransaction, actorFromRequest } = require('../services/ledger');
/* What a client may read and write here. Default-deny for the client role:
   see the file for the attack that made it necessary. */
const clientRules   = require('../services/clientWriteRules');
const signupGate    = require('../services/signupGate');
/* The role 'staff' is every employee, and it does not read client tables
   here. But a person can hold the Admin Console through their job title's
   row in the Director Panel's matrix while their token still says 'staff' —
   the token's role comes from the title's wording, the console from the
   matrix — and the console lists clients. Those people read; nobody else
   with that role does. Decided from the staff record, never the token. */
const _staffOnly = require('../middleware/staffOnly');
async function holdsConsole(user) {
  if (!user || user.role !== 'staff') return false;
  try { return await _staffOnly.hasApp(user, 'admin'); } catch (_) { return false; }
}

/* ─── Lazy-load push service (graceful if web-push not installed yet) ─── */
let _pushSvc = null;
function _getPush() {
  if (!_pushSvc) {
    try { _pushSvc = require('../services/pushService'); } catch (_) {}
  }
  return _pushSvc;
}

/* ─── Lazy-load SSE broadcast ─── */
let _sseBroadcast = null;
function _getBroadcast() {
  if (!_sseBroadcast) { try { _sseBroadcast = require('./events').broadcast; } catch (_) {} }
  return _sseBroadcast;
}

/* ─── Fire-and-forget push helper ─── */
async function _sendPush(investorId, payload) {
  const ps = _getPush();
  if (!ps || !investorId) return;
  try {
    await ps.sendPushToInvestor(investorId, payload);
    await ps.logNotification({
      type:           payload.tag || 'system',
      title:          payload.title,
      body:           payload.body,
      url:            payload.url,
      recipientCount: 1,
      sentBy:         'system',
    });
  } catch (e) {
    console.warn('[tables push hook] error:', e.message);
  }
}

/* ─── Input Validation ─── */
const NUMERIC_FIELDS = new Set(['amount','wallet_balance','total_invested','total_returns','annual_rate','max_capacity','current_invested','recurring_amount','xp_points']);
const STATUS_FIELDS  = { status: ['active','inactive','suspended','pending','pending_fica','fica_submitted','matured','paid_out','cancelled','rejected','failed','open','filling','closed','resolved','in_review','completed','waitlist','in_progress','waiting_investor','submitted','approved','expired','archived'], fica_status: ['pending','approved','rejected','not_started','submitted','in_progress'], bank_account_status: ['none','pending','approved','rejected'], maturity_instruction: ['payout_all','payout_return','payout_custom','reinvest','switch_product','custom_switch','switch_amount','pending'] };
const TABLE_STATUS_OVERRIDES = {
  pe_companies:    ['prospect','deal_flow','due_diligence','approved','portfolio','exited','declined'],
  pe_fees:         ['projected','invoiced','paid','overdue','waived'],
  pe_afs_requests: ['outstanding','requested','received','waived'],
  change_requests: ['pending','reviewing','approved','rejected','implemented'],
};

/* Normalise external fica_status values (e.g. from Firebase import / KYC provider) to internal ones */
const _FICA_NORM_MAP = { Approved:'approved', Verified:'approved', Declined:'rejected', Unverified:'not_started', Outstanding:'pending', Pending:'pending' };

function validateBody(table, body, isCreate) {
  const errors = [];
  for (const [key, val] of Object.entries(body)) {
    if (NUMERIC_FIELDS.has(key) && val !== null && val !== undefined) {
      const n = Number(val);
      if (isNaN(n)) errors.push(`${key} must be a number`);
      /* The rule said "allow negative for adjustments" and then rejected every
         negative amount, adjustments included. So a manual DEBIT adjustment —
         the console's own signed amount — came back 400 and had never once
         worked; the admin saw "Failed to apply adjustment" with no reason.
         An adjustment is the one type whose amount genuinely carries a sign.
         Every other type stores a positive magnitude and takes its direction
         from the type, which is what the withdrawal refund (wallet + amount),
         the investment deduct and the ledger display all assume. */
      if (key === 'amount' && n < 0 && isCreate && body.type !== 'adjustment')
        errors.push(`${key} cannot be negative for type '${body.type || 'transaction'}' — the type carries the direction`);
    }
    if (STATUS_FIELDS[key] && val !== null && val !== undefined) {
      const allowed = (key === 'status' && TABLE_STATUS_OVERRIDES[table]) ? TABLE_STATUS_OVERRIDES[table] : STATUS_FIELDS[key];
      if (!allowed.includes(val)) {
        errors.push(`${key} must be one of: ${allowed.join(', ')}`);
      }
    }
  }
  return errors;
}

/* ─── A STOKVEL'S OWN TABLES: READABLE BY STAFF, WRITABLE BY NOBODY ───
 *
 * These were listed in ADMIN_ONLY_TABLES — "requires admin to READ" — and
 * were never in ALLOWED_TABLES, so the guard protected a door that did not
 * exist and every read 404'd with "Unknown table". The console's entire
 * group screen is eight of these reads: staff clicked Open on a group and
 * got "Could not load: Unknown table: stokvel_members", and had done since
 * the screen shipped. Found by opening it.
 *
 * READ-ONLY IS THE WHOLE POINT OF PUTTING THEM HERE. This file argues at
 * length that the mandate must not be reachable through the generic
 * writer — "who may SIGN was never reachable here" — and that argument is
 * right. Listing them for reading and refusing every write keeps it:
 * stokvel_members.is_signatory, a quorum, a vote, an allocation are all
 * changed through services that hold the quorum, or not at all.
 *
 * So: visible to the person answering the phone, immovable from here. */
const READ_ONLY_TABLES = new Set([
  'stokvel_members', 'stokvel_withdrawal_requests', 'stokvel_request_approvals',
  'stokvel_invites', 'stokvel_allocations', 'stokvel_exit_debts',
  'stokvel_payouts', 'stokvel_payout_lines',
  'stokvel_contributions', 'stokvel_contribution_schedules',
  'stokvel_cash_receipts',
]);

/* ─── Whitelist of allowed tables and their primary key column ─── */
const ALLOWED_TABLES = {
  /* Read-only, admin-only, and listed one place so the two sets cannot
     drift into a table that is writable because somebody forgot. */
  stokvel_members:                 'id',
  stokvel_withdrawal_requests:     'id',
  stokvel_request_approvals:       'id',
  stokvel_invites:                 'id',
  stokvel_allocations:             'id',
  stokvel_exit_debts:              'id',
  stokvel_payouts:                 'id',
  stokvel_payout_lines:            'id',
  stokvel_contributions:           'id',
  stokvel_contribution_schedules:  'id',
  stokvel_cash_receipts:           'id',
  investors:             'id',
  investment_pools:      'id',
  investments:           'id',
  transactions:          'id',
  kyc_documents:         'id',
  maturity_instructions: 'id',
  support_tickets:       'id',
  sub_accounts:          'id',
  platform_settings:     'key',
  ifas:                  'id',
  fund_runs:             'id',
  return_schedules:      'id',
  audit_events:          'id',
  investor_allocations:  'id',
  fee_ledger:            'id',
  fund_notifications:    'id',
  cattle_costs:          'id',
  cattle_cycles:         'id',
  cattle_animals:        'id',
  employees:             'id',
  payslips:              'id',
  employee_onboarding:   'id',
  employee_courses:      'id',
  course_progress:       'id',
  activity_feed:         'id',
  kpi_scores:            'id',
  achievements:          'id',
  daily_checkins:        'id',
  leave_requests:        'id',
  okrs:                  'id',
  peer_feedback:         'id',
  pulse_surveys:         'id',
  pulse_responses:       'id',
  one_on_ones:           'id',
  learning_paths:        'id',
  eva_periods:           'id',
  personal_notes:        'id',
  course_modules:        'id',
  cattle_nav_settings:   'id',
  shortterm_loans:       'id',
  loan_documents:        'id',
  solar_projects:        'id',
  solar_investment_periods: 'id',
  solar_documents:       'id',
  fica_checks:           'id',   // read-only via generic API; writes via /api/fica/*
  quest_completions:     'id',   // read via generic API; writes via /api/quests/*
  users:                 'id',   // limited, no password_hash exposed
  investment_waitlist:      'id',
  international_waitlist:   'id',
  compliance_calendar:      'id',
  accepted_client_documents: 'id',
  products:                 'id',
  product_faqs:             'id',
  pe_companies:             'id',
  pe_deals:                 'id',
  pe_financials:            'id',
  pe_fees:                  'id',
  pe_updates:               'id',
  pe_reviews:               'id',
  pe_meeting_notes:         'id',
  pe_bee_verifications:     'id',
  pe_afs_requests:          'id',
  change_requests:          'id',
  /* Admin notes about an investor. The table has existed since the schema was
     written, but it was never added here, so validateTable 404'd every request
     the console made — 170 a week, all failing. The console caught that and
     wrote the note into investors.notes instead, a free-text column that also
     holds banking JSON; see the migration in server/db/setup.js. Admin-only
     for both read and write: there is no INVESTOR_COLS entry for this table,
     so without the ADMIN_ONLY_TABLES guard an investor would read every note
     staff have written about every client. */
  investor_notes:           'id',
  /* Public insight articles. Readable by anyone through the server-rendered
     /insights routes, which do not use this API at all; this entry exists so
     staff can write them from the admin console. */
  insights:                 'id',
};

/* ─── Tables whose primary key is a UUID carrying a database default ───
   The prefix generator in the POST handler produces ids like 'REC-1712…',
   which Postgres refuses for a uuid column. For these tables the column's own
   gen_random_uuid() default is the id generator: any client-supplied id that
   is not a UUID is dropped rather than passed through. The admin console sent
   'NOTE-<timestamp>' with every note; it did so against a 404 for so long that
   nobody found out it would also have failed on the type. */
const UUID_PK_TABLES = new Set(['investor_notes']);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/* ─── Tables that require admin/director role for READ ─── */
const ADMIN_ONLY_TABLES = new Set([
  'audit_events', 'fee_ledger', 'fund_notifications',
  'cattle_costs', 'cattle_cycles', 'cattle_animals',
  'return_schedules', 'investor_allocations',
  'fica_checks', 'accepted_client_documents',
  'compliance_calendar',
  'investor_notes',
  /* A stokvel's roster: who is in it, their role, and whether the
     constitution names them a signatory. An investor reads their own
     memberships and their own group's roster through /api/stokvels, which
     checks that they are IN the group. Through this generic reader there is
     no such check — a table with no INVESTOR_COLS entry is readable by every
     signed-in investor — so every stokvel's membership on the platform would
     be one request away. */
  'stokvel_members',
  /* The mandate and the votes cast against it. Same reason as the roster:
     unlisted means readable by every signed-in investor, and an approval
     record is the audit trail for money. Members read their own group's
     requests through /api/stokvels. */
  'stokvel_withdrawal_requests', 'stokvel_request_approvals',
  /* Invitations carry a contact for somebody who may not even be a user
     yet — an email address and a cell number, with a name beside them.
     Unlisted here, the generic reader would hand every signed-in investor a
     contact list of everybody any stokvel has ever asked to join. Members
     read their own group's invitations through /api/stokvels, which masks
     the contact. */
  'stokvel_invites',
  /* What each member's share is, and what the group owes somebody who has
     left. Money, per person, for everybody in the group — unlisted here the
     generic reader would hand every signed-in investor every stokvel's
     internal split. Members read their own group's through /api/stokvels. */
  'stokvel_allocations', 'stokvel_exit_debts',
  /* A group's distributions and what each member was paid in one. Members
     read their own through /api/stokvels; unlisted here the generic reader
     would hand every signed-in investor every stokvel's payout history. */
  'stokvel_payouts', 'stokvel_payout_lines',
  /* Who owes what. An arrears list is the most sensitive thing a stokvel
     holds about its members; it is theirs to see, not every investor's. */
  'stokvel_contributions', 'stokvel_contribution_schedules',
  /* Reads are staff-only so an unpublished draft is not visible to any
     signed-in investor who asks for the table. The public site never touches
     this API — /insights is server-rendered and queries the database directly,
     filtered on published = true. */
  'insights',
]);
// NOTE: `employees` is intentionally NOT admin-only — it is row-isolated via
// EMPLOYEE_OWNED_COLS so each staff member can read only their own record.
// `employee_courses` is a shared course catalog readable by all staff (writes
// remain admin-only via ADMIN_WRITE_TABLES).

/* ─── Tables that require admin/director role for WRITE (stricter than read) ─── */
const ADMIN_WRITE_TABLES = new Set([
  'fee_ledger', 'fund_notifications',
  'cattle_costs', 'cattle_cycles', 'cattle_animals',
  'return_schedules', 'investor_allocations',
  'employees', 'employee_courses',
  'payslips',
  'eva_periods', 'pulse_surveys', 'learning_paths',
  'products', 'product_faqs',
  'investment_pools', 'platform_settings', 'fund_runs', 'ifas',
  'fica_checks', 'compliance_calendar', 'accepted_client_documents',
  'investor_notes', 'insights',
]);

/* ─── Columns that must never be written via the generic API (any role) ─── */
/* Columns that are a credential, or stand directly behind one, and that NO
   role may write through this API — not an admin, not a director.

   The list was four names long, and `totp_secret` was not one of them. That
   mattered little while the authenticator was an optional second step; it
   matters completely now that the code IS the staff login. Anyone holding an
   admin session could PATCH a secret they knew onto another member of staff's
   row — the director's — and sign in as them, with every action after that
   recorded under the wrong name. The same went for the rest of these:

     totp_secret, totp_temp_secret   the authenticator itself
     totp_last_counter               wind it back and a spent code works again
     pin_set                         false it and the account falls back to a
                                     setup code; a comment in db/setup.js said
                                     this was blocked here, and it was not
     setup_code_*                    write a hash you know the code for
     sessions_valid_from             clear it and every revoked session is
                                     good again
     login_attempts,
     login_locked_until              unlock an account being guessed at

   Each of these has exactly one legitimate writer — a route that checks
   something first and leaves an audit row. They go through that route. */
const ALWAYS_PROTECTED_COLS = new Set([
  'pin_hash', 'password_hash', 'staff_pin', 'totp_enabled',
  'totp_secret', 'totp_temp_secret', 'totp_last_counter',
  /* When the key was set, and whether its owner has been written to about
     replacing it. A date on the first says "this key is safe" and stops the
     client being asked; clearing the second writes to them again. */
  'totp_set_at', 'totp_replace_emailed_at',
  'pin_set',
  'setup_code_hash', 'setup_code_expires', 'setup_code_source', 'setup_code_sent_at',
  'sessions_valid_from',
  'login_attempts', 'login_locked_until',
]);
/* ─── Columns that non-admin roles (investor, ifa, staff) cannot write ─── */
const INVESTOR_PROTECTED_COLS = new Set([
  'fica_status', 'kyc_status', 'wallet_balance', 'total_invested',

  /* Identity fields nothing legitimate writes through this endpoint. Both
     portals' Edit Profile sends first_name, last_name, phone, address,
     street_address, suburb, postal_code, province and risk_profile — and
     neither sends these two. An email change is a login change and an ID
     number is a KYC field; both belong behind review, not a self-service
     PATCH on a row the investor owns.

     first_name and last_name are deliberately NOT here. They are the fields
     the XSS came through, but blocking them would silently break Edit Profile:
     the PATCH would still succeed while dropping the names, which looks to the
     investor like it saved. They are handled by stripMarkup below instead —
     the markup goes, the feature stays. */
  'email', 'id_number',
]);

/* Free text a non-admin CAN legitimately write — address lines, occupation,
   notes — still reaches admin screens, so it is stripped of markup on the way
   in. Tags are removed rather than entity-encoded: encoding here would double
   up against escaping at render, and show &amp;lt; to the operator. */
const stripMarkup = v => (typeof v === 'string'
  ? v.replace(/<[^>]*>/g, '').replace(/[<>]/g, '')
  : v);
/* ─── Combined set used by legacy references ─── */
const PROTECTED_WRITE_COLS = new Set([...ALWAYS_PROTECTED_COLS, ...INVESTOR_PROTECTED_COLS]);

/* ─── Investor-owned tables: column that ties a row to an investor ─── */
const INVESTOR_COLS = {
  investors:             'id',
  investments:           'investor_id',
  transactions:          'investor_id',
  kyc_documents:         'investor_id',
  maturity_instructions: 'investor_id',
  support_tickets:       'investor_id',
  return_schedules:      'investor_id',
  investor_allocations:  'investor_id',
  investment_waitlist:   'investor_id',
  sub_accounts:          'parent_investor_id',
};

/* ─── Employee-owned tables: rows belong to a specific employee ─── */
/* Non-admin staff (with empId in JWT) are auto-filtered to their own rows. */
/* Admin/director roles see all rows. */
const EMPLOYEE_OWNED_COLS = {
  employees:           'id',          // staff may read/modify only their own record
  kpi_scores:          'employee_id',
  achievements:        'employee_id',
  leave_requests:      'employee_id',
  daily_checkins:      'employee_id',
  okrs:                'employee_id',
  pulse_responses:     'employee_id',
  one_on_ones:         'employee_id',
  personal_notes:      'employee_id',
  payslips:            'employee_id',
  activity_feed:       'employee_id',
  course_progress:     'employee_id',
  change_requests:     'employee_id',
  employee_onboarding: 'employee_id',
};

/* ─── Columns to strip from responses ─── */
const STRIP_COLS = {
  investors: ['totp_secret', 'totp_temp_secret'],
  users: ['password_hash', 'staff_pin', 'totp_secret', 'totp_temp_secret', 'email_confirm_hash'],
  /* totp_secret is as good as the password: anybody holding it can generate
     valid codes for that account forever, so it is stripped unconditionally,
     from the employee themselves as much as from an admin — nothing outside the
     server has any use for it. totp_enabled is deliberately NOT stripped; who
     has a second factor is exactly what the console needs to report.
     totp_last_counter goes too, having no use off the server. */
  /* Six digits: the hash is as good as the code to anybody with a loop. */
  stokvel_invites: ['proof_code_hash'],
  employees: ['pin_hash', 'id_number', 'login_attempts', 'login_locked_until',
              'totp_secret', 'totp_last_counter',
              /* The hash of a one-time setup code. Six digits is a small
                 enough space that the hash is as good as the code to anybody
                 who can run a loop. */
              'setup_code_hash'],
  /* Who moved the money is recorded on every transaction, and the reader
     here is SELECT *. A client asking for their own transactions would
     otherwise be handed the email address and the IP of the staff member
     who credited them — recording the actor must not become a way to
     publish our own people's details. actor_kind stays: a client is
     entitled to know whether a row was their own doing, ours, or an
     unattended job, and it names nobody. */
  /* Who reversed a transaction and why is staff's record of its own mistake.
     The client sees THAT a row was reversed (status, reversed_at) and no
     more: the reason is free text written for colleagues. */
  transactions: ['actor_id', 'actor_email', 'actor_role', 'actor_ip',
                 'reversed_by', 'reversal_reason'],
};
const STAFF_ONLY_COLS = new Set(['reversed_by', 'reversal_reason']);

const ADMIN_ROLES = new Set(['admin', 'director', 'fund_manager']);

/* A status that is not changed by typing over it. Returns the 409 body, or
   null. The reasons are beside the PATCH route, which asks first; PUT asks
   too, because a rule that one verb keeps and the other does not is not a
   rule. */
async function statusMoveRefusal(table, id, body) {
  if (!body || body.status === undefined) return null;
  if (table === 'transactions') {
    const { rows: [cur] } = await pool.query('SELECT status, type FROM transactions WHERE id = $1', [id]);
    if (cur && String(body.status) !== String(cur.status || '')) {
      const settled = cur.status === 'completed' && ['deposit', 'debit'].includes(cur.type);
      if (body.status === 'reversed' || cur.status === 'reversed' || settled) {
        return {
          code: 'use_reversal',
          error: 'This transaction has already moved a wallet, so its status is changed by '
               + 'reversing it — Transactions → the status on its row — which moves the '
               + 'money back in the same step.' };
      }
    }
  }
  if (table === 'investors') {
    const { rows: [cur] } = await pool.query('SELECT status FROM investors WHERE id = $1', [id]);
    if (cur && String(body.status) !== String(cur.status || '')) {
      if (body.status === 'suspended' || cur.status === 'suspended') {
        return {
          code: 'use_suspend',
          error: 'A client is suspended or reinstated from their record — Clients → open the client → '
               + 'Activity tab → Account Access — which switches the login and every open session with it.' };
      }
      if (cur.status === 'unconfirmed') {
        return {
          code: 'signup_unconfirmed',
          error: 'This sign-up has not confirmed its email address yet. It becomes a client when the link '
               + 'sent to it is opened, or when a password reset is completed.' };
      }
    }
  }
  return null;
}

/* A pool's close date is a DAY, and it is sent as one.

   REPORTED, at seven in the evening on a closing day: "No open pools are
   showing for Cattle." The pool was open, and the server would have taken the
   money. The marketplace had been hiding it since two that morning.

   end_date is a DATE column. The driver hands it over as a Date at midnight,
   and JSON turns that into "2026-12-31T00:00:00.000Z" — the first instant of
   the closing day in UTC, which is 02:00 in South Africa. The portal's rule
   is that a pool is open THROUGH its close date, but it applied that rule
   only to a bare "2026-12-31"; handed a timestamp it compared the instant, so
   every pool came off the marketplace 22 hours before it closed. On its last
   day, which is the day people invest.

   So the day goes out as a day. Read with the local getters, because the
   driver built the Date at local midnight: toISOString() on a server east of
   Greenwich would name the day before. Everything that passes the value to
   new Date() gets the same instant it always did. Fixed here as well as in
   the portal because the apps already installed carry the old test, and this
   is the only half of the fix that reaches them. */
function poolCloseDay(rows) {
  for (const r of rows) {
    const d = r && r.end_date;
    if (d instanceof Date && !isNaN(d.getTime())) {
      r.end_date = d.getFullYear() + '-' +
        String(d.getMonth() + 1).padStart(2, '0') + '-' +
        String(d.getDate()).padStart(2, '0');
    }
  }
  return rows;
}

function stripSensitive(table, rows, ownEmpId, userRole) {
  const cols = STRIP_COLS[table];
  if (!cols) return rows;
  return rows.map(row => {
    const clean = { ...row };
    cols.forEach(c => {
      // pin_hash is always stripped — never exposed.
      if (c === 'pin_hash') { delete clean[c]; return; }
      // The actor on a transaction: staff see it, nobody else does.
      if ((c.startsWith('actor_') || STAFF_ONLY_COLS.has(c)) && ADMIN_ROLES.has(userRole)) return;
      // id_number: visible to the employee themselves and to admin/director roles.
      if (c === 'id_number' && table === 'employees') {
        if ((ownEmpId && row.id === ownEmpId) || ADMIN_ROLES.has(userRole)) return;
      }
      delete clean[c];
    });
    return clean;
  });
}

/* ─── Validate table name ─── */
function validateTable(req, res, next) {
  const table = req.params.table;
  if (!ALLOWED_TABLES[table])
    return res.status(404).json({ error: `Unknown table: ${table}` });
  /* A STOKVEL'S TABLES ARE READ-ONLY HERE, always, whatever the role — see
     READ_ONLY_TABLES. The mandate, who signs, what each member has put in
     and what the group owes somebody who left are changed by the services
     that hold the quorum, or not at all. Refused by name rather than
     silently ignored: a column quietly dropped from an update returns 200
     and tells staff their change was saved. */
  if (req.method !== 'GET' && READ_ONLY_TABLES.has(table)) {
    return res.status(403).json({
      error: `${table} cannot be changed here. A stokvel's roster, mandate and ledger `
           + 'are changed through the group\'s own screens, where the signatories\' '
           + 'approval is held.' });
  }
  req.tableKey = ALLOWED_TABLES[table];
  next();
}

/* ─── GET /api/tables/leave-calendar ───────────────────────────────
   Shared team leave calendar: any authenticated staff member can see
   EVERYONE's APPROVED leave (with names/colours) so the calendar is
   visible to the whole team. Must be declared before the generic
   /:table route so it isn't treated as a table name. */
router.get('/leave-calendar', requireAuth, async (req, res) => {
  if (!req.user.empId && !['admin', 'director', 'fund_manager'].includes(req.user.role)) {
    return res.status(403).json({ error: 'Staff only.' });
  }
  try {
    const { rows } = await pool.query(
      `SELECT lr.id, lr.employee_id, lr.leave_type,
              TO_CHAR(lr.start_date, 'YYYY-MM-DD') AS start_date,
              TO_CHAR(lr.end_date,   'YYYY-MM-DD') AS end_date,
              lr.days_requested, lr.status, lr.reason,
              e.first_name, e.last_name, e.avatar_color, e.avatar_initials
       FROM leave_requests lr
       JOIN employees e ON e.id = lr.employee_id
       WHERE lr.status = 'approved'
         AND lr.end_date >= (NOW() - INTERVAL '60 days')
       ORDER BY lr.start_date`
    );
    res.json({ data: rows, total: rows.length });
  } catch (err) {
    console.error('[leave-calendar] error:', err.message);
    res.status(500).json({ error: 'Could not load leave calendar.' });
  }
});

/* ─── GET /api/tables/:table ─── */
router.get('/:table', requireAuth, validateTable, async (req, res) => {
  try {
    const table = req.params.table;

    let { page = 1, limit = 100, search, sort, order = 'asc', date_from, date_to, ...filters } = req.query;
    page  = Math.max(1, parseInt(page));
    limit = Math.max(1, parseInt(limit));
    const offset = (page - 1) * limit;

    const conditions = [];
    const params     = [];

    // ─── Role-based access control ───
    const isAdminOrDirector = ['admin', 'director', 'fund_manager'].includes(req.user.role);
    limit = Math.min(isAdminOrDirector ? 10000 : 500, limit);

    /* A client reads their own rows and the product catalogue. Every other
       table was readable by any signed-in client unless somebody had thought
       to list it — which is how one of them read the users table. */
    if (!clientRules.mayRead(req.user, table) && !(await holdsConsole(req.user))) {
      return res.status(403).json({ error: 'Forbidden.' });
    }

    // employee tables: admins get all; staff with empId are filtered to their own rows
    const isLeadOrExec = ['lead', 'executive'].includes(req.user.level);
    if (!isAdminOrDirector) {
      if (ADMIN_ONLY_TABLES.has(table)) {
        return res.status(403).json({ error: 'Forbidden.' });
      }
      // Employee-owned tables require a staff identity (empId) and are isolated
      // to that employee's own rows. Non-staff (e.g. investors) get nothing.
      // Exception: leads and executives may read change_requests without ownership filter.
      if (EMPLOYEE_OWNED_COLS[table] || table === 'peer_feedback') {
        if (!req.user.empId) {
          return res.status(403).json({ error: 'Forbidden.' });
        }
        if (EMPLOYEE_OWNED_COLS[table] && !(table === 'change_requests' && isLeadOrExec)) {
          params.push(req.user.empId);
          conditions.push(`${EMPLOYEE_OWNED_COLS[table]} = $${params.length}`);
        }
        // peer_feedback: staff can only see rows they sent or received
        if (table === 'peer_feedback') {
          params.push(req.user.empId);
          params.push(req.user.empId);
          conditions.push(`(from_employee_id = $${params.length - 1} OR to_employee_id = $${params.length})`);
        }
      }
    }

    // ─── Role-based data isolation ───
    // Investors only see their own data
    if (req.user.role === 'investor') {
      let investorId = req.user.investorId;
      // JWT may lack investorId for older sessions — look it up from users table
      if (!investorId && req.user.id) {
        const uRow = await pool.query('SELECT investor_id FROM users WHERE id = $1', [req.user.id]);
        investorId = uRow.rows[0]?.investor_id || null;
      }
      // Verify the ID actually exists — stale/demo values like 'INV-001' look non-null
      // but point to no real investor, causing WHERE 1=0 on every scoped query.
      if (investorId) {
        const vRow = await pool.query('SELECT id FROM investors WHERE id = $1 LIMIT 1', [investorId]);
        if (!vRow.rows[0]) investorId = null; // invalid — fall through to email match
      }
      // Last resort: match investor by email (case-insensitive) and auto-repair the broken users.investor_id link
      if (!investorId && req.user.email) {
        const eRow = await pool.query('SELECT id FROM investors WHERE LOWER(email) = LOWER($1) LIMIT 1', [req.user.email]);
        investorId = eRow.rows[0]?.id || null;
        if (investorId && req.user.id) {
          pool.query('UPDATE users SET investor_id=$1 WHERE id=$2', [investorId, req.user.id]).catch(() => {});
        }
      }
      if (INVESTOR_COLS[table]) {
        if (investorId) {
          params.push(investorId);
          conditions.push(`${INVESTOR_COLS[table]} = $${params.length}`);
        } else {
          conditions.push('1=0'); // no investor linked — return nothing
        }
      }

      /* A cancelled investment is an administrative record, not a holding. It
         was showing on the client's own dashboard as a card. Excluded here
         rather than filtered in the UI so it never reaches the browser at all
         and no surface can reintroduce it by forgetting the filter.
         Staff roles are unaffected — admin still sees every record. */
      if (table === 'investments') {
        conditions.push(`COALESCE(status, '') <> 'cancelled'`);
      }
    }

    /* An adviser sees their own clients' rows — in EVERY client table they
       may read, the investors table first among them. That one was not
       scoped at all: the console filtered it in the browser. And the whole
       block was skipped for an adviser token with no adviser record, which
       then read everything. Which tables an adviser may read at all is
       mayRead above. */
    if (req.user.role === 'ifa') {
      if (table === 'ifas') {
        params.push(String(req.user.ifaId || ''));
        conditions.push(`id = $${params.length}`);
      } else if (INVESTOR_COLS[table]) {
        const clients = await clientRules.adviserClients(pool, req.user);
        if (clients.length > 0) {
          params.push(clients);
          conditions.push(`${INVESTOR_COLS[table]} = ANY($${params.length})`);
        } else {
          conditions.push('1=0'); // no adviser record, or no clients — nothing
        }
      }
    }

    /* A SIGN-UP NOBODY HAS CONFIRMED IS NOT A CLIENT YET. Its record is
       'unconfirmed' until the link sent to its address is opened, and it is
       left out of the client list — and its documents and tickets out of
       theirs — so that nobody reviews FICA for, or writes to, an address
       that may be nobody's. Asking for status=unconfirmed lists them; the
       console's "Unconfirmed sign-ups" does. See services/signupGate. */
    if (table === 'investors' && String(filters.status || '') !== 'unconfirmed') {
      conditions.push(`COALESCE(status, '') <> 'unconfirmed'`);
    }
    if ((table === 'kyc_documents' || table === 'support_tickets') && req.user.role !== 'investor') {
      conditions.push(signupGate.notUnconfirmedSQL(table));
    }

    // Date range filter (used by audit log and other date-ranged tables)
    if (date_from) {
      params.push(date_from);
      conditions.push(`created_at >= $${params.length}::date`);
    }
    if (date_to) {
      params.push(date_to);
      conditions.push(`created_at < ($${params.length}::date + INTERVAL '1 day')`);
    }

    // Filter by remaining query params (simple equality)
    for (const [key, val] of Object.entries(filters)) {
      // Skip internal params
      if (['page','limit','search','sort','order','date_from','date_to'].includes(key)) continue;
      // Validate column names (alphanumeric + underscore only)
      if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(key)) continue;
      params.push(val);
      conditions.push(`${key} = $${params.length}`);
    }

    // Search (across text columns)
    // For platform_settings search key/value
    if (search) {
      params.push(`%${search}%`);
      if (table === 'platform_settings') {
        conditions.push(`(key ILIKE $${params.length} OR value ILIKE $${params.length} OR description ILIKE $${params.length})`);
      } else if (table === 'investors') {
        conditions.push(`(first_name ILIKE $${params.length} OR last_name ILIKE $${params.length} OR email ILIKE $${params.length} OR id ILIKE $${params.length} OR phone ILIKE $${params.length})`);
      } else if (table === 'users') {
        conditions.push(`(email ILIKE $${params.length} OR first_name ILIKE $${params.length} OR last_name ILIKE $${params.length})`);
      } else if (table === 'ifas') {
        conditions.push(`(first_name ILIKE $${params.length} OR last_name ILIKE $${params.length} OR email ILIKE $${params.length} OR company_name ILIKE $${params.length} OR license_number ILIKE $${params.length})`);
      } else if (table === 'audit_events') {
        conditions.push(`(event_type ILIKE $${params.length} OR user_email ILIKE $${params.length} OR description ILIKE $${params.length} OR entity_type ILIKE $${params.length} OR ip_address ILIKE $${params.length})`);
      } else if (table === 'cattle_animals') {
        conditions.push(`(tag_number ILIKE $${params.length} OR batch_name ILIKE $${params.length} OR batch_no::text ILIKE $${params.length} OR breed ILIKE $${params.length})`);
      } else if (table === 'cattle_cycles') {
        conditions.push(`(batch_name ILIKE $${params.length} OR company ILIKE $${params.length} OR inv_no::text ILIKE $${params.length})`);
      } else if (table === 'transactions') {
        /* A transaction is looked up by its reference — that is the number on
           the statement, the EFT and the client's email. Searching id alone
           found a fee raised at investment time (its id and reference are both
           FEE-<investment id>) but nothing raised anywhere else: a manual
           credit's fee reference is FEE-<random> against an unrelated id, so
           the reference on the paperwork matched no row. */
        conditions.push(`(reference ILIKE $${params.length} OR description ILIKE $${params.length} OR id::text ILIKE $${params.length} OR investor_id ILIKE $${params.length})`);
      } else if (table === 'investments') {
        conditions.push(`(id::text ILIKE $${params.length} OR pool_name ILIKE $${params.length} OR investor_id ILIKE $${params.length} OR product_type ILIKE $${params.length})`);
      } else {
        conditions.push(`id::text ILIKE $${params.length}`);
      }
    }

    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

    // Sort — use the original date column for tables that have one
    const defaultSort = {
      investors:                 'date_joined',
      transactions:              'COALESCE(transaction_date, created_at)',
      investments:               'COALESCE(start_date, created_at)',
      cattle_animals:            'tag_number',
      cattle_cycles:             'batch_name',
      pe_meeting_notes:          'meeting_date',
      pe_bee_verifications:      'verification_year',
      pe_afs_requests:           'financial_year',
      accepted_client_documents: 'accepted_at',
      /* Neither of these has a created_at, and the fallback below named one
         regardless: every unsorted read of them was a 500 ("column
         created_at does not exist"), which is why the console's Platform
         Settings panel sat on "Loading..." for months. Settings read A-Z by
         key, the way a person looks one up. check-table-default-sort.cjs
         holds every listed table to a sort column it actually has. */
      platform_settings:         'key',
      quest_completions:         'completed_at',
      /* A vote is stamped decided_at, not created_at — one signatory, one
         vote, and the row IS the decision. Listing the table for reading
         without this line would have made every unsorted read of it a 500,
         the same way platform_settings sat on "Loading..." above.
         check-table-default-sort.cjs caught it the moment the table joined
         the allowlist, which is what that check is for. */
      stokvel_request_approvals: 'decided_at',
    };
    const ASC_BY_DEFAULT = ['cattle_animals', 'cattle_cycles', 'platform_settings'];
    const defaultDir = ASC_BY_DEFAULT.includes(table) ? 'ASC' : 'DESC';
    let orderClause = `ORDER BY ${defaultSort[table] || 'created_at'} ${defaultDir} NULLS LAST`;
    if (sort && /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(sort)) {
      const dir = order.toUpperCase() === 'ASC' ? 'ASC' : 'DESC';
      orderClause = `ORDER BY ${sort} ${dir} NULLS LAST`;
    }

    params.push(limit, offset);

    /* ── Special query for investment_pools: enrich with live aggregates ── */
    let query, countQuery;
    if (table === 'investment_pools') {
      const whereClause = where ? where.replace(/\b(status|id|name|product_type|created_at)\b/g, 'ip.$1') : '';
      query = `
        SELECT
          ip.*,
          COALESCE(agg.live_investor_count,  name_agg.live_investor_count,  0) AS live_investor_count,
          COALESCE(agg.live_raised,          name_agg.live_raised,          0) AS live_raised,
          COALESCE(agg.live_active_amount,   name_agg.live_active_amount,   0) AS live_active_amount,
          COALESCE(agg.live_investment_count,name_agg.live_investment_count, 0) AS live_investment_count
        FROM investment_pools ip
        LEFT JOIN (
          SELECT
            pool_id,
            COUNT(DISTINCT CASE WHEN COALESCE(status, '') <> 'cancelled' AND sub_account_id IS NOT NULL THEN 'sa:' || sub_account_id
                                WHEN COALESCE(status, '') <> 'cancelled' THEN 'inv:' || investor_id END) AS live_investor_count,
            SUM(CASE WHEN status IN ('active','matured','paid_out') THEN amount ELSE 0 END) AS live_raised,
            SUM(CASE WHEN status = 'active'  THEN amount ELSE 0 END)            AS live_active_amount,
            COUNT(CASE WHEN COALESCE(status, '') <> 'cancelled' THEN 1 END)     AS live_investment_count
          FROM investments
          WHERE pool_id IS NOT NULL
          GROUP BY pool_id
        ) agg ON agg.pool_id = ip.id
        LEFT JOIN (
          SELECT
            pool_name,
            COUNT(DISTINCT CASE WHEN COALESCE(status, '') <> 'cancelled' AND sub_account_id IS NOT NULL THEN 'sa:' || sub_account_id
                                WHEN COALESCE(status, '') <> 'cancelled' THEN 'inv:' || investor_id END) AS live_investor_count,
            SUM(CASE WHEN status IN ('active','matured','paid_out') THEN amount ELSE 0 END) AS live_raised,
            SUM(CASE WHEN status = 'active'  THEN amount ELSE 0 END)            AS live_active_amount,
            COUNT(CASE WHEN COALESCE(status, '') <> 'cancelled' THEN 1 END)     AS live_investment_count
          FROM investments
          WHERE pool_name IS NOT NULL
          GROUP BY pool_name
        ) name_agg ON name_agg.pool_name = ip.name AND agg.pool_id IS NULL
        ${whereClause}
        ${orderClause.replace(/\b(status|id|name|product_type|created_at)\b/g, 'ip.$1')}
        LIMIT $${params.length - 1} OFFSET $${params.length}
      `;
      countQuery = `SELECT COUNT(*) FROM investment_pools ip ${whereClause}`;
    } else if (table === 'investments') {
      // Always resolve product_type from the linked pool so migrated investments
      // display the correct product label regardless of what was stored on the row.
      const invWhere   = where   ? where.replace(/\b(id|investor_id|pool_id|status|product_type|created_at|start_date|end_date|amount)\b/g, 'i.$1') : '';
      const invOrder   = orderClause.replace(/\b(id|investor_id|pool_id|status|product_type|created_at|start_date|end_date|amount)\b/g, 'i.$1');
      query = `
        SELECT i.*,
               COALESCE(ip.product_type, i.product_type) AS product_type,
               ip.actual_rate AS pool_actual_rate
        FROM investments i
        LEFT JOIN investment_pools ip ON ip.id = i.pool_id
        ${invWhere}
        ${invOrder}
        LIMIT $${params.length - 1} OFFSET $${params.length}
      `;
      countQuery = `SELECT COUNT(*) FROM investments i LEFT JOIN investment_pools ip ON ip.id = i.pool_id ${invWhere}`;
    } else if (table === 'kyc_documents') {
      // Exclude file_data (base64 blobs) from list queries — fetching thousands of
      // documents with embedded file contents times out. File data is only fetched
      // by specific routes (bankVerify, portal) that select it explicitly.
      query = `
        SELECT id, investor_id, doc_type, status, file_url, file_name, notes,
               reviewed_by, reviewed_at, submitted_at, created_at, updated_at,
               sub_account_id, investor_name, reviewed_date, expiry_date, doc_subtype,
               -- Whether a file is stored, without shipping the blob. The list
               -- omits file_data by design, and the console read that absence as
               -- "no file" — so every document held this way told staff the
               -- investor must re-upload, and hid the review buttons entirely.
               (file_data IS NOT NULL AND file_data <> '') AS has_file_data
        FROM kyc_documents
        ${where}
        ${orderClause}
        LIMIT $${params.length - 1} OFFSET $${params.length}
      `;
      countQuery = `SELECT COUNT(*) FROM kyc_documents ${where}`;
    } else {
      query = `
        SELECT * FROM ${table}
        ${where}
        ${orderClause}
        LIMIT $${params.length - 1} OFFSET $${params.length}
      `;
      countQuery = `SELECT COUNT(*) FROM ${table} ${where}`;
    }

    const countParams = params.slice(0, -2);

    const [dataResult, countResult] = await Promise.all([
      pool.query(query, params),
      pool.query(countQuery, countParams),
    ]);

    const rows  = stripSensitive(table, dataResult.rows, req.user?.empId, req.user?.role);
    const total = parseInt(countResult.rows[0].count);
    if (table === 'investment_pools') poolCloseDay(rows);

    // Normalise legacy return-transaction wording: "Monthly interest" → "Return Earned"
    // (covers existing rows for all platforms; the interest cron already writes the new wording).
    if (table === 'transactions') {
      for (const r of rows) {
        if (r && typeof r.description === 'string' && r.description.indexOf('Monthly interest') !== -1) {
          r.description = r.description.replace(/Monthly interest/g, 'Return Earned');
        }
        // Strip admin-only notes from non-admin/director users
        if (r && !isAdminOrDirector) {
          r.notes = undefined;
        }
      }
    }

    res.json({ data: rows, total, page, limit, pages: Math.ceil(total / limit) });
  } catch (err) {
    console.error('[tables]', err);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

/* ─── GET /api/tables/investors/next-account ─── */
router.get('/investors/next-account', requireAuth, async (req, res) => {
  try {
    if (!['admin','director','fund_manager'].includes(req.user.role))
      return res.status(403).json({ error: 'Forbidden.' });
    const { rows } = await pool.query(`
      SELECT COALESCE(
        MAX(CAST(REGEXP_REPLACE(id, '^[A-Za-z]+-', '') AS BIGINT)),
        100000
      ) + 1 AS next_num
      FROM investors
      WHERE id ~ '^[A-Za-z]+-[0-9]+$'
    `);
    res.json({ account_number: `SV-${rows[0].next_num}` });
  } catch (err) {
    console.error('[tables]', err);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

/* ─── GET /api/tables/investors/:id/activity ─── */
/* Returns login/session/device activity for an investor (admin only) */
router.get('/investors/:id/activity', requireAuth, async (req, res) => {
  try {
    if (!['admin','director','fund_manager'].includes(req.user.role))
      return res.status(403).json({ error: 'Forbidden.' });

    const investorId = req.params.id;

    const [userRes, pushRes, sessionRes, invRes] = await Promise.all([
      pool.query(`
        SELECT id, email, role, created_at, last_login, totp_enabled, is_active
        FROM users WHERE investor_id = $1 LIMIT 1
      `, [investorId]).catch(() => ({ rows: [] })),

      pool.query(`
        SELECT platform,
               COALESCE(app_version, NULL) AS app_version,
               COALESCE(device_name, NULL) AS device_name,
               created_at, updated_at
        FROM push_tokens WHERE investor_id = $1
        ORDER BY updated_at DESC
      `, [investorId]).catch(() =>
        pool.query(`SELECT platform, created_at, updated_at FROM push_tokens WHERE investor_id = $1 ORDER BY updated_at DESC`, [investorId]).catch(() => ({ rows: [] }))
      ),

      pool.query(`
        SELECT s.ip_address, s.user_agent, s.created_at, s.last_used_at, s.expires_at
        FROM sessions s
        JOIN users u ON u.id = s.user_id
        WHERE u.investor_id = $1
          AND s.expires_at > NOW()
        ORDER BY s.last_used_at DESC
        LIMIT 10
      `, [investorId]).catch(() => ({ rows: [] })),

      pool.query(`
        SELECT last_login_at FROM investors WHERE id = $1 LIMIT 1
      `, [investorId]).catch(() => ({ rows: [] })),
    ]);

    // Merge investor.last_login_at as fallback when users.last_login is null
    const userRow = userRes.rows[0] || null;
    const invLastLogin = invRes.rows[0]?.last_login_at || null;
    if (userRow && !userRow.last_login && invLastLogin) {
      userRow.last_login = invLastLogin;
    }

    res.json({
      user:     userRow,
      devices:  pushRes.rows,
      sessions: sessionRes.rows,
    });
  } catch (err) {
    console.error('[tables] investor activity', err);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

/* ─── POST /api/tables/investment_pools/:id/merge ─── */
/* Moves all investments from source pool into target pool, then deletes source */
router.post('/investment_pools/:id/merge', requireAuth, async (req, res) => {
  try {
    if (!['admin','director'].includes(req.user.role))
      return res.status(403).json({ error: 'Forbidden.' });

    const sourceId = req.params.id;
    const { target_pool_id } = req.body || {};
    if (!target_pool_id)    return res.status(400).json({ error: 'target_pool_id required' });
    if (target_pool_id === sourceId) return res.status(400).json({ error: 'Cannot merge a pool into itself' });

    /* The target has to exist. Moving investments onto a pool id that is not
       there leaves them pointing at nothing, and the source is deleted a line
       later, so there would be no way back. */
    const { rows: [tgt] } = await pool.query(
      'SELECT id, name, product_type FROM investment_pools WHERE id = $1', [target_pool_id]);
    if (!tgt) return res.status(400).json({ error: 'That target pool does not exist.' });
    const { rows: [src] } = await pool.query(
      'SELECT id, name, product_type FROM investment_pools WHERE id = $1', [sourceId]);
    if (!src) return res.status(404).json({ error: 'That pool does not exist.' });

    const { rowCount: merged } = await pool.query(
      `UPDATE investments SET pool_id = $1 WHERE pool_id = $2`,
      [target_pool_id, sourceId]
    );

    /* The investments were carried across and the factsheets were not — they
       went with the source pool when it was deleted, because the key used to
       cascade. A merge is a tidy-up of duplicate pool ROWS; it is not a
       decision to destroy the documents investors were shown. They move with
       everything else. */
    const { rowCount: sheets } = await pool.query(
      `UPDATE product_factsheets
          SET pool_id = $1, pool_name = $2,
              product_type = COALESCE(product_type, $3)
        WHERE pool_id = $4`,
      [target_pool_id, tgt.name || null, tgt.product_type || null, sourceId]);

    await pool.query(`DELETE FROM investment_pools WHERE id = $1`, [sourceId]);

    /* Neither the merge nor the deletion was recorded anywhere, so a pool
       vanishing left nothing to work back from. */
    audit.log({
      action:      'pool.merge',
      actorId:     req.user.empId || req.user.id || null,
      actorEmail:  req.user.email || null,
      actorRole:   req.user.role || null,
      entityType:  'investment_pools',
      entityId:    sourceId,
      description: `Merged "${src.name || sourceId}" into "${tgt.name || target_pool_id}": ` +
                   `${merged} investment(s) and ${sheets} factsheet(s) moved, source pool deleted`,
      ip:          req.ip || null,
    }).catch(() => {});

    res.json({ merged, factsheets_moved: sheets, deleted: sourceId });
  } catch (err) {
    console.error('[merge pool]', err);
    res.status(500).json({ error: err.message });
  }
});

/* ─── GET /api/tables/investment_pools/:id/all-investments ─── */
/* Returns all investments for a pool matched by pool_id OR legacy pool_name */
router.get('/investment_pools/:id/all-investments', requireAuth, async (req, res) => {
  try {
    if (!['admin','director','fund_manager'].includes(req.user.role))
      return res.status(403).json({ error: 'Forbidden.' });

    const poolId = req.params.id;
    const { rows } = await pool.query(`
      SELECT
        i.id, i.investor_id, i.sub_account_id, i.pool_id, i.pool_name,
        i.amount, i.status, i.start_date, i.end_date, i.annual_rate,
        i.term_months, i.product_type, i.payout_option, i.notes,
        i.maturity_instruction, i.is_reinvestment, i.created_at,
        ip.actual_rate AS pool_actual_rate,
        inv.first_name || ' ' || inv.last_name AS investor_name,
        inv.email AS investor_email
      FROM investments i
      JOIN investors inv ON inv.id = i.investor_id
      JOIN investment_pools ip ON ip.id = $1
      WHERE i.pool_id = $1
         OR (i.pool_name = ip.name AND i.pool_id IS NULL)
      ORDER BY i.end_date DESC NULLS LAST, i.created_at DESC
    `, [poolId]);

    res.json({ data: rows, total: rows.length });
  } catch (err) {
    console.error('[pool all-investments]', err);
    res.status(500).json({ error: err.message });
  }
});

/* ─── POST /api/tables/investment_pools/unmerge ─── */
/* Recreates a deleted source pool and moves specified investments back into it */
router.post('/investment_pools/unmerge', requireAuth, async (req, res) => {
  try {
    if (!['admin', 'director'].includes(req.user.role))
      return res.status(403).json({ error: 'Forbidden.' });

    const { investment_ids, pool: poolData } = req.body || {};
    if (!Array.isArray(investment_ids) || !investment_ids.length)
      return res.status(400).json({ error: 'investment_ids required' });
    if (!poolData?.name || !poolData?.product_type)
      return res.status(400).json({ error: 'pool.name and pool.product_type required' });

    const newPoolId = uuidv4();
    const dbClient = await pool.connect();
    try {
      await dbClient.query('BEGIN');
      await dbClient.query(
        `INSERT INTO investment_pools
           (id, name, product_type, status, target_amount, raised_amount,
            min_investment, max_investment, annual_rate, term_months,
            start_date, end_date, maturity_date, description, risk_level,
            partner_name, management_fee_pct, operational_fee_pct,
            created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,NOW(),NOW())`,
        [
          newPoolId,
          poolData.name,
          poolData.product_type,
          poolData.status || 'open',
          poolData.target_amount || 0,
          0,
          poolData.min_investment || 1000,
          poolData.max_investment || null,
          poolData.annual_rate || 0,
          poolData.term_months || 6,
          poolData.start_date || null,
          poolData.end_date || null,
          poolData.maturity_date || null,
          poolData.description || null,
          poolData.risk_level || 'medium',
          poolData.partner_name || null,
          poolData.management_fee_pct || 0,
          poolData.operational_fee_pct || 0,
        ]
      );
      const { rowCount: moved } = await dbClient.query(
        `UPDATE investments SET pool_id = $1
         WHERE id = ANY($2::text[])`,
        [newPoolId, investment_ids]
      );
      await dbClient.query('COMMIT');
      res.json({ pool_id: newPoolId, moved });
    } catch (err) {
      await dbClient.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      dbClient.release();
    }
  } catch (err) {
    console.error('[unmerge pools]', err);
    res.status(500).json({ error: err.message });
  }
});

/* ─── GET /api/tables/investment_pools/:id/investors ─── */
/* Returns all investors + their investment details for a specific pool */
router.get('/investment_pools/:id/investors', requireAuth, async (req, res) => {
  try {
    if (!['admin','director','fund_manager'].includes(req.user.role))
      return res.status(403).json({ error: 'Forbidden.' });

    const [poolRes, evaRes] = await Promise.all([
      pool.query('SELECT management_fee_pct, operational_fee_pct FROM investment_pools WHERE id = $1', [req.params.id]),
      pool.query("SELECT value FROM platform_settings WHERE key = 'eva_rate'"),
    ]);
    const mgmtFeePct = parseFloat(poolRes.rows[0]?.management_fee_pct) || 0;
    const evaRate    = parseFloat(evaRes.rows[0]?.value) || 0.15;

    const { rows } = await pool.query(`
      SELECT
        inv.id            AS investment_id,
        inv.investor_id,
        inv.sub_account_id,
        inv.amount,
        inv.status        AS investment_status,
        inv.start_date,
        inv.end_date,
        inv.annual_rate,
        inv.expected_return,
        inv.maturity_instruction,
        inv.is_reinvestment,
        COALESCE(inv.eva_amount, 0) AS eva_amount,
        i.first_name,
        i.last_name,
        i.email,
        i.phone,
        i.kyc_status,
        sa.name         AS sub_account_name,
        sa.account_type AS sub_account_type,
        ip.actual_rate  AS pool_actual_rate
      FROM investments inv
      LEFT JOIN investors i ON i.id = inv.investor_id
      LEFT JOIN sub_accounts sa ON sa.id = inv.sub_account_id
      LEFT JOIN investment_pools ip ON ip.id = inv.pool_id
      WHERE inv.pool_id = $1
         OR (
           inv.pool_id IS NULL
           AND inv.pool_name IS NOT NULL
           AND inv.pool_name = (SELECT name FROM investment_pools WHERE id = $1 LIMIT 1)
         )
      ORDER BY inv.start_date DESC NULLS LAST
    `, [req.params.id]);

    /* Fee breakdown from services/poolFees, not restated here. The raise
       report shows the same figures to the same people, and two copies of this
       arithmetic would eventually disagree in front of them. */
    const { feesFor } = require('../services/poolFees');
    rows.forEach(r => {
      const f = feesFor({ amount: r.amount, isReinvestment: r.is_reinvestment, mgmtFeePct, evaRate });
      r.platform_fee     = f.platformFee;
      r.upfront_fee      = f.upfrontFee;
      r.eva_contribution = f.eva;
      r.total_fees       = f.totalFees;
      r.net_amount       = f.netAmount;
    });

    const activeRows = rows.filter(r => r.investment_status !== 'cancelled');
    const summary = {
      total_invested:       activeRows.reduce((s, r) => s + (parseFloat(r.amount) || 0), 0),
      investor_count:       new Set(activeRows.map(r => r.sub_account_id ? `sa:${r.sub_account_id}` : `inv:${r.investor_id}`)).size,
      active_count:         rows.filter(r => r.investment_status === 'active').length,
      matured_count:        rows.filter(r => r.investment_status === 'matured').length,
      cancelled_count:      rows.filter(r => r.investment_status === 'cancelled').length,
      total_platform_fees:  activeRows.reduce((s, r) => s + (r.platform_fee || 0), 0),
      total_upfront_fees:   activeRows.reduce((s, r) => s + (r.upfront_fee || 0), 0),
      total_eva:            activeRows.reduce((s, r) => s + (r.eva_contribution || 0), 0),
      total_fees:           activeRows.reduce((s, r) => s + (r.total_fees || 0), 0),
      total_net_invested:   activeRows.reduce((s, r) => s + (r.net_amount || 0), 0),
      mgmt_fee_pct:         mgmtFeePct,
    };

    res.json({ investors: rows, summary });
  } catch (err) {
    console.error('[tables]', err);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

/* ─── GET /api/tables/:table/:id ─── */
router.get('/:table/:id', requireAuth, validateTable, async (req, res) => {
  try {
    const table = req.params.table;
    const key   = req.tableKey;
    const isAdminOrDirector = ['admin', 'director', 'fund_manager'].includes(req.user.role);

    // FIX 4: ADMIN_ONLY_TABLES check for single-record GET
    if (!isAdminOrDirector && ADMIN_ONLY_TABLES && ADMIN_ONLY_TABLES.has(table)) {
      return res.status(403).json({ error: 'Forbidden.' });
    }
    if (!clientRules.mayRead(req.user, table) && !(await holdsConsole(req.user))) {
      return res.status(403).json({ error: 'Forbidden.' });
    }


    let rows;
    if (table === 'investments') {
      const r = await pool.query(
        `SELECT i.*, COALESCE(ip.product_type, i.product_type) AS product_type,
                ip.actual_rate AS pool_actual_rate
         FROM investments i
         LEFT JOIN investment_pools ip ON ip.id = i.pool_id
         WHERE i.${key} = $1 LIMIT 1`,
        [req.params.id]
      );
      rows = r.rows;
    } else {
      const r = await pool.query(
        `SELECT * FROM ${table} WHERE ${key} = $1 LIMIT 1`,
        [req.params.id]
      );
      rows = r.rows;
    }
    if (!rows[0]) return res.status(404).json({ error: 'Record not found.' });

    /* An adviser: their own record, or a row belonging to one of their
       clients. This handler had no adviser test at all. */
    if (req.user.role === 'ifa') {
      if (table === 'ifas') {
        if (!req.user.ifaId || String(rows[0].id) !== String(req.user.ifaId)) {
          return res.status(404).json({ error: 'Record not found.' });
        }
      } else if (INVESTOR_COLS[table]) {
        const clients = await clientRules.adviserClients(pool, req.user);
        if (!clients.includes(String(rows[0][INVESTOR_COLS[table]]))) {
          return res.status(404).json({ error: 'Record not found.' });
        }
      }
    }

    // Investor data isolation: verify the row belongs to this investor
    if (req.user.role === 'investor' && INVESTOR_COLS[table]) {
      let investorId = req.user.investorId;
      // JWT may lack investorId for older sessions — look it up from users table
      if (!investorId && req.user.id) {
        const uRow = await pool.query('SELECT investor_id FROM users WHERE id = $1', [req.user.id]);
        investorId = uRow.rows[0]?.investor_id || null;
      }
      // Last resort: match investor by email (case-insensitive) and auto-repair the link
      if (!investorId && req.user.email) {
        const eRow = await pool.query('SELECT id FROM investors WHERE LOWER(email) = LOWER($1) LIMIT 1', [req.user.email]);
        investorId = eRow.rows[0]?.id || null;
        if (investorId && req.user.id) {
          pool.query('UPDATE users SET investor_id=$1 WHERE id=$2', [investorId, req.user.id]).catch(() => {});
        }
      }
      const ownerCol = INVESTOR_COLS[table];
      const rowOwner = table === 'investors' ? rows[0].id : rows[0][ownerCol];
      if (rowOwner !== investorId) {
        return res.status(404).json({ error: 'Record not found.' });
      }
      // Same rule as the list: a client cannot fetch a cancelled investment
      // directly either. 404, matching what a non-existent record returns —
      // nothing here should confirm that the record exists.
      if (table === 'investments' && rows[0].status === 'cancelled') {
        return res.status(404).json({ error: 'Record not found.' });
      }
    }

    // IFA single-record GET: look up assigned_clients from DB — it is not in the JWT payload
    if (req.user && req.user.role === 'ifa' && rows[0] && rows[0].investor_id) {
      const { rows: ifaRows } = await pool.query(
        'SELECT assigned_clients FROM ifas WHERE id = $1', [req.user.ifaId]
      );
      const assigned = ifaRows[0]?.assigned_clients || [];
      if (!assigned.includes(rows[0].investor_id)) {
        return res.status(403).json({ error: 'Forbidden.' });
      }
    }

    const [clean] = stripSensitive(table, rows, req.user?.empId, req.user?.role);
    if (table === 'investment_pools' && clean) poolCloseDay([clean]);
    res.json(clean);
  } catch (err) {
    console.error('[tables]', err);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

/* ─── POST /api/tables/:table ─── */
/* ─── Stored documents written through the generic table route ─────────
   Some columns hold a whole file as a base64 data: URL. They reach the
   database through this route like any other string, and nothing checked
   what was in them — products.factsheet_url is written this way by the
   product editor, and it is the copy the client portal pins as "Current".

   A stored `data:text/html;base64,…` is not inert. Opening a document builds
   a blob URL from it, and a blob inherits the origin that built it, so the
   markup would run as this platform, with the reader's session.

   Validated on the bytes, on every write path — create, replace and update.
   Only the columns listed here are touched; every other field on every other
   table passes through exactly as before. */
const STORED_FILE_COLS = {
  products:       { factsheet_url: { allow: ['application/pdf'] } },
  /* A client photographs an ID book as often as they scan it. */
  kyc_documents:  {
    file_url:  { allow: ['application/pdf', 'image/png', 'image/jpeg', 'image/webp'], maxBytes: 12 * 1024 * 1024 },
    file_data: { allow: ['application/pdf', 'image/png', 'image/jpeg', 'image/webp'], maxBytes: 12 * 1024 * 1024 },
  },
};

/* Returns an error string, or null when every stored-file column present in
   `body` holds something this platform is willing to hand back to a browser.
   A column that is absent, or explicitly cleared, is not a file — clearing
   one is how a factsheet is removed. */
/* ─── The mandate is not an ordinary column ─────────────────────────────
   A stokvel's mandate is four things: who may sign, how many of them must
   approve, how long the money is locked, and how the pot divides. Three of
   them live on sub_accounts, and sub_accounts is a table its owner may PATCH
   — so whoever created the group could set its quorum, bring its lock date
   forward and change its share basis with one request and no vote. Verified
   against the live route, not inferred: all three returned 200.

   That is the whole mandate undone by the generic writer. services/
   stokvelMandateChange exists to make these changes need the signatories'
   quorum, states that a lock date may be "set, moved or cleared, but only
   this way", and says bringing one forward "releases money earlier than the
   group agreed, which is exactly the kind of thing one person must not do
   alone". It was not the only way. (Who may SIGN was never reachable here —
   stokvel_members is not in ALLOWED_TABLES at all.)

   REFUSED, not silently dropped. The protected-column list deletes a field
   and returns 200, which is right for a stray fica_status but wrong here: a
   committee would be told their mandate was saved while it had not changed.
   The refusal names the route that does work.

   Staff are unaffected: the console corrects a mandate as a privileged role,
   and the vote service writes with its own SQL, not through this endpoint. */
const MANDATE_COLS = {
  sub_accounts: {
    stokvel_quorum:  'how many signatories must approve',
    withdrawal_date: 'the date the money is locked until',
    share_basis:     'how the pot divides between members',
  },
};
function mandateRefusal(table, body, role) {
  if (['admin', 'director', 'fund_manager'].includes(role)) return null;
  const cols = MANDATE_COLS[table];
  if (!cols || !body) return null;
  for (const [col, what] of Object.entries(cols)) {
    if (!Object.prototype.hasOwnProperty.call(body, col)) continue;
    return `${what} is part of the group\u2019s mandate and cannot be changed here. `
         + 'Raise it in the group\u2019s Approvals section, where the signatories vote on it.';
  }
  return null;
}

function storedFileRefusal(table, body) {
  const cols = STORED_FILE_COLS[table];
  if (!cols || !body) return null;
  for (const [col, opts] of Object.entries(cols)) {
    if (!Object.prototype.hasOwnProperty.call(body, col)) continue;
    const v = body[col];
    if (v === null || v === undefined || String(v).trim() === '') continue;
    const r = validateStoredFile(v, { maxBytes: 2 * 1024 * 1024, ...opts });
    if (!r.ok) return `${col}: ${r.error}`;
  }
  return null;
}

router.post('/:table', requireAuth, validateTable, async (req, res) => {
  try {
    const table = req.params.table;

    // Protect sensitive tables
    if (['users','audit_events'].includes(table))
      return res.status(403).json({ error: `Use /api/auth or /api/users for table: ${table}` });
    if (ADMIN_WRITE_TABLES.has(table) && !['admin','director','fund_manager'].includes(req.user.role))
      return res.status(403).json({ error: 'Forbidden.' });
    {
      /* A person's job, level, status, sign-in address and tools are a
         director's to change — see staffRecordRefusal. */
      const _staffRefusal = await clientRules.staffRecordRefusal(pool, req.user, table, 'POST', req.body, null);
      if (_staffRefusal) return res.status(_staffRefusal.status).json({ error: _staffRefusal.error });
    }

    const body = { ...req.body };

    const _fileRefusal = storedFileRefusal(table, body);
    if (_fileRefusal) return res.status(400).json({ error: _fileRefusal });

    const _mandateRefusal = mandateRefusal(table, body, req.user && req.user.role);
    if (_mandateRefusal) return res.status(403).json({ error: _mandateRefusal });

    /* Before anything ACTS on the body: whether this caller may create this
       at all, and with what. For a client it pins the row to their own
       account, drops every column they have no business sending, and forces
       the ones that are a decision — a deposit is pending, a document is
       unreviewed — whatever the request claimed.

       After the two refusals above, on purpose. They only read, and each
       says something specific: a group's mandate sent here is refused with
       where it CAN be changed, and a create that tried to carry one is
       refused whole. Dropping those columns first would turn both into a
       save that quietly did less than it was asked. */
    {
      const _refusal = await clientRules.guardCreate(pool, req.user, table, body);
      if (_refusal) return res.status(_refusal.status).json({ error: _refusal.error });
    }

    /* A sign-up that has not confirmed its address reaches this route for
       its documents and its one ticket, and is held to a sign-up's worth of
       each. After guardCreate, which has pinned the row to its own account. */
    if (req.signupOnly) {
      const _cap = await signupGate.capRefusal(pool, table, body.investor_id);
      if (_cap) return res.status(_cap.status).json({ error: _cap.error, code: _cap.code });
    }

    const isPrivileged = ['admin', 'director', 'fund_manager'].includes(req.user.role);
    ALWAYS_PROTECTED_COLS.forEach(c => delete body[c]);
    if (!isPrivileged) {
      INVESTOR_PROTECTED_COLS.forEach(c => delete body[c]);
      /* Admin-authored text is left alone — templates and descriptions may
         legitimately carry markup. Everyone else's is stripped. */
      for (const k of Object.keys(body)) body[k] = stripMarkup(body[k]);
    }

    // Normalise external FICA status values before validation
    if (body.fica_status && _FICA_NORM_MAP[body.fica_status]) body.fica_status = _FICA_NORM_MAP[body.fica_status];
    if (body.kyc_status  && _FICA_NORM_MAP[body.kyc_status])  body.kyc_status  = _FICA_NORM_MAP[body.kyc_status];

    const validationErrors = validateBody(table, body, true);
    if (validationErrors.length) return res.status(400).json({ error: validationErrors.join('; ') });

    const _badPostKey = Object.keys(body).find(k => !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(k));
    if (_badPostKey) return res.status(400).json({ error: 'Invalid field name: ' + _badPostKey });

    // ── Investment affordability guard + atomic deduction ──────────────
    // Runs inside a DB transaction with a row-level lock (FOR UPDATE) so two
    // concurrent POST requests cannot both pass the balance check and both
    // deduct — the second request blocks until the first commits.
    let _investmentWalletDeducted = false;
    /* Every role, not only investors.
       Staff-created investments used to skip this and settle later with
       `GREATEST(0, wallet_balance - required)`, which clamps instead of
       failing: a R500 wallet funded a R10,000 investment, the balance went to
       zero and the R9,600 shortfall simply vanished. Nothing errored, and
       total_invested recorded the full amount as though it had been paid. */
    if (table === 'investments') {
      const rawAmount = parseFloat(body.amount) || 0;
      if (rawAmount <= 0) return res.status(400).json({ error: 'Investment amount must be greater than zero.' });

      // fee_inclusive: client sends total wallet spend; server splits into pool amount + fee
      /* The fee is charged ON TOP of the investment. amount is what reaches
         the pool; the wallet pays that plus 1% of it.

         fee_inclusive is still read, and still means "amount is the wallet
         spend, split it", because a client left open in a tab from before
         this changed will keep sending it and its money must still land
         somewhere sensible. Nothing in this repository sends it any more. */
      const feeInclusive = !!body.fee_inclusive;
      delete body.fee_inclusive; // not a DB column
      /* The stokvel authority this investment is made under. Read by the
         mandate gate below and never written: it is a permission slip, not
         a column on the investment. */
      const _authorityId = body.authority_id;
      delete body.authority_id;

      const isReinvestment = !!body.is_reinvestment;
      let poolAmount, platformFee, required;

      if (feeInclusive && !isReinvestment) {
        poolAmount  = Math.round((rawAmount / 1.01) * 100) / 100;
        platformFee = rawAmount - poolAmount;  // exact, no extra rounding
        required    = rawAmount;               // exact wallet deduction
        body.amount = poolAmount;              // store pool amount in investments record
      } else {
        poolAmount  = rawAmount;
        platformFee = isReinvestment ? 0 : Math.round(rawAmount * 0.01 * 100) / 100;
        required    = Math.round((rawAmount + platformFee) * 100) / 100;
      }

      /* A client invests in a pool. An investment with no pool has no
         minimum, no closing date and no terms but the ones the request
         carries; nothing the portal or the app does sends one. */
      if (req.user.role === 'investor' && !body.pool_id) {
        return res.status(400).json({ error: 'Unknown pool.' });
      }

      if (body.pool_id) {
        const { rows: pr } = await pool.query(
          `SELECT min_investment, status, end_date,
                  (end_date IS NOT NULL AND end_date < CURRENT_DATE) AS past_close,
                  name, product_type, annual_rate, term_months,
                  TO_CHAR(maturity_date, 'YYYY-MM-DD') AS maturity_ymd,
                  TO_CHAR((CURRENT_DATE + make_interval(months => COALESCE(term_months, 0)))::date,
                          'YYYY-MM-DD') AS term_end_ymd
             FROM investment_pools WHERE id = $1`, [body.pool_id]);
        /* Tested against what reaches the POOL, not against what leaves the
           wallet. The minimum is a rule about the pool, and comparing it to
           the wallet spend let the fee count towards it: R500 entered against
           a R500 minimum passed while placing R495,05. */
        const minInv = parseFloat(pr[0]?.min_investment) || 0;
        if (minInv && poolAmount < minInv - 0.005) {
          return res.status(400).json({ error: `Minimum investment for this pool is R${minInv.toLocaleString('en-ZA')}.` });
        }

        /* The pool must still be raising. The marketplace already hides a
           closed pool, but that is a filter in the browser and this is where
           the money moves: a stale tab, a bookmarked modal, or a client whose
           pool list was loaded before midnight would otherwise buy into a
           round that had shut.

           Not a reinvestment: maturityCron picks its own target and writes it
           directly, and its rule (earliest open pool not yet past its close)
           is stricter than this one.

           Investors only. Staff place late investments against a closed pool
           as a correction — an EFT that cleared after the cut-off, a
           misallocation being moved — and blocking that would leave them
           editing rows by hand instead. */
        if (req.user.role === 'investor' && !isReinvestment) {
          if (!pr.length) return res.status(400).json({ error: 'Unknown pool.' });
          if (pr[0].past_close) {
            return res.status(400).json({
              error: 'This pool has closed to new investments. Please choose a currently open pool.' });
          }
          if (!['open', 'waitlist', 'filling'].includes(String(pr[0].status || ''))) {
            return res.status(400).json({
              error: 'This pool is no longer open to new investments. Please choose a currently open pool.' });
          }
        }

        /* THE TERMS ARE THE POOL'S.

           The rate, the term, the maturity date, the projected return, the
           product and the pool's name all arrived in the request and were
           stored as sent: the portal copies them off the pool, and anything
           else could send what it liked. A client could hold an investment
           in a 9% pool recorded at 90%, maturing tomorrow.

           What a matured investment PAYS is the return posted on the pool,
           so this was a wrong statement rather than a wrong payout — until
           the day something pays from the row again, as the monthly
           interest job did. So for a client the request's terms are not
           read at all. Staff still set them: a correction is theirs to
           make. */
        if (req.user.role === 'investor') {
          const p    = pr[0];
          const rate = parseFloat(p.annual_rate) || 0;
          const term = parseInt(p.term_months, 10) || null;
          body.pool_name       = p.name;
          body.product_type    = p.product_type;
          body.annual_rate     = rate;
          body.term_months     = term;
          /* Whole rand, as the portal has always computed and shown it. */
          body.expected_return = term ? Math.round(poolAmount * rate * (term / 12)) : 0;
          body.end_date        = p.maturity_ymd || (term ? p.term_end_ymd : null);
        }
      }

      /* Staff act on someone else's money, so "your wallet" reads wrong to
         them — and to a client reading it back off a support ticket. */
      const walletLabel = body.sub_account_id
        ? 'this sub-account'
        : (req.user.role === 'investor' ? 'your wallet' : "this investor's wallet");

      const _invClient = await pool.connect();
      /* Carried out of the transaction block: the signatories who approved
         this are told after the commit, never inside it. */
      let _spentAuthority = null;
      let _reconcileStokvel = null;
      try {
        await _invClient.query('BEGIN');
        let walletBal = 0;
        if (body.sub_account_id) {
          /* An investor may only spend from a sub-account they own. Staff act
             on any, so the ownership predicate is theirs alone — applying it
             to staff would have made every staff POST a 403. */
          const _asInvestor = req.user.role === 'investor';
          /* WHO MAY CARRY ONE OUT.
           *
           * The predicate was parent_investor_id alone, which is right for
           * a minor, a trust or a business — one person owns the account.
           * For a stokvel the parent is the CHAIRPERSON, and the effect was
           * that signatories could approve an investment and nobody but the
           * chairperson could place it. A group whose chairperson was away
           * held an approved authority it could not use, and the mandate
           * model exists precisely so that no single person is the group.
           *
           * A stokvel's active members may carry one out as well. That is
           * not a loosening: WHAT may be placed is pinned by the authority
           * — the pool and the amount the signatories agreed — so the
           * carrier chooses nothing. Somebody who is not in the group still
           * cannot, and nor can a member whose membership has ended.
           */
          const { rows: sa } = _asInvestor
            ? await _invClient.query(
                `SELECT s.wallet_balance, s.account_type, s.stokvel_quorum, s.status
                   FROM sub_accounts s
                  WHERE s.id = $1
                    AND ( s.parent_investor_id = $2
                       OR ( s.account_type = 'stokvel'
                            AND EXISTS (SELECT 1 FROM stokvel_members m
                                         WHERE m.sub_account_id = s.id
                                           AND m.investor_id = $2
                                           AND m.status = 'active') ) )
                  FOR UPDATE`,
                [body.sub_account_id, req.user.investorId])
            : await _invClient.query(
                'SELECT wallet_balance, account_type, stokvel_quorum, status FROM sub_accounts WHERE id=$1 FOR UPDATE',
                [body.sub_account_id]);
          if (!sa[0]) {
            await _invClient.query('ROLLBACK');
            return res.status(_asInvestor ? 403 : 404).json({
              error: _asInvestor ? 'Forbidden.' : 'Sub-account not found.' });
          }
          /* A closed or frozen account does not invest. A client's own
             request only: staff unwinding one are the people who froze it. */
          if (_asInvestor && ['closed', 'suspended'].includes(String(sa[0].status || ''))) {
            await _invClient.query('ROLLBACK');
            return res.status(409).json({ error: sa[0].status === 'closed'
              ? 'That account has been closed.' : 'That account is suspended \u2014 please contact SV Capital.' });
          }
          walletBal = parseFloat(sa[0].wallet_balance) || 0;

          /* ── The mandate, for investments ────────────────────────────
             Money going into a pool leaves the group wallet exactly as a
             withdrawal does, and until now only withdrawals were gated —
             so a chairperson who could not take R50 000 out could still
             put it into a seven-year pool on their own.

             Approved against a POOL rather than a bank account, and the
             matching is the shared one: approving an amount and letting
             whoever carries it out choose the product is the same hole as
             letting them choose the account.

             Staff are not exempt. A late investment placed as a correction
             still moves a group's money, and "the console did it" is not a
             mandate. If a correction genuinely needs to bypass this, it
             needs an authority raised for it like anybody else.
             ──────────────────────────────────────────────────────────── */
          if (sa[0].account_type === 'stokvel' && !isReinvestment) {
            const mandate = require('../services/stokvelMandate');
            const { authority, error } = await mandate.authorityFor(
              _invClient, { id: body.sub_account_id, stokvel_quorum: sa[0].stokvel_quorum },
              _authorityId,
              /* poolAmount, not what leaves the wallet. A signatory who
                 approves "R1 000 into the cattle pool" means R1 000 reaches
                 the pool; the 1% fee on top is documented platform
                 behaviour and the same on every investment. Matching on the
                 wallet spend would refuse the figure they actually agreed
                 to. */
              { kind: 'investment', amount: poolAmount, poolId: body.pool_id });
            if (error) {
              await _invClient.query('ROLLBACK');
              return res.status(/No such authority/.test(error) ? 404 : 403).json({ error });
            }
            await mandate.consume(_invClient, authority, body.id || null);
            _spentAuthority = authority.id;
            /* Reconciled after the wallet moves, below: investing does not
               change anybody's share — the money goes from cash to an
               investment, both of which net assets counts — but the 1% fee
               is a real cost and belongs to the members pro-rata. */
            _reconcileStokvel = body.sub_account_id;
          }
        } else {
          const { rows: iv } = await _invClient.query(
            'SELECT wallet_balance FROM investors WHERE id = $1 FOR UPDATE', [body.investor_id]
          );
          walletBal = parseFloat(iv[0]?.wallet_balance) || 0;
        }
        /* ── Signed agreement gate ────────────────────────────────────
           An investor's money does not move without a signed agreement for
           this pool and this exact amount. The check sits INSIDE the wallet
           transaction and claims the agreement with the same statement that
           reads it, so two tabs cannot spend one signature twice: the second
           finds nothing in 'signed' and is refused.

           Cents, because the match has to be exact and an exact comparison
           on a float is not one — R1 000 signed must not fund R1 000.004.

           Investors only, and not reinvestments. Staff place corrections
           against a closed pool by hand, and maturityCron rolls capital over
           under the instruction already on file; neither has a person at a
           screen to sign anything, and blocking them would stop maturity
           processing outright. */
        if (req.user.role === 'investor' && !isReinvestment &&
            require('../services/agreements').agreementsEnabled()) {
          const _reqCents = Math.round(required * 100);
          /* THE ACCOUNT IS PART OF THE MATCH. This matched investor, pool
             and amount only, so a signature given for a personal R1 000
             into a pool could fund a STOKVEL's R1 000 into the same pool,
             and the other way round: the document would name one account
             and the money would leave another. A NULL sub_account_id is
             itself a value here — a personal agreement funds a personal
             investment and nothing else. */
          const { rows: _agr } = await _invClient.query(
            `UPDATE investment_agreements
                SET status = 'funded', funded_at = NOW(), investment_id = $4
              WHERE id = (
                SELECT id FROM investment_agreements
                 WHERE investor_id = $1 AND pool_id = $2
                   AND amount_cents = $3 AND status = 'signed'
                   AND COALESCE(sub_account_id, '') = COALESCE($5, '')
                 ORDER BY signed_at ASC
                 LIMIT 1
                 FOR UPDATE SKIP LOCKED)
            RETURNING id, agreement_no`,
            [body.investor_id, body.pool_id || null, _reqCents, body.id || null,
             body.sub_account_id || null]
          );
          if (!_agr.length) {
            await _invClient.query('ROLLBACK');
            return res.status(412).json({
              error: 'This investment has not been signed for. Please review and sign the investment agreement before your funds are transferred.',
              code: 'agreement_required',
            });
          }
          body.agreement_no = _agr[0].agreement_no;
        }

        if (required - walletBal > 0.001) {
          await _invClient.query('ROLLBACK');
          return res.status(400).json({
            error: isReinvestment
            ? `Insufficient balance. This reinvestment requires R${required.toLocaleString('en-ZA')} but the available balance in ${walletLabel} is R${walletBal.toLocaleString('en-ZA')}.`
            : `Insufficient balance. This investment requires R${required.toLocaleString('en-ZA')} but the available balance in ${walletLabel} is R${walletBal.toLocaleString('en-ZA')}.`,
          });
        }
        // Deduct while holding the row lock — prevents double-spend on concurrent requests
        if (body.sub_account_id) {
          await _invClient.query(
            `UPDATE sub_accounts SET wallet_balance = wallet_balance - $1, total_invested = COALESCE(total_invested, 0) + $2, updated_at = NOW() WHERE id = $3`,
            [required, poolAmount, body.sub_account_id]
          );
        } else {
          await _invClient.query(
            `UPDATE investors SET wallet_balance = wallet_balance - $1, total_invested = COALESCE(total_invested, 0) + $2, updated_at = NOW() WHERE id = $3`,
            [required, poolAmount, body.investor_id]
          );
        }
        // For fee_inclusive: record the exact fee now so the hook's ON CONFLICT is a no-op
        if (feeInclusive && !isReinvestment && platformFee > 0 && body.id) {
          const feeId = `FEE-${body.id}`;
          /* investment_id and pool_id are written WITH the row. They were
             left null, and the only trace of what the fee was for was the
             reference — so the fee report's Pool column was a dash on every
             line, and reconciling a month's fees against a pool meant
             parsing an id out of a string. The columns exist; the join is
             only as good as what is put in them. */
          await recordTransaction(_invClient, {
            id: feeId, investorId: body.investor_id,
            subAccountId: body.sub_account_id || null, type: 'fee',
            amount: platformFee, reference: feeId,
            investmentId: body.id, poolId: body.pool_id || null,
            description: '1% platform fee on investment',
          }, actorFromRequest(req), { onConflict: 'id' });
        }
        if (_reconcileStokvel) {
          /* Inside the transaction, before the commit: a fee charged and a
             share ledger that has not heard about it are the same bug seen
             from either side. */
          try {
            await require('../services/stokvelShares')
              .reconcile(_invClient, _reconcileStokvel, { reason: 'Platform fee on an investment', reference: body.id || null });
          } catch (e) { console.warn('[tables] stokvel reconcile failed:', e.message); }
        }
        await _invClient.query('COMMIT');
        _investmentWalletDeducted = true;

        /* The authority they granted has been spent, and on what. An
           approval nobody hears the end of asks the signatories to trust
           the platform rather than to authorise something. Fired after the
           commit and never awaited — a mail outage must not unwind an
           investment that has already taken the money. */
        if (_spentAuthority) {
          let _n = null;
          try { _n = require('../services/stokvelNotify'); } catch (_) {}
          if (_n) _n.spent({ groupId: body.sub_account_id,
                             authorityId: _spentAuthority, reference: body.id || null })
                   .catch(e => console.warn('[tables] stokvel notify failed:', e.message));
        }
      } catch (e) {
        await _invClient.query('ROLLBACK');
        throw e;
      } finally {
        _invClient.release();
      }
    }

    // ── Withdrawal FICA gate ──────────────────────────────────────────────────
    // Investors must have approved/verified FICA before they can withdraw funds.
    if (table === 'transactions' && body.type === 'withdrawal' && req.user.role === 'investor') {
      const investorIdToCheck = body.investor_id || req.user.investorId;
      const { rows: ficaRows } = await pool.query(
        'SELECT fica_status, kyc_status FROM investors WHERE id = $1',
        [investorIdToCheck]
      );
      /* THE ONE QUESTION, and this was the generous end of it: it also
         accepted fica_status = 'verified', a value the column's own
         constraint does not allow and nothing in this repository writes.
         See ficaCleared in services/withdrawalAccess. */
      const _ficaRefusal = require('../services/withdrawalAccess').ficaRefusal(ficaRows[0]);
      if (_ficaRefusal) {
        /* A client who has not finished FICA meets this in ordinary use. */
        require('../services/attackAlerts').ordinary(res);
        return res.status(403).json({ error: _ficaRefusal });
      }
    }

    /* An investor added from the console gets a referral code too. Only
       signup ever issued one, so every client staff created by hand reached
       Refer a Friend to find a dash where their code should be. */
    if (table === 'investors' && !body.referral_code) {
      body.referral_code = require('../services/referralCode').newCode();
    }

    // A uuid primary key generates itself; a supplied non-UUID id is not usable.
    if (UUID_PK_TABLES.has(table) && (!body.id || !UUID_RE.test(String(body.id)))) delete body.id;

    // Auto-generate ID if missing
    if (!body.id && !UUID_PK_TABLES.has(table)) {
      const prefixMap = {
        investors:             'INV',
        investment_pools:      'POOL',
        investments:           'INV-TXN',
        transactions:          'TXN',
        kyc_documents:         'KYC',
        maturity_instructions: 'MAT',
        support_tickets:       'TKT',
        ifas:                  'IFA',
        fund_runs:             'FR',
        return_schedules:      'RS',
        audit_events:          'AUD',
        investor_allocations:  'ALLOC',
        fee_ledger:            'FEE',
        fund_notifications:    'NOTIF',
        cattle_costs:          'CC',
        cattle_cycles:         'CYC',
        cattle_animals:        'ANM',
        employees:             'EMP',
        kpi_scores:            'KPI',
        achievements:          'ACH',
        leave_requests:        'LVE',
        okrs:                  'OKR',
        one_on_ones:           'O1O',
        learning_paths:        'LP',
        eva_periods:           'EVA',
        pulse_surveys:         'PULSE',
        shortterm_loans:       'STL',
        loan_documents:        'LDOC',
        solar_projects:        'SOL',
        solar_documents:       'SDOC',
        sub_accounts:          'SUBACC',
        change_requests:       'CR',
      };
      const prefix = prefixMap[table] || 'REC';
      body.id = `${prefix}-${Date.now()}`;
    }

    // Auto-generate sa_reference for new sub_accounts
    if (table === 'sub_accounts' && !body.sa_reference) {
      const _rc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
      body.sa_reference = 'SA-' + Array.from({length: 6}, () => _rc[Math.floor(Math.random() * _rc.length)]).join('');
    }

    const keys   = Object.keys(body);
    const values = Object.values(body);
    const cols   = keys.join(', ');
    const placeholders = keys.map((_, i) => `$${i + 1}`).join(', ');

    /* ── Money-moving inserts are atomic ────────────────────────────────
       A completed deposit/payout/referral_bonus must credit the wallet, and a
       completed return must accrue to total_returns. Both used to run in a
       setImmediate hook after the row was already committed and the 201 already
       sent, so a crash or a failing UPDATE in between left a completed
       transaction with no matching balance change and no error surfaced to the
       caller. The PUT path solved this with a DB transaction; the insert path
       now does the same, so the row and its balance effect commit together or
       not at all.

       This is the only place these types are credited on insert. The direct-SQL
       writers (payments.js, manualCredit.js, maturityCron.js, payoutCron.js,
       gifts.js, interest.js) do not pass through this route and apply their own
       effects, so there is no overlap between them and this hook.
    ──────────────────────────────────────────────────────────────────── */
    /* `adjustment` is here because the admin console's manual adjustment used to
       move the wallet itself: it POSTed the transaction, then PATCHed
       investors.wallet_balance to a value it had computed from its own in-memory
       copy. An absolute write from stale state overwrites anything that landed
       in between — a probe against this route destroyed a R9,000 deposit that
       arrived between the page loading and the adjustment being applied. The
       amount is already signed, so a relative move handles credit and debit
       alike, and doing it here makes it atomic with the row. */
    const _moneyTypes = ['deposit', 'payout', 'referral_bonus', 'return', 'adjustment'];
    /* isPrivileged is the second lock on the same door. guardCreate above
       already refuses these types to a client and forces a client's deposit
       to pending; this says it again at the line that moves the money, so
       that no future change to the guard can make a wallet credit reachable
       by somebody who is not staff. */
    const _isMoneyInsert = table === 'transactions' && body.status === 'completed' &&
      body.investor_id && _moneyTypes.includes(body.type) && isPrivileged;

    let rows;
    if (_isMoneyInsert) {
      const dbClient = await pool.connect();
      try {
        await dbClient.query('BEGIN');
        const ins = await dbClient.query(
          `INSERT INTO ${table} (${cols}) VALUES (${placeholders}) RETURNING *`,
          values
        );
        const c   = ins.rows[0];
        const amt = parseFloat(c.amount);
        if (c.type === 'return') {
          // Accrual, not cash — matches jobs/interestCron.js:71
          await dbClient.query(
            'UPDATE investors SET total_returns = COALESCE(total_returns,0) + $1, updated_at = NOW() WHERE id = $2',
            [amt, c.investor_id]
          );
        } else if (c.sub_account_id && c.type === 'deposit') {
          await dbClient.query(
            'UPDATE sub_accounts SET wallet_balance = wallet_balance + $1, updated_at = NOW() WHERE id = $2',
            [amt, c.sub_account_id]
          );
        } else {
          /* Relative, and not clamped. An adjustment carries a signed amount and
             may legitimately take a wallet negative — correcting an over-credit
             that has already been spent — which the console asks the admin to
             confirm before sending. Clamping at zero here would silently discard
             the part of that correction that did not fit, which is exactly how
             GREATEST(0, …) elsewhere in this file let a R500 wallet fund a
             R10,000 investment. The row is checked instead, so a transaction
             naming an investor that does not exist fails rather than committing
             a money row with no balance behind it. */
          const { rowCount } = await dbClient.query(
            'UPDATE investors SET wallet_balance = wallet_balance + $1, updated_at = NOW() WHERE id = $2',
            [amt, c.investor_id]
          );
          if (!rowCount) throw new Error('Investor not found for this transaction.');
        }
        await dbClient.query('COMMIT');
        rows = ins.rows;
      } catch (txErr) {
        await dbClient.query('ROLLBACK').catch(() => {});
        throw txErr;
      } finally {
        dbClient.release();
      }
    } else {
      const r = await pool.query(
        `INSERT INTO ${table} (${cols}) VALUES (${placeholders}) RETURNING *`,
        values
      );
      rows = r.rows;
    }
    /* ── A new stokvel's chairperson is a MEMBER of it ──────────────
       Nothing created a stokvel_members row for whoever opened the
       account, so their access came from sub_accounts.parent_investor_id
       alone. That is the fallback that let a chairperson who LEFT keep
       seeing the group's money: their membership said exited and the
       ownership column still said yes.

       Making the owner a member closes it at the root, because membership
       can then be the single answer to "is this person in this stokvel".

       NOT a signatory. Signing power is the one thing this platform never
       confers implicitly — an invitation cannot grant it either — and the
       mandate is captured deliberately, with the quorum, by staff against
       the group's constitution. */
    if (table === 'sub_accounts' && rows[0] && rows[0].account_type === 'stokvel'
        && rows[0].parent_investor_id) {
      try {
        await pool.query(
          `INSERT INTO stokvel_members
             (id, sub_account_id, investor_id, role, is_signatory, status, joined_at)
           VALUES ($1,$2,$3,'chairperson',false,'active',NOW())
           ON CONFLICT (sub_account_id, investor_id) DO NOTHING`,
          ['SM-' + require('crypto').randomUUID().replace(/-/g, '').slice(0, 14).toUpperCase(),
           rows[0].id, rows[0].parent_investor_id]);
      } catch (e) {
        console.error('[tables] stokvel chairperson row failed:', e.message);
      }
    }

    const [clean] = stripSensitive(table, rows, req.user?.empId, req.user?.role);
    res.status(201).json(clean);

    // ── Audit log (fire-and-forget) ────────────────────────────────────────
    setImmediate(() => {
      const _actor = req.user || {};
      const _actorName = [_actor.firstName, _actor.lastName].filter(Boolean).join(' ').trim() || _actor.email || 'Admin';
      audit.log({
        actorId: _actor.id, actorEmail: _actor.email, actorRole: _actor.role,
        action: `${table}.created`,
        entityType: table, entityId: rows[0]?.id ? String(rows[0].id) : null,
        description: `${_actorName} created ${table} record`,
        ip: req.ip, platform: 'admin',
      });
    });

    /* The wallet-credit and return-accrual hooks that used to live here now run
       inside the insert transaction above, so the row and its balance effect are
       atomic. Do not re-add a post-response hook for these types — it would
       credit a second time on top of the transactional write. */

    /* ── FICA investment hook ───────────────────────────────────────────
       THE TRIGGER IS THE INVESTMENT, NOT THE DEPOSIT. Money arriving in a
       wallet used to fire the automated check and placing it fired
       nothing, because nothing watched investments at all. A deposit is
       not a purchase: a client can top up and sit on it, and the check
       belongs where they commit.

       The amount decides which route they take, and runFicaCheck asks
       ficaPolicy rather than this hook deciding — the sweep and the
       console trigger ask the same question, and a threshold compared in
       three places is two places to forget it. investments.amount is what
       reaches the pool, which is the amount the rule is about: the 1%
       platform fee rides on top and is not the client's investment.

       Fire-and-forget: errors are logged but don't affect the response.
    ───────────────────────────────────────────────────────────────────── */
    if (table === 'investments' && clean.investor_id && clean.amount != null) {
      setImmediate(async () => {
        try {
          const { rows: inv } = await pool.query(
            'SELECT * FROM investors WHERE id = $1', [clean.investor_id]);
          if (inv.length > 0) {
            const { runFicaCheck } = require('../services/ficaService');
            await runFicaCheck(inv[0], 'first_investment',
                               { investedAmount: clean.amount });
          }
        } catch (err) {
          console.error('[FICA investment hook] Error:', err.message);
        }
      });
    }

    // ── Email hooks (fire-and-forget) ──────────────────────────────────────
    setImmediate(async () => {
      try {
        const created = rows[0];

        // New investment → email investor
        if (table === 'investments' && created.investor_id) {
          const { rows: inv } = await pool.query('SELECT * FROM investors WHERE id = $1', [created.investor_id]);
          if (inv[0]) {
            // Investment start = pool closing date + 1 day; maturity = pool maturity_date
            let startDate = null;
            let maturityDate = created.end_date;
            if (created.pool_id) {
              const { rows: pr } = await pool.query('SELECT end_date, maturity_date FROM investment_pools WHERE id = $1', [created.pool_id]);
              if (pr[0]?.end_date) {
                const d = new Date(pr[0].end_date);
                d.setDate(d.getDate() + 1);
                startDate = d.toISOString().split('T')[0];
              }
              if (pr[0]?.maturity_date) {
                maturityDate = pr[0].maturity_date;
                // Overwrite the client-computed end_date with the pool's canonical maturity date
                // so the cron, portal display, and alert emails all use the same date.
                await pool.query(
                  'UPDATE investments SET end_date = $1 WHERE id = $2',
                  [maturityDate, created.id]
                );
              }
            }
            await emailService.sendInvestmentCreated(inv[0], {
              poolName:   created.pool_name || created.pool_id || 'Investment Pool',
              amount:     created.amount,
              termMonths: created.term_months,
              endDate:    maturityDate,
              startDate,
            });
          }
        }

        // New pending withdrawal → email investor
        if (table === 'transactions' && created.type === 'withdrawal' && created.status === 'pending' && created.investor_id) {
          const { rows: inv } = await pool.query('SELECT * FROM investors WHERE id = $1', [created.investor_id]);
          if (inv[0]) {
            await emailService.sendWithdrawalRequested(inv[0], {
              amount:    created.amount,
              reference: created.reference || created.id,
            });
          }
        }

        // New leave request → email all directors + log to the activity feed
        if (table === 'leave_requests' && created.employee_id) {
          const { rows: empRows } = await pool.query(
            'SELECT first_name, last_name FROM employees WHERE id = $1', [created.employee_id]
          );
          const emp = empRows[0] || {};
          const employeeName = `${emp.first_name || ''} ${emp.last_name || ''}`.trim() || created.employee_id;

          // Email every director/admin
          /* Same resolver, same reason — nobody was being told about leave
             requests either. */
          const { to: directors, source: leaveSrc } = await staffRecipients();
          warnIfNotUsers(leaveSrc, 'leave_requests');
          for (const d of directors) {
            await emailService.sendLeaveRequestSubmitted(d, {
              employeeName,
              leaveType: created.leave_type,
              startDate: created.start_date,
              endDate:   created.end_date,
              days:      created.days_requested,
              reason:    created.reason,
            });
          }

          // Activity feed entry (shows under the employee's recent activity)
          await pool.query(
            `INSERT INTO activity_feed (id, employee_id, type, title, body, icon, color, is_public, created_at)
             VALUES ($1,$2,'leave_submitted',$3,$4,'fa-calendar-day','#fec24f',false,NOW())
             ON CONFLICT (id) DO NOTHING`,
            [
              `ACT-LVREQ-${created.id}`,
              created.employee_id,
              `Leave requested — ${(created.leave_type || 'leave').replace(/_/g, ' ')}`,
              `${created.days_requested || ''} day(s) · awaiting director approval`,
            ]
          );
        }

        // New KYC document → notify all admins/directors + SSE broadcast
        /* Not for a sign-up still waiting on its link: staff are told once,
           when the address is confirmed (signupGate.completed), and not by
           every upload from an address that may be nobody's. */
        if (table === 'kyc_documents' && created.investor_id && !req.signupOnly) {
          const investorName = created.investor_name || created.investor_id;
          /* `users` holds investors; staff live in `employees` and their role is
             derived at login, never stored. This query returned nobody, so a
             client could upload their identity documents and no one was told —
             while the signup screen had just promised them a review within
             1–2 business days. See server/services/staffRecipients.js. */
          const { to: kycAdmins, source: kycSrc } = await staffRecipients();
          warnIfNotUsers(kycSrc, 'kyc_documents');
          for (const kycAdmin of kycAdmins) {
            await emailService.sendKycDocumentReceived(kycAdmin, {
              investorName,
              docType:    created.doc_type,
              investorId: created.investor_id,
            });
          }
          try {
            const bcast = _getBroadcast();
            if (bcast) bcast('kyc_submitted', { investor_name: investorName, doc_type: created.doc_type, investor_id: created.investor_id });
          } catch (_) {}
        }
      } catch (hookErr) {
        console.error('[email hook POST] error:', hookErr.message);
      }
    });

    // ── Push hooks (fire-and-forget) ──────────────────────────────────────
    setImmediate(async () => {
      try {
        const created = rows[0];

        // New investment → push investor
        if (table === 'investments' && created.investor_id) {
          let poolName = created.pool_name || '';
          let startDateStr = '';
          try {
            if (created.pool_id) {
              const { rows: pr } = await pool.query(
                'SELECT name, end_date FROM investment_pools WHERE id = $1', [created.pool_id]
              );
              if (pr[0]) {
                if (!poolName && pr[0].name) poolName = pr[0].name;
                if (pr[0].end_date) {
                  const sd = new Date(pr[0].end_date);
                  sd.setDate(sd.getDate() + 1);
                  startDateStr = sd.toLocaleDateString('en-ZA', { day: 'numeric', month: 'short', year: 'numeric' });
                }
              }
            }
          } catch (_) {}
          const amtStr = `R${Number(created.amount || 0).toLocaleString('en-ZA')}`;
          const bodyParts = [`${amtStr} invested`];
          if (poolName) bodyParts.push(poolName);
          if (startDateStr) bodyParts.push(`starts ${startDateStr}`);
          await _sendPush(created.investor_id, {
            title: 'Investment confirmed',
            body:  bodyParts.join(' · '),
            url:   '/portal/',
            tag:   'investment.created',
          });
        }

        // New pending withdrawal → push investor
        if (table === 'transactions' && created.type === 'withdrawal' && created.status === 'pending' && created.investor_id) {
          await _sendPush(created.investor_id, {
            title: 'Withdrawal request received',
            body:  `Your withdrawal request of R${Number(created.amount || 0).toLocaleString('en-ZA')} is being processed.`,
            url:   '/portal/',
            tag:   'withdrawal.pending',
          });
        }
      } catch (hookErr) {
        console.error('[push hook POST] error:', hookErr.message);
      }
    });

    /* ── Investment hook ─────────────────────────────────────────────────
       When a new investment is created:
       1. Deduct the investment amount + 1% platform fee from the wallet
       2. Increment total_invested
       3. Record a fee transaction
       4. Calculate EVA (20% of net-VAT management fee) on new funds only
    ───────────────────────────────────────────────────────────────────── */
    if (table === 'investments' && clean.investor_id && parseFloat(clean.amount) > 0) {
      setImmediate(async () => {
        try {
          const investAmt      = parseFloat(clean.amount);
          const isReinvestment = !!clean.is_reinvestment;
          const platformFee    = isReinvestment ? 0 : Math.round(investAmt * 0.01 * 100) / 100;
          const totalDeduct    = investAmt + platformFee;

          /* The affordability transaction above now runs for every role and
             deducts under a row lock, so this should never fire. It used to be
             the settlement path for staff-created investments, using
             GREATEST(0, …) — which clamps rather than fails, so a wallet short
             of the amount silently went to zero and the shortfall disappeared.

             Kept as a guard rather than deleted: if some future path reaches
             here without having settled, the honest outcome is a loud failure,
             not a quiet overdraft. */
          if (!_investmentWalletDeducted) {
            console.error(`[investments] ${clean.id} was created without a settled wallet deduction ` +
                          `(investor ${clean.investor_id}, R${totalDeduct}). Nothing was deducted.`);
            return res.status(500).json({
              error: 'Investment could not be settled against a wallet. Nothing was charged — please retry.',
            });
          }

          // Record the platform fee — skipped for reinvestments (no fee charged)
          if (!isReinvestment) {
            const feeId = `FEE-${clean.id}`;
            // Same two columns as the fee_inclusive path above, for the same
            // reason: the fee has to say which pool it was charged against.
            await recordTransaction(pool, {
              id: feeId, investorId: clean.investor_id,
              subAccountId: clean.sub_account_id || null, type: 'fee',
              amount: platformFee, reference: feeId,
              investmentId: clean.id, poolId: clean.pool_id || null,
              description: '1% platform fee on investment',
            }, actorFromRequest(req), { onConflict: 'id' });
          }

          // EVA calculation — only on new funds (not reinvestments)
          if (!clean.is_reinvestment && clean.pool_id) {
            const [poolRes, evaRes] = await Promise.all([
              pool.query('SELECT management_fee_pct FROM investment_pools WHERE id = $1', [clean.pool_id]),
              pool.query("SELECT value FROM platform_settings WHERE key = 'eva_rate'"),
            ]);
            const mgtFeePct = parseFloat(poolRes.rows[0]?.management_fee_pct) || 0;
            const evaRate   = parseFloat(evaRes.rows[0]?.value) || 0.15;
            if (mgtFeePct > 0) {
              const grossMgtFee = investAmt * mgtFeePct;
              const netMgtFee   = grossMgtFee / 1.15;   // net of 15% South African VAT
              const evaAmount   = Math.round(netMgtFee * evaRate * 100) / 100;
              await pool.query(
                'UPDATE investments SET eva_amount = $1 WHERE id = $2',
                [evaAmount, clean.id]
              );
            }
          }

          // Update pool aggregate counters on new investments
          if (clean.pool_id) {
            await pool.query(
              `UPDATE investment_pools
                  SET raised_amount    = COALESCE(raised_amount, 0) + $1,
                      current_invested = COALESCE(current_invested, 0) + $1,
                      investor_count   = (
                        SELECT COUNT(DISTINCT CASE WHEN sub_account_id IS NOT NULL
                                                   THEN 'sa:' || sub_account_id
                                                   ELSE 'inv:' || investor_id END)
                        FROM investments
                        WHERE pool_id = $2 AND status IN ('active','matured','paid_out')
                      ),
                      updated_at       = NOW()
                WHERE id = $2`,
              [investAmt, clean.pool_id]
            );
            /* And if that was the money that filled it, the pool stops
               raising in the same request rather than at the next sweep —
               otherwise it goes on being offered to everyone browsing until
               tomorrow. Failure here must not fail the investment: the money
               has already moved, and the nightly sweep closes it instead. */
            try {
              await require('../services/poolTarget').closeIfTargetMet(
                pool, clean.pool_id,
                { id: req.user && (req.user.empId || req.user.id),
                  email: req.user && req.user.email, role: req.user && req.user.role });
            } catch (e) {
              console.error('[investment hook] pool target check failed:', e.message);
            }
          }

          // Auto-unarchive investor when they make their first investment
          await pool.query(
            `UPDATE investors SET status = 'active', archived_at = NULL, updated_at = NOW()
             WHERE id = $1 AND status = 'archived'`,
            [clean.investor_id]
          );

          console.log(`[investment hook] R${investAmt} deducted from wallet for investment ${clean.id}${isReinvestment ? ' (reinvestment — no platform fee)' : ` + R${platformFee} platform fee`}`);
        } catch (err) {
          console.error('[investment hook] error:', err.message);
        }
      });
    }
  } catch (err) {
    console.error('[tables POST]', req.params.table, err.message);
    const msg = err.detail || err.message || 'Internal server error.';
    res.status(500).json({ error: msg });
  }
});

/* ─── PUT /api/tables/:table/:id ─── */
router.put('/:table/:id', requireAuth, validateTable, async (req, res) => {
  try {
    const table = req.params.table;
    const key   = req.tableKey;

    if (['users'].includes(table))
      return res.status(403).json({ error: `Use /api/users for table: ${table}` });
    if (ADMIN_WRITE_TABLES.has(table) && !['admin','director','fund_manager'].includes(req.user.role))
      return res.status(403).json({ error: 'Forbidden.' });
    {
      /* A person's job, level, status, sign-in address and tools are a
         director's to change — see staffRecordRefusal. */
      const _staffRefusal = await clientRules.staffRecordRefusal(pool, req.user, table, 'PUT', req.body, req.params.id);
      if (_staffRefusal) return res.status(_staffRefusal.status).json({ error: _staffRefusal.error });
    }
    {
      const _refusal = clientRules.guardReplace(req.user, table);
      if (_refusal) return res.status(_refusal.status).json({ error: _refusal.error });
    }

    // Investor data isolation: verify record ownership before UPDATE
    if (req.user.role === 'investor' && INVESTOR_COLS[table]) {
      const ownerCol = INVESTOR_COLS[table];
      const selectCol = table === 'investors' ? 'id' : ownerCol;
      const { rows: ownerRows } = await pool.query(
        `SELECT id, ${selectCol} FROM ${table} WHERE ${key} = $1`, [req.params.id]
      );
      if (!ownerRows[0] || ownerRows[0][selectCol] !== req.user.investorId) {
        return res.status(404).json({ error: 'Record not found.' });
      }
    }

    // Employee data isolation: staff can only modify their own rows.
    // Exception: leads and executives may update change_requests regardless of ownership.
    const isLeadOrExec = ['lead','executive'].includes(req.user.level);
    const isCrReviewer = table === 'change_requests' && isLeadOrExec;
    if (req.user.empId && !['admin','director','fund_manager'].includes(req.user.role) && !isCrReviewer) {
      if (EMPLOYEE_OWNED_COLS[table]) {
        const ownerCol = EMPLOYEE_OWNED_COLS[table];
        const { rows: ownerRows } = await pool.query(
          `SELECT ${ownerCol} FROM ${table} WHERE ${key} = $1`, [req.params.id]
        );
        if (!ownerRows[0] || ownerRows[0][ownerCol] !== req.user.empId) {
          return res.status(403).json({ error: 'Forbidden — you can only modify your own records.' });
        }
      }
    }

    const body   = { ...req.body };
    delete body[key]; // don't update PK
    delete body.created_at;
    body.updated_at = new Date().toISOString();

    if (table === 'investors') {
      const refusal = await require('../services/ficaReview').guardInvestorUpdate(req.params.id, body);
      if (refusal) return res.status(409).json({ error: refusal, code: 'fica_review_open' });
    }

    const _fileRefusal = storedFileRefusal(table, body);
    if (_fileRefusal) return res.status(400).json({ error: _fileRefusal });

    const _mandateRefusal = mandateRefusal(table, body, req.user && req.user.role);
    if (_mandateRefusal) return res.status(403).json({ error: _mandateRefusal });

    /* The same two rules PATCH keeps: a settled transaction's status and a
       client's suspension are each changed in one place. */
    {
      const _move = await statusMoveRefusal(table, req.params.id, body);
      if (_move) return res.status(409).json(_move);
    }

    const isPrivileged = ['admin', 'director', 'fund_manager'].includes(req.user.role);
    ALWAYS_PROTECTED_COLS.forEach(c => delete body[c]);
    if (!isPrivileged) {
      INVESTOR_PROTECTED_COLS.forEach(c => delete body[c]);
      /* Admin-authored text is left alone — templates and descriptions may
         legitimately carry markup. Everyone else's is stripped. */
      for (const k of Object.keys(body)) body[k] = stripMarkup(body[k]);
    }

    const _badKey = Object.keys(body).find(k => !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(k));
    if (_badKey) return res.status(400).json({ error: 'Invalid field name: ' + _badKey });

    const keys   = Object.keys(body);
    const values = Object.values(body);
    const sets   = keys.map((k, i) => `${k} = $${i + 1}`).join(', ');
    values.push(req.params.id);

    const { rows } = await pool.query(
      `UPDATE ${table} SET ${sets} WHERE ${key} = $${values.length} RETURNING *`,
      values
    );
    if (!rows[0]) return res.status(404).json({ error: 'Record not found.' });
    const [clean] = stripSensitive(table, rows, req.user?.empId, req.user?.role);
    res.json(clean);
  } catch (err) {
    console.error('[tables]', err);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

/* ─── PATCH /api/tables/:table/:id ─── */
router.patch('/:table/:id', requireAuth, validateTable, async (req, res) => {
  try {
    const table = req.params.table;
    const key   = req.tableKey;

    if (['users'].includes(table))
      return res.status(403).json({ error: `Use /api/users for table: ${table}` });
    if (ADMIN_WRITE_TABLES.has(table) && !['admin','director','fund_manager'].includes(req.user.role))
      return res.status(403).json({ error: 'Forbidden.' });
    {
      /* A person's job, level, status, sign-in address and tools are a
         director's to change — see staffRecordRefusal. */
      const _staffRefusal = await clientRules.staffRecordRefusal(pool, req.user, table, 'PATCH', req.body, req.params.id);
      if (_staffRefusal) return res.status(_staffRefusal.status).json({ error: _staffRefusal.error });
    }

    // Investor data isolation: verify record ownership before UPDATE
    if (req.user.role === 'investor' && INVESTOR_COLS[table]) {
      const ownerCol = INVESTOR_COLS[table];
      const selectCol = table === 'investors' ? 'id' : ownerCol;
      const { rows: ownerRows } = await pool.query(
        `SELECT id, ${selectCol} FROM ${table} WHERE ${key} = $1`, [req.params.id]
      );
      if (!ownerRows[0] || ownerRows[0][selectCol] !== req.user.investorId) {
        return res.status(404).json({ error: 'Record not found.' });
      }
    }

    // Employee data isolation: staff can only modify their own rows
    if (req.user.empId && !['admin','director','fund_manager'].includes(req.user.role)) {
      if (EMPLOYEE_OWNED_COLS[table]) {
        const ownerCol = EMPLOYEE_OWNED_COLS[table];
        const { rows: ownerRows } = await pool.query(
          `SELECT ${ownerCol} FROM ${table} WHERE ${key} = $1`, [req.params.id]
        );
        if (!ownerRows[0] || ownerRows[0][ownerCol] !== req.user.empId) {
          return res.status(403).json({ error: 'Forbidden — you can only modify your own records.' });
        }
      }
    }

    const body   = { ...req.body };
    delete body[key];
    delete body.created_at;
    body.updated_at = new Date().toISOString();

    const _fileRefusal = storedFileRefusal(table, body);
    if (_fileRefusal) return res.status(400).json({ error: _fileRefusal });

    const _mandateRefusal = mandateRefusal(table, body, req.user && req.user.role);
    if (_mandateRefusal) return res.status(403).json({ error: _mandateRefusal });

    /* What this caller may change on this row. A client cannot PATCH a
       transaction or a KYC document at all — that was the whole attack: its
       own deposit to 'completed', its own documents to 'approved' — and on
       its own record may touch the profile, the recurring order and the bank
       details, which go back to 'pending' when they change. After the two
       refusals above for the same reason as on create: they say why. */
    {
      const _refusal = await clientRules.guardUpdate(pool, req.user, table, body);
      if (_refusal) return res.status(_refusal.status).json({ error: _refusal.error });
    }

    const isPrivileged = ['admin', 'director', 'fund_manager'].includes(req.user.role);
    ALWAYS_PROTECTED_COLS.forEach(c => delete body[c]);
    if (!isPrivileged) {
      INVESTOR_PROTECTED_COLS.forEach(c => delete body[c]);
      /* Admin-authored text is left alone — templates and descriptions may
         legitimately carry markup. Everyone else's is stripped. */
      for (const k of Object.keys(body)) body[k] = stripMarkup(body[k]);
    }

    if (body.fica_status && _FICA_NORM_MAP[body.fica_status]) body.fica_status = _FICA_NORM_MAP[body.fica_status];
    if (body.kyc_status  && _FICA_NORM_MAP[body.kyc_status])  body.kyc_status  = _FICA_NORM_MAP[body.kyc_status];

    /* An automated FICA check waiting on a review decision is closed in the
       checks panel, with a reason. A document or profile approval here knows
       nothing about it and must not clear it — least of all a possible
       sanctions or PEP match. */
    if (table === 'investors') {
      const refusal = await require('../services/ficaReview').guardInvestorUpdate(req.params.id, body);
      if (refusal) return res.status(409).json({ error: refusal, code: 'fica_review_open' });
    }

    // Auto-inject reviewer identity whenever an approval or rejection is recorded
    {
      const _actor = req.user || {};
      const _actorName = [_actor.firstName, _actor.lastName].filter(Boolean).join(' ').trim() || _actor.email || 'Admin';
      const _isApproveDecline = v => v === 'approved' || v === 'rejected';
      const _now = new Date().toISOString();

      if (table === 'kyc_documents' && _isApproveDecline(body.status)) {
        if (!body.reviewed_by)  body.reviewed_by  = _actorName;
        if (!body.reviewed_at)  body.reviewed_at  = _now;
      }
      if (table === 'transactions' && (body.status === 'completed' || body.status === 'rejected')) {
        body.reviewed_by  = _actorName;
        body.reviewed_at  = _now;
      }
      if (table === 'investors' && _isApproveDecline(body.fica_status)) {
        body.fica_reviewed_by = _actorName;
      }
      if (table === 'investors' && _isApproveDecline(body.bank_account_status)) {
        body.bank_account_reviewed_by = _actorName;
      }
      if (table === 'sub_accounts' && _isApproveDecline(body.sa_bank_status)) {
        body.sa_bank_reviewed_by = _actorName;
      }
    }

    const _badKey = Object.keys(body).find(k => !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(k));
    if (_badKey) return res.status(400).json({ error: 'Invalid field name: ' + _badKey });

    const validationErrors = validateBody(table, body, false);
    if (validationErrors.length) return res.status(400).json({ error: validationErrors.join('; ') });

    const keys   = Object.keys(body);
    const values = Object.values(body);
    const sets   = keys.map((k, i) => `${k} = $${i + 1}`).join(', ');
    values.push(req.params.id);

    // For transaction completion use a conditional UPDATE inside a DB transaction
    // to prevent race-condition double-credits AND ensure the wallet credit is
    // atomic with the status change (both succeed or both roll back).
    /* _didCompleteNow is true only when this request actually transitioned the
       row into 'completed' (the conditional UPDATE below matched). It is the
       correct trigger for one-time side effects like the confirmation email.

       It replaces _skipWalletCredit, which conflated two opposite situations:
       "no transition happened" and "the credit was applied". The email block
       keyed off that flag, so it emailed on a no-op re-save of an already
       completed deposit and stayed silent on the genuine completion — exactly
       backwards. (The flag dates from when the email block also credited the
       wallet; the credit moved into the transaction and the guard was left
       behind.) */
    let rows, _didCompleteNow = false, _withdrawalRefundDone = false;
    /* Completing or rejecting a transaction credits or refunds a wallet. The
       second lock, behind guardUpdate: nobody who is not staff reaches either
       branch, whatever the guard is later changed to allow. */
    if (table === 'transactions' && !isPrivileged
        && (body.status === 'completed' || body.status === 'rejected')) {
      return res.status(403).json({ error: 'Forbidden.' });
    }
    /* A COMPLETED DEPOSIT'S STATUS IS NOT EDITED HERE. It has already moved
       a wallet, and this route would change the label and leave the money:
       a R43 000 credit set to "failed" stops counting on the client's
       statement and is still in their wallet to withdraw. Nor may a row be
       set to, or taken out of, 'reversed' here — out of it, the branch
       below would credit the wallet a second time with no reason recorded.
       Both go through /api/admin/transactions/:id/reverse|reinstate, which
       moves the status and the wallet together. */

    /* A CLIENT IS SUSPENDED, AND PUT BACK, IN ONE PLACE. Writing 'suspended'
       onto the record here changed a word: the login stayed on and every open
       session carried on, so the client marked suspended was nothing of the
       kind. Taking it off here would leave the login the suspension switched
       off still off. Both go through /api/admin/clients/:id/suspend|reinstate
       (services/clientSuspension), which moves the record, the login and the
       sessions together.

       Nor is a sign-up made a client by typing over 'unconfirmed': it becomes
       one when its address is confirmed, and not before.

       Both rules are statusMoveRefusal, asked here and by PUT. */
    {
      const _move = await statusMoveRefusal(table, req.params.id, body);
      if (_move) return res.status(409).json(_move);
    }
    if (table === 'transactions' && body.status === 'completed') {
      const dbClient = await pool.connect();
      try {
        await dbClient.query('BEGIN');
        const { rows: updated } = await dbClient.query(
          /* COALESCE for the same reason as the EFT approval path: `status <>
             'completed'` is NULL, not true, for a row whose status is NULL, so
             the UPDATE matched nothing and the credit was skipped in silence —
             leaving a deposit that reads completed with no money behind it. */
          `UPDATE ${table} SET ${sets} WHERE ${key} = $${values.length} AND COALESCE(status, '') <> 'completed' RETURNING *`,
          values
        );
        if (!updated[0]) {
          await dbClient.query('ROLLBACK');
          const { rows: existing } = await pool.query('SELECT * FROM transactions WHERE id = $1', [req.params.id]);
          if (!existing[0]) return res.status(404).json({ error: 'Record not found.' });
          // Already completed — this request changed nothing, so no side effects.
          rows = existing;
        } else {
          const u = updated[0];
          // `return` accrues to total_returns rather than crediting the wallet —
          // see the note on the insert-side hook above.
          if (u.investor_id && u.type === 'return') {
            await dbClient.query(
              'UPDATE investors SET total_returns = COALESCE(total_returns,0) + $1, updated_at = NOW() WHERE id = $2',
              [parseFloat(u.amount), u.investor_id]
            );
          } else if (u.investor_id &&
              (u.type === 'deposit' || u.type === 'payout' ||
               u.type === 'referral_bonus' || u.type === 'adjustment')) {
            if (u.sub_account_id && u.type === 'deposit') {
              await dbClient.query(
                'UPDATE sub_accounts SET wallet_balance = wallet_balance + $1 WHERE id = $2',
                [parseFloat(u.amount), u.sub_account_id]
              );
            } else {
              await dbClient.query(
                'UPDATE investors SET wallet_balance = wallet_balance + $1, updated_at = NOW() WHERE id = $2',
                [parseFloat(u.amount), u.investor_id]
              );
            }
          }
          await dbClient.query('COMMIT');
          _didCompleteNow = true;
          rows = updated;
        }
      } catch (txErr) {
        await dbClient.query('ROLLBACK').catch(() => {});
        throw txErr;
      } finally {
        dbClient.release();
      }
    } else {
      const result = await pool.query(
        `UPDATE ${table} SET ${sets} WHERE ${key} = $${values.length} RETURNING *`,
        values
      );
      rows = result.rows;
      if (!rows[0]) return res.status(404).json({ error: 'Record not found.' });
      // Withdrawal rejection: refund wallet here (before response) so it is atomic
      // and survives a process restart between response and setImmediate.
      if (table === 'transactions' && body.status === 'rejected' && rows[0].type === 'withdrawal' && rows[0].investor_id) {
        await pool.query(
          'UPDATE investors SET wallet_balance = wallet_balance + $1, updated_at = NOW() WHERE id = $2',
          [rows[0].amount, rows[0].investor_id]
        );
        _withdrawalRefundDone = true;
      }
    }
    const [clean] = stripSensitive(table, rows, req.user?.empId, req.user?.role);
    res.json(clean);

    // ── Audit + Email hooks (fire-and-forget) ─────────────────────────────
    setImmediate(async () => {
      try {
        const updated = rows[0];
        const actor   = req.user || {};

        // Comprehensive audit log — every PATCH is recorded
        const _auditFields = Object.keys(body).filter(k => !['updated_at', 'reviewed_at'].includes(k));
        if (_auditFields.length) {
          const _actorName = [actor.firstName, actor.lastName].filter(Boolean).join(' ').trim() || actor.email || 'Admin';
          const _fieldSummary = _auditFields.length <= 3
            ? _auditFields.map(k => `${k}=${JSON.stringify(body[k])}`).join(', ')
            : `${_auditFields.slice(0, 2).map(k => `${k}=${JSON.stringify(body[k])}`).join(', ')} …+${_auditFields.length - 2} more`;
          await audit.log({
            actorId: actor.id, actorEmail: actor.email, actorRole: actor.role,
            action: `${table}.updated`,
            entityType: table, entityId: req.params.id,
            description: `${_actorName} set ${_fieldSummary}`,
            after: body, ip: req.ip, platform: 'admin',
          });
        }

        // Deposit confirmed → email + SMS the investor, once, on the transition
        // into completed. Gateway deposits never reach this route: payments.js
        // creates them already completed and sends their own notification.
        if (table === 'transactions' && _didCompleteNow &&
            updated.investor_id && updated.type === 'deposit') {
          const { rows: inv } = await pool.query('SELECT * FROM investors WHERE id = $1', [updated.investor_id]);
          if (inv[0]) {
            const gateway = updated.description?.includes('Paystack') ? 'Paystack'
                          : updated.description?.includes('Ozow')     ? 'Ozow'
                          : 'EFT';
            // Non-blocking, and independent of each other: this hook block runs
            // many more notifications after this one, and an awaited throw here
            // would skip all of them.
            await Promise.allSettled([
              emailService.sendDepositConfirmed(inv[0], updated.amount, updated.reference || updated.id, gateway)
                .catch(e => { console.error('[deposit email]', e.message); throw e; }),
              smsService.sendDepositConfirmed(inv[0].phone, inv[0].first_name, updated.amount)
                .catch(e => { console.error('[deposit sms]', e.message); throw e; }),
            ]);
          }
        }

        // Support ticket assigned → email the assigned user
        if (table === 'support_tickets' && body.assigned_to) {
          const { rows: assignedUser } = await pool.query(
            `SELECT first_name, last_name, email FROM users WHERE email = $1 AND is_active = true LIMIT 1`,
            [body.assigned_to]
          );
          if (assignedUser[0]) {
            const tktSubject = updated.subject || `Ticket #${updated.id}`;
            await emailService.sendTicketAssigned(assignedUser[0], {
              ticketId:     updated.id,
              subject:      tktSubject,
              investorName: updated.investor_name || updated.investor_id || 'An investor',
              category:     updated.category || '',
              priority:     updated.priority || 'normal',
            });
          }
        }

        // Leave request decided → email the staff member + log to activity feed
        if (table === 'leave_requests' && (body.status === 'approved' || body.status === 'rejected') && updated.employee_id) {
          const { rows: empRows } = await pool.query(
            'SELECT first_name, last_name, email FROM employees WHERE id = $1', [updated.employee_id]
          );
          const emp = empRows[0];
          if (emp && emp.email) {
            await emailService.sendLeaveOutcome(emp, {
              status:    body.status,
              leaveType: updated.leave_type,
              startDate: updated.start_date,
              endDate:   updated.end_date,
              days:      updated.days_requested,
              reviewedBy: updated.approved_by || (actor.firstName ? `${actor.firstName} ${actor.lastName || ''}`.trim() : null),
            });
          }
          const approved = body.status === 'approved';
          await pool.query(
            `INSERT INTO activity_feed (id, employee_id, type, title, body, icon, color, is_public, created_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,false,NOW())
             ON CONFLICT (id) DO NOTHING`,
            [
              `ACT-LVOUT-${updated.id}`,
              updated.employee_id,
              approved ? 'leave_approved' : 'leave_rejected',
              `Leave ${approved ? 'approved' : 'declined'} — ${(updated.leave_type || 'leave').replace(/_/g, ' ')}`,
              `${updated.days_requested || ''} day(s) · ${updated.start_date || ''} – ${updated.end_date || ''}`,
              approved ? 'fa-calendar-check' : 'fa-calendar-xmark',
              approved ? '#22c55e' : '#ef4444',
            ]
          );
        }

        // Support ticket response → email investor (skip internal admin-only categories)
        const _skipResponseEmail = ['bank_verification', 'fica_submission', 'fica'].includes(updated.category);
        if (table === 'support_tickets' && body.admin_response && updated.investor_id && !_skipResponseEmail) {
          const { rows: inv } = await pool.query('SELECT * FROM investors WHERE id = $1', [updated.investor_id]);
          if (inv[0]) {
            await emailService.sendTicketResponse(inv[0], {
              subject:       updated.subject,
              adminResponse: updated.admin_response,
            });
          }
        }

        // Investment paid out → email + SMS investor
        if (table === 'investments' && body.status === 'paid_out' && updated.investor_id) {
          const { rows: inv } = await pool.query('SELECT * FROM investors WHERE id = $1', [updated.investor_id]);
          if (inv[0]) {
            const poolName = updated.pool_name || updated.pool_id || 'your investment';
            await emailService.sendInvestmentMatured(inv[0], {
              poolName,
              amount:       updated.amount,
              actualReturn: updated.actual_return || 0,
            });
            await smsService.sendMaturityAlert(inv[0].phone, inv[0].first_name, updated.amount, poolName);
          }
        }

        // Withdrawal completed → email + SMS investor
        if (table === 'transactions' && body.status === 'completed' && updated.type === 'withdrawal' && updated.investor_id) {
          const { rows: inv } = await pool.query('SELECT * FROM investors WHERE id = $1', [updated.investor_id]);
          if (inv[0]) {
            await emailService.sendWithdrawalProcessed(inv[0], {
              amount:    updated.amount,
              reference: updated.reference || updated.id,
              bankName:  inv[0].bank_name,
            });
            await smsService.sendWithdrawalProcessed(inv[0].phone, inv[0].first_name, updated.amount);
          }
        }

        // Withdrawal rejected → email + SMS investor (wallet already refunded before response)
        if (table === 'transactions' && body.status === 'rejected' && updated.type === 'withdrawal' && updated.investor_id && _withdrawalRefundDone) {
          const { rows: inv } = await pool.query('SELECT * FROM investors WHERE id = $1', [updated.investor_id]);
          if (inv[0]) {
            await emailService.sendWithdrawalRejected(inv[0], {
              amount:    updated.amount,
              reference: updated.reference || updated.id,
              reason:    updated.description,
            });
            await smsService.sendWithdrawalRejected(inv[0].phone, inv[0].first_name, updated.amount);
          }
        }

        // Bank account approved → email investor
        if (table === 'investors' && body.bank_account_status === 'approved') {
          await emailService.sendBankAccountApproved(updated, {
            bankName:      updated.bank_name,
            accountNumber: updated.bank_account_number,
          });
        }

        // FICA status approved → only allow if all 3 required docs are approved.
        // bank_statement is treated as equivalent to proof_of_bank (supports migrated clients).
        if (table === 'investors' && body.fica_status === 'approved') {
          const REQUIRED_DOCS = ['id_document', 'proof_of_address', 'proof_of_bank'];
          const BANK_ALIASES   = ['proof_of_bank', 'bank_statement'];
          const { rows: approvedDocs } = await pool.query(
            `SELECT DISTINCT doc_type FROM kyc_documents
             WHERE investor_id = $1 AND status = 'approved'
               AND doc_type = ANY($2)`,
            [req.params.id, [...REQUIRED_DOCS, ...BANK_ALIASES]]
          );
          const approvedSet = new Set(approvedDocs.map(d => d.doc_type));
          // bank_statement satisfies the proof_of_bank requirement
          const hasBankDoc = BANK_ALIASES.some(t => approvedSet.has(t));
          const allApproved = approvedSet.has('id_document') && approvedSet.has('proof_of_address') && hasBankDoc;
          if (!allApproved) {
            const missing = [];
            if (!approvedSet.has('id_document'))    missing.push('id_document');
            if (!approvedSet.has('proof_of_address')) missing.push('proof_of_address');
            if (!hasBankDoc)                         missing.push('proof_of_bank or bank_statement');
            return res.status(400).json({
              error: `Cannot approve FICA: the following required documents are not yet approved: ${missing.join(', ')}.`,
            });
          }
          await pool.query(
            `UPDATE investors
                SET fica_approved_at = COALESCE(fica_approved_at, NOW()),
                    kyc_status       = 'approved',
                    status           = CASE WHEN status IN ('pending','pending_fica','fica_submitted') THEN 'active' ELSE status END,
                    updated_at       = NOW()
              WHERE id = $1`,
            [req.params.id]
          ).catch(() => {});
        }

        // KYC document approved → promote investor FICA/KYC status once all 3 required docs are approved.
        // bank_statement is treated as equivalent to proof_of_bank (supports migrated clients).
        if (table === 'kyc_documents' && body.status === 'approved' && updated.investor_id) {
          const BANK_ALIASES = ['proof_of_bank', 'bank_statement'];
          const { rows: approvedDocs } = await pool.query(
            `SELECT DISTINCT doc_type FROM kyc_documents
             WHERE investor_id = $1 AND status = 'approved'
               AND doc_type = ANY($2)`,
            [updated.investor_id, ['id_document', 'proof_of_address', ...BANK_ALIASES]]
          );
          const approvedSet = new Set(approvedDocs.map(d => d.doc_type));
          const hasBankDoc  = BANK_ALIASES.some(t => approvedSet.has(t));
          const allApproved = approvedSet.has('id_document') && approvedSet.has('proof_of_address') && hasBankDoc;
          const _docLabel = (updated.doc_type || 'document').replace(/_/g, ' ');

          /* One transaction for everything an approval changes.

             These were separate queries, each with .catch(() => {}). Any one of
             them could fail and leave the rest applied with nobody told: the
             document approved while the support ticket stayed open, or the
             investor promoted while the ticket said nothing. "Approved here but
             not there" was a normal outcome, not an edge case.

             Now they commit together or not at all, and a failure is logged
             rather than swallowed. Every statement is idempotent, so re-running
             an approval repairs a record rather than corrupting it. */
          const kycClient = await pool.connect();
          try {
            await kycClient.query('BEGIN');

            // Note the individual doc approval on any open KYC/FICA ticket.
            await kycClient.query(
              `UPDATE support_tickets
                  SET admin_response = CASE
                        WHEN admin_response IS NULL OR admin_response = ''
                          THEN $2
                        ELSE admin_response || E'\n' || $2
                      END,
                      updated_at = NOW()
                WHERE investor_id = $1
                  AND ${KYC_TICKET_OPEN}
                  AND ${KYC_TICKET_MATCH}`,
              [updated.investor_id, `[System] KYC document approved: ${_docLabel} — ${new Date().toLocaleDateString('en-ZA')}`]
            );

            if (allApproved) {
              /* COALESCE, not `fica_status != 'approved'`.
                 fica_status was added by an ALTER with DEFAULT 'pending', and a
                 default only applies to new rows — every investor predating that
                 migration holds NULL. `NULL != 'approved'` is NULL, which is not
                 true, so those investors were never promoted however many
                 documents were approved. They still received the approval email,
                 because that runs outside this statement. */
              await kycClient.query(
                `UPDATE investors
                    SET fica_status       = 'approved',
                        kyc_status        = 'approved',
                        status            = CASE WHEN status IN ('pending','pending_fica','fica_submitted') THEN 'active' ELSE status END,
                        fica_approved_at  = COALESCE(fica_approved_at, NOW()),
                        updated_at        = NOW()
                  WHERE id = $1 AND COALESCE(fica_status, '') <> 'approved'
                    AND ${require('../services/ficaReview').noOpenReviewSql('investors')}`,
                [updated.investor_id]
              );

              // Auto-resolve all open KYC/FICA support tickets — no need to approve twice
              await kycClient.query(
                `UPDATE support_tickets
                    SET status         = 'resolved',
                        admin_response = CASE
                          WHEN admin_response IS NULL OR admin_response = ''
                            THEN $2
                          ELSE admin_response || E'\n' || $2
                        END,
                        responded_at   = NOW(),
                        updated_at     = NOW()
                  WHERE investor_id = $1
                    AND ${KYC_TICKET_OPEN}
                    AND ${KYC_TICKET_MATCH}`,
                [updated.investor_id, '[System] All KYC/FICA documents have been verified and approved. Account is now active.']
              );
            }

            await kycClient.query('COMMIT');
          } catch (kycErr) {
            await kycClient.query('ROLLBACK').catch(() => {});
            // Loud, because the alternative is a record that disagrees with
            // itself and no way to know which approvals need redoing.
            console.error(`[kyc] approval side effects failed for ${updated.investor_id} (doc ${updated.id}):`, kycErr.message);
          } finally {
            kycClient.release();
          }

          /* The email is sent only after the record actually says approved —
             it used to go out even when the promote had silently done nothing. */
          if (allApproved) {
            const { rows: inv } = await pool.query(
              `SELECT * FROM investors WHERE id = $1 AND fica_status = 'approved'`,
              [updated.investor_id]
            );
            if (inv[0]) await emailService.sendKycApproved(inv[0]).catch(e =>
              console.error('[kyc] approval email failed:', e.message));
          }
        }

        /* A GROUP's documents follow the group's own rule — constitution,
           bank proof and enough signatories' IDs — written once in
           services/stokvelDocuments. Rejecting one puts a group that was
           under review back to pending, so its checklist asks again. */
        if (table === 'kyc_documents' && updated.sub_account_id && /^stokvel_/.test(String(updated.doc_type || ''))
            && (body.status === 'approved' || body.status === 'rejected')) {
          try {
            const outcome = await require('../services/stokvelDocuments').afterReview(pool, updated.sub_account_id);
            if (outcome === 'approved') {
              const { rows: [g] } = await pool.query('SELECT name, parent_investor_id FROM sub_accounts WHERE id=$1', [updated.sub_account_id]);
              const { rows: [owner] } = await pool.query('SELECT * FROM investors WHERE id=$1', [g && g.parent_investor_id]);
              if (owner) await emailService.sendSubAccountFicaApproved(owner, { saName: g.name }).catch(() => {});
            }
          } catch (e) { console.error('[tables] group document review hook failed:', e.message); }
        }

        // Sub-account KYC document approved → check if sub-account is now fully FICA-verified
        if (table === 'kyc_documents' && body.status === 'approved' && updated.sub_account_id) {
          const saId = updated.sub_account_id;
          const { rows: saDocs } = await pool.query(
            `SELECT doc_type FROM kyc_documents WHERE sub_account_id=$1 AND status='approved' AND doc_type='id_document' LIMIT 1`,
            [saId]
          );
          const { rows: saRows } = await pool.query('SELECT * FROM sub_accounts WHERE id=$1', [saId]);
          const sa = saRows[0];
          if (sa && saDocs.length > 0 && sa.sa_bank_status === 'approved' && sa.kyc_status !== 'approved') {
            await pool.query(`UPDATE sub_accounts SET kyc_status='approved', updated_at=NOW() WHERE id=$1`, [saId]);
            const { rows: invRows } = await pool.query('SELECT * FROM investors WHERE id=$1', [sa.parent_investor_id]);
            if (invRows[0]) await emailService.sendSubAccountFicaApproved(invRows[0], { saName: sa.name }).catch(() => {});
          }
        }

        // Sub-account bank status approved → check if sub-account is now fully FICA-verified
        if (table === 'sub_accounts' && body.sa_bank_status === 'approved') {
          const saId = req.params.id;
          const { rows: saDocs } = await pool.query(
            `SELECT doc_type FROM kyc_documents WHERE sub_account_id=$1 AND status='approved' AND doc_type='id_document' LIMIT 1`,
            [saId]
          );
          if (saDocs.length > 0) {
            const { rows: saRows } = await pool.query('SELECT * FROM sub_accounts WHERE id=$1', [saId]);
            const sa = saRows[0];
            if (sa && sa.kyc_status !== 'approved') {
              await pool.query(`UPDATE sub_accounts SET kyc_status='approved', updated_at=NOW() WHERE id=$1`, [saId]);
              const { rows: invRows } = await pool.query('SELECT * FROM investors WHERE id=$1', [sa.parent_investor_id]);
              if (invRows[0]) await emailService.sendSubAccountFicaApproved(invRows[0], { saName: sa.name }).catch(() => {});
            }
          }
        }

        // KYC document rejected → email investor with reason from notes
        if (table === 'kyc_documents' && body.status === 'rejected' && updated.investor_id) {
          const { rows: inv } = await pool.query('SELECT * FROM investors WHERE id = $1', [updated.investor_id]);
          if (inv[0]) await emailService.sendKycRejected(inv[0], { notes: updated.notes });
        }

        // Pool opened or activated → notify waitlisted investors
        if (table === 'investment_pools' && (body.status === 'active' || body.status === 'open') && updated.id) {
          (async () => {
            try {
              const { rows: waitlist } = await pool.query(
                `SELECT w.*, inv.email, inv.first_name, inv.last_name
                 FROM investment_waitlist w
                 JOIN investors inv ON inv.id = w.investor_id
                 WHERE w.pool_id = $1 AND w.notified = false`,
                [updated.id]
              );
              for (const entry of waitlist) {
                await emailService.sendWaitlistNotification(
                  { email: entry.email, first_name: entry.first_name, last_name: entry.last_name, id: entry.investor_id },
                  { poolName: updated.pool_name || updated.id }
                ).catch(e => console.error('[waitlist] email error:', e.message));
                await pool.query(
                  'UPDATE investment_waitlist SET notified = true, notified_at = NOW() WHERE id = $1',
                  [entry.id]
                );
              }
              console.log(`[waitlist] Notified ${waitlist.length} investors for pool ${updated.id}`);
            } catch (e) {
              console.error('[waitlist] notification error:', e.message);
            }
          })();
        }
      } catch (hookErr) {
        console.error('[email hook PATCH] error:', hookErr.message);
      }
    });

    // ── Push hooks (fire-and-forget) ──────────────────────────────────────
    setImmediate(async () => {
      try {
        const updated = rows[0];

        // Deposit confirmed → push
        if (table === 'transactions' && body.status === 'completed' && updated.type === 'deposit' && updated.investor_id) {
          await _sendPush(updated.investor_id, {
            title: 'Deposit confirmed',
            body:  `R${Number(updated.amount || 0).toLocaleString('en-ZA')} has been credited to your wallet.`,
            url:   '/portal/',
            tag:   'deposit.confirmed',
          });
        }

        // Investment paid out → push
        if (table === 'investments' && body.status === 'paid_out' && updated.investor_id) {
          await _sendPush(updated.investor_id, {
            title: 'Investment paid out',
            body:  `Your investment of R${Number(updated.amount || 0).toLocaleString('en-ZA')} has matured and been paid out.`,
            url:   '/portal/',
            tag:   'investment.paid_out',
          });
        }

        // KYC approved → push
        if (table === 'kyc_documents' && body.status === 'approved' && updated.investor_id) {
          await _sendPush(updated.investor_id, {
            title: 'KYC approved',
            body:  'Your identity document has been verified. You can now invest.',
            url:   '/portal/',
            tag:   'kyc.approved',
          });
        }

        // KYC rejected → push
        if (table === 'kyc_documents' && body.status === 'rejected' && updated.investor_id) {
          await _sendPush(updated.investor_id, {
            title: 'KYC document requires attention',
            body:  'One of your documents could not be verified. Please resubmit.',
            url:   '/portal/',
            tag:   'kyc.rejected',
          });
        }

        // Support ticket response → push
        if (table === 'support_tickets' && body.admin_response && updated.investor_id) {
          await _sendPush(updated.investor_id, {
            title: 'New response to your support ticket',
            body:  `A response has been added to your ticket: ${updated.subject || 'Support Request'}`,
            url:   '/portal/',
            tag:   'support.response',
          });
        }

        // Withdrawal completed → push
        if (table === 'transactions' && body.status === 'completed' && updated.type === 'withdrawal' && updated.investor_id) {
          await _sendPush(updated.investor_id, {
            title: 'Withdrawal processed',
            body:  `R${Number(updated.amount || 0).toLocaleString('en-ZA')} has been sent to your bank account.`,
            url:   '/portal/',
            tag:   'withdrawal.approved',
          });
        }

        // Withdrawal rejected → push
        if (table === 'transactions' && body.status === 'rejected' && updated.type === 'withdrawal' && updated.investor_id) {
          await _sendPush(updated.investor_id, {
            title: 'Withdrawal request declined',
            body:  `Your withdrawal of R${Number(updated.amount || 0).toLocaleString('en-ZA')} was declined. Funds returned to your wallet.`,
            url:   '/portal/',
            tag:   'withdrawal.rejected',
          });
        }
      } catch (hookErr) {
        console.error('[push hook PATCH] error:', hookErr.message);
      }
    });
  } catch (err) {
    console.error('[tables]', err);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

/* ─── DELETE /api/tables/:table/:id ─── */
router.delete('/:table/:id', requireAuth, validateTable, async (req, res) => {
  try {
    const table = req.params.table;
    const key   = req.tableKey;

    if (['users'].includes(table))
      return res.status(403).json({ error: `Use /api/users for table: ${table}` });
    if (['audit_events'].includes(table))
      return res.status(403).json({ error: 'Audit events are immutable.' });

    // Admin-only tables and investors/pools require admin/director role to delete
    if (
      (ADMIN_ONLY_TABLES.has(table) || ADMIN_WRITE_TABLES.has(table) ||
       ['investors','investment_pools'].includes(table)) &&
      !['admin','director','fund_manager'].includes(req.user.role)
    ) return res.status(403).json({ error: 'Forbidden — admin only.' });
    {
      const _staffRefusal = await clientRules.staffRecordRefusal(pool, req.user, table, 'DELETE', null, req.params.id);
      if (_staffRefusal) return res.status(_staffRefusal.status).json({ error: _staffRefusal.error });
    }

    /* This handler had no ownership test for a client at all: any signed-in
       client could delete any row of anybody's transactions, investments or
       documents. A client now deletes one thing — their own waitlist entry. */
    {
      const _refusal = await clientRules.guardDelete(pool, req.user, table, key, req.params.id);
      if (_refusal) return res.status(_refusal.status).json({ error: _refusal.error });
    }

    // Employee data isolation: staff can only delete their own rows
    if (req.user.empId && !['admin','director','fund_manager'].includes(req.user.role)) {
      if (EMPLOYEE_OWNED_COLS[table]) {
        const ownerCol = EMPLOYEE_OWNED_COLS[table];
        const { rows: ownerRows } = await pool.query(
          `SELECT ${ownerCol} FROM ${table} WHERE ${key} = $1`, [req.params.id]
        );
        if (!ownerRows[0] || ownerRows[0][ownerCol] !== req.user.empId) {
          return res.status(403).json({ error: 'Forbidden — you can only delete your own records.' });
        }
      }
    }

    const result = await pool.query(
      `DELETE FROM ${table} WHERE ${key} = $1`,
      [req.params.id]
    );
    if (result.rowCount === 0) return res.status(404).json({ error: 'Record not found.' });
    res.json({ success: true, deleted: req.params.id });

    // ── Audit log (fire-and-forget) ────────────────────────────────────────
    setImmediate(() => {
      const _actor = req.user || {};
      const _actorName = [_actor.firstName, _actor.lastName].filter(Boolean).join(' ').trim() || _actor.email || 'Admin';
      audit.log({
        actorId: _actor.id, actorEmail: _actor.email, actorRole: _actor.role,
        action: `${table}.deleted`,
        entityType: table, entityId: req.params.id,
        description: `${_actorName} deleted ${table}#${req.params.id}`,
        ip: req.ip, platform: 'admin',
      });
    });
  } catch (err) {
    console.error('[tables]', err);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

module.exports = router;
/* Exported so a check can exercise the redaction directly rather than
   asserting on the shape of the source. What matters is what a client is
   handed, and that is a question only the function can answer. */
module.exports.stripSensitive = stripSensitive;
module.exports.STRIP_COLS = STRIP_COLS;
