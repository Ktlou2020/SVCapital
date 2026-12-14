/* ═══════════════════════════════════════════════════════════
   What a client may do through /api/tables.

   WHY THIS EXISTS. On Saturday 13 December 2026, between 08:11 and 09:59
   SAST, one script on one data-centre address registered six clients and,
   with nothing but the ordinary token each registration returned:

     - PATCHed its own kyc_documents to status 'approved'. The platform
       emailed "Identity Verified — You're Ready to Invest", four times.
     - PATCHed its own investor record's bank_account_status to 'approved'.
       "Your bank account has been verified".
     - POSTed its own deposit, and PATCHed deposits to 'completed'. The
       handler credits the wallet when a deposit completes; it never asked
       who was completing it.
     - Requested withdrawals against the money that made, then PATCHed its
       own withdrawal to 'completed' with the amount changed from R50 to
       R50 000. "Withdrawal processed — R50 000,00 sent to your bank".
     - Read the users table: one response, 224 KB.

   No money left, because nothing on this platform pays a bank by itself. But
   eleven withdrawals sat in the approval queue, all of them the script's,
   all of them drawn on money that never arrived.

   THE CAUSE WAS THE SHAPE, NOT A LINE. The generic table API was open unless
   closed: any signed-in caller could read any table that was not on a list,
   and write any column that was not on another. Each hole found was added to
   a list — wallet_balance, fica_status, the credentials — and the next one
   was whatever nobody had thought of yet. `status` was never on it. Neither
   was DELETE: a client could delete any row of any client's transactions.

   SO IT IS TURNED ROUND. A client reaches only the tables named here, by
   only the methods named here, writing only the columns named here. The
   lists are what the client applications actually send — read off the
   portal and app source, not guessed — and anything else is refused, or
   dropped and logged so that a legitimate field nobody listed shows up in
   the log rather than as a silent loss.

   What a client can never do through this API, whatever is added later:
   decide anything. Approving, verifying, completing, rejecting and crediting
   are staff acts, and they stay with the roles that are accountable for
   them.
   ═══════════════════════════════════════════════════════════ */
'use strict';

const PRIVILEGED = new Set(['admin', 'director', 'fund_manager']);
const isPrivileged = role => PRIVILEGED.has(role);

/* ── Reading ─────────────────────────────────────────────────────────
   The first eight are scoped to the client's own rows by INVESTOR_COLS in
   routes/tables.js. The last three are the catalogue, the same for
   everybody. Nothing else: not users, not other people's waitlist entries,
   not the private-equity book, not platform settings. */
const CLIENT_READABLE = new Set([
  'investors', 'investments', 'transactions', 'kyc_documents',
  'maturity_instructions', 'support_tickets', 'sub_accounts', 'investment_waitlist',
  'investment_pools', 'products', 'product_faqs',
]);

/* ── The tables that hold a client's money and identity ──────────────
   No non-staff role writes these except as laid out below — not an adviser,
   not a member of staff without the Admin Console. */
const CLIENT_TABLES = new Set([
  'investors', 'investments', 'transactions', 'kyc_documents',
  'maturity_instructions', 'support_tickets', 'sub_accounts', 'investment_waitlist',
  'return_schedules', 'investor_allocations',
]);

/* ── Writing: table → method → the columns that may be sent ──────────
   Absent method = refused. Read off:
     js/portal-core.js, portal/js/portal.js, mobile/src/js/portal.js,
     signup.html, ifa/js/ifa.js */
const WRITABLE = {
  investors: {
    PATCH: ['first_name', 'last_name', 'phone', 'address', 'street_address', 'suburb',
            'postal_code', 'province', 'city', 'risk_profile', 'occupation', 'employer',
            'recurring_enabled', 'recurring_amount', 'recurring_product_type', 'recurring_day',
            'bank_name', 'bank_account_holder', 'bank_account_number', 'bank_branch_code',
            'bank_account_type', 'bank_account_status', 'bank_account_notes'],
  },
  sub_accounts: {
    POST:  ['id', 'parent_investor_id', 'account_type', 'name', 'status',
            'registration_number', 'vat_number', 'email', 'phone',
            'trust_number', 'trustee_name', 'stokvel_reg_number',
            'date_of_birth', 'id_number', 'relationship', 'savings_goal', 'savings_goal_label'],
    PATCH: ['name', 'savings_goal', 'savings_goal_label',
            'sa_bank_name', 'sa_bank_holder', 'sa_bank_number', 'sa_bank_branch',
            'sa_bank_type', 'sa_bank_status'],
  },
  transactions: {
    POST:  ['id', 'investor_id', 'investor_name', 'type', 'amount', 'status', 'reference',
            'description', 'pool_id', 'sub_account_id', 'transaction_date'],
  },
  kyc_documents: {
    POST:  ['id', 'investor_id', 'investor_name', 'sub_account_id', 'doc_type', 'doc_subtype',
            'status', 'file_url', 'file_name', 'file_data', 'notes', 'expiry_date'],
  },
  investments: {
    POST:  ['id', 'investor_id', 'pool_id', 'product_type', 'pool_name', 'amount',
            'annual_rate', 'expected_return', 'actual_return', 'status', 'start_date',
            'end_date', 'term_months', 'payout_option', 'maturity_instruction',
            'sub_account_id', 'authority_id', 'fee_inclusive', 'is_reinvestment'],
  },
  support_tickets: {
    POST:  ['id', 'investor_id', 'investor_name', 'investor_email', 'subject', 'message',
            'category', 'priority', 'status', 'proof_attached', 'proof_filename', 'file_url'],
    PATCH: ['message'],
  },
  investment_waitlist: {
    POST:   ['id', 'investor_id', 'pool_id'],
    DELETE: [],
  },
};

/* The only transactions a client records for themselves. A deposit they say
   they have made, which stays pending until staff see the money. The
   provider's fee on a card payment. And the ledger line that goes with an
   investment the investments path has already taken from their wallet.
   Never a withdrawal (that is /api/withdrawals/request, which checks the
   balance and holds it), a payout, a return, a bonus or an adjustment. */
const CLIENT_TXN_TYPES = new Set(['deposit', 'fee', 'investment']);

const refuse = (status, error) => ({ status, error });
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Johannesburg' }).format(new Date());

/* Whose rows these are. The token carries it; an older one may not, and the
   list handler has always fallen back to the users table for those. */
async function investorIdOf(db, user) {
  if (!user || user.role !== 'investor') return null;
  if (user.investorId) return user.investorId;
  if (!user.id) return null;
  const { rows } = await db.query('SELECT investor_id FROM users WHERE id = $1', [user.id]);
  return (rows[0] && rows[0].investor_id) || null;
}

/* A sub-account is the client's own, or a group they are an active member
   of. Whether a member may SPEND from a group is a different and stricter
   question, answered where the spending happens. */
async function mayUseSubAccount(db, subAccountId, investorId) {
  const { rows } = await db.query(
    `SELECT 1 FROM sub_accounts s
      WHERE s.id = $1
        AND (s.parent_investor_id = $2
             OR EXISTS (SELECT 1 FROM stokvel_members m
                         WHERE m.sub_account_id = s.id AND m.investor_id = $2
                           AND COALESCE(m.status, '') = 'active'))`,
    [subAccountId, investorId]);
  return rows.length > 0;
}

/* Keep the listed columns and say which were not. Dropped rather than
   refused: an old copy of the app in somebody's pocket may still send a
   column that has since been retired, and it should go on working. Logged,
   so that if the list is ever short of something real it is findable. */
function keepOnly(table, method, body) {
  const allowed = new Set(WRITABLE[table][method]);
  const dropped = [];
  for (const k of Object.keys(body)) {
    if (k === 'updated_at') continue;           // the handler sets it
    if (!allowed.has(k)) { dropped.push(k); delete body[k]; }
  }
  if (dropped.length) {
    console.warn(`[tables] ${method} ${table}: dropped column(s) a client may not write: ${dropped.join(', ')}`);
  }
  return dropped;
}

/* ── An adviser, and staff without the Admin Console ─────────────────
   Found in the review that followed the attack. An adviser's console asked
   for the whole investors table and filtered it in the browser to "my
   clients"; the server sent every client to any adviser who asked. Three
   tables were scoped to the adviser's clients and the rest were not — and
   an adviser token with no adviser record attached was scoped on none.

   An adviser reads their own clients, those clients' investments,
   transactions and tickets, the catalogue, and their own adviser record.
   Not identity documents, not sub-accounts, not anybody else's anything.

   A member of staff whose role is plain 'staff' has not been given the
   Admin Console — that grant is what makes somebody an admin — and nothing
   they use reads client tables through here. */
const ADVISER_READABLE = new Set([
  'investors', 'investments', 'transactions', 'support_tickets',
  'investment_pools', 'products', 'product_faqs', 'ifas',
]);
const NOT_FOR_PLAIN_STAFF = new Set([...CLIENT_TABLES, 'users', 'ifas', 'international_waitlist']);

function mayRead(user, table) {
  const role = user && user.role;
  if (isPrivileged(role)) return true;
  if (role === 'investor') return CLIENT_READABLE.has(table);
  if (role === 'ifa') return ADVISER_READABLE.has(table);
  return !NOT_FOR_PLAIN_STAFF.has(table);
}

/* Whose clients an adviser's are: those assigned on the adviser's record,
   and those whose own record names the adviser. No adviser record, no
   clients. */
async function adviserClients(db, user) {
  if (!user || !user.ifaId) return [];
  const { rows } = await db.query('SELECT assigned_clients FROM ifas WHERE id = $1', [user.ifaId]);
  const assigned = (rows[0] && Array.isArray(rows[0].assigned_clients)) ? rows[0].assigned_clients : [];
  const { rows: named } = await db.query('SELECT id FROM investors WHERE ifa_id = $1', [user.ifaId]);
  return [...new Set([...assigned, ...named.map(r => r.id)].filter(Boolean).map(String))];
}

/* ── A person's job, level, status, sign-in address and tools ──────────────
   The staff table could be written by an admin, a director or a fund
   manager, every column of it. So somebody granted the fund console could
   grant themselves the Director Panel, and an admin could make themselves a
   director: the list of tools a person holds IS their privilege, and it sat
   in a row they were allowed to edit.

   Those five columns, and creating or deleting a person, are a director's.
   Everything else on the row — the profile, the points, the documents —
   is written as before. A save that sends one of the five UNCHANGED is not
   a change and is let through, because whole-row saves do that. */
const STAFF_PRIVILEGE_COLS = ['role', 'level', 'status', 'email', 'app_access'];
const sameValue = (a, b) => JSON.stringify(a == null ? null : a) === JSON.stringify(b == null ? null : b);

async function staffRecordRefusal(db, user, table, method, body, id) {
  if (table !== 'employees') return null;
  if (user && user.role === 'director') return null;
  const no = refuse(403, 'Only a director can add or remove staff, or change a person\'s job, level, status, sign-in address or tools.');
  if (method === 'POST' || method === 'DELETE') return no;
  const touched = STAFF_PRIVILEGE_COLS.filter(c => body && Object.prototype.hasOwnProperty.call(body, c));
  if (!touched.length) return null;
  const { rows } = await db.query(`SELECT ${STAFF_PRIVILEGE_COLS.join(', ')} FROM employees WHERE id = $1`, [id]);
  if (!rows[0]) return null;                       // nothing to change; the route answers 404
  /* PUT here writes the columns it is sent and leaves the rest, exactly as
     PATCH does, so the same question answers both. */
  return touched.some(c => !sameValue(body[c], rows[0][c])) ? no : null;
}

/* Is this table/method open to this caller at all? */
function methodRefusal(user, table, method) {
  if (isPrivileged(user.role)) return null;
  if (user.role === 'investor') {
    if (!WRITABLE[table] || !WRITABLE[table][method]) {
      return refuse(403, 'That change is not available here. Please contact support if you need it made.');
    }
    return null;
  }
  /* An adviser raises tickets for their clients. Nothing else on a client's
     money or identity is written by a non-staff, non-client role. */
  if (CLIENT_TABLES.has(table) && !(table === 'support_tickets' && method === 'POST')) {
    return refuse(403, 'Forbidden.');
  }
  return null;
}

/**
 * Before an INSERT. Mutates `body`. Returns a refusal, or null to carry on.
 */
async function guardCreate(db, user, table, body) {
  const no = methodRefusal(user, table, 'POST');
  if (no) return no;
  if (isPrivileged(user.role) || user.role !== 'investor') return null;

  const me = await investorIdOf(db, user);
  if (!me) return refuse(403, 'No investor account is linked to this login.');
  keepOnly(table, 'POST', body);

  /* Every row a client creates is the client's own. */
  if (table === 'sub_accounts') body.parent_investor_id = me;
  else body.investor_id = me;

  if (body.sub_account_id && table !== 'investments') {
    /* investments has its own, stricter test: a mandate, for a group. */
    if (!(await mayUseSubAccount(db, body.sub_account_id, me))) {
      return refuse(403, 'That account is not yours to use.');
    }
  }

  if (table === 'transactions') {
    if (!CLIENT_TXN_TYPES.has(body.type)) {
      return refuse(403, body.type === 'withdrawal'
        ? 'Withdrawals are requested from the Wallet screen.'
        : 'That kind of transaction is recorded by SV Capital, not from here.');
    }
    const amount = Number(body.amount);
    if (!Number.isFinite(amount)) return refuse(400, 'amount must be a number.');
    /* Every type here carries its own direction, so the amount is the size
       of the thing and never negative — a negative "deposit" is a debit by
       another name. */
    if (!(amount > 0)) return refuse(400, 'amount must be greater than zero.');
    /* A deposit a client reports is a claim that money is on its way. It is
       pending until somebody at SV Capital has seen it arrive — whatever the
       request says. This one line is the wallet that was filled from
       nothing. */
    if (body.type === 'deposit') body.status = 'pending';
  }

  if (table === 'kyc_documents') {
    /* Uploaded, not reviewed. Review is a decision. */
    body.status = 'pending';
  }

  if (table === 'investments') {
    /* A new holding starts now, has earned nothing, and is paid for: the
       fee and the open-pool rule are skipped for a reinvestment, which is
       something the maturity job does and a client does not. A start date
       in the past would put years of solar anniversaries "due" the same
       night. */
    body.is_reinvestment = false;
    body.actual_return   = 0;
    body.status          = 'active';
    body.start_date      = today();
  }

  if (table === 'sub_accounts') body.status = 'active';
  if (table === 'support_tickets') body.status = 'open';
  return null;
}

/**
 * Before an UPDATE (PATCH). The caller has already checked the row is the
 * client's own. Mutates `body`. Returns a refusal, or null.
 */
async function guardUpdate(db, user, table, body) {
  const no = methodRefusal(user, table, 'PATCH');
  if (no) return no;
  if (isPrivileged(user.role) || user.role !== 'investor') return null;

  keepOnly(table, 'PATCH', body);

  /* Changing bank details puts them back in front of a person. The portal
     sends 'pending' itself; a caller that sends anything else, or nothing,
     gets the same answer. */
  if (table === 'investors') {
    const touchesBank = ['bank_name', 'bank_account_holder', 'bank_account_number',
                         'bank_branch_code', 'bank_account_type'].some(k => k in body);
    if (touchesBank) { body.bank_account_status = 'pending'; body.bank_account_notes = null; }
    else { delete body.bank_account_status; delete body.bank_account_notes; }
  }
  if (table === 'sub_accounts') {
    const touchesBank = ['sa_bank_name', 'sa_bank_holder', 'sa_bank_number',
                         'sa_bank_branch', 'sa_bank_type'].some(k => k in body);
    if (touchesBank) body.sa_bank_status = 'pending';
    else delete body.sa_bank_status;
  }

  if (!Object.keys(body).some(k => k !== 'updated_at')) {
    return refuse(400, 'Nothing in that request can be changed from here.');
  }
  return null;
}

/* PUT replaces a whole row. No client application uses it, and a whole-row
   write from a client is a whole row of things to get wrong. */
function guardReplace(user, table) {
  if (isPrivileged(user.role)) return null;
  if (user.role === 'investor' || CLIENT_TABLES.has(table)) {
    return refuse(403, 'That change is not available here. Please contact support if you need it made.');
  }
  return null;
}

/**
 * Before a DELETE. A client deletes one thing: their own place on a
 * waitlist. This handler had no ownership test at all for a client, so the
 * row is looked up here.
 */
async function guardDelete(db, user, table, key, id) {
  const no = methodRefusal(user, table, 'DELETE');
  if (no) return no;
  if (isPrivileged(user.role) || user.role !== 'investor') return null;

  const me = await investorIdOf(db, user);
  const { rows } = await db.query(`SELECT investor_id FROM ${table} WHERE ${key} = $1`, [id]);
  if (!me || !rows[0] || rows[0].investor_id !== me) return refuse(404, 'Record not found.');
  return null;
}

module.exports = {
  isPrivileged, mayRead, adviserClients, guardCreate, guardUpdate, guardReplace, guardDelete,
  CLIENT_READABLE, ADVISER_READABLE, CLIENT_TABLES, WRITABLE, CLIENT_TXN_TYPES,
  STAFF_PRIVILEGE_COLS, staffRecordRefusal,
};
