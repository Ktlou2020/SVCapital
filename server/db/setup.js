/* ═══════════════════════════════════════════════════════
   Auto-setup: runs migrate + seed on first boot if the
   users table is empty. Safe to call on every startup.
   ═══════════════════════════════════════════════════════ */
'use strict';

const pool   = require('./pool');
const bcrypt = require('bcryptjs');

/* ─── Full schema (same as migrate.js, inline so no child process needed) ─── */
const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email         TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'investor'
                  CHECK (role IN ('investor','admin','ifa','fund_manager','staff','director')),
  first_name    TEXT,
  last_name     TEXT,
  is_active     BOOLEAN DEFAULT true,
  created_at    TIMESTAMPTZ DEFAULT NOW(),
  updated_at    TIMESTAMPTZ DEFAULT NOW(),
  last_login    TIMESTAMPTZ,
  investor_id        TEXT,
  ifa_id             TEXT,
  staff_pin          TEXT,
  login_attempts     INT DEFAULT 0,
  login_locked_until TIMESTAMPTZ,
  last_login_ip      TEXT,
  last_login_at      TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS users_email_idx ON users(email);
CREATE INDEX IF NOT EXISTS users_role_idx  ON users(role);

CREATE TABLE IF NOT EXISTS investors (
  id                  TEXT PRIMARY KEY,
  first_name          TEXT, last_name TEXT, email TEXT, phone TEXT,
  id_number           TEXT, date_of_birth TEXT, province TEXT,
  address TEXT, occupation TEXT, employer TEXT,
  risk_profile        TEXT DEFAULT 'moderate',
  kyc_status          TEXT DEFAULT 'pending',
  status              TEXT DEFAULT 'active',
  wallet_balance      NUMERIC(18,2) DEFAULT 0,
  total_invested      NUMERIC(18,2) DEFAULT 0,
  total_returns       NUMERIC(18,2) DEFAULT 0,
  referral_code       TEXT, referred_by TEXT, ifa_id TEXT,
  date_joined         TIMESTAMPTZ DEFAULT NOW(),
  notes               TEXT,
  created_at          TIMESTAMPTZ DEFAULT NOW(),
  updated_at          TIMESTAMPTZ DEFAULT NOW()
);
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM investors WHERE email IS NULL LIMIT 1) THEN
    ALTER TABLE investors ALTER COLUMN email SET NOT NULL;
  END IF;
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE investors ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ;
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE investors ADD COLUMN IF NOT EXISTS street_address TEXT;
  ALTER TABLE investors ADD COLUMN IF NOT EXISTS suburb TEXT;
  ALTER TABLE investors ADD COLUMN IF NOT EXISTS postal_code TEXT;
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

/* nationality was read by the FICA cron and had never been created. Both of
   that job's queries name it, so both threw on their first statement and the
   nightly sweep — annual re-checks and first-deposit checks alike — had never
   verified a single investor. It reported "errors:0" while doing so, because
   the summary line sits outside the try.

   The default is South African: the signup form only asks for a nationality on
   the international path, so an investor who registered with an SA ID number
   has one by construction and no field to have answered. Step 16 backfills the
   international ones from what they did answer. */
DO $$ BEGIN
  ALTER TABLE insights ADD COLUMN IF NOT EXISTS hero_image TEXT;
  ALTER TABLE insights ADD COLUMN IF NOT EXISTS hero_alt   TEXT;
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE investors ADD COLUMN IF NOT EXISTS nationality TEXT DEFAULT 'South African';
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

/* What kind of client this is: individual, business, trust or group.

   NULLABLE WITH NO DEFAULT, deliberately. A default would backfill every
   existing row to 'individual' in one statement, which for an imported trust
   or company is a wrong answer written silently and permanently — and the
   next FICA run would verify it as a person. NULL is an open question
   somebody can see and close; 'individual' is an assertion nobody made.
   services/investorType.js carries the reasoning and the normaliser. */
DO $$ BEGIN
  ALTER TABLE investors ADD COLUMN IF NOT EXISTS investor_type TEXT;
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS investment_pools (
  id TEXT PRIMARY KEY, name TEXT NOT NULL,
  product_type TEXT NOT NULL, status TEXT DEFAULT 'open',
  target_amount NUMERIC(18,2) DEFAULT 0, raised_amount NUMERIC(18,2) DEFAULT 0,
  min_investment NUMERIC(18,2) DEFAULT 1000, max_investment NUMERIC(18,2),
  annual_rate NUMERIC(8,4) DEFAULT 0, term_months INT DEFAULT 6,
  start_date DATE, end_date DATE, description TEXT,
  risk_level TEXT DEFAULT 'medium', investor_count INT DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW()
);

DO $$ BEGIN
  ALTER TABLE investment_pools ADD COLUMN IF NOT EXISTS maturity_summary JSONB;
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS investments (
  id TEXT PRIMARY KEY,
  investor_id TEXT REFERENCES investors(id) ON DELETE CASCADE,
  pool_id TEXT REFERENCES investment_pools(id) ON DELETE SET NULL,
  amount NUMERIC(18,2) NOT NULL, status TEXT DEFAULT 'active',
  start_date DATE, end_date DATE,
  expected_return NUMERIC(18,2) DEFAULT 0, actual_return NUMERIC(18,2) DEFAULT 0,
  annual_rate NUMERIC(8,4) DEFAULT 0, product_type TEXT, term_months INT,
  payout_option TEXT DEFAULT 'reinvest', notes TEXT,
  -- The agreement this investment was made under. Written by the gate in
  -- tables.js as it claims the signature, so the link exists both ways.
  agreement_no TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS investments_investor_idx ON investments(investor_id);
CREATE INDEX IF NOT EXISTS investments_pool_idx     ON investments(pool_id);

CREATE TABLE IF NOT EXISTS transactions (
  id TEXT PRIMARY KEY,
  investor_id TEXT REFERENCES investors(id) ON DELETE CASCADE,
  type TEXT NOT NULL, amount NUMERIC(18,2) NOT NULL,
  status TEXT DEFAULT 'completed', reference TEXT, description TEXT,
  investment_id TEXT, pool_id TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS transactions_investor_idx ON transactions(investor_id);
CREATE INDEX IF NOT EXISTS idx_transactions_status ON transactions(status);
CREATE INDEX IF NOT EXISTS idx_transactions_investor_id ON transactions(investor_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_transactions_reference ON transactions(reference);

/* What is on file for one non-resident inflow.
 *
 * The process names four things to keep for every payment from abroad: the
 * payment confirmation or card record, FNB's inward BOP record, the signed
 * agreement and the FICA documents. They live in four different places and
 * nothing said whether a given payment had all four — so this is the record
 * that it was checked, by whom and when, per payment rather than per client.
 *
 * It is a TICK, not a file store. The documents themselves stay where they
 * already are; what did not exist was anywhere to say "this inflow is
 * complete", which is the thing an audit asks for.
 */
CREATE TABLE IF NOT EXISTS foreign_inflow_files (
  transaction_id TEXT NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
  item           TEXT NOT NULL,
  noted_by       TEXT,
  noted_email    TEXT,
  noted_at       TIMESTAMPTZ DEFAULT NOW(),
  PRIMARY KEY (transaction_id, item)
);
CREATE INDEX IF NOT EXISTS foreign_inflow_files_txn_idx ON foreign_inflow_files(transaction_id);

/* The achieved return for ONE YEAR of a pool's life, posted by a director.

   Solar distributes on each anniversary of an investment, so a seven-year
   pool closes out seven times, not once. investment_pools.actual_rate is a
   single figure for the whole term and cannot say what year three earned;
   this can. A year with no row here pays nothing and is reported as waiting —
   the same refusal the maturity engine makes when no rate has been posted,
   rather than paying a projection nobody has stood behind. */
CREATE TABLE IF NOT EXISTS pool_annual_returns (
  /* No foreign key, deliberately. CASCADE is how a factsheet died with the
     pool it was uploaded against, and this is the same shape of record: it is
     what a year was closed out at, and money was paid from it. A pool merge
     deletes the source pool, so CASCADE would destroy the evidence and
     RESTRICT would block the merge. The row outlives the pool instead, as the
     factsheets now do. */
  pool_id    TEXT NOT NULL,
  year_index INT  NOT NULL CHECK (year_index >= 1),
  rate       NUMERIC(8,4) NOT NULL CHECK (rate >= 0),
  note       TEXT,
  posted_by  TEXT,
  posted_at  TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  PRIMARY KEY (pool_id, year_index)
);
CREATE INDEX IF NOT EXISTS par_pool_idx ON pool_annual_returns(pool_id);


CREATE TABLE IF NOT EXISTS kyc_documents (
  id TEXT PRIMARY KEY,
  investor_id TEXT REFERENCES investors(id) ON DELETE CASCADE,
  doc_type TEXT NOT NULL, status TEXT DEFAULT 'pending',
  file_url TEXT, file_name TEXT, notes TEXT,
  reviewed_by TEXT, reviewed_at TIMESTAMPTZ,
  submitted_at TIMESTAMPTZ DEFAULT NOW(),
  created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS maturity_instructions (
  id TEXT PRIMARY KEY,
  investor_id TEXT REFERENCES investors(id) ON DELETE CASCADE,
  investment_id TEXT, instruction TEXT NOT NULL,
  amount NUMERIC(18,2), bank_account TEXT, bank_name TEXT,
  account_holder TEXT, account_number TEXT, branch_code TEXT,
  status TEXT DEFAULT 'pending', notes TEXT, processed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS support_tickets (
  id TEXT PRIMARY KEY,
  investor_id TEXT REFERENCES investors(id) ON DELETE CASCADE,
  subject TEXT NOT NULL, message TEXT,
  category TEXT DEFAULT 'general', priority TEXT DEFAULT 'medium',
  status TEXT DEFAULT 'open', assigned_to TEXT, response TEXT,
  responded_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS platform_settings (
  key TEXT PRIMARY KEY, value TEXT, description TEXT,
  updated_at TIMESTAMPTZ DEFAULT NOW()
);
/* The notice on a withdrawal, in hours. 48 by default: wallets bear
   interest and notice is what pays for it. Set it to 0 to go back to
   same-day, without a deploy. */
INSERT INTO platform_settings (key, value, description)
VALUES ('withdrawal_notice_hours', '48',
        'Hours between a withdrawal being requested and it becoming payable.')
ON CONFLICT (key) DO NOTHING;
/* Group resources that need a professional's sign-off before clients see
   them. Both start OFF. A translation reaches clients only when its code is
   listed here ('zu', 'st', or 'zu,st'), after a qualified translator has
   checked it; the templates are linked only once legal review has approved
   them. Until then a reviewer can still see each in place, marked draft. */
INSERT INTO platform_settings (key, value, description)
VALUES ('group_languages_live', '',
        'Group workspace translations released to clients, comma separated: zu (isiZulu), st (Sesotho). Empty until a qualified translator has reviewed them.')
ON CONFLICT (key) DO NOTHING;
/* The 30-day notice fund is OFF until finance and compliance have signed
   it off. While off, staff can set up the fund and post prices; groups see
   nothing and the client endpoints refuse. */
INSERT INTO platform_settings (key, value, description)
VALUES ('notice_fund_live', 'false',
        'Set to true to offer groups the 30-day notice fund. Leave false until finance and compliance have approved the fund, its documents and its pricing.')
ON CONFLICT (key) DO NOTHING;
INSERT INTO platform_settings (key, value, description)
VALUES ('group_templates_live', 'false',
        'Set to true once legal review has approved the group constitution and investment policy templates. Until then they are unlinked and marked draft.')
ON CONFLICT (key) DO NOTHING;

CREATE TABLE IF NOT EXISTS ifas (
  id TEXT PRIMARY KEY, first_name TEXT, last_name TEXT,
  email TEXT UNIQUE, phone TEXT, license_number TEXT, company_name TEXT,
  status TEXT DEFAULT 'active', commission_rate NUMERIC(6,4) DEFAULT 1.5,
  assigned_clients JSONB DEFAULT '[]', aum_managed NUMERIC(18,2) DEFAULT 0,
  date_joined TIMESTAMPTZ DEFAULT NOW(), notes TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS fund_runs (
  id TEXT PRIMARY KEY, run_name TEXT NOT NULL, product_type TEXT NOT NULL,
  status TEXT DEFAULT 'draft', principal_amount NUMERIC(18,2) DEFAULT 0,
  annual_rate NUMERIC(8,6) DEFAULT 0, term_days INT DEFAULT 183,
  start_date DATE, end_date DATE,
  gross_return NUMERIC(18,2) DEFAULT 0, management_fee NUMERIC(18,2) DEFAULT 0,
  performance_fee NUMERIC(18,2) DEFAULT 0, structuring_fee NUMERIC(18,2) DEFAULT 0,
  admin_fee NUMERIC(18,2) DEFAULT 0, total_fees NUMERIC(18,2) DEFAULT 0,
  net_return NUMERIC(18,2) DEFAULT 0, total_payout NUMERIC(18,2) DEFAULT 0,
  investor_count INT DEFAULT 0, notes TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS return_schedules (
  id TEXT PRIMARY KEY,
  fund_run_id TEXT REFERENCES fund_runs(id) ON DELETE CASCADE,
  investor_id TEXT REFERENCES investors(id) ON DELETE CASCADE,
  amount_invested NUMERIC(18,2), expected_return NUMERIC(18,2),
  gross_return NUMERIC(18,2), fees NUMERIC(18,2), net_return NUMERIC(18,2),
  expected_date DATE, status TEXT DEFAULT 'pending',
  paid_at TIMESTAMPTZ, notes TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW()
);

/* WHAT BROKE, AND WHETHER ANYBODY WAS TOLD.
 *
 * Every error on this platform went to console.error and nowhere else. The
 * Express handler logged a line and returned a 500; unhandledRejection
 * logged a stack; the FICA, maturity, payout, interest and recurring crons
 * each caught, logged and carried on. All of it landed in a log nobody
 * watches, so the first person to know a payout had failed was the client
 * whose money had not arrived.
 *
 * Recorded here instead, folded by FINGERPRINT — the same fault in a loop
 * is one incident with a count, not ten thousand emails. first_seen and
 * last_seen bracket it, notified_at throttles the telling, and resolved_at
 * is a person saying they have dealt with it.
 */
/* A CARD PAYMENT SOMEBODY IS TAKING BACK.
 *
 * The webhook handled charge.success and returned on everything else, so a
 * dispute, a refund or a reversal was dropped on the floor. Paystack takes
 * the money back from SV Capital either way; the client's wallet went on
 * showing the credit, and for a stokvel the contribution had already moved
 * into the group's pot and been shared across every member — so the pot held
 * money the platform no longer had, split between people who had done
 * nothing wrong.
 *
 * Every event that moves money the other way lands here first, whether or
 * not anything could be clawed back, so there is one place that answers
 * "what is being disputed and what did we do about it".
 */
CREATE TABLE IF NOT EXISTS payment_reversals (
  id TEXT PRIMARY KEY,
  /* Paystack's own id for the dispute or refund, so a later event about the
     same one updates rather than duplicates. */
  gateway_id TEXT UNIQUE,
  kind TEXT NOT NULL,                      -- dispute | refund | reversal
  reference TEXT NOT NULL,                 -- the ORIGINAL charge's reference
  investor_id TEXT REFERENCES investors(id) ON DELETE SET NULL,
  amount NUMERIC(18,2) NOT NULL,
  /* What we managed to take back, which is not always the whole amount:
     the money may already be invested or inside a stokvel's pot. */
  recovered NUMERIC(18,2) NOT NULL DEFAULT 0,
  shortfall NUMERIC(18,2) NOT NULL DEFAULT 0,
  /* Where it went, when it had already been spent. A stokvel is named here
     because clawing it back is a conversation with a committee, not a
     database write. */
  spent_on TEXT,
  sub_account_id TEXT,
  status TEXT NOT NULL DEFAULT 'open',     -- open | recovered | written_off | reversed_back
  gateway_status TEXT,
  opened_at TIMESTAMPTZ DEFAULT NOW(),
  resolved_at TIMESTAMPTZ,
  resolved_by TEXT,
  note TEXT,
  raw JSONB
);
CREATE INDEX IF NOT EXISTS payment_reversals_open_idx
  ON payment_reversals(opened_at DESC) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS payment_reversals_ref_idx ON payment_reversals(reference);

CREATE TABLE IF NOT EXISTS platform_incidents (
  id TEXT PRIMARY KEY,
  fingerprint TEXT NOT NULL UNIQUE,
  severity TEXT NOT NULL DEFAULT 'error',
  source TEXT,
  message TEXT NOT NULL,
  stack TEXT,
  context JSONB,
  occurrences INTEGER NOT NULL DEFAULT 1,
  first_seen TIMESTAMPTZ DEFAULT NOW(),
  last_seen TIMESTAMPTZ DEFAULT NOW(),
  notified_at TIMESTAMPTZ,
  resolved_at TIMESTAMPTZ,
  resolved_by TEXT
);
CREATE INDEX IF NOT EXISTS platform_incidents_open_idx
  ON platform_incidents(last_seen DESC) WHERE resolved_at IS NULL;

/* ATTEMPTED HACKS — what was refused, counted.
 *
 * Not a row per request: a scanner sends a thousand in five seconds. One row
 * per source (an IP address), kind of attempt, account and hour, with a
 * count and a few example requests. alert_id is NULL until the row has been
 * described in an email to the directors; the unique index is over the
 * unreported rows only, so evidence that arrives after an email starts a
 * fresh row and is reported in the next one rather than vanishing into a
 * row somebody has already read about. See services/attackAlerts. */
CREATE TABLE IF NOT EXISTS attack_attempts (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  kind TEXT NOT NULL,
  account TEXT NOT NULL DEFAULT '',
  bucket TIMESTAMPTZ NOT NULL,
  hits INTEGER NOT NULL DEFAULT 1,
  first_seen TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  samples JSONB NOT NULL DEFAULT '[]'::jsonb,
  user_agent TEXT,
  host TEXT,
  alert_id TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS attack_attempts_pending_uidx
  ON attack_attempts(source, kind, account, bucket) WHERE alert_id IS NULL;
CREATE INDEX IF NOT EXISTS attack_attempts_seen_idx ON attack_attempts(last_seen DESC);

/* Each email that was sent about them, so the next one can be spaced. */
CREATE TABLE IF NOT EXISTS attack_alerts (
  id TEXT PRIMARY KEY,
  sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  serious BOOLEAN NOT NULL DEFAULT false,
  sources INTEGER NOT NULL DEFAULT 0,
  score INTEGER NOT NULL DEFAULT 0,
  recipient TEXT,
  delivered BOOLEAN NOT NULL DEFAULT true,
  subject TEXT,
  body TEXT
);
/* daily: this email was the once-a-day summary of scans, not an alert about
   something aimed at the platform. It decides two things — whether today has
   had its summary yet, and what the spacing between urgent alerts is measured
   from. Added after the table was live, so it is an ALTER and not only a
   column above. */
ALTER TABLE attack_alerts ADD COLUMN IF NOT EXISTS daily BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS attack_alerts_sent_idx ON attack_alerts(sent_at DESC);

/* WHEN EACH UNATTENDED JOB LAST FINISHED.
 *
 * An error that is reported is the easy half. A cron that simply stops
 * running reports nothing at all: no exception, no log line, no incident —
 * just maturities that are never paid. So each job writes here when it
 * finishes, and anything overdue is surfaced as an incident of its own. */
CREATE TABLE IF NOT EXISTS job_heartbeats (
  job TEXT PRIMARY KEY,
  last_started_at TIMESTAMPTZ,
  last_finished_at TIMESTAMPTZ,
  last_error TEXT,
  last_duration_ms INTEGER,
  runs INTEGER NOT NULL DEFAULT 0,
  failures INTEGER NOT NULL DEFAULT 0,
  /* How long this job may go quiet before that is itself a fault. */
  max_silence_minutes INTEGER
);

CREATE TABLE IF NOT EXISTS audit_events (
  id TEXT PRIMARY KEY, event_type TEXT NOT NULL,
  entity_type TEXT, entity_id TEXT,
  user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  user_email TEXT, actor_role TEXT, description TEXT, ip_address TEXT, metadata JSONB,
  created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS audit_events_entity_idx ON audit_events(entity_type, entity_id);

CREATE TABLE IF NOT EXISTS investor_allocations (
  id TEXT PRIMARY KEY,
  fund_run_id TEXT REFERENCES fund_runs(id) ON DELETE CASCADE,
  investor_id TEXT REFERENCES investors(id) ON DELETE CASCADE,
  investment_id TEXT, amount NUMERIC(18,2), nav_share NUMERIC(10,6),
  gross_return NUMERIC(18,2), net_return NUMERIC(18,2), fees NUMERIC(18,2),
  status TEXT DEFAULT 'active',
  created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS fee_ledger (
  id TEXT PRIMARY KEY,
  fund_run_id TEXT REFERENCES fund_runs(id) ON DELETE CASCADE,
  fee_type TEXT NOT NULL, amount NUMERIC(18,2) NOT NULL,
  rate NUMERIC(8,6), basis TEXT, description TEXT, accrued_at DATE,
  status TEXT DEFAULT 'accrued',
  created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS fund_notifications (
  id TEXT PRIMARY KEY, type TEXT NOT NULL, title TEXT NOT NULL,
  message TEXT, entity_type TEXT, entity_id TEXT,
  is_read BOOLEAN DEFAULT false, priority TEXT DEFAULT 'medium',
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS cattle_costs (
  id TEXT PRIMARY KEY, cycle_id TEXT, category TEXT NOT NULL,
  amount NUMERIC(18,2) NOT NULL, description TEXT, date DATE,
  vendor TEXT, invoice_ref TEXT,
  per_animal NUMERIC(18,2), animals_count INT, status TEXT DEFAULT 'pending',
  created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS cattle_cycles (
  id TEXT PRIMARY KEY,
  batch_name TEXT, inv_no TEXT, invoice_date TIMESTAMPTZ,
  cycle_start_date TIMESTAMPTZ, end_date TIMESTAMPTZ, sale_date TIMESTAMPTZ,
  cycle_no TEXT, days_in_cycle INT, company TEXT,
  no_purchased INT DEFAULT 0, mortalities INT DEFAULT 0,
  no_live INT DEFAULT 0, no_sold INT DEFAULT 0, unsold_cattle INT DEFAULT 0,
  avg_cattle_cost NUMERIC(18,4), purchase_value NUMERIC(18,2),
  expected_sale_value NUMERIC(18,2), total_selling_price NUMERIC(18,2),
  selling_price_per_head NUMERIC(18,4), svc_standing_fee NUMERIC(18,2),
  net_return_pct NUMERIC(8,4), outstanding_invoice NUMERIC(18,2),
  invoice_paid TEXT DEFAULT 'Pending',
  status TEXT DEFAULT 'active', notes TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS cattle_cycles_status_idx ON cattle_cycles(status);

CREATE TABLE IF NOT EXISTS cattle_animals (
  id TEXT PRIMARY KEY,
  tag_number TEXT, batch_no TEXT, batch_name TEXT,
  cycle_id TEXT REFERENCES cattle_cycles(id) ON DELETE SET NULL,
  entry_mass NUMERIC(10,2), exit_mass NUMERIC(10,2), gender TEXT, breed TEXT,
  status TEXT DEFAULT 'active',
  mortality BOOLEAN DEFAULT false, mortality_date DATE, mortality_report TEXT,
  sale_value NUMERIC(18,2),
  sold BOOLEAN DEFAULT false, sale_batch TEXT, sale_date DATE,
  /* Whose animal this is, when it is not the batch's own company.
   *
   * A batch carries one company and some batches hold cattle belonging to
   * more than one, which there was nowhere to record: the header said one
   * thing and the truth was two.
   *
   * NULL MEANS "THE BATCH'S COMPANY", not "unknown". Every animal already
   * in the table belongs to whoever its batch says, so a null needs no
   * backfill and the totals are right the moment this ships. Allocating
   * stamps the exceptions; releasing them sets the column back to null.
   */
  company TEXT,
  company_set_at TIMESTAMPTZ,
  notes TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS cattle_animals_cycle_idx ON cattle_animals(cycle_id);
ALTER TABLE cattle_animals ADD COLUMN IF NOT EXISTS company        TEXT;
ALTER TABLE cattle_animals ADD COLUMN IF NOT EXISTS company_set_at TIMESTAMPTZ;
/* Only the allocated ones are ever looked up by company — the rest answer
   through their batch — so the index carries only those. */
CREATE INDEX IF NOT EXISTS cattle_animals_company_idx
  ON cattle_animals(company) WHERE company IS NOT NULL;

CREATE TABLE IF NOT EXISTS employees (
  id TEXT PRIMARY KEY, first_name TEXT NOT NULL, last_name TEXT NOT NULL,
  email TEXT UNIQUE NOT NULL, phone TEXT,
  role TEXT NOT NULL, level TEXT DEFAULT 'junior', department TEXT,
  status TEXT DEFAULT 'active', pin_hash TEXT, hire_date DATE, notes TEXT,
  permissions JSONB DEFAULT '{}',
  id_number TEXT, avatar_initials TEXT, avatar_color TEXT DEFAULT '#eda5ff',
  xp_points INT DEFAULT 0, streak_days INT DEFAULT 0,
  eva_weight NUMERIC(6,2) DEFAULT 1.0,
  base_salary NUMERIC(18,2) DEFAULT 0,
  bio TEXT, birth_date DATE,
  -- Banking
  bank_account_number TEXT, bank_name TEXT, bank_account_type TEXT,
  bank_branch_code TEXT, bank_account_holder TEXT, proof_of_banking_url TEXT,
  -- Emergency contact
  emergency_contact_name TEXT, emergency_contact_phone TEXT,
  -- Address
  address_line1 TEXT, address_line2 TEXT, address_city TEXT,
  address_province TEXT, address_postal_code TEXT,
  -- Documents
  proof_of_id_url TEXT,
  -- Employee number (unique, admin-assignable)
  employee_number TEXT UNIQUE,
  badges JSONB DEFAULT '[]', start_date DATE,
  pin_set BOOLEAN DEFAULT false,
  login_attempts INT DEFAULT 0, login_locked_until TIMESTAMPTZ,
  totp_secret TEXT, totp_enabled BOOLEAN DEFAULT false,
  created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS employees_email_idx ON employees(email);

-- Add missing columns to existing deployments (safe — IF NOT EXISTS equivalent)
DO $$ BEGIN
  BEGIN ALTER TABLE employees ADD COLUMN level TEXT DEFAULT 'junior'; EXCEPTION WHEN duplicate_column THEN NULL; END;
  BEGIN ALTER TABLE employees ADD COLUMN id_number TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
  BEGIN ALTER TABLE employees ADD COLUMN avatar_initials TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
  BEGIN ALTER TABLE employees ADD COLUMN avatar_color TEXT DEFAULT '#eda5ff'; EXCEPTION WHEN duplicate_column THEN NULL; END;
  BEGIN ALTER TABLE employees ADD COLUMN xp_points INT DEFAULT 0; EXCEPTION WHEN duplicate_column THEN NULL; END;
  BEGIN ALTER TABLE employees ADD COLUMN streak_days INT DEFAULT 0; EXCEPTION WHEN duplicate_column THEN NULL; END;
  BEGIN ALTER TABLE employees ADD COLUMN eva_weight NUMERIC(6,2) DEFAULT 1.0; EXCEPTION WHEN duplicate_column THEN NULL; END;
  BEGIN ALTER TABLE employees ADD COLUMN base_salary NUMERIC(18,2) DEFAULT 0; EXCEPTION WHEN duplicate_column THEN NULL; END;
  BEGIN ALTER TABLE employees ADD COLUMN bio TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
  BEGIN ALTER TABLE employees ADD COLUMN birth_date DATE; EXCEPTION WHEN duplicate_column THEN NULL; END;
  BEGIN ALTER TABLE employees ADD COLUMN bank_account_number TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
  BEGIN ALTER TABLE employees ADD COLUMN badges JSONB DEFAULT '[]'; EXCEPTION WHEN duplicate_column THEN NULL; END;
  BEGIN ALTER TABLE employees ADD COLUMN start_date DATE; EXCEPTION WHEN duplicate_column THEN NULL; END;
  -- PIN setup columns
  BEGIN ALTER TABLE employees ADD COLUMN pin_set BOOLEAN DEFAULT false; EXCEPTION WHEN duplicate_column THEN NULL; END;
  BEGIN ALTER TABLE employees ADD COLUMN login_attempts INT DEFAULT 0; EXCEPTION WHEN duplicate_column THEN NULL; END;
  BEGIN ALTER TABLE employees ADD COLUMN login_locked_until TIMESTAMPTZ; EXCEPTION WHEN duplicate_column THEN NULL; END;
  -- TOTP 2FA columns. The staff login IS Google Authenticator: /auth/staff-token
  -- takes a code, not a PIN, and issues no session to an account where
  -- totp_enabled is false — such an account can only enrol.
  BEGIN ALTER TABLE employees ADD COLUMN totp_secret TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
  BEGIN ALTER TABLE employees ADD COLUMN totp_enabled BOOLEAN DEFAULT false; EXCEPTION WHEN duplicate_column THEN NULL; END;
  -- The last 30-second counter this secret spent, so a code cannot be replayed for
  -- the rest of its ~90s validity window. Nullable: never enrolled spends nothing.
  BEGIN ALTER TABLE employees ADD COLUMN totp_last_counter BIGINT; EXCEPTION WHEN duplicate_column THEN NULL; END;
  -- The staff half of session revocation; see users.sessions_valid_from.
  BEGIN ALTER TABLE employees ADD COLUMN sessions_valid_from TIMESTAMPTZ; EXCEPTION WHEN duplicate_column THEN NULL; END;
  -- The one-time setup code a member of staff who has never chosen a PIN uses
  -- to begin enrolment. It replaced "the last four digits of your ID number",
  -- which is not a secret: it is on a document other people hold copies of.
  -- Held as a hash, with an expiry, and with where it came from — emailed on
  -- request, issued by an admin, or written by a seed — because a code an
  -- admin read out over the phone must not be overwritten by somebody else
  -- pressing "send me a code".
  BEGIN ALTER TABLE employees ADD COLUMN setup_code_hash TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
  BEGIN ALTER TABLE employees ADD COLUMN setup_code_expires TIMESTAMPTZ; EXCEPTION WHEN duplicate_column THEN NULL; END;
  BEGIN ALTER TABLE employees ADD COLUMN setup_code_source TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
  BEGIN ALTER TABLE employees ADD COLUMN setup_code_sent_at TIMESTAMPTZ; EXCEPTION WHEN duplicate_column THEN NULL; END;
  -- Banking detail columns
  BEGIN ALTER TABLE employees ADD COLUMN bank_name TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
  BEGIN ALTER TABLE employees ADD COLUMN bank_account_type TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
  BEGIN ALTER TABLE employees ADD COLUMN bank_branch_code TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
  BEGIN ALTER TABLE employees ADD COLUMN bank_account_holder TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
  BEGIN ALTER TABLE employees ADD COLUMN proof_of_banking_url TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
  -- Emergency contact
  BEGIN ALTER TABLE employees ADD COLUMN emergency_contact_name TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
  BEGIN ALTER TABLE employees ADD COLUMN emergency_contact_phone TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
  -- Address
  BEGIN ALTER TABLE employees ADD COLUMN address_line1 TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
  BEGIN ALTER TABLE employees ADD COLUMN address_line2 TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
  BEGIN ALTER TABLE employees ADD COLUMN address_city TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
  BEGIN ALTER TABLE employees ADD COLUMN address_province TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
  BEGIN ALTER TABLE employees ADD COLUMN address_postal_code TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
  -- Documents & employee number
  BEGIN ALTER TABLE employees ADD COLUMN proof_of_id_url TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
  BEGIN ALTER TABLE employees ADD COLUMN employee_number TEXT UNIQUE; EXCEPTION WHEN duplicate_column THEN NULL; END;
  -- Per-individual app access (replaces role-based RBAC for staff app access)
  BEGIN ALTER TABLE employees ADD COLUMN app_access TEXT[]; EXCEPTION WHEN duplicate_column THEN NULL; END;
  BEGIN ALTER TABLE investment_pools ADD COLUMN partner_name TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
  BEGIN ALTER TABLE investment_pools ADD COLUMN actual_rate NUMERIC(8,4) DEFAULT 0; EXCEPTION WHEN duplicate_column THEN NULL; END;
  BEGIN ALTER TABLE investments ADD COLUMN pool_name TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
  BEGIN ALTER TABLE investments ADD COLUMN agreement_no TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
  BEGIN ALTER TABLE investments ADD COLUMN payout_date TIMESTAMPTZ; EXCEPTION WHEN duplicate_column THEN NULL; END;
  BEGIN ALTER TABLE investments ADD COLUMN maturity_alert_sent_at TIMESTAMPTZ; EXCEPTION WHEN duplicate_column THEN NULL; END;
  BEGIN ALTER TABLE investments ADD COLUMN maturity_3day_alert_sent_at TIMESTAMPTZ; EXCEPTION WHEN duplicate_column THEN NULL; END;
  -- Investor bank detail columns for wallet withdrawals
  BEGIN ALTER TABLE investors ADD COLUMN bank_name TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
  BEGIN ALTER TABLE investors ADD COLUMN bank_account_holder TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
  BEGIN ALTER TABLE investors ADD COLUMN bank_account_number TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
  BEGIN ALTER TABLE investors ADD COLUMN bank_branch_code TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
  BEGIN ALTER TABLE investors ADD COLUMN bank_account_type TEXT DEFAULT 'current'; EXCEPTION WHEN duplicate_column THEN NULL; END;
  BEGIN ALTER TABLE investors ADD COLUMN bank_account_status TEXT DEFAULT 'none'; EXCEPTION WHEN duplicate_column THEN NULL; END;
  BEGIN ALTER TABLE investors ADD COLUMN bank_account_notes TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
  BEGIN ALTER TABLE investors ADD COLUMN notes TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
  -- sub_account_id on transactions for sub-account deposits
  BEGIN ALTER TABLE transactions ADD COLUMN sub_account_id TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
  -- TOTP 2FA columns for users table
  BEGIN ALTER TABLE users ADD COLUMN totp_secret TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
  BEGIN ALTER TABLE users ADD COLUMN totp_enabled BOOLEAN DEFAULT false; EXCEPTION WHEN duplicate_column THEN NULL; END;
  -- When the key in use was put in place. Written from 21 December 2026 on
  -- and by nothing before, which is the point: two-factor ON with no date
  -- here is a key from when the portal sent setup secrets to an outside QR
  -- service, and that client is asked to replace it (totpResetDue, auth.js).
  -- NEVER backfill this column — a date on an old key says it is safe.
  BEGIN ALTER TABLE users ADD COLUMN totp_set_at TIMESTAMPTZ; EXCEPTION WHEN duplicate_column THEN NULL; END;
  -- When this client was written to about replacing that key. Claimed before
  -- the letter is sent, so each is written to once (services/totpReplaceNotice).
  BEGIN ALTER TABLE users ADD COLUMN totp_replace_emailed_at TIMESTAMPTZ; EXCEPTION WHEN duplicate_column THEN NULL; END;
  -- Login lockout and tracking columns for users table
  BEGIN ALTER TABLE users ADD COLUMN login_attempts INT DEFAULT 0; EXCEPTION WHEN duplicate_column THEN NULL; END;
  BEGIN ALTER TABLE users ADD COLUMN login_locked_until TIMESTAMPTZ; EXCEPTION WHEN duplicate_column THEN NULL; END;
  BEGIN ALTER TABLE users ADD COLUMN last_login_ip TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
  BEGIN ALTER TABLE users ADD COLUMN last_login_at TIMESTAMPTZ; EXCEPTION WHEN duplicate_column THEN NULL; END;
  -- Auto-maturity processing tracking
  BEGIN ALTER TABLE investments ADD COLUMN maturity_processed_at TIMESTAMPTZ; EXCEPTION WHEN duplicate_column THEN NULL; END;
  -- IFA commission invoice tracking
  BEGIN ALTER TABLE ifas ADD COLUMN last_invoice_date DATE; EXCEPTION WHEN duplicate_column THEN NULL; END;
  BEGIN ALTER TABLE ifas ADD COLUMN total_commission_paid NUMERIC(18,2) DEFAULT 0; EXCEPTION WHEN duplicate_column THEN NULL; END;
  -- Transaction columns used by portal investment flow and Paystack creditWallet
  BEGIN ALTER TABLE transactions ADD COLUMN transaction_date TIMESTAMPTZ; EXCEPTION WHEN duplicate_column THEN NULL; END;
  BEGIN ALTER TABLE transactions ADD COLUMN investor_name TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
  -- Maturity instruction on investments (used by maturity flow)
  BEGIN ALTER TABLE investments ADD COLUMN maturity_instruction TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
  -- TOTP + login tracking for users
  BEGIN ALTER TABLE users ADD COLUMN totp_temp_secret TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
  -- A session token issued BEFORE this moment is no longer honoured. It is how
  -- "sign out everywhere", a password reset and a deactivated account actually
  -- end a session: the token itself cannot be recalled, so the middleware asks
  -- this column on every request. NULL means nothing has ever been revoked.
  BEGIN ALTER TABLE users ADD COLUMN sessions_valid_from TIMESTAMPTZ; EXCEPTION WHEN duplicate_column THEN NULL; END;
  BEGIN ALTER TABLE users ADD COLUMN last_login_ip TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
  BEGIN ALTER TABLE users ADD COLUMN last_login_at TIMESTAMPTZ; EXCEPTION WHEN duplicate_column THEN NULL; END;
  -- TOTP + login tracking for investors
  BEGIN ALTER TABLE investors ADD COLUMN totp_secret TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
  BEGIN ALTER TABLE investors ADD COLUMN totp_temp_secret TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
  BEGIN ALTER TABLE investors ADD COLUMN totp_enabled BOOLEAN DEFAULT false; EXCEPTION WHEN duplicate_column THEN NULL; END;
  BEGIN ALTER TABLE investors ADD COLUMN last_login_ip TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
  BEGIN ALTER TABLE investors ADD COLUMN last_login_at TIMESTAMPTZ; EXCEPTION WHEN duplicate_column THEN NULL; END;
  BEGIN ALTER TABLE investors ADD COLUMN last_login TIMESTAMPTZ; EXCEPTION WHEN duplicate_column THEN NULL; END;
  -- Recurring investment columns for investors
  BEGIN ALTER TABLE investors ADD COLUMN recurring_amount NUMERIC(12,2) DEFAULT 0; EXCEPTION WHEN duplicate_column THEN NULL; END;
  BEGIN ALTER TABLE investors ADD COLUMN recurring_pool_id TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
  BEGIN ALTER TABLE investors ADD COLUMN recurring_enabled BOOLEAN DEFAULT false; EXCEPTION WHEN duplicate_column THEN NULL; END;
  BEGIN ALTER TABLE investors ADD COLUMN recurring_product_type TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
  BEGIN ALTER TABLE investors ADD COLUMN recurring_day INT DEFAULT 1; EXCEPTION WHEN duplicate_column THEN NULL; END;
  -- Auto wallet top-up (Paystack authorization-based recurring charge)
  BEGIN ALTER TABLE investors ADD COLUMN auto_topup_enabled BOOLEAN DEFAULT false; EXCEPTION WHEN duplicate_column THEN NULL; END;
  BEGIN ALTER TABLE investors ADD COLUMN auto_topup_amount NUMERIC(12,2); EXCEPTION WHEN duplicate_column THEN NULL; END;
  BEGIN ALTER TABLE investors ADD COLUMN auto_topup_day INT DEFAULT 1; EXCEPTION WHEN duplicate_column THEN NULL; END;
  -- When this investor last said "not now" to the automatic top-up offer made
  -- after a card deposit. Held server side rather than in the browser so
  -- declining it on a phone settles it on the laptop too, and so a cleared
  -- cache does not start the asking over.
  BEGIN ALTER TABLE investors ADD COLUMN auto_topup_prompt_dismissed_at TIMESTAMPTZ; EXCEPTION WHEN duplicate_column THEN NULL; END;
  -- Withdrawal notes column on transactions
  BEGIN ALTER TABLE transactions ADD COLUMN notes TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
  -- Investment pool capacity columns (Feature: waitlist)
  BEGIN ALTER TABLE investment_pools ADD COLUMN max_capacity NUMERIC(15,2) DEFAULT NULL; EXCEPTION WHEN duplicate_column THEN NULL; END;
  BEGIN ALTER TABLE investment_pools ADD COLUMN current_invested NUMERIC(15,2) DEFAULT 0; EXCEPTION WHEN duplicate_column THEN NULL; END;
  -- FICA re-verification tracking
  BEGIN ALTER TABLE investors ADD COLUMN fica_approved_at TIMESTAMPTZ; EXCEPTION WHEN duplicate_column THEN NULL; END;
  BEGIN ALTER TABLE investors ADD COLUMN fica_resubmit_requested_at TIMESTAMPTZ; EXCEPTION WHEN duplicate_column THEN NULL; END;
  -- Referral tracking on transactions
  BEGIN ALTER TABLE transactions ADD COLUMN referred_investor_id TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
  -- WHO MOVED THIS MONEY.
  -- A transaction row said what happened, to whom, and when, and never who
  -- did it. A staff member crediting a wallet, posting interest or settling a
  -- reconciliation left a row indistinguishable from one the client caused
  -- themselves, and that is the first question a dispute or a regulator asks
  -- of an FSP holding client money. It cannot be reconstructed afterwards,
  -- so every day without it was a day of unattributable movement.
  -- actor_kind is the one that matters: 'client', 'staff' or 'system', so a
  -- cron's work is never mistaken for a person's.
  BEGIN ALTER TABLE transactions ADD COLUMN actor_kind TEXT;  EXCEPTION WHEN duplicate_column THEN NULL; END;
  BEGIN ALTER TABLE transactions ADD COLUMN actor_id TEXT;    EXCEPTION WHEN duplicate_column THEN NULL; END;
  BEGIN ALTER TABLE transactions ADD COLUMN actor_email TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
  BEGIN ALTER TABLE transactions ADD COLUMN actor_role TEXT;  EXCEPTION WHEN duplicate_column THEN NULL; END;
  BEGIN ALTER TABLE transactions ADD COLUMN actor_ip TEXT;    EXCEPTION WHEN duplicate_column THEN NULL; END;
  -- Term sheet URL on investment pools
  BEGIN ALTER TABLE investment_pools ADD COLUMN term_sheet_url TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
  -- Fee management columns on investment pools
  BEGIN ALTER TABLE investment_pools ADD COLUMN management_fee_pct NUMERIC(8,4) DEFAULT 0; EXCEPTION WHEN duplicate_column THEN NULL; END;
  BEGIN ALTER TABLE investment_pools ADD COLUMN management_fee_frequency TEXT DEFAULT 'once'; EXCEPTION WHEN duplicate_column THEN NULL; END;
  BEGIN ALTER TABLE investment_pools ADD COLUMN operational_fee_pct NUMERIC(8,4) DEFAULT 0; EXCEPTION WHEN duplicate_column THEN NULL; END;
  BEGIN ALTER TABLE investment_pools ADD COLUMN operational_fee_frequency TEXT DEFAULT 'annual'; EXCEPTION WHEN duplicate_column THEN NULL; END;
  BEGIN ALTER TABLE investment_pools ADD COLUMN maturity_date DATE; EXCEPTION WHEN duplicate_column THEN NULL; END;
  -- Pool target type: 'amount' (raise to a goal amount) or 'date' (open until a closing date)
  BEGIN ALTER TABLE investment_pools ADD COLUMN target_type TEXT DEFAULT 'amount'; EXCEPTION WHEN duplicate_column THEN NULL; END;
  BEGIN ALTER TABLE investment_pools ADD COLUMN investment_start_date DATE; EXCEPTION WHEN duplicate_column THEN NULL; END;
  -- EVA tracking on investments (% of net-VAT management fee configured via platform_settings eva_rate)
  BEGIN ALTER TABLE investments ADD COLUMN is_reinvestment BOOLEAN DEFAULT false; EXCEPTION WHEN duplicate_column THEN NULL; END;
  BEGIN ALTER TABLE investments ADD COLUMN eva_amount NUMERIC(12,2) DEFAULT 0; EXCEPTION WHEN duplicate_column THEN NULL; END;
  -- System-generated tickets (AML checks etc — hidden from client view)
  BEGIN ALTER TABLE support_tickets ADD COLUMN is_system BOOLEAN DEFAULT false; EXCEPTION WHEN duplicate_column THEN NULL; END;
  -- Investor demographic fields for reporting
  BEGIN ALTER TABLE investors ADD COLUMN gender TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
  BEGIN ALTER TABLE investors ADD COLUMN heard_about_us TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
END $$;

-- One-time backfill: seed each EXISTING employee's individual app access from
-- their role/level so nobody loses access when access becomes per-individual.
-- Guarded by NOT EXISTS so it runs ONLY while the whole table is unseeded (the
-- initial migration). Once any employee has app_access set, this never runs
-- again — so employees added later keep app_access = NULL and are treated as
-- ['employee'] (My Dashboard only) until a director grants them more.
UPDATE employees SET app_access = CASE
  WHEN level = 'executive'                                   THEN ARRAY['employee','team','fund','admin','ifa','portal','director','accounting']
  WHEN role IN ('CEO','COO')                                 THEN ARRAY['employee','team','fund','admin','ifa','portal','director']
  WHEN role IN ('Operations Manager','Finance Manager','Tech Lead') THEN ARRAY['employee','team','fund','admin']
  WHEN role = 'Investment Analyst'                           THEN ARRAY['employee','team','fund']
  WHEN role IN ('Compliance Officer','Internal Audit')       THEN ARRAY['employee','admin']
  WHEN role = 'Client Relations'                             THEN ARRAY['employee','portal']
  WHEN role = 'Admin'                                        THEN ARRAY['employee','admin','accounting']
  ELSE ARRAY['employee']
END
WHERE app_access IS NULL
  AND NOT EXISTS (SELECT 1 FROM employees WHERE app_access IS NOT NULL);

CREATE TABLE IF NOT EXISTS compliance_calendar (
  id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::TEXT,
  title TEXT NOT NULL,
  description TEXT,
  due_date DATE NOT NULL,
  priority TEXT DEFAULT 'medium',
  status TEXT DEFAULT 'pending',
  created_by TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS investment_waitlist (
  id TEXT PRIMARY KEY,
  investor_id TEXT NOT NULL,
  pool_id TEXT NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  notified_at TIMESTAMPTZ,
  notified BOOLEAN DEFAULT false,
  UNIQUE(investor_id, pool_id)
);

/* Insight articles for the public site. Server-rendered at /insights so the
   WhatsApp crawler — which runs no JavaScript — can read the Open Graph tags
   off each article and build a preview card. A client-rendered list would
   share as a bare link. */
CREATE TABLE IF NOT EXISTS insights (
  id           TEXT PRIMARY KEY,
  slug         TEXT UNIQUE NOT NULL,
  title        TEXT NOT NULL,
  industry     TEXT NOT NULL,
  excerpt      TEXT NOT NULL,
  body         TEXT NOT NULL,
  author       TEXT,
  read_minutes INT DEFAULT 4,
  hero_colour  TEXT DEFAULT '#eda5ff',
  /* Either a data: URI uploaded through the console or an http(s) URL. Served
     back as real bytes at /insights/:slug/hero so og:image can point at a
     fetchable address — a share crawler cannot read a data: URI, so storing one
     and using it directly would give every article the generic card. */
  hero_image   TEXT,
  hero_alt     TEXT,
  published    BOOLEAN DEFAULT false,
  published_at TIMESTAMPTZ,
  created_at   TIMESTAMPTZ DEFAULT NOW(),
  updated_at   TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS insights_published_idx ON insights(published, published_at DESC);

CREATE TABLE IF NOT EXISTS investor_notes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  investor_id TEXT NOT NULL,
  admin_email TEXT NOT NULL,
  note TEXT NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS push_subscriptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  investor_id TEXT NOT NULL,
  subscription JSONB NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW()
);
DO $$ BEGIN
  ALTER TABLE push_subscriptions ADD COLUMN user_agent TEXT;
  EXCEPTION WHEN duplicate_column THEN NULL;
END $$;
DO $$ BEGIN
  ALTER TABLE push_subscriptions ADD COLUMN updated_at TIMESTAMPTZ DEFAULT NOW();
  EXCEPTION WHEN duplicate_column THEN NULL;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS push_subs_endpoint_idx ON push_subscriptions ((subscription->>'endpoint'));
CREATE INDEX IF NOT EXISTS push_subs_investor_idx ON push_subscriptions (investor_id);
DO $$ BEGIN
  ALTER TABLE push_subscriptions
    ADD CONSTRAINT push_subs_investor_fk
    FOREIGN KEY (investor_id) REFERENCES investors(id) ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object OR undefined_table THEN NULL;
END $$;

/* Paystack reusable card tokens for auto wallet top-up */
CREATE TABLE IF NOT EXISTS paystack_authorizations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  investor_id TEXT NOT NULL REFERENCES investors(id) ON DELETE CASCADE,
  authorization_code TEXT NOT NULL,
  email TEXT NOT NULL,
  card_type TEXT,
  last4 TEXT,
  exp_month TEXT,
  exp_year TEXT,
  bank TEXT,
  channel TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(investor_id)
);
CREATE INDEX IF NOT EXISTS paystack_auth_investor_idx ON paystack_authorizations (investor_id);

CREATE TABLE IF NOT EXISTS push_notifications_log (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  notification_type TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT,
  url TEXT,
  recipient_count INT DEFAULT 0,
  sent_by TEXT DEFAULT 'system',
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS payslips (
  id TEXT PRIMARY KEY,
  employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  pay_period TEXT NOT NULL,
  pay_date TEXT NOT NULL,
  basic_salary NUMERIC(18,2) DEFAULT 0,
  bonus NUMERIC(18,2) DEFAULT 0,
  other_earnings NUMERIC(18,2) DEFAULT 0,
  total_earnings NUMERIC(18,2) DEFAULT 0,
  tax NUMERIC(18,2) DEFAULT 0,
  uif_employee NUMERIC(18,2) DEFAULT 0,
  other_deductions NUMERIC(18,2) DEFAULT 0,
  total_deductions NUMERIC(18,2) DEFAULT 0,
  nett_pay NUMERIC(18,2) DEFAULT 0,
  uif_company NUMERIC(18,2) DEFAULT 0,
  ytd_taxable_earnings NUMERIC(18,2) DEFAULT 0,
  ytd_tax_paid NUMERIC(18,2) DEFAULT 0,
  ytd_taxable_company_contributions NUMERIC(18,2) DEFAULT 0,
  ytd_taxable_fringe_benefits NUMERIC(18,2) DEFAULT 0,
  ytd_provision_annual_bonus NUMERIC(18,2) DEFAULT 0,
  notes TEXT,
  generated_by TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS payslips_emp_idx ON payslips(employee_id);
CREATE UNIQUE INDEX IF NOT EXISTS payslips_emp_period_idx ON payslips(employee_id, pay_period);

CREATE TABLE IF NOT EXISTS employee_onboarding (
  id TEXT PRIMARY KEY,
  employee_id TEXT REFERENCES employees(id) ON DELETE CASCADE,
  status TEXT DEFAULT 'not_started',
  tasks_total INT DEFAULT 0, tasks_completed INT DEFAULT 0,
  welcome_message TEXT, assigned_buddy TEXT, notes TEXT,
  created_by TEXT, started_at TIMESTAMPTZ, completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS emp_onboarding_emp_idx ON employee_onboarding(employee_id);

CREATE TABLE IF NOT EXISTS employee_courses (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL, description TEXT,
  category TEXT DEFAULT 'general', level TEXT DEFAULT 'beginner',
  duration_minutes INT DEFAULT 30, xp_reward INT DEFAULT 100,
  is_required BOOLEAN DEFAULT false, is_active BOOLEAN DEFAULT true,
  modules JSONB DEFAULT '[]', thumbnail_url TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS course_progress (
  id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::TEXT,
  employee_id TEXT REFERENCES employees(id) ON DELETE CASCADE,
  course_id TEXT, status TEXT DEFAULT 'enrolled',
  current_module INT DEFAULT 1, modules_completed JSONB DEFAULT '[]',
  quiz_scores JSONB DEFAULT '[]', overall_quiz_score NUMERIC(6,2) DEFAULT 0,
  xp_earned INT DEFAULT 0, kpi_applied BOOLEAN DEFAULT false,
  started_at TIMESTAMPTZ, completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS course_progress_emp_idx ON course_progress(employee_id);

CREATE TABLE IF NOT EXISTS activity_feed (
  id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::TEXT,
  employee_id TEXT REFERENCES employees(id) ON DELETE CASCADE,
  type TEXT NOT NULL, title TEXT NOT NULL, body TEXT,
  icon TEXT, color TEXT, xp_shown INT DEFAULT 0,
  is_public BOOLEAN DEFAULT false,
  created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS activity_feed_emp_idx ON activity_feed(employee_id);

CREATE TABLE IF NOT EXISTS kpi_scores (
  id TEXT PRIMARY KEY,
  employee_id TEXT REFERENCES employees(id) ON DELETE CASCADE,
  period_month TEXT NOT NULL,
  revenue_contribution NUMERIC(6,2) DEFAULT 0,
  client_satisfaction NUMERIC(6,2) DEFAULT 0,
  task_completion_rate NUMERIC(6,2) DEFAULT 0,
  response_time_score NUMERIC(6,2) DEFAULT 0,
  compliance_score NUMERIC(6,2) DEFAULT 0,
  innovation_score NUMERIC(6,2) DEFAULT 0,
  team_collaboration NUMERIC(6,2) DEFAULT 0,
  attendance_score NUMERIC(6,2) DEFAULT 0,
  overall_score NUMERIC(6,2) DEFAULT 0,
  submitted_by TEXT, submitted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS kpi_scores_emp_idx ON kpi_scores(employee_id);

CREATE TABLE IF NOT EXISTS achievements (
  id TEXT PRIMARY KEY,
  employee_id TEXT REFERENCES employees(id) ON DELETE CASCADE,
  badge_id TEXT NOT NULL, badge_name TEXT, badge_icon TEXT,
  badge_color TEXT, category TEXT, description TEXT,
  xp_awarded INT DEFAULT 0,
  awarded_at TIMESTAMPTZ DEFAULT NOW(), awarded_by TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS achievements_emp_idx ON achievements(employee_id);

CREATE TABLE IF NOT EXISTS daily_checkins (
  id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::TEXT,
  employee_id TEXT REFERENCES employees(id) ON DELETE CASCADE,
  checkin_date DATE NOT NULL,
  mood TEXT, tasks_planned TEXT, tasks_completed TEXT, notes TEXT,
  xp_awarded INT DEFAULT 0, streak_contribution INT DEFAULT 1,
  created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(employee_id, checkin_date)
);
CREATE INDEX IF NOT EXISTS daily_checkins_emp_idx ON daily_checkins(employee_id);

CREATE TABLE IF NOT EXISTS leave_requests (
  id TEXT PRIMARY KEY,
  employee_id TEXT REFERENCES employees(id) ON DELETE CASCADE,
  leave_type TEXT NOT NULL, start_date DATE, end_date DATE,
  days_requested INT DEFAULT 1, reason TEXT,
  status TEXT DEFAULT 'pending',
  eva_impact_pct NUMERIC(6,2) DEFAULT 0,
  approved_by TEXT, approved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS leave_requests_emp_idx ON leave_requests(employee_id);

CREATE TABLE IF NOT EXISTS okrs (
  id TEXT PRIMARY KEY,
  employee_id TEXT REFERENCES employees(id) ON DELETE CASCADE,
  period_month TEXT, objective TEXT NOT NULL,
  kr1_text TEXT, kr2_text TEXT, kr3_text TEXT,
  kr1_progress NUMERIC(6,2) DEFAULT 0,
  kr2_progress NUMERIC(6,2) DEFAULT 0,
  kr3_progress NUMERIC(6,2) DEFAULT 0,
  kr1_target NUMERIC(6,2) DEFAULT 100,
  kr2_target NUMERIC(6,2) DEFAULT 100,
  kr3_target NUMERIC(6,2) DEFAULT 100,
  overall_progress NUMERIC(6,2) DEFAULT 0,
  kpi_dimension TEXT, kpi_boost_on_complete NUMERIC(6,2) DEFAULT 0,
  status TEXT DEFAULT 'active', manager_notes TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS okrs_emp_idx ON okrs(employee_id);

CREATE TABLE IF NOT EXISTS peer_feedback (
  id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::TEXT,
  from_employee_id TEXT REFERENCES employees(id) ON DELETE CASCADE,
  to_employee_id TEXT REFERENCES employees(id) ON DELETE CASCADE,
  type TEXT DEFAULT 'kudos', kpi_dimension TEXT, message TEXT,
  rating INT, is_public BOOLEAN DEFAULT true,
  period_month TEXT, xp_awarded INT DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS peer_feedback_to_idx   ON peer_feedback(to_employee_id);
CREATE INDEX IF NOT EXISTS peer_feedback_from_idx ON peer_feedback(from_employee_id);

CREATE TABLE IF NOT EXISTS pulse_surveys (
  id TEXT PRIMARY KEY,
  status TEXT DEFAULT 'active', week TEXT,
  q1 TEXT, q2 TEXT, q3 TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS pulse_responses (
  id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::TEXT,
  survey_id TEXT REFERENCES pulse_surveys(id) ON DELETE CASCADE,
  employee_id TEXT REFERENCES employees(id) ON DELETE CASCADE,
  week TEXT, r1 TEXT, r2 TEXT, r3 TEXT,
  enps INT, open_comment TEXT,
  submitted_at TIMESTAMPTZ DEFAULT NOW(), created_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(survey_id, employee_id)
);
CREATE INDEX IF NOT EXISTS pulse_responses_emp_idx ON pulse_responses(employee_id);

CREATE TABLE IF NOT EXISTS one_on_ones (
  id TEXT PRIMARY KEY,
  employee_id TEXT REFERENCES employees(id) ON DELETE CASCADE,
  manager_id TEXT, scheduled_date DATE,
  status TEXT DEFAULT 'scheduled',
  agenda TEXT, employee_notes TEXT, manager_notes TEXT,
  action_items JSONB DEFAULT '[]', mood_rating INT,
  topics TEXT[], next_date DATE,
  created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS one_on_ones_emp_idx ON one_on_ones(employee_id);

CREATE TABLE IF NOT EXISTS learning_paths (
  id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT,
  role_target TEXT,
  thumbnail_color TEXT DEFAULT '#eda5ff',
  thumbnail_icon TEXT DEFAULT 'fa-road',
  course_ids JSONB DEFAULT '[]',
  is_mandatory BOOLEAN DEFAULT false,
  deadline_days INT, xp_bonus INT DEFAULT 0, badge_reward TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS eva_periods (
  id TEXT PRIMARY KEY, period_month TEXT UNIQUE NOT NULL,
  total_aum NUMERIC(18,2) DEFAULT 0,
  gross_revenue NUMERIC(18,2) DEFAULT 0,
  operational_costs NUMERIC(18,2) DEFAULT 0,
  team_pool_pct NUMERIC(6,2) DEFAULT 50,
  team_pool_amount NUMERIC(18,2) DEFAULT 0,
  individual_split_pct NUMERIC(6,2) DEFAULT 60,
  status TEXT DEFAULT 'draft',
  created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS personal_notes (
  id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::TEXT,
  employee_id TEXT REFERENCES employees(id) ON DELETE CASCADE,
  title TEXT NOT NULL DEFAULT 'Untitled', content TEXT,
  pinned BOOLEAN DEFAULT false, is_private BOOLEAN DEFAULT true,
  created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS personal_notes_emp_idx ON personal_notes(employee_id);

/* Course generation is a job, not a request.

   Generating a three-module course takes Claude a minute or two. It used to be
   done inside the POST that asked for it, so the browser held a connection
   open for the whole thing and any proxy between the two could drop it — and
   when that happened the work was lost with no trace, which reads to the
   person who pressed the button exactly like a course that never generated.

   The row survives the connection AND the process: everything about the
   request is on it, so a job can be picked back up, reported on after a
   refresh, and reconciled after a restart. */
CREATE TABLE IF NOT EXISTS ai_course_jobs (
  id            TEXT PRIMARY KEY,
  employee_id   TEXT,
  requested_by  TEXT,
  title         TEXT NOT NULL,
  focus         TEXT,
  category      TEXT,
  difficulty    TEXT,
  kpi_dimension TEXT,
  role_target   TEXT,
  status        TEXT NOT NULL DEFAULT 'queued'
                  CHECK (status IN ('queued','running','done','failed')),
  /* What to show while it works — set by the worker as it goes, so the page
     reports where the job actually is rather than animating on a timer. */
  stage         TEXT,
  course_id     TEXT,
  error         TEXT,
  created_at    TIMESTAMPTZ DEFAULT NOW(),
  started_at    TIMESTAMPTZ,
  finished_at   TIMESTAMPTZ,
  updated_at    TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS ai_course_jobs_emp_idx ON ai_course_jobs(employee_id, created_at DESC);
CREATE INDEX IF NOT EXISTS ai_course_jobs_open_idx ON ai_course_jobs(status)
  WHERE status IN ('queued','running');

CREATE TABLE IF NOT EXISTS course_modules (
  id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::TEXT,
  course_id TEXT REFERENCES employee_courses(id) ON DELETE CASCADE,
  module_index INT NOT NULL DEFAULT 1, title TEXT NOT NULL,
  estimated_minutes INT DEFAULT 15, xp_reward INT DEFAULT 50,
  content TEXT, key_points JSONB DEFAULT '[]', quiz JSONB DEFAULT '[]',
  created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS course_modules_course_idx ON course_modules(course_id);

CREATE TABLE IF NOT EXISTS cattle_nav_settings (
  id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::TEXT,
  setting_key TEXT UNIQUE NOT NULL,
  setting_value TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW()
);

/* The beef market, as published rather than as we realised it.
 *
 * The report already carries OUR selling price per head, cycle by cycle. That
 * is a lagging figure from completed sales. This is the other half: the
 * weekly market price, so a director can see where the market went during the
 * month and what that does to the cattle still in the kraal.
 *
 * Every row says where it came from and how it got here. A price that was
 * keyed in by a person and a price that was fetched are both legitimate, but
 * they are not the same claim, and a board pack has to be able to say which
 * it is reading. captured_by is null for a fetch and names the person for a
 * manual entry.
 *
 * basis matters and is the easiest thing to get wrong: Class A and Class C are
 * CARCASS prices, a weaner calf is quoted LIVE. Multiplying a live weight by a
 * carcass price overstates the animal by the dressing percentage — about 43%.
 */
CREATE TABLE IF NOT EXISTS beef_market_prices (
  id            TEXT PRIMARY KEY DEFAULT gen_random_uuid()::TEXT,
  week_ending   DATE NOT NULL,
  category      TEXT NOT NULL,              -- class_a | class_c | weaner
  basis         TEXT NOT NULL,              -- carcass | live
  rand_per_kg   NUMERIC(10,2) NOT NULL,
  source        TEXT NOT NULL,              -- e.g. 'RPO weekly report'
  source_url    TEXT,
  captured_by   TEXT,                       -- null when fetched, the person's name when keyed in
  captured_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  notes         TEXT,
  UNIQUE (week_ending, category)
);
CREATE INDEX IF NOT EXISTS beef_market_prices_week_idx ON beef_market_prices(week_ending DESC);

/* Every attempt to fetch the published price, whether it worked or not.
 *
 * A fetcher that quietly stops working is worse than no fetcher: the report
 * keeps showing last month's price and nothing says the pipe has broken. So
 * each run writes a row — found, rejected, unreachable, or changed-page — and
 * the report shows when it last succeeded. Silence becomes visible.
 *
 * "rejected" is a success of a kind: the page was read, a number was found,
 * and it did not survive the checks. That is the fetcher refusing to publish
 * something it is not sure of, and it has to be distinguishable from the pipe
 * being down. */
CREATE TABLE IF NOT EXISTS beef_price_fetches (
  id          TEXT PRIMARY KEY DEFAULT gen_random_uuid()::TEXT,
  ran_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  outcome     TEXT NOT NULL,              -- stored | rejected | unreachable | no_match
  http_status INT,
  stored      INT NOT NULL DEFAULT 0,     -- how many prices were written
  detail      TEXT,                       -- why, in words a person can act on
  candidates  JSONB,                      -- what it saw, so a rejection can be diagnosed
  triggered_by TEXT                       -- null for the schedule, a name for a manual run
);
CREATE INDEX IF NOT EXISTS beef_price_fetches_ran_idx ON beef_price_fetches(ran_at DESC);

CREATE TABLE IF NOT EXISTS shortterm_loans (
  id TEXT PRIMARY KEY,
  business_name TEXT NOT NULL, business_reg TEXT,
  contact_name TEXT, contact_phone TEXT, loan_ref TEXT,
  amount_disbursed NUMERIC(18,2) DEFAULT 0,
  interest_rate NUMERIC(8,6) DEFAULT 0,
  interest_amount NUMERIC(18,2) DEFAULT 0,
  total_repayable NUMERIC(18,2) DEFAULT 0,
  partial_repayments NUMERIC(18,2) DEFAULT 0,
  status TEXT DEFAULT 'active',
  disbursement_date TIMESTAMPTZ, repayment_date TIMESTAMPTZ,
  actual_repayment_date TIMESTAMPTZ, notes TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS shortterm_loans_status_idx ON shortterm_loans(status);

/* ─── External trading facilities ─────────────────────────────────────
   Money SV Capital has placed in somebody else's operation, where the return
   is a SHARE of what that operation makes rather than interest on a loan.

   The Grain Co maize facility is the first: one bank account, two pools, and
   each load of maize bought and sold with the margin split between the pools
   by their capital on the day, then Pool A's share split again between Grain
   Co and us.

   WHY NOT shortterm_loans. That table holds one borrower, one principal and
   one repayment. A load written as a loan row would report a R120 000
   exposure per load — sixteen loads reading as R1.9m deployed — when the
   capital at risk is one figure for the whole facility. So a facility carries
   OUR capital, and the loads hang off it as activity, each reported with only
   our own share.

   THE FIGURES COME FROM A DOCUMENT WE DO NOT OWN: a published spreadsheet the
   operator maintains. So every row records where it came from and when it was
   read, and nothing here moves money, credits a wallet or feeds investor
   returns. It is a report. our_margin is NULL, never 0, while a load is
   unsettled — the margin is not split until the buyer pays, and zero would
   read as "earned nothing on it". */
CREATE TABLE IF NOT EXISTS stl_facilities (
  id              TEXT PRIMARY KEY,
  name            TEXT NOT NULL,
  partner_name    TEXT,
  /* Whose share we are reporting, and the column in the sheet that holds it.
     Named rather than assumed: the sheet calls it "SV Capital from Pool A
     (R)", and a facility with a different operator will call it something
     else. */
  our_name        TEXT NOT NULL DEFAULT 'SV Capital',
  our_column      TEXT NOT NULL,
  our_share_pct   NUMERIC(8,6),
  /* OUR capital in the facility, read from its investor register at sync.
     The one figure actually at risk, as against the sum of the loads. */
  our_capital     NUMERIC(18,2),
  /* WHERE THE CAPITAL CAME FROM. Grain Co is funded from the short-term
     investment product, which makes this facility's margin the money that
     BACKS what short-term investors are paid — not loose balance-sheet
     income. Recorded so the report can say so on its face.

     It is deliberately NOT a feed into the NAV engine or into investor
     payouts. Those are driven by the contracted rate on the product; this is
     an outside spreadsheet somebody edits by hand, and a hand-edited document
     must not move what a client is paid. Reconciling the two is a separate,
     deliberate step with the contracted rate in hand. */
  funded_from     TEXT,
  /* THE TARGET the capital in this facility has to earn, because it came from
     the short-term investment: 8% over 5 months. A TARGET, not a liability —
     a shortfall is a fact to act on, never a debt the facility owes. Held
     here rather than in code so it is a field to edit when the product's
     target moves, and read as a rate over a number of months rather than a
     monthly figure so there is nothing to compound by accident. */
  target_rate     NUMERIC(8,6),
  target_months   INT,
  /* When our capital went in — the day the target starts running. Read from
     the investor register at sync, earliest deposit still in. */
  capital_since   DATE,
  loads_url       TEXT,
  capital_url     TEXT,
  status          TEXT NOT NULL DEFAULT 'active'
                    CHECK (status IN ('active','closed')),
  notes           TEXT,
  last_synced_at  TIMESTAMPTZ,
  last_sync_by    TEXT,
  last_warnings   JSONB DEFAULT '[]',
  created_at      TIMESTAMPTZ DEFAULT NOW(),
  updated_at      TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS stl_facility_loads (
  id              TEXT PRIMARY KEY,
  facility_id     TEXT NOT NULL REFERENCES stl_facilities(id) ON DELETE CASCADE,
  load_ref        TEXT NOT NULL,
  date_bought     DATE,
  tons            NUMERIC(12,2),
  safax           NUMERIC(14,2),
  buy_price       NUMERIC(14,2),
  sell_price      NUMERIC(14,2),
  date_buyer_paid DATE,
  payout_date     DATE,
  load_cost       NUMERIC(18,2),
  /* The facility's gross margin on the load. NOT ours, and reported only as
     context beside our share, because it is the figure somebody would
     otherwise read as a return. */
  margin_total    NUMERIC(18,2),
  pool_pct        NUMERIC(10,6),
  pool_margin     NUMERIC(18,2),
  /* OUR share. NULL until the buyer has paid and the margin is split. */
  our_margin      NUMERIC(18,2),
  status          TEXT,
  synced_at       TIMESTAMPTZ DEFAULT NOW(),
  created_at      TIMESTAMPTZ DEFAULT NOW(),
  updated_at      TIMESTAMPTZ DEFAULT NOW()
);
/* One load is one row, so a re-sync updates what it already read rather than
   reporting the facility twice. */
/* A column added to the CREATE TABLE above reaches a FRESH database and no
   other. CREATE TABLE IF NOT EXISTS does nothing to a table that is already
   there, so every existing deployment keeps the shape it was created with —
   and the INSERT below, which names the new columns, fails on exactly the
   databases that matter.

   That is what happened: target_rate, target_months and capital_since were
   added to the CREATE, the whole check suite passed because every check runs
   against a scratch database built from scratch, and production failed on
   the next deploy with "column target_rate does not exist".

   So every column this table has gained since it shipped is added here too,
   idempotently. New columns go in BOTH places, and the one that matters to a
   running system is this one. */
DO $$ BEGIN
  ALTER TABLE stl_facilities ADD COLUMN IF NOT EXISTS our_capital   NUMERIC(18,2);
  ALTER TABLE stl_facilities ADD COLUMN IF NOT EXISTS funded_from   TEXT;
  ALTER TABLE stl_facilities ADD COLUMN IF NOT EXISTS target_rate   NUMERIC(8,6);
  ALTER TABLE stl_facilities ADD COLUMN IF NOT EXISTS target_months INT;
  ALTER TABLE stl_facilities ADD COLUMN IF NOT EXISTS capital_since DATE;
EXCEPTION WHEN undefined_table THEN NULL;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS stl_facility_loads_uniq
  ON stl_facility_loads(facility_id, load_ref);
CREATE INDEX IF NOT EXISTS stl_facility_loads_bought_idx
  ON stl_facility_loads(facility_id, date_bought);

/* OUR deposits into a facility, as its investor register lists them: what
   went in, when, and when it came back out. stl_facilities.our_capital is the
   sum still in TODAY, which answers "what is at risk" and cannot answer "what
   was advanced in October". The month-by-month view needs the second, so the
   rows are kept. Replaced whole at each sync that reads the register — the
   register is the record, and nothing here is edited by hand. Like the loads,
   it is a copy of an outside document and moves no money. */
CREATE TABLE IF NOT EXISTS stl_facility_deposits (
  id           TEXT PRIMARY KEY,
  facility_id  TEXT NOT NULL REFERENCES stl_facilities(id) ON DELETE CASCADE,
  investor     TEXT,
  pool         TEXT,
  amount       NUMERIC(18,2) NOT NULL,
  date_in      DATE,
  date_out     DATE,
  synced_at    TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS stl_facility_deposits_facility_idx
  ON stl_facility_deposits(facility_id, date_in);

CREATE TABLE IF NOT EXISTS loan_documents (
  id TEXT PRIMARY KEY,
  loan_id TEXT REFERENCES shortterm_loans(id) ON DELETE CASCADE,
  doc_type TEXT DEFAULT 'other', doc_name TEXT, doc_url TEXT,
  file_size TEXT, mime_type TEXT,
  uploaded_by TEXT, uploaded_at TIMESTAMPTZ DEFAULT NOW(), notes TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS loan_documents_loan_idx ON loan_documents(loan_id);

CREATE TABLE IF NOT EXISTS solar_projects (
  id TEXT PRIMARY KEY,
  project_name TEXT NOT NULL, location TEXT,
  capacity_kw NUMERIC(10,2), investor_count INT,
  product_type TEXT DEFAULT '7yr',
  status TEXT DEFAULT 'active',
  term_years INT, capital_deployed NUMERIC(18,2) DEFAULT 0,
  annual_rate NUMERIC(8,6) DEFAULT 0,
  contracted_return NUMERIC(18,2), actual_return NUMERIC(18,2) DEFAULT 0,
  start_date TIMESTAMPTZ, maturity_date TIMESTAMPTZ, notes TEXT,
  documents_url TEXT, foxess_device_sn TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS solar_projects_status_idx ON solar_projects(status);

CREATE TABLE IF NOT EXISTS solar_investment_periods (
  id TEXT PRIMARY KEY,
  project_id TEXT REFERENCES solar_projects(id) ON DELETE CASCADE,
  product_type TEXT DEFAULT '7yr',
  term_years INT,
  capital_deployed NUMERIC(18,2) DEFAULT 0,
  annual_rate NUMERIC(8,6) DEFAULT 0,
  contracted_return NUMERIC(18,2),
  start_date TIMESTAMPTZ,
  maturity_date TIMESTAMPTZ,
  actual_return NUMERIC(18,2) DEFAULT 0,
  status TEXT DEFAULT 'active',
  notes TEXT,
  sort_order INT DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS solar_periods_project_idx ON solar_investment_periods(project_id);

CREATE TABLE IF NOT EXISTS solar_documents (
  id TEXT PRIMARY KEY,
  project_id TEXT REFERENCES solar_projects(id) ON DELETE CASCADE,
  doc_type TEXT DEFAULT 'other', doc_name TEXT, doc_url TEXT,
  file_size BIGINT, mime_type TEXT,
  uploaded_by TEXT, uploaded_at TIMESTAMPTZ DEFAULT NOW(), notes TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS solar_documents_project_idx ON solar_documents(project_id);

CREATE TABLE IF NOT EXISTS fica_checks (
  id                TEXT PRIMARY KEY,
  investor_id       TEXT REFERENCES investors(id) ON DELETE CASCADE,
  trigger           TEXT NOT NULL,
  id_check_status   TEXT DEFAULT 'pending',
  bank_check_status TEXT DEFAULT 'skipped',
  overall_status    TEXT DEFAULT 'pending',
  id_result         JSONB DEFAULT '{}',
  bank_result       JSONB DEFAULT '{}',
  check_date        TIMESTAMPTZ DEFAULT NOW(),
  created_at        TIMESTAMPTZ DEFAULT NOW()
);
/* Sanctions / PEP screening, run by Datanamix when it is the provider.
   'skipped' when it did not run — every row before this column existed. */
ALTER TABLE fica_checks ADD COLUMN IF NOT EXISTS sanctions_check_status TEXT DEFAULT 'skipped';
ALTER TABLE fica_checks ADD COLUMN IF NOT EXISTS sanctions_result       JSONB DEFAULT '{}';
/* Address: the credit bureaus' residential address against the profile's. */
ALTER TABLE fica_checks ADD COLUMN IF NOT EXISTS address_check_status TEXT DEFAULT 'skipped';
ALTER TABLE fica_checks ADD COLUMN IF NOT EXISTS address_result       JSONB DEFAULT '{}';
/* A check held for review is closed by a person: approved or declined,
   with the reason, by whom and when. That record is the FICA audit trail
   for every decision an automated check could not make on its own. */
ALTER TABLE fica_checks ADD COLUMN IF NOT EXISTS review_decision  TEXT;
ALTER TABLE fica_checks ADD COLUMN IF NOT EXISTS review_note      TEXT;
ALTER TABLE fica_checks ADD COLUMN IF NOT EXISTS reviewed_by      TEXT;
ALTER TABLE fica_checks ADD COLUMN IF NOT EXISTS reviewed_by_role TEXT;
ALTER TABLE fica_checks ADD COLUMN IF NOT EXISTS reviewed_at      TIMESTAMPTZ;
/* For a possible sanctions/PEP match, what the reviewer found it to be:
   'false_positive' (not this client) or 'confirmed' (this is the client).
   It is what the PEP banner on the client's profile is drawn from. */
ALTER TABLE fica_checks ADD COLUMN IF NOT EXISTS match_outcome    TEXT;
/* A declined review holds the client rejected until a director reverses
   it. The reversal is recorded beside the decline it reverses. */
ALTER TABLE fica_checks ADD COLUMN IF NOT EXISTS reversed_by      TEXT;
ALTER TABLE fica_checks ADD COLUMN IF NOT EXISTS reversed_by_role TEXT;
ALTER TABLE fica_checks ADD COLUMN IF NOT EXISTS reversed_at      TIMESTAMPTZ;
ALTER TABLE fica_checks ADD COLUMN IF NOT EXISTS reversal_note    TEXT;
CREATE INDEX IF NOT EXISTS fica_checks_investor_idx ON fica_checks(investor_id);
CREATE INDEX IF NOT EXISTS fica_checks_date_idx     ON fica_checks(check_date);

CREATE TABLE IF NOT EXISTS accepted_client_documents (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  investor_id      TEXT REFERENCES investors(id) ON DELETE CASCADE,
  document_type    TEXT NOT NULL
                     CHECK (document_type IN ('terms_of_service','privacy_policy','popia_notice','fica_consent','risk_disclaimer','non_resident_declaration')),
  document_version TEXT NOT NULL DEFAULT '1.0',
  accepted_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ip_address       TEXT,
  user_agent       TEXT
);
CREATE INDEX IF NOT EXISTS acd_investor_idx    ON accepted_client_documents(investor_id);
CREATE INDEX IF NOT EXISTS acd_accepted_at_idx ON accepted_client_documents(accepted_at DESC);

CREATE TABLE IF NOT EXISTS quest_completions (
  id           TEXT PRIMARY KEY,
  investor_id  TEXT REFERENCES investors(id) ON DELETE CASCADE,
  quest_id     TEXT NOT NULL,
  xp_awarded   INT DEFAULT 0,
  data         JSONB DEFAULT '{}',
  completed_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS quest_inv_quest_uidx ON quest_completions(investor_id, quest_id);
CREATE INDEX        IF NOT EXISTS quest_inv_idx        ON quest_completions(investor_id);

CREATE TABLE IF NOT EXISTS sub_accounts (
  id                   TEXT PRIMARY KEY,
  parent_investor_id   TEXT REFERENCES investors(id) ON DELETE CASCADE,
  account_type         TEXT NOT NULL,
  name                 TEXT NOT NULL,
  wallet_balance       NUMERIC(18,2) DEFAULT 0,
  total_invested       NUMERIC(18,2) DEFAULT 0,
  total_returns        NUMERIC(18,2) DEFAULT 0,
  kyc_status           TEXT DEFAULT 'pending',
  status               TEXT DEFAULT 'active',
  registration_number  TEXT,
  vat_number           TEXT,
  trust_number         TEXT,
  trustee_name         TEXT,
  stokvel_reg_number   TEXT,
  member_count         INT DEFAULT 0,
  date_of_birth        TEXT,
  id_number            TEXT,
  relationship         TEXT,
  email                TEXT,
  phone                TEXT,
  savings_goal         NUMERIC(18,2) DEFAULT 0,
  savings_goal_label   TEXT,
  notes                TEXT,
  created_at           TIMESTAMPTZ DEFAULT NOW(),
  updated_at           TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS sub_accounts_parent_idx ON sub_accounts(parent_investor_id);

/* ─── Stokvel membership ──────────────────────────────────────────────
   A stokvel is a sub_accounts row with account_type 'stokvel'. Until now it
   was one account owned by one person — the chairperson — with member_count
   as a bare integer. Nobody else could log in and see it, which is the whole
   reason a stokvel banks somewhere that lets three signatories hold it
   together.

   This is the join that makes the group the account holder: many investors,
   each with their own login and their own FICA, attached to one stokvel.

   is_signatory and role are RECORDED HERE AND ENFORCE NOTHING YET. They are
   the mandate as written in the constitution, so staff can capture it when a
   stokvel is onboarded. The N-of-M approval that makes them bite is the next
   phase; until it ships, no code path reads is_signatory to authorise
   anything, and check-stokvel-membership asserts that it does not. A flag
   that looks like permission and is not is worse than no flag.
   ──────────────────────────────────────────────────────────────────── */
/* ─── Contributions ───────────────────────────────────────────────────
   What each member agreed to pay in, and whether they have.

   The schedule is the RULE; the obligations are the TRUTH. Every period the
   rule produces one row per active member, carrying the amount as it stood
   that month — so a stokvel that raises its contribution from R500 to R600
   in March does not silently restate what February's defaulters owe. An
   arrears figure derived from today's rule would do exactly that, and the
   members in arrears are the ones most likely to check.

   Attribution is by construction, not by reconciliation. A member pays from
   their own wallet on the platform, so the row knows who paid without
   anybody matching a reference on a bank statement. Cash and external EFT
   into a stokvel's account are a harder problem and are not solved here.
   ──────────────────────────────────────────────────────────────────── */
CREATE TABLE IF NOT EXISTS stokvel_contribution_schedules (
  id              TEXT PRIMARY KEY,
  sub_account_id  TEXT NOT NULL REFERENCES sub_accounts(id) ON DELETE CASCADE,
  amount          NUMERIC(18,2) NOT NULL CHECK (amount > 0),
  cadence         TEXT NOT NULL DEFAULT 'monthly'
                    CHECK (cadence IN ('monthly','fortnightly','weekly')),
  /* Day of the month a monthly contribution falls due. A month shorter than
     the chosen day settles on its last day rather than spilling into the
     next one. */
  due_day         INT NOT NULL DEFAULT 1 CHECK (due_day BETWEEN 1 AND 31),
  starts_on       DATE NOT NULL DEFAULT CURRENT_DATE,
  active          BOOLEAN NOT NULL DEFAULT true,
  created_at      TIMESTAMPTZ DEFAULT NOW(),
  updated_at      TIMESTAMPTZ DEFAULT NOW()
);
/* One live rule per stokvel. Changing the contribution means ending the old
   schedule and starting a new one, which keeps the obligations each produced
   attributable to the rule in force at the time. */
CREATE UNIQUE INDEX IF NOT EXISTS scs_one_active
  ON stokvel_contribution_schedules(sub_account_id) WHERE active;

CREATE TABLE IF NOT EXISTS stokvel_contributions (
  id              TEXT PRIMARY KEY,
  sub_account_id  TEXT NOT NULL REFERENCES sub_accounts(id) ON DELETE CASCADE,
  investor_id     TEXT NOT NULL REFERENCES investors(id)    ON DELETE CASCADE,
  schedule_id     TEXT REFERENCES stokvel_contribution_schedules(id) ON DELETE SET NULL,
  period_label    TEXT NOT NULL,
  amount_due      NUMERIC(18,2) NOT NULL CHECK (amount_due > 0),
  amount_paid     NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (amount_paid >= 0),
  due_date        DATE NOT NULL,
  status          TEXT NOT NULL DEFAULT 'due'
                    CHECK (status IN ('due','paid','waived')),
  paid_at         TIMESTAMPTZ,
  reminded_at     TIMESTAMPTZ,
  created_at      TIMESTAMPTZ DEFAULT NOW(),
  updated_at      TIMESTAMPTZ DEFAULT NOW()
);
/* One obligation per member per period. This is what makes generating the
   period safe to run again: a second run inserts nothing rather than
   doubling what everybody owes. */
CREATE UNIQUE INDEX IF NOT EXISTS sc_one_per_period
  ON stokvel_contributions(sub_account_id, investor_id, period_label);
CREATE INDEX IF NOT EXISTS sc_group_idx ON stokvel_contributions(sub_account_id);
CREATE INDEX IF NOT EXISTS sc_due_idx   ON stokvel_contributions(due_date) WHERE status = 'due';

/* ─── The mandate ─────────────────────────────────────────────────────
   What the constitution says it takes to get money out, made enforceable.

   Today a stokvel withdrawal is a sub-account withdrawal, and that route
   requires sub_accounts.parent_investor_id to be the caller — so the
   chairperson, alone, can empty the account. That is the exact fear a
   stokvel banks around, and it is why they put up with an account paying
   nothing in exchange for three signatures on a withdrawal slip.

   A request names an AMOUNT AND A DESTINATION, and signatories approve that
   pair. Approving a sum alone would be a mandate in name only: the money
   could be approved for the group and sent to whoever carried it out.

   The chairperson still presses the button. They can no longer press it
   alone.
   ──────────────────────────────────────────────────────────────────── */
/* The table is named for withdrawals and now also carries investments. It
   was not renamed because a rename costs six files and a guarded migration
   and buys a noun; the kind column says which it is, and the service that
   reads it is called stokvelMandate, which is the vocabulary that matters.

   An investment is money leaving the group wallet exactly as a withdrawal
   is. It does not leave for a bank account, so it is approved against a
   POOL instead — and the gate matches on the pool, because approving an
   amount and letting whoever carries it out choose the product is the same
   hole as letting them choose the bank account. */
CREATE TABLE IF NOT EXISTS stokvel_withdrawal_requests (
  id                  TEXT PRIMARY KEY,
  sub_account_id      TEXT NOT NULL REFERENCES sub_accounts(id) ON DELETE CASCADE,
  requested_by        TEXT NOT NULL REFERENCES investors(id),
  amount              NUMERIC(18,2) NOT NULL CHECK (amount > 0),
  bank_name           TEXT,
  bank_account_number TEXT,
  reason              TEXT,
  /* The quorum as it stood when the request was raised, so a later change to
     the mandate cannot retroactively lower the bar on a request already in
     flight. Raising it is handled the other way: the gate re-reads the
     stokvel's current quorum and takes whichever is higher. */
  quorum_required     INT NOT NULL CHECK (quorum_required >= 2),
  status              TEXT NOT NULL DEFAULT 'pending'
                        CHECK (status IN ('pending','approved','rejected','used','expired')),
  expires_at          TIMESTAMPTZ NOT NULL,
  used_at             TIMESTAMPTZ,
  used_by_reference   TEXT,
  created_at          TIMESTAMPTZ DEFAULT NOW(),
  updated_at          TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS swr_group_idx  ON stokvel_withdrawal_requests(sub_account_id);
CREATE INDEX IF NOT EXISTS swr_status_idx ON stokvel_withdrawal_requests(status);

CREATE TABLE IF NOT EXISTS stokvel_request_approvals (
  id           TEXT PRIMARY KEY,
  request_id   TEXT NOT NULL REFERENCES stokvel_withdrawal_requests(id) ON DELETE CASCADE,
  investor_id  TEXT NOT NULL REFERENCES investors(id) ON DELETE CASCADE,
  decision     TEXT NOT NULL CHECK (decision IN ('approve','reject')),
  decided_at   TIMESTAMPTZ DEFAULT NOW()
);
/* One signatory, one vote. Without this a single approver could reach any
   quorum by approving repeatedly, which is the first thing anybody would
   try. */
CREATE UNIQUE INDEX IF NOT EXISTS sra_one_vote_each
  ON stokvel_request_approvals(request_id, investor_id);

CREATE TABLE IF NOT EXISTS stokvel_members (
  id              TEXT PRIMARY KEY,
  sub_account_id  TEXT NOT NULL REFERENCES sub_accounts(id) ON DELETE CASCADE,
  investor_id     TEXT NOT NULL REFERENCES investors(id)    ON DELETE CASCADE,
  role            TEXT NOT NULL DEFAULT 'member'
                    CHECK (role IN ('chairperson','treasurer','secretary','member')),
  is_signatory    BOOLEAN NOT NULL DEFAULT false,
  /* 'exited' is one person leaving a group that carries on. 'ended' is
     everybody at once because the group was wound up — see the migration
     below, and routes/stokvels.js's dissolve. Keeping them apart matters:
     an exit may still owe the leaver money, a wind-up never does. */
  status          TEXT NOT NULL DEFAULT 'invited'
                    CHECK (status IN ('invited','active','exited','ended')),
  invited_by      TEXT REFERENCES investors(id),
  invited_at      TIMESTAMPTZ DEFAULT NOW(),
  joined_at       TIMESTAMPTZ,
  exited_at       TIMESTAMPTZ,
  created_at      TIMESTAMPTZ DEFAULT NOW(),
  updated_at      TIMESTAMPTZ DEFAULT NOW()
);
/* One person is in a stokvel once. Re-inviting somebody who left updates the
   row they already have rather than giving them a second membership, so a
   roster can never show the same person twice or count them twice. */
CREATE UNIQUE INDEX IF NOT EXISTS stokvel_members_uniq
  ON stokvel_members(sub_account_id, investor_id);
CREATE INDEX IF NOT EXISTS stokvel_members_investor_idx ON stokvel_members(investor_id);
CREATE INDEX IF NOT EXISTS stokvel_members_group_idx    ON stokvel_members(sub_account_id);


/* An invitation, ADDRESSED to a contact rather than carried by a link.
   
   Onboarding was a staff typing job: somebody in the console pasted an
   investor id into a prompt, and the only thing that ever moved a member
   from 'invited' to 'active' was a staff dropdown. A fifteen-member stokvel
   needed fifteen people already registered and fifteen manual rows, and the
   chairperson could add nobody. That alone stopped the product being sold.
   
   WHY THERE IS NO TOKEN IN A LINK. A link is a capability: forwarded once,
   it lets a stranger into a group's balances and roster. This is addressed
   to an email or a cell number instead, and the invitee finds it by SIGNING
   IN as the person who controls that contact — the match IS the
   authorisation. It also means the flow is identical for somebody who
   already has an account and somebody who signs up after being asked, with
   no public page to deploy and no secret to leak.
   
   The cost is real and worth naming: an invite sent to an address the person
   did not sign up with is invisible to them. That is why the committee can
   see every pending invite and re-send to a different contact.
   
   Contacts are stored NORMALISED — email lower-cased, a cell as its last
   nine digits — because "the same person" has to be decidable, and
   072 226 9415 and +27 72 226 9415 are the same person. */
CREATE TABLE IF NOT EXISTS stokvel_invites (
  id              TEXT PRIMARY KEY,
  sub_account_id  TEXT NOT NULL REFERENCES sub_accounts(id) ON DELETE CASCADE,
  invited_by      TEXT NOT NULL REFERENCES investors(id)    ON DELETE CASCADE,
  invitee_name    TEXT,
  email           TEXT,
  cell            TEXT,
  /* Resolved at invite time when the contact already belongs to an account,
     so they can be pushed as well as emailed. Not an authorisation: accept
     re-checks the contact against whoever is signed in. */
  matched_investor_id TEXT REFERENCES investors(id) ON DELETE SET NULL,
  status          TEXT NOT NULL DEFAULT 'pending'
                    CHECK (status IN ('pending','accepted','declined','revoked')),
  accepted_by     TEXT REFERENCES investors(id) ON DELETE SET NULL,
  expires_at      TIMESTAMPTZ NOT NULL,
  responded_at    TIMESTAMPTZ,
  created_at      TIMESTAMPTZ DEFAULT NOW(),
  updated_at      TIMESTAMPTZ DEFAULT NOW(),
  /* An invitation with no way to reach anybody is a row, not an invitation. */
  CONSTRAINT stokvel_invites_contact_chk CHECK (email IS NOT NULL OR cell IS NOT NULL)
);
/* One live invitation per contact per stokvel. Without this, tapping invite
   twice asks the same person twice and leaves two rows that can each be
   accepted — and accepting both is two memberships for one person, which the
   roster unique index would then refuse halfway through. */
CREATE UNIQUE INDEX IF NOT EXISTS stokvel_invites_live
  ON stokvel_invites(sub_account_id, COALESCE(email, ''), COALESCE(cell, ''))
  WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS stokvel_invites_email_idx ON stokvel_invites(email)  WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS stokvel_invites_cell_idx  ON stokvel_invites(cell)   WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS stokvel_invites_group_idx ON stokvel_invites(sub_account_id);
/* PROOF THAT THE INVITATION REACHED WHOEVER IS ACCEPTING IT.
   An invitation is addressed to an email address or a cell number, and it
   was claimed by signing in to an account that carried that contact. But
   nothing on this platform checks that an account's email or phone belongs
   to its holder — a phone can be edited to anything, and an address can be
   registered by whoever gets there first — so "the account carries the
   contact" proved nothing.

   A six-digit code is now sent TO THE INVITATION'S OWN CONTACT and asked
   for at accept. These hold it: the hash of the code (never the code),
   which account asked, when it lapses, how many wrong tries and how many
   sends there have been, and — once it has been entered — who proved it. */
ALTER TABLE stokvel_invites ADD COLUMN IF NOT EXISTS proof_code_hash    TEXT;
ALTER TABLE stokvel_invites ADD COLUMN IF NOT EXISTS proof_for_investor TEXT;
ALTER TABLE stokvel_invites ADD COLUMN IF NOT EXISTS proof_expires_at   TIMESTAMPTZ;
ALTER TABLE stokvel_invites ADD COLUMN IF NOT EXISTS proof_attempts     INT NOT NULL DEFAULT 0;
ALTER TABLE stokvel_invites ADD COLUMN IF NOT EXISTS proof_sends        INT NOT NULL DEFAULT 0;
ALTER TABLE stokvel_invites ADD COLUMN IF NOT EXISTS proof_sent_at      TIMESTAMPTZ;
ALTER TABLE stokvel_invites ADD COLUMN IF NOT EXISTS proved_by_investor TEXT;
ALTER TABLE stokvel_invites ADD COLUMN IF NOT EXISTS proved_at          TIMESTAMPTZ;

/* AN EMAIL ADDRESS, CONFIRMED BY WHOEVER HOLDS IT.
   Anybody could register under any address: nothing was ever sent to it
   that had to come back. So an account could carry a stranger's email, the
   stranger could not register (the address was "taken"), and everything the
   platform sent about that account went to somebody who had never asked.

   Registration now sends a link, and the account says so until it is used.

   THE FLAG IS "PENDING", AND IT DEFAULTS TO FALSE, on purpose. Every account
   that existed before this, and every account made any other way — by staff,
   by an invitation, by the set-your-password link, all of which reach the
   address or are typed by somebody accountable — is not asked for anything.
   Only the public sign-up form sets it, and only the link (or a password
   reset, which is also proof of holding the address) clears it. A column
   that meant "verified" and defaulted to null would have asked four
   thousand existing clients to prove an address they have used for years. */
ALTER TABLE users ADD COLUMN IF NOT EXISTS email_confirm_pending BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN IF NOT EXISTS email_confirmed_at    TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS email_confirm_hash    TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS email_confirm_expires TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS email_confirm_sent_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS email_confirm_sends   INT NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS users_email_confirm_hash_idx ON users(email_confirm_hash) WHERE email_confirm_hash IS NOT NULL;

/* ─── A sign-up is not an account until its address is confirmed ────────────
   The first version of the above let an unconfirmed account do everything
   except move money out. On 30 December 2026 three accounts were opened under
   addresses nobody can own and their sessions were used for four and a half
   hours to try every staff route on the platform. So from here an account
   made by the public form can do nothing but finish signing up until the link
   has been opened (services/signupGate).

   signup_gated, NOT email_confirm_pending alone, is what that rule reads —
   and it defaults to false for the same reason the flag above does. Clients
   who signed up under the first version and have not confirmed yet keep the
   account they were given: locking somebody out of money they have already
   invested, on a deploy, is not a thing to do by default. Only the sign-up
   form sets it, from the day this shipped.

   signup_ip is the connection a sign-up came from, kept so that one
   connection cannot hold more than a few unconfirmed sign-ups at once. */
ALTER TABLE users ADD COLUMN IF NOT EXISTS signup_gated BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN IF NOT EXISTS signup_ip    TEXT;
CREATE INDEX IF NOT EXISTS users_signup_waiting_idx ON users(signup_ip, created_at) WHERE signup_gated AND email_confirm_pending;

/* ─── Suspending a client ───────────────────────────────────────────────────
   "Suspended" was a status staff could type onto a client's record, and it
   did nothing: the login stayed on. services/clientSuspension makes it one
   act — the record, the login and every open session together — and these
   say who did it, why, what the status was before, and which logins it
   switched off, so that reinstating puts back exactly that and no more. */
ALTER TABLE investors ADD COLUMN IF NOT EXISTS suspended_at             TIMESTAMPTZ;
ALTER TABLE investors ADD COLUMN IF NOT EXISTS suspended_by             TEXT;
ALTER TABLE investors ADD COLUMN IF NOT EXISTS suspended_reason         TEXT;
ALTER TABLE investors ADD COLUMN IF NOT EXISTS status_before_suspension TEXT;
ALTER TABLE investors ADD COLUMN IF NOT EXISTS suspended_logins         JSONB;


/* WHAT EACH MEMBER'S SHARE OF THE POT IS.
   
   Contributions were tracked per member; everything else the group earned or
   spent landed on one undifferentiated wallet — interest from the 3PIM
   import, returns at maturity, the 1% fee on an investment. So the pot had a
   total and no owners, and the question every stokvel member actually asks
   had no answer. Worse, a member set to 'exited' was simply stopped from
   seeing the group while their money stayed pooled, with nothing calculating
   what they were owed.
   
   A share is the SUM OF THESE ROWS, not a figure derived by summing
   transactions. services/ledger.js already states the house rule for that:
   "the column is authoritative, and this definition exists for reporting and
   reconciliation, not for repair." Shares follow it — a written balance,
   with a reconciliation that proves it.
   
   Only 'contribution' is written at the point of the event, because it is
   the only event that names a member. Everything else is placed by
   services/stokvelShares.js reconcile(), which compares the group's net
   assets against the sum of these rows and allocates the difference
   pro-rata. NINE code paths credit a stokvel wallet across six files, and
   hooking each one is the mistake this codebase has already paid for once —
   see the comment in jobs/maturityCron.js about maturity being the only
   money path that did not split to sub-accounts, which left them
   "permanently short by everything it had invested". Deriving instead means
   a tenth path nobody hooked is still allocated correctly. */
CREATE TABLE IF NOT EXISTS stokvel_allocations (
  id              TEXT PRIMARY KEY,
  sub_account_id  TEXT NOT NULL REFERENCES sub_accounts(id) ON DELETE CASCADE,
  investor_id     TEXT NOT NULL REFERENCES investors(id)    ON DELETE CASCADE,
  kind            TEXT NOT NULL
                    CHECK (kind IN ('contribution','income','cost','payout','adjustment')),
  /* SIGNED. A cost and a payout are stored negative, so a share is a plain
     SUM over this column and no reader has to remember which kinds subtract.
     The CHECK below is what keeps the sign and the kind agreeing. */
  amount          NUMERIC(18,2) NOT NULL,
  reason          TEXT,
  reference       TEXT,
  created_at      TIMESTAMPTZ DEFAULT NOW(),
  CONSTRAINT stokvel_allocations_sign_chk CHECK (
    (kind IN ('contribution','income') AND amount > 0) OR
    (kind IN ('cost','payout')         AND amount < 0) OR
    (kind = 'adjustment')
  )
);
CREATE INDEX IF NOT EXISTS stokvel_alloc_member_idx ON stokvel_allocations(sub_account_id, investor_id);
CREATE INDEX IF NOT EXISTS stokvel_alloc_when_idx   ON stokvel_allocations(sub_account_id, created_at DESC);

/* What a stokvel still owes somebody who has left.
   
   A member's share can outrun the group's CASH: the pot may be R20 000 in an
   eighteen-month cattle pool and R600 in the wallet. Forcing an early
   redemption would push everybody else's savings out of a pool to pay one
   person, so the exit pays what is there and the remainder is recorded here,
   settled as investments mature.
   
   The debt is SENIOR to current members' income — reconcile() pays these
   before allocating anything — and it EARNS NOTHING, because the leaver's
   share was crystallised on the day they left. Both halves of that are
   deliberate: the principal is owed, the growth after they left is not
   theirs. */
CREATE TABLE IF NOT EXISTS stokvel_exit_debts (
  id              TEXT PRIMARY KEY,
  sub_account_id  TEXT NOT NULL REFERENCES sub_accounts(id) ON DELETE CASCADE,
  investor_id     TEXT NOT NULL REFERENCES investors(id)    ON DELETE CASCADE,
  amount_owed     NUMERIC(18,2) NOT NULL CHECK (amount_owed > 0),
  amount_paid     NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (amount_paid >= 0),
  status          TEXT NOT NULL DEFAULT 'owing' CHECK (status IN ('owing','settled')),
  /* The authority the signatories granted for this exit. An exit is group
     money leaving, so it clears the mandate like a withdrawal does. */
  approved_via    TEXT,
  created_at      TIMESTAMPTZ DEFAULT NOW(),
  settled_at      TIMESTAMPTZ,
  updated_at      TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS stokvel_exit_debt_open_idx
  ON stokvel_exit_debts(sub_account_id) WHERE status = 'owing';


/* CASH, WHICH IS HOW A STOKVEL ACTUALLY COLLECTS.

   A stokvel meets, and money changes hands in the room. Until now a member
   could only pay from their own SV Capital wallet, so a fifteen-year-old
   burial society could not move onto the platform without converting every
   member to a card on day one — which is never day one. Mama Dlamini put
   R500 on the table and nothing could record it: her row stayed overdue,
   the arrears list lied to the committee, the reminder chased a woman who
   had paid, and her share was understated at the payout.

   A RECEIPT IS A RECORD, NOT A CREDIT. Recording one moves no money and
   changes no share. The platform does not hold that R500 yet — it is in the
   treasurer's hands — and a share ledger that counted money SV Capital does
   not hold would be false in the one way this ledger must never be false.
   So the member's row says "recorded, waiting for the deposit", with who
   recorded it and when, visible to every member rather than to the
   committee alone.

   IT SETTLES WHEN THE MONEY ARRIVES, against a named deposit into the
   group's wallet, and never for more than that deposit. Settling calls
   stokvelShares.attribute, which says whose an already-banked amount was
   without inventing any: it takes the amount back from everybody on the
   proportions it was shared out on and gives it to the member it belonged
   to, so the sum of the shares does not move and the invariant holds.

   THE CONTROL IS THAT EVERYBODY SEES IT. A treasurer who can record a
   receipt can record a false one — exactly as the treasurer of any stokvel
   can write a false line in the book. What makes the book work is that the
   meeting reads it. So every receipt names who recorded it, the whole group
   can see it, and one that has not settled can be cancelled by any of the
   committee. */
CREATE TABLE IF NOT EXISTS stokvel_cash_receipts (
  id              TEXT PRIMARY KEY,
  sub_account_id  TEXT NOT NULL REFERENCES sub_accounts(id) ON DELETE CASCADE,
  investor_id     TEXT NOT NULL REFERENCES investors(id)    ON DELETE CASCADE,
  amount          NUMERIC(18,2) NOT NULL CHECK (amount > 0),
  received_on     DATE NOT NULL,
  method          TEXT NOT NULL DEFAULT 'cash' CHECK (method IN ('cash','eft','other')),
  note            TEXT,
  recorded_by     TEXT NOT NULL REFERENCES investors(id),
  status          TEXT NOT NULL DEFAULT 'recorded'
                    CHECK (status IN ('recorded','settled','cancelled')),
  /* The deposit this receipt was settled out of. One deposit cannot settle
     more than it brought in, and this is what makes that checkable. */
  deposit_reference TEXT,
  settled_at      TIMESTAMPTZ,
  cancelled_by    TEXT REFERENCES investors(id),
  cancelled_at    TIMESTAMPTZ,
  created_at      TIMESTAMPTZ DEFAULT NOW(),
  updated_at      TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS stokvel_cash_open_idx
  ON stokvel_cash_receipts(sub_account_id) WHERE status = 'recorded';
CREATE INDEX IF NOT EXISTS stokvel_cash_member_idx
  ON stokvel_cash_receipts(sub_account_id, investor_id);


/* THE DAY THE GROUP PAYS ITSELF OUT.
   
   Shares answered "what is mine"; this answers "and when do we get it".
   The December payout is what most savings stokvels exist for, and without
   it a group of fifteen paying itself out meant fifteen separate withdrawal
   requests, each approved separately, with nothing recording that the group
   had decided on a distribution at all.
   
   It is the exit settlement applied to everyone at once and WITHOUT the
   membership change: each member is paid their share less what they owe,
   the pot resets, and the group carries on with its schedule running.
   
   Deliberately NOT a rotating stokvel. In a rotation the member who
   collects first has received money they have not yet contributed, which
   means negative shares and a member owing the group - a credit product
   with its own risk and its own collection problem, not an extension of
   this one. */
CREATE TABLE IF NOT EXISTS stokvel_payouts (
  id              TEXT PRIMARY KEY,
  sub_account_id  TEXT NOT NULL REFERENCES sub_accounts(id) ON DELETE CASCADE,
  label           TEXT NOT NULL,
  pay_on          DATE NOT NULL,
  status          TEXT NOT NULL DEFAULT 'planned'
                    CHECK (status IN ('planned','paid','cancelled')),
  /* The authority the signatories granted. They approve THE DISTRIBUTION,
     once, rather than one withdrawal per member. */
  authority_id    TEXT,
  created_by      TEXT REFERENCES investors(id) ON DELETE SET NULL,
  paid_at         TIMESTAMPTZ,
  created_at      TIMESTAMPTZ DEFAULT NOW(),
  updated_at      TIMESTAMPTZ DEFAULT NOW()
);
/* One payout being planned at a time. A group with two open distributions
   has not decided anything yet, and the second would be approved against a
   pot the first is about to empty. */
CREATE UNIQUE INDEX IF NOT EXISTS stokvel_payouts_one_open
  ON stokvel_payouts(sub_account_id) WHERE status = 'planned';
CREATE INDEX IF NOT EXISTS stokvel_payouts_group_idx ON stokvel_payouts(sub_account_id);

/* What each member was actually paid, written when it runs. The figures are
   kept rather than recomputed because a share moves with every credit the
   group receives afterwards, and "what did I get in December" has to keep
   answering the same thing in March. */
/* ─── Proposals ───────────────────────────────────────────────────────
   What the group DECIDES, before the signatories AUTHORISE.

   An investment group does not begin with a request for money; it begins
   with somebody at a meeting saying "should we put R50 000 into the
   eighteen-month pool?" and everybody having a say. The mandate answers a
   different question — may this money move — and is answered by the
   signatories alone. A proposal is the members' vote that comes first.

   IT AUTHORISES NOTHING. A carried proposal moves no money and is no
   authority: it can be turned into an investment request, which the
   signatories still approve to the quorum exactly as before. That keeps
   the one gate on money where it was, and gives the rest of the group a
   recorded voice in front of it. One vote per member, enforced by the key.
   ──────────────────────────────────────────────────────────────────── */
/* ─── The 30-day notice fund ──────────────────────────────────────────
   A pooled fund a GROUP holds alongside its wallet: always open to money
   coming in, and paid back to the group's wallet no sooner than its notice
   period (30 days at least) after the group asks. services/noticeFund.js
   holds the rules; this is only the record.

   UNITS, PRICED FROM A DECLARED MONTHLY RATE. A group holds units, not
   rands. The unit price follows the projected monthly return the fund's
   managers declare before each month (notice_fund_rates), so it is known
   for every day of a month that has a rate: money in buys units at that
   day's price, and money out is priced on the day its notice ends.

   KEPT OUT OF investments AND investment_pools on purpose. The maturity,
   pool-cycling and lapsed-pool jobs all act on those tables, and an
   always-open fund with no end date is exactly what they would mature,
   cycle or sweep in error. */
CREATE TABLE IF NOT EXISTS notice_funds (
  id           TEXT PRIMARY KEY,
  name         TEXT NOT NULL,
  notice_days  INT  NOT NULL DEFAULT 30 CHECK (notice_days >= 30),
  min_deposit  NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (min_deposit >= 0),
  status       TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','open','closed')),
  description  TEXT,
  created_by   TEXT,
  created_at   TIMESTAMPTZ DEFAULT NOW(),
  updated_at   TIMESTAMPTZ DEFAULT NOW()
);
/* The fund's PROJECTED monthly return, declared by its managers before the
   month starts. It sets the unit price: within a month the price rises day
   by day at that month's rate, and each month starts from where the last
   ended, so returns compound monthly and accrue daily. A month's rate is
   fixed once the month has begun — groups dealt in it at that rate. It is
   a projection, and is described to groups as one, never as a promise. */
CREATE TABLE IF NOT EXISTS notice_fund_rates (
  fund_id       TEXT NOT NULL REFERENCES notice_funds(id) ON DELETE RESTRICT,
  month         DATE NOT NULL CHECK (EXTRACT(DAY FROM month) = 1),
  monthly_rate  NUMERIC(9,6) NOT NULL CHECK (monthly_rate >= 0 AND monthly_rate < 0.2),
  declared_by   TEXT,
  declared_at   TIMESTAMPTZ DEFAULT NOW(),
  updated_at    TIMESTAMPTZ DEFAULT NOW(),
  PRIMARY KEY (fund_id, month)
);
/* Every change to a month's projected or actual rate: who, when, from what
   to what. A rate is what every group's money is valued at, so changing
   one leaves a record nobody can tidy away. */
CREATE TABLE IF NOT EXISTS notice_fund_rate_log (
  id          BIGSERIAL PRIMARY KEY,
  fund_id     TEXT NOT NULL,
  month       DATE NOT NULL,
  field       TEXT NOT NULL CHECK (field IN ('projected','actual')),
  old_rate    NUMERIC(9,6),
  new_rate    NUMERIC(9,6) NOT NULL,
  changed_by  TEXT,
  changed_at  TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS nfrl_fund_idx ON notice_fund_rate_log(fund_id, month);

/* What a group holds: units, and what they cost. Cost is what the group's
   shares carry it at (stokvelShares.netAssets) — the platform's rule that a
   gain is somebody's money only once it is realised. */
CREATE TABLE IF NOT EXISTS notice_fund_holdings (
  fund_id         TEXT NOT NULL REFERENCES notice_funds(id) ON DELETE RESTRICT,
  sub_account_id  TEXT NOT NULL REFERENCES sub_accounts(id) ON DELETE RESTRICT,
  units           NUMERIC(24,6) NOT NULL DEFAULT 0 CHECK (units >= 0),
  cost            NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (cost >= 0),
  updated_at      TIMESTAMPTZ DEFAULT NOW(),
  PRIMARY KEY (fund_id, sub_account_id)
);
CREATE TABLE IF NOT EXISTS notice_fund_orders (
  id              TEXT PRIMARY KEY,
  fund_id         TEXT NOT NULL REFERENCES notice_funds(id) ON DELETE RESTRICT,
  sub_account_id  TEXT NOT NULL REFERENCES sub_accounts(id) ON DELETE RESTRICT,
  kind            TEXT NOT NULL CHECK (kind IN ('subscription','redemption')),
  status          TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','completed','cancelled')),
  /* Subscription: the rands that left the wallet. Redemption: the rands
     asked for, or NULL with all_units for everything. */
  amount          NUMERIC(18,2) CHECK (amount IS NULL OR amount > 0),
  all_units       BOOLEAN NOT NULL DEFAULT false,
  units           NUMERIC(24,6),
  unit_price      NUMERIC(18,6),
  price_date      DATE,
  proceeds        NUMERIC(18,2),
  cost_released   NUMERIC(18,2),
  requested_by    TEXT,
  authority_id    TEXT,
  requested_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  payable_at      TIMESTAMPTZ,
  completed_at    TIMESTAMPTZ,
  cancelled_by    TEXT,
  reference       TEXT UNIQUE,
  CONSTRAINT nfo_redemption_has_amount CHECK (kind <> 'redemption' OR amount IS NOT NULL OR all_units),
  CONSTRAINT nfo_subscription_has_amount CHECK (kind <> 'subscription' OR amount IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS nfo_pending_idx ON notice_fund_orders(fund_id, status) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS nfo_group_idx   ON notice_fund_orders(sub_account_id);
/* One redemption waiting at a time per group and fund. Two would each be
   sized against the same units and the second would ask for money the
   first had already taken. */
CREATE UNIQUE INDEX IF NOT EXISTS nfo_one_pending_redemption
  ON notice_fund_orders(fund_id, sub_account_id) WHERE status = 'pending' AND kind = 'redemption';

CREATE TABLE IF NOT EXISTS stokvel_proposals (
  id              TEXT PRIMARY KEY,
  sub_account_id  TEXT NOT NULL REFERENCES sub_accounts(id) ON DELETE CASCADE,
  raised_by       TEXT NOT NULL REFERENCES investors(id),
  title           TEXT NOT NULL,
  details         TEXT,
  amount          NUMERIC(18,2) CHECK (amount IS NULL OR amount > 0),
  pool_id         TEXT,
  status          TEXT NOT NULL DEFAULT 'open'
                    CHECK (status IN ('open','carried','defeated','withdrawn')),
  closes_at       TIMESTAMPTZ NOT NULL,
  decided_at      TIMESTAMPTZ,
  request_id      TEXT,
  created_at      TIMESTAMPTZ DEFAULT NOW(),
  updated_at      TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS stokvel_proposals_group_idx ON stokvel_proposals(sub_account_id);

CREATE TABLE IF NOT EXISTS stokvel_proposal_votes (
  proposal_id  TEXT NOT NULL REFERENCES stokvel_proposals(id) ON DELETE CASCADE,
  investor_id  TEXT NOT NULL REFERENCES investors(id) ON DELETE CASCADE,
  vote         TEXT NOT NULL CHECK (vote IN ('yes','no','abstain')),
  voted_at     TIMESTAMPTZ DEFAULT NOW(),
  PRIMARY KEY (proposal_id, investor_id)
);

CREATE TABLE IF NOT EXISTS stokvel_payout_lines (
  id              TEXT PRIMARY KEY,
  payout_id       TEXT NOT NULL REFERENCES stokvel_payouts(id) ON DELETE CASCADE,
  investor_id     TEXT NOT NULL REFERENCES investors(id) ON DELETE CASCADE,
  share           NUMERIC(18,2) NOT NULL,
  arrears         NUMERIC(18,2) NOT NULL DEFAULT 0,
  net             NUMERIC(18,2) NOT NULL,
  paid            NUMERIC(18,2) NOT NULL DEFAULT 0,
  queued          NUMERIC(18,2) NOT NULL DEFAULT 0,
  created_at      TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE (payout_id, investor_id)
);


CREATE TABLE IF NOT EXISTS sessions (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       UUID NOT NULL,
  refresh_token TEXT UNIQUE NOT NULL,
  expires_at    TIMESTAMPTZ NOT NULL,
  ip_address    TEXT,
  user_agent    TEXT,
  created_at    TIMESTAMPTZ DEFAULT NOW(),
  last_used_at  TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS sessions_user_idx  ON sessions(user_id);
CREATE INDEX IF NOT EXISTS sessions_token_idx ON sessions(refresh_token);

-- Mobile push notification tokens (one per device per investor)
CREATE TABLE IF NOT EXISTS push_tokens (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  investor_id TEXT NOT NULL REFERENCES investors(id) ON DELETE CASCADE,
  token       TEXT NOT NULL,
  platform    TEXT NOT NULL CHECK (platform IN ('ios','android','web')),
  created_at  TIMESTAMPTZ DEFAULT NOW(),
  updated_at  TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE (investor_id, token)
);
CREATE INDEX IF NOT EXISTS push_tokens_investor_idx ON push_tokens(investor_id);

-- Signup friction events: anonymous per-session tracking of friction points
CREATE TABLE IF NOT EXISTS signup_friction_events (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id    TEXT NOT NULL,
  event_type    TEXT NOT NULL,
  step          INT,
  field_name    TEXT,
  error_message TEXT,
  time_on_step_ms INT,
  device_type   TEXT,
  client_type   TEXT,
  created_at    TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS friction_session_idx ON signup_friction_events(session_id);
CREATE INDEX IF NOT EXISTS friction_type_idx    ON signup_friction_events(event_type);
CREATE INDEX IF NOT EXISTS friction_created_idx ON signup_friction_events(created_at);

CREATE TABLE IF NOT EXISTS invest_funnel_events (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  investor_id      TEXT,
  event_type       TEXT NOT NULL,
  pool_id          TEXT,
  product_type     TEXT,
  stage            TEXT,
  fee_seen         BOOLEAN,
  amount_entered   BOOLEAN,
  amount_bucket    TEXT,
  wallet_bucket    TEXT,
  shortfall_bucket TEXT,
  gateway          TEXT,
  platform         TEXT,
  created_at       TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS ife_investor_idx ON invest_funnel_events(investor_id);
CREATE INDEX IF NOT EXISTS ife_type_idx     ON invest_funnel_events(event_type);
CREATE INDEX IF NOT EXISTS ife_created_idx  ON invest_funnel_events(created_at);

CREATE TABLE IF NOT EXISTS interest_distributions (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  period              TEXT NOT NULL,
  pim_file_name       TEXT,
  total_interest      NUMERIC(18,2) DEFAULT 0,
  accounts_credited   INT DEFAULT 0,
  accounts_skipped    INT DEFAULT 0,
  accounts_unmatched  INT DEFAULT 0,
  applied_by          TEXT,
  applied_at          TIMESTAMPTZ,
  status              TEXT DEFAULT 'applied',
  notes               TEXT,
  created_at          TIMESTAMPTZ DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS id_period_applied_idx ON interest_distributions(period) WHERE status = 'applied';

CREATE TABLE IF NOT EXISTS interest_distribution_items (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  distribution_id   UUID REFERENCES interest_distributions(id) ON DELETE CASCADE,
  sub_account_id    TEXT,
  investor_id       TEXT,
  account_reference TEXT NOT NULL,
  client_name_pim   TEXT,
  pim_balance       NUMERIC(18,2),
  platform_balance  NUMERIC(18,2),
  interest_amount   NUMERIC(18,2),
  transaction_id    TEXT,
  status            TEXT NOT NULL DEFAULT 'applied',
  notes             TEXT,
  created_at        TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idi_dist_idx ON interest_distribution_items(distribution_id);
CREATE INDEX IF NOT EXISTS idi_sa_idx   ON interest_distribution_items(sub_account_id);

CREATE TABLE IF NOT EXISTS totp_recovery_codes (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash   TEXT NOT NULL,
  used        BOOLEAN DEFAULT false,
  used_at     TIMESTAMPTZ,
  created_at  TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS recovery_codes_user_idx ON totp_recovery_codes(user_id);

/* Staff recovery codes live in their own table because totp_recovery_codes.user_id
   is a UUID keyed to users(id), and an employee id is TEXT. A staff member who
   loses their phone is the whole reason this exists: without it the only way back
   into the console is another admin clearing their 2FA. */
CREATE TABLE IF NOT EXISTS employee_recovery_codes (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  code_hash   TEXT NOT NULL,
  used        BOOLEAN DEFAULT false,
  used_at     TIMESTAMPTZ,
  created_at  TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS emp_recovery_codes_idx ON employee_recovery_codes(employee_id);

/* Single tokens that have been signed out. sessions_valid_from ends every
   session an account has; this ends ONE — the device somebody pressed "sign
   out" on — without touching the others. A row is only worth keeping until the
   token it names would have expired anyway, which is what expires_at is for. */
CREATE TABLE IF NOT EXISTS revoked_tokens (
  jti        TEXT PRIMARY KEY,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS revoked_tokens_expiry_idx ON revoked_tokens(expires_at);

CREATE TABLE IF NOT EXISTS user_login_events (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     TEXT NOT NULL,
  investor_id TEXT,
  ip_address  TEXT,
  user_agent  TEXT,
  login_at    TIMESTAMPTZ DEFAULT NOW(),
  success     BOOLEAN DEFAULT true
);
CREATE INDEX IF NOT EXISTS login_events_user_idx ON user_login_events(user_id, login_at DESC);

CREATE TABLE IF NOT EXISTS investor_statements (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  investor_id   TEXT NOT NULL,
  period_year   INT NOT NULL,
  period_month  INT NOT NULL,
  pdf_data      TEXT,  -- base64 encoded PDF
  created_at    TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(investor_id, period_year, period_month)
);
CREATE INDEX IF NOT EXISTS inv_statements_investor_idx ON investor_statements(investor_id, period_year DESC, period_month DESC);

CREATE TABLE IF NOT EXISTS email_queue (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  to_email     TEXT NOT NULL,
  template     TEXT NOT NULL,
  payload      JSONB NOT NULL DEFAULT '{}',
  status       TEXT NOT NULL DEFAULT 'pending',  -- pending, sent, failed, dead
  attempts     INT NOT NULL DEFAULT 0,
  last_error   TEXT,
  scheduled_at TIMESTAMPTZ DEFAULT NOW(),
  sent_at      TIMESTAMPTZ,
  created_at   TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS email_queue_status_idx ON email_queue(status, scheduled_at);

CREATE TABLE IF NOT EXISTS password_reset_tokens (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  jti        TEXT NOT NULL UNIQUE,
  user_id    TEXT NOT NULL,
  used       BOOLEAN DEFAULT false,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at    TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS pwd_reset_jti_idx ON password_reset_tokens(jti);

CREATE TABLE IF NOT EXISTS international_waitlist (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  full_name  TEXT NOT NULL,
  email      TEXT NOT NULL,
  country    TEXT NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  /* When this person was told that registration had opened. The list is
     collected for exactly one message, and the one way to get that message
     wrong is to send it twice — so who has had it is a column rather than
     something somebody keeps in a spreadsheet. */
  notified_at TIMESTAMPTZ,
  UNIQUE (email)
);
ALTER TABLE international_waitlist ADD COLUMN IF NOT EXISTS notified_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS gifts (
  id              TEXT PRIMARY KEY,
  sender_id       TEXT REFERENCES investors(id) ON DELETE CASCADE,
  recipient_id    TEXT REFERENCES investors(id) ON DELETE SET NULL,
  recipient_email TEXT NOT NULL,
  recipient_name  TEXT,
  amount          NUMERIC(18,2) NOT NULL CHECK (amount > 0),
  message         TEXT,
  status          TEXT DEFAULT 'pending'
                    CHECK (status IN ('pending','claimed','expired','cancelled')),
  claim_token     TEXT UNIQUE,
  sent_at         TIMESTAMPTZ DEFAULT NOW(),
  claimed_at      TIMESTAMPTZ,
  expires_at      TIMESTAMPTZ DEFAULT (NOW() + INTERVAL '30 days'),
  created_at      TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS gifts_sender_idx          ON gifts(sender_id);
CREATE INDEX IF NOT EXISTS gifts_recipient_idx       ON gifts(recipient_id);
CREATE INDEX IF NOT EXISTS gifts_recipient_email_idx ON gifts(recipient_email);
CREATE INDEX IF NOT EXISTS gifts_claim_token_idx     ON gifts(claim_token);

CREATE TABLE IF NOT EXISTS testimonials (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  investor_id      TEXT NOT NULL REFERENCES investors(id) ON DELETE CASCADE,
  rating           INT  NOT NULL CHECK (rating BETWEEN 1 AND 5),
  body             TEXT NOT NULL,
  display_name     TEXT NOT NULL,
  initials         TEXT NOT NULL,
  product_label    TEXT,
  status           TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  rejection_reason TEXT,
  approved_by      TEXT,
  approved_at      TIMESTAMPTZ,
  created_at       TIMESTAMPTZ DEFAULT NOW(),
  updated_at       TIMESTAMPTZ DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS testimonials_investor_uidx ON testimonials(investor_id);
CREATE INDEX        IF NOT EXISTS testimonials_status_idx    ON testimonials(status);

CREATE TABLE IF NOT EXISTS email_logs (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  to_email    TEXT NOT NULL,
  subject     TEXT NOT NULL,
  type        TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'sent' CHECK (status IN ('sent','failed')),
  error       TEXT,
  resend_id   TEXT,
  sent_at     TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS email_logs_sent_at_idx  ON email_logs(sent_at DESC);
CREATE INDEX IF NOT EXISTS email_logs_to_email_idx ON email_logs(to_email);

CREATE TABLE IF NOT EXISTS product_factsheets (
  id          TEXT PRIMARY KEY,
  /* SET NULL, never CASCADE. A factsheet is a published document: losing it
     because somebody tidied up a pool row is not a tidy-up, it is destruction
     of a record investors were shown. product_type is what keeps it findable
     once the pool is gone. */
  pool_id     TEXT REFERENCES investment_pools(id) ON DELETE SET NULL,
  product_type TEXT,
  pool_name   TEXT,
  file_name   TEXT NOT NULL,
  file_url    TEXT NOT NULL,
  file_size   BIGINT,
  mime_type   TEXT DEFAULT 'application/pdf',
  version     TEXT,
  uploaded_by TEXT,
  is_current  BOOLEAN DEFAULT true,
  /* The month the sheet REPORTS ON, which is not created_at (when it was
     uploaded) and must not be read out of file_name. The portal sorted this
     archive by parsing "April 2025" out of free text an admin typed, so a
     sheet named any other way had no place in the order at all. */
  period_date DATE,
  created_at  TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS factsheets_pool_idx     ON product_factsheets(pool_id);
CREATE INDEX IF NOT EXISTS factsheets_current_idx  ON product_factsheets(pool_id, is_current);

CREATE TABLE IF NOT EXISTS products (
  id                  TEXT PRIMARY KEY,
  product_type        TEXT NOT NULL UNIQUE,   -- key used by investment_pools.product_type
  label               TEXT NOT NULL,          -- e.g. "Cattle Investment"
  headline            TEXT,                   -- e.g. "Grow with the herd."
  description         TEXT,
  key_details         TEXT,                   -- one bullet per line
  min_investment      NUMERIC(18,2) DEFAULT 500,
  term_months         INT DEFAULT 12,
  benchmark_rate      NUMERIC(8,4) DEFAULT 0, -- e.g. 0.13 = 13% benchmark
  performance_fee_pct NUMERIC(8,4) DEFAULT 0, -- e.g. 0.20 = 20% above benchmark
  risk_profile        TEXT DEFAULT 'Medium',
  risk_color          TEXT DEFAULT '#fec24f',
  icon                TEXT DEFAULT 'fa-circle',
  color               TEXT DEFAULT '#656565',
  badge_class         TEXT DEFAULT 'badge--gray',
  partner_name        TEXT,
  sector              TEXT,                   -- e.g. "Agriculture", "Energy"
  category            TEXT DEFAULT 'standard',-- 'standard' | 'eif' (Ethical and Interest-Free)
  /* Show this product ONLY under its own category tab, not in the general
     "All products" grid. Meaningless on a standard product — 'standard' has
     no tab of its own, so an exclusive one would appear nowhere at all — and
     the console and the portal both refuse to honour it there. */
  category_exclusive  BOOLEAN DEFAULT false,
  factsheet_url       TEXT,                   -- base64 data URL or external link
  factsheet_name      TEXT,
  is_active           BOOLEAN DEFAULT true,
  display_on_homepage BOOLEAN DEFAULT true,
  sort_order          INT DEFAULT 0,
  created_at          TIMESTAMPTZ DEFAULT NOW(),
  updated_at          TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS products_type_idx ON products(product_type);
CREATE INDEX IF NOT EXISTS products_category_idx ON products(category);

/* Questions a client asks before they invest, kept per offering.
 *
 * The portal's general FAQ is written into portal/index.html by hand, which is
 * fine for five questions that have not changed in a year. The EIF offering is
 * different: its questions are about how a structure avoids riba, and the
 * answers have to be correctable by whoever is accountable for them without a
 * deploy. So they are rows, editable in the admin console like everything else.
 *
 * Scoped by category, and optionally narrowed to one product_type — an Ijara
 * question does not belong on a Mudarabah card. */
/* ── Investment agreements ──────────────────────────────────────────────
 * The contract an investor signs BEFORE the money moves. The order is the
 * control: a wallet debited against an unsigned agreement has to be found,
 * held and reversed by hand, so tables.js refuses an investor-created
 * investment that has no signed agreement matching it.
 *
 * The signed document is stored, not regenerated. A contract rebuilt from a
 * template each time it is opened cannot be shown to be the one that was
 * signed — the template changes, and the old wording is gone. document_html
 * holds the exact bytes that were on screen and document_sha256 detects any
 * later edit to them.
 *
 * amount_cents, not NUMERIC, for the one comparison that matters: the
 * agreement is matched to the investment on an exact amount, and an exact
 * comparison on a float is not a comparison. */
CREATE TABLE IF NOT EXISTS investment_agreements (
  id                TEXT PRIMARY KEY,
  agreement_no      TEXT UNIQUE NOT NULL,
  investor_id       TEXT NOT NULL,
  pool_id           TEXT,
  product_type      TEXT,
  sub_account_id    TEXT,
  -- What was agreed, in cents, exactly as presented
  amount_cents      BIGINT NOT NULL,
  pool_amount_cents BIGINT NOT NULL,
  fee_cents         BIGINT NOT NULL,
  -- Which wording. Kept so we can always say what was signed, after it changes
  template_key      TEXT NOT NULL,
  template_version  TEXT NOT NULL,
  -- drawn -> signed -> funded, or lapsed
  status            TEXT NOT NULL DEFAULT 'drawn'
                      CHECK (status IN ('drawn','signed','funded','lapsed')),
  acknowledgements  JSONB DEFAULT '[]',
  signer_name       TEXT,
  signature_png     TEXT,
  document_html     TEXT,
  document_sha256   TEXT,
  signed_ip         TEXT,
  signed_user_agent TEXT,
  drawn_at          TIMESTAMPTZ DEFAULT NOW(),
  signed_at         TIMESTAMPTZ,
  funded_at         TIMESTAMPTZ,
  lapsed_at         TIMESTAMPTZ,
  expires_at        TIMESTAMPTZ,
  investment_id     TEXT,
  /* Whether we had identified this client when they signed.
     FICA does not refuse to draw an agreement — money may come in before
     we know who sent it, and the withdrawal gate is what stops it going
     out again. So this is the only record that an agreement was signed
     ahead of verification: the columns it is read off move afterwards,
     and a client verified next week would otherwise look, in the record,
     as though they had been verified all along. */
  fica_cleared_at_signing BOOLEAN
);
CREATE INDEX IF NOT EXISTS inv_agreements_investor_idx
  ON investment_agreements(investor_id, status);
/* The lookup tables.js does on every investor investment. */
CREATE INDEX IF NOT EXISTS inv_agreements_match_idx
  ON investment_agreements(investor_id, pool_id, amount_cents, status);
/* CREATE TABLE IF NOT EXISTS adds nothing to a table that already exists,
   and every database but a brand new one already has this one. NULL on
   the rows that predate the column is the honest value: those agreements
   could not be drawn without FICA approval, but recording them as cleared
   would assert a fact about each of them that nobody recorded.
   (No backticks in here: this comment sits inside a template literal, and
   one around a word closed it and left the next token loose.) */
ALTER TABLE investment_agreements
  ADD COLUMN IF NOT EXISTS fica_cleared_at_signing BOOLEAN;

CREATE TABLE IF NOT EXISTS product_faqs (
  id           TEXT PRIMARY KEY,
  category     TEXT NOT NULL DEFAULT 'standard',
  product_type TEXT,                      -- NULL = applies to the whole category
  question     TEXT NOT NULL,
  answer       TEXT NOT NULL,
  sort_order   INT DEFAULT 0,
  is_active    BOOLEAN DEFAULT true,
  created_at   TIMESTAMPTZ DEFAULT NOW(),
  updated_at   TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS product_faqs_cat_idx ON product_faqs(category, sort_order);

-- ── Private Equity Monitor ──────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS pe_companies (
  id                   TEXT PRIMARY KEY,
  name                 TEXT NOT NULL,
  sector               TEXT NOT NULL,
  sub_sector           TEXT,
  country              TEXT DEFAULT 'South Africa',
  city                 TEXT,
  description          TEXT,
  website              TEXT,
  registration_number  TEXT,
  vat_number           TEXT,
  founded_year         INT,
  employee_count       INT,
  status               TEXT DEFAULT 'portfolio'
                         CHECK (status IN ('prospect','deal_flow','due_diligence','approved','portfolio','exited','declined')),
  aum_amount           NUMERIC(18,2) DEFAULT 0,
  fee_rate             NUMERIC(8,4) DEFAULT 0.02,
  fee_billing_period   TEXT DEFAULT 'annual' CHECK (fee_billing_period IN ('monthly','quarterly','annual')),
  entry_date           DATE,
  exit_date            DATE,
  exit_value           NUMERIC(18,2),
  contact_name         TEXT,
  contact_email        TEXT,
  contact_phone        TEXT,
  notes                TEXT,
  created_at           TIMESTAMPTZ DEFAULT NOW(),
  updated_at           TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS pe_companies_sector_idx ON pe_companies(sector);
CREATE INDEX IF NOT EXISTS pe_companies_status_idx ON pe_companies(status);

CREATE TABLE IF NOT EXISTS pe_deals (
  id                  TEXT PRIMARY KEY,
  company_name        TEXT NOT NULL,
  company_id          TEXT REFERENCES pe_companies(id) ON DELETE SET NULL,
  stage               TEXT NOT NULL DEFAULT 'sourcing'
                        CHECK (stage IN ('sourcing','screening','due_diligence','ic_review','approved','closed','declined','exited')),
  deal_type           TEXT DEFAULT 'equity'
                        CHECK (deal_type IN ('equity','debt','hybrid','mezzanine','convertible')),
  sector              TEXT,
  target_amount       NUMERIC(18,2),
  committed_amount    NUMERIC(18,2) DEFAULT 0,
  deal_description    TEXT,
  investment_thesis   TEXT,
  key_risks           TEXT,
  source              TEXT,
  originator          TEXT,
  assigned_analyst    TEXT,
  sourced_date        DATE,
  screening_date      DATE,
  dd_start_date       DATE,
  ic_date             DATE,
  decision_date       DATE,
  decision_notes      TEXT,
  priority            TEXT DEFAULT 'medium'
                        CHECK (priority IN ('low','medium','high','urgent')),
  created_at          TIMESTAMPTZ DEFAULT NOW(),
  updated_at          TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS pe_deals_stage_idx    ON pe_deals(stage);
CREATE INDEX IF NOT EXISTS pe_deals_company_idx  ON pe_deals(company_id);
CREATE INDEX IF NOT EXISTS pe_deals_sector_idx   ON pe_deals(sector);

CREATE TABLE IF NOT EXISTS pe_financials (
  id                  TEXT PRIMARY KEY,
  company_id          TEXT NOT NULL REFERENCES pe_companies(id) ON DELETE CASCADE,
  financial_year      INT NOT NULL,
  revenue             NUMERIC(18,2),
  gross_profit        NUMERIC(18,2),
  ebitda              NUMERIC(18,2),
  ebit                NUMERIC(18,2),
  net_profit          NUMERIC(18,2),
  total_assets        NUMERIC(18,2),
  total_liabilities   NUMERIC(18,2),
  equity              NUMERIC(18,2),
  cash                NUMERIC(18,2),
  total_debt          NUMERIC(18,2),
  capex               NUMERIC(18,2),
  operating_cashflow  NUMERIC(18,2),
  free_cashflow       NUMERIC(18,2),
  revenue_growth      NUMERIC(8,4),
  ebitda_margin       NUMERIC(8,4),
  net_margin          NUMERIC(8,4),
  notes               TEXT,
  audited             BOOLEAN DEFAULT false,
  created_at          TIMESTAMPTZ DEFAULT NOW(),
  updated_at          TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE (company_id, financial_year)
);
CREATE INDEX IF NOT EXISTS pe_financials_company_idx ON pe_financials(company_id, financial_year DESC);

CREATE TABLE IF NOT EXISTS pe_fees (
  id              TEXT PRIMARY KEY,
  company_id      TEXT NOT NULL REFERENCES pe_companies(id) ON DELETE CASCADE,
  period_start    DATE NOT NULL,
  period_end      DATE NOT NULL,
  fee_type        TEXT DEFAULT 'management'
                    CHECK (fee_type IN ('management','performance','transaction','monitoring','other')),
  amount          NUMERIC(18,2) NOT NULL,
  status          TEXT DEFAULT 'projected'
                    CHECK (status IN ('projected','invoiced','paid','overdue','waived')),
  invoice_date    DATE,
  due_date        DATE,
  paid_date       DATE,
  invoice_number  TEXT,
  notes           TEXT,
  created_at      TIMESTAMPTZ DEFAULT NOW(),
  updated_at      TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS pe_fees_company_idx ON pe_fees(company_id);
CREATE INDEX IF NOT EXISTS pe_fees_status_idx  ON pe_fees(status);
CREATE INDEX IF NOT EXISTS pe_fees_due_idx     ON pe_fees(due_date);

CREATE TABLE IF NOT EXISTS pe_updates (
  id           TEXT PRIMARY KEY,
  company_id   TEXT NOT NULL REFERENCES pe_companies(id) ON DELETE CASCADE,
  update_type  TEXT DEFAULT 'general'
                 CHECK (update_type IN ('general','financial','operational','governance','risk','exit')),
  title        TEXT NOT NULL,
  body         TEXT NOT NULL,
  author       TEXT,
  created_at   TIMESTAMPTZ DEFAULT NOW(),
  updated_at   TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS pe_updates_company_idx ON pe_updates(company_id, created_at DESC);

CREATE TABLE IF NOT EXISTS pe_reviews (
  id               TEXT PRIMARY KEY,
  company_id       TEXT NOT NULL REFERENCES pe_companies(id) ON DELETE CASCADE,
  review_date      DATE NOT NULL,
  next_review_date DATE,
  notes            TEXT,
  attendees        TEXT,
  created_at       TIMESTAMPTZ DEFAULT NOW(),
  updated_at       TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS pe_reviews_company_idx ON pe_reviews(company_id, review_date DESC);
CREATE INDEX IF NOT EXISTS pe_reviews_next_idx    ON pe_reviews(next_review_date);

/* Documents. This table was created at runtime by server/routes/pe-documents.js
   and nowhere else, which made it the one PE table whose existence depended on
   a route file having been required — and the migration below adds columns to
   it. An ALTER against a table that is not there yet aborts the whole DO block
   it sits in, silently rolling back every other column with it. Declared here
   so the schema build owns it; the route's own CREATE IF NOT EXISTS is then a
   no-op. */
/* Company policies, written by the directors and read by everyone.

   The file lives in a text column as a base64 data: URL, which is how every
   other document on this platform is stored — kyc_documents, pe_documents,
   product factsheets. It is served back as REAL BYTES from its own endpoint
   rather than handed to the browser as a data: URL, because Chrome has
   refused to navigate to one since 2017 and the content-security policy
   refuses to frame one; that combination is what made factsheets open blank.

   supersedes_id, not a version number on its own: a policy is replaced by a
   new document rather than edited, and the chain says which one replaced
   which. The old row stays, inactive, because "what did the policy say in
   March" is a question somebody eventually asks. */
CREATE TABLE IF NOT EXISTS staff_policies (
  id             TEXT PRIMARY KEY,
  title          TEXT NOT NULL,
  category       TEXT NOT NULL DEFAULT 'general',
  summary        TEXT,
  filename       TEXT NOT NULL,
  mimetype       TEXT NOT NULL,
  file_size      INTEGER,
  file_data      TEXT NOT NULL,
  version        TEXT,
  effective_date DATE,
  supersedes_id  TEXT REFERENCES staff_policies(id) ON DELETE SET NULL,
  uploaded_by    TEXT,
  uploaded_by_name TEXT,
  is_active      BOOLEAN NOT NULL DEFAULT true,
  created_at     TIMESTAMPTZ DEFAULT NOW(),
  updated_at     TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS staff_policies_live_idx
  ON staff_policies(category, effective_date DESC) WHERE is_active;

/* Not every policy needs signing. A reference document is published the same
   way and should not sit on somebody's list for ever. */
DO $$ BEGIN
  BEGIN ALTER TABLE staff_policies ADD COLUMN requires_ack BOOLEAN NOT NULL DEFAULT true; EXCEPTION WHEN duplicate_column THEN NULL; END;
END $$;

/* Who has read what.

   The key is (policy_id, employee_id), so acknowledging twice is the same as
   acknowledging once and the button is safe to press again. Because a policy
   is REPLACED rather than edited — a new row with a new id — this is per
   VERSION without a version column: acknowledging v2 says nothing about v3,
   which is the only reading of "has read the policy" that is worth anything.

   The name and email are copied in rather than joined at read time. An
   acknowledgement is a record about a person at a moment, and it has to
   survive that person leaving and their employee row going with them. */
CREATE TABLE IF NOT EXISTS staff_policy_acks (
  policy_id       TEXT NOT NULL REFERENCES staff_policies(id) ON DELETE CASCADE,
  employee_id     TEXT NOT NULL,
  employee_name   TEXT,
  employee_email  TEXT,
  acknowledged_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ip_address      TEXT,
  PRIMARY KEY (policy_id, employee_id)
);
CREATE INDEX IF NOT EXISTS staff_policy_acks_emp_idx ON staff_policy_acks(employee_id);

CREATE TABLE IF NOT EXISTS pe_documents (
  id          TEXT PRIMARY KEY,
  company_id  TEXT,
  deal_id     TEXT,
  doc_type    TEXT NOT NULL DEFAULT 'AFS',
  label       TEXT,
  filename    TEXT NOT NULL,
  mimetype    TEXT NOT NULL,
  file_size   INTEGER,
  file_data   TEXT NOT NULL,
  uploaded_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS pe_documents_company_idx ON pe_documents(company_id);
CREATE INDEX IF NOT EXISTS pe_documents_deal_idx    ON pe_documents(deal_id);
CREATE INDEX IF NOT EXISTS pe_documents_type_idx    ON pe_documents(doc_type);

/* Meeting notes. pe_reviews already holds a date, attendees and notes, but a
   review is a scheduled governance event with a next-review date attached —
   a note from a call is not that, and filing one as a review moved the whole
   company's review clock. */
CREATE TABLE IF NOT EXISTS pe_meeting_notes (
  id            TEXT PRIMARY KEY,
  company_id    TEXT REFERENCES pe_companies(id) ON DELETE CASCADE,
  deal_id       TEXT REFERENCES pe_deals(id) ON DELETE CASCADE,
  meeting_date  DATE NOT NULL,
  title         TEXT NOT NULL,
  attendees     TEXT,
  location      TEXT,
  body          TEXT,
  action_items  TEXT,
  author        TEXT,
  created_at    TIMESTAMPTZ DEFAULT NOW(),
  updated_at    TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS pe_meeting_notes_company_idx ON pe_meeting_notes(company_id, meeting_date DESC);
CREATE INDEX IF NOT EXISTS pe_meeting_notes_deal_idx    ON pe_meeting_notes(deal_id, meeting_date DESC);

/* B-BBEE verification, one row per year. A certificate is valid for twelve
   months from issue, so the year it covers and the date it lapses are
   different facts and both have to be on the row. */
CREATE TABLE IF NOT EXISTS pe_bee_verifications (
  id                  TEXT PRIMARY KEY,
  company_id          TEXT NOT NULL REFERENCES pe_companies(id) ON DELETE CASCADE,
  verification_year   INT NOT NULL,
  bee_level           TEXT,
  black_ownership_pct NUMERIC(8,4),
  black_women_pct     NUMERIC(8,4),
  procurement_pct     NUMERIC(8,4),
  issue_date          DATE,
  expiry_date         DATE,
  verified_by         TEXT,
  certificate_type    TEXT DEFAULT 'certificate'
                        CHECK (certificate_type IN ('certificate','affidavit','other')),
  notes               TEXT,
  created_at          TIMESTAMPTZ DEFAULT NOW(),
  updated_at          TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE (company_id, verification_year)
);
CREATE INDEX IF NOT EXISTS pe_bee_company_idx ON pe_bee_verifications(company_id, verification_year DESC);
CREATE INDEX IF NOT EXISTS pe_bee_expiry_idx  ON pe_bee_verifications(expiry_date);

/* AFS request tracking. The due dates themselves are derived from the
   company's financial year end and are never stored — a stored due date goes
   stale the moment a year end is corrected. What IS stored is what a person
   did: when we asked, when it arrived, and whether it was waived. */
CREATE TABLE IF NOT EXISTS pe_afs_requests (
  id             TEXT PRIMARY KEY,
  company_id     TEXT NOT NULL REFERENCES pe_companies(id) ON DELETE CASCADE,
  financial_year INT NOT NULL,
  status         TEXT DEFAULT 'outstanding'
                   CHECK (status IN ('outstanding','requested','received','waived')),
  requested_date DATE,
  received_date  DATE,
  notes          TEXT,
  created_at     TIMESTAMPTZ DEFAULT NOW(),
  updated_at     TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE (company_id, financial_year)
);
CREATE INDEX IF NOT EXISTS pe_afs_company_idx ON pe_afs_requests(company_id, financial_year DESC);

-- ── Change Requests & Suggestions ────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS change_requests (
  id               TEXT PRIMARY KEY,
  employee_id      TEXT NOT NULL,
  submitted_by     TEXT NOT NULL,
  category         TEXT NOT NULL DEFAULT 'other'
                     CHECK (category IN ('feature','bug','process','data','security','ui_ux','other')),
  priority         TEXT NOT NULL DEFAULT 'medium'
                     CHECK (priority IN ('low','medium','high','urgent')),
  title            TEXT NOT NULL,
  description      TEXT NOT NULL,
  expected_impact  TEXT,
  status           TEXT NOT NULL DEFAULT 'pending'
                     CHECK (status IN ('pending','reviewing','approved','rejected','implemented')),
  admin_notes      TEXT,
  reviewed_by      TEXT,
  reviewed_at      TIMESTAMPTZ,
  created_at       TIMESTAMPTZ DEFAULT NOW(),
  updated_at       TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS change_requests_employee_idx ON change_requests(employee_id, created_at DESC);
CREATE INDEX IF NOT EXISTS change_requests_status_idx   ON change_requests(status);
CREATE INDEX IF NOT EXISTS change_requests_priority_idx ON change_requests(priority);

CREATE TABLE IF NOT EXISTS change_request_comments (
  id          TEXT PRIMARY KEY,
  request_id  TEXT NOT NULL REFERENCES change_requests(id) ON DELETE CASCADE,
  employee_id TEXT NOT NULL,
  author_name TEXT NOT NULL,
  body        TEXT NOT NULL,
  created_at  TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS cr_comments_req_idx ON change_request_comments(request_id, created_at);

CREATE TABLE IF NOT EXISTS change_request_attachments (
  id          TEXT PRIMARY KEY,
  request_id  TEXT NOT NULL REFERENCES change_requests(id) ON DELETE CASCADE,
  /* NULL means the file is on the request itself, which is what every row
     written before comments could carry one is. */
  comment_id  TEXT REFERENCES change_request_comments(id) ON DELETE CASCADE,
  employee_id TEXT NOT NULL,
  author_name TEXT NOT NULL,
  filename    TEXT NOT NULL,
  mime_type   TEXT,
  file_size   INT,
  file_data   TEXT NOT NULL,
  created_at  TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS cr_attachments_req_idx ON change_request_attachments(request_id);
CREATE INDEX IF NOT EXISTS cr_attachments_comment_idx ON change_request_attachments(comment_id);

CREATE TABLE IF NOT EXISTS cr_events (
  id          TEXT PRIMARY KEY,
  request_id  TEXT NOT NULL REFERENCES change_requests(id) ON DELETE CASCADE,
  event_type  TEXT NOT NULL CHECK (event_type IN ('new_request','new_comment','status_change')),
  actor_name  TEXT NOT NULL,
  message     TEXT NOT NULL,
  created_at  TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS cr_events_created_idx ON cr_events(created_at DESC);

/* ─── "There is a new thing, and here is where it is" ────────────────
   A feature nobody is told about is a feature nobody uses, and the people it
   costs most are the staff answering a client's question about a screen that
   changed under them.

   Two columns rather than one body of prose: what it is, and where to find
   it. The second is the one that gets left out of release notes and the only
   one that turns an announcement into something somebody can act on.

   Dismissal is per person and per announcement, not a "seen everything up to
   here" watermark: somebody who clears one notice has not read the other
   three, and a watermark cannot tell the difference. */
CREATE TABLE IF NOT EXISTS feature_announcements (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  body  TEXT NOT NULL,
  where_to_find TEXT,
  area     TEXT NOT NULL DEFAULT 'admin',    -- admin | portal | both
  audience TEXT NOT NULL DEFAULT 'staff',    -- staff | clients | everyone
  icon TEXT,
  active BOOLEAN NOT NULL DEFAULT true,
  published_at TIMESTAMPTZ DEFAULT NOW(),
  created_by TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS feature_announcements_live_idx
  ON feature_announcements(published_at DESC) WHERE active;

CREATE TABLE IF NOT EXISTS feature_announcement_reads (
  announcement_id TEXT NOT NULL REFERENCES feature_announcements(id) ON DELETE CASCADE,
  /* The person, lowercased email. Staff exist in users and in employees and
     the two do not share an id, but everybody who can sign in has an address
     and it is the same one on both sides. */
  user_key TEXT NOT NULL,
  read_at TIMESTAMPTZ DEFAULT NOW(),
  PRIMARY KEY (announcement_id, user_key)
);

CREATE TABLE IF NOT EXISTS cr_notification_clears (
  employee_id TEXT PRIMARY KEY,
  cleared_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
`;

/* ── Ethical and Interest-Free (EIF) ──────────────────────────────────────
 *
 * A sub-category for clients who will not take riba. Three classical
 * structures, each of which earns its return from something other than the
 * lending of money:
 *
 *   Murabaha    a disclosed mark-up on goods actually bought and sold
 *   Ijara       rent on an asset actually owned and leased
 *   Mudarabah   a share of profit actually made, with loss borne by capital
 *
 * These are ordinary rows in `products`. They are created, priced, pooled,
 * filled and matured by exactly the machinery every other product uses — the
 * only thing `category` changes is how the portal presents them and which
 * words it uses for the return. That is deliberate: an offering that needed
 * its own investment pipeline would be a second platform to maintain.
 *
 * `benchmark_rate` is the field the product grid reads for its headline
 * figure. On these products the portal labels it "target profit share" rather
 * than "target return p.a." — same number, and the number is a target in both
 * cases, but calling a Mudarabah distribution an annual rate is the language
 * the client came here to avoid.
 *
 * Seeded active so the offering is visible on staging. Deactivating all three
 * in the admin console removes the section from the portal entirely — the tab
 * is drawn only when an active EIF product exists, so `is_active` is the
 * on/off switch and there is no second flag to remember. */
const EIF_PRODUCTS = [
  {
    product_type: 'eif_murabaha', label: 'Murabaha Trade Finance',
    headline: 'A known mark-up on real goods.', category: 'eif',
    description: 'SV Capital buys goods a business needs — stock, equipment, raw materials — and sells them on at a mark-up agreed and disclosed in full before the sale. The business pays in instalments. Your return is your share of that mark-up. It is a trading profit on an asset that was actually bought and actually sold, not a charge for the use of money, and it cannot grow if the buyer pays late.',
    key_details: [
      'SV Capital takes ownership of the goods before selling them on',
      'The mark-up is fixed and disclosed in the contract — it never increases',
      'No penalty interest: a late payer owes the same amount they always owed',
      'Backed by the goods and by the buyer\'s trade receivables',
      'Typical assets: production printers, maize inputs bought ahead of planting, weaner calves sold on to a feedlot',
      'Shorter term than most products on the platform',
    ].join('\n'),
    /* R1m, not R100k. Reported from the app: the Murabaha minimum on screen
       was wrong. This seed only reaches a BRAND-NEW environment — the insert
       below is ON CONFLICT (product_type) DO NOTHING, so an environment where
       the product already exists is never touched by it — which is exactly
       why the wrong figure survived here unnoticed while production showed
       whatever the console was last set to. Corrected so the next environment
       seeded does not repeat it; production is changed in the console. */
    min_investment: 1000000, term_months: 6, benchmark_rate: 0.115, performance_fee_pct: 0,
    risk_profile: 'Low-Medium', risk_color: '#22c55e', icon: 'fa-handshake',
    color: '#078e07', badge_class: 'badge--green', sector: 'Trade Finance', sort_order: 40,
  },
  {
    product_type: 'eif_ijara', label: 'Ijara Asset Leasing',
    headline: 'Rent from something you own.', category: 'eif',
    description: 'The pool buys an income-producing asset — solar plant, delivery vehicles, plant and machinery — and leases it to an operator. Your return is rent. Because the pool owns the asset, it carries the ownership risks: if the asset cannot be used, the rent stops. That is what makes the income rent rather than interest.',
    key_details: [
      'The pool holds title to the asset for the life of the lease',
      'Return is contracted rental income, paid over the lease term',
      'Ownership risk sits with the pool — rent stops if the asset cannot be used',
      'Major maintenance and insurance are the owner\'s cost, not the lessee\'s',
      'Option to transfer the asset to the lessee at the end of the term',
      'Typical assets: delivery vehicles leased to a logistics operator, production printers leased to their user',
    ].join('\n'),
    min_investment: 100000, term_months: 36, benchmark_rate: 0.125, performance_fee_pct: 0,
    risk_profile: 'Medium', risk_color: '#fec24f', icon: 'fa-file-contract',
    color: '#078e07', badge_class: 'badge--green', sector: 'Asset Leasing', sort_order: 41,
  },
  {
    product_type: 'eif_mudarabah', label: 'Mudarabah Enterprise',
    headline: 'A share of the profit, and of the risk.', category: 'eif',
    description: 'You provide the capital; a vetted operating partner provides the work. Profit is divided on a ratio agreed before a rand is deployed. If the venture loses money, the loss falls on the capital rather than on the partner — they lose their effort instead. Nothing is promised in advance, because a promised return on a partnership would be the thing this structure exists to avoid.',
    key_details: [
      'Profit split on a ratio fixed in advance — 80% investors, 20% manager',
      'The figure shown is a target drawn from the venture\'s own projections, not a promise',
      'Losses are borne by the capital; the operating partner forfeits their share of profit',
      'Quarterly reporting on the underlying venture',
      'Highest risk of the three EIF structures, and the highest potential share',
      'Typical ventures: a 120-day cattle feedlot cycle, a maize season funded from inputs through to harvest',
    ].join('\n'),
    min_investment: 100000, term_months: 12, benchmark_rate: 0.145, performance_fee_pct: 0.20,
    risk_profile: 'Medium-High', risk_color: '#ffb782', icon: 'fa-scale-balanced',
    color: '#078e07', badge_class: 'badge--green', sector: 'Enterprise Finance', sort_order: 42,
  },
];

/* The questions a client actually asks before putting money into this, in the
   order they ask them. Written to be corrected: they are rows, and whoever is
   accountable for the wording can change it in the admin console without a
   deploy. The governance answer says review is under way and claims no
   certificate, because the platform does not have one yet. */
const EIF_FAQS = [
  { q: 'What makes these investments interest-free?',
    a: 'None of them earns money from lending money. Murabaha earns a disclosed mark-up on goods SV Capital actually buys and sells. Ijara earns rent on an asset the pool actually owns. Mudarabah earns a share of profit a business actually makes. In each case the return comes from trade, from property or from enterprise — and in each case, if the underlying thing does not perform, the return does not appear.' },
  { q: 'Is this offering Sharia certified?',
    a: 'Not yet, and we will not say otherwise. These products are structured on established Islamic finance principles — no riba, no gharar, no prohibited sectors, and a real asset or enterprise behind every return. Independent Sharia advisory review is under way, and we will publish the advisor, the certificate and its date here as soon as it is issued. Until then, please treat the structures as described and take your own advice.' },
  { q: 'What sectors are excluded?',
    a: 'Conventional interest-based lending, alcohol, tobacco, pork, gambling, adult entertainment, and weapons. Any business a pool finances is screened against this list before the pool opens, and a business that moves into an excluded activity during the term is exited.' },
  { q: 'Is the 1% platform fee permissible?',
    a: 'The platform fee is a fee for the work of running the platform — administration, reporting, custody of the paperwork, and the operations behind each pool. It is a fixed percentage of the amount you invest, charged once, and it is the same whether the investment does well or badly. It is a fee for a service rendered, not a charge for the use of money.' },
  { q: 'What happens if a pool makes a loss?',
    a: 'You would receive less than you invested, and that applies across the platform. In a Mudarabah the loss falls specifically on the capital, and the operating partner loses their share of the profit rather than sharing the loss — which is the structure working as intended, not a term against you. No product on this platform guarantees a return.' },
  { q: 'Are the returns shown a promise?',
    a: 'No. The figure on each product is a target, drawn from the underlying trade, lease or venture. Murabaha and Ijara returns come from contracted amounts and are the more predictable of the three; a Mudarabah target is a projection and nothing more. Actual returns are published on each pool once it matures.' },
  { q: 'Can I hold these alongside your other products?',
    a: 'Yes. Nothing stops you, and your portfolio, statements and wallet work exactly as they do for any other product. If you would rather your money never touched the conventional products, invest only from this section — and if it helps to keep them apart, a sub-account gives you a separate wallet and a separate statement.' },
  /* Deliberately describes only what the platform does today. Purification of
     the interest earned on idle wallet balances is an operational process
     nobody has been asked to run yet, so this answer does not promise it. If
     and when it is set up, this row is the place to say so. */
  { q: 'What about money sitting in my wallet?',
    a: 'Money in your wallet is not invested — it is held in the platform\'s client account until you place it. No interest is credited to your wallet balance: what you put in is what you see. The shortest way to keep uninvested cash to a minimum is to place it in a pool as soon as one you want is open, and to choose payout rather than roll-over only when you intend to withdraw.' },
];

/* Default product catalogue — seeded once, then fully editable in the admin
   console. Parameterised inserts avoid any apostrophe-escaping issues. */
const DEFAULT_PRODUCTS = [
  {
    product_type: 'cattle', label: 'Cattle Investment', headline: 'Grow with the herd.', partner_name: 'Beefcor',
    description: "Partner with Beefcor, one of South Africa's most respected feedlots, and watch your returns grow alongside the cattle. Each investment pool funds a herd of cattle that enters at 200–230kg and is raised to 450–500kg before sale to an abattoir.",
    key_details: [
      'Cattle enter feedlot at 200–230kg and are raised to 450–500kg',
      'Returns are determined by weight gain and market price per kilogram',
      'Beefcor guarantees 99% cattle survival rate',
      '9 consecutive years of delivering consistent returns',
      "Supports South Africa's agricultural economy",
      'Performance fee: 20% on returns above 13% benchmark',
    ].join('\n'),
    min_investment: 500, term_months: 12, benchmark_rate: 0.13, performance_fee_pct: 0.20,
    risk_profile: 'Medium-High', risk_color: '#fec24f', icon: 'fa-cow', color: '#fec24f',
    badge_class: 'badge--gold', partner_name: 'Beefcor', sort_order: 1,
  },
  {
    product_type: 'solar_7yr', label: 'Solar Investment (7yr)', headline: 'Power your returns.',
    description: 'Fund solar energy installations for homes and businesses across South Africa and earn from clean, contracted energy generation over a 7-year term.',
    key_details: ['Funds rooftop & commercial solar installations', 'Contracted energy offtake agreements', 'Supports SA energy independence'].join('\n'),
    min_investment: 10000, term_months: 84, benchmark_rate: 0.13, performance_fee_pct: 0.20,
    risk_profile: 'Medium', risk_color: '#fec24f', icon: 'fa-solar-panel', color: '#22c55e',
    badge_class: 'badge--green', sort_order: 2,
  },
  {
    product_type: 'solar_6yr', label: 'Solar Investment (6yr)', headline: 'Power your returns.',
    description: 'Fund solar energy installations across South Africa over a 6-year term.',
    key_details: ['Funds rooftop & commercial solar installations', 'Contracted energy offtake agreements'].join('\n'),
    min_investment: 10000, term_months: 72, benchmark_rate: 0.13, performance_fee_pct: 0.20,
    risk_profile: 'Medium', risk_color: '#fec24f', icon: 'fa-solar-panel', color: '#22c55e',
    badge_class: 'badge--green', sort_order: 3,
  },
  {
    product_type: 'solar_5yr', label: 'Solar Investment (5yr)', headline: 'Power your returns.',
    description: 'Fund solar energy installations across South Africa over a 5-year term.',
    key_details: ['Funds rooftop & commercial solar installations', 'Contracted energy offtake agreements'].join('\n'),
    min_investment: 10000, term_months: 60, benchmark_rate: 0.13, performance_fee_pct: 0.20,
    risk_profile: 'Medium', risk_color: '#fec24f', icon: 'fa-solar-panel', color: '#22c55e',
    badge_class: 'badge--green', sort_order: 4,
  },
  {
    product_type: 'short_term', label: 'Short Term Investment', headline: 'Fast, focused growth.', partner_name: 'MoolaLend',
    description: 'Fund South African SMMEs through asset finance. Capital is deployed into vetted businesses generating strong short-cycle returns.',
    key_details: ['Capital deployed to vetted SMMEs', 'Returns from SMME receivables financing & asset-backed loans', 'Short investment cycles', 'Asset-backed where possible'].join('\n'),
    min_investment: 1000, term_months: 5, benchmark_rate: 0.13, performance_fee_pct: 0.20,
    risk_profile: 'Medium', risk_color: '#fec24f', icon: 'fa-bolt', color: '#656565',
    badge_class: 'badge--blue', sort_order: 5,
  },
  /* No 'smme' product. The type was retired into 'short_term', and step 8
     deletes any row still carrying it — seeding one here meant a fresh
     database created the product and then reported removing it as a legacy
     leftover on the same boot. */
  {
    product_type: 'delivery_bike', label: 'Delivery Bikes', headline: 'Steady wheels, steady returns.',
    description: 'Fleet funding for delivery riders working with platforms like Mr D, Takealot and Uber Eats. Steady, predictable returns.',
    key_details: ['Funds delivery motorcycle fleets', 'Predictable lease-based returns', 'Supports gig-economy riders'].join('\n'),
    min_investment: 3100, term_months: 18, benchmark_rate: 0.13, performance_fee_pct: 0.20,
    risk_profile: 'Low-Medium', risk_color: '#22c55e', icon: 'fa-motorcycle', color: '#f97316',
    badge_class: 'badge--orange', sort_order: 7,
  },
  {
    product_type: 'cattle_12j', label: '12J Cattle Investment', headline: 'Tax-efficient cattle returns.',
    partner_name: 'Beefcor',
    description: "Section 12J tax-incentivised cattle investment. Partner with Beefcor's feedlot to grow returns while qualifying for a full SARS income tax deduction on invested capital.",
    key_details: [
      'Full SARS Section 12J income tax deduction on invested capital',
      'Cattle enter feedlot at 200–230kg and are raised to 450–500kg',
      'Returns determined by weight gain and market price per kilogram',
      'Beefcor guarantees 99% cattle survival rate',
      'Minimum 5-year holding period for 12J tax benefit',
    ].join('\n'),
    min_investment: 5000, term_months: 60, benchmark_rate: 0.13, performance_fee_pct: 0.20,
    risk_profile: 'Medium-High', risk_color: '#fec24f', icon: 'fa-cow', color: '#fec24f',
    badge_class: 'badge--gold', sort_order: 9,
  },
  {
    product_type: 'ilobola', label: 'iLobola', headline: 'Save for what matters most.',
    description: "A dedicated savings and growth vehicle designed to help you accumulate funds for lobola. Earn competitive returns while working toward one of life's most meaningful milestones.",
    key_details: [
      'Purpose-built savings vehicle for lobola preparation',
      'Competitive fixed returns over a defined term',
      'Flexible contribution amounts',
      'Withdraw at maturity or roll over to a new cycle',
    ].join('\n'),
    min_investment: 500, term_months: 12, benchmark_rate: 0.13, performance_fee_pct: 0.20,
    risk_profile: 'Low-Medium', risk_color: '#22c55e', icon: 'fa-heart', color: '#eda5ff',
    badge_class: 'badge--purple', sort_order: 10,
  },
  {
    product_type: 'gridfarmer', label: 'GridFarmer', headline: 'Buy a hectare, not a fund.',
    description: 'Own a uniquely identified 1-hectare white maize GPS grid. Your return is tethered to the physical yield of your specific plot — satellite-monitored, GPS-verified at harvest. Not a pool, not an index.',
    key_details: [
      'Direct production rights on a named 1-ha GPS grid',
      'Return = actual yield (tons) × SAFEX harvest-window VWAP',
      'Fortnightly NDVI satellite monitoring during growing season',
      'Hardware-logged yield at harvest — no manual reporting',
      'Option B: embedded MPCI insurance underwritten by Santam Agriculture',
      'Outside CISCA perimeter — non-pooled structure',
      'Launching October 2026 — Maize Draft season',
    ].join('\n'),
    min_investment: 17000, term_months: 12, benchmark_rate: 0, performance_fee_pct: 0,
    risk_profile: 'High', risk_color: '#ff5229', icon: 'fa-seedling', color: '#65ed00',
    badge_class: 'badge--green', partner_name: 'GridFarmer', sort_order: 8,
  },
  ...EIF_PRODUCTS,
];

async function seedProducts() {
  try {
    const { rows } = await pool.query('SELECT COUNT(*) AS count FROM products');
    if (parseInt(rows[0].count, 10) > 0) {
      console.log('ℹ️  Products table already has data — skipping seed.');
      return;
    }
    for (const p of DEFAULT_PRODUCTS) {
      await pool.query(
        `INSERT INTO products
           (id, product_type, label, headline, description, key_details,
            min_investment, term_months, benchmark_rate, performance_fee_pct,
            risk_profile, risk_color, icon, color, badge_class, partner_name,
            sector, category, sort_order,
            /* An EIF product is seeded DORMANT. This is the path a fresh
               database takes — DEFAULT_PRODUCTS spreads EIF_PRODUCTS in, so
               changing only the top-up step further down left a new
               environment installing them active, and the Ethical &
               Interest-Free tab appeared to every investor the moment the
               server booted. The standard products keep the column default. */
            is_active)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)
         ON CONFLICT (product_type) DO NOTHING`,
        [
          `PROD-${p.product_type.toUpperCase()}`, p.product_type, p.label, p.headline,
          p.description, p.key_details, p.min_investment, p.term_months, p.benchmark_rate,
          p.performance_fee_pct, p.risk_profile, p.risk_color, p.icon, p.color,
          p.badge_class, p.partner_name || null, p.sector || null,
          p.category || 'standard', p.sort_order,
          (p.category || 'standard') !== 'eif',
        ]
      );
    }
    console.log('✅ Default products seeded.');
  } catch (err) {
    console.error('[seedProducts] error:', err.message);
  }
}

const SEED_TESTIMONIALS = [
  { display_name: 'Sello Moja',         initials: 'SM', body: 'Platform is easy to use. Returns out perform all banks for all investments. Thanks for listening to us and introducing minor accounts. Real growth and nice diversification portfolios.' },
  { display_name: 'Kabelo Rakgantso',   initials: 'KR', body: 'The organisation really projected their company\'s value proposition fully towards me as their new client and my money is in safe hands.' },
  { display_name: 'Travis Dikoko',      initials: 'TD', body: 'Great app for investing. I love it!' },
  { display_name: 'Russel Chiume',      initials: 'RC', body: 'For someone who is new to investing, it is very helpful with guiding you to investments that suit your needs and pocket.' },
  { display_name: 'William Keenan',     initials: 'WK', body: 'A professional service and great investment return.' },
  { display_name: 'Nhlakanipho Mzobe',  initials: 'NM', body: 'The entire process was quite seamless. Very impressed with your App. I absolutely have no complaints.' },
  { display_name: 'Nolukholo Gamede',   initials: 'NG', body: 'Customer service yase SV Capital is beautiful.' },
  { display_name: 'Roland Hepson',      initials: 'RH', body: "I'm very happy with my experience and have no complaints." },
];

async function seedTestimonials() {
  try {
    // Allow admin-seeded testimonials that aren't tied to a specific investor account
    await pool.query(`ALTER TABLE testimonials ALTER COLUMN investor_id DROP NOT NULL`).catch(() => {});
    for (const t of SEED_TESTIMONIALS) {
      await pool.query(
        `INSERT INTO testimonials (rating, body, display_name, initials, status, approved_at)
         SELECT 5, $1, $2, $3, 'approved', NOW()
          WHERE NOT EXISTS (
            SELECT 1 FROM testimonials WHERE display_name = $2 AND investor_id IS NULL
          )`,
        [t.body, t.display_name, t.initials]
      );
    }
    console.log('✅ Seeded testimonials ready.');
  } catch (err) {
    console.error('[seedTestimonials] error:', err.message);
  }
}

async function autoSetup() {
  if (!process.env.DATABASE_URL) {
    console.log('⚠️  Skipping auto-setup: DATABASE_URL not set.');
    return;
  }

  /* Each step runs on its own.

     This used to be one long try/catch: the first statement to throw skipped
     every step after it, and the catch logged one line and resolved as though
     nothing had happened. A container could boot for months with half its
     schema missing and the only trace was a single line in the deploy log.

     Worse, two `return`s in the COO step exited autoSetup outright. On any
     database where the COO account already exists — which is every production
     boot — steps 4 through 10 never ran at all. Those are not seeds; they are
     migrations: the end_date backfill, the smme → short_term rename, the
     cattle_cycles backfill. Wrapping each step in its own function is what
     makes those `return`s mean "this step is done" rather than "abandon the
     rest of the setup".

     A failed step is recorded and the rest continue, because a partial schema
     is worse than a partial seed and the two used to fail together. */
  const failures = [];

  const step = async (name, fn) => {
    try {
      await fn();
    } catch (err) {
      failures.push({ name, message: err.message });
      console.error(`❌ [setup] step failed — ${name}: ${err.message}`);
    }
  };

  try {
    console.log('🔄 Running auto-setup (migrate + seed if empty)…');

    await step("1. Create all tables", async () => {
      // 1. Create all tables
      await pool.query(SCHEMA);
      console.log('✅ Schema ready.');
    });

    await step("1b. Add new columns to existing", async () => {
      // 1b. Add new columns to existing tables (safe — IF NOT EXISTS)
      await pool.query(`
        DO $$ BEGIN
          /* COLLECTING A CONTRIBUTION WITHOUT ASKING EVERY MONTH.
             A stokvel is a group of people paying a fixed amount on a fixed
             day, and every one of them had to remember to do it by hand.
             Most of what the arrears screen shows is not somebody refusing
             to pay; it is friction. A member can now have their contribution
             taken from the card already on their main account.

             HERE rather than beside the other column additions earlier in
             this file: those run interleaved with the CREATE TABLEs, and
             stokvel_members is created LATER than that point. Altering a
             table that does not exist yet aborts the whole batch, which took
             every other table down with it. */
          BEGIN ALTER TABLE stokvel_members ADD COLUMN autopay_enabled BOOLEAN NOT NULL DEFAULT false; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE stokvel_members ADD COLUMN autopay_enabled_at TIMESTAMPTZ; EXCEPTION WHEN duplicate_column THEN NULL; END;
          /* What happened last time this obligation was collected. A card
             that keeps declining must not be retried for ever. */
          BEGIN ALTER TABLE stokvel_contributions ADD COLUMN autopay_attempted_at TIMESTAMPTZ; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE stokvel_contributions ADD COLUMN autopay_attempts INTEGER NOT NULL DEFAULT 0; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE stokvel_contributions ADD COLUMN autopay_last_error TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          /* WHEN A CARD PAYMENT IS TAKEN BACK.
             The webhook handled charge.success and dropped everything else,
             so a dispute or a refund meant Paystack clawed the money back
             from us while the client's wallet still showed the credit. These
             mark the original so a statement, a reconciliation and a human
             can all see that the row no longer represents money we hold. */
          /* WHICH GATEWAY PUT THIS ROW HERE, if any.
             Reconciling against Paystack needs to know which of our rows
             Paystack should also have. The first attempt guessed from the
             reference prefix, which missed exactly the rows that matter: a
             credit the gateway no longer has is the one whose reference
             nobody thought to add to the list. Recorded instead of inferred. */
          BEGIN ALTER TABLE transactions ADD COLUMN gateway TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE transactions ADD COLUMN reversed_at TIMESTAMPTZ; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE transactions ADD COLUMN reversed_reference TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          /* WHO REVERSED A COMPLETED TRANSACTION, AND WHY.
             Staff can now change a completed deposit or wallet debit to
             'reversed' when it was a mistake, which takes its effect back
             out of the wallet in the same step. That is client money moving
             with no business event behind it, so the row carries the name
             and the reason. Both are withheld from clients (STRIP_COLS). */
          BEGIN ALTER TABLE transactions ADD COLUMN reversed_by TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE transactions ADD COLUMN reversal_reason TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE investors ADD COLUMN last_auto_fica_check TIMESTAMPTZ; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE investors ADD COLUMN fica_auto_status TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          /* WHEN THE SANCTIONS SCREEN LAST RAN, which is not when the check
             last ran. A screen-only run must not push a client's annual full
             re-check out by a year, and the full check's stamp cannot say
             whether any list was read — sanctions_check_status defaults to
             'skipped' and every row written before that column existed
             carries it. Two stamps, two windows. See services/ficaPolicy.js. */
          BEGIN ALTER TABLE investors ADD COLUMN last_sanctions_check TIMESTAMPTZ; EXCEPTION WHEN duplicate_column THEN NULL; END;
          /* Why this client is on the manual route — non-resident, or under
             the automated threshold. fica_auto_status says 'manual' and the
             old code left the reason in a log line, so staff opening the
             client could see that it was manual and not why. */
          BEGIN ALTER TABLE investors ADD COLUMN fica_manual_reason TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE investors ADD COLUMN xp_points INT DEFAULT 0; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE investors ADD COLUMN xp_level TEXT DEFAULT 'seed'; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE investors ADD COLUMN investor_profile JSONB DEFAULT '{}'; EXCEPTION WHEN duplicate_column THEN NULL; END;
          /* Set by the investor in the Ethical and Interest-Free section: do not
             credit interest to my wallet.
             The platform imports interest from 3PIM and credits it to investor
             wallets and sub-accounts. An EIF client's money passes through the
             same wallet, so without this the offering would be paying riba into
             the account of the person who chose it. The interest run reads this
             and reports what it withheld. */
          BEGIN ALTER TABLE investors ADD COLUMN interest_free_election BOOLEAN DEFAULT false; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE support_tickets ADD COLUMN investor_name TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE support_tickets ADD COLUMN investor_email TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE support_tickets ADD COLUMN admin_response TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE support_tickets ADD COLUMN proof_attached BOOLEAN DEFAULT false; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE support_tickets ADD COLUMN proof_filename TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE support_tickets ADD COLUMN file_url TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE kyc_documents ADD COLUMN sub_account_id TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE kyc_documents ADD COLUMN file_data TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE kyc_documents ADD COLUMN investor_name TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE kyc_documents ADD COLUMN reviewed_date TIMESTAMPTZ; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE transactions ADD COLUMN sub_account_id TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE investments ADD COLUMN sub_account_id TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE audit_events ADD COLUMN actor_role TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE audit_events ADD COLUMN actor_id TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE audit_events ADD COLUMN platform TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE investment_pools ADD COLUMN cycled_at TIMESTAMPTZ; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE investment_pools ADD COLUMN source_id TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE product_factsheets ADD COLUMN period_date DATE; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN CREATE INDEX IF NOT EXISTS factsheets_period_idx ON product_factsheets(period_date DESC); EXCEPTION WHEN others THEN NULL; END;
          /* Backfill the period from the pool the sheet belongs to. A sheet is
             attached to one pool and reports on that pool's month, so the pool
             is a better source for it than the words in a filename — and it is
             a source that cannot be typed wrong. Where the pool has no close
             date, the month is left NULL and the portal falls back to reading
             the name, as it did for everything before this column existed. */
          BEGIN
            UPDATE product_factsheets f
               SET period_date = date_trunc('month', p.end_date)::date
              FROM investment_pools p
             WHERE p.id = f.pool_id
               AND f.period_date IS NULL
               AND p.end_date IS NOT NULL;
          EXCEPTION WHEN others THEN NULL; END;
          -- Merge legacy 'paid_out' status into 'matured' (pools + investments)
          BEGIN UPDATE investment_pools SET status = 'matured' WHERE status = 'paid_out'; EXCEPTION WHEN others THEN NULL; END;
          BEGIN UPDATE investments      SET status = 'matured' WHERE status = 'paid_out'; EXCEPTION WHEN others THEN NULL; END;
          BEGIN ALTER TABLE investors ADD COLUMN fica_status TEXT DEFAULT 'pending'; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE maturity_instructions ADD COLUMN investor_name TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE maturity_instructions ADD COLUMN pool_name TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE maturity_instructions ADD COLUMN instruction_type TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE maturity_instructions ADD COLUMN custom_payout_amount NUMERIC(18,2) DEFAULT 0; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE maturity_instructions ADD COLUMN submitted_date TIMESTAMPTZ; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE maturity_instructions ADD COLUMN total_payout NUMERIC(18,2) DEFAULT 0; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE maturity_instructions ADD COLUMN reinvest_pool_id TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE investments ADD COLUMN switch_product_type TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE investments ADD COLUMN custom_payout_amount NUMERIC(18,2); EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE cattle_animals ADD COLUMN dim_tag TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          /* What this animal actually sold for. The cycle has had a total and a
             price-per-head since the import; neither says what any individual
             beast fetched, so a batch sold in two lots at two prices could only
             ever be recorded as an average. With this, a cycle's sale value can
             be the sum of its animals rather than a figure typed over them. */
          BEGIN ALTER TABLE cattle_animals ADD COLUMN sale_value NUMERIC(18,2); EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE cattle_animals ADD COLUMN extra_colour_tag TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          -- The Add/Edit Animal form has always collected Exit Mass and the animals
          -- table has always had a column for it, but cattle_animals never did. The
          -- generic tables API builds its INSERT from the body keys, so every save
          -- from that form died on: column "exit_mass" does not exist. The
          -- console reported "Error saving animal: API 500" — no animal could be
          -- added or edited by hand at all. Exit mass is also the only way to know
          -- what an animal actually gained, so nothing downstream could measure it.
          BEGIN ALTER TABLE cattle_animals ADD COLUMN exit_mass NUMERIC(10,2); EXCEPTION WHEN duplicate_column THEN NULL; END;
          -- Same story on the cost ledger, and worse: the Cycle Costs tab wrote
          -- cost_type, cost_date, supplier, cycle_name, per_animal, animals_count
          -- and status, and cattle_costs had none of them. Every "Add Cost" died
          -- on the first missing column, so not one cost entry could ever be
          -- recorded — which is also why NAV had nothing real to deduct and fell
          -- back on a modelled feed rate. The three that already existed under
          -- other names (category, date, vendor) stay as they are and the console
          -- now uses those names; these are the three that were genuinely absent.
          BEGIN ALTER TABLE cattle_costs ADD COLUMN per_animal NUMERIC(18,2); EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE cattle_costs ADD COLUMN animals_count INT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE cattle_costs ADD COLUMN status TEXT DEFAULT 'pending'; EXCEPTION WHEN duplicate_column THEN NULL; END;

          -- FUND OPS. Same class again, found by check-schema-contract rather
          -- than by hand this time. The console wrote sixteen columns fund_runs
          -- did not have, so no fund run could be created, started, completed or
          -- have its returns calculated, and the seeded runs rendered as zeros.
          --
          -- Seven of those sixteen were RENAMES of columns that already exist
          -- (capital_deployed/principal_amount, benchmark_rate/annual_rate and
          -- so on) and the console was moved onto the existing names instead —
          -- seed.js and the admin console already speak them, and two columns
          -- meaning one thing is how this drift started. These eight are the
          -- ones with no equivalent, so they are genuinely new.
          BEGIN ALTER TABLE fund_runs ADD COLUMN pool_id TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE fund_runs ADD COLUMN pool_name TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE fund_runs ADD COLUMN run_type TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          -- annual_rate is the benchmark the run was sold at; actual_rate is what
          -- it delivered. The console compares them to compute alpha, so they
          -- cannot share a column.
          BEGIN ALTER TABLE fund_runs ADD COLUMN actual_rate NUMERIC(8,6); EXCEPTION WHEN duplicate_column THEN NULL; END;
          -- management_fee/performance_fee are amounts in rands; these are the
          -- rates they were struck at, and are needed to recompute a run.
          BEGIN ALTER TABLE fund_runs ADD COLUMN management_fee_pct NUMERIC(8,6); EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE fund_runs ADD COLUMN performance_fee_pct NUMERIC(8,6); EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE fund_runs ADD COLUMN created_by TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE fund_runs ADD COLUMN completed_date TIMESTAMPTZ; EXCEPTION WHEN duplicate_column THEN NULL; END;

          -- investor_allocations went the other way. Its schema carries a
          -- fund-run-shaped model (fund_run_id, amount, nav_share) and the
          -- console carries a much richer one — who the investor is, which
          -- product, what was committed versus paid, the rate, the term and the
          -- expected payout. Nothing on the server writes this table at all, so
          -- the console's model is the only model there has ever been, and the
          -- columns are added rather than the console cut down to fit.
          BEGIN ALTER TABLE investor_allocations ADD COLUMN investor_name TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE investor_allocations ADD COLUMN investor_email TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE investor_allocations ADD COLUMN product_type TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE investor_allocations ADD COLUMN entity_id TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE investor_allocations ADD COLUMN entity_name TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE investor_allocations ADD COLUMN capital_committed NUMERIC(18,2); EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE investor_allocations ADD COLUMN capital_paid NUMERIC(18,2); EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE investor_allocations ADD COLUMN allocation_pct NUMERIC(10,6); EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE investor_allocations ADD COLUMN annual_rate NUMERIC(8,6); EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE investor_allocations ADD COLUMN term_days INT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE investor_allocations ADD COLUMN start_date TIMESTAMPTZ; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE investor_allocations ADD COLUMN maturity_date TIMESTAMPTZ; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE investor_allocations ADD COLUMN expected_payout NUMERIC(18,2); EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE investor_allocations ADD COLUMN actual_payout NUMERIC(18,2); EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE investor_allocations ADD COLUMN notes TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;

          -- Dismissing a notification is not the same as reading it, and the
          -- console has always tried to record both. Without this column the
          -- dismiss button failed silently and the notification came back.
          BEGIN ALTER TABLE fund_notifications ADD COLUMN is_dismissed BOOLEAN DEFAULT false; EXCEPTION WHEN duplicate_column THEN NULL; END;
          /* How many signatory approvals it takes to get money out. NULL
             until a mandate is captured; the gate refuses a stokvel
             withdrawal rather than guessing a default. */
          /* ── Access terms ──────────────────────────────────────────
             Wallets are interest bearing, and the price of the return is
             notice: a withdrawal is payable 48 hours after it is asked for,
             or on a date the account has set, whichever is later.

             withdrawal_date is OPT-IN and is the shape a stokvel needs —
             funds committed until, say, the first of December. It is a
             floor, not a schedule: once the date has passed, ordinary
             notice applies again and the group sets a new one. Modelling a
             recurring December would be guessing at a rule nobody has
             written down.

             The notice itself lives in platform_settings
             (withdrawal_notice_hours) so it can be changed, or set to zero,
             without a deploy. transactions.available_at is when the money
             may actually be paid, decided when the request is made and
             checked again at approval — stamping it once means a later
             change to the setting cannot move money that a client has
             already been promised on a date. */
          /* A stokvel authority covers money LEAVING the group wallet, and
             an investment does that as surely as a withdrawal. kind says
             which; pool_id is where an investment is approved to go. */
          BEGIN ALTER TABLE stokvel_withdrawal_requests ADD COLUMN kind TEXT NOT NULL DEFAULT 'withdrawal'; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE stokvel_withdrawal_requests ADD COLUMN pool_id TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE stokvel_withdrawal_requests ADD COLUMN exit_investor_id TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          /* Three kinds now, not two: an exit is group money leaving, so it
             clears the same mandate. The constraint is DROPPED and re-added
             rather than added with EXCEPTION duplicate_object, which on a
             database that already has the two-value version would keep the
             old one and refuse every exit while reporting success. */
          BEGIN ALTER TABLE stokvel_withdrawal_requests DROP CONSTRAINT swr_kind_chk; EXCEPTION WHEN undefined_object THEN NULL; END;
          BEGIN ALTER TABLE stokvel_withdrawal_requests ADD COLUMN payout_id TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          /* A FINE IS AN OBLIGATION, not a separate concept. Effectively every
             stokvel constitution has them, and the platform had none. Carried
             on stokvel_contributions so arrears, the chase, paying in oldest
             first and the deduction at exit or payout all work on it unchanged
             \u2014 the alternative was a parallel table and five places that would
             each have had to learn about it.

             Each fine gets a UNIQUE period_label (FINE-<id>), so the existing
             (sub_account_id, investor_id, period_label) unique index never
             collides and needs no migration: two fines in one month for one
             member are two rows, which a period-keyed index could not hold. */
          BEGIN ALTER TABLE stokvel_contributions ADD COLUMN kind TEXT NOT NULL DEFAULT 'contribution'; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE stokvel_contributions ADD CONSTRAINT stokvel_contributions_kind_chk
            CHECK (kind IN ('contribution','fine')); EXCEPTION WHEN duplicate_object THEN NULL; END;
          BEGIN ALTER TABLE stokvel_contributions ADD COLUMN note TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE stokvel_contributions ADD COLUMN levied_by TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          /* What THIS member pays, when the group's constitution does not set
             one amount for everybody. Null falls back to the schedule, which
             is what every existing stokvel does. */
          BEGIN ALTER TABLE stokvel_members ADD COLUMN contribution_amount NUMERIC(18,2); EXCEPTION WHEN duplicate_column THEN NULL; END;
          /* A fourth kind: the group paying itself out. Dropped and re-added
             again rather than added with EXCEPTION duplicate_object, which on
             a database holding the three-value version would keep the old one
             and refuse every payout while reporting success. */
          BEGIN ALTER TABLE stokvel_withdrawal_requests DROP CONSTRAINT swr_kind_chk; EXCEPTION WHEN undefined_object THEN NULL; END;
          /* A fifth kind: a change to the mandate itself, approved by the
             signatories like money (services/stokvelMandateChange.js). Widened
             HERE rather than dropped and re-added further down: this line runs
             on every deploy, and re-adding the four-value list over a stored
             mandate row would fail the whole step. A mandate change moves no
             money, so it is the one kind whose amount may be zero, and what
             it changes is carried in mandate_change. */
          BEGIN ALTER TABLE stokvel_withdrawal_requests ADD CONSTRAINT swr_kind_chk CHECK (kind IN ('withdrawal','investment','exit','payout','mandate','notice_deposit')); EXCEPTION WHEN duplicate_object THEN NULL; END;
          BEGIN ALTER TABLE stokvel_withdrawal_requests ADD COLUMN mandate_change JSONB; EXCEPTION WHEN duplicate_column THEN NULL; END;
          /* The members' proposal an investment request was raised from, when
             it was. Context for the signatories, never an authority. */
          BEGIN ALTER TABLE stokvel_withdrawal_requests ADD COLUMN proposal_id TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          /* Who set a contribution schedule, now that the committee sets it
             itself (services/stokvelSchedule.js). Null on a schedule staff
             set in the console. */
          BEGIN ALTER TABLE stokvel_contribution_schedules ADD COLUMN set_by TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          /* The 1% platform fee charged on top of money into the notice fund,
             recorded on the order it was charged with. */
          BEGIN ALTER TABLE notice_fund_orders ADD COLUMN fee NUMERIC(18,2); EXCEPTION WHEN duplicate_column THEN NULL; END;
          /* The ACTUAL return a month earned, posted by the fund's managers once
             the month has ended. Where it is posted it replaces the projection
             for that month in every price (services/noticeFund.priceFrom).
             May be negative: a month can lose money. Final once posted. */
          BEGIN ALTER TABLE notice_fund_rates ADD COLUMN actual_rate NUMERIC(9,6); EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE notice_fund_rates ADD COLUMN actual_posted_by TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE notice_fund_rates ADD COLUMN actual_posted_at TIMESTAMPTZ; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE notice_fund_rates ADD CONSTRAINT nfr_actual_bounds
            CHECK (actual_rate IS NULL OR (actual_rate > -0.5 AND actual_rate < 0.2)); EXCEPTION WHEN duplicate_object THEN NULL; END;
          ALTER TABLE stokvel_withdrawal_requests DROP CONSTRAINT IF EXISTS stokvel_withdrawal_requests_amount_check;
          /* 'dissolve' joins 'mandate' as a decision with no sum attached:
             winding a group up is not an amount, it is the end of the
             group. Both constraints are DROPPED and re-added rather than
             guarded with duplicate_object, because a constraint that
             already exists under the same name keeps its OLD definition
             and the new kind is rejected by a rule nobody can see. */
          ALTER TABLE stokvel_withdrawal_requests DROP CONSTRAINT IF EXISTS swr_amount_chk;
          ALTER TABLE stokvel_withdrawal_requests ADD CONSTRAINT swr_amount_chk
            CHECK (amount > 0 OR kind IN ('mandate','dissolve'));
          ALTER TABLE stokvel_withdrawal_requests DROP CONSTRAINT IF EXISTS swr_kind_chk;
          ALTER TABLE stokvel_withdrawal_requests ADD CONSTRAINT swr_kind_chk
            CHECK (kind IN ('withdrawal','investment','exit','payout','mandate',
                            'notice_deposit','dissolve'));
          /* AND THE OTHER HALF OF THE SAME CHANGE, missed when 'dissolve'
             was added above. routes/stokvels.js ends every membership with
             status = 'ended' when a group is wound up, and the member
             constraint allowed only invited/active/exited — so the UPDATE
             threw, the whole transaction rolled back, and a group whose
             signatories had agreed to close it and whose members had been
             paid out was simply never closed. The error reached the log and
             nothing else: the member saw a toast and a group still listed
             as active.

             'ended' rather than reusing 'exited' on purpose. An exit is one
             person leaving a group that carries on, with a share settled
             and possibly a debt still owed to them; a wind-up is everybody
             at once with nothing left to settle. Reading the second as the
             first would have anything that looks for people owed money
             looking at the whole former roster. */
          ALTER TABLE stokvel_members DROP CONSTRAINT IF EXISTS stokvel_members_status_check;
          ALTER TABLE stokvel_members DROP CONSTRAINT IF EXISTS sm_status_chk;
          ALTER TABLE stokvel_members ADD CONSTRAINT sm_status_chk
            CHECK (status IN ('invited','active','exited','ended'));
          BEGIN ALTER TABLE sub_accounts ADD COLUMN withdrawal_date DATE; EXCEPTION WHEN duplicate_column THEN NULL; END;
          /* ── The foreign investor funds process ────────────────────────
             Residency, not nationality, is what the Reserve Bank's reporting
             turns on: a South African living in London is a non-resident and
             a Kenyan living here is not. The form has always asked for a
             country of residence and only ever kept it inside a notes
             string, so there was nothing to filter, report or gate on. */
          BEGIN ALTER TABLE investors ADD COLUMN country_of_residence TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE investors ADD COLUMN residency_status TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          /* The US person declaration. false is the only value that can
             exist for a live account — a true answer is refused at signup
             before an account is created — but the column holds a boolean
             rather than a flag because "declared they are not" and "was
             never asked" are different facts, and only the first is
             evidence. The wording agreed to is stored with it, as the FICA
             consent stores its own version. */
          BEGIN ALTER TABLE investors ADD COLUMN us_person BOOLEAN; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE investors ADD COLUMN us_person_declared_at TIMESTAMPTZ; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE investors ADD COLUMN us_person_declaration_version TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          /* Where a non-resident is paid at maturity. The platform has only
             ever held a local bank name and account number, which cannot
             address a payment out of the country. */
          BEGIN ALTER TABLE investors ADD COLUMN foreign_bank_name TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE investors ADD COLUMN foreign_bank_country TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE investors ADD COLUMN foreign_swift_bic TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE investors ADD COLUMN foreign_iban TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE investors ADD COLUMN foreign_account_number TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE investors ADD COLUMN foreign_payout_currency TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          /* What a cross-border payment WAS, as reported to the Reserve
             Bank. An investment coded as a loan, a gift or "other" is not a
             filing error to tidy up later — it is a different transaction on
             the record. */
          BEGIN ALTER TABLE transactions ADD COLUMN bop_category TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE transactions ADD COLUMN payout_currency TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          /* The non-resident declaration lives in accepted_client_documents
             with everything else a client has agreed to — same shape, same
             versioning, and it shows up in the console's documents view for
             free. The column carries a CHECK naming the five types that
             existed, so the constraint is replaced rather than the table
             gaining a second home for the same kind of record. */
          BEGIN
            ALTER TABLE accepted_client_documents DROP CONSTRAINT IF EXISTS accepted_client_documents_document_type_check;
            ALTER TABLE accepted_client_documents ADD CONSTRAINT accepted_client_documents_document_type_check
              CHECK (document_type IN ('terms_of_service','privacy_policy','popia_notice',
                                       'fica_consent','risk_disclaimer','non_resident_declaration'));
          EXCEPTION WHEN others THEN NULL; END;
          /* What the automated check decided, or that it was never asked to.
             'manual' is written for a non-resident so the console can say why
             there is no automated result rather than showing a blank. */
          BEGIN ALTER TABLE investors ADD COLUMN fica_auto_status TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          /* When a minor's account was closed and its balance swept back to
             the parent. It lives HERE and not with the early ALTERs beside
             transactions.sub_account_id: that block runs before sub_accounts
             is created, so an ALTER on it there fails the whole of step 1 and
             every table after it. */
          BEGIN ALTER TABLE sub_accounts ADD COLUMN closed_at TIMESTAMPTZ; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE investors    ADD COLUMN withdrawal_date DATE; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE transactions ADD COLUMN available_at TIMESTAMPTZ; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE sub_accounts ADD COLUMN stokvel_quorum INT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          /* How this stokvel's constitution says the pot divides. 'contribution'
             tracks what each member actually put in and when, which is correct
             whenever amounts or joining dates differ; 'equal' is the classic
             stokvel split, where arrears come off your own share. The group's
             choice, not the platform's, and a mandate-level property — changing
             how the pot divides is not something one member may do. */
          BEGIN ALTER TABLE sub_accounts ADD COLUMN share_basis TEXT NOT NULL DEFAULT 'contribution'; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE sub_accounts ADD CONSTRAINT sub_accounts_share_basis_chk
            CHECK (share_basis IN ('contribution','equal')); EXCEPTION WHEN duplicate_object THEN NULL; END;
          /* ── The FOUNDING mandate ─────────────────────────────────
             A group's first mandate cannot be approved by its signatories,
             because it is the thing that creates them. Staff used to type it
             in. Now the founder sets it and everybody else agrees to it BY
             JOINING a group whose rules the invitation stated in full.

             Two columns carry that.

             signatory_nominated_at is a NOMINATION, not an appointment.
             Terms 26.3: "An invitation does not confer signatory status or
             any office." So the invitation says who is being asked, which is
             disclosure, and the nominee becomes a signatory only by their own
             later act. Nothing somebody else does makes a person a signatory.

             mandate_adopted_at shuts the founding window, permanently, the
             moment confirmed signatories first reach the quorum. It is a
             stamp rather than a count because a count would REOPEN: a group
             that later lost a signatory would be back in its founding
             window, and the chairperson could nominate a replacement who
             confirms themselves in — appointing a signatory with no vote,
             which is the whole thing the mandate exists to prevent. */
          BEGIN ALTER TABLE stokvel_members ADD COLUMN signatory_nominated_at TIMESTAMPTZ; EXCEPTION WHEN duplicate_column THEN NULL; END;
          /* HANDING THE CHAIR OVER, and the same shape for the same reason.
             A chairperson is also the sub-account's parent_investor_id, so
             passing the office passes the account — and an account holding
             a group's savings must not land on somebody who has not said
             yes. These two columns are the OFFER; the acceptance is the
             nominee's own act, in services/stokvelChairHandover, exactly as
             signatory_nominated_at is an offer and confirmSignatory is the
             act. Nothing moves until they take it. */
          BEGIN ALTER TABLE stokvel_members ADD COLUMN chair_nominated_at TIMESTAMPTZ; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE stokvel_members ADD COLUMN chair_nominated_by TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE stokvel_invites ADD COLUMN as_signatory BOOLEAN NOT NULL DEFAULT false; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE sub_accounts    ADD COLUMN mandate_adopted_at TIMESTAMPTZ; EXCEPTION WHEN duplicate_column THEN NULL; END;
          /* Every group that already has a working mandate is ALREADY past
             its founding: staff captured it, signatories are in place, and
             the window must not be open for them. Stamped from the roster
             they already have rather than defaulted, so a group that is
             genuinely mid-setup keeps its window. */
          UPDATE sub_accounts s SET mandate_adopted_at = NOW()
           WHERE s.account_type = 'stokvel'
             AND s.mandate_adopted_at IS NULL
             AND s.stokvel_quorum IS NOT NULL
             AND (SELECT COUNT(*) FROM stokvel_members m
                   WHERE m.sub_account_id = s.id AND m.is_signatory
                     AND m.status = 'active') >= s.stokvel_quorum;
          BEGIN ALTER TABLE sub_accounts ADD COLUMN sa_bank_name TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE sub_accounts ADD COLUMN sa_bank_holder TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE sub_accounts ADD COLUMN sa_bank_number TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE sub_accounts ADD COLUMN sa_bank_branch TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE sub_accounts ADD COLUMN sa_bank_type TEXT DEFAULT 'current'; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE sub_accounts ADD COLUMN sa_bank_status TEXT DEFAULT 'none'; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE sub_accounts ADD COLUMN sa_reference TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE sub_accounts ADD COLUMN pim_account_ref TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE products ADD COLUMN sector TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          /* Which offering a product belongs to. 'standard' is everything the
             platform has ever sold; 'eif' is Ethical and Interest-Free. It is
             the product that carries this, not the pool — a pool inherits the
             category from its product_type, so nothing about how pools are
             created, filled or matured changes. */
          BEGIN ALTER TABLE products ADD COLUMN category TEXT DEFAULT 'standard'; EXCEPTION WHEN duplicate_column THEN NULL; END;
          /* Whether the product shows ONLY under its category's own tab. The
             EIF tab has always excluded standard products; this is the other
             direction — an EIF product that should not appear in the general
             grid alongside the interest-bearing ones. */
          BEGIN ALTER TABLE products ADD COLUMN category_exclusive BOOLEAN DEFAULT false; EXCEPTION WHEN duplicate_column THEN NULL; END;
          /* A standard product marked exclusive would be filtered out of the
             only grid that shows it. Nothing writes that combination, but a
             direct database edit could, and the row would then be invisible in
             the portal while looking active in the console. */
          UPDATE products SET category_exclusive = false
           WHERE category_exclusive = true AND COALESCE(category, 'standard') = 'standard';
          BEGIN ALTER TABLE transactions ADD COLUMN date_updated TIMESTAMPTZ; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE push_tokens ADD COLUMN app_version TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE push_tokens ADD COLUMN device_name TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE gifts ADD COLUMN gift_card_url TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE gifts ADD COLUMN product_type TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE gifts ADD COLUMN firebase_id TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE investment_pools ADD COLUMN admin_notes TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE kyc_documents ADD COLUMN expiry_date DATE; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE kyc_documents ADD COLUMN doc_subtype TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE solar_projects ADD COLUMN documents_url TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          -- An attachment could only belong to the REQUEST, so feedback on a
          -- change request could not carry the screenshot or the screen
          -- recording it was about. comment_id being NULL still means "on the
          -- request itself", which is every row that already exists.
          BEGIN ALTER TABLE change_request_attachments ADD COLUMN comment_id TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE change_request_attachments ADD COLUMN file_size INT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE solar_projects ADD COLUMN foxess_device_sn TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          /* course_progress.certificate_id — written by the employee portal on
             the FINAL module of a course and never created here, so the PATCH
             that completes a course failed with "column does not exist". Every
             module submitted fine until the last one; the client does not check
             the response status, so it looked like nothing happened at all. */
          BEGIN ALTER TABLE course_progress ADD COLUMN certificate_id TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE employee_courses ADD COLUMN role_target TEXT DEFAULT 'all'; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE employee_courses ADD COLUMN department TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE employee_courses ADD COLUMN difficulty TEXT DEFAULT 'intermediate'; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE employee_courses ADD COLUMN estimated_minutes INT DEFAULT 30; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE employee_courses ADD COLUMN kpi_dimension TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE employee_courses ADD COLUMN kpi_boost_points INT DEFAULT 5; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE employee_courses ADD COLUMN modules_count INT DEFAULT 3; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE employee_courses ADD COLUMN quiz_questions INT DEFAULT 3; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE employee_courses ADD COLUMN pass_score INT DEFAULT 60; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE employee_courses ADD COLUMN status TEXT DEFAULT 'active'; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE employee_courses ADD COLUMN ai_generated BOOLEAN DEFAULT false; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE employee_courses ADD COLUMN learning_objectives TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE employee_courses ADD COLUMN thumbnail_icon TEXT DEFAULT 'fa-book'; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE employee_courses ADD COLUMN thumbnail_color TEXT DEFAULT '#eda5ff'; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE investors ADD COLUMN pim_account_ref TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE investors ADD COLUMN fica_reviewed_by TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE investors ADD COLUMN bank_account_reviewed_by TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE transactions ADD COLUMN reviewed_by TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE transactions ADD COLUMN reviewed_at TIMESTAMPTZ; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE sub_accounts ADD COLUMN sa_bank_reviewed_by TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
        END $$
      `);
      await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS gifts_firebase_id_idx ON gifts(firebase_id) WHERE firebase_id IS NOT NULL`).catch(() => {});

      // Backfill sa_reference for existing sub-accounts that don't have one
      await pool.query(`
        UPDATE sub_accounts
        SET sa_reference = 'SA-' || UPPER(SUBSTRING(MD5(id) FOR 6))
        WHERE sa_reference IS NULL OR sa_reference = ''
      `).catch(() => {});
      console.log('✅ Investor FICA + gamification columns ready.');

      // 1b2. Seed default products (idempotent — only inserts missing product types)
      await seedProducts();

      // Backfill partner_name for existing products
      await pool.query(`
        UPDATE products SET partner_name = 'Beefcor'            WHERE product_type = 'cattle'                        AND (partner_name IS NULL OR partner_name = '');
        UPDATE products SET partner_name = 'The Solar Experts'  WHERE product_type IN ('solar_7yr','solar_6yr','solar_5yr') AND (partner_name IS NULL OR partner_name = '');
        UPDATE products SET partner_name = 'MoolaLend'          WHERE product_type IN ('short_term','smme')          AND (partner_name IS NULL OR partner_name = '');
      `).catch(() => {});

      // Upsert cattle_12j product (safe on existing deployments)
      await pool.query(`
        INSERT INTO products
          (id, product_type, label, headline, description, key_details,
           min_investment, term_months, benchmark_rate, performance_fee_pct,
           risk_profile, risk_color, icon, color, badge_class, partner_name, sort_order)
        VALUES
          ('PROD-CATTLE_12J', 'cattle_12j', '12J Cattle Investment', 'Tax-efficient cattle returns.',
           'Section 12J tax-incentivised cattle investment. Partner with Beefcor''s feedlot to grow returns while qualifying for a full SARS income tax deduction on invested capital.',
           'Full SARS Section 12J income tax deduction on invested capital
  Cattle enter feedlot at 200–230kg and are raised to 450–500kg
  Returns determined by weight gain and market price per kilogram
  Beefcor guarantees 99% cattle survival rate
  Minimum 5-year holding period for 12J tax benefit',
           5000, 60, 0.13, 0.20, 'Medium-High', '#fec24f', 'fa-cow', '#fec24f', 'badge--gold', 'Beefcor', 9)
        ON CONFLICT (product_type) DO NOTHING
      `).catch(() => {});

      // Upsert iLobola product (safe on existing deployments)
      await pool.query(`
        INSERT INTO products
          (id, product_type, label, headline, description, key_details,
           min_investment, term_months, benchmark_rate, performance_fee_pct,
           risk_profile, risk_color, icon, color, badge_class, sort_order)
        VALUES
          ('PROD-ILOBOLA', 'ilobola', 'iLobola', 'Save for what matters most.',
           'A dedicated savings and growth vehicle designed to help you accumulate funds for lobola. Earn competitive returns while working toward one of life''s most meaningful milestones.',
           'Purpose-built savings vehicle for lobola preparation
  Competitive fixed returns over a defined term
  Flexible contribution amounts
  Withdraw at maturity or roll over to a new cycle',
           500, 12, 0.13, 0.20, 'Low-Medium', '#22c55e', 'fa-heart', '#eda5ff', 'badge--purple', 10)
        ON CONFLICT (product_type) DO NOTHING
      `).catch(() => {});

      // Update short_term key_details to include receivables financing bullet
      await pool.query(`
        UPDATE products
        SET key_details = 'Capital deployed to vetted SMMEs\nReturns from SMME receivables financing & asset-backed loans\nShort investment cycles\nAsset-backed where possible'
        WHERE product_type = 'short_term'
          AND key_details NOT LIKE '%receivables%'
      `).catch(() => {});

      await seedTestimonials();
    });

    await step("1c. Performance indexes each wrapped individually", async () => {
      // 1c. Performance indexes (each wrapped individually so one failure won't abort the rest)
      const indexes = [
        'CREATE INDEX IF NOT EXISTS idx_transactions_investor_id ON transactions(investor_id)',
        'CREATE INDEX IF NOT EXISTS idx_transactions_type ON transactions(type)',
        'CREATE INDEX IF NOT EXISTS idx_transactions_created_at ON transactions(created_at DESC)',
        'CREATE INDEX IF NOT EXISTS idx_investments_investor_id ON investments(investor_id)',
        'CREATE INDEX IF NOT EXISTS idx_investments_status ON investments(status)',
        'CREATE INDEX IF NOT EXISTS idx_investments_pool_id ON investments(pool_id)',
        'CREATE INDEX IF NOT EXISTS idx_investments_end_date ON investments(end_date)',
        'CREATE INDEX IF NOT EXISTS idx_transactions_investment_id ON transactions(investment_id)',
        'CREATE INDEX IF NOT EXISTS idx_support_tickets_investor_id ON support_tickets(investor_id)',
        'CREATE INDEX IF NOT EXISTS idx_support_tickets_status ON support_tickets(status)',
        'CREATE INDEX IF NOT EXISTS idx_kyc_documents_investor_id ON kyc_documents(investor_id)',
        'CREATE INDEX IF NOT EXISTS idx_audit_events_actor_id ON audit_events(actor_id)',
        'CREATE INDEX IF NOT EXISTS idx_audit_events_created_at ON audit_events(created_at DESC)',
        'CREATE INDEX IF NOT EXISTS idx_investors_status ON investors(status)',
        'CREATE INDEX IF NOT EXISTS idx_investors_fica_status ON investors(fica_status)',
        'CREATE INDEX IF NOT EXISTS idx_investment_waitlist_pool_id ON investment_waitlist(pool_id)',
        'CREATE INDEX IF NOT EXISTS idx_investment_waitlist_investor_id ON investment_waitlist(investor_id)',
      ];
      for (const sql of indexes) {
        try {
          await pool.query(sql);
        } catch (idxErr) {
          console.warn('⚠️  Index creation warning:', idxErr.message);
        }
      }
      console.log('✅ Performance indexes ready.');
    });

    await step("1d. Upgrade transactions reference to UNIQUE", async () => {
      // 1d. Upgrade transactions.reference to UNIQUE if the existing index is plain
      // (required so ON CONFLICT (reference) DO NOTHING works in payments.js + interestCron.js)
      try {
        const { rows: idxInfo } = await pool.query(`
          SELECT ix.indisunique FROM pg_class t
          JOIN pg_index ix ON t.oid = ix.indrelid
          JOIN pg_class i  ON i.oid = ix.indexrelid
          WHERE t.relname = 'transactions' AND i.relname = 'idx_transactions_reference'
        `);
        if (!idxInfo[0]?.indisunique) {
          await pool.query('DROP INDEX IF EXISTS idx_transactions_reference');
          await pool.query('CREATE UNIQUE INDEX idx_transactions_reference ON transactions(reference)');
          console.log('✅ transactions.reference index upgraded to UNIQUE.');
        }
      } catch (idxErr) {
        console.warn('⚠️  Could not upgrade transactions.reference to UNIQUE:', idxErr.message);
      }
    });

    await step("1e. Repair users investor id for", async () => {
      // 1e. Repair users.investor_id for accounts where it is null OR points to a
      // non-existent investor record (e.g. stale demo value like 'INV-001').
      // When this is wrong the JWT carries a bad investorId, the server scopes every
      // query to that phantom ID (WHERE 1=0 equivalent), and the portal shows nothing.
      // Runs on every boot; is a no-op once all rows are correct.
      try {
        const { rowCount } = await pool.query(`
          UPDATE users u
          SET    investor_id = i.id
          FROM   investors i
          WHERE  LOWER(u.email) = LOWER(i.email)
            AND  u.role = 'investor'
            AND  (
              u.investor_id IS NULL
              OR NOT EXISTS (SELECT 1 FROM investors WHERE id = u.investor_id)
            )
        `);
        if (rowCount > 0) {
          console.log(`✅ Repaired users.investor_id for ${rowCount} account(s).`);
        }
      } catch (backfillErr) {
        console.warn('⚠️  investor_id repair warning:', backfillErr.message);
      }
    });

    await step("1f. PE Monitor contract, fee and compliance columns", async () => {
      /* The PE console was built around a percentage-of-AUM fee and an entry
         date. The signed fund management agreements are not that: they fix a
         rand fee, escalating annually on the contract anniversary, of which
         SVC keeps 51% under the partnership agreement. None of those three
         facts had anywhere to live, so they lived in a free-text notes field
         where nothing could compute against them.

         fee_rate and aum_amount stay. A company whose agreement really is a
         percentage of assets still works — fee_basis says which shape the
         agreement is, and every existing row is left on 'percentage'. */
      await pool.query(`
        DO $$
        BEGIN
          -- Contract terms
          BEGIN ALTER TABLE pe_companies ADD COLUMN contract_start_date DATE; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE pe_companies ADD COLUMN contract_end_date DATE; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE pe_companies ADD COLUMN fee_amount NUMERIC(18,2); EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE pe_companies ADD COLUMN fee_basis TEXT DEFAULT 'percentage'; EXCEPTION WHEN duplicate_column THEN NULL; END;
          -- No defaults on these two. A default makes "not agreed" and "agreed
          -- at that value" the same stored value, and the console then prints
          -- "escalating 0%" and "payable within 30 days" as though somebody
          -- had read them off a contract. NULL means nobody has told us.
          BEGIN ALTER TABLE pe_companies ADD COLUMN fee_escalation_pct NUMERIC(8,4); EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE pe_companies ADD COLUMN fee_escalation_note TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE pe_companies ADD COLUMN invoice_terms_days INT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE pe_companies ADD COLUMN invoice_payable_note TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE pe_companies ADD COLUMN svc_share_pct NUMERIC(8,4) DEFAULT 0.51; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE pe_companies ADD COLUMN holding_pct NUMERIC(8,4); EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE pe_companies ADD COLUMN partnership_name TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          -- Business address
          BEGIN ALTER TABLE pe_companies ADD COLUMN address_line1 TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE pe_companies ADD COLUMN address_line2 TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE pe_companies ADD COLUMN address_province TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE pe_companies ADD COLUMN address_postal_code TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          -- Compliance
          BEGIN ALTER TABLE pe_companies ADD COLUMN financial_year_end_month INT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          -- Archiving: a duplicate client has to leave the list without taking
          -- its documents, fees and financials with it.
          BEGIN ALTER TABLE pe_companies ADD COLUMN archived BOOLEAN DEFAULT false; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE pe_companies ADD COLUMN archived_at TIMESTAMPTZ; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE pe_companies ADD COLUMN archived_by TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE pe_companies ADD COLUMN archived_reason TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;

          -- Income-statement lines EBITDA is rebuilt from when the AFS does
          -- not state it, plus the two current figures the liquidity test needs.
          BEGIN ALTER TABLE pe_financials ADD COLUMN tax_expense NUMERIC(18,2); EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE pe_financials ADD COLUMN finance_cost NUMERIC(18,2); EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE pe_financials ADD COLUMN depreciation NUMERIC(18,2); EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE pe_financials ADD COLUMN amortisation NUMERIC(18,2); EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE pe_financials ADD COLUMN current_assets NUMERIC(18,2); EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE pe_financials ADD COLUMN current_liabilities NUMERIC(18,2); EXCEPTION WHEN duplicate_column THEN NULL; END;

          -- Fee rows carry the gross and SVC's share of it. amount stays as
          -- the billed figure so nothing that reads it changes meaning.
          BEGIN ALTER TABLE pe_fees ADD COLUMN gross_amount NUMERIC(18,2); EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE pe_fees ADD COLUMN svc_share_pct NUMERIC(8,4); EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE pe_fees ADD COLUMN svc_share_amount NUMERIC(18,2); EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE pe_fees ADD COLUMN escalation_pct NUMERIC(8,4); EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE pe_fees ADD COLUMN contract_year INT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE pe_fees ADD COLUMN source TEXT DEFAULT 'manual'; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE pe_fees ADD COLUMN xero_invoice_id TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE pe_fees ADD COLUMN currency TEXT DEFAULT 'ZAR'; EXCEPTION WHEN duplicate_column THEN NULL; END;

          -- An update needs the date the thing happened, not only the date it
          -- was typed, and needs to be able to carry the document it is about.
          BEGIN ALTER TABLE pe_updates ADD COLUMN update_date DATE; EXCEPTION WHEN duplicate_column THEN NULL; END;

          -- Deal-side facts that were being kept in the description.
          BEGIN ALTER TABLE pe_deals ADD COLUMN contact_name TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE pe_deals ADD COLUMN contact_email TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE pe_deals ADD COLUMN contact_phone TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE pe_deals ADD COLUMN contact_role TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE pe_deals ADD COLUMN website TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE pe_deals ADD COLUMN registration_number TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE pe_deals ADD COLUMN prospect_fee NUMERIC(18,2); EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE pe_deals ADD COLUMN prospect_fee_basis TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE pe_deals ADD COLUMN holding_pct NUMERIC(8,4); EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE pe_deals ADD COLUMN city TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE pe_deals ADD COLUMN employee_count INT; EXCEPTION WHEN duplicate_column THEN NULL; END;

          -- Documents hang off an update or a BEE year as well as a company
          -- or a deal.
          BEGIN ALTER TABLE pe_documents ADD COLUMN update_id TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE pe_documents ADD COLUMN bee_id TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE pe_documents ADD COLUMN financial_year INT; EXCEPTION WHEN duplicate_column THEN NULL; END;
          BEGIN ALTER TABLE pe_documents ADD COLUMN uploaded_by TEXT; EXCEPTION WHEN duplicate_column THEN NULL; END;
        END $$;
      `);

      /* Databases that already took these columns with their original defaults
         carry a 0 and a 30 that nobody agreed to. Convert those back to NULL
         and drop the defaults — self-limiting, because the conversion only
         runs while the default is still there, so a deliberate 0% flat fee
         entered later is never touched. */
      const defaulted = await pool.query(`
        SELECT column_name FROM information_schema.columns
         WHERE table_name = 'pe_companies'
           AND column_name IN ('fee_escalation_pct','invoice_terms_days')
           AND column_default IS NOT NULL`);
      for (const { column_name } of defaulted.rows) {
        const wasDefault = column_name === 'fee_escalation_pct' ? '0' : '30';
        await pool.query(
          `UPDATE pe_companies SET ${column_name} = NULL
            WHERE ${column_name} = ${wasDefault} AND fee_escalation_note IS NULL AND invoice_payable_note IS NULL`);
        await pool.query(`ALTER TABLE pe_companies ALTER COLUMN ${column_name} DROP DEFAULT`);
      }

      /* The pipeline funnel gains three stages that describe what actually
         happens: an introductory meeting while terms are negotiated, the
         drafting and review of agreements, and active — signed, and billing.
         A CHECK constraint cannot be extended in place, so it is dropped and
         rebuilt. Every existing stage is kept: dropping one would orphan the
         deals sitting on it. */
      await pool.query(`
        ALTER TABLE pe_deals DROP CONSTRAINT IF EXISTS pe_deals_stage_check;
        ALTER TABLE pe_deals ADD CONSTRAINT pe_deals_stage_check CHECK (stage IN (
          'sourcing','intro_meeting','screening','due_diligence','drafting',
          'ic_review','approved','active','closed','declined','exited'));
      `);

      /* Sector list gains FMCG. It is a CHECK nowhere — the column is free
         text and the list lives in the form — so there is nothing to migrate,
         but the index is worth having on a column now filtered on. */
      await pool.query(`CREATE INDEX IF NOT EXISTS pe_companies_archived_idx ON pe_companies(archived)`).catch(() => {});

      /* Existing rows: an update with no date reads as having happened when it
         was written, which is what the console displayed before this column
         existed. Backfilling it means the new date field is never blank on
         historical rows. */
      await pool.query(`UPDATE pe_updates SET update_date = created_at::date WHERE update_date IS NULL`);

      /* Fees already on file are all gross figures billed to the client; SVC's
         share was never recorded. Backfilling from the company's share makes
         the lifetime-revenue total right from day one rather than starting
         from zero. */
      await pool.query(`
        UPDATE pe_fees f
           SET gross_amount = COALESCE(f.gross_amount, f.amount),
               svc_share_pct = COALESCE(f.svc_share_pct, c.svc_share_pct, 0.51),
               svc_share_amount = COALESCE(
                 f.svc_share_amount,
                 ROUND(COALESCE(f.gross_amount, f.amount) * COALESCE(f.svc_share_pct, c.svc_share_pct, 0.51), 2))
          FROM pe_companies c
         WHERE c.id = f.company_id
           AND (f.gross_amount IS NULL OR f.svc_share_amount IS NULL)
      `);
    });

    await step("2a. Always seed PE portfolio companies", async () => {
      // 2a. Always seed PE portfolio companies (idempotent — ON CONFLICT DO UPDATE)
      try {
        await pool.query(`
          INSERT INTO pe_companies
            (id, name, sector, status, aum_amount, entry_date, description)
          VALUES
            ('peco-hb-svc-2025',       'Hillermann Brothers Properties Proprietary Limited', 'Property',      'portfolio', 300000000, '2025-07-01', 'Property holding company partnered with SV Capital.'),
            ('peco-sas-svc-2025',      'Scientific Aquatic Services Pty Ltd',                'Other',         'portfolio', 1000,       '2025-07-01', 'Aquatic services company partnered with SV Capital.'),
            ('peco-gma-svc-2025',      'GM Associates Proprietary Limited',                  'Other',         'portfolio', 50000000,   '2025-07-01', 'Associates firm partnered with SV Capital.'),
            ('peco-edelsenz-svc-2025', 'EdelSenz Proprietary Limited',                       'Other',         'portfolio', 25000000,   '2025-08-01', 'Technology and services company partnered with SV Capital.'),
            ('peco-steelstudio-svc-2026','New Steel Studio Proprietary Limited',             'Manufacturing', 'portfolio', NULL,       '2026-08-01', 'Steel manufacturing company partnered with SV Capital.')
          ON CONFLICT (id) DO UPDATE SET
            name       = EXCLUDED.name,
            sector     = EXCLUDED.sector,
            status     = EXCLUDED.status,
            aum_amount = EXCLUDED.aum_amount,
            entry_date = EXCLUDED.entry_date,
            description = EXCLUDED.description
        `);
        await pool.query(`
          INSERT INTO pe_fees
            (id, company_id, period_start, period_end, amount, status, due_date, notes)
          VALUES
            ('pefee-hb-2025-07',          'peco-hb-svc-2025',          '2025-07-01','2025-07-31', 10400, 'invoiced', '2025-08-01', 'Monthly management fee — 51% SVC R5304 | 49% partner R5096'),
            ('pefee-sas-2025-07',         'peco-sas-svc-2025',         '2025-07-01','2025-07-31', 40000, 'invoiced', '2025-08-01', 'Monthly management fee — 51% SVC R20400 | 49% partner R19600'),
            ('pefee-gma-2025-07',         'peco-gma-svc-2025',         '2025-07-01','2025-07-31', 40000, 'invoiced', '2025-08-01', 'Monthly management fee — 51% SVC R20400 | 49% partner R19600'),
            ('pefee-edelsenz-2025-08',    'peco-edelsenz-svc-2025',    '2025-08-01','2025-08-31', 6500,  'invoiced', '2025-09-01', 'Monthly management fee — 51% SVC R3315 | 49% partner R3185'),
            ('pefee-steelstudio-2026-08', 'peco-steelstudio-svc-2026', '2026-08-01','2026-08-31', 10500, 'invoiced', '2026-09-01', 'Monthly management fee — 51% SVC R5355 | 49% partner R5145')
          ON CONFLICT (id) DO UPDATE SET
            company_id   = EXCLUDED.company_id,
            period_start = EXCLUDED.period_start,
            period_end   = EXCLUDED.period_end,
            amount       = EXCLUDED.amount,
            status       = EXCLUDED.status,
            due_date     = EXCLUDED.due_date,
            notes        = EXCLUDED.notes
        `);
        console.log('✅ PE portfolio companies seeded.');
      } catch (peErr) {
        console.warn('⚠️  PE portfolio seed warning:', peErr.message);
      }

      // 2b-pre. Seed standard SV Capital courses (idempotent — ON CONFLICT DO NOTHING)
      await seedStandardCourses(pool);
    });

    await step("2a-terms. Load the signed agreement terms onto the PE portfolio", async () => {
      /* The five portfolio companies were seeded with a name, a sector and an
         AUM figure. Their actual terms — the partnership, the 51% stake, the
         monthly management fee and its split — were written into a free-text
         notes field by server/db/seed-pe-portfolio.js, where nothing could
         compute against them. Now that there are columns, the terms move into
         them.

         The fee columns hold the ANNUAL gross. Every one of these agreements
         bills monthly, so the annual figure is the monthly fee × 12 and the
         console divides it back down by fee_billing_period for the invoice —
         which is the arithmetic that was wrong before, writing the annual
         figure onto a monthly invoice.

           HB SVC            R10 400/m → R124 800 p.a.  (SVC R5 304/m)
           SAS SVC           R40 000/m → R480 000 p.a.  (SVC R20 400/m)
           GMA SVC           R40 000/m → R480 000 p.a.  (SVC R20 400/m)
           EdelSenz SVC       R6 500/m →  R78 000 p.a.  (SVC R3 315/m)
           Steel Studio SVC  R10 500/m → R126 000 p.a.  (SVC R5 355/m)

         Every SVC share in the seed's notes is exactly 51% of the fee, which
         is what makes 0.51 a reading of the agreements rather than an
         assumption carried over from one of them.

         RUNS AFTER 2a, NOT BEFORE IT. 2a is what creates these five rows on a
         fresh database; loading terms ahead of it would find nothing to update
         and leave a new deployment one boot behind with no sign of it.

         WHAT IS DELIBERATELY NOT SET: the escalation percentage, the payment
         terms and the financial year end are not recorded in the agreements as
         they reach this repository. Filling them with a plausible default —
         7%, 30 days, February — would put numbers nobody agreed to onto a
         fee schedule and an AFS reminder, and they would be indistinguishable
         from terms somebody had actually read off a contract. They stay empty,
         and the console lists which clients are still missing them.

         GUARDED ON fee_amount IS NULL. Once these terms are loaded — or once
         somebody corrects them in the console — this step never touches the
         row again, so a boot cannot undo an edit. */
      const AGREEMENTS = [
        // id, partnership, monthly fee, registration no, sub-sector
        ['peco-hb-svc-2025',          'HB SVC Partnership',           10400, '2001/016603/07', null],
        ['peco-sas-svc-2025',         'SAS SVC Partnership',          40000, '2022/495100/07', 'Aquatic Services'],
        ['peco-gma-svc-2025',         'GMA SVC Partnership',          40000, '2013/194929/07', null],
        ['peco-edelsenz-svc-2025',    'EdelSenz SVC Partnership',      6500, '2025/137242/07', null],
        ['peco-steelstudio-svc-2026', 'Steel Studio SVC Partnership', 10500, '2017/155319/07', null],
      ];

      let loaded = 0;
      for (const [id, partnership, monthly, regNo, subSector] of AGREEMENTS) {
        const { rowCount } = await pool.query(`
          UPDATE pe_companies SET
            fee_basis           = 'amount',
            fee_amount          = $2,
            fee_billing_period  = 'monthly',
            svc_share_pct       = 0.51,
            holding_pct         = COALESCE(holding_pct, 0.51),
            partnership_name    = COALESCE(partnership_name, $3),
            registration_number = COALESCE(registration_number, $4),
            sub_sector          = COALESCE(sub_sector, $5),
            /* The commencement date on the agreement is what was seeded as
               entry_date, and it is the anniversary the escalation clause will
               run off once there is one. */
            contract_start_date = COALESCE(contract_start_date, entry_date),
            updated_at          = NOW()
          WHERE id = $1
            AND fee_amount IS NULL
        `, [id, monthly * 12, partnership, regNo, subSector]);
        loaded += rowCount;
      }
      if (loaded) console.log(`✅ Loaded signed agreement terms for ${loaded} PE portfolio compan${loaded === 1 ? 'y' : 'ies'}.`);

      /* The fee rows already on file are the gross monthly invoices. Their
         SVC share was recorded in a notes string; put it in the column the
         lifetime-revenue total actually reads. */
      await pool.query(`
        UPDATE pe_fees f
           SET gross_amount     = COALESCE(f.gross_amount, f.amount),
               svc_share_pct    = COALESCE(f.svc_share_pct, c.svc_share_pct, 0.51),
               svc_share_amount = COALESCE(f.svc_share_amount,
                 ROUND(COALESCE(f.gross_amount, f.amount) * COALESCE(f.svc_share_pct, c.svc_share_pct, 0.51), 2))
          FROM pe_companies c
         WHERE c.id = f.company_id
           AND (f.gross_amount IS NULL OR f.svc_share_amount IS NULL)
      `);
    });


    await step("2b. Ensure change requests app key", async () => {
      // 2b. Ensure change_requests app key is in every employee's app_access array
      try {
        await pool.query(`
          UPDATE employees
          SET app_access = array_append(app_access, 'change_requests')
          WHERE app_access IS NOT NULL
            AND NOT (app_access @> ARRAY['change_requests']::TEXT[])
        `);
        console.log('✅ change_requests app access ensured for all employees.');
      } catch (crErr) {
        console.warn('⚠️  change_requests access patch warning:', crErr.message);
      }
    });

    await step("2c. Grant moolalend access to CEOs", async () => {
      // 2c. Grant moolalend access to CEOs, Finance Managers, and Executives
      try {
        await pool.query(`
          UPDATE employees
          SET app_access = array_append(app_access, 'moolalend')
          WHERE app_access IS NOT NULL
            AND NOT (app_access @> ARRAY['moolalend']::TEXT[])
            AND (level = 'executive' OR role IN ('CEO', 'Finance Manager'))
        `);
        console.log('✅ moolalend app access granted to eligible employees.');
      } catch (mlErr) {
        console.warn('⚠️  moolalend access patch warning:', mlErr.message);
      }
    });

    await step("2e. Grant the staging environment keys", async () => {
      /* The hub has carried a "Staging Portal" tile for some time and NOBODY
         COULD SEE IT: the key was in the tile registry and in no access list
         at all — not EXECUTIVE_APPS, not the role matrix, not any employee's
         app_access — so getAllowedApps never returned it and the tile was
         filtered out for every person on the platform. Testing staging meant
         knowing the URL by heart.

         Granted to whoever can already administer PRODUCTION. Staging is a
         copy of the platform against a throwaway database, so it is strictly
         less sensitive than the console these people already hold; anyone who
         should not be there should not have 'admin' either. */
      try {
        const { rowCount } = await pool.query(`
          UPDATE employees
          SET app_access = app_access || ARRAY[
                CASE WHEN NOT (app_access @> ARRAY['staging']::TEXT[])       THEN 'staging'       END,
                CASE WHEN NOT (app_access @> ARRAY['staging_admin']::TEXT[]) THEN 'staging_admin' END
              ]::TEXT[]
          WHERE app_access IS NOT NULL
            AND (app_access @> ARRAY['admin']::TEXT[] OR level = 'executive')
            AND NOT (app_access @> ARRAY['staging','staging_admin']::TEXT[])
        `);
        if (rowCount) console.log(`✅ Staging environment access granted to ${rowCount} employee(s).`);
      } catch (stErr) {
        console.warn('⚠️  staging access patch warning:', stErr.message);
      }
    });

    await step("2f. Provision the staging director account", async () => {
      /* Staging runs against its OWN database, so a person who administers
         production has no row here at all and the login page answers the
         deliberately vague "if an account exists" — indistinguishable from a
         typo. Somebody has to be able to get in before anybody can add anyone.

         This step must never run on production, and the guard is the host
         rather than a flag someone could set by accident: the staging domain
         is already a constant in server/index.js for CORS, and production
         serves a different one. STAGING_SEED_DIRECTOR=1 is the escape hatch
         for a staging service on some other hostname — it is checked second,
         and refused outright if the host IS production, so setting it there
         cannot mint a director on the live console. */
      const PRODUCTION_HOSTS = ['platform.svcapital.co.za', 'svcapital.co.za', 'www.svcapital.co.za'];
      const STAGING_HOSTS    = ['svcapital-staging.up.railway.app'];
      const host = String(process.env.RAILWAY_PUBLIC_DOMAIN || process.env.PUBLIC_HOST || '')
        .replace(/^https?:\/\//, '').replace(/[/:].*$/, '').toLowerCase();

      if (PRODUCTION_HOSTS.includes(host)) return;               // never, under any flag
      const onStaging = STAGING_HOSTS.includes(host) ||
                        process.env.STAGING_SEED_DIRECTOR === '1';
      if (!onStaging) {
        /* Silent on production (the host matched above). Anywhere else, say so
           — a staging service whose hostname this does not recognise would
           otherwise skip with no explanation and leave nobody able to log in. */
        if (host) console.log(`ℹ️  Staging director seed skipped — host "${host}" is not the staging domain. Set STAGING_SEED_DIRECTOR=1 on that service if it is staging.`);
        return;
      }

      const email = String(process.env.STAGING_DIRECTOR_EMAIL || 'kagiso@svcapital.co.za')
        .trim().toLowerCase();
      if (!email.endsWith('@svcapital.co.za')) {
        console.warn(`⚠️  Staging director seed skipped — "${email}" is not an @svcapital.co.za address, and PIN login refuses anything else.`);
        return;
      }

      /* app_access is authoritative over the role fallback wherever it is set,
         so it is listed in full rather than left to a role name to imply. */
      const APPS = ['employee', 'team', 'fund', 'admin', 'ifa', 'portal', 'director',
                    'accounting', 'pe_monitor', 'change_requests', 'moolalend',
                    'beefcor_recon', 'staging', 'staging_admin'];

      try {
        const { rows: [existing] } = await pool.query(
          'SELECT id, pin_set, id_number FROM employees WHERE email = $1 LIMIT 1', [email]
        );

        /* A PIN this person already chose is theirs. Re-seeding it on every
           deploy would silently reset their login and hand the new one to
           whoever reads the build log.

           The id_number half of that test repairs the accounts an earlier
           version of this step created. It wrote pin_hash directly and set
           pin_set true, which reads as "already chosen" but was not: it left
           id_number NULL, and with pin_set true the temp-PIN branch never
           runs, so the owner could not replace a PIN that had been printed to
           a build log. A chosen PIN always
           arrives on a row that was seeded with an id_number, so the two
           cases are distinguishable and only the broken one is reset. */
        const keepPin = !!(existing && existing.pin_set && existing.id_number);
        if (existing && existing.pin_set && !existing.id_number) {
          console.log(`♻️  Staging director ${email} was provisioned with a PIN it could never change — reissuing a temporary one.`);
        }

        /* The credential goes in as a TEMPORARY one, down the same path the
           platform onboards every other employee: pin_set false, and
           /staff-enrol/begin validates the submission against the account's
           one-time setup code (written further down, from these same four
           digits), then issues a 15-minute token that only
           /staff-enrol/complete accepts — which attaches a Google
           Authenticator and, on the way through, takes a six-digit PIN of the
           person's own choosing.

           (That used to be /staff-token and /set-pin, back when a PIN was how
           staff signed in. The staff login is an authenticator code now and
           the PIN is only a setup-and-recovery credential, so the route names
           moved. What this seed depends on did not.)

           Writing pin_hash directly instead looks simpler and is a trap. It
           makes pin_set true, the temp-PIN branch is never taken, no setup
           token is ever issued, and /staff-enrol/complete — the only endpoint
           that writes a PIN — has no other caller. The account is then stuck
           for good on a credential printed to the build log, and with no
           authenticator either, which now means it cannot sign in at all. */
        let temp = null;
        if (!keepPin) {
          const supplied = String(process.env.STAGING_DIRECTOR_PIN || '').trim();
          temp = /^\d{4}$/.test(supplied)
            ? supplied
            : String(require('crypto').randomInt(0, 10000)).padStart(4, '0');
        }
        /* Last four digits are the temp PIN; the leading zeros are filler so
           the column holds something id-number-shaped. */
        const idNumber = temp === null ? null : '000000000' + temp;

        const first = email.split('@')[0].split(/[._-]/)[0];
        const name  = first.charAt(0).toUpperCase() + first.slice(1);

        await pool.query(`
          INSERT INTO employees
            (id, first_name, last_name, email, role, level, department, status,
             avatar_initials, avatar_color, app_access, id_number, pin_hash, pin_set,
             login_attempts, login_locked_until, hire_date)
          VALUES ($1, $2, 'SV Capital', $3, 'Director', 'executive', 'Executive',
                  'active', $4, '#eda5ff', $5::TEXT[], $6, NULL, false, 0, NULL, NOW())
          ON CONFLICT (email) DO UPDATE SET
            role       = 'Director',
            level      = 'executive',
            department = 'Executive',
            status     = 'active',
            app_access = EXCLUDED.app_access,
            /* Everything below is frozen once a PIN has been chosen, and
               $7 — not employees.pin_set — decides that, so the repair above
               is the single place the question is answered. */
            id_number  = CASE WHEN $7 THEN employees.id_number ELSE EXCLUDED.id_number END,
            pin_hash   = CASE WHEN $7 THEN employees.pin_hash   ELSE NULL END,
            pin_set    = $7,
            /* A lockout from failed attempts against an account that did not
               exist yet must not outlive the account being created. */
            login_attempts     = 0,
            login_locked_until = NULL
        `, ['EMP-STG-DIR-1', name, email, name.slice(0, 2).toUpperCase(),
            APPS, idNumber, keepPin]);

        /* WHAT THE LOGIN ACTUALLY COMPARES. The four digits above used to be
           the credential by being the tail of id_number, because first login
           checked a submission against the last four digits of that column.
           It no longer does — an ID number is not a secret, and for a real
           member of staff that rule made one a password. First login now
           takes a one-time SETUP CODE, held as a hash, so the same four
           digits are written there as well. id_number keeps its filler: the
           keepPin test above still reads it to tell a chosen PIN from the
           broken accounts an early version of this step made. */
        if (!keepPin) {
          await pool.query(
            `UPDATE employees
                SET setup_code_hash    = $1,
                    setup_code_expires = NOW() + INTERVAL '30 days',
                    setup_code_source  = 'seed',
                    setup_code_sent_at = NOW()
              WHERE email = $2`,
            [await bcrypt.hash(temp, 10), email]);
        }

        if (keepPin) {
          console.log(`✅ Staging director ${email} confirmed — existing PIN left alone.`);
        } else if (process.env.STAGING_DIRECTOR_PIN) {
          console.log(`✅ Staging director ${email} provisioned with the setup code from STAGING_DIRECTOR_PIN. First sign-in sets up an authenticator and asks for a PIN of your own.`);
        } else {
          console.log(`✅ Staging director ${email} provisioned. Setup code: ${temp}`);
          console.log('   It works once — first sign-in sets up Google Authenticator and asks you to choose a six-digit PIN, and this code stops working.');
        }
      } catch (sdErr) {
        console.warn('⚠️  Staging director seed warning:', sdErr.message);
      }
    });

    await step("2d. Migrate change requests id from", async () => {
      // 2d. Migrate change_requests.id from UUID to TEXT if created before fix
      try {
        await pool.query(`
          DO $$
          BEGIN
            IF EXISTS (
              SELECT 1 FROM information_schema.columns
              WHERE table_name = 'change_requests'
                AND column_name = 'id'
                AND data_type = 'uuid'
            ) THEN
              ALTER TABLE change_requests ALTER COLUMN id TYPE TEXT;
            END IF;
          END $$;
        `);
      } catch (migrErr) {
        console.warn('⚠️  change_requests id migration warning:', migrErr.message);
      }
    });

    await step("2. Ensure the COO account exists", async () => {
      // 2. Ensure the COO account exists — upsert so existing users are never wiped
      const { rows: existing } = await pool.query(
        "SELECT id FROM users WHERE email = 'coo@svcapital.co.za' LIMIT 1"
      );

      if (existing.length > 0) {
        const { rows: count } = await pool.query('SELECT COUNT(*) FROM users');
        console.log(`✅ Database already provisioned (${count[0].count} users) — skipping seed.`);
        return;
      }

      /* COO row missing. On a database that already holds users this is not a
         first-time boot — the account was renamed or removed — and throwing here
         aborts auto-setup on every single container start. Only a genuinely
         empty users table needs COO_PASSWORD. */
      const cooPassword = process.env.COO_PASSWORD;
      if (!cooPassword) {
        const { rows: c } = await pool.query('SELECT COUNT(*)::int AS n FROM users');
        if (c[0].n > 0) {
          console.warn(`⚠️  COO account not found but ${c[0].n} users exist — skipping seed. Set COO_PASSWORD to provision one.`);
          return;
        }
        throw new Error('[setup] COO_PASSWORD env var must be set before seeding the database');
      }

      console.log('🌱 Provisioning COO account…');
      const cooHash = await bcrypt.hash(cooPassword, 12);

      await pool.query(`
        INSERT INTO users (email, password_hash, role, first_name, last_name)
        VALUES ('coo@svcapital.co.za', $1, 'director', 'COO', 'SV Capital')
        ON CONFLICT (email) DO UPDATE SET
          password_hash = EXCLUDED.password_hash,
          role          = 'director',
          is_active     = true
      `, [cooHash]);
    });

    await step("4. Seed investment pools operational reference", async () => {
      // 4. Seed investment pools (operational reference data — not personal)
      await pool.query(`
        INSERT INTO investment_pools
          (id, name, product_type, status, target_amount, raised_amount,
           min_investment, annual_rate, term_months, start_date, end_date,
           description, risk_level, investor_count)
        VALUES
          ('POOL-001','Cattle Finance Q1 2024','cattle','closed',2000000,1980000,5000,0.1483,6,
           '2024-01-01','2024-07-01','6-month cattle finance cycle — Limpopo region.','medium',8),
          ('POOL-002','Solar Energy 7-Year','solar','open',5000000,3250000,10000,0.2140,84,
           '2024-03-01','2031-03-01','Premium 7-year solar PPA — guaranteed offtake.','low',12),
          ('POOL-003','SMME Short-Term Q2','short_term','open',1000000,870000,1000,0.1392,5,
           '2024-04-01','2024-09-01','Short-term SMME bridge lending.','high',15),
          ('POOL-004','Delivery Bikes Cycle 3','delivery_bikes','open',1500000,1100000,2500,0.1600,12,
           '2024-02-01','2025-02-01','E-commerce delivery fleet.','medium',10),
          ('POOL-005','Cattle Finance Q2 2024','cattle','open',2500000,1200000,5000,0.1500,6,
           '2024-07-01','2025-01-01','Second cattle cycle — Mpumalanga herd.','medium',5),
          ('POOL-006','Solar Energy 5-Year','solar','open',3000000,750000,10000,0.0641,60,
           '2024-06-01','2029-06-01','Community solar energy 5-year PPA.','low',7),
          ('POOL-007','SMME Q3 Batch','short_term','open',800000,400000,1000,0.1392,5,
           '2024-08-01','2025-01-01','Q3 SMME lending pool.','high',9),
          ('POOL-008','Solar 6-Year Premium','solar','open',4000000,500000,10000,0.1553,72,
           '2024-09-01','2030-09-01','6-year solar with mid-term liquidity window.','low',3),
          ('POOL-009','Cattle Q3 — Karoo Region','cattle','open',1800000,200000,5000,0.1483,6,
           '2024-10-01','2025-04-01','Karoo region cattle cycle.','medium',2),
          ('POOL-010','Delivery Bikes Cycle 4','delivery_bikes','open',2000000,100000,2500,0.1800,12,
           '2024-11-01','2025-11-01','Expanded fleet — last-mile logistics.','medium',1)
        ON CONFLICT (id) DO NOTHING
      `);
    });

    await step("5. Seed platform settings", async () => {
      // 5. Seed platform settings
      await pool.query(`
        INSERT INTO platform_settings (key, value, description) VALUES
          ('platform_name',       'SV Capital',                    'Platform display name'),
          ('company_name',        'SmartVest Financial Services',  'Legal company name'),
          ('fsp_number',          'FSP #52449',                    'FSCA FSP licence number'),
          ('support_email',       'support@svcapital.co.za',       'Support email address'),
          ('min_investment',      '1000',                          'Global minimum investment (ZAR)'),
          ('maintenance_mode',    'false',                         'Maintenance mode'),
          ('currency',            'ZAR',                           'Platform currency'),
          ('eva_rate',            '0.15',                          'EVA rate — % of net-VAT upfront fee allocated to the referring employee'),
          ('resend_emails_enabled','true',                         'Set to false to suppress all outbound Resend emails (maintenance / testing)')
        ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value
      `);
    });

    await step("6. Seed COO employee record for", async () => {
      /* 6. Seed COO employee record (for team/login.html staff portal access)
       *
       * This was a single INSERT … ON CONFLICT (email) DO UPDATE with the id
       * hardcoded to 'EMP-COO-001'. In production that id already belongs to a
       * DIFFERENT employee — one whose email is not coo@svcapital.co.za — so
       * the insert collided on the PRIMARY KEY, which a conflict clause naming
       * `email` does not catch:
       *
       *     duplicate key value violates unique constraint "employees_pkey"
       *     Key (id)=(EMP-COO-001) already exists.
       *
       * The step therefore failed on EVERY production boot, and had done for
       * as long as that row has existed.
       *
       * Split in two so each conflict is handled where it actually arises.
       * The email is the identity here — it is what the staff portal logs in
       * with, and the column is UNIQUE — so an existing COO row is found and
       * updated by email, and the id is only chosen when a row has to be
       * created. Nothing overwrites the employee already holding EMP-COO-001:
       * that is someone's real staff record, and taking their id to satisfy a
       * seed would be a far worse outcome than the failing step. */
      const COO_EMAIL = 'coo@svcapital.co.za';

      /* ── The credential ───────────────────────────────────────────────
         This step used to write id_number = '0000000009001' on every boot, on
         every environment including production.

         At the time, the first-login branch validated a submitted PIN against
         the LAST FOUR DIGITS of id_number when pin_set was false. (It no
         longer reads id_number at all — first sign-in takes a one-time setup
         code — but that is what made this a live credential.) So that value
         published the COO's PIN — 9001 — to anyone who could read this
         repository, for an account seeded at level 'executive', which
         empToJwtRole maps to 'director' and elevateRoleByApps grants all
         fourteen apps. Full admin console.

         There is no admin path to reset a staff PIN: ALWAYS_PROTECTED_COLS
         blocks pin_hash and pin_set through the table API, and
         /staff-enrol/complete only accepts the 15-minute token that
         /staff-enrol/begin issues on a correct PIN, for an account that has no
         authenticator yet. Clearing id_number therefore locks the account rather
         than securing it, so the fix has to replace the credential, not remove
         it — the same temp-PIN path step 2f uses for the staging director, and
         the same path every other employee is onboarded down.

         Three rules, in order of how much they matter:

           1. A chosen PIN is never touched. pin_set true means somebody has
              been through enrolment and chosen their own, so the published
              default was never their way in.
           2. A real id_number is never overwritten. It is PII on a
              FICA-relevant column, and overwriting it is precisely how the
              placeholder came to sit on a live row.
           3. Only the exact published placeholder is rotated, so this runs
              once: after it, id_number is no longer that value and the branch
              is not taken again. */
      const PUBLISHED_PIN_ID = '0000000009001';

      const { rows: [existing] } = await pool.query(
        `SELECT id, id_number, pin_set FROM employees WHERE email = $1`, [COO_EMAIL]);

      /* The fields that are safe to assert on every boot. id_number is not
         among them. */
      const ROLE_FIELDS = `role = 'CEO', level = 'executive', department = 'Executive',
                           status = 'active', avatar_initials = 'CO', avatar_color = '#eda5ff'`;

      const freshTempId = () => {
        const supplied = String(process.env.COO_TEMP_PIN || '').trim();
        const pin = /^\d{4}$/.test(supplied)
          ? supplied
          : String(require('crypto').randomInt(0, 10000)).padStart(4, '0');
        return { pin, idNumber: '000000000' + pin, supplied: /^\d{4}$/.test(supplied) };
      };

      /* The PIN this step issues is what first sign-in compares against, and
         first sign-in no longer reads id_number at all: it takes a one-time
         setup code held as a hash. So wherever a PIN is issued below it is
         written there too. id_number goes on being written beside it only
         because rule 3 above reads it to know the rotation has happened. */
      const writeSetupCode = pin => pool.query(
        `UPDATE employees
            SET setup_code_hash    = $1,
                setup_code_expires = NOW() + INTERVAL '30 days',
                setup_code_source  = 'seed',
                setup_code_sent_at = NOW()
          WHERE email = $2`, [bcrypt.hashSync(pin, 10), COO_EMAIL]);

      if (existing) {
        await pool.query(`UPDATE employees SET ${ROLE_FIELDS} WHERE email = $1`, [COO_EMAIL]);

        if (!existing.pin_set && existing.id_number === PUBLISHED_PIN_ID) {
          const { pin, idNumber, supplied } = freshTempId();
          await pool.query(
            `UPDATE employees SET id_number = $1, login_attempts = 0, login_locked_until = NULL
              WHERE email = $2`, [idNumber, COO_EMAIL]);
          await writeSetupCode(pin);
          console.warn(`🔐 ${COO_EMAIL} was still on the PIN published in this repository. ` +
                       `Rotated.${supplied ? ' New setup code taken from COO_TEMP_PIN.'
                                           : ` One-time setup code: ${pin}`}`);
          console.warn(`   Sign in, set up an authenticator and choose a PIN of your own — this code is only valid until you do.`);
        } else if (!existing.pin_set && !existing.id_number) {
          console.warn(`⚠️  ${COO_EMAIL} has never signed in and has no PIN. They can ask for a setup code ` +
                       `by email from the staff sign-in page, or an administrator can issue one.`);
        }
        return;
      }

      const { rows: [held] } = await pool.query(
        `SELECT email FROM employees WHERE id = 'EMP-COO-001'`);
      const id = held
        ? 'EMP-COO-' + Date.now().toString(36).toUpperCase()
        : 'EMP-COO-001';
      if (held) {
        console.warn(`⚠️  EMP-COO-001 already belongs to ${held.email} — ` +
                     `seeding the COO staff record as ${id} instead.`);
      }

      const { pin, idNumber, supplied } = freshTempId();
      await pool.query(`
        INSERT INTO employees
          (id, first_name, last_name, email, role, level, department,
           status, id_number, pin_hash, pin_set, avatar_initials, avatar_color, xp_points, hire_date)
        VALUES
          ($1, 'COO', 'SV Capital', $2,
           'CEO', 'executive', 'Executive',
           'active', $3, NULL, false, 'CO', '#eda5ff', 0, NOW())
      `, [id, COO_EMAIL, idNumber]);
      await writeSetupCode(pin);
      console.log(`✅ COO staff record created as ${id}.` +
                  (supplied ? ' Setup code taken from COO_TEMP_PIN.' : ` One-time setup code: ${pin}`));
    });

    await step("54. Backfill last_sanctions_check from the screens that did run", async () => {
      /* The column is new, so it is NULL for everybody — including the
         clients whose sanctions screen DID run, whose fica_checks row says
         so. Without this, ficaPolicy would read every one of them as never
         screened and queue a screen they do not need, which at a few
         thousand clients is a few thousand paid provider calls on the first
         night. The stamp is taken from the check that actually read a list:
         'clear' or 'hit', never 'skipped' or 'error'. */
      try {
        const { rowCount } = await pool.query(`
          UPDATE investors i
             SET last_sanctions_check = c.last_screen
            FROM (SELECT investor_id, MAX(check_date) AS last_screen
                    FROM fica_checks
                   WHERE sanctions_check_status IN ('clear','hit')
                     AND investor_id IS NOT NULL
                   GROUP BY investor_id) c
           WHERE c.investor_id = i.id
             AND i.last_sanctions_check IS NULL
        `);
        if (rowCount) console.log(`✅ [setup] stamped ${rowCount} client(s) as already screened.`);
      } catch (err) {
        console.log('⚠️  [setup] could not backfill last_sanctions_check:', err.message);
      }
    });

    await step("7. Backfill investments end date to", async () => {
      // 7. Backfill investments.end_date to match pool's canonical maturity_date.
      //    The portal previously computed end_date client-side (today + term_months),
      //    causing each investor in the same pool to have a different maturity date.
      try {
        const { rowCount } = await pool.query(`
          UPDATE investments i
          SET end_date = ip.maturity_date
          FROM investment_pools ip
          WHERE ip.id = i.pool_id
            AND ip.maturity_date IS NOT NULL
            AND i.status IN ('active', 'waitlist')
            AND (i.end_date IS DISTINCT FROM ip.maturity_date)
        `);
        if (rowCount > 0) console.log(`✅ Backfilled maturity dates for ${rowCount} investment(s).`);
      } catch (bfErr) {
        console.warn('⚠️  Maturity date backfill skipped:', bfErr.message);
      }
    });

    await step("8. Migrate product type smme short", async () => {
      /* 'smme' → 'short_term' everywhere. SMME products are unified under the
         Short Term Investment type. Safe to run repeatedly — every WHERE
         clause is self-limiting.

         "Everywhere" used to mean two tables. product_type is a bare string
         in nine places, with no foreign key to hold them together, so the
         other seven kept their dead value: a recurring instruction pointing
         at a product type that no longer exists, allocations and gifts and
         fund runs the same, and reports grouping by product_type showing a
         phantom SMME bucket. The columns are looked up rather than assumed,
         because several are added by later ALTERs and this step must not
         depend on having run after them. */
      const TARGETS = [
        ['investment_pools',     'product_type'],
        ['investments',          'product_type'],
        ['investments',          'switch_product_type'],
        ['investors',            'recurring_product_type'],
        ['investor_allocations', 'product_type'],
        ['gifts',                'product_type'],
        ['fund_runs',            'product_type'],
        ['product_faqs',         'product_type'],
        ['invest_funnel_events', 'product_type'],
      ];

      try {
        const live = [];
        for (const [table, col] of TARGETS) {
          const { rows } = await pool.query(
            `SELECT 1 FROM information_schema.columns
              WHERE table_schema = 'public' AND table_name = $1 AND column_name = $2`,
            [table, col]
          );
          if (rows.length) live.push([table, col]);
        }

        const moved = [];
        for (const [table, col] of live) {
          const { rowCount } = await pool.query(
            `UPDATE ${table} SET ${col} = 'short_term' WHERE ${col} = 'smme'`
          );
          if (rowCount > 0) moved.push(`${rowCount} ${table}.${col}`);
        }

        /* products.product_type is UNIQUE, so where a short_term product
           already exists the rename cannot happen — it raised a duplicate-key
           error on EVERY boot, swallowed by a .catch() that reported zero rows
           migrated. The SMME row is a leftover duplicate of the row that
           replaced it, and while it stays active the marketplace lists a
           second tile for a product type nothing else refers to any more.

           It is deleted rather than renamed, and only once nothing anywhere
           still points at 'smme' — if a table above failed to migrate, the row
           it depends on must outlive the failure. */
        const { rows: [smme] } = await pool.query(
          `SELECT id, label FROM products WHERE product_type = 'smme'`
        );
        if (smme) {
          const { rows: [short] } = await pool.query(
            `SELECT id FROM products WHERE product_type = 'short_term'`
          );
          if (!short) {
            await pool.query(`UPDATE products SET product_type = 'short_term' WHERE product_type = 'smme'`);
            moved.push('1 products.product_type');
          } else {
            let stragglers = 0;
            for (const [table, col] of live) {
              const { rows } = await pool.query(
                `SELECT COUNT(*)::int AS n FROM ${table} WHERE ${col} = 'smme'`
              );
              stragglers += rows[0].n;
            }
            if (stragglers > 0) {
              console.warn(`⚠️  SMME product row kept — ${stragglers} record(s) still reference 'smme'.`);
            } else {
              await pool.query(`DELETE FROM products WHERE product_type = 'smme'`);
              console.log(`✅ Removed the leftover SMME product ("${smme.label}") — superseded by Short Term Investment.`);
            }
          }
        }

        if (moved.length) console.log(`✅ Migrated smme→short_term: ${moved.join(', ')}.`);
      } catch (bfErr) {
        console.warn('⚠️  smme→short_term migration skipped:', bfErr.message);
      }
    });

    await step("8b. Repair pools that close before they open", async () => {
      /* A pool on a client statement read:

             Short Term Investment - January 2025
             Pool Start 01 Feb 2025    Pool End 31 Jan 2025

         investment_pools.start_date and end_date are the FUNDRAISING WINDOW —
         when the pool opens to money and when it shuts — not the term. The
         cycler sets them that way: open = the previous pool's close + 1 day,
         close = the last day of the month the pool opens in for short_term,
         and the pool is NAMED for the month it closes in. maturity_date is
         close + term_months, and investment_start_date is close + 1 day.

         So on that row the end date is right — it agrees with the pool's own
         name — and the start date is holding what belongs in
         investment_start_date: the day AFTER the close.

         This is not only a display fault. poolCyclerCron carries the same
         warning where it guards against creating one: "a pool that shut before
         it opened, invisible to every query that looks for one still raising."

         THE REPAIR USES EVIDENCE, NOT A GUESS. An investment cannot be placed
         in a pool before the pool opened, so the earliest investment in the
         pool is an upper bound on its open date that came from a real
         transaction. Where a pool has investments, the earliest of those start
         dates is used. Where it has none, the cycler's own rule applies: for a
         window whose close is a month end, the pool opened in that same month,
         so the open date is the first of it. A pool that fits neither is left
         alone and named in the log rather than being moved to a date nobody
         can justify. */
      const { rows: broken } = await pool.query(`
        SELECT p.id, p.name, p.product_type, p.start_date, p.end_date,
               (SELECT MIN(i.start_date) FROM investments i WHERE i.pool_id = p.id) AS first_investment
          FROM investment_pools p
         WHERE p.start_date IS NOT NULL AND p.end_date IS NOT NULL
           AND p.end_date <= p.start_date`);

      if (!broken.length) {
        /* Nothing to say on a healthy database — this step is silent unless it
           has actually moved a date. */
      } else {
        const iso = d => (d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10));
        const fixed = [], unresolved = [];
        for (const p of broken) {
          /* Two independent bounds, and the EARLIER of the two is taken.

             Each is a date the pool was demonstrably open on, not a guess at
             when it opened, so neither on its own is the answer — but the
             earlier one is the more conservative window and is never later
             than the truth. Taking either alone is worse: on a cattle pool
             that raises across two months the month rule lands a month late,
             and on any pool whose first investment arrived mid-window the
             investment date does. */
          const candidates = [];
          if (p.first_investment && iso(p.first_investment) < iso(p.end_date)) {
            candidates.push([iso(p.first_investment), 'earliest investment placed in it']);
          }
          /* Is the close date the last day of its month? Then the window was
             open during that month — the cycler closes short_term on the last
             day of the month the pool opens in. */
          const end = new Date(iso(p.end_date) + 'T00:00:00Z');
          const monthEnd = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() + 1, 0));
          if (iso(end) === iso(monthEnd)) {
            candidates.push([iso(new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), 1))),
                             'close is a month end, so the window was open that month']);
          }
          candidates.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
          let openDate = null, why = '';
          if (candidates.length) {
            openDate = candidates[0][0];
            why = candidates.length > 1
              ? `${candidates[0][1]}; the other bound gave ${candidates[1][0]}`
              : candidates[0][1];
          }
          if (!openDate || openDate >= iso(p.end_date)) {
            unresolved.push(`${p.id} (${p.name}): ${iso(p.start_date)} → ${iso(p.end_date)}`);
            continue;
          }
          await pool.query(
            `UPDATE investment_pools
                SET start_date = $2,
                    /* The value that was in start_date is the day after the
                       close — which is what investment_start_date is for.
                       Kept rather than discarded, unless one is already set. */
                    investment_start_date = COALESCE(investment_start_date, $3),
                    updated_at = NOW()
              WHERE id = $1`,
            [p.id, openDate, iso(p.start_date)]);
          fixed.push(`${p.id} (${p.name}): start ${iso(p.start_date)} → ${openDate} [${why}]`);
        }
        if (fixed.length) {
          console.log(`✅ Repaired ${fixed.length} pool window(s) that closed before they opened:`);
          fixed.forEach(l => console.log(`   · ${l}`));
        }
        if (unresolved.length) {
          console.warn(`⚠️  ${unresolved.length} pool window(s) could not be derived from the data and still`);
          console.warn('   close before they open. Correct these by hand in the admin console:');
          unresolved.forEach(l => console.warn(`   · ${l}`));
        }
      }

      /* Stop it recurring. NOT VALID so a legacy row the repair above could not
         resolve does not fail the boot — the constraint still applies to every
         INSERT and every UPDATE from here on, which is where the bad row came
         from. It is then validated separately, and a failure to validate is
         reported rather than thrown. */
      await pool.query(`
        DO $$
        BEGIN
          ALTER TABLE investment_pools
            ADD CONSTRAINT investment_pools_window_ck
            CHECK (start_date IS NULL OR end_date IS NULL OR end_date > start_date) NOT VALID;
        EXCEPTION WHEN duplicate_object THEN NULL;
        END $$;
      `);
      try {
        await pool.query(`ALTER TABLE investment_pools VALIDATE CONSTRAINT investment_pools_window_ck`);
      } catch (e) {
        console.warn('⚠️  investment_pools window constraint not validated — some existing row still ' +
                     'closes before it opens: ' + e.message);
      }
    });

    await step("8c. Reconcile course jobs left running by a restart", async () => {
      /* A job that was mid-generation when the process stopped is left
         'running' forever, and the page polling it would wait forever with it.

         It cannot simply be failed: the course insert commits before the job
         row is updated, so a process that died in that gap left a real,
         complete course behind and a job that never heard about it. Failing it
         would tell somebody their course was lost while it sat in their list.

         The course id is derived from the job id, so the reconciliation is
         exact rather than a guess — the course either exists or it does not. */
      const { rows: stuck } = await pool.query(
        `SELECT j.id, j.title, c.id AS found_course
           FROM ai_course_jobs j
           LEFT JOIN employee_courses c ON c.id = 'CRS-AI-' || j.id
          WHERE j.status IN ('queued','running')`);
      if (!stuck.length) return;

      let recovered = 0, lost = 0;
      for (const j of stuck) {
        if (j.found_course) {
          await pool.query(
            `UPDATE ai_course_jobs
                SET status='done', course_id=$2, stage='Ready', finished_at=NOW(), updated_at=NOW()
              WHERE id=$1`, [j.id, j.found_course]);
          recovered++;
        } else {
          await pool.query(
            `UPDATE ai_course_jobs
                SET status='failed', finished_at=NOW(), updated_at=NOW(),
                    error='The server restarted while this course was being generated. Nothing was saved — generate it again.'
              WHERE id=$1`, [j.id]);
          lost++;
        }
      }
      if (recovered) console.log(`✅ Recovered ${recovered} course job(s) whose course had already been written.`);
      if (lost) console.log(`ℹ️  ${lost} course job(s) were interrupted by a restart and are marked failed.`);
    });

    await step("9. Backfill cattle cycles cycle start", async () => {
      // 9. Backfill cattle_cycles.cycle_start_date from invoice_date.
      //    "Invoice Date_" in the import CSV is the cycle start date — previously
      //    it only populated invoice_date; now we also copy it to cycle_start_date.
      try {
        const { rowCount } = await pool.query(`
          UPDATE cattle_cycles
          SET cycle_start_date = invoice_date
          WHERE invoice_date IS NOT NULL
            AND cycle_start_date IS NULL
        `);
        if (rowCount > 0) console.log(`✅ Backfilled cycle_start_date for ${rowCount} cattle cycle(s).`);
      } catch (bfErr) {
        console.warn('⚠️  Cattle cycle start date backfill skipped:', bfErr.message);
      }
    });

    await step("10. Fix Bike Fleet Investment 22", async () => {
      // 10. Fix Bike Fleet Investment 22 maturity date (UTC save bug: 31 Jul stored as 30 Jul).
      //     Corrects the pool and propagates to all active investments in that pool.
      try {
        const { rowCount: poolFix } = await pool.query(`
          UPDATE investment_pools
             SET maturity_date = '2026-07-31', updated_at = NOW()
           WHERE name ILIKE '%Bike Fleet Investment 22%'
             AND maturity_date = '2026-07-30'
        `);
        if (poolFix > 0) {
          const { rowCount: invFix } = await pool.query(`
            UPDATE investments i
               SET end_date = '2026-07-31', updated_at = NOW()
              FROM investment_pools ip
             WHERE ip.id = i.pool_id
               AND ip.name ILIKE '%Bike Fleet Investment 22%'
               AND i.end_date = '2026-07-30'
          `);
          console.log(`✅ Fixed Bike Fleet Investment 22 maturity date: ${poolFix} pool(s), ${invFix} investment(s).`);
        }
      } catch (bfErr) {
        console.warn('⚠️  Bike Fleet Investment 22 maturity fix skipped:', bfErr.message);
      }

    });

    await step("11. Promote investors whose documents", async () => {
      /* 11. Promote investors who have all three KYC documents approved but were
             never marked approved themselves.

             The promote on approval ran `WHERE fica_status != 'approved'`.
             fica_status came from an ALTER with DEFAULT 'pending', and a default
             applies only to new rows, so every investor predating it holds NULL —
             and `NULL != 'approved'` is NULL, not true. Those investors had their
             documents approved, received the approval email, and stayed
             unverified on the record.

             The approval path is fixed; this repairs the ones already stranded.
             Idempotent: the WHERE clause excludes anyone already approved. */
      try {
        const { rows: [{ n }] } = await pool.query(`SELECT COUNT(*)::int AS n FROM investors WHERE fica_status IS NULL`);
        if (n > 0) console.log(`ℹ️  ${n} investor(s) have a NULL fica_status — a default only applied to new rows.`);

        const { rowCount } = await pool.query(`
          UPDATE investors inv
             SET fica_status      = 'approved',
                 kyc_status       = 'approved',
                 status           = CASE WHEN inv.status IN ('pending','pending_fica','fica_submitted')
                                         THEN 'active' ELSE inv.status END,
                 fica_approved_at = COALESCE(inv.fica_approved_at, NOW()),
                 updated_at       = NOW()
           WHERE COALESCE(inv.fica_status, '') <> 'approved'
             AND EXISTS (SELECT 1 FROM kyc_documents d WHERE d.investor_id = inv.id
                          AND d.status = 'approved' AND d.doc_type = 'id_document')
             AND EXISTS (SELECT 1 FROM kyc_documents d WHERE d.investor_id = inv.id
                          AND d.status = 'approved' AND d.doc_type = 'proof_of_address')
             AND EXISTS (SELECT 1 FROM kyc_documents d WHERE d.investor_id = inv.id
                          AND d.status = 'approved' AND d.doc_type IN ('proof_of_bank','bank_statement'))
        `);
        if (rowCount > 0) console.log(`✅ Promoted ${rowCount} investor(s) whose documents were all approved but were never marked verified.`);
      } catch (kycErr) {
        console.warn('⚠️  KYC promote backfill skipped:', kycErr.message);
      }
    });

    await step("12. Correct the cattle minimum taught to staff", async () => {
      /* 12. Staff training taught the wrong minimum investment for cattle.
             It said R5 000 in the module text, in the key points, and — worst —
             as the CORRECT ANSWER to its own quiz question. The cattle product
             is min_investment 500 and the sales course already says R500, so
             staff were certified on a figure contradicting both the product and
             another course, and then quoted it to clients.

             It lives in CRS-OB-001, the onboarding course, not in the cattle
             product course — so this is scoped by THE WRONG TEXT rather than by
             a course id. That is the only key that is actually reliable here,
             and it catches the same sentence wherever else it was copied to.

             The seed is corrected, but courses insert ON CONFLICT DO NOTHING,
             so an environment that already has them keeps the wrong text for
             ever. This repairs the rows in place. Idempotent: once the text is
             right the WHERE clause matches nothing. */
      try {
        const { rowCount: mods } = await pool.query(`
          UPDATE course_modules
             SET content    = REPLACE(content, 'Minimum investment: <strong>R5 000</strong>',
                                               'Minimum investment: <strong>R500</strong>'),
                 key_points = REPLACE(key_points::text, 'Minimum investment is R5 000',
                                                        'Minimum investment is R500')::jsonb,
                 updated_at = NOW()
           WHERE content ILIKE '%cattle%'
             AND (content LIKE '%Minimum investment: <strong>R5 000</strong>%'
               OR key_points::text LIKE '%Minimum investment is R5 000%')`);
        if (mods > 0) console.log(`✅ Cattle minimum corrected (R5 000 → R500) in ${mods} training module(s).`);

        /* The quiz is on the MODULE, not the course — employee_courses.
           quiz_questions is a count, not the questions.

           Rebuilt structurally rather than by string replacement. quiz is
           JSONB: Postgres sorts object keys and normalises whitespace, so the
           text of a stored question bears no resemblance to the JS literal it
           was written from and a REPLACE on quiz::text matches nothing at all
           while reporting success.

           Options and the answer index move together — patching one without
           the other leaves the quiz marking a wrong answer correct. Other
           questions and their order are preserved. */
        const CATTLE_MIN_Q = 'What is the minimum investment amount for SV Capital cattle farming products?';
        const { rowCount: quiz } = await pool.query(`
          UPDATE course_modules m
             SET quiz = (
                   SELECT jsonb_agg(
                            CASE WHEN q->>'question' = $1
                                 THEN q || jsonb_build_object(
                                        'options', $2::jsonb,
                                        'correct', 0,
                                        'explanation', $3::text)
                                 ELSE q END
                            ORDER BY ord)
                     FROM jsonb_array_elements(m.quiz) WITH ORDINALITY AS t(q, ord)),
                 updated_at = NOW()
           WHERE m.quiz @> jsonb_build_array(jsonb_build_object('question', $1::text))
             AND m.quiz::text LIKE '%R5 000%'`,
          [CATTLE_MIN_Q,
           JSON.stringify(['R500', 'R1 000', 'R2 500', 'R5 000']),
           'The minimum investment for cattle farming is R500, keeping it accessible while maintaining viable pool sizes.']);
        if (quiz > 0) {
          console.log(`✅ Cattle quiz answer corrected in ${quiz} module(s).`);
          console.log('ℹ️  Anyone who passed that quiz before now answered R5 000. Their score stands; the figure they were taught does not.');
        }
      } catch (courseErr) {
        console.warn('⚠️  Cattle course correction skipped:', courseErr.message);
      }
    });

    await step("13. Install the Ethical and Interest-Free offering", async () => {
      /* 13. seedProducts() returns early the moment `products` has any row at
             all, so a product added to DEFAULT_PRODUCTS reaches a brand-new
             database and no existing one — which is every environment that
             matters. The cattle-course fix in step 12 was the same shape of
             mistake and cost a release to notice.

             So the EIF catalogue is installed here, per product, with
             ON CONFLICT (product_type) DO NOTHING. Idempotent, and it does not
             touch a product an admin has since edited: once the row exists
             this step is a no-op for it for ever, and the console is the only
             thing that changes it after that. */
      let added = 0;
      for (const p of EIF_PRODUCTS) {
        const { rowCount } = await pool.query(
          `INSERT INTO products
             (id, product_type, label, headline, description, key_details,
              min_investment, term_months, benchmark_rate, performance_fee_pct,
              risk_profile, risk_color, icon, color, badge_class, sector, category, sort_order,
              /* SEEDED DORMANT.
                 is_active was left to the column default, which is true — so
                 installing the offering on a new environment put the Ethical &
                 Interest-Free tab in front of every investor the moment the
                 server booted. The portal shows that tab only while an ACTIVE
                 EIF product exists, so seeding them inactive means the console
                 has the offering, the products are there to be reviewed and
                 edited, and nothing reaches a client until somebody activates
                 one deliberately.

                 ON CONFLICT DO NOTHING, so an environment where these are
                 already live and active is not touched. */
              is_active)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,false)
           ON CONFLICT (product_type) DO NOTHING`,
          [`PROD-${p.product_type.toUpperCase()}`, p.product_type, p.label, p.headline,
           p.description, p.key_details, p.min_investment, p.term_months, p.benchmark_rate,
           p.performance_fee_pct, p.risk_profile, p.risk_color, p.icon, p.color,
           p.badge_class, p.sector || null, 'eif', p.sort_order]
        );
        added += rowCount;
      }
      if (added) {
        console.log(`✅ EIF products installed (${added}) — INACTIVE.`);
        console.log('ℹ️  They are not visible to investors. Activate one in the admin console ' +
                    '(Products → set Active) to make the Ethical & Interest-Free tab appear.');
      }

      /* An environment that already carried these product_types from before
         `category` existed would have them sitting in the standard catalogue.
         Scoped to the three keys this offering owns, so it cannot reclassify
         anything an admin has deliberately set. */
      const { rowCount: fixed } = await pool.query(
        `UPDATE products SET category = 'eif', updated_at = NOW()
          WHERE product_type = ANY($1::text[])
            AND COALESCE(category, 'standard') <> 'eif'`,
        [EIF_PRODUCTS.map(p => p.product_type)]
      );
      if (fixed) console.log(`✅ ${fixed} product(s) moved into the EIF category.`);

      /* Everything without a category is standard. Written once so the column
         is never NULL for a reader that forgets to COALESCE. */
      await pool.query(`UPDATE products SET category = 'standard' WHERE category IS NULL`);

      let faqs = 0;
      for (let i = 0; i < EIF_FAQS.length; i++) {
        const f = EIF_FAQS[i];
        const { rowCount } = await pool.query(
          `INSERT INTO product_faqs (id, category, question, answer, sort_order)
           VALUES ($1, 'eif', $2, $3, $4)
           ON CONFLICT (id) DO NOTHING`,
          [`FAQ-EIF-${String(i + 1).padStart(2, '0')}`, f.q, f.a, (i + 1) * 10]
        );
        faqs += rowCount;
      }
      if (faqs) console.log(`✅ EIF FAQs installed (${faqs}).`);
    });
    await step("13b. Add the asset examples to the EIF products", async () => {
      /* The catalogue in EIF_PRODUCTS only ever reaches a BRAND-NEW database:
         step 13 installs with ON CONFLICT DO NOTHING, so an environment that
         already has the three rows never sees a word of edited copy again.
         Staging and production both already have them, so the examples would
         have shipped to nobody.

         Appended rather than rewritten, and only when absent. key_details is
         admin-editable, and replacing it wholesale would silently discard
         whatever the console had been used to change. */
      const EXAMPLES = {
        eif_murabaha:  'Typical assets: production printers, maize inputs bought ahead of planting, weaner calves sold on to a feedlot',
        eif_ijara:     'Typical assets: delivery vehicles leased to a logistics operator, production printers leased to their user',
        eif_mudarabah: 'Typical ventures: a 120-day cattle feedlot cycle, a maize season funded from inputs through to harvest',
      };
      let added = 0;
      for (const [type, line] of Object.entries(EXAMPLES)) {
        const { rowCount } = await pool.query(
          `UPDATE products
              SET key_details = COALESCE(NULLIF(key_details, ''), '') ||
                                CASE WHEN COALESCE(key_details, '') = '' THEN '' ELSE E'\\n' END || $2,
                  updated_at  = NOW()
            WHERE product_type = $1
              AND POSITION($3 IN COALESCE(key_details, '')) = 0`,
          [type, line, line.split(':')[0]]
        );
        added += rowCount;
      }
      if (added) console.log(`✅ Asset examples added to ${added} EIF product(s).`);
    });
    await step("14. Give every investor a referral code", async () => {
      /* Refer a Friend is being switched on, and it cannot be switched on for
         an investor with no code: the screen shows a dash where the code goes
         and a link nobody can use.

         Only signup ever issued one. An investor added through the admin
         console, imported, or created before that path existed has none — so
         the feature would have looked broken to exactly the clients staff
         had touched most.

         Duplicates are settled first. The lookup that credits a referrer is
         `WHERE referral_code = $1 LIMIT 1`, so where two investors share a
         code one of them has been silently losing every referral they make.
         The older row keeps the code, because it is the one more likely to
         have been shared already; the newer is reissued. */
      const { newCode } = require('../services/referralCode');
      try {
        const { rows: dupes } = await pool.query(`
          SELECT id FROM (
            SELECT id, ROW_NUMBER() OVER (PARTITION BY referral_code
                                          ORDER BY created_at NULLS LAST, id) AS rn
              FROM investors
             WHERE referral_code IS NOT NULL AND referral_code <> ''
          ) t WHERE rn > 1`);
        const { rows: missing } = await pool.query(
          `SELECT id FROM investors WHERE referral_code IS NULL OR referral_code = ''`);

        let fixed = 0;
        for (const r of [...dupes, ...missing]) {
          for (let i = 0; i < 8; i++) {
            try {
              await pool.query('UPDATE investors SET referral_code = $1 WHERE id = $2',
                               [newCode(), r.id]);
              fixed++; break;
            } catch (e) { if (e.code !== '23505') throw e; }
          }
        }

        /* The index is what makes uniqueness true rather than hoped for.
           Created after the repair, because it cannot be built while
           duplicates are still there. Partial, so a row with no code yet does
           not collide with every other row that has none. */
        await pool.query(`
          CREATE UNIQUE INDEX IF NOT EXISTS investors_referral_code_uniq
            ON investors (referral_code)
            WHERE referral_code IS NOT NULL AND referral_code <> ''`);

        if (fixed) console.log(`✅ Referral codes issued or reissued for ${fixed} investor(s) (${dupes.length} duplicate).`);
      } catch (rcErr) {
        console.warn('⚠️  Referral code backfill warning:', rcErr.message);
      }
    });

    await step("15. Move admin notes out of investors.notes", async () => {
      /* investor_notes has existed since the schema was written, but the table
         was never added to ALLOWED_TABLES in server/routes/tables.js, so the
         generic table router 404'd every request the admin console made —
         around 170 a week in production, none of which ever succeeded.

         The console caught that failure and wrote the note into
         investors.notes instead, as JSON.stringify of an array of
         {note, admin_email, created_at}. That column also carries banking
         JSON, which is why the read path tests raw.startsWith('{') to tell the
         two apart: a client whose banking details were captured had their
         notes rendered as an empty list from then on.

         The route is fixed; this moves the stranded notes to where they were
         always meant to live.

         Only a value that parses as a JSON ARRAY is touched. That shape is
         unambiguously the fallback's — an object is banking JSON, and plain
         text is a legitimate note typed into the field by hand or carried in
         from registration, which has its own meaning and is left where it is.
         Anything else, including a row the parse cannot make sense of, stays
         exactly as it was rather than being guessed at and lost. */
      const { rows } = await pool.query(
        `SELECT id, notes FROM investors
          WHERE notes IS NOT NULL AND btrim(notes) LIKE '[%'`);

      let moved = 0, cleared = 0, skipped = 0;
      for (const r of rows) {
        let parsed;
        try { parsed = JSON.parse(r.notes); } catch (_) { skipped++; continue; }
        if (!Array.isArray(parsed)) { skipped++; continue; }

        /* One transaction per investor: every note lands and the column is
           cleared, or neither happens and the row is retried on the next boot
           unchanged. Inserting outside a transaction gives you the two ways to
           get this wrong — clear first and a failed insert loses the only copy
           of the notes; insert first and a failed clear duplicates them all on
           the next run. */
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          let n_moved = 0;
          for (const n of parsed) {
            const text = n && typeof n === 'object' ? (n.note || n.text || '') : String(n || '');
            if (!String(text).trim()) continue;
            await client.query(
              `INSERT INTO investor_notes (investor_id, admin_email, note, created_at)
               VALUES ($1, $2, $3, COALESCE($4::timestamptz, NOW()))`,
              [r.id,
               (n && n.admin_email) || 'unknown',
               String(text),
               (n && n.created_at) || null]);
            n_moved++;
          }
          await client.query(`UPDATE investors SET notes = NULL WHERE id = $1`, [r.id]);
          await client.query('COMMIT');
          moved += n_moved;
          cleared++;
        } catch (e) {
          await client.query('ROLLBACK').catch(() => {});
          skipped++;
          console.warn(`⚠️  investor_notes move failed for ${r.id}, row left as it was:`, e.message);
        } finally {
          client.release();
        }
      }

      /* Logged on every boot, including the boot that finds nothing to do.
         A step that stays silent when it has no work cannot be told apart in
         a deploy log from a step that is not deployed at all — which was the
         first question asked of this migration, and one the log could not
         answer. */
      if (moved || skipped)
        console.log(`✅ investor_notes: ${moved} note(s) recovered from ${cleared} investor row(s)` +
                    (skipped ? `, ${skipped} row(s) left untouched` : '') + '.');
      else
        console.log('✅ investor_notes: nothing stranded in investors.notes.');
    });

    await step("17. Seed the opening insight articles", async () => {
      /* Three articles, one per industry the platform actually funds, so the
         page has something on it the day it goes live. Seeded only when the
         table is empty: these are editable from the admin console afterwards,
         and re-asserting them on every boot would overwrite an edit. */
      const { rows: [{ n }] } = await pool.query('SELECT COUNT(*)::int AS n FROM insights');
      if (n > 0) return;

      const ART = [
        {
          id: 'INS-CATTLE-BACKGROUNDING', slug: 'what-backgrounding-actually-means',
          industry: 'Agriculture', hero: '#fec24f', mins: 5,
          title: 'What backgrounding actually means, and why it decides your return',
          excerpt: 'Sixty days between the auction and the feedlot do more to set the price of an animal than anything that happens afterwards.',
          body: [
            'Most people who invest in cattle picture a farm. The part that decides the return is narrower than that, and it happens in about sixty days.',
            'Backgrounding is the stage between an animal being bought and entering the feedlot. Cattle arrive at a range of weights, off a range of diets, carrying a range of stresses from transport and handling. Backgrounding evens that out: a controlled ration, veterinary attention, and enough time for the animal to start converting feed efficiently rather than recovering from the journey.',
            'It matters commercially because a feedlot pays for predictability. An animal that enters at a known weight, in known condition, on a known diet is worth more per kilogram than one that does not, and it reaches market weight on less feed.',
            'This is also where the risk sits. Disease moves fastest in newly mixed groups, and an animal that loses condition in the first three weeks rarely recovers the margin. It is the reason the partner running the operation matters more than the herd size, and the reason cattle carries a Medium-High risk rating on this platform rather than a comfortable one.',
            'Returns depend on the market price at sale and are not guaranteed. What backgrounding buys is a narrower range of outcomes, not a floor under them.',
          ].join('\n\n'),
        },
        {
          id: 'INS-SOLAR-PPA', slug: 'a-ppa-is-a-contract-not-a-guarantee',
          industry: 'Energy', hero: '#22c55e', mins: 6,
          title: 'A PPA is a contract, not a guarantee',
          excerpt: 'Power purchase agreements are what make solar cashflows more predictable. Understanding what they do not cover is what makes them investable.',
          body: [
            'Every commercial solar project this platform funds is backed by a signed Power Purchase Agreement before a single panel is bought. A business — a factory, a farm, a municipality — commits to buying the electricity the installation produces, at a fixed price, for the length of the term.',
            'That is what turns sunlight into a cashflow you can model. Without a PPA you are speculating on an electricity price and an offtaker at the same time. With one, the price is settled and only the offtaker is open.',
            'Which is the part worth understanding. A PPA is a commercial contract between a solar operator and a buyer. If the buyer stops paying, the contract gives the project a claim, not an income. A business in distress is a business in distress whatever it signed, and a plant that cannot sell its electricity holds an asset rather than a revenue stream.',
            'This is why the credit quality of the offtaker does more work than the size of the installation, and why a seven-year term is a seven-year view on a specific company as much as on the sun.',
            'Target returns are not guaranteed and your capital is at risk.',
          ].join('\n\n'),
        },
        {
          id: 'INS-BIKES-RENT', slug: 'rent-is-not-interest',
          industry: 'Logistics', hero: '#f97316', mins: 4,
          title: 'Rent is not interest, and the difference is the risk',
          excerpt: 'A delivery fleet pays you rent on an asset the pool owns. That distinction changes who carries what when something goes wrong.',
          body: [
            'When a pool funds a fleet of delivery motorcycles, it buys the bikes and keeps title to them. Riders working Mr D, Takealot and Uber Eats lease them — people who need a machine to earn and would otherwise be renting one on worse terms.',
            'What reaches the investor is a share of that rent. It is not interest on a loan, and the difference is not a technicality.',
            'A lender is owed money whatever happens to the thing the money bought. An owner is owed rent only while the asset can be used. Because the pool owns the bikes, it carries the costs of ownership — insurance and major maintenance sit with the pool rather than the rider — and it carries the consequence when bikes come off the road. Bikes not being ridden are bikes not paying.',
            'For an investor, the important question is not simply where the return comes from, but what has to happen for that return to be earned. In an Ijara structure, the income comes from the productive use of an asset. If the asset is generating rent, investors participate in that rental income; if the asset is not deployed, the income can be affected.',
            'That is the honest shape of the product, and it is also why the structure is offered as an Ijara within the platform\u2019s interest-free range: the income is rent on a real asset whose risks the owner keeps, which is what makes it rent rather than a charge for the use of money.',
            'Rental income depends on the fleet being deployed and is not guaranteed.',
          ].join('\n\n'),
        },
      ];

      for (const a of ART) {
        await pool.query(
          `INSERT INTO insights (id, slug, title, industry, excerpt, body, author,
                                 read_minutes, hero_colour, published, published_at)
           VALUES ($1,$2,$3,$4,$5,$6,'SV Capital',$7,$8,true,NOW())
           ON CONFLICT (id) DO NOTHING`,
          [a.id, a.slug, a.title, a.industry, a.excerpt, a.body, a.mins, a.hero]);
      }
      console.log(`\u2705 Seeded ${ART.length} opening insight article(s).`);
    });

    await step("20. Recolour the Ethical & Interest-Free offering", async () => {
      /* Step 13 installs the EIF products with ON CONFLICT DO NOTHING, which
         is right — it must never overwrite what an admin has edited. It also
         means changing a colour in EIF_PRODUCTS reaches a brand-new database
         and nowhere else, which is every environment that matters.

         The client asked for the lime to go: it was hard to keep consistent
         across the site, drifted into mismatched shades, and measures 1.5:1
         on white so anything set in it had to be darkened by hand. #0096ff is
         the CI blue and already in the palette.

         Narrow on purpose. It moves ONLY the three EIF rows, and only while
         they still carry the exact colour they were installed with — an admin
         who has since chosen their own is left alone, and a second run does
         nothing because the value no longer matches. */
      const { rowCount } = await pool.query(
        `UPDATE products
            SET color = '#0096ff', badge_class = 'badge--blue', updated_at = NOW()
          WHERE product_type IN ('eif_murabaha','eif_ijara','eif_mudarabah')
            AND color = '#65ed00'`);
      if (rowCount) console.log(`\u2705 Recoloured ${rowCount} EIF product(s) to the CI blue.`);
    });

    await step("22. Ethical & Interest-Free wears green", async () => {
      /* Third accent for this section, and the only one chosen for a reason
         that is not a design preference: green is the colour the Islamic
         tradition the offering serves reads as its own. The client asked for
         it directly, over the blue that step 20 installed.

         Step 13 seeds the products with ON CONFLICT DO NOTHING, so editing
         EIF_PRODUCTS reaches a brand-new database and nowhere else. Step 20
         is left exactly as it was: it is the record of how these rows got
         their blue, and rewriting it would make the history of a row
         unreadable. This moves them on from there.

         Narrow, like step 20. Only the three EIF rows, and only while they
         still carry the exact blue step 20 gave them — an admin who has since
         chosen their own colour is left alone, and a second run does nothing
         because the value no longer matches. */
      const { rowCount } = await pool.query(
        `UPDATE products
            SET color = '#078e07', badge_class = 'badge--green', updated_at = NOW()
          WHERE product_type IN ('eif_murabaha','eif_ijara','eif_mudarabah')
            AND color = '#0096ff'`);
      if (rowCount) console.log(`\u2705 Recoloured ${rowCount} EIF product(s) to the dark green.`);
    });

    await step("23. Take the aside out of the loss FAQ", async () => {
      /* "That is the honest answer" reads as the platform reassuring itself.
         The answer is stronger without it: a client asking what happens when a
         pool loses money wants the fact, not the tone.

         Step 13 seeds the FAQs with ON CONFLICT DO NOTHING, so editing
         EIF_FAQS above reaches a brand-new database and nowhere else. These
         rows exist on staging and production already.

         Matched on the exact old sentence rather than on the id, because
         these answers are editable in the admin console — whoever has since
         reworded this row keeps their wording, and a second run finds
         nothing to do. */
      const { rowCount } = await pool.query(
        `UPDATE product_faqs
            SET answer = replace(answer,
                  'You would receive less than you invested. That is the honest answer, and it applies across the platform.',
                  'You would receive less than you invested, and that applies across the platform.'),
                updated_at = NOW()
          WHERE category = 'eif'
            AND POSITION('That is the honest answer' IN COALESCE(answer, '')) > 0`);
      if (rowCount) console.log(`\u2705 Reworded ${rowCount} EIF FAQ answer(s).`);
    });

    await step("24. Correct two claims in the opening insight articles", async () => {
      /* Both are compliance wording, not style.

         The solar lede said a PPA makes "solar returns predictable". It does
         not: it fixes the PRICE, which makes the contracted cashflow more
         predictable, and leaves the offtaker's ability to pay entirely open —
         which is what the rest of that article spends four paragraphs saying,
         and what its own closing line ("Target returns are not guaranteed")
         says outright. The lede is also the page's meta description, so it was
         the sentence a search result and a shared link led with.

         The logistics article said the structure "qualifies as an Ijara". That
         asserts a ruling. The platform holds no Sharia certificate and says so
         in its own FAQ, so the claim it can make is that the structure is
         OFFERED as an Ijara within the interest-free range. And a reader was
         told where the rent comes from without being told what has to happen
         for it to reach them, which is the question an investor is actually
         asking; that paragraph is added.

         Step 17 seeds these articles only when the whole insights table is
         empty, so editing ART above reaches a brand-new database and nowhere
         else. Every update below is matched on the exact old text, so an
         article someone has since edited in the console keeps their wording
         and a second run finds nothing to do. */
      let fixed = 0;

      const { rowCount: lede } = await pool.query(`
        UPDATE insights
           SET excerpt = replace(excerpt,
                 'what make solar returns predictable',
                 'what make solar cashflows more predictable'),
               updated_at = NOW()
         WHERE id = 'INS-SOLAR-PPA'
           AND POSITION('what make solar returns predictable' IN COALESCE(excerpt, '')) > 0`);
      fixed += lede;

      const { rowCount: ijara } = await pool.query(`
        UPDATE insights
           SET body = replace(body,
                 'why the structure qualifies as an Ijara under the platform',
                 'why the structure is offered as an Ijara within the platform'),
               updated_at = NOW()
         WHERE id = 'INS-BIKES-RENT'
           AND POSITION('qualifies as an Ijara under the platform' IN COALESCE(body, '')) > 0`);
      fixed += ijara;

      /* Placed after the paragraph that ends "bikes not paying", which is
         where the reader has just been told the asset carries the risk and
         has not yet been told what that means for their own income. */
      const { rowCount: added } = await pool.query(`
        UPDATE insights
           SET body = replace(body,
                 'are bikes not paying.' || E'\n\n',
                 'are bikes not paying.' || E'\n\n' ||
                 'For an investor, the important question is not simply where the return comes ' ||
                 'from, but what has to happen for that return to be earned. In an Ijara ' ||
                 'structure, the income comes from the productive use of an asset. If the asset ' ||
                 'is generating rent, investors participate in that rental income; if the asset ' ||
                 'is not deployed, the income can be affected.' || E'\n\n'),
               updated_at = NOW()
         WHERE id = 'INS-BIKES-RENT'
           AND POSITION('are bikes not paying.' IN COALESCE(body, '')) > 0
           AND POSITION('what has to happen for that return to be earned' IN COALESCE(body, '')) = 0`);
      fixed += added;

      if (fixed) console.log(`\u2705 Corrected ${fixed} claim(s) in the insight articles.`);
    });

    await step("21. Settle Ethical & Interest-Free holdings on payout", async () => {
      /* An EIF pool is a concluded contract, so the only thing that can
         happen at maturity is a cash settlement. The engine now enforces that
         whatever the column says, but rows carrying 'reinvest' or a switch
         from before the rule still READ as rollovers — in the console, in the
         CSV export, in the instruction report's raw tag. A figure that says
         one thing and does another is how somebody ends up reassuring a
         client about a rollover that will not happen.

         So the stored value is brought into line with the behaviour. Narrow:
         only eif_ products, only active investments, and only where it is not
         already payout_all, so a re-run does nothing. Nothing about the money
         changes — the engine was already going to pay these out. */
      const { rowCount } = await pool.query(
        `UPDATE investments
            SET maturity_instruction = 'payout_all',
                custom_payout_amount = NULL,
                switch_product_type  = NULL,
                updated_at           = NOW()
          WHERE product_type ~* '^eif(_|$)'   -- same predicate as maturityPolicy.isPayoutOnlyProduct
            AND status = 'active'
            AND COALESCE(maturity_instruction, '') <> 'payout_all'`);
      if (rowCount) console.log(`\u2705 Set ${rowCount} EIF investment(s) to pay out at maturity.`);
    });

    await step("25. Correct the EIF minimum taught to staff", async () => {
      /* All three Ethical & Interest-Free structures take the same R100 000.
         They were authored at R500, R1 000 and R2 500, the products were
         corrected, and the three courses went on teaching the old figures —
         in the terms list, in the key points, and as the CORRECT ANSWER to
         four quiz questions. Step 12 was this same mistake on the cattle
         minimum, one offering ago.

         Courses insert ON CONFLICT DO NOTHING, and their modules only when
         the course row is new, so a corrected seed reaches a brand-new
         database and nowhere else. This repairs the rows in place, from the
         seed, a module at a time.

         Scoped by the stale state rather than by course id: a module is
         rewritten only while it still calls a figure the minimum that the
         product does not have, or still carries a figure the corrected text
         has no use for. Once it is right nothing matches, so an edit made in
         the console after this correction survives every later boot. */
      const SUPERSEDED = ['R500', 'R505', 'R1 000', 'R2 000', 'R2 020', 'R2 500',
                          'lowest minimum', 'highest minimum'];
      const flat = v => String(v == null ? '' : v).replace(/ /g, ' ');
      let fixed = 0;
      for (const course of EIF_COURSES) {
        const type = `eif_${(course.id.match(/EIF-([A-Z]+)-/) || [, ''])[1].toLowerCase()}`;
        const product = EIF_PRODUCTS.find(p => p.product_type === type);
        if (!product) continue;
        for (const m of course.modules) {
          /* A superseded figure only counts as stale while the corrected
             module has no use for it: the fee worked example legitimately
             says R1 000 now that the fee is 1% of R100 000. */
          const seed = flat([m.content, JSON.stringify(m.key_points), JSON.stringify(m.quiz)].join(' '));
          const markers = SUPERSEDED.filter(x => !seed.includes(x));
          const { rows } = await pool.query(
            `SELECT id, content, key_points, quiz FROM course_modules
              WHERE course_id = $1 AND module_index = $2`,
            [course.id, m.module_index]);
          for (const row of rows) {
            /* Field by field, never one joined blob: joining lets a quiz
               option's figure sit next to the next field's word "minimum". */
            const fields = [flat(row.content),
              ...(Array.isArray(row.key_points) ? row.key_points.map(flat) : []),
              ...(Array.isArray(row.quiz)
                    ? row.quiz.flatMap(q => [q && q.question, ...((q && q.options) || []), q && q.explanation].map(flat))
                    : [])];
            /* Both orders. This matched only a figure BEFORE the word, so
               "Minimum investment: R100 000" — the plainest way anyone
               writes it, and how the terms list in every one of these
               courses puts it — was invisible, and a stale figure sitting
               there was never repaired. */
            /* The content is HTML and the gap is allowed to carry INLINE
               markup, because the sentence that was wrong is written
               "<strong>Minimum investment:</strong> R1 000 000" — the tag
               sits between the word and the figure, and "[^.<]" stops dead
               at it. Only inline tags, never a block boundary: "</li><li>"
               must still separate, or a list item ending in "minimum" would
               claim the figure that opens the next one. */
            const INLINE = '(?:<\\/?(?:strong|em|b|i|span|code)[^>]*>\\s*){0,3}';
            const minPatterns = [
              new RegExp('R\\s?(\\d[\\d ,]*\\d|\\d)[^.<]{0,60}?' + INLINE + '\\bminimum\\b', 'gi'),
              new RegExp('\\bminimum\\b[^.<]{0,60}?' + INLINE + 'R\\s?(\\d[\\d ,]*\\d|\\d)', 'gi'),
            ];
            const calledTheMinimum = fields.flatMap(f =>
              minPatterns.flatMap(re => [...f.matchAll(re)]
                .map(h => +h[1].replace(/[ ,]/g, ''))));
            /* A QUESTION establishes the context for its own options. Read
               field by field, an option reading "R500 and six months" says
               nothing about a minimum — the word is in the question above
               it — so a drifted ANSWER to "what is the minimum?" was
               invisible here and never repaired. The question is what makes
               those figures minimums; they are read as such when it is. */
            if (Array.isArray(row.quiz)) {
              for (const q of row.quiz) {
                if (!q || !/\bminimum\b/i.test(flat(q.question || ''))) continue;
                /* THE KEYED ANSWER ONLY. Reading every option read the
                   DISTRACTORS too — "R100 000 and six months" under a
                   Murabaha question whose answer is R1 000 000 — and a
                   wrong answer is supposed to state a wrong figure. Four
                   modules were therefore stale on the boot that seeded
                   them, and rewritten from the seed on every boot after:
                   a step whose whole promise is that it leaves a corrected
                   module alone was quietly discarding console edits to
                   them. What the course TEACHES is the keyed answer. */
                const opt = (q.options || [])[q.correct];
                const hit = /R\s?(\d[\d ,]*\d|\d)/.exec(flat(opt || ''));
                if (hit) calledTheMinimum.push(+hit[1].replace(/[ ,]/g, ''));
              }
            }
            const stale = calledTheMinimum.some(n => n !== Number(product.min_investment))
                       || markers.some(x => fields.some(f => f.includes(x)));
            if (!stale) continue;
            await pool.query(
              `UPDATE course_modules
                  SET content = $2, key_points = $3::jsonb, quiz = $4::jsonb, updated_at = NOW()
                WHERE id = $1`,
              [row.id, m.content, JSON.stringify(m.key_points), JSON.stringify(m.quiz)]);
            fixed++;
          }
        }
      }
      if (fixed) {
        console.log(`✅ EIF minimum corrected in ${fixed} training module(s).`);
        console.log('ℹ️  Anyone who passed those quizzes before now answered the old minimum. ' +
                    'Their score stands; the figure they were taught does not.');
      }
    });

    await step("19. Announce the features nobody has been told about", async () => {
      /* Everything shipped recently, each with the one thing release notes
         leave out: where to find it.

         Inserted once and never re-asserted. ON CONFLICT DO NOTHING rather
         than an upsert, so editing the wording of a notice in the console —
         or switching one off — is not undone by the next deploy. A notice
         that comes back after somebody dismissed the idea of it is worse than
         no notice at all. */
      const NOTICES = [
        { id: 'ANN-2026-SIGNUP-MERGED', area: 'both', icon: 'fa-user-plus',
          title: 'One sign-up form: where a client lives and what they can prove it with are now two questions',
          body: 'THE TWO TABS ARE GONE. Sign-up opened with a choice between &ldquo;South African / SA Resident&rdquo; and &ldquo;International Client&rdquo;, and that one tab decided three things at once: which identity document you are asked for, which address block you get, and the residency recorded against your account for Reserve Bank reporting. Those are not the same fact, and the tab got them wrong at the edges. A SOUTH AFRICAN LIVING ABROAD holds a 13-digit ID and would truthfully pick the left tab. The form then recorded their country as South Africa without ever asking, marked them a RESIDENT, and skipped the US question &mdash; so a non-resident was filed as a resident, with no declaration, no BOP coding on their payments, and the automated FICA running on them. A FOREIGN NATIONAL LIVING IN JOHANNESBURG read &ldquo;SA Resident&rdquo;, picked the same tab, and met a 13-digit ID field they may not hold. NOW THEY ARE ASKED SEPARATELY, both on step 2. &ldquo;Country of residence&rdquo; is asked of everybody and is the only thing that decides residency &mdash; it is never assumed. &ldquo;Identity document&rdquo; is its own choice, South African ID or passport, and decides nothing but which fields appear; a South African abroad can give their ID and their real country. Step 1 is unchanged and still only name, email and phone. AND THE US QUESTION IS NOW ASKED OF EVERYONE. The process says we strictly do not accept investments from US citizens or US persons, with no mention of where they live &mdash; but the question sat inside the international branch, so a US citizen living in Cape Town was never asked at all. They are refused now like anybody else, before an account is created. THE INTERNATIONAL WAITLIST HAS BEEN REMOVED. It existed because international sign-up was closed; it is open, so the panel was unreachable. Anything already collected in it is untouched. ONE THING TO KNOW ABOUT THE PHONE APP: a client on the installed app is running a sign-up page that cannot ask the US question. Rather than lock every one of them out, a client that old is allowed through as before and no declaration is invented for them &mdash; the record says they were never asked, which is the truth. That allowance is temporary and goes when 5.3 reaches the stores.',
          where: 'Sign-up page, step 2. Console: Clients &rarr; open a client &rarr; Residency shows what they answered.' },
        { id: 'ANN-2026-INTL-SIGNUP-OPEN', area: 'both', icon: 'fa-earth-africa',
          title: 'International sign-up is open — a client outside South Africa can now register themselves',
          body: 'UNTIL NOW THEY COULD NOT. Choosing "International" on the sign-up page replaced the form with a waitlist panel, so a foreign client could leave a name and an email address and nothing else, and every foreign account had to be opened by staff. The form is now shown instead: passport number and expiry in place of the SA ID, nationality and country of residence, a region in place of a province, and their own dialling code rather than +27. THE US QUESTION IS ON THE FIRST STEP and must be answered before they can go on. Answering yes ends the sign-up there, and the server refuses it as well — nothing is written, so there is no half-created US person in the console. A client whose country of residence is outside South Africa is marked a non-resident automatically, which turns on the declaration at their first sign-in, the SWIFT payment panel, BOP coding on their payments, and manual FICA. THE FICA CONSENT WORDING HAS CHANGED FOR EVERYONE, and this one matters: it began "I confirm that I am a South African citizen or permanent resident, and I consent to…". That was true of everybody who could reach the form while international sign-up was closed. Opening it would have made the first sentence something a foreign client has to tick, untruthfully, in order to proceed — a false declaration as a condition of signing up, which is worse than no declaration. The sentence now reads "I consent to SV Capital and its verification partners carrying out the FICA checks required before my account can be used:" and the four checks named under it are unchanged. The claim has not been lost: an SA client still gives a 13-digit ID, an international client gives a passport, a nationality and a country of residence, and a non-resident signs a declaration of their own. The consent version moves to 2.1 so the register still says which wording each client agreed to. AND A PASSPORT CANNOT OPEN TWO ACCOUNTS ANY MORE. The duplicate check stripped every non-digit from the number before looking it up, which is right for a 13-digit ID and useless for a passport — "A12345678" was searched for as "12345678" while the account stored the real value, so the same passport could be used over and over. It did not matter while nobody could register with one. It does now.',
          where: 'svcapital.co.za/signup → International. Console: a self-registered foreign client appears under Clients with Residency already set to non-resident.' },
        { id: 'ANN-2026-NONRES-DECLARATION', area: 'both', icon: 'fa-file-signature',
          title: 'You can now mark a client as a non-resident — and that starts the declaration, the terms and manual FICA',
          body: 'MARKING THE CLIENT IS THE SWITCH. Open any client and there is a Residency panel; a South African client shows "Resident" with a button to mark them a non-resident. That one action turns on everything the Foreign Investor Funds process requires for them, so there is nothing else to remember. A FIRST VERSION OF THIS SHIPPED WITH THE PANEL HIDDEN FROM RESIDENTS — the only control that could make somebody a non-resident was behind their already being one, so it could never be used on the first client. Fixed, and the check now fails if it is ever hidden again. THE CLIENT IS ASKED TO SIGN A DECLARATION AT THEIR NEXT SIGN-IN. It is six points: that they are not a US citizen or US person, that they will send rands only, that they pay all FX costs and carry the exchange rate risk, that they will pay from their own account, that every payment carries their account number, and that they will tell us if any of it stops being true. The wording comes from the server, so a client can never be shown one version while another is recorded against their name. Signing stores the date and the version on their profile alongside their other accepted documents, and the client record shows Signed, Outstanding, or "older version signed" where the wording has since moved on. A client who cannot confirm it is not locked out — they are told to contact us, and they will be asked again next time. The portal shows the declaration; it does not let them past it without answering. THEIR FICA IS NOW MANUAL, and this is a correction rather than a preference. The automated check reads Home Affairs, which holds South African ID numbers and nothing else, so run against a non-resident it answers "not found" — which is indistinguishable from a real failure. Non-residents whose documents were perfectly in order were getting FICA failures that meant nothing. They are now excluded from the nightly sweep, from the "run due checks" button and from the on-deposit trigger, and their record says "Manual review" with the reason instead of showing a blank. Nothing stamps their last-checked date, so nothing reads the skip as a check that passed. THE TERMS OF USE HAVE A NEW CLAUSE 27 covering all of it: US persons, rands only, who pays the exchange costs and carries the rate risk, own-name payments only, how inflows and payouts are reported to the Reserve Bank, manual verification, and payout. New registrations record terms version 1.1. CLIENTS WHO ACCEPTED 1.0 ARE NOT ASKED AGAIN: clause 27 applies only to non-residents, and a non-resident signs the declaration, which carries the same undertakings.',
          where: 'Console: Clients → open a client → Residency (or Foreign Investor Funds once marked) → Declaration and FICA lines. The client sees the declaration on their next sign-in, in the app and on the web. Terms: svcapital.co.za/terms, clause 27.' },
        { id: 'ANN-2026-FOREIGN-FUNDS', area: 'both', icon: 'fa-globe',
          title: 'The Foreign Investor Funds Process is now built into the platform',
          body: 'The process dated 17 November 2026 lived in a document, which meant every step of it depended on somebody remembering it. It is now in the platform, in six places. RESIDENCY IS A REAL FIELD. The signup form has always asked an international client for their country of residence and then kept it only inside a notes string, so there was nothing to filter or report on. It is a column now, and every registration is marked resident or non-resident. Residency, NOT nationality, is what the Reserve Bank’s reporting turns on — a South African living in London is a non-resident and a Kenyan living here is not — so staff can override the status on the client record and nothing reads the nationality field for this. THE US PERSON QUESTION IS ASKED AT SIGNUP and refused there. An international applicant must answer before an account is created, and answering yes ends the signup: nothing is saved, no account exists, so there is no half-onboarded US person in the console. An unanswered question is refused as well — a missing declaration is not a negative one, and the declaration is the control. For everyone who answers no, the answer is KEPT with the date and the wording it was made against, because a declaration you cannot produce is not evidence. A FOREIGN CLIENT GETS THE RIGHT PAYMENT DETAILS. A non-resident sees a second panel on the wallet screen with the SWIFT code and branch code alongside the account number, a line saying South Africa does not use IBAN and what to give a bank that asks for one, and the four rules in plain words: rands only, you pay all FX costs both ways, pay from your own account or card, and your account number is always the reference. A South African client sees none of it. CROSS-BORDER PAYMENTS ARE CODED AND FILED. On a non-resident’s record there is a Foreign Investor Funds panel listing every payment in and out, what each was reported as, and whether its file is complete. An inflow can only be coded "Investment by a non-resident individual" — it is a choice of one, not a text box, because an investment filed as a loan, a gift or "other" is a different transaction on the record and not a filing detail to correct later. The four things to keep for each inflow are ticked off there: payment confirmation or card record, FNB inward BOP record, signed agreement, FICA documents. A PAYOUT CARRIES ITS CURRENCY AND ITS CODE. A non-resident’s withdrawal records the currency the investor chose and goes out under 510/02 – Disinvestment by a non-resident individual – other, both on the transaction itself, so the instruction given to the bank can be reconstructed months later from the row rather than from an email. Their bank outside South Africa — SWIFT, IBAN where the country uses one, account number and currency — is captured on the client record. ONE THING THIS DOES NOT DO: international self-registration is still closed, so a foreign client reaching the signup page still sees the waitlist. The gate and everything behind it is built and will apply the moment that opens; until then it applies to accounts staff open.',
          where: 'Console: Clients → open a non-resident → Foreign Investor Funds, under Bank Account. Client portal: Wallet → Paying from outside South Africa, shown to non-residents only. Audit trail: “investor.foreign_funds_updated” and “transaction.bop_coded”.' },
        { id: 'ANN-2026-SA-CLOSE-MINOR', area: 'admin', icon: 'fa-circle-xmark',
          title: 'A minor’s account can be closed, and its wallet balance goes back to the parent',
          body: 'THERE WAS NO WAY TO CLOSE ONE. A minor account opened by a parent stayed open for good, and if it still held money there was nothing to do with it short of editing a balance by hand — which writes no transaction and leaves nothing to show a client where their money went. OPEN THE ACCOUNT AND THERE IS NOW A CLOSE PANEL. It names the balance and the person it is going to BEFORE you confirm, and the confirmation repeats both, because “are you sure” over an unnamed figure is not a decision anybody can make. THE MONEY GOES TO WHOEVER OPENED THE ACCOUNT — the parent account holder — and nowhere else. That is not a choice the screen offers: any other destination would be a staff member deciding where a client’s money should land. Two transactions are written, a transfer out of the minor’s account and a transfer in to the parent’s wallet, so both statements show it and the audit trail records who closed the account. MINOR ACCOUNTS ONLY. There is no Close panel on a group, trust or business account, and the server refuses those as well, not just the button: a stokvel is held by its members under a mandate, and a trust or business is a separate legal person — sweeping any of them into the parent’s personal wallet would be moving somebody else’s money on one person’s say-so. IT REFUSES WHILE INVESTMENTS ARE LIVE, and says how many are in the way. The wallet balance is only the uninvested part; capital sitting in an open pool is not there to sweep, and an investment belonging to a closed account is a loose end nobody would find. Mature or withdraw them first. CLOSING IS ONE WAY and the panel says so. A second click on a stale page cannot pay the balance out twice — the account is locked while it is being closed and an already-closed account is refused.',
          where: 'Console: Clients → Sub-accounts → open a minor account → Close this account, at the bottom under the parent account holder. Audit trail: the action is “sub_account.closed”.' },
        { id: 'ANN-2026-WALLET-TRANSFER-BALANCE', area: 'admin', icon: 'fa-scale-balanced',
          title: 'Wallet transfers now count towards a sub-account’s balance on its statement',
          body: 'FOUND WHILE BUILDING THE CLOSE BUTTON, and it affects statements that have already been issued. When a client moves money from their main wallet into one of their sub-accounts, two rows are written — a transfer out and a transfer in. NEITHER OF THOSE TYPES WAS CLASSIFIED AS MOVING CASH, so every balance worked out from the transaction history ignored them. A sub-account statement would list the transfer that funded the account and then show a running balance that had not moved, and the footer would report that the history does not reconcile to the wallet — which is exactly what it is there to tell you. THEY ARE NOW COUNTED: a transfer in adds, a transfer out subtracts, on the statement and everywhere else a balance is worked out from the ledger. A SUB-ACCOUNT STATEMENT IS NOW RIGHT in both directions. THE PARENT’S OWN STATEMENT IS NOT FULLY FIXED BY THIS, and the difference is unchanged rather than made worse: an investor statement has always included their sub-accounts’ rows, so a transfer out and its matching transfer in appear on the same page and cancel each other, while the closing balance is anchored to the main wallet alone. What an investor statement should cover — their main wallet, or everything they hold — is a separate decision and has been left alone. NOTHING WAS RECALCULATED OR REISSUED: existing documents are unchanged, and a statement generated from now on reads the new way.',
          where: 'Client app and web portal → My Statement, and Console: Clients → open a client → Statement. Most visible on a sub-account statement that was funded by a transfer.' },
        { id: 'ANN-2026-APP-FEEDBACK-NOV', area: 'both', icon: 'fa-mobile-screen',
          title: 'From the November app review: the calculator reads the pool, and three smaller fixes',
          body: 'THE CALCULATOR HAS NO RATE OR TERM OF ITS OWN ANY MORE. Both now come from the pool you pick and are shown rather than typed. The term used to be a dropdown of 6, 12, 18, 24 and 36 months and the pool’s real term was snapped to the CLOSEST of those — so a five-month pool was calculated over six, and a seven-year solar pool over three. The figures looked like the pool’s and were not. A five-month pool at 12% on R50 000 now shows R2 500 rather than R3 000. A LABEL IS NO LONGER CUT IN HALF: on a narrow screen a long button read “Confirm that I will be a signato” because buttons were told never to wrap; they now wrap on phones and stay on one line on a computer. SAVING THE STATEMENT WORKS ON ANDROID. It asked whether the Capacitor bridge was present while the rest of the app asks a different question, and when the answer came back no it fell through to the browser’s print command, which does nothing inside an app — so the button appeared dead. It now goes through the same share sheet every other document uses. AND REFER & EARN SITS ABOVE PLATFORM POLICIES in the side menu, on both the app and the web. It was outside the collapsible group, which is why it always rendered last.',
          where: 'Client app and web portal → Invest → Calculate Returns; the group screen’s buttons; My Statement → Save as PDF; and the side menu.' },
        { id: 'ANN-2026-APP-DOCUMENT-DOWNLOADS', area: 'both', icon: 'fa-file-arrow-down',
          title: 'Documents in the app really are saved now — before, “downloaded” was not true',
          body: 'REPORTED BY A CLIENT: “it says the document has been downloaded but when I check in Files I do not see it.” It had not been. Every document went out the way a BROWSER downloads one — a hidden link that gets clicked. A phone app has no download manager, so on iPhone that click did nothing at all and on Android it needed plumbing that is not there. No file was written, nothing reported an error, and the green “downloaded!” message appeared anyway. ELEVEN PLACES DID IT: investment certificates, receipts, the IT3b tax certificate, sub-account statements, the analytics export and the POPIA data export among them. THEY NOW GO THROUGH THE SHARE SHEET, which is what a phone actually has — the same route the account statement already used, which is why statements worked and certificates did not. Tap Certificate and the phone asks where to put it: Files, WhatsApp, email, wherever. On a computer nothing changes, it downloads as it always did. AND THE MESSAGE TELLS THE TRUTH. It says “ready — choose where to save it” when the share sheet opens, “downloaded” only when a file really was written, and NOTHING at all if the client closes the share sheet without choosing, because they have not saved anything. On the rare device that can do neither it says so and suggests opening the portal in a browser, rather than claiming a file that is not there. NOTHING ABOUT THE DOCUMENTS THEMSELVES CHANGED — same certificates, same figures, same wording.',
          where: 'Client app → Document Vault, and anywhere a Certificate, Receipt or Statement button appears. Nothing to set up.' },
        { id: 'ANN-2026-POOL-TARGET-DATES', area: 'admin', icon: 'fa-bullseye',
          title: 'A pool raising to an amount no longer asks for a closing date',
          body: 'A pool has ONE target and the form asked for both. It hid the Target Amount on a closing-date pool, but left Close Date looking just as expected either way — so an amount-goal pool, which raises until the money is there rather than until a date, appeared to need a date it has no use for. NOW THE TARGET TYPE DECIDES. Choose <strong>Amount goal</strong> and the close date is marked optional, with a line underneath saying what happens if you leave it blank. Choose <strong>Closing date</strong> and it is required and refused without one — that date IS the target, and a closing-date pool without it has no target at all. The same rule applies when you edit an existing pool, so clearing the close date of a closing-date pool is refused rather than quietly leaving it open forever. INVESTMENT START DATE IS OPTIONAL on both, and is no longer labelled “auto”. It is the day the money is deployed, which is decided when it happens; it still fills itself in from the close date when there is one, and a blank one is saved as blank rather than as today. ONE THING TO WATCH, because the screen now says it too: NOTHING CLOSES A POOL AUTOMATICALLY WHEN ITS TARGET IS REACHED. Leave the close date blank and the pool keeps accepting money until somebody closes it on this screen — the nightly job that stops a pool raising only looks at pools that HAVE a close date, and no limit is enforced at the target or at max capacity. Watch the raised figure on a pool you have left open-ended.',
          where: 'Console: Pools → Add a pool, or open one → Target Type, with the close date and the note beside it.' },
        { id: 'ANN-2026-POOL-TARGET-AUTOCLOSE', area: 'admin', icon: 'fa-circle-check',
          title: 'A pool raising to an amount now stops raising by itself when the amount is there',
          body: 'IT DID NOT BEFORE. The nightly job that stops a pool raising only ever looked at pools with a CLOSE DATE, and no route capped an investment at the target or at max capacity — so a pool that reached its goal went on taking money until somebody noticed and closed it by hand. NOW IT CLOSES ITSELF. The moment the investment that fills it lands, the pool comes out of the marketplace and takes no further money; a nightly sweep catches any that were filled another way, such as a figure typed into the raised amount or an import. It applies ONLY to amount-goal pools with a target actually set — a closing-date pool still stops on its date, which is its target, and a pool with no target is left alone. THE INVESTMENT THAT CROSSES THE LINE IS KEPT. A client part-way through placing money is not refused for being the one who filled the pool, so a pool can finish slightly over its target and then close. THE POOL GOES TO “ACTIVE”, not “Closed” — the same state the nightly job already used for a pool that stopped raising. Closed means the end of a pool’s life after maturity, and a pool parked there drops out of the cycle for good. CLOSING IS ONE WAY: raising the target afterwards does not reopen it, because a pool that reopened itself because somebody edited a figure would start taking money again with nobody told. Set it back to Open yourself if that is what you want. WHAT TO EXPECT ON THIS DEPLOY: any pool that is already at or past its target and still open will stop raising on the first sweep. Each one is named in the deploy log and recorded in the audit trail.',
          where: 'Console: Pools — a pool that fills moves from Open to Active on its own. Audit trail: the action is “pool.target_reached”.' },
        { id: 'ANN-2026-PRODUCT-OFFERING-BOTH', area: 'admin', icon: 'fa-layer-group',
          title: 'A product can be listed under Standard AND Ethical & Interest-Free, and the Offering box now says so',
          body: 'IT ALWAYS COULD. Listing an Ethical & Interest-Free product in the general grid as well as under its own tab is what the platform has done by default since the offering launched — but the only control that said so was a SECOND dropdown that stayed hidden until you had already switched Offering to Ethical & Interest-Free. The answer to “can it appear in both?” was invisible until after you had changed the thing you were asking about, so it read as a missing feature. OFFERING IS NOW ONE BOX WITH THREE CHOICES: “Standard only”, “Standard and Ethical & Interest-Free”, and “Ethical & Interest-Free only”. The second hidden dropdown is gone, and a line under the box says what each choice does. ONE THING WORTH KNOWING BEFORE YOU PICK THE MIDDLE ONE: it makes the product part of the Ethical & Interest-Free offering that is also listed with everything else — not a standard product with an extra tab. Its return is described as a PROFIT SHARE rather than an interest rate everywhere it appears, including in the general grid. THERE IS DELIBERATELY NO OPTION FOR THE REVERSE. An interest-bearing product cannot be listed under Ethical & Interest-Free: that tab is a claim about how the return is earned, and putting an interest-bearing product in it would make the claim false. NOTHING MOVED — every existing product opens on the choice it was already in, and saving it changes nothing.',
          where: 'Console: Products → open or add a product → Offering, at the top of the second row beside Risk Profile.' },
        { id: 'ANN-2026-INSIGHTS-FORMATTING', area: 'admin', icon: 'fa-bold',
          title: 'Insights articles can be formatted — bold, headings, bullets, quotes, links and alignment',
          body: 'REPORTED: “the editor does not allow us to apply basic formatting, such as bold text, bullet points, or text alignment”. It did not, and could not: the article body was a plain box whose own hint read “Plain text — no HTML”, and the published page escaped every character of it, so a bold word was impossible by construction rather than by oversight. THERE IS NOW A TOOLBAR above the article box: bold, italic, underline; heading and sub-heading; quote; bulleted and numbered lists; align left, centre and right; a link button; and an eraser that returns a line to normal text. The buttons light up to show what the cursor is sitting in, and the box shows roughly how the article will read. SELECT THE TEXT FIRST, then press the button — alignment applies to every paragraph the selection touches, and pressing the same alignment again returns it to the default. PASTED TEXT ARRIVES UNFORMATTED ON PURPOSE: copying from Word or a web page used to bring fonts, colours and backgrounds that are dropped when the article is published, so it looked right while being written and plain once live. Paste first, then format. ARTICLES WRITTEN BEFORE THIS ARE UNTOUCHED — they open as the paragraphs they always were and publish identically; nothing needs rewriting. WHAT IS NOT KEPT: anything outside that list is published as plain words rather than markup, because these pages are public and server-rendered, so what an article may contain is decided on the server and not by what gets pasted into the box.',
          where: 'Console: Insights → New article, or Edit on any existing one — the toolbar sits directly above the Article box.' },
        { id: 'ANN-2026-INVITE-TO-APP', area: 'both', icon: 'fa-mobile-screen-button',
          title: 'An invitation to join a group now sends new members to the app, not to a browser form',
          body: 'A STOKVEL IS RUN FROM A PHONE — contributions, approvals, the roster — and a member who signed up in a browser had to be talked into installing the app later, at a point when nothing was prompting them to. The invitation is the one moment they are already being asked to do something, so it is where the app is asked for. SOMEBODY WITH NO ACCOUNT now gets the App Store and Google Play buttons as the call to action, with “or continue in your browser” as a quiet line underneath — kept deliberately, because a member invited at a desk, or without a smartphone, still has to be able to join, and an invitation that strands somebody is worse than one that sends them to the wrong screen. SOMEBODY WHO ALREADY HAS AN ACCOUNT is not sent to a store at all: they are signing in, not signing up, and their link opens the app if they have it — being told to download what you already have is how a prompt stops being read. THE SMS gets one link, because two store addresses would be most of a 160-character message: svcapital.co.za/get-app sends each phone to its own store and shows both regardless. NOTHING ABOUT HOW AN INVITATION IS CLAIMED HAS CHANGED — it is still addressed, so it only appears for the person signed in with the email address or cell number it was sent to, and a forwarded copy still shows the group’s name and nothing of its money.',
          where: 'Nothing to set up — it applies to every invitation sent from Client app → the group → Members → Invite, and from Console: Stokvels → open one → Invite. The page the SMS link lands on is /get-app.' },
        { id: 'ANN-2026-SIGNIN-WRONG-PROFILE', area: 'both', icon: 'fa-user-shield',
          title: 'Opening the app on a shared phone no longer signs you in as whoever used it last',
          body: 'REPORTED: people sent a group invitation clicked “Sign in to SV Capital” and landed in SOMEBODY ELSE’S PROFILE. The email was never the problem — it carries no sign-in link, only the address of the portal, which is why it is safe to forward. The browser was. Signing in leaves a renewal cookie that lasts THIRTY DAYS, and the app used to present that cookie whenever a request came back unauthorised — INCLUDING FOR SOMEBODY WHO HAD NEVER SIGNED IN ON THAT PHONE AT ALL. The server did what it was asked and returned a working session for whoever the cookie belonged to, so the new reader was signed in as the previous one, with no password and no prompt. On a phone a family or a savings club shares, that was every invitation. A session is now only ever RENEWED, never created: the renewal must belong to a session already open on that device AND to the same person, or the reader is sent to the sign-in screen and the stale cookie is thrown away. Signing in also clears whatever session was there before, so the account you just signed into is the one you get. STAYING SIGNED IN IS UNCHANGED for everybody else — a session whose token has simply aged out is still renewed silently. AND THE GROUPS SCREEN NOW NAMES THE ACCOUNT reading it, with a Sign out button, so anybody expecting an invitation that is not there can see at once that they are signed in as the wrong person.',
          where: 'Client app → My Groups: the account you are signed in as is shown under the list whenever no invitation is waiting, with “Not you? Sign out”. Nothing to set up.' },
        { id: 'ANN-2026-FACTSHEET-MONTH-DEFAULT', area: 'admin', icon: 'fa-calendar-day',
          title: 'A factsheet is filed under the month you upload it in, not the month its pool closes',
          body: 'REPORTED: the October 2026 cattle factsheet was uploaded and did not appear in the app, while the October 2026 short-term one did. IT WAS NEVER MISSING. The month a sheet is filed under was pre-filled from THE POOL’S CLOSE MONTH, which is the month the sheet reports on only when a pool happens to close in it. The short-term pool closed in October 2026, so that sheet landed correctly and looked like proof the feature worked. The cattle pool closed in OCTOBER 2025 — so the sheet uploaded on 21 October 2026 was stamped October 2025, auto-named “October 2025 - Factsheet” on top of the one already there, and sorted under the 2025 heading below the fold. The same default is why that archive reads August, June, April, February: pool maturity dates, not the months the sheets report on. THE MONTH NOW DEFAULTS TO THE MONTH YOU ARE IN, and is still an editable field shown before the upload, so back-filling an archive is a matter of changing it. SHEETS ALREADY FILED WRONG ARE NOT MOVED AUTOMATICALLY — a warning now appears on any pool carrying TWO SHEETS UNDER ONE MONTH, which is what a misfiled one looks like, and the pencil moves it to the right month without re-uploading the file.',
          where: 'Console: Pools → a pool → Factsheets. The month is the first field; the warning sits under any sheet sharing a month with another. Coverage (top of that panel) lists the months each product is missing.' },
        { id: 'ANN-2026-APP-FEEDBACK-OCT', area: 'both', icon: 'fa-mobile-screen',
          title: 'From the October app review: the calculator, the returns shown, the quest cards and the Murabaha minimum',
          body: 'FIVE THINGS. THE CALCULATOR NO LONGER TAKES A RATE OF ITS OWN: the rate is read from the pool you pick and cannot be typed over, and there is no “Custom rate” option — a screenshot of a return on a rate nobody offered is indistinguishable from a quote. “AVG RETURN P.A.” IS NOW PER ANNUM: the product grid read the return achieved over each pool’s OWN period under a label saying p.a., so a seven-year solar pool showed seven years’ return as one year’s. It now shows the annualised average the server has always calculated, and agrees with Browse Pools. TWO “PRINT / SAVE PDF” BUTTONS on the statement are now one: the one that remains goes through the share sheet, because the other calls the browser’s print, which does nothing on a phone. A QUEST YOU CAN ACT ON NOW SAYS HOW: “Refer Your First Friend” showed a padlock beside the word “Available” and offered no way to go and do it; quests that lead somewhere now carry the button, and ones that do not say “Not yet”. THE MURABAHA MINIMUM IS R1 000 000, corrected on the product card, in the three EIF training courses and in the quiz answers — existing environments are repaired on the next deploy without overwriting anything edited in the console.',
          where: 'Client app → Invest (calculator, product cards, Browse Pools) and Earn Rewards (quests); My Statement for the print button. Console: Products → Murabaha Trade Finance for the minimum.' },
        { id: 'ANN-2026-NOTICE-FUND-ACTUALS', area: 'admin', icon: 'fa-scale-balanced',
          title: 'Notice fund: amend a month\u2019s projected rate, and post what the month actually returned',
          body: 'A PROJECTION CAN NOW BE AMENDED while its month is current (and for months ahead), not only before the month starts. An amendment applies to prices from then on; money already dealt keeps the price it was dealt at. ONCE A MONTH ENDS, POST ITS ACTUAL RETURN. It replaces the projection for that month in every price from then on, so every group\u2019s holding is revalued at what the month really earned, and a withdrawal still waiting is paid on the true figure. It may be negative. A posted actual is FINAL and the month\u2019s projection can no longer be changed, so check the figure before posting. The card warns when an ended month is still waiting for its actual, shows each month\u2019s projection against its actual, and keeps a log of every change: who, when, and from what to what. Groups see last month\u2019s actual beside what was projected.',
          where: 'Console: Groups \u2192 30-day notice fund card \u2192 \u201cDeclare or amend\u201d for a projection, \u201cPost actual\u201d for an ended month, and \u201cChanges to the rates\u201d for the log.' },
        { id: 'ANN-2026-NOTICE-FUND', area: 'both', icon: 'fa-hourglass-half',
          title: 'The 30-day notice fund for groups \u2014 built, and switched off until it is approved',
          body: 'A pooled fund a group holds BESIDE its wallet. ALWAYS OPEN to money coming in: a member asks, the signatories approve that amount into that fund (as for any investment), and any member then moves it in. THE 1% PLATFORM FEE IS CHARGED ON TOP, as on the pools: the approved amount reaches the fund and the wallet pays it plus 1% (R4 000 in, R4 040 out of the wallet); the fund\u2019s minimum is tested against the amount reaching the fund. THE RETURN IS A PROJECTED MONTHLY RATE the fund\u2019s managers declare before each month starts: money earns it day by day, it stays in the fund and compounds month to month. The projection can be amended while its month is current, and once a month ends its ACTUAL return is posted, which replaces the projection in every price and is final. Groups see it as a projection, never a promise. Because the rate sets the unit price for every day of a declared month, money goes in at that day\u2019s price at once. MONEY OUT needs AT LEAST 30 DAYS\u2019 NOTICE (the notice period can never be set lower), is asked for by the committee or a signatory, comes back ONLY to the group\u2019s own wallet, and is priced on the day the notice ends; a daily job at 06:40 pays it. A month with no declared rate cannot be priced, so money in or out waits for it \u2014 declare each month before it starts. The group\u2019s shares carry the fund at cost; the fee leaves the pot when charged and the return enters it when a withdrawal realises it. NOT OFFERED TO GROUPS until notice_fund_live is true \u2014 that should wait for finance and compliance to approve the fund (a pooled, unit-priced fund may be a collective investment scheme), how it is invested, and how a projected return is described.',
          where: 'Console: Groups \u2192 the 30-day notice fund card under the list \u2014 create a fund (draft), declare this month\u2019s projected rate, open it, and declare each following month before it starts. To offer it: Settings \u2192 notice_fund_live = true. Groups: the group \u2192 Investments, at the top.' },
        { id: 'ANN-2026-GROUP-CONTRIBUTION-SCHEDULE', area: 'both', icon: 'fa-calendar-check',
          title: 'A group\u2019s committee now sets its own monthly contribution',
          body: 'The amount each member pays and the day it is due were typed in by staff, and the setup checklist sent the committee to WhatsApp to ask. The chairperson, secretary or treasurer now sets it from the group\u2019s Contributions section (or the checklist), and can change it. EVERY MEMBER IS TOLD, by push and email, with the old and new amount and the month it starts. WHAT IS ALREADY OWED DOES NOT CHANGE: a month already raised keeps the amount it was raised at, and the new amount applies from the month the committee chooses \u2014 next month by default whenever this month\u2019s due day has passed, so nobody is overdue the moment it is set. Monthly only; per-member amounts set in the console still win over the group\u2019s amount. It does not need the signatories, because it moves no money out of the group. The console\u2019s own schedule form still works and does the same thing. With this, nothing in a group\u2019s setup needs to come to us any more.',
          where: 'Client app \u2192 the group \u2192 Contributions \u2192 \u201cSet the contribution\u201d / \u201cChange the contribution\u201d (committee only). Console: Stokvels \u2192 open one \u2192 Contribution schedule, unchanged.' },
        { id: 'ANN-2026-GROUP-DOCS-AND-INVITE-LINK', area: 'both', icon: 'fa-folder-open',
          title: 'Groups upload their own documents, and an invitation link opens sign-up',
          body: 'TWO HANDOFFS TO US ARE GONE. GROUP DOCUMENTS: a group now uploads its constitution, proof of its bank account and its signatories\u2019 IDs itself, from a new Documents section (the setup checklist links to it). Only the committee or a signatory can upload; every member sees what was sent and where it stands, never the files. They arrive in the console\u2019s FICA queue like any other document, marked with the group\u2019s name and with their own types \u2014 Group constitution, Group proof of bank account, Group signatory\u2019s ID \u2014 and staff are emailed as for any upload. THE GROUP IS VERIFIED AUTOMATICALLY when its constitution, bank proof and IDs for as many signatories as its mandate needs (at least two) are all approved; rejecting one, with the reason in the notes, puts the group back to waiting and the members see the reason. Approving a group document never counts towards the uploader\u2019s OWN FICA \u2014 that was the trap in using the ordinary id_document type. INVITATION LINK: an invitation to somebody with no account now carries a link that opens sign-up showing the group, who invited them, the rules and which email address or cell number to use, warns them if they type a different one, and lands them on My Groups afterwards. The link grants nothing: accepting still needs them signed in as the invited address, and it shows nothing of the group\u2019s money or members.',
          where: 'Client app \u2192 the group \u2192 Documents. Staff review: Admin console \u2192 KYC / FICA, where the documents name the group. The contribution schedule is still set by staff (WhatsApp request from the checklist).' },
        { id: 'ANN-2026-GROUP-ONBOARDING', area: 'portal', icon: 'fa-people-group',
          title: 'Groups have their own place, and a new group gets a checklist that matches what it really has to do',
          body: 'FOUR CHANGES to how a group gets going. MY GROUPS is now in the main menu (it was under More \u2192 My Accounts, beside trusts and children\u2019s accounts): it lists the member\u2019s groups with what is waiting on them, any invitations with the group\u2019s rules, and Start a group. A banner on the dashboard says when an invitation is waiting, and the menu shows a count. THE SETUP CHECKLIST a new group opens on now has six steps read off its real state \u2014 signing rules, members, signatories confirmed, monthly contribution, the group\u2019s documents, first money in \u2014 each saying who does it. The mandate step no longer sends people to WhatsApp, because founders set the rules themselves now. TWO STEPS STILL COME TO US and the checklist says so: the contribution amount and day (the committee sends them on WhatsApp with the group\u2019s name and id prefilled) and the group\u2019s documents (emailed to enquiry@ with the group\u2019s name and id in the subject). INVITATIONS sent to somebody with no account now send them to sign-up rather than sign-in, the SMS tells them to use THAT number, and nothing mentions a Sub-accounts screen. THE CREATION FORM no longer asks for a member count or a club email and phone, none of which were used.',
          where: 'Client app \u2192 My Groups (main menu). Staff: watch WhatsApp for \u201cPlease set the contribution for \u2026\u201d and enquiry@ for \u201cGroup documents: \u2026\u201d \u2014 both carry the group\u2019s id.' },
        { id: 'ANN-2026-GROUP-LANGUAGES', area: 'portal', icon: 'fa-language',
          title: 'The group workspace in isiZulu and Sesotho \u2014 drafted, waiting for a translator\u2019s sign-off',
          body: 'The group workspace \u2014 its sections, the header, approvals, proposals, investments, members and the invitation card \u2014 now has isiZulu and Sesotho text, with a language picker. THE TRANSLATIONS ARE DRAFTS and NO CLIENT SEES THEM YET: a language reaches clients only once it is listed in Settings \u2192 group_languages_live (zu, st, or zu,st), and that should only happen after a qualified translator has checked it. Until then a reviewer opens the client portal with ?svDraftLang=1 added to the address, and every screen in a draft language carries a banner saying so. English stays the default and the fallback; messages written by the server (errors, notifications, emails) are still English only.',
          where: 'To review: sign in to the client portal as a group member, add ?svDraftLang=1 to the address, open the group, and choose the language under the header. To release: Admin console \u2192 Settings \u2192 group_languages_live.' },
        { id: 'ANN-2026-GROUP-TEMPLATES', area: 'both', icon: 'fa-file-signature',
          title: 'A constitution and an investment policy template for groups \u2014 waiting for legal review',
          body: 'Two documents a committee fills in on screen, prints and signs: a GROUP CONSTITUTION and an INVESTMENT POLICY. Both are written to agree with Terms clause 26 and with how the account works \u2014 at least two signatories, one rejection ends a request, mandate changes approved by the signatories, no lending from the account, exits settled under the mandate, money for a payout not invested past it. Neither recommends a product or quotes a rate. THEY ARE NOT LINKED ANYWHERE YET: each page carries a draft notice (which also prints) and is kept out of search engines. When legal review has approved them, setting group_templates_live to true removes the notice and links them from the public stokvels page and from each group\u2019s Members section.',
          where: 'Review the pages directly: /group-constitution-template.html and /group-investment-policy-template.html. To release: Admin console \u2192 Settings \u2192 group_templates_live = true. Before release, also remove the noindex line from both pages if they should appear in search.' },
        { id: 'ANN-2026-STOKVEL-MANDATE-CHANGES', area: 'both', icon: 'fa-pen-nib',
          title: 'A group now changes its own mandate and lock date \u2014 the signatories approve it, not us',
          body: 'Who signs, how many approvals money needs, and the date a group\u2019s money is locked until were all set by staff in the console. A group now PROPOSES THE CHANGE ITSELF and the existing signatories approve it to the quorum, exactly as they approve a withdrawal: one rejection ends it, and only current signatories count. It takes effect in the vote that carries it. The rules: a quorum below two, or more approvals than there are signatories, is refused when raised AND re-checked when it carries; only an active member can be made a signatory (an invitation still never makes one); a signatory cannot vote on their own removal; the lock date can be set, moved or cleared, but only this way. WHAT IT DOES NOT CHANGE: a brand-new group\u2019s FIRST mandate is still captured by staff against its constitution, and staff can still correct one in the console. Worth knowing for compliance: Terms clause 26.3 says signatory status is recorded by us on the stokvel\u2019s instruction given under 26.2; a quorum-approved request is that instruction, recorded by the platform.',
          where: 'Client app \u2192 the group \u2192 Approvals \u2192 \u201cChange the mandate or lock date\u201d (committee or a signatory). The current mandate and lock date are shown at the top of Approvals. Proposed changes show in the same list as money requests, marked Mandate.' },
        { id: 'ANN-2026-STOKVEL-PROPOSALS', area: 'portal', icon: 'fa-check-to-slot',
          title: 'Group proposals \u2014 the members vote before the signatories approve',
          body: 'An investment group starts with a question at a meeting, not a request for money. Any member can now put a PROPOSAL to the group (\u201cshould we put R20 000 into the twelve-month pool?\u201d) and every active member votes yes, no or abstain. It carries as soon as more than half the members say yes, or at the close on more yes than no; it is defeated early only when it could no longer carry. A CARRIED PROPOSAL MOVES NO MONEY: if it names a pool and an amount it can be put to the signatories as an investment request, once, for exactly what was voted on, and they still approve it to the quorum. The person who raised it, or the committee, can withdraw it while voting is open.',
          where: 'Client app \u2192 the group \u2192 the new Proposals section \u2192 \u201cPropose something\u201d. A carried investment proposal shows \u201cPut it to the signatories\u201d.' },
        { id: 'ANN-2026-STOKVEL-RETURNS-VIEW', area: 'portal', icon: 'fa-calendar-days',
          title: 'A group sees what its investments are doing, when the money comes back, and whether that is after its payout date',
          body: 'The group\u2019s Investments section was a list of amounts. It now shows what is invested, what that is expected to earn (the pools\u2019 targets, labelled as not a promise), what has been realised, the next maturity, a MATURITY CALENDAR grouped by month with each member\u2019s indicative part, and an Earned column. Anything maturing AFTER THE GROUP\u2019S LOCK DATE is marked. The same warning appears on the investment request form and on the request every signatory is asked to approve, so a savings club saving for December does not put its payout into an eighteen-month pool without being told. It is a warning, not a refusal: a group may choose to invest past its payout. The public stokvels page also now tells the two stories separately \u2014 Save for December, Invest together \u2014 and has a calculator of what the members save between them, with no interest rate assumed.',
          where: 'Client app \u2192 the group \u2192 Investments. The warning: Approvals \u2192 Request an investment, and on each pending investment request. Public page: svcapital.co.za/stokvels.html.' },
        { id: 'ANN-2026-STOKVEL-WORKSPACE', area: 'both', icon: 'fa-people-group',
          title: 'A stokvel is now a place you switch into, not a pop-up',
          body: 'Everything a stokvel had \u2014 the pot, the mandate, contributions, shares, payouts, invitations, the roster \u2014 was stacked in ONE SCROLLING DIALOG. All of it was there and none of it had room, which is why a stokvel read as an accessory to a personal account rather than the thing a committee runs its group from. A member now SWITCHES INTO the stokvel and gets its own space with nine sections: OVERVIEW, CONTRIBUTIONS, APPROVALS, SHARES, PAYOUTS, MEMBERS, INVESTMENTS, TRANSACTIONS and STATEMENT. The group\u2019s name, the pot, what is in the wallet, what is invested and that member\u2019s own share sit across the top, with a way back to their own account. Switching is from the sidebar, which lists the member\u2019s stokvels and is HIDDEN ENTIRELY for the clients who are not in one. THE OVERVIEW IS THE NEW PART and leads with what is waiting on the person reading it: a request needing THEIR approval first (a mandate is only as fast as the signatory who has not voted), then what they owe, their share, the pot, the next payout and who is behind \u2014 each going to the section that answers it fully. TWO SECTIONS ARE ENTIRELY NEW. The group\u2019s TRANSACTIONS, with a running balance; and its INVESTMENTS, with what is held, at what rate and maturing when. Both read through the stokvel API rather than the table editor, because that scopes by investor and a stokvel\u2019s rows carry the CHAIRPERSON\u2019s id \u2014 an ordinary member could not have read them, and should not be given a way to. ONE THING WORTH KNOWING ABOUT THE LEDGER: its running balance is anchored to the wallet and worked backwards, not added up from zero. Not every movement on a group wallet writes a row against the group \u2014 a payout debits the wallet and writes the rows against each MEMBER \u2014 so a column summed from zero would not reach the balance printed above it. THE PERSONAL SCREENS ARE UNTOUCHED. This is one view of its own rather than seventeen made context-aware, so nothing here can render one account\u2019s money under another\u2019s name.',
          where: 'Client app \u2192 the sidebar \u2192 under \u201cMy stokvels\u201d, or tap a stokvel card under Sub-accounts. Notifications about a stokvel open it directly. The way back is the \u201cMy account\u201d button at the top right of the group\u2019s header.' },

        { id: 'ANN-2026-NOTIFICATION-DEEP-LINKS', area: 'both', icon: 'fa-location-arrow',
          title: 'A stokvel notification now opens the thing it is about',
          body: 'Every stokvel message \u2014 a request waiting on a signatory, a vote recorded, an authority spent, a payout, a fine \u2014 arrived at the DASHBOARD. The member then had to find Sub-accounts, then their group, then the right panel. The badge on the card made that tolerable; it never made it good. Each notification now carries the group it is about, and tapping it opens that stokvel. ONE THING WAS QUIETLY BROKEN THE WHOLE TIME and is the reason this looked harder than it was: the service worker focused whatever portal tab was already open and THREW THE DESTINATION AWAY. So even a message that named where to go did nothing for anybody who had the portal open already \u2014 which is most people, most of the time. The page is now told where to go and routes there itself, keeping its state rather than reloading. The url is the single carrier: it goes in the web-push payload and in the app\u2019s notification data, and the app parses the same string the browser does, so one place decides where a message points rather than two that drift. AN INVITATION POINTS AT SUB-ACCOUNTS rather than the group \u2014 the invitee is not a member yet and the group screen would refuse them; the invitation card is on Sub-accounts. A LINK TO A STOKVEL SOMEBODY IS NOT IN says so plainly instead of opening an empty screen, and the link is cleared once it has been acted on so a refresh does not keep reopening the group over whatever the member moved on to.',
          where: 'Nothing to do. Tap a stokvel notification on the phone or in the browser and it opens that stokvel. App users get this with the next app release; the web portal has it on deploy.' },

        { id: 'ANN-2026-STOKVEL-FINES', area: 'both', icon: 'fa-gavel',
          title: 'Stokvel fines, and members who pay different amounts',
          body: 'Two things a constitution has and the platform did not. FINES: effectively every stokvel\u2019s rules provide for them \u2014 late to the meeting, late with the money \u2014 and there was no way to record one, so committees kept them on paper and the app\u2019s arrears were wrong. A fine is now an OBLIGATION, carried on the same table as a contribution, which means arrears, the monthly chase, paying in oldest-first and the deduction at an exit or a payout ALL WORK ON IT UNCHANGED rather than each having to learn about a new kind of thing. Levied by the COMMITTEE \u2014 chairperson, secretary or treasurer \u2014 never by us: a penalty is something the group\u2019s own rules provide for, and a platform that could impose one would be enforcing somebody else\u2019s constitution. The member is told straight away and A REASON IS REQUIRED, because a fine somebody discovers when their arrears do not add up is the thing that ends stokvels. An unpaid fine can be withdrawn by the committee if they got it wrong; a PAID one cannot, because reversing it would take back money the group has already shared out. The message to the member says plainly that SV Capital does not set or enforce a stokvel\u2019s penalties and that a disputed one is for their committee. SECOND: MEMBERS CAN BE ON DIFFERENT AMOUNTS. The contribution schedule carried a single figure for the whole group, which is right for almost every stokvel and wrong for the ones whose rules set different amounts for different members \u2014 a member on a lower amount, somebody catching up on a higher one. There is now a per-member amount on the members list in the console; leave it blank and that member pays the group\u2019s figure, which is what every existing stokvel does and nothing changes for them.',
          where: 'Fines: client app \u2192 Sub-accounts \u2192 the stokvel \u2192 Members \u2192 \u201cRecord a fine\u201d (committee only). The member sees it under what they owe, marked as a fine with the reason on it. Per-member amounts: Admin console \u2192 Stokvels \u2192 open one \u2192 Members \u2192 the \u201cPays\u201d column; blank means the group\u2019s amount.' },

        { id: 'ANN-2026-SUBACCOUNT-STATEMENTS', area: 'both', icon: 'fa-file-lines',
          title: 'Sub-accounts have a statement at last \u2014 and a stokvel can see WHO approved what',
          body: 'TWO GAPS, both about a group being able to see its own history. FIRST: no sub-account had a statement. Not a stokvel, not a trust, not a business, not a child\u2019s account \u2014 every query in the statement builder was scoped to an investor, so a stokvel\u2019s AGM had nothing to table and a trustee could not produce a year for the trust. One document now serves all of them: the same balances, anchored to that account\u2019s own wallet, the same one definition of what moves cash. The ACCOUNT is named at the top rather than the person who opened it. NOTHING ABOUT AN INDIVIDUAL\u2019S STATEMENT CHANGED, and that was the careful part \u2014 an investor\u2019s statement has always included their sub-accounts\u2019 transactions, and \u201ctidying\u201d that would have silently altered documents clients already hold, so it is left exactly as it was and the check proves two identical calls produce identical documents. SECOND: THE APPROVALS REGISTER IS VISIBLE. It has been recorded since the mandate shipped and never shown \u2014 members saw \u201c2 of 3\u201d and never which two. For a product whose whole claim is that several NAMED people must agree, that was the wrong way round, and an anonymous rejection is worse than a named one because a request dies and nobody can talk about why. Every member now sees who voted, what they decided and when, on each request and again on the statement. A vote from somebody who is no longer a signatory is shown and marked as not counted, so the tally still adds up for anybody checking it by hand. A stokvel\u2019s statement also carries who contributed what in the period, each member\u2019s share, and the pot broken down. Worth knowing when somebody asks for one: a stokvel\u2019s statement can be pulled by any ACTIVE member, not only the chairperson, and the request is refused as \u201cno such account\u201d to anybody else \u2014 an id in a query string is not an entitlement.',
          where: 'Client app \u2192 Statements, with the account chosen; or Admin console \u2192 Clients \u2192 the client \u2192 Statement. The register is on every request under Signatory approvals in the stokvel, and in the statement\u2019s own section.' },

        { id: 'ANN-2026-STOKVEL-PAYOUTS', area: 'both', icon: 'fa-gift',
          title: 'The December payout \u2014 a stokvel can pay its whole group out on a date',
          body: 'The thing most savings stokvels exist for, and the half the platform did not model. Shares answered \u201cwhat is mine\u201d; nothing answered \u201cand when do we get it\u201d, so a group of fifteen paying itself out meant FIFTEEN separate withdrawal requests, each approved separately, with nothing recording that the group had decided on a distribution at all. Now the committee plans one \u2014 a name and a date, \u201cDecember 2026\u201d \u2014 and the signatories approve THE DISTRIBUTION, once. When it runs, every member is paid their share LESS ANYTHING THEY OWE, into their own SV Capital wallet, from where they withdraw in the ordinary way. What a member owed STAYS IN THE POT and is shared among the members, which is the point of having chased it. NOBODY LEAVES: the group keeps its members, its mandate and its contribution schedule, the pot resets, and it starts again. That is the first question a committee asks and the answer is on the screen. A POT THAT CANNOT COVER EVERYBODY pays what it holds PRO-RATA and records the rest as owed \u2014 paying the first few in full and the rest nothing would be a worse answer than everybody waiting together \u2014 and nothing is redeemed early to make a distribution happen. Each member is told what THEY received rather than what the group distributed, because a message quoting the group total leaves fifteen people doing their own arithmetic. What each member got is kept against the payout, so \u201cwhat did I get in December\u201d still answers the same thing in March. ONE PLANNED AT A TIME: a group with two open distributions has not decided anything, and the second would be approved against a pot the first is about to empty. THE CONSOLE DELIBERATELY HAS NO BUTTON TO RUN ONE. A distribution empties the pot, and a staff override on that would hand back exactly the single point of failure the mandate removes. ROTATING STOKVELS ARE NOT THIS and are not built: in a rotation the member who collects first has received money they have not yet contributed, which means negative shares and a member owing the group \u2014 a credit product with its own risk, not an extension of this one.',
          where: 'Client app \u2192 Sub-accounts \u2192 the stokvel \u2192 Payout, above Shares. The committee plans it there and raises it for the signatories; once it carries, any member can run it from Signatory approvals. Staff view: Admin console \u2192 Stokvels \u2192 open one \u2192 Payouts, read-only.' },

        { id: 'ANN-2026-STOKVEL-ATTRIBUTE', area: 'admin', icon: 'fa-user-check',
          title: 'Staff can say whose money an amount in a stokvel actually was',
          body: 'The other half of the pay-in fix. Money a MEMBER puts in is now attributed to them automatically, but money that reaches a group wallet through a staff path \u2014 a manual credit, an EFT approval, a refund \u2014 still carries no owner, and the share ledger shares it across every member pro-rata. That is right for interest and for a maturity. It is wrong when the money was one member\u2019s, and until now there was nothing to do about it. There is now a control on the stokvel\u2019s Shares panel: choose the member, the amount and a reason, and the ledger is corrected. IT MOVES NO MONEY \u2014 the group holds exactly what it held before, and what changes is whose share of it is whose. Every other member\u2019s share drops by their part of the amount and that member\u2019s rises by the whole of it. THE REASON IS REQUIRED, not optional, because the next person to ask why will be reading the ledger rather than this screen, and the adjustment carries both the reason and the name of whoever made it. IT WORKS WHETHER OR NOT THE MONEY HAS ALREADY BEEN SHARED OUT, which is the part worth trusting: the correction shares out anything pending first, so attributing an EFT the moment it lands and attributing one from three weeks ago reach the same answer. REFUSED: more than the stokvel actually holds (it would hand one member more than the pot and push another below zero), anybody who is not an active member of that group, and nothing or less. It cannot move money out of a stokvel, so it is NOT a way round the mandate \u2014 but it does change whose money is whose, so it is staff-only and audited.',
          where: 'Admin console \u2192 Stokvels \u2192 open one \u2192 Shares \u2192 \u201cAttribute an amount to a member\u201d, under the share list. The adjustment then shows in that member\u2019s ledger with the reason on it.' },

        { id: 'ANN-2026-STOKVEL-PAY-IN', area: 'both', icon: 'fa-wallet',
          title: 'Money a member puts into a stokvel is THEIRS \u2014 the old Deposit button shared it out',
          body: 'A hole sitting right beside the contribution flow, and the kind that is far worse to find after a real group has used it. A stokvel account showed the ordinary DEPOSIT button, and that path credits the group wallet with NOTHING RECORDING WHOSE MONEY IT WAS. The share ledger then did exactly what it is built to do \u2014 it found an unexplained increase and divided it between every member in proportion to what they already held. Correct for interest and for a maturity. Badly wrong for a treasurer banking R5\u00a0000 of their own, who would have got back their share of it and no more, with the rest quietly belonging to everybody else. THE FIX IS THAT A GROUP WALLET IS NEVER TOPPED UP DIRECTLY. Money enters it from a member\u2019s OWN wallet, through the same mechanism a scheduled contribution already uses \u2014 which debits the member, credits the group and writes the attribution in ONE transaction, so there is never a moment when the money has moved and the ledger has not. The button on a stokvel now reads PAY IN and does that; the deposit screen itself refuses a stokvel, so a route somebody finds another way to is refused too. Paying in also SETTLES WHAT YOU OWE, oldest obligation first, rather than sitting beside your arrears as an unrelated credit \u2014 so a member catching up on three months pays once. Anyone in the group can pay in and nobody needs approval to make the group better off; it is taking money OUT that the mandate guards. ONE THING THAT HAS NOT CHANGED, deliberately: money credited to a stokvel by STAFF \u2014 a manual credit, an EFT approval, the interest import, a maturity \u2014 is still treated as the group\u2019s and shared pro-rata, because for interest and maturities that is right. If a staff credit is actually one member\u2019s money, it needs to be attributed to them rather than left to the share-out.',
          where: 'Client app \u2192 Sub-accounts \u2192 the stokvel card \u2192 Pay in; or inside the stokvel under Shares \u2192 \u201cPay into the pot\u201d. The member needs the money in their own SV Capital wallet first, which they top up the normal way.' },

        { id: 'ANN-2026-STOKVEL-SUCCESSION', area: 'both', icon: 'fa-key',
          title: 'A chairperson who leaves hands the stokvel on \u2014 they no longer keep the keys',
          body: 'A hole the exit feature itself opened, closed before anybody could walk through it. A stokvel account records WHO OPENED IT, and that column granted access on its own \u2014 so a chairperson could ask to leave, be approved by the signatories, take their share, and STILL see the group\u2019s wallet, its roster, every member\u2019s contributions and every member\u2019s share. They could also still invite new members, because the invitation rule reads the same column. For a product whose whole claim is that no one member controls the money, that was the wrong person to leave holding the door. THREE CHANGES. Settling an exit now HANDS THE ACCOUNT ON: ownership moves to another active member, preferring the committee and the longest-standing, and that person becomes chairperson. It is not a transfer of signing power \u2014 the mandate is separate and is untouched, so if the group has elected a new signatory that still comes to us. Second, somebody whose membership says they have left is refused access even if the ownership column still names them, so the door is shut from both sides. Third, and the root of it: WHOEVER OPENS A STOKVEL IS NOW A MEMBER OF IT. Nothing created that row before, which is why their place in the group rested on the ownership column in the first place \u2014 and it is why such a person could not be exited cleanly at all, since the exit flow works on membership and they had none. Existing stokvels get the same row added automatically, as chairperson and NOT as a signatory: adding signing power to a mandate that already exists is a change to who can move a group\u2019s money, and that is never done quietly. ONE THING STAFF WILL MEET: the last member of a stokvel cannot leave, because the account cannot be left with no owner. A group with nobody left in it should be CLOSED with us rather than emptied one member at a time \u2014 the message says so, and that is a conversation to have rather than a button to find.',
          where: 'Nothing to click. Client app \u2192 Sub-accounts \u2192 the stokvel \u2192 Shares \u2192 \u201cAsk to leave this stokvel\u201d, then the signatories approve it under Signatory approvals. Staff view: Admin console \u2192 Stokvels \u2192 open one \u2192 Members shows who holds the chairperson role after a handover.' },

        { id: 'ANN-2026-STOKVEL-PUBLIC-PAGE', area: 'both', icon: 'fa-people-group',
          title: 'There is now a page to send a stokvel to \u2014 and a clause in the terms that covers them',
          body: 'The platform could run a stokvel before it could tell anybody about one. The word appeared NOWHERE on the public site and NOWHERE in the terms, so there was nothing to point a committee at and the T&Cs did not describe a group account, the mandate, or what happens when a member leaves. stokvels.html is the page. It leads on the thing a bank account cannot offer them \u2014 no one member, including the chairperson, can move the money, and every member sees who has paid \u2014 then walks through opening the account, inviting members, setting the mandate and the monthly amount, and deciding together what the pot does. WHAT IT DELIBERATELY DOES NOT SAY MATTERS AS MUCH: no interest rate is quoted, because the rate comes from a distribution we import and is not a web page\u2019s to promise (the page says to ask us and that we will answer in writing \u2014 so be ready to); no NASASA or self-regulatory membership is claimed, because we have not verified one and a committee would reasonably rely on it; and no minimum is invented. Capital at risk is stated where investing is offered rather than only in the footer, and the 1% platform fee is described as charged ON TOP, which is what it is. TERMS CLAUSE 26 is the contract side, and the sentence to know is the first one: THE CLIENT IS THE STOKVEL, not the member who acts, and a member acting for the group is not personally liable \u2014 the same correction just made to the investment agreement. It also writes down what the platform actually does: a mandate of fewer than two is not accepted, we will not act on one member alone and our staff cannot approve on a group\u2019s behalf, a member becomes a member only by accepting the invitation themselves, shares are defined on either basis, and on an exit the arrears stay in the pot while any shortfall becomes a debt that ranks ahead of remaining members, earns nothing, and will not be met by breaking an investment early. We also say plainly what we do NOT do: arbitrate between members, lend to stokvels, or act as a bank. The page is published through BOTH builds \u2014 the Dockerfile and pages:build \u2014 because a page in one and not the other is live on one host and a 404 on the other, which has happened here before.',
          where: 'The page is svcapital.co.za/stokvels.html, linked from the home page footer under Get in Touch. The contract wording is Terms of Use \u2192 clause 26, in the table of contents. Worth reading clause 26.7 before answering any question about a member leaving.' },

        { id: 'ANN-2026-AGREEMENT-ACCOUNT-PARTY', area: 'admin', icon: 'fa-file-signature',
          title: 'An investment agreement for a stokvel, trust, business or child now names THE ACCOUNT',
          body: 'The contract named the wrong party, and it had done since sub-accounts existed. The Investor on the document was the natural person who tapped Invest, with the account recorded as nothing more than a column on the row \u2014 so a stokvel\u2019s R50\u00a0000 was contracted for PERSONALLY by whichever member happened to place it, with the group\u2019s name nowhere on the page; a trust\u2019s investment was a contract with its trustee; a child\u2019s with the parent. The platform already settles this principle for the other side of the table \u2014 the provider was once misdescribed and the check written then says a contract that misdescribes the counterparty \u201cis the one document where that cannot be waved through; it is the name a client would have to sue\u201d. It cuts both ways. NOW: the Investor is the account, its type is stated in words a client would recognise, its registration number appears where there is one, and the person is listed as \u201cSigned for the account by\u201d. A paragraph under the parties table says the signatory acts in that capacity and NOT personally, and is not personally liable for the account\u2019s obligations \u2014 which is the sentence that matters if a member is ever asked to pay a group\u2019s investment out of their own pocket. For a stokvel the document also records the MANDATE: which authority the signatories granted, and that no single member may commit the group\u2019s funds, so the contract and the mandate can be read against each other years later. THREE OTHER THINGS FIXED IN THE SAME PLACE. The sealed copy is rendered a second time when it is signed, and it was NOT given the account \u2014 so the client would have read a document naming the stokvel while the copy we keep and hash named the member. Both copies now come from one helper. The funding gate matched investor, pool and amount only, which meant a signature a member gave for their OWN R1\u00a0000 into a pool could fund the GROUP\u2019s R1\u00a0000 into the same pool; the account is now part of the match, and a personal agreement funds a personal investment and nothing else. And sub_account_id arrived from the request body with no check at all \u2014 anyone could draw an agreement naming any account on the platform. Now an ordinary sub-account is its owner\u2019s, and a stokvel\u2019s may be drawn by any ACTIVE member, which is the same rule as placing the investment. EVERY TEMPLATE VERSION MOVED (standard v4; the three EIF structures v5) because the parties section is wording, and a version is never edited in place. Agreements already signed keep the version and the words they were signed under. Also corrected: the investor\u2019s email address was being read from a query that did not select it, so every agreement ever drawn showed an em dash where the email should be.',
          where: 'Nothing to click. Admin console \u2192 Clients \u2192 open a client \u2192 Agreements shows the template and version on each. Worth knowing when answering a query about an agreement signed before today: it will name the individual, and the stored copy is deliberately left exactly as it was signed.' },

        { id: 'ANN-2026-STOKVEL-SHARES-AND-EXITS', area: 'both', icon: 'fa-chart-pie',
          title: 'A stokvel member can see their share \u2014 and leaving now settles it',
          body: 'TWO THINGS, and the second was a live bug. Contributions were tracked per member while everything else the group earned or spent landed on one undifferentiated wallet \u2014 interest from the 3PIM import, returns at maturity, the 1% fee on an investment \u2014 so the pot had a total and no owners, and the question every stokvel member actually asks had no answer. Worse: a member set to \u201cexited\u201d was simply stopped from seeing the group WHILE THEIR MONEY STAYED POOLED. Nothing calculated what they were owed and nothing paid it. Both are fixed. EVERY MEMBER NOW HAS A SHARE, visible to the whole group on the stokvel screen, next to a breakdown of the pot \u2014 what is in the wallet, what is invested, what is owed to members who have left \u2014 so a member can do the arithmetic and find that it comes out. It always comes out: the platform refuses to let the sum of the shares drift from the money it is splitting, and the split is to the cent, with the rounding remainder going somewhere rather than being lost. HOW THE POT DIVIDES IS THE GROUP\u2019S CHOICE, not ours: \u201cby what each member put in\u201d (the default, and right whenever amounts or joining dates differ) or \u201cequally, by head\u201d, which is the classic stokvel split with arrears coming off your own share. It is on the mandate card in the console, and it should only ever be set to what the group\u2019s constitution actually says. LEAVING. A member asks to leave from the app; THE SIGNATORIES APPROVE IT, because an exit takes money out of the pot and no one person may end a membership and draw the share. What they still owe comes off and STAYS IN THE POT for the members who chased it, and their outstanding contributions are closed rather than left due against somebody who is no longer a member. AND THE PART TO EXPLAIN TO CLIENTS: a share can outrun the group\u2019s CASH \u2014 the pot may be R20 000 in an eighteen-month cattle pool and R600 in the wallet. Nothing is redeemed early, because that would push everybody else\u2019s savings out of a pool to pay one person. The leaver is paid what the group holds now, leaves immediately, and the rest is recorded as owed to them and paid AUTOMATICALLY as investments mature \u2014 ahead of any further earnings reaching current members. It does not need chasing and it does not grow while it waits, because their share was fixed on the day they left. A SHARE IS NOT A FIELD: it is the sum of a ledger, so there is deliberately nothing in the console to edit. If one looks wrong the cause is in the contributions or in what the group was credited. Existing stokvels need server/scripts/backfill-stokvel-shares.cjs run once \u2014 it previews before it writes and NAMES any group whose books will not balance rather than forcing them.',
          where: 'Client app \u2192 Sub-accounts \u2192 open the stokvel \u2192 Shares, with your own share on the header beside the group wallet. \u201cAsk to leave this stokvel\u201d is at the bottom of that section; the request then appears under Signatory approvals labelled Exit, and any member can settle it once it carries. Staff view: Admin console \u2192 Stokvels \u2192 open one \u2192 Shares (read-only, with anything still owed to former members), and the mandate card above it for how the pot divides.' },

        { id: 'ANN-2026-STOKVEL-SELF-INVITES', area: 'both', icon: 'fa-user-plus',
          title: 'A stokvel builds its own roster \u2014 stop typing members into the console',
          body: 'Onboarding was a staff typing job, and it was the reason this product could not be sold. A member was added by somebody in the console pasting an INVESTOR ID into a prompt, and the only thing that ever moved them from \u201cinvited\u201d to \u201cactive\u201d was a staff dropdown \u2014 so a fifteen-member stokvel needed fifteen people already registered and fifteen manual rows, and the chairperson could add nobody. Now the COMMITTEE invites, by name and email or cell number: the chairperson, the secretary or the treasurer, from the stokvel screen in the app. Not an ordinary member \u2014 a stokvel wallet holds everybody\u2019s savings and \u201cany member can add anyone\u201d is not a door a savings club wants open. THE ONE RULE TO KNOW, AND TO REPEAT TO CLIENTS: AN INVITATION CAN NEVER MAKE A SIGNATORY. It always creates an ordinary member, with no office. If it could do otherwise the mandate would be theatre \u2014 invite two friends, sign them up, approve your own withdrawal \u2014 and somebody who was a signatory, left, and is invited back does NOT get their signing power returned. Signing power is a change to the mandate, made by us against the group\u2019s constitution. THERE IS DELIBERATELY NO JOIN LINK IN THE INVITATION. A link is a capability: forwarded once, it would let a stranger see a group\u2019s balances and roster. The invitation is ADDRESSED to the email or cell number instead, and the invitee claims it by signing in \u2014 or signing up \u2014 with that same contact, at which point it is waiting on their Sub-accounts screen. That works identically for somebody who already banks with us and somebody who has never heard of us, and it is also the one thing to know when a client says they never got it: AN INVITATION SENT TO AN ADDRESS THEY DID NOT SIGN UP WITH IS INVISIBLE TO THEM. The committee can see every pending invitation and send another to the right contact, and the console shows the same list with \u201chas an account\u201d beside each one, which is the diagnosis. Invitations go out by email, by SMS and, where the contact already belongs to an account, by push. They expire after 21 days, can be withdrawn, can only be accepted once, and accepting is the invitee\u2019s own act \u2014 staff cannot accept for somebody, because joining a group that can then see your contributions is not something to have done to you. Caps: 50 members and 25 invitations outstanding, which are bounds on abuse rather than product rules \u2014 talk to us about a bigger group.',
          where: 'Client app \u2192 Sub-accounts \u2192 open the stokvel \u2192 Invitations \u2192 \u201cInvite someone\u201d (committee only). The invitee sees a purple Invitation card at the top of their own Sub-accounts screen with Accept and Decline. Staff view: Admin console \u2192 Stokvels \u2192 open one \u2192 Invitations, which shows who was asked, whether they had an account when invited, and whether it is still waiting.' },

        { id: 'ANN-2026-STOKVEL-NOTIFICATIONS', area: 'both', icon: 'fa-bell',
          title: 'Stokvel signatories are now TOLD when money is waiting on them',
          body: 'The mandate was built over four releases and then sat idle, because nothing told anybody it was waiting. A signatory found out that R10\u00a0000 needed their approval by happening to open the app, so a treasurer raised a request and then phoned three people to ask them to go and tap approve \u2014 a worse system than the bank form it replaced. Five moments now reach people, by push AND email, and no others. ASKED: a request is raised, and every OTHER signatory is told who asked, for how much, and where it is going. PROGRESS: somebody approved but it has not carried, and only the person waiting on it hears the tally \u2014 telling three signatories that a signatory voted is telling them what they are in the middle of doing. CARRIED and REFUSED: the answer is final, so the whole mandate hears, because a dead or carried request that still reads as pending leaves people waiting to vote on nothing. And SPENT: the authority was used, and everybody who granted it is told WHERE THE MONEY WENT \u2014 the message that is easiest to leave out and the one that matters most, because an approval is a promise about money and this is the only chance anybody has to notice an authority used in a way they did not expect while it is still recent. THE DESTINATION IS IN EVERY MESSAGE, including the one line that shows on a lock screen: \u201cR10\u00a0000 needs your approval\u201d tells a signatory nothing they can check, and the destination is the half of a request the mandate exists to pin down. For an investment the message also states what leaves the wallet once the 1% is added, which is the one figure that differs from the one being approved. ALSO, AND SEPARATELY: push needs a permission the member may never have granted and email needs an address that can bounce, so the count of what is waiting is on the stokvel CARD in the app, which cannot fail silently \u2014 including on the chairperson\u2019s card, which is drawn differently from everybody else\u2019s and would otherwise have been the one person not told. Nothing here can break the money: every send happens after the money has committed, none is waited on, and with the mail provider and the push service both failing a withdrawal still goes through and a vote is still recorded.',
          where: 'Nothing to switch on. Members see the pill on the stokvel card in Sub-accounts (\u201c2 waiting on you\u201d, or what they owe) and get a push and an email as the five moments happen. Staff view: Admin console \u2192 Stokvels \u2192 open one \u2192 Activity shows what is still awaiting approval.' },

        { id: 'ANN-2026-STOKVEL-INVEST-MANDATE', area: 'both', icon: 'fa-seedling',
          title: 'A stokvel investment now needs the signatories too — not just a withdrawal',
          body: 'The mandate guarded the wrong half of the door. A stokvel withdrawal to a bank account needed the signatories; INVESTING the same money into a pool needed nobody — one member could put the whole group wallet into an eighteen-month cattle pool on their own, and the money is just as gone, only now it is locked in for the term. Both are the group’s money leaving the group wallet, so both now clear the same mandate. A member raises a request saying HOW MUCH and INTO WHICH POOL, the signatories approve it to the stokvel’s own quorum, and only then can anybody place it. The pool is part of what is approved, not a detail chosen afterwards: an authority approved for one pool is refused for another, an authority for R10 000 will not fund R12 000, and a withdrawal authority cannot be spent on an investment or the reverse. Each authority is good for ONE investment and is marked used, so an approval is not a standing instruction. STAFF ARE NOT EXEMPT — the gate sits in the route every console and every screen writes through, so there is no admin button that bypasses it, deliberately: a staff override would hand back the single point of failure the mandate removes. The amount the signatories approve is what REACHES THE POOL; the 1% platform fee is charged on top, so a little more than the approved figure leaves the wallet, and the request form says so. Two things found while building this: the member-facing stokvel API read the wrong field out of the sign-in token, so EVERY endpoint answered “no stokvels” to every real client — the screens from the last release were unusable in production and are now working; and the withdrawal and investment gates were rewritten onto one shared matcher, so there is one definition of “is this authorised” rather than two that drift. REINVESTMENT AT MATURITY IS NOT GATED — that money never returns to the wallet and the instruction was set when the original investment was approved.',
          where: 'Client app → Sub-accounts → open the stokvel → Signatory approvals → “Request an investment”. Signatories approve it on the same panel. Once approved, any member places it the normal way: Marketplace → the pool → Invest, from the stokvel. Staff view: Admin console → Stokvels → open one → Activity, where pending requests now show whether each is a withdrawal or an investment and which pool.' },

        { id: 'ANN-2026-CLIENT-DOCS', area: 'admin', icon: 'fa-folder-open',
          title: 'Every document a client uploaded, in one place',
          body: 'FICA documents and files attached to support tickets now appear together on the client record, newest first, with the status of each and who reviewed it. Before this, a deposit slip could only be found by remembering which ticket it was attached to.',
          where: 'Clients \u2192 open any client \u2192 the Overview tab, under Bank Account.' },

        { id: 'ANN-2026-INSIGHTS', area: 'admin', icon: 'fa-newspaper',
          title: 'Insights articles are written from the console',
          body: 'The public Insights page is edited here \u2014 write an article, add a header image, publish or unpublish it. Articles are shareable to WhatsApp and carry their own preview card.',
          where: 'The Insights item in the left-hand menu.' },

        { id: 'ANN-2026-REFERRAL-SHARE', area: 'portal', icon: 'fa-share-nodes',
          title: 'Referral sharing sends the whole invite',
          body: 'The WhatsApp button and Copy both hand over the full message now \u2014 the sentence, the client\u2019s code and their link \u2014 and WhatsApp draws the invite card from the link. Before this, sharing sent a picture with no text and copying sent a bare URL.',
          where: 'Client portal \u2192 Refer & Earn. Referral links now open the signup form rather than the landing page.' },

        { id: 'ANN-2026-APP-BANNER', area: 'portal', icon: 'fa-mobile-screen',
          title: 'The app prompt returns at every sign-in',
          body: 'The \u201cget the app\u201d banner reappears each time a client logs in, and stops for good once they have actually installed it \u2014 rather than going quiet for four months after one tap.',
          where: 'Client portal and the sign-in page, on a phone. Nothing to configure.' },

        { id: 'ANN-2026-ACTION-CENTRE', area: 'portal', icon: 'fa-list-check',
          title: 'One checklist on the client overview, not two',
          body: 'The Getting Started panel is gone. It listed the same steps as the Action Centre in different words, with its own completion rules, so a client was asked to add funds three times on one screen and the two panels could disagree about whether FICA was done. The Action Centre also no longer repeats its next step underneath itself \u2014 the outstanding one is marked Next up in the list. And "Add funds to your wallet" now stays completed once a client has funded: it was measured on the balance right now, so anyone who invested their whole wallet went back to incomplete permanently.',
          where: 'Client portal \u2192 Portfolio Overview, under the welcome banner. It hides itself once all five steps are done.' },

        { id: 'ANN-2026-EIF-FEEDBACK', area: 'both', icon: 'fa-mosque',
          title: 'Ethical & Interest-Free is blue, and quotes the pool\u2019s minimum',
          body: 'Two changes from the review. The section is now the CI blue (#0096ff) instead of the lime \u2014 the lime was hard to keep consistent across the site and had to be darkened by hand wherever it carried text. And the minimum on a product card is now the cheapest OPEN pool\u2019s minimum, not the figure on the product record: the two are set in different places and had drifted, so the page offered a Murabaha at R500 while the open pool would not take under R1 000. Where no pool is open the product figure is shown, marked indicative.',
          where: 'Client portal \u2192 Invest \u2192 the Ethical & Interest-Free tab, and the same section on the public site. Pool minimums are set per pool under Pools in this console.' },

        { id: 'ANN-2026-EIF-PAYOUT-ONLY', area: 'both', icon: 'fa-scale-balanced',
          title: 'Ethical & Interest-Free pays out at maturity \u2014 and nothing else',
          body: 'EIF holdings can no longer be reinvested, switched or split at maturity. Each EIF pool is its own concluded contract \u2014 a murabaha sale, an ijara lease, a mudarabah venture \u2014 so rolling one over would enter the client into a NEW contract they never agreed to, which is the one thing an interest-free client is here to avoid. The maturity screen now offers Payout All alone, says why, and pays out in full whether or not an instruction is set. The maturity engine, the pre-flight and the instruction report all apply the same rule, so an EIF holding still carrying \u2018reinvest\u2019 from before is paid out, not rolled. Staff cannot set another instruction on one either. Applies to every eif_ product, including any added later.',
          where: 'Client portal \u2192 My Investments and the Maturity screen. In this console: Investments \u2192 open an EIF investment \u2192 the "Set instruction on behalf of client" panel, where the dropdown is now fixed to Pay out all.' },

        { id: 'ANN-2026-STAT-TILE-OVERFLOW', area: 'portal', icon: 'fa-money-bill-wave',
          title: 'Amounts no longer run off the investment cards',
          body: 'The three stat tiles on a My Investments card were fixed at a third of the card each. A rand figure has no place to break inside it, so anything from about R100 000 up ran straight out past the tile edge and was cut off \u2014 exactly the number a client most wants to read. The tiles now fit themselves to the card, taking two columns where three will not hold the figure.',
          where: 'Client portal \u2192 My Investments, on the web and in the app.' },

        { id: 'ANN-2026-AGREEMENT-SIGNABLE', area: 'portal', icon: 'fa-file-signature',
          title: 'The investment agreement can actually be signed',
          body: '"Sign & continue" did nothing. The button unlocks once the client has read to the end of the agreement, ticked every box, typed their name and drawn a signature \u2014 but the reading could never be satisfied: the document went into a frame fixed at 1 200px inside a 280px window, the agreement runs to about 4 000px, and because a frame scrolls its own content the outer window never saw the scroll. The frame now holds the whole document and reports for itself. A blocked button also lists what is still outstanding, and a disabled button across the platform now looks disabled instead of identical to a live one.',
          where: 'Client portal \u2192 Invest \u2192 choose a pool and confirm. The agreement screen is the step before the money leaves the wallet, and only appears where INVESTMENT_AGREEMENTS_ENABLED is on.' },

        { id: 'ANN-2026-AGREEMENT-FEE-WORDING', area: 'both', icon: 'fa-scale-unbalanced',
          title: 'The agreement no longer contradicts itself about the platform fee',
          body: 'The fee is 1% charged ON TOP of the investment: enter R500 and R500 reaches the pool, R5,00 is the fee, R505,00 leaves the wallet. The agreement said so in its fee table and its Fees clause \u2014 and then asked the client to tick "the 1% platform fee is taken from the amount I am investing, not added to it", which is the opposite. The tick box and two clauses are corrected, and the templates move to new versions (standard v2, the three EIF structures v3) so anything already signed stays explicable in the words it was signed under. Worth checking whether any client signed under the old wording.',
          where: 'Client portal \u2192 the agreement screen, and every agreement PDF from Clients \u2192 open a client \u2192 Documents.' },

        { id: 'ANN-2026-AUTO-ORDER-OFFER', area: 'portal', icon: 'fa-rotate',
          title: 'Clients are offered a monthly top-up after paying by card',
          body: 'Automatic wallet top-ups and recurring investments both already existed \u2014 a saved card charged on a chosen day, and the wallet invested into a chosen product the next hour \u2014 and the cron reported "0 investor(s) scheduled for today", because both live two levels down inside the wallet tab and nobody found them. When a client finishes a card top-up they are now asked, once, whether to repeat it every month, and then which product to invest it into. The amount suggested is the one the top-up actually covers: the 1% platform fee is charged on top, so a R1 000 top-up buys R990,10 of product, and where that is under the pool minimum the offer says so and can raise the top-up in one tap. Days 1\u201328 only, so the date exists in every month. It is not offered if auto top-up is already on, if no card was saved, on a sub-account top-up, to someone mid-purchase, or within 60 days of a client saying "Not now" \u2014 that refusal is stored against the client, not the browser.',
          where: 'Client portal \u2192 Wallet \u2192 Add Funds \u2192 pay by card. Existing settings stay where they were, under Wallet \u2192 Auto Top-Up and Wallet \u2192 Recurring; this console shows them on the client record.' },

        { id: 'ANN-2026-EIF-GREEN', area: 'both', icon: 'fa-palette',
          title: 'Ethical & Interest-Free is dark green',
          body: 'The section is now #078e07 instead of the blue it wore for a week. Green is the colour the Islamic tradition the offering serves reads as its own, which is the reason for the change \u2014 not a design preference. The blue remains the platform\u2019s elsewhere: the Learning Hub, the XP bars, the statement tiles, the gift card and the short-term product all keep it, exactly as the lime stayed on solar and GridFarmer when EIF stopped using that. Product badges move from blue to green with it.',
          where: 'Public site \u2192 the Ethical & Interest-Free section, and Client portal \u2192 Invest \u2192 the Ethical & Interest-Free tab. Per-product colours are on the product record under Products in this console.' },

        { id: 'ANN-2026-INVEST-MINIMUM-CHIPS', area: 'portal', icon: 'fa-coins',
          title: 'The invest screen stops offering amounts the pool will refuse',
          body: 'The quick-pick buttons were filtered on whether the wallet could afford them and nothing else, so a pool with a R100 000 minimum offered R5 000, R10 000 and R25 000 beside it. Tapping one filled the amount with a figure the pool refuses, blanked the fee breakdown to dashes, and left Confirm live \u2014 the client\u2019s next move was a server error. Rungs below the minimum are gone. The minimum itself is always shown even when the wallet cannot cover it, since that is the figure the client needs to know. And typing an amount below the minimum now says so, names what the pool takes, offers a one-tap correction, and disables Confirm.',
          where: 'Client portal \u2192 Invest \u2192 open any pool. Pool minimums are set per pool under Pools in this console.' },

        { id: 'ANN-2026-AGREEMENT-POPPINS', area: 'both', icon: 'fa-font',
          title: 'The investment agreement is set in Poppins',
          body: 'The agreement was set in Georgia, which belonged to nothing else on the platform. It now uses Poppins throughout, including the reference line that was monospace \u2014 that keeps its alignment through tabular figures instead. The font is linked rather than embedded, because each agreement is stored whole and served back byte for byte; a copy saved to disk and opened offline falls back to the system sans-serif. Agreements signed before today keep the document exactly as it was signed.',
          where: 'Client portal \u2192 the agreement screen shown before an investment is funded, and every agreement PDF under Clients \u2192 open a client \u2192 Documents. The agreement step only appears where INVESTMENT_AGREEMENTS_ENABLED is on \u2014 and when it is, it applies to every product, not only EIF.' },

        { id: 'ANN-2026-DOCS-OPEN', area: 'both', icon: 'fa-file-arrow-up',
          title: 'Factsheets and documents open again',
          body: 'They were doing nothing, or opening blank, depending on the screen \u2014 and both failures were silent. Factsheets, FICA documents and agreements are stored as base64 data: URLs. Chrome has refused to navigate to a data: URL since 2017, so the factsheet manager\u2019s open link did nothing at all; and the platform\u2019s security policy refused to frame one, so the document viewer\u2019s preview came up blank. The portal\u2019s FICA \u201cView\u201d button had a third version of the same fault. Everything now goes through one opener that converts the stored file into something the browser will open, and the security policy admits those previews. It still refuses data: frames, which are a way to smuggle scripts in, and the opener now serves anything that is not a PDF, image or plain text as a download instead of rendering it.',
          where: 'Admin \u2192 Pools \u2192 the factsheet button on any pool; Admin \u2192 Clients \u2192 open a client \u2192 Documents; Client portal \u2192 Invest \u2192 open a product \u2192 Factsheets & documents, and Profile \u2192 FICA.' },

        { id: 'ANN-2026-EIF-MOSAIC', area: 'both', icon: 'fa-shapes',
          title: 'A mosaic on the Ethical & Interest-Free section',
          body: 'Square-Kufic strapwork \u2014 interlocking bands and a square turned on its point \u2014 dissolving out of the top-left corner of the section, on the public site and on the portal\u2019s Ethical & Interest-Free tab. It sits behind the corner and fades out well before it reaches any text. It is drawn as vector rather than placed as a picture, about a kilobyte in total, and it takes its colour from the section\u2019s accent, so if that green ever changes the mosaic changes with it.',
          where: 'Public site \u2192 the Ethical & Interest-Free section. Client portal \u2192 Invest \u2192 the Ethical & Interest-Free tab, at the top of the banner.' },

        { id: 'ANN-2026-INSIGHTS-POPPINS', area: 'both', icon: 'fa-font',
          title: 'Insights is set in Poppins, like everything else',
          body: 'The Insights list and the article pages were loading two typefaces, and neither was the platform\u2019s \u2014 Manrope for the interface and Source Serif 4 for the headlines and the article body \u2014 so Insights read as a different product from every other page a client sees. Both are gone. The pages are Poppins throughout, with the headline tracking and the article leading re-set for it: a geometric sans has a much larger x-height than a serif, so the same size reads bigger and tighter and needs more space between the lines.',
          where: 'The public Insights page and any article opened from it, including a shared link. Articles are written under Insights in this console.' },

        { id: 'ANN-2026-CATTLE-BATCH-SALE', area: 'admin', icon: 'fa-cow',
          title: 'Sell a load of cattle in one action instead of one animal at a time',
          body: 'Closing out a batch meant opening each animal and marking it sold \u2014 113 animals, 113 dialogs. The animal list now has a tick box on every live row and a select-all in the header, and once anything is ticked a bar appears with \u201cMark sold\u2026\u201d. That asks for the sale date and the total the load fetched, once, and divides the total across the animals ticked. The division is done in cents with the remainder handed out a cent at a time, so the figures add back to exactly what was typed \u2014 R1 000 000 over 113 head is 85 at R8 849,56 and 28 at R8 849,55, not 113 roundings that miss by 28 cents. The dialog shows that split before it is confirmed. The whole sale is one transaction and the animals share one SALE-<date>-<ref> reference, so the load can be recognised afterwards as the one sale it was. Animals already sold, or belonging to another batch, are left alone and the result says how many actually moved.',
          where: 'Fund Ops \u2192 Cattle \u2192 Cycles \u2192 open a batch \u2192 the Animals list. Tick the rows, or the header box for all of them, then Mark sold\u2026' },

        { id: 'ANN-2026-TOUR-ACCURACY', area: 'portal', icon: 'fa-map',
          title: 'The guided tour points at the right things again',
          body: 'The welcome tour highlights a part of the screen for each step, and when its selector stopped matching it drew no highlight at all rather than complaining \u2014 so three steps had been describing menu items while spotlighting nothing since those items were folded into the sidebar\u2019s \u201cMore\u201d group, and on a phone six of them were. The tour now opens the More group, and on a phone opens the sidebar, so each step highlights the thing it is talking about; where a menu item exists in both the sidebar and the bottom bar it highlights the one on screen. The wording was re-set against the menu too: \u201cBrowse Investment Pools\u201d is now \u201cInvest\u201d, \u201cMaturity Instructions\u201d is \u201cWhen Investment Ends\u201d, and the maturity step no longer offers to transfer to a bank account, which was never one of the options \u2014 a payout lands in the wallet and is withdrawn from there. A step for My Investments has been added, and the Wallet step now says that an EFT goes to an account in the name Smartvest Financial Services, so the name on the bank statement is not a surprise.',
          where: 'Client portal \u2192 the tour that runs on first sign-in, or the tour button in the top bar at any time.' },

        { id: 'ANN-2026-INVEST-SUCCESS-AMOUNT', area: 'portal', icon: 'fa-receipt',
          title: 'The invest confirmation no longer counts the fee as capital',
          body: 'The message shown after a successful investment read \u201cSuccessfully invested R505\u201d for an R500 investment \u2014 it was reporting what left the wallet, which is the amount plus the 1% platform fee charged on top of it. R500 is what reached the pool and R500 is what earns a return, so the one message the client actually reads was overstating their investment by the fee. It now names all three figures: the amount invested, the fee, and the total that left the wallet.',
          where: 'Client portal \u2192 Invest \u2192 confirm an investment. The same message on the mobile app already showed the right figure and now shows the fee alongside it.' },

        { id: 'ANN-2026-AGREEMENT-PARTIES', area: 'both', icon: 'fa-file-signature',
          title: 'Investment agreements name the provider and the fund manager correctly',
          body: 'Every agreement described the provider as \u201cSmartVest Financial Services (Pty) Ltd t/a SV Capital\u201d. That is not the relationship: SV Capital is its own company managing the fund under SmartVest\u2019s licence, not a trading name SmartVest operates under. The parties table now names SmartVest Financial Services (Pty) Ltd as the provider carrying FSP 52449, with a new <b>Fund manager: SV Capital</b> row beside it; the general terms, the risk clause and the page footer say the same. This applies to all four templates \u2014 the standard agreement and the three Ethical & Interest-Free ones. Template versions moved with the wording (standard to v3, the EIF three to v4), so an agreement already signed still renders in the exact words it was signed under.',
          where: 'Client portal \u2192 the agreement shown before an investment is funded, and every agreement under Clients \u2192 open a client \u2192 Documents. The agreement step only appears where INVESTMENT_AGREEMENTS_ENABLED is on.' },

        { id: 'ANN-2026-INSIGHTS-CLAIMS', area: 'both', icon: 'fa-file-pen',
          title: 'Two claims corrected in the Insights articles',
          body: 'The solar article opened \u201cPower purchase agreements are what make solar returns predictable.\u201d A PPA fixes the price, not the return \u2014 it leaves the offtaker\u2019s ability to pay entirely open, which is what the rest of that article spends four paragraphs explaining and what its own closing line says outright. It now reads \u201c\u2026what make solar cashflows more predictable.\u201d That line is also the page\u2019s meta description, so it was the sentence a search result and a shared link led with. The logistics article said the delivery-bike structure \u201cqualifies as an Ijara\u201d, which asserts a ruling; the platform holds no Sharia certificate and says so in its own FAQ, so it now reads \u201cis offered as an Ijara within the platform\u2019s interest-free range\u201d. A paragraph was added to that article saying what has to happen for the rent to reach an investor: the income comes from the productive use of the asset, so if the fleet is deployed investors share the rental income, and if it is not the income can be affected.',
          where: 'The public Insights page and both articles \u2014 \u201cA PPA is a contract, not a guarantee\u201d and \u201cRent is not interest, and the difference is the risk\u201d. Article text is edited under Insights in this console; the wording is applied to the stored articles and will not overwrite an edit made there.' },

        { id: 'ANN-2026-EIF-STAFF-COURSES', area: 'admin', icon: 'fa-graduation-cap',
          title: 'Three required courses on Murabaha, Ijara and Mudarabah',
          body: 'The Ethical & Interest-Free range is the one place on the platform where a confident, helpful, wrong sentence from a staff member is a compliance problem rather than a service one \u2014 \u201cit\u2019s Sharia certified\u201d (it is not, and the platform\u2019s own FAQ says so), or \u201cyou\u2019ll get 14,5%\u201d on a Mudarabah (a projection off a venture\u2019s own numbers, never a promise). Each structure now has its own course: four modules, the real product figures, the acknowledgements the client ticks, the objections you will actually get, and what you may and may not say. Murabaha is 220 XP, Ijara 230 XP and Mudarabah 250 XP, and all three are marked Required. Each ends with a quiz \u2014 37 questions across the three, pass mark 70% \u2014 that puts the certification claim in front of you as a wrong answer, because that is the sentence most likely to be quoted back at us.',
          where: 'Team portal \u2192 My Learning \u2192 Required Training. Course text and quiz questions are editable under the training section of this console without a deploy.' },

        { id: 'ANN-2026-AUTO-TOPUP-SWITCH', area: 'portal', icon: 'fa-toggle-on',
          title: 'The auto top-up switch now says whether it is on or off',
          body: 'Enable Auto Top-Up was a grey capsule that changed colour and nothing else \u2014 no knob, nothing that moved, and no word for the state \u2014 so a client could not tell whether their card was about to be charged every month. It is now a proper switch: the knob slides, the track changes colour, and the word beside it reads Off or On, so the state is said three ways rather than by hue alone. On the app it was also broken outright: a tap ran the control\u2019s own handler and then the surrounding label undid it, so the switch turned orange and stayed off \u2014 a client could set up what they believed was a monthly debit order, press Save, and store it disabled. The state now comes from the checkbox itself and from nowhere else, which is also why the two different oranges it used to show (one on opening, another on toggling) are gone. It takes keyboard focus, shows a focus ring, announces itself as a switch to a screen reader, and drops the animation for anyone who has asked for reduced motion.',
          where: 'Client portal and app \u2192 Wallet \u2192 Auto Top-Up, and the offer shown after a successful card top-up.' },

        { id: 'ANN-2026-COURSE-QUIZ-READ', area: 'admin', icon: 'fa-list-check',
          title: 'Course quizzes open instead of saying they could not be generated',
          body: 'Reaching the quiz at the end of any module showed \u201cQuiz Unavailable \u2014 could not generate quiz questions\u201d, on modules whose questions were sitting in the database the whole time. The quiz column is JSONB, so the database driver hands it back already parsed, and the course reader parsed it a second time \u2014 which fails, was caught, and left an empty list. An empty quiz means \u201cthis module has none, generate one\u201d, so every module went to the AI generator instead of showing what it had. It affected all 12 courses on the platform, 117 questions in total, and had done since they were seeded; it went unnoticed because a quiz the AI generated in the same sitting was cached in the other format and did open. Every stored quiz now opens, and a module that genuinely has no questions still generates one.',
          where: 'Team portal \u2192 My Learning \u2192 open any course \u2192 finish a module and press through to its quiz.' },

        { id: 'ANN-2026-POOL-CYCLE-TIMEZONE', area: 'admin', icon: 'fa-clock',
          title: 'Pools now deploy on their investment start date, not the day after',
          body: 'A cattle or short-term pool is supposed to stop raising and go active at 00:01 on its investment start date, opening its successor in the same breath. It had been happening a day late, every time. The job is scheduled in South African time and fires at 00:01 SAST \u2014 which is 22:01 UTC the day before \u2014 but the queries asked the database for \u201ctoday\u201d, and the database keeps time in UTC, so at the moment the job ran its idea of today was still yesterday. A pool due to deploy on the 1st was invisible to the run at 00:01 on the 1st, and only went active at 23:00 that night when a second job calls the same code and the two clocks finally agree. The job now works out the date on the same South African clock its schedule is pinned to, and the schedule and the queries read it from one place so they cannot drift apart again. The maturity pre-flight, which exists to predict exactly what this job will do, now shares that date too.',
          where: 'Admin \u2192 Pools. A pool\u2019s card shows \u201cInv. Starts\u201d; that is the morning it now deploys. The pre-flight report under Maturity lists the pools due to cycle tonight.' },

        { id: 'ANN-2026-MATURED-INTO-WALLETS', area: 'admin', icon: 'fa-wallet',
          title: 'A report for maturities that were paid to a wallet instead of being reinvested',
          body: 'The maturity engine picks the pool to roll into by product type and nothing else, so an investment carrying a type no pool uses matches nothing and the money is paid to the client\u2019s wallet instead. On 30 September that happened to 57 maturities out of Short Term Investment \u2014 April 2026, R1,206,101.84 in all, every one of them a migrated record carrying the type \u201cother\u201d. Nothing on any screen said so. The new panel finds them and leads with the figure a maturity report cannot give you \u2014 whether the wallet still holds the money \u2014 because a client who has spent or withdrawn it since cannot be put back without going into the red. It separates the ones whose instruction was a full reinvest from the ones who asked for a payout or a product switch, since rolling those in would overrule the client rather than correct a mistake, and it names the pool each product type would roll into today. Read-only, and it exports to CSV.',
          where: 'Admin console \u2192 the same screen as Maturity Pre-flight \u2192 the \u201cMatured Into Wallets\u201d panel \u2192 Run Audit.' },

        { id: 'ANN-2026-WALLET-FALLBACK-FIX', area: 'admin', icon: 'fa-rotate-left',
          title: 'Putting a wallet-paid maturity back into a pool, from the console',
          body: 'The Matured Into Wallets report now has a correction beneath it. It debits each wallet and creates the investment the client should have had \u2014 fee-free, one client at a time, and it will not take a wallet negative. It is two steps and neither is a single click: Preview asks the server what it would do and lists every client, the amount and the balance each would be left with, and the button beneath only works once you have typed a phrase naming the number of clients and the destination pool. A mis-click cannot produce that phrase and neither can a stale tab, because if the plan has moved the phrase you were given no longer matches. The request carries settings, never a list of people and amounts \u2014 the server works out what to move. Clients who asked to switch into a different product are left out unless you say otherwise, since their money belongs in that product\u2019s pool. Running it twice does not reinvest twice, and every run is written to the audit trail with who did it.',
          where: 'Admin console \u2192 the Maturity Pre-flight screen \u2192 Matured Into Wallets \u2192 Run Audit, then \u201cPut this money back\u201d underneath.' },

        { id: 'ANN-2026-POOL-HANDOVER', area: 'admin', icon: 'fa-right-left',
          title: 'The pre-flight warns when a pool would hand over to the wrong round',
          body: 'A succession depends on one date. At 23:00 on the day a pool matures, whatever reinvests has to land in the pool that is still open and closing at midnight; at 00:01 the next morning that pool goes active and a new one opens for the product. What holds the two apart is the investment start date, which the console fills in as the day after the pool closes \u2014 so at 23:00 the pool has not reached it, is not deployed yet, and is there to take the money. Set it to the close date instead and the pool deploys in the same 23:00 run: the maturities then find its successor, which is open and raising, so nothing errors and nothing is lost \u2014 the client\u2019s money simply raises for another full cycle before being deployed, a month later than it should have gone to work, and nothing on any screen says so afterwards. The pre-flight now names any cattle or short-term pool whose investment start date is on or before its close date, and says what to change it to. It reports it even on a night when nothing matures, because that is when there is still time to fix it.',
          where: 'Admin console \u2192 Maturity Pre-flight \u2192 Run Pre-flight. The date itself is on the pool, under Pools \u2192 edit \u2192 Investment Start Date.' },

        { id: 'ANN-2026-STAFF-POLICIES', area: 'admin', icon: 'fa-file-shield',
          title: 'Company policies now live in the staff portal',
          body: 'Directors publish a policy; everyone on staff can open it. The list is grouped by area \u2014 People & HR, Compliance, Finance, Operations, IT & Security, Health & Safety \u2014 and each one shows its version, when it took effect, who published it and which policy it replaced. Publishing a replacement withdraws the one it replaces at the same moment, so there is never a day with two live versions, and the old one is kept rather than deleted because \u201cwhat did the policy say in March\u201d is a question somebody eventually asks. Only PDFs and images are accepted, and the type is read from the file itself rather than from what the uploader calls it. A policy opens through the portal with your own sign-in, so it is never a public link that can be forwarded out of the building, and investors cannot see this section at all.',
          where: 'Team portal \u2192 Policies, under Learn in the sidebar. Directors and admins see a \u201cPublish a policy\u201d button there; everyone else sees the shelf.' },

        { id: 'ANN-2026-POLICY-ACKS', area: 'admin', icon: 'fa-user-check',
          title: 'Policies now ask you to confirm you have read them',
          body: 'A policy nobody can show was read is a document, not a policy. Each one may now ask for an acknowledgement, and the shelf opens with a line telling you how many you still owe. The button beside a policy you have not signed stays locked until you have actually opened the file \u2014 a one-click confirmation next to a document nobody opened records the click and nothing else. Pressing it twice is pressing it once, and the first date is the one kept, so a later press cannot quietly move a date somebody is relying on. Because a policy is replaced rather than edited, an acknowledgement belongs to the version: signing v1 leaves v2 outstanding, which is the only reading of \u201chas read the policy\u201d worth recording. Directors and admins get the other half \u2014 a count on every policy that opens a list of who has read it and, above it, who has not, drawn from everyone currently employed rather than left to be worked out from a list of names.',
          where: 'Team portal \u2192 Policies, under Learn in the sidebar \u2014 the button on each policy card. Directors: the people icon on a card shows who has not read it. The \u201cStaff must confirm they have read it\u201d tick is on the Publish a policy form.' },

        { id: 'ANN-2026-POLICY-DIRECTOR-ONLY', area: 'admin', icon: 'fa-building-columns',
          title: 'Publishing a policy has moved to the Director Panel \u2014 and is directors only',
          body: 'Publishing a policy, withdrawing one, and seeing who has not acknowledged one were available to admins in the staff portal. All three are now directors only, and all three now live in the Director Panel instead. The staff portal keeps what staff need \u2014 the shelf, the document, and your own acknowledgement \u2014 and nothing else; an admin still reads policies and signs for them like everybody else, because an admin is staff. The server enforces it, so this is not a hidden button: the publish, withdraw and \u201cwho has read it\u201d calls refuse anyone without the director role. The new screen adds what the old one could not show: live policies, how many ask for a signature and how many signatures are still outstanding across all of them, a per-policy count of signed against active headcount, and an export of both halves with the outstanding names first.',
          where: 'Director Panel \u2192 Policies, under Platform in the sidebar. \u201cPublish a policy\u201d is the button top right; the people icon on a row opens who has read it. Staff still read them at Team portal \u2192 Policies, under Learn.' },

        { id: 'ANN-2026-DIRECTOR-REPORT', area: 'admin', icon: 'fa-chart-column',
          title: 'The monthly director report is now a screen, and downloads as a PDF',
          body: 'It was an email with five figures and a list of pools. It is now a board pack in the Director Panel, for any month you pick, and the email carries the headlines and a link to it. AUM leads: the closing figure, the move on last month, and a bridge from opening to closing \u2014 new capital in, maturities reinvested, capital rolled out, capital returned \u2014 that states whether it reconciles rather than quietly plugging its own gap. Returns paid out sit beside that bridge and never inside it, because a return is earned on the principal rather than added to it and subtracting it would make the bridge wrong by exactly that amount. Then six months of AUM, the split by product, the five largest pools WITH the date each matures, and the investor picture: active investors (meaning money in a pool, not a row marked active), growth on the month, average holding and average ticket, what share of the book the ten largest investors hold, withdrawals and how many people made them, KYC and FICA side by side because they disagree, and province and age. Returns show what proportion of maturing money was rolled over against taken as cash, and the realised return per product over six months. Last, the assets themselves: head of cattle under management, what was sold in the month and at what price, our realised price per head cycle by cycle, solar capacity and generation, and the short-term deals funded, repaid and overdue. Directors only \u2014 it names the ten largest investors and what each of them holds.',
          where: 'Director Panel \u2192 Monthly Report, under Platform in the sidebar. Pick the month top left; \u201cDownload PDF\u201d is top right. The monthly email now links straight to it.' },

        { id: 'ANN-2026-BEEF-MARKET-PRICE', area: 'admin', icon: 'fa-tag',
          title: 'The beef market price now sits beside what we actually got for cattle',
          body: 'The report already showed our realised selling price per head, cycle by cycle \u2014 a true figure, but a lagging one from sales already done. Beside it now sits the published weekly market price: Class A, Class C and weaner, where the market opened and closed the month, and what a finished animal would fetch at that price. That projection is the target sale weight times the dressing percentage times the carcass price, and the report shows all three numbers rather than just the answer, because an estimate that hides its inputs reads as a measurement. Class A and Class C are carcass prices and a weaner is quoted live; the basis is set from the category, not chosen on the form, since multiplying a live weight by a carcass price overstates the animal by about 43%. The dressing percentage is a stored assumption the fund manager can correct without a deploy. Prices are captured by hand from the RPO weekly report \u2014 enter the rand per KILOGRAM, not per head, and the form refuses a number too large to be one. Each row keeps who captured it and when, and a price more than a week old says on the report how old it is.',
          where: 'Director Panel \u2192 Monthly Report \u2192 the \u201cBeef market price\u201d panel under The assets behind the money. The + button on that panel captures a week. Source: https://rpo.co.za/weeklikse-bees-en-skaap-markverslag/' },

        { id: 'ANN-2026-BEEF-PRICE-FETCH', area: 'admin', icon: 'fa-rotate',
          title: 'The beef price now updates itself every Thursday',
          body: 'The weekly RPO market report is fetched on Thursday mornings and the Class A, Class C and weaner prices go straight onto the monthly report. There is a \u201cFetch now\u201d button beside the panel if you want it the same day the report is republished. Two things it will not do. It will not overwrite a price somebody captured by hand \u2014 that is a judgement, so the fetch only fills gaps and updates its own rows, and it says how many it left alone. And it will not guess: the source page is the weekly CATTLE AND SHEEP report, both are quoted in rands per kilogram, and their Class A prices overlap \u2014 beef runs around R65 to R75 and lamb around R70 to R100 \u2014 so a price range cannot tell them apart. The fetch locates the beef section by name, stops at the first sheep heading, and refuses the whole run rather than store anything it is not certain of: a page with no beef table, a price outside R15 to R250 a kilogram, an archived week, prices with no date, or two prices for one category all store nothing. Every attempt is written down and the report shows the last one, so a fetch that quietly stops working is visible instead of leaving a two-month-old price reading as this week\u2019s.',
          where: 'Director Panel \u2192 Monthly Report \u2192 the Beef market price panel. The circular arrow fetches now, the plus still enters a week by hand, and the line underneath says how the last fetch went.' },

        { id: 'ANN-2026-SUBACCOUNT-ATTRIBUTION', area: 'admin', icon: 'fa-user-group',
          title: 'A sub-account\u2019s investment no longer reads as the parent\u2019s',
          body: 'When a sub-account invested, every list named the parent. The money was always right \u2014 the sub-account\u2019s own wallet was debited and the records carried the sub-account\u2019s id \u2014 but each screen worked out the name from the parent\u2019s record, so a minor\u2019s investment appeared under the parent with nothing to say otherwise. The portal made it worse by writing the parent\u2019s name onto the transaction itself, so the stored value agreed with the wrong answer. Rows now read \u201cLesedi Mokoena\u201d with \u201cvia Thandi Mokoena\u201d beneath: whose money it is comes first, and the account that holds it stays traceable. Because the name is worked out from the sub-account id rather than the stored text, every past record reads correctly too \u2014 nothing had to be rewritten. And opening a sub-account in the console used to show a count of investments and a total with no list behind them, and no transactions at all; both are now listed in full.',
          where: 'Admin console \u2192 Sub-accounts \u2192 open one: Investments and Transactions are at the bottom. The names are corrected wherever a row appears \u2014 the dashboard, pool investor lists, the maturity list and exports.' },

        { id: 'ANN-2026-FACTSHEET-PERIOD-EDIT', area: 'admin', icon: 'fa-pen',
          title: 'A factsheet filed under the wrong month can now be corrected',
          body: 'The reporting period could only be set when the file was uploaded. Changing it on the upload form did nothing without a file attached, and made a second copy with one \u2014 so a sheet filed under the wrong month could only be fixed by deleting it and uploading the document again. Each factsheet in the list now has a pencil: change the period, the name or the version. A name left on the house pattern follows the period, so correcting September to April renames it too; a name somebody chose deliberately is left exactly as typed. Clearing the period is allowed, for a document that is not a monthly sheet. The PDF itself is never touched \u2014 replacing the document is still an upload \u2014 and every edit is written to the audit trail.',
          where: 'Admin console \u2192 Products \u2192 a pool \u2192 Factsheets \u2192 the pencil on any sheet in the History list.' },

        { id: 'ANN-2026-FACTSHEET-SURVIVAL', area: 'admin', icon: 'fa-shield-halved',
          title: 'Factsheets stopped disappearing \u2014 and you can see which months are gone',
          body: 'A factsheet was attached to a POOL, not to a product, and the link was set to delete the factsheet whenever the pool went. A new pool is created every month, so one product\u2019s archive sat across dozens of pool rows \u2014 and deleting any of them destroyed that month\u2019s document silently. Merging two pools did the same thing and was worse: the merge moved the investments across carefully and then deleted the source pool, taking its factsheets with it, with nothing written to the audit trail. Four things changed. Deleting a pool now leaves the factsheet standing instead of destroying it. A merge carries the factsheets across with the investments, refuses a target pool that does not exist, and is audited. Each factsheet records its own product, so it stays visible even once its pool is gone. And the investor archive is fetched by product rather than by whichever pools the page happened to load, so nothing falls out of the list. There was also a quieter fault: two months that shared a document and a title collapsed into one entry, so an archive could be missing a month that had been uploaded correctly. What was already destroyed cannot be recovered, so there is now a coverage report naming, per product, exactly which months have no sheet \u2014 those are the ones to upload again.',
          where: 'Admin console \u2192 Products \u2192 a pool \u2192 Factsheets \u2192 \u201cCoverage\u201d beside the title. It covers every product, not just that pool.' },

        { id: 'ANN-2026-APP-BANNER-PERSISTS', area: 'portal', icon: 'fa-mobile-screen',
          title: 'The \u201cget the app\u201d banner keeps asking until the client actually has it',
          body: 'Tapping the x used to put the banner away for the whole session \u2014 until the tab was closed or they signed in again \u2014 so one tap on a phone a client never closes meant they were never asked again. It is a snooze now: about fifteen minutes, long enough to finish paying for something without being nagged, and then it comes back on its own without needing a reload. The one thing that stops it for good is still the only thing that should: the server confirming the app is installed, which it knows because only the app can register a push token. Tapping \u201cGet it\u201d also clears the remembered \u201cthey do not have it\u201d, so somebody who installs it and comes straight back is not asked again. On iPhones we now draw our own banner instead of leaving it to Apple\u2019s. Apple\u2019s looks better, but once a client dismisses it Safari remembers that for the site and there is no way to ask again \u2014 which on the device most clients read the portal on made \u201ckeep asking\u201d impossible. Apple\u2019s may still appear at the top of the first page; ours sits at the bottom and is the one that returns.',
          where: 'The client portal, the sign-in page and the landing page, on a phone. It never appears inside the app, on a home-screen install, or on a desktop browser.' },

        { id: 'ANN-2026-NO-APPLE-SMART-BANNER', area: 'portal', icon: 'fa-apple',
          title: 'On iPhones there is now one app banner, not two',
          body: 'The note about the banner that keeps asking said Apple\u2019s own Smart App Banner might still appear at the top of a client\u2019s first page while ours sat at the bottom. It will not: the apple-itunes-app tag has been taken off the landing page, the sign-in and sign-up pages, the portal and the app shell, so Safari no longer draws its banner at all. Ours is the only one, on every phone. Apple\u2019s was kept because it is the affordance iPhone users know and because it could say OPEN rather than VIEW when the app was already installed \u2014 something no JavaScript can work out. Neither reason held: it cannot be shown again once a client taps its x, so it could never keep asking, and we answer the installed question from the server using the push token only the app can write, which is a better answer than the browser\u2019s and does not depend on the tag.',
          where: 'Nothing to click. On an iPhone in Safari, the client portal, sign-in and landing pages now show only the SV Capital banner at the bottom of the screen.' },

        { id: 'ANN-2026-INSTITUTIONAL-PAGE', area: 'admin', icon: 'fa-landmark',
          title: 'Institutional and private clients have a page of their own \u2014 and their enquiries land in Support',
          body: 'The main site is written for a retail investor: start small, top up a wallet, earn XP, climb a ladder. None of that is the right pitch for an institution, a family office or an adviser, and an allocator who reads it decides we are not for them. institutional.html addresses them instead: what each strategy actually finances and with which partner, how a pool is structured and reported, who holds the licence \u2014 SmartVest Financial Services (Pty) Ltd, FSP 52449, with SV Capital as fund manager \u2014 and that capital is at risk. It carries NO minimum and no rand figure at all: mandate size is set in conversation, and a number on a public page is an offer at a price. Where pools have concluded it shows what has actually been paid back, drawn live from the platform, and says plainly that past performance is not a guide. The enquiry form at the bottom writes a HIGH-PRIORITY TICKET into Support, categorised as an institutional enquiry and carrying a reference the sender is given, and emails enquiry@svcapital.co.za as well \u2014 so an enquiry is on the board whether or not the email arrives, rather than living in somebody\u2019s inbox. It is rate-limited and carries a honeypot, because it is the only public write on the platform that is not a signup. Answer it from Support as you would any ticket. Separately: the terms, privacy, PAIA and complaints pages were never in the published build \u2014 they existed in the repository and would have 404\u2019d on the live site \u2014 and are now published alongside it.',
          where: 'The page is linked from the main site\u2019s menu as \u201cInstitutional\u201d and from the footer. Enquiries: Admin console \u2192 Support, category \u201cinstitutional_enquiry\u201d, opened at high priority.' },

        { id: 'ANN-2026-WITHDRAWAL-NOTICE-48H', area: 'both', icon: 'fa-hourglass-half',
          title: 'Stokvel withdrawals now take 48 hours \u2014 or wait for a date the group has set',
          body: 'STOKVELS ONLY. Every wallet on the platform bears interest, but the notice applies to STOKVEL wallets and to nothing else \u2014 a personal wallet, a trust and a child\u2019s account all keep same-day access. A stokvel\u2019s money belongs to a group and leaves on a mandate, so a pause between asking and paying is part of what the group is buying; an individual\u2019s own money is their own. A stokvel withdrawal is now payable 48 HOURS after it is requested. The money still leaves the wallet the moment the request is made, so nobody can spend it twice; what changes is when it can be paid out, and the admin approve button REFUSES before then and tells you the date. Rejecting is NOT delayed \u2014 a client who changes their mind should not have to wait out a notice period to do it. Accounts can also commit their money to A SET DATE: a stokvel saving for December sets 1 December and nothing is paid before then. The two combine as the LATER of the pair, not as alternatives \u2014 a stokvel committed until the first of December that asks on the thirtieth of November gets its money after the 48 hours, not on the first. The notice period lives in platform settings (withdrawal_notice_hours) so it can be shortened, or set to zero, without a deploy. TWO THINGS TO KNOW: a stokvel withdrawal now clears TWO gates \u2014 the signatories approve it, and THEN the notice runs \u2014 so tell a treasurer to raise the request early rather than on the day they need the money; and the idle-wallet nudge email has been corrected \u2014 it used to tell clients money in the wallet \u201cis not working\u201d, which stopped being true when wallets became interest bearing. It now says the balance earns interest and can be drawn on whenever they like, but is not earning a pool\u2019s return.',
          where: 'Admin console \u2192 Withdrawals \u2014 approving before the date is refused with the date in the message. The set date is a field on the investor or sub-account record (withdrawal_date). The notice period: Settings \u2192 withdrawal_notice_hours.' },

        { id: 'ANN-2026-STOKVEL-ADMIN-SCREENS', area: 'admin', icon: 'fa-people-group',
          title: 'Stokvels has its own section in the console \u2014 stop using the table editor',
          body: 'A STOKVELS item in the sidebar, listing every stokvel with the one thing the table editor could never show: whether it can actually withdraw. A stokvel with no mandate on file CANNOT WITHDRAW AT ALL \u2014 the platform refuses rather than guessing a default \u2014 and the list now says so in red instead of letting you find out when a member is refused. Open one and you get four things. THE MANDATE: how many approvals a withdrawal needs, which will not save below two (a mandate of one is not a mandate) and warns you if you set it higher than the number of signatories, because three approvals with two signatories named is a stokvel that can never withdraw. MEMBERS: role, signatory flag and status in dropdowns rather than raw columns \u2014 remember only ACTIVE members get contributions and only active signatories count towards a mandate. THE CONTRIBUTION SCHEDULE: amount and day of the month; replacing one ends the old schedule and starts a new one, and obligations already raised keep the amount they were raised at. And ACTIVITY: what is awaiting approval and what is outstanding. ONE THING THE CONSOLE DELIBERATELY WILL NOT DO is approve a withdrawal on a stokvel\u2019s behalf. The mandate belongs to its members and approvals come from them, in the app. A staff button that could satisfy it would hand back exactly the single point of failure the feature removes.',
          where: 'Admin console \u2192 Stokvels in the sidebar.' },

        { id: 'ANN-2026-STOKVEL-SCREENS', area: 'portal', icon: 'fa-mobile-screen-button',
          title: 'Stokvel members can now see and run their group in the app',
          body: 'The screens for everything the last three releases built. A stokvel member opens Sub-accounts and sees their group \u2014 INCLUDING MEMBERS WHO DID NOT OPEN IT, which is new: that list was built from accounts where you are the registered owner, so everybody except the chairperson had nothing there. Inside, one screen with four parts. WHAT YOU OWE, first, with a Pay button that takes it from your wallet. WHO IS BEHIND, for every member, because the argument this ends is \u201cI paid and you did not\u201d and a private view would reproduce it. WITHDRAWALS, showing every request and how many signatories have approved it \u2014 signatories get Approve and Reject buttons, everybody else sees the same list without them, because knowing what is being asked for is the point. And the MEMBER LIST with roles, marking who is a signatory. Raising a request asks for the amount AND the bank account it is going to, because that is what the signatories approve and a request without it can never be used. Everything a member types \u2014 names, the reason on a request \u2014 is escaped before it is shown, and the check drives a real browser with a hostile name in the roster to prove nothing runs.',
          where: 'Client portal and app \u2192 Sub-accounts \u2192 tap your stokvel.' },

        { id: 'ANN-2026-STOKVEL-CONTRIBUTIONS-PHASE-3', area: 'admin', icon: 'fa-calendar-check',
          title: 'Stokvel contributions: who owes what, and automatic chasing',
          body: 'Phase 3. A stokvel now has a CONTRIBUTION SCHEDULE \u2014 an amount, monthly, on a chosen day \u2014 and every month the platform opens that period and creates one obligation per active member. The obligation carries the amount AS IT STOOD when the period opened, which matters more than it sounds: a stokvel that raises its contribution from R500 to R600 in March must not silently restate what February\u2019s defaulters owe, and the members in arrears are exactly the ones who check. MEMBERS PAY FROM THEIR OWN WALLET, which makes attribution automatic \u2014 nobody has to match a reference on a bank statement to work out who paid. The money moves from the member\u2019s wallet into the stokvel\u2019s in one transaction, with both halves written to the ledger as a matched pair so a contribution never reads as money entering or leaving SV Capital. EVERY MEMBER SEES THE WHOLE LIST, not just their own row, and arrears are totalled per member. That is deliberate: the argument this ends is \u201cI paid and you did not\u201d, and a private view would reproduce it. CHASING IS ONCE PER OBLIGATION, ever \u2014 an email and a push the day after it falls overdue, then nothing. A platform that reminds somebody daily that they owe R500 is a platform they mute, and then the message that mattered is muted too; the treasurer chases the rest, which is a conversation. Refused: paying somebody else\u2019s contribution, paying one already settled, paying more than is outstanding, and paying with an empty wallet. Cash and external EFT into a stokvel are NOT handled \u2014 attribution there is a reconciliation problem and this does not pretend to solve it.',
          where: 'Admin console \u2192 Tables \u2192 stokvel_contribution_schedules to set the amount and day; stokvel_contributions shows every obligation and what has been paid. Members see it in the app once the screens ship.' },

        { id: 'ANN-2026-STOKVEL-MANDATE-PHASE-2', area: 'admin', icon: 'fa-user-shield',
          title: 'No single person can get money out of a stokvel any more',
          body: 'The mandate. Until now a stokvel withdrawal was an ordinary sub-account withdrawal, and that asks one question: is the caller the person who opened the account? So the chairperson, alone, could empty it \u2014 which is the exact fear a stokvel banks around, and why they accept an account paying nothing in exchange for three signatures on a slip. Now: a member raises a WITHDRAWAL REQUEST naming an amount AND the bank account it is going to. Signatories approve or reject it. Only when enough have approved can the withdrawal be made, and it must match what was approved \u2014 the same amount, to the same account. The destination matters as much as the sum: approving a figure while whoever carries it out picks where it lands would be a mandate in name only. HOW TO SET ONE UP: capture the signatories on stokvel_members (is_signatory) and how many must approve in sub_accounts.stokvel_quorum. Until that is on file the platform REFUSES stokvel withdrawals outright rather than guessing \u2014 so an existing stokvel will stop being able to withdraw until its mandate is captured, and that is deliberate. The minimum is two: a mandate of one is not a mandate. Things it will not allow, each of which is a thing somebody would try: one signatory voting twice; a member who is not a signatory voting; an authority used for a second withdrawal; an approval from somebody who was a signatory when they voted and has since been removed; a rejection being out-voted. The chairperson still presses the button \u2014 they just cannot press it alone. Ordinary sub-accounts (trusts, children\u2019s accounts) are unaffected and withdraw exactly as before. There is still no client-facing screen; the endpoints and the rules are what shipped.',
          where: 'Admin console \u2192 Tables: set is_signatory on stokvel_members and stokvel_quorum on the sub_accounts row. Requests and votes are visible in stokvel_withdrawal_requests and stokvel_request_approvals.' },

        { id: 'ANN-2026-STOKVEL-MEMBERS-PHASE-1', area: 'admin', icon: 'fa-users',
          title: 'A stokvel can now have members \u2014 the first piece of the stokvel platform',
          body: 'Groundwork, and read-only on purpose. Until now a stokvel was a sub-account owned by ONE person \u2014 whoever opened it \u2014 with a member count that was just a number. Nobody else could log in and see it, which is the main reason a stokvel banks somewhere that lets three signatories hold the account together. There is now a real membership: each member is an investor with their own login and their own FICA, attached to the stokvel with a role (chairperson, treasurer, secretary or member) and a status (invited, active or exited). Members see the group through new endpoints under /api/stokvels, which check that the caller is actually IN the group on every single request \u2014 an invited member who has not accepted sees nothing, somebody who has exited stops seeing it, and a stranger is told the stokvel does not exist rather than that they are not allowed. They can see the group\u2019s balance and the roster: names and roles, and nothing else from anybody\u2019s investor record. TWO THINGS THIS DOES NOT DO YET. It does not move money \u2014 no endpoint here writes anything. And the SIGNATORY flag records what the constitution says and authorises NOTHING: the N-of-M approval that makes it bite is the next phase, and a check fails the build if any code starts treating that flag as permission before then. So capture the mandate when onboarding a stokvel, but do not rely on the platform to enforce it yet. There is no client-facing screen for this either \u2014 the data model and the access rules are what shipped.',
          where: 'Admin console \u2192 Tables \u2192 stokvel_members to add or edit members (staff only; investors cannot read that table directly). The client-side screens come with the next phase.' },

        { id: 'ANN-2026-MATURITY-CATCHUP-AND-POOL-DATES', area: 'admin', icon: 'fa-rotate',
          title: 'A missed maturity run now recovers on boot, and investments mature with their pool',
          body: 'Two fixes behind the October 2025 cattle pool that did not mature on 31 October. FIRST, WHY IT WAS MISSED: the maturity schedules are timers inside the server process, created when it boots. A restart across 23:00 SAST does not make the run late \u2014 it makes it not happen, and the work waits for the following night. The server now checks on boot for investments that matured BEFORE today and were never processed, and runs them. Only overdue ones: a restart can make a late maturity less late, never pull an on-time one forward. It cannot pay twice \u2014 each investment is claimed inside the transaction that moves its money \u2014 and on almost every boot it finds nothing and does nothing. SVC_MATURITY_CATCHUP=off disables it without a deploy. SECOND, AND THIS IS THE ONE TO KNOW ABOUT: an investment was being given a maturity date of its OWN start plus its term, not its pool\u2019s maturity date. Roll over on 1 November into a pool maturing 31 October and the investment was dated 1 November the following year \u2014 one day past the pool it belongs to, on a date no close-out will land on. One cattle pool held investments dated 01 Nov 2027, 31 Oct 2027 and 31 Oct 2027. Because maturity is processed per investment by that date, a pool closed out as one unit matured in dribs across several nights, and the pool could read matured while investments inside it were still active. All three places that create investments \u2014 the maturity rollover, recurring orders and the wallet-fallback reinvestment \u2014 now take the date from the pool. EXISTING ROWS ARE NOT CHANGED BY THIS: server/scripts/backfill-maturity-dates.js realigns them and prints what it will change before it writes.',
          where: 'Nothing to click. To realign existing investments: run server/scripts/backfill-maturity-dates.js against the database \u2014 it previews first. To see what the next maturity run will do: Admin console \u2192 the maturity pre-flight, or server/scripts/preflight-maturity.cjs.' },

        { id: 'ANN-2026-FICA-CONSENT-NAMES-THE-CHECKS', area: 'both', icon: 'fa-clipboard-check',
          title: 'The FICA tick at signup now names all four checks \u2014 and is recorded as version 2.0',
          body: 'The consent box on the signup form used to say only \u201cI consent to FICA / FAIS identity verification as required by the Financial Intelligence Centre Act\u201d. It now names every check we actually run: IDENTITY AND PHOTO VERIFICATION, BANK ACCOUNT VERIFICATION, ADDRESS VERIFICATION, and SANCTIONS, CRIME AND POLITICALLY EXPOSED PERSON (PEP) SCREENING. Three of those were never put to the person agreeing to them, and a consent to identity verification is not a consent to be screened against a sanctions list. Two other things changed with it. The acceptance is now recorded as VERSION 2.0 in accepted_client_documents, where every FICA consent before today was stamped 1.0 \u2014 that is what lets you tell apart somebody who agreed to the four named checks from somebody who agreed to the old single clause. And THE SERVER NOW REFUSES a registration that does not carry the consent: it used to default the answer to yes, so a request that never mentioned consent still had a consent row written against the client\u2019s name. The browser had always required the tick; the server was taking its word for it. WHAT THIS MEANS FOR EXISTING CLIENTS: everybody who signed up before today is on version 1.0, and that wording covers identity verification only. If we need their agreement to the other three on the record, they have to be asked again \u2014 that is a separate piece of work and has not been built.',
          where: 'The signup form, on the web and in the app \u2014 the second tick on the final step. To see what somebody agreed to: Admin console \u2192 Tables \u2192 accepted_client_documents, document_type \u201cfica_consent\u201d, and read document_version.' },

        { id: 'ANN-2026-PRIVATE-CLIENT-COPY-REWRITE', area: 'admin', icon: 'fa-user-pen',
          title: 'The private-client page has been rewritten to the review \u2014 new enquiry categories again',
          body: 'The Private Clients web page review has been applied in full. The page now opens \u201cCapital deployed against real assets. Structured around commercial agriculture.\u201d, the four facts beside it are headed The Underlying Asset, The Security, Minimum Investment Term and Track record, and the sections are How Our Investment Structure Works, How your investment is structured, About SV Capital, Capital deployed. Economic value created., and Understanding the Investment \u2014 which now runs to NINE questions, with three added on security, reporting and repayment. A flow-of-funds panel was added beside the structure steps, showing capital through the pool, the cattle, the feedlot, the offtake and back. THE BIT THAT AFFECTS YOU: the \u201cEnquiring as\u201d list on this page is now Private Investor, Family Office, Financial Adviser and Other \u2014 four, where it used to be five with different names. The institutional page has its own seven. Both still open the same high-priority ticket under institutional_enquiry, and the \u201cEnquiring as\u201d line is how you tell the two pages apart. The submit button now reads \u201cDiscuss an Investment\u201d. ONE CORRECTION WORTH KNOWING: the review\u2019s new About wording says SmartVest Financial Services administers the funds and SV Capital is appointed as the alternative fund manager. The legal footer on that page still said SV Capital administers each pool, so the page described its own regulatory arrangement two ways; the footer has been brought into line with the review. THE INSTITUTIONAL PAGE HAS NOT BEEN CHANGED to match \u2014 it still carries the older description in both its About section and its footer, so the two pages currently say different things about who administers. That needs settling.',
          where: 'svcapital.co.za \u2192 Private Clients. Enquiry categories: Admin console \u2192 Support, category \u201cinstitutional_enquiry\u201d \u2014 read the \u201cEnquiring as\u201d line.' },

        { id: 'ANN-2026-INSTITUTIONAL-COPY-REWRITE', area: 'admin', icon: 'fa-file-pen',
          title: 'The institutional page has been rewritten to the feedback \u2014 and its enquiry categories have changed',
          body: 'Most of the Upfront page feedback has been applied to the institutional page. The section headings now read How Our Investment Structure Works, Operating Partner, Repayment and Investment Risk, Mandate Alignment, Advisers and Capital Partners, Regulatory Framework & Governance, Investor Onboarding & Due Diligence, and Origination, Structuring & Execution. The impact section is now headed \u201cCapital deployed. Economic value created.\u201d with the figures reordered to deployed, repaid, experience, jobs. THE BIT THAT AFFECTS YOU: the \u201cEnquiring as\u201d list on that page is no longer the old five. It is now Institutional Investor, Family Office, Investment Adviser, Capital-Raising Partner, Strategic Partner, Private Investor and Other, and those are what will appear on the Support ticket. The private-client page still uses the original five, so a ticket can arrive with either vocabulary \u2014 the \u201cEnquiring as\u201d line is still how you tell which page it came from. The submit button now reads \u201cRequest an Investment Discussion\u201d. Two other things worth knowing. The page NO LONGER NAMES BEEFCOR: the feedback describes it as \u201cone of the largest feedlot businesses in South Africa\u201d and \u201cour operating partner\u201d throughout, which is how the investor deck refers to it as well, so the page follows suit. And the blunt line \u201cthere is no way to invest from this page\u201d has gone at the business\u2019s request; the page still offers no way to invest and still directs enquiries to the team. FOUR THINGS WERE HELD BACK and are not on the page: the hero repositioning away from \u201cprivate lending fund\u201d, the SPV restructuring of the allocation section, the new Recognition panel, and the cattle cycle length \u2014 the page says about 120 days, the feedback says 180 and the deck implies about 60, and that one needs settling before it is published either way.',
          where: 'svcapital.co.za \u2192 Institutional. Enquiry categories: Admin console \u2192 Support, category \u201cinstitutional_enquiry\u201d \u2014 read the \u201cEnquiring as\u201d line on the ticket.' },

        { id: 'ANN-2026-EIGHTEEN-MONTH-MINIMUM-TERM', area: 'admin', icon: 'fa-hourglass-half',
          title: 'Private-client and institutional allocations carry a minimum term of 18 months',
          body: 'Both audience pages now state a MINIMUM TERM of 18 months, alongside the R1 million minimum on the private-client side. It is in the hero on both, in the meta description, in the home-page chooser, and it is the answer to \u201cHow long is my money committed for?\u201d on the private-client page \u2014 early, because it disqualifies people, which is the point of saying it. This corrected something the pages were getting wrong. They described the cattle cycle, which runs about 120 days, and then said capital and return came back at the end of it \u2014 so a reader could reasonably have taken away a four-month investment while we were asking for eighteen. The cycle is the ASSET\u2019s rhythm; the term is what the client agrees to. Both pages now say the cycle is short and that an allocation works through several cycles before it is repaid, and a check fails the build if repayment is ever pinned to the cycle again or if \u201cshort tenors\u201d comes back. If you have quoted a four-month or 120-day commitment to anybody, that is the thing to correct. The institutional page still names NO minimum sum \u2014 a mandate is quoted per engagement \u2014 and the check that enforces that has been narrowed accordingly, because \u201cminimum\u201d now legitimately appears on the page about the term.',
          where: 'svcapital.co.za \u2192 Private Clients and Institutional \u2014 in the hero on both, and under \u201cQuestions people ask before they commit\u201d on the private-client page.' },

        { id: 'ANN-2026-AGRICULTURE-ONLY-POSITIONING', area: 'admin', icon: 'fa-cow',
          title: 'To private clients and institutions we are now one thing: an asset-backed lender in agriculture',
          body: 'Both audience pages used to present four strategies side by side \u2014 cattle, solar, enterprise finance and the ethical range \u2014 which left an allocator reading a list rather than a proposition, and made us look like a platform rather than a lender. They now say ONE thing: SV Capital is an asset-backed private lending fund, it finances commercial cattle in South Africa, the herd is the collateral, the offtake is contracted before a facility opens, and there are nine years of it. Solar, enterprise finance, the ethical range and the short-term product are GONE from both pages entirely \u2014 not moved down, removed \u2014 and a check fails the build if any of them, or MoolaLend, or Murabaha, Ijara, Mudarabah or Sharia, appears on either page again. The language moved with it: collateral, counterparty, tenor, facility, repaid, on the institutional page, and plain English on the private-client one. Both are shorter than they were; the four-row strategy table is gone, and so is the long cattle explainer, because this is a simple business and setting it out at length suggested otherwise. The live \u201cwhat has been returned\u201d figures on BOTH pages now count the cattle book only. They used to sum every product type on the platform, which on a page claiming a nine-year record in cattle would have attributed somebody else\u2019s book to this one \u2014 that is the change in this release most worth knowing about if you quote those numbers to anybody. The impact figures stay but are labelled as SV Capital\u2019s own, cumulative across everything the business has managed since it started, rather than as the agriculture record; the solar generation figure has been dropped. Nothing changed about the licence, the risk wording, the R1 million private-client entry point, or where enquiries land.',
          where: 'svcapital.co.za \u2192 Private Clients and Institutional. Everything on both pages is now cattle. Enquiries still land in Admin console \u2192 Support, category \u201cinstitutional_enquiry\u201d.' },

        { id: 'ANN-2026-AUDIENCE-PAGES-SELF-CONTAINED', area: 'admin', icon: 'fa-address-card',
          title: 'The private-client and institutional pages no longer send anyone off to invest \u2014 they ask them to call',
          body: 'Both pages used to end by pointing a reader at the main site to open an account themselves. They no longer offer any route to invest: no sign-up link, no \u201cinvest now\u201d, and the private-client page has lost the line that sent somebody below the entry point off to the retail products. Every page now says the same thing in the hero and again at the form \u2014 should you wish to invest, contact us \u2014 and says plainly WHY there is nothing to click, because an absence a reader notices and cannot explain just reads as a broken page. At this level an allocation starts with a conversation, and a self-serve route let somebody arrive on the platform without anybody having spoken to them. Both pages also grew what they were missing: a full ABOUT SV CAPITAL section (who carries the licence \u2014 SmartVest Financial Services (Pty) Ltd, FSP 52449, regulated by the FSCA \u2014 FICA and AML onboarding, partner due diligence, and the dated award list), THE CATTLE INVESTMENT end to end (weaners into the feedlot, about sixty days backgrounding at Beefcor, the offtake agreement that settles the price before the herd leaves, what the insurance covers, and what has to happen before anybody is paid), and OUR IMPACT (3 000+ investors, R200M+ deployed, 700+ jobs, R30M+ paid back, nine years, and the four UN SDGs) \u2014 labelled as platform-wide cumulative figures rather than any one pool\u2019s record, with the past-performance warning beside them. Two things deliberately did NOT come across from the main site: the investor stories, which are retail social proof, and the R500 entry price, which is the single line that makes these pages read as the funnel they exist to sit apart from. The private-client page still states its own entry point of R1 million; the institutional page still quotes no figure as a threshold at all. Enquiries from both still land in Support exactly as before, as high-priority tickets under institutional_enquiry, and the \u201cEnquiring as\u201d line tells you which page you are answering.',
          where: 'svcapital.co.za \u2192 Private Clients and Institutional. New sections on both: \u201cThe Cattle Investment\u201d, \u201cAbout SV Capital\u201d, the impact figures, and \u201cContact us\u201d at the foot. Enquiries: Admin console \u2192 Support, category \u201cinstitutional_enquiry\u201d.' },

        { id: 'ANN-2026-PRIVATE-CLIENT-MINIMUM', area: 'admin', icon: 'fa-coins',
          title: 'Private-client allocations start at R1 million, and the page now says so',
          body: 'The private-client page was published with no figure on it, on the reasoning that a number on a public page is an offer at a price and this audience is quoted in conversation. The entry point is R1\u00a0000\u00a0000, and it is now stated: in the hero, where somebody decides whether the page is for them at all, and as the answer to \u201cHow much do I need to place?\u201d, which previously said there was no figure. Withholding it was costing the time of everybody it does not suit. Three things to be clear about when you are asked. It is the entry point for a PRIVATE-CLIENT RELATIONSHIP \u2014 terms agreed with the client, reporting to suit, somebody who answers the phone \u2014 and not a statement about the smallest amount SV Capital will manage: the products themselves are open on the main site from R500 for cattle, R10\u00a0000 for solar and R100\u00a0000 for the ethical range, and the page says so rather than letting somebody conclude they are turned away. Above R1 million, size and structure are still settled in conversation. And the institutional page is UNCHANGED: it still carries no figure, because an institutional mandate is quoted per engagement. The home-page chooser now carries the figure too, so a reader who is not placing that much is not sent to the wrong page in the first place.',
          where: 'svcapital.co.za \u2192 Private Clients \u2014 in the hero, and under \u201cQuestions people ask before they commit\u201d. Also on the home page, in the chooser that asks who is reading.' },

        { id: 'ANN-2026-PRIVATE-CLIENTS-PAGE', area: 'admin', icon: 'fa-user-tie',
          title: 'Private clients and institutions now have a page each, not one between them',
          body: 'One page was addressing both, and the only thing that changed between them was which option the enquiry form arrived on. They do not want the same things said to them. An allocator wants structure, reporting cadence, who holds the licence and what concluded; somebody placing their own or their family\u2019s money wants to be told plainly what the capital is in, in what order things happen, and what they can and cannot get back. So there are two. private-clients.html is written for the second: what each line actually finances, the five steps in the order they happen \u2014 conversation, agreement in writing, allocation to a named pool, reporting, settlement \u2014 and six questions answered head on, starting with \u201cis my capital guaranteed?\u201d, which is answered NO. institutional.html keeps the committee audience and now says so in its title; it carries a line above the fold sending a private reader across, and the two pages link to each other both ways. Both carry the same licence wording and the same risk wording. The institutional page carries no figure \u2014 a mandate is quoted in conversation \u2014 and the private-client page carries one: allocations start at R1 million. They look different on purpose: the institutional page is navy and amber, this one is aubergine and the house purple with a different display face, so a reader can tell which room they are in. The home page chooser now sends a private allocation to the new page and an institution to the old one, each arriving with \u201cEnquiring as\u201d already set. Enquiries from both land in Support exactly as before, as high-priority tickets under institutional_enquiry \u2014 the \u201cEnquiring as\u201d line in the ticket is what tells you which of the two you are answering.',
          where: 'svcapital.co.za \u2014 \u201cPrivate Clients\u201d and \u201cInstitutional\u201d in the site menu, and both in the footer. Enquiries: Admin console \u2192 Support, category \u201cinstitutional_enquiry\u201d.' },

        { id: 'ANN-2026-NAV-DRAWER-EARLIER', area: 'admin', icon: 'fa-bars',
          title: 'The site menu was being cut off on laptops, and had been for a while',
          body: 'The menu bar on the public site is a single row that does not wrap, and the slide-out drawer only took over below 768px \u2014 phone width. Measured in a real browser, the row needs 892 pixels and only had 766 of them at 1024, so from roughly 1050px down the right-hand end of the menu ran off the edge of its container: \u201cSign In\u201d and \u201cGet Started\u201d, the two things the page exists to be clicked, clipped with no scrollbar to suggest anything was missing. That affected every laptop and tablet between phone width and about 1050px, and it predates the audience pages \u2014 adding those two links made it start about 50 pixels sooner, which is how it was found. The drawer now takes over below 1180px instead, and it holds any number of items. There is also a check that walks every width in ten-pixel steps and fails the build if any menu item is ever clipped, so the next link added to the menu cannot quietly do this again.',
          where: 'Nothing to click. On the public site between about 770px and 1180px wide \u2014 a laptop window that is not maximised, or a tablet in landscape \u2014 the menu is now the hamburger and drawer instead of a cut-off row.' },

        { id: 'ANN-2026-AUDIENCE-CHOOSER', area: 'admin', icon: 'fa-signs-post',
          title: 'The home page now asks who is reading it, and sends institutions to their own page',
          body: 'The institutional page only works if the people it is written for find it. It was reachable from the menu and the footer, which an allocator who has already decided we are a retail app never gets to. The home page now asks one question on a first visit \u2014 \u201cWhich of these sounds most like you?\u201d \u2014 with three answers: investing their own money, which keeps them where they are; placing a larger personal or family allocation; or allocating for an institution or advising clients. The last two go straight to the institutional page with the enquiry form\u2019s \u201cEnquiring as\u201d already set, so a private individual is not asked to classify themselves twice. Four things it deliberately does not do. It is NOT A GATE: nothing is hidden behind an answer, and the question is drawn by script, so a search engine, a link preview and anybody with JavaScript off get the home page exactly as it was. It ASKS ONCE: the answer is remembered in the browser, and closing it counts as an answer rather than being asked again tomorrow. It NEVER MOVES ANYBODY BY ITSELF: a remembered answer stops the question, so somebody who typed the home page in still gets the home page, every time. And it does not interrupt a visitor who arrives on a deep link or from the institutional page, because they have already said what they came for. \u201cNot sure?\u201d in the menu brings the question back for anyone who wants to change their answer \u2014 which is also how to see it yourself once you have answered it.',
          where: 'svcapital.co.za \u2014 the public home page, on a first visit. To see it again: the \u201cNot sure?\u201d item in the site menu.' },

        { id: 'ANN-2026-CARD-FROM-PRODUCT', area: 'both', icon: 'fa-pen-to-square',
          title: 'A product card on the website now says what the console holds',
          body: 'Every figure on the landing page\u2019s product cards was written into the page by hand. The \u201cView Details\u201d panel behind each card has read the product record for a long time \u2014 name, description, minimum, term \u2014 so editing a product in the console changed its detail view and left the card in front of it saying something else. The Ethical & Interest-Free cards were still offering a R500, R1\u00a0000 and R2\u00a0500 minimum months after all three products moved to R100\u00a0000, and nothing on the page was wrong enough for anybody to notice. The card now takes its name, its description, its minimum, its term and \u2014 where no pool has matured and there is no achieved average to show \u2014 its target rate from the product record, which is what the Products screen edits. Two things it deliberately will not do: it never overwrites an achieved average with a target, because what a product HAS returned outranks what it aims to; and a product the API does not carry, or a field it does not hold, leaves the card exactly as written, so the page still reads when the API is slow or unreachable. The figures written into the page have been corrected to match the products as well, because those are what a client reads in the second before the API answers.',
          where: 'Admin console \u2192 Products \u2192 edit any product. The public site picks it up on the next load; nothing needs republishing.' },

        { id: 'ANN-2026-POOL-RETURNS-BUTTON', area: 'admin', icon: 'fa-calendar-check',
          title: 'Close out a solar year from the pool it belongs to \u2014 and distribute it there',
          body: 'A solar pool card now carries a Returns button, beside Merge. It opens that pool\u2019s years: what each one earned, how many anniversaries have fallen due, what has been paid and what is waiting. Type what a year earned as a percentage and the row shows what it would pay, in rands, on the capital that has actually reached that anniversary \u2014 before anything is posted. Then Distribute pays it to everyone in that pool whose anniversary has already come round, as a payout into their wallet that counts toward their returns, and the transactions appear against the pool straight away rather than waiting for the daily job. Distribute previews first and names the figure and the number of wallets in the confirmation, because it cannot be undone from the console. The button only appears on solar pools: nothing else on the platform distributes before maturity, so the screen would be empty anywhere else. Posting a rate and distributing are both a DIRECTOR\u2019s \u2014 they put money into clients\u2019 wallets \u2014 so an admin sees every figure and no buttons, with a line saying why, rather than being refused after typing one. The same close-out is also in the Director Panel under Annual Returns, which shows every solar pool at once; this is the same thing from the pool you are already looking at.',
          where: 'Admin console \u2192 Pools \u2192 a solar pool \u2192 Returns. The daily job still distributes anything left, at 06:10.' },

        { id: 'ANN-2026-ANNUAL-RETURNS-PANEL', area: 'admin', icon: 'fa-calendar-check',
          title: 'Closing out a solar year is a screen now, not a database call',
          body: 'Solar distributes on each client\u2019s own anniversary, and a year pays nothing until somebody says what it earned \u2014 so posting that figure is the act that releases money to wallets. It now has a screen. Annual Returns in the Director Panel lists every solar pool, every year of its term, and what each year is doing: the rate posted against it, how many anniversaries have fallen due, what has been paid and what is waiting. The nav badge counts the anniversaries waiting on somebody. Posting asks for a percentage, because that is how a close-out is written down, and shows what the figure would pay \u2014 in rands, on the capital that has actually reached that anniversary \u2014 before the button is pressed, since a rate on its own is not something anybody can sanity-check. A year past the end of a pool\u2019s term is refused, and so is a rate above 100%, which is the typo that would pay a multiple of capital. Correcting a rate keeps the previous one and says plainly that it does not change what has already been paid, only what the rest are paid. It is in the DIRECTOR panel rather than the admin console because only a director may post a rate \u2014 the same screen in the admin console would be one that refuses every admin who opens it.',
          where: 'Director Panel \u2192 Annual Returns. The daily job distributes whatever is posted, at 06:10.' },

        { id: 'ANN-2026-SOLAR-ANNIVERSARY-RETURNS', area: 'both', icon: 'fa-calendar-check',
          title: 'Solar now distributes on each client\u2019s own anniversary, as the site has always said it would',
          body: 'A five-year solar holding earns five returns, one on the anniversary of the day THAT client invested, each paid to their wallet, with the capital returned at the end. The public site has promised exactly that for as long as the product has existed \u2014 \u201cAnnual returns distributed every 12 months\u201d \u2014 and nothing on the platform did it: every investment sat until its end date and settled once. A daily job now pays each anniversary as it falls due, keyed on the investment\u2019s own start date rather than the pool\u2019s, so two clients in the same pool are paid on their own dates. Nothing is paid from a figure nobody has stood behind: a year pays only once a director posts what that year actually earned, the same refusal the maturity engine makes when no rate has been posted at all, and until then the year is listed as waiting. A seven-year pool is therefore closed out seven times rather than once. Maturity now subtracts whatever the anniversaries have already distributed, so the term\u2019s posted return is not paid again on top of them \u2014 and if more has been distributed than the term later turns out to have earned, nothing is clawed back out of a client\u2019s wallet; that is a rate to correct. A distribution is a payout to the wallet and counts toward total returns, and a sub-account\u2019s distribution goes to the sub-account, not the parent. The anniversaries that have already passed are NOT paid automatically: there is a report naming every one of them, what each would pay, and which are waiting on a rate, so the backlog is settled deliberately rather than discovered.',
          where: 'Nothing to click for the distributions \u2014 the job runs daily at 06:10. Posting a year\u2019s rate: POST /api/admin/pool-annual-return with the pool, the year and the rate, director only. The backlog report is server/scripts/anniversary-returns.cjs; ask whoever has the database URL to run it before anything is paid.' },

        { id: 'ANN-2026-EFT-ALREADY-COMPLETED', area: 'admin', icon: 'fa-triangle-exclamation',
          title: 'Approving an EFT that is already completed is refused, not reported as paid',
          body: 'A deposit can read COMPLETED in a client\u2019s transaction list and never have moved their wallet. Both crediting paths write the row and the balance together, guarded by \u201conly if it is not already completed\u201d \u2014 which is what stops a double credit on a double-click, and is right. What was wrong is what happened when it matched nothing: no balance moved, and the approval carried on anyway, resolved the ticket, and told the client \u201capproved and credited to your wallet\u201d. If nothing had ever credited it, the client was told about money that does not exist. Approve now refuses in that case: the ticket stays open, nothing is written, and the message says to check whether the money ever arrived and to use Manual Credit if it did not \u2014 approving again would skip the credit again, which is how it got there. A second cause is closed at the same time: a transaction with no status at all was skipped in silence, because \u201cnot completed\u201d is neither true nor false for a missing status. Those are credited now. There is also a report for the ones already in this state \u2014 it reads the credited flag every approval records and reconciles each wallet against the client\u2019s own transactions, so a wallet short by exactly one deposit is named with the amount.',
          where: 'Admin console \u2192 Support \u2192 open an EFT proof ticket \u2192 Approve. The report is a command-line tool, server/scripts/audit-eft-credit-gap.cjs; ask whoever has the database URL to run it. The repair is Clients \u2192 the client \u2192 Admin \u2192 Manual Credit.' },

        { id: 'ANN-2026-REIMPORT-PANEL', area: 'admin', icon: 'fa-file-import',
          title: 'Re-import a product\u2019s investments from the console',
          body: 'The migrated investments that look missing from a product are mostly not missing \u2014 the importer filed every one of them as \u201cother\u201d, because it read the product from a field the export does not have. Data Fixes now has a panel for putting that right one product at a time. Upload the audit export, name the product as the EXPORT calls it, and Preview: it separates the investments that are genuinely ABSENT (an insert) from the ones already here under another product type (a relabel), because inserting the second kind does nothing at all while reporting success \u2014 which is how a product comes to look fixed when it is not. Each is its own button. It refuses rather than guesses: a record whose pool or investor is not in the database is blocked instead of being invented with a made-up rate and maturity date, an investment already here under a different id is skipped so a hand-entered row is not doubled, and a product type nothing on the platform uses is refused with the list of the ones that are. Where one export product is several here \u2014 the legacy catalogue had three solar products, five, six and seven years \u2014 the preview reads the terms off the pool names and suggests a mapping, which it will not act on until somebody pastes it back into the Map field. Nothing is written without Apply, every write is audited under the person who clicked, and investors.total_invested is left alone (the original migration already counted these, so adding them again would double-count \u2014 the preview shows that arithmetic). No transaction rows are written: this export holds investments only.',
          where: 'Admin console \u2192 Settings \u2192 Data Fixes \u2192 \u201cRe-import a Product\u2019s Investments\u201d, under Remap Pool Product Type. The same thing runs from the command line as server/scripts/reimport-product-investments.cjs.' },

        { id: 'ANN-2026-REMAP-CATALOGUE-TYPES', area: 'admin', icon: 'fa-arrow-right-arrow-left',
          title: 'A product in the catalogue is a valid remap target \u2014 even with no pool yet',
          body: 'Remap Pool Product Type refused solar_7yr with \u201cNo other pool uses product_type solar_7yr\u201d and listed the ones that do. But solar_7yr is a real product \u2014 Solar Investment (7yr), beside solar_5yr and solar_6yr \u2014 that simply had no pool of its own, and the first pool of a product is exactly when this screen gets used. The wording made it worse: it read as though the product did not exist. The guard now asks the product catalogue as well as the other pools. A type nothing on the platform knows is still refused, and when the target is a product no pool carries yet the preview says so rather than refusing \u2014 fine for labelling, but a rollover still needs an OPEN pool of that type. Related: the migrated solar investments can now be split across solar_5yr, solar_6yr and solar_7yr rather than lumped under one label, because the legacy platform had three solar products and a five-year and a seven-year holding do not mature or roll alike. The re-import tool reads the term off the pool names, suggests the mapping, and refuses to apply it until somebody repeats it back \u2014 a name is the one thing the maturity engine cannot see, so a label taken from one is a guess until a person agrees with it.',
          where: 'Admin console \u2192 Settings (or the Data Fixes panel) \u2192 Remap Pool Product Type. Preview first \u2014 it shows what changes and where rollovers would land afterwards.' },

        { id: 'ANN-2026-MIGRATED-PRODUCT-LABEL', area: 'admin', icon: 'fa-database',
          title: 'Migrated investments were all filed as \u201cother\u201d \u2014 that is why a product looks empty',
          body: 'The Firebase importer read an investment\u2019s product from a field the export does not have. In every audit export the product is a path \u2014 "investmentProducts/xKQkwQMa0Hnj0dAmGsWH" \u2014 and the importer asked that path for a name, got nothing, and wrote product_type "other". So every migrated investment is in the database, attached to the right client and the right pool, under no product at all. On a screen that asks for one product \u2014 Solar, say \u2014 that is indistinguishable from an investment that never imported, which is why re-importing felt like the fix: it was not, because the row already exists and an insert on an existing id does nothing while reporting success. The importer now reads the product id out of the path, and re-uploading the same export corrects a label it got wrong before (it will never overwrite a real product with "other", and it leaves the pool name, rate and maturity date alone \u2014 without the pools file those arrive empty). For the rows already in the database there is server/scripts/reimport-product-investments.cjs, which surveys one product before it writes anything: it separates the investments that are genuinely absent from the ones that are merely mislabelled, refuses any record whose pool or investor is not in the database rather than inventing a rate and a maturity date, and skips an investment already there under a different id. Note that the POOL may still be labelled "other" too, and rollovers match on product_type alone \u2014 that is a separate fix, under Pools.',
          where: 'Admin console \u2192 Settings \u2192 Data Migration to re-upload an export. The survey is a command-line tool: ask whoever has the database URL to run it. Pool labels: Admin console \u2192 Pools \u2192 the remap panel.' },

        { id: 'ANN-2026-EIF-MINIMUM-100K', area: 'admin', icon: 'fa-graduation-cap',
          title: 'Ethical & Interest-Free takes R100\u00a0000 \u2014 the courses said R500',
          body: 'All three EIF structures take the same R100\u00a0000 minimum. The three product courses were written when they were R500 (Murabaha), R1\u00a0000 (Ijara) and R2\u00a0500 (Mudarabah), the products were corrected, and the training went on teaching the old figures \u2014 in the terms list, in the key points, and as the CORRECT ANSWER to four quiz questions. So anyone who passed those quizzes was certified on a figure a client could not invest, and may have quoted it. The courses are corrected and the three modules that carried the figure have been rewritten in place, not just in the seed, so staging and production see it too. Two things that leaned on the minimums differing are rewritten rather than renumbered: Murabaha is the entry point on its six-month term and lowest risk, not on being cheapest; and the worked platform-fee example now reads R100\u00a0000 invested, R1\u00a0000 fee, R101\u00a0000 out of the wallet. Scores stand \u2014 the figure does not. Worth asking anyone who has pitched EIF since whether a R500 minimum was ever mentioned.',
          where: 'Staff portal \u2192 My Courses \u2192 the three Ethical & Interest-Free product courses. The live minimum is on each product under Products in the admin console.' },

        { id: 'ANN-2026-SUPPORT-NUMBER-0722269415', area: 'both', icon: 'fa-phone',
          title: 'Support WhatsApp number changed to 072 226 9415',
          body: 'The support number is now 072 226 9415. Every WhatsApp link on the landing page, the client portal and the app points at it \u2014 the footer link, the floating button, both places in the app shell and the portal\u2019s support panel. The previous number, 079 111 5476, is no longer monitored, so anything still pointing at it reaches nobody. The number is written once in server/scripts/check-support-number.cjs and that check rewrites every link from it, which is why there is no sixth place to forget.',
          where: 'Landing page footer and the floating WhatsApp button; client portal \u2192 Support; and the app\u2019s support panel. The previous notice about 079 111 5476 is left as it was \u2014 it is a record of what the number was then.' },

        { id: 'ANN-2026-SUPPORT-NUMBER', area: 'both', icon: 'fa-phone',
          title: 'Support WhatsApp number changed',
          body: 'The support number is now 079 111 5476. Every WhatsApp link on the site, the portal and the app points at it.',
          where: 'Landing page footer and floating button, and the portal\u2019s support panel.' },
        { id: 'txn-actor-2026-11', area: 'admin', icon: 'fa-fingerprint',
          title: 'Every money movement now says who made it',
          body: 'A transaction row recorded what moved, to whom and when \u2014 and never who did it, so a credit a staff member made read exactly like one the client made themselves. Every movement now carries the person or the job behind it: a client acting on their own account, a named staff member with the address they acted from, or the automated job that ran. It shows under the date on each row, in orange when it was one of us. Rows written before this carry nothing and say nothing rather than guessing. Clients never see our names or addresses on their own statements \u2014 only whether a movement was theirs, ours, or automatic.',
          where: 'Transactions \u2014 under the date on every row. Also on an investor\u2019s Transactions tab.' },
        { id: 'incidents-2026-11', area: 'admin', icon: 'fa-heart-pulse',
          title: 'The dashboard now tells you what is broken',
          body: 'Every error used to go to a server log nobody watches, which meant the first person to know a payout had failed was the client whose money had not arrived. Errors are now recorded, folded so one fault in a loop is one line with a count, and shown at the top of the dashboard. Separately, every unattended job writes a heartbeat: a job that simply STOPS running throws nothing and logs nothing, so the only sign is a heartbeat that stopped arriving, and that now raises an alert of its own. Mark something \u201cDealt with\u201d and it goes away \u2014 and comes straight back if the same fault happens again. Set OPS_ALERT_EMAIL on the server to be emailed the first time something breaks instead of waiting until somebody opens this page.',
          where: 'Dashboard \u2014 at the top, above the figures. Empty and invisible when nothing is wrong.' },
        { id: 'stokvel-autopay-2026-11', area: 'both', icon: 'fa-bolt',
          title: 'A stokvel contribution can now collect itself',
          body: 'A stokvel is a group of people paying a fixed amount on a fixed day, and every one of them had to remember to do it by hand \u2014 so most of what the arrears screen shows is friction rather than anybody refusing to pay. A member can now switch on automatic payment and their contribution is taken on the day it falls due. It uses the wallet first and only charges the card already on their main account for what the wallet cannot cover, so nobody pays a gateway fee on money they already had. A declined card still pays whatever the wallet holds, as a part payment, rather than leaving them further behind. After three declines we stop trying and tell them. Nobody can switch it on for anybody else \u2014 it is each member\u2019s own card and their own decision.',
          where: 'Portal \u2192 switch into the stokvel \u2192 Contributions, under what you owe. Only shown to members who have a card on file.' },
        { id: 'card-reversals-2026-11', area: 'admin', icon: 'fa-rotate-left',
          title: 'A disputed or refunded card payment is no longer invisible',
          body: 'The Paystack webhook handled successful charges and ignored everything else, so a dispute or a refund meant Paystack took the money back from us while the client\u2019s wallet still showed the credit. Every disputed payment is now recorded and acted on: what the wallet still holds is taken back, and anything that cannot be is raised on the dashboard saying exactly where the money went. MONEY IS NEVER CLAWED BACK OUT OF A STOKVEL \u2014 by then it has been shared across the whole group, so taking it back would take it from members who did nothing; the alert names the group and leaves it to you. And every new dispute is surfaced even when recovery went perfectly, because a dispute nobody answers is awarded against us by default. Separately, the gateway\u2019s books and ours are now compared every morning for the day before, which catches a charge taken and never credited, or a credit standing against a charge Paystack no longer has.',
          where: 'Dashboard \u2014 under Needs attention. Disputes appear as warnings, anything unrecovered as critical.' },
        { id: 'account-closure-2026-11', area: 'both', icon: 'fa-door-closed',
          title: 'Closing an account now checks what the client still has here',
          body: 'The POPIA deletion endpoint checked a typed confirmation and anonymised, looking at nothing else \u2014 so somebody could close an account with money in the wallet, investments still running, or a stokvel that still owed them their share. Those investments matured into a wallet belonging to \u201cDeleted User\u201d that nobody could sign in to. Worse, a CHAIRPERSON could close their account and leave the whole stokvel held under an anonymised record. Closure is now refused until each of those is settled, and the client is shown the list before they type anything, with what to do about each one. Closing also deletes any card on file and switches off every automatic payment, because charging a card on behalf of somebody who asked to be forgotten would be indefensible. Separately: the portal\u2019s own delete button had never worked \u2014 it called the wrong method, quietly filed a support ticket, and told the client their account had been deleted when it had not.',
          where: 'Portal \u2192 Profile \u2192 Close My Account. Staff see nothing new; this is a client-side gate.' },
        { id: 'money-format-2026-11', area: 'both', icon: 'fa-money-bill-wave',
          title: 'Money is now written the South African way everywhere',
          body: 'The portal and the admin console formatted amounts in American \u2014 R170,000.00 \u2014 while every statement, tax certificate and generated document used R 170 000,00. The same balance in two notations depending on whether somebody was looking at the screen or at the PDF of the screen. In South Africa the comma is the DECIMAL separator, so R170,000.00 is genuinely ambiguous to the person reading it. One formatter now serves all 516 places that write an amount, thousands are grouped with a non-breaking space so a printed figure never breaks across two lines, and the abbreviated tiles read R61,1M to match. Nothing about the figures changed \u2014 only how they are spelled.',
          where: 'Everywhere an amount appears. Compare any screen with the statement for the same period \u2014 they now read identically.' },
        { id: 'cdn-resilience-2026-11', area: 'both', icon: 'fa-chart-pie',
          title: 'A failed chart no longer takes the dashboard down with it',
          body: 'The portal loads its chart library from an external CDN, and twenty-four of twenty-six chart calls assumed it had arrived. On a weak mobile connection it sometimes had not \u2014 and the resulting error happened INSIDE the data load, so the whole dashboard failed: balances, investments, activity, all of it. The client was then told \u201cServer is waking up, this can take up to 30 seconds\u201d, which was false; the server was answering fine. Every chart now goes through one guarded call, so a missing library puts a line where the picture would be and nothing else is affected. The slow-load message no longer claims to know why it is slow, because most of the time the answer is the client\u2019s signal, not our server.',
          where: 'Nothing to do \u2014 but if you ever see \u201cThis chart could not load\u201d on a dashboard, that is this working, and the figures beside it are still correct.' },
        { id: 'fee-reversal-2026-11', area: 'admin', icon: 'fa-rotate-left',
          title: 'A platform fee can now be given back \u2014 as cash, or as more investment',
          body: 'The 1% is charged when an investment is placed and there was no way to undo it, so a fee charged in error or a goodwill gesture meant a manual wallet credit with a note \u2014 a figure typed into a balance with nothing tying it to the fee it cancelled. Open any investment and the platform fee now sits in its own panel with two choices. BACK TO THE WALLET is cash the client can withdraw today. ADD IT TO THE INVESTMENT makes it principal: the client earns the pool rate on it for the rest of the term and it matures with the rest, which is worth more to them. The screen shows what the investment would become before you commit. A reason is required and is recorded against the reversal; it can only be done once; a fee charged against a sub-account goes back to THAT wallet, and a stokvel\u2019s is shared across its members. A finished investment can only take the wallet option, and the screen says so rather than offering a button that fails.',
          where: 'Investments \u2192 open one \u2192 the Platform Fee panel, under At Maturity.' },
        { id: 'maturity-report-refresh-2026-11', area: 'admin', icon: 'fa-rotate',
          title: 'The pool maturity report can now be brought up to date',
          body: 'The report opens in its own window and its figures are a snapshot taken when you ran it. Change a maturity instruction, post a pool\u2019s return or cancel an investment, and the report still open on your other screen was quietly out of date \u2014 which matters, because it is the document you reconcile a bank file against. It now carries a REFRESH button and says plainly in its header what time its figures were read, so you can see at a glance whether you are looking at something stale. Refreshing rewrites the same window rather than opening a second report, so there are never two on screen with no way to tell which is current. If it cannot refresh \u2014 usually because the admin console window has been closed \u2014 it says so in the report itself and tells you what to do, rather than looking like a button that did nothing.',
          where: 'Pools \u2192 open a pool \u2192 Maturity report. The Refresh button is in the dark bar at the top, beside Print.' },
        { id: 'groups-naming-2026-11', area: 'both', icon: 'fa-people-group',
          title: 'A stokvel is now called a GROUP on screen \u2014 the same feature, a wider name',
          body: 'Everything a stokvel does is unchanged; what it is CALLED has changed. \u201cStokvel\u201d is the word 11.5 million South Africans use, and it is one of several \u2014 umgalelo, gooi-gooi, motshelo, mohodisano, society. A Xhosa umgalelo and a KZN burial society are the same product to us and some of them do not call themselves stokvels, so a name that only says \u201cstokvel\u201d turns those groups away at the door. On screen it is now a GROUP, described in full as an INVESTMENT & SAVINGS GROUP, and the word STOKVEL is kept in the copy wherever it helps somebody recognise what this is \u2014 the account-type picker still reads \u201ca stokvel, umgalelo, motshelo, society or any group that saves together\u201d, and svcapital.co.za/stokvels.html is unchanged, because that is the term people search for. The sidebar item, the account cards, every message and every email now say GROUP. Nothing moved, no data changed, no API changed: an existing stokvel account is the same account under the same registration number.',
          where: 'Admin \u2192 Groups in the sidebar (it was Stokvels). Portal \u2192 Accounts \u2192 Add Account \u2192 Investment & Savings Group, and the group switcher in the sidebar for anyone who is in one.' },
        { id: 'switch-minimum-2026-11', area: 'both', icon: 'fa-filter',
          title: 'A client switching at maturity is now only shown products they can actually buy',
          body: 'The \u201cSwitch to Product\u201d list was every product that had a pool ROW, and it consulted neither of the two things that decide whether the switch can happen. It ignored whether the pool was still OPEN, so a product whose last pool closed months ago was offered as somewhere to put money \u2014 while the form\u2019s own note said nothing else was open. And it ignored the pool MINIMUM: a client with R2 000 maturing was shown a product that will not take less than R10 000, chose it, saved the instruction without a word of complaint, and found out only when the money landed somewhere else. The list now holds only destinations the amount can actually reach, with each product\u2019s minimum printed beside it, and it says how many were left out and what the next one up costs \u2014 a short list that explains itself rather than looking like a fault. ON CUSTOM SWITCH THE LIST FOLLOWS THE CASH as the client types it, because the destination is bought with what is LEFT after their payout. On a pool-wide instruction it is held to the SMALLEST investment in the pool, since the amount is applied to each one separately. The minimum used is the product\u2019s cheapest open pool, which is CLAUDE.md\u2019s rule that a minimum belongs to the pool rather than the product. STAFF ARE NOT FILTERED and the server does not refuse them \u2014 you may know what the threshold does not, like a larger pool opening next week. ONE THING STILL OUTSTANDING: the maturity engine itself does not check the minimum when it places the money, so an instruction that was valid when it was saved can still land in a dearer pool. Flag it if you see it.',
          where: 'Portal \u2192 Investments \u2192 open one \u2192 Maturity Instruction \u2192 Switch Product or Custom Switch. Also on the pool-level card. Admin \u2192 Investments \u2192 open one still lists every product, on purpose.' },
        { id: 'fee-pool-column-2026-11', area: 'admin', icon: 'fa-percent',
          title: 'The fee report now says which pool each fee was charged against',
          body: 'The Pool column on Platform Fees was a dash on EVERY line. transactions has carried investment_id and pool_id for as long as the fee has existed and the fee written at investment time filled neither of them, so the only trace of what a fee was for was its reference \u2014 and totalling a month\u2019s fees by pool meant reading an investment id out of a string by eye. Both write paths now set the columns, and the fees ALREADY RECORDED have been linked back to their pools from that reference, so the column is populated for history as well as for new fees. The CSV export carries it too. A DASH STILL MEANS SOMETHING and it now says what: \u201cNot charged to a pool\u201d. That is the honest answer for a gateway fee on a deposit or a fee on a manual credit \u2014 those were never charged against a pool, and they still belong in the total. TWO OTHER CORRECTIONS ON THE SAME SCREEN. The amount now reads as NEGATIVE, as a fee must everywhere it appears; it was printed in red without a minus, and red is a colour, not a sign. The CSV was unsigned too and now matches the table it came from. And the subtitle said the 1% is \u201cdeducted on each investment\u201d, which is the opposite of what happens: it is charged ON TOP, so the full amount a client enters reaches the pool.',
          where: 'Analytics \u2192 Platform Fees \u2192 the Fee Transactions table, and the CSV export beside it.' },
        { id: 'fees-by-pool-2026-11', area: 'admin', icon: 'fa-layer-group',
          title: 'Fees by Pool \u2014 the view a month is reconciled against',
          body: 'Now that every fee says which pool it was charged against, the Platform Fees screen carries a FEES BY POOL table: one row per pool with the number of fees, the total, and its share of the period, biggest first. It is grouped on the server over EVERY fee in the period rather than summed from the list below it \u2014 that list stops at 500 rows, so on a busy month a table built from it would have shown a total that quietly disagreed with the headline figure beside it. Fees charged to no pool are a row of their own rather than left out, for the same reason: a gateway fee or a fee on a manual credit is money we charged, and dropping it would make the column stop adding up. THE FOOTER SAYS WHETHER IT TIES to the total above, in words, and says so in amber when it does not \u2014 a reconciliation view that is quietly short is worse than one that admits it. There is a CSV export beside it with the same figures, shown positive because it is money collected rather than a line on somebody\u2019s statement.',
          where: 'Analytics \u2192 Platform Fees \u2014 between the Top Investors panel and the Fee Transactions table.' },
        { id: 'ai-failure-message-2026-11', area: 'admin', icon: 'fa-robot',
          title: 'A failed AI generation now says what went wrong and who can fix it',
          body: 'Generating a course when the AI account had run out of credit put the provider\u2019s raw JSON on screen \u2014 a 400 with an error object, a request id and a link to a billing page the reader has no account on, because the key is SV Capital\u2019s rather than theirs. The remedy was in there and almost nobody would find it. Every way the AI service can refuse us is now a sentence naming what happened and who can act: out of credit, a rejected key, rate limiting, overload, or an error of their own. The provider\u2019s own words and the request id still go to the SERVER LOG, which is what anyone debugging actually needs. AN EMPTY ACCOUNT OR A BAD KEY IS ALSO RAISED AS A CRITICAL INCIDENT on the dashboard, because nobody can press through those \u2014 and the quiz backfill now STOPS on one instead of spending the rest of the list on calls that cannot work. A message a route wrote itself, like the one after three retries on an overloaded model, is left in its own words. SAME TREATMENT ON DOCUMENT EXTRACTION, all three of its paths.',
          where: 'Team \u2192 Training \u2192 Generate Course, and PE \u2192 document extraction. If you see \u201cThe AI service is out of credit\u201d, that is an Anthropic account balance \u2014 top it up and generate again.' },
        { id: 'income-settlement-guard-2026-11', area: 'admin', icon: 'fa-file-invoice-dollar',
          title: 'A matured investment coming back can no longer be counted as income on a tax document',
          body: 'A CLIENT FOUND THIS DURING A SARS VERIFICATION. Their Investment Income Reference showed R1 631,18 under Returns Realised at Maturity and R678,00 under Returns Credited, and they asked whether the two overlapped. They did. One ledger row \u2014 dated the day after an investment matured, described \u201cPAYOUT\u201d \u2014 was R600,00 of their own capital plus the R78,00 return on it, recorded under an income type; and that R78,00 was already inside the R1 631,18. Adding the two figures, which is the obvious thing to do, would have declared R600 of the client\u2019s own money as earnings and counted the R78 twice. THE DOCUMENT NOW CATCHES IT. Any income-typed entry whose amount equals a matured investment\u2019s capital PLUS its realised return, at that investment\u2019s maturity, is taken out of Returns Credited. NOTHING ABOUT IT IS SHOWN TO THE CLIENT: the document goes to SARS with their return, and a notice about an SV Capital data defect on it raises a question they cannot answer and did not ask. You are told instead \u2014 see the incident below. The rule is drawn tight on purpose: genuine interim income is a fraction of the capital and can never equal capital plus return, and an investment whose return has not been posted matches nothing at all, because excluding real income would make a client UNDER-declare. It also raises an incident, since one mis-typed row keeps producing confused clients until the transaction type is corrected to \u201cpayout\u201d. If you see that incident, fix the row and reissue the document.',
          where: 'Clients \u2192 open a client \u2192 Documents \u2192 Investment Income Reference, and the client\u2019s own copy in the portal. Nothing marks the adjustment on the document itself \u2014 look for the incident on the Dashboard.' },
        { id: 'settlement-retype-tool-2026-11', area: 'admin', icon: 'fa-screwdriver-wrench',
          title: 'And a tool to correct those mis-typed rows in the ledger itself',
          body: 'The guard makes the tax DOCUMENT honest. This makes the LEDGER right, so the row stops needing to be explained: server/scripts/fix-income-typed-settlements.cjs retypes an income row that is really a matured investment coming back. IT IS NOT A ONE-LINE UPDATE, and the reason matters. cashMovement signs a row by its type and the lists are not symmetrical \u2014 `interest` and `payout` are both cash CREDITS, but `return` has NO cash effect at all. So interest\u2192payout moves nothing, while return\u2192payout turns a row that counted for nothing into a credit and moves that investor\u2019s derived balance UP by the amount. That is almost certainly a correction, because the money did reach the wallet, but it is client-visible. So the script sorts candidates into three piles: CASH-NEUTRAL, applied with --apply; BALANCE-SHIFTING, which additionally needs --allow-balance-shift and prints the change per investor first; and SKIPPED, where another row already credits that money and retyping would count it twice \u2014 never written under any flag. IT PREVIEWS BY DEFAULT and writes nothing without --apply, and --investor=<id> confines it to one account. Every row it changes keeps a note saying what was changed and why. After running it, reopen the client\u2019s Investment Income Reference \u2014 it is built from live data, so reopening is the reissue.',
          where: 'Run from the server: DATABASE_URL=\u2026 node server/scripts/fix-income-typed-settlements.cjs. Add --investor=<id> to scope it, then --apply. Read the preview before you write.' },
        { id: 'explain-ledger-gap-2026-11', area: 'admin', icon: 'fa-magnifying-glass-dollar',
          title: 'When a statement says the balances do not tie, you can now ask WHY',
          body: 'A client asked us to explain a R33 237,71 opening balance discrepancy flagged on their statement, and nobody could \u2014 the statement states the SIZE of the gap and not its cause. server/scripts/explain-ledger-gap.cjs decomposes it. FIRST, WHAT THE NUMBER IS: the gap is the wallet less the cash effect of the WHOLE ledger. The period cancels out of the arithmetic, so it is one fact about the account and not an artefact of the dates on the statement \u2014 running a different period gives the same figure. A positive gap means the ledger UNDER-accounts: the wallet holds more than the history explains. THEN WHERE IT COMES FROM. (1) A reinvestment whose paired matured_funds credit was never written. The pair is a bookkeeping device \u2014 matured money arrives and is spent in the same breath \u2014 so the debit alone leaves the ledger short by the whole amount, once per rollover, which compounds on an account that has been rolling over for years. The tool counts these exactly, names each by reference, and quotes what POST /api/admin/backfill-matured-funds would close. (2) Rows carrying no cash effect, by type. REPORTED, NEVER COUNTED: `return` is an accrual by design, and calling a genuine accrual cash would invent money. (3) Whatever is left is called UNEXPLAINED rather than folded into the other two \u2014 usually a wallet that moved with no row written, which nothing can name from the ledger alone. IT IS READ-ONLY and contains no write of any kind; every remedy is a separate, deliberate step.',
          where: 'Run from the server: DATABASE_URL=\u2026 node server/scripts/explain-ledger-gap.cjs --investor=<id>. With no --investor it lists every account that does not tie, worst first.' },
        { id: 'app-document-fixes-2026-11', area: 'portal', icon: 'fa-mobile-screen',
          title: 'Four faults a client reported from the app \u2014 and only one of them was an iOS fault',
          body: 'PRINT / SAVE PDF DID NOTHING. Opening a document asked for a pop-up window first and only fell back to the full-screen viewer when the browser refused. In the packaged app the WebView does not refuse \u2014 it hands back a window the client never sees \u2014 so the fallback never fired and the button looked dead. The app now goes straight to the viewer, which is also where the Save-to-Files share sheet lives. INVESTMENT INCOME CERTIFICATES DID NOT DOWNLOAD. Those buttons called a SECOND certificate built in the browser, which ended in a file download the WebView ignores \u2014 so it made a PDF and dropped it. Worse, it reported only returns CREDITED and left out returns realised at maturity, which for most clients is all of their income. They now open the same Investment Income Reference the admin console produces. THE EARN REWARDS STATS WERE BLANK. Five white cards with a coloured bar and no text: the row was restyled as a dark panel with white text and the cards were never stopped from being white. Reported as iOS; it rendered identically in every browser. THE PUSH NOTIFICATIONS SWITCH WAS A CIRCLE. A 44px minimum-tap-target rule written for text checkboxes also matched the switch and stretched its 24px track into a blob. It keeps its 44px tap target \u2014 the rule\u2019s purpose \u2014 without being stretched. THAT ONE WAS GENUINELY iOS-ONLY: the rule uses :has(), which an older Android WebView ignores.',
          where: 'The app: any document \u2192 Print / Save PDF; Profile \u2192 Monthly Statements \u2192 Investment Income Certificate; Earn Rewards; Profile \u2192 Push Notifications. Clients need the new build \u2014 the service-worker cache is bumped, so it arrives on next launch.' },
        { id: 'investor-type-2026-11', area: 'admin', icon: 'fa-user-tag',
          title: 'A client now says what KIND of client it is',
          body: 'The console could tell you a client HAD a trust \u2014 entities live as sub-accounts beneath somebody \u2014 but never that the client WAS one, because investors held a natural person and nothing else. There is now an INVESTOR TYPE on every client: Individual, Business, Trust or Group. It shows as a column in the clients list, as a row in the client detail, and it is editable under Edit Profile. THE IMPORT HAD THE ANSWER ALL ALONG. The Firebase export carries a field called investorType and the migration never read it \u2014 it maps name, surname, kycStatus, status and a dozen others, and that one fell on the floor. It is now read and mapped, and it understands the spellings another system would use (COMPANY, PTY_LTD, NATURAL_PERSON, inter vivos trust, STOKVEL and so on). A VALUE IT DOES NOT RECOGNISE IS LEFT UNSET AND NAMED IN THE IMPORT OUTPUT, never guessed: calling an unknown \u201cIndividual\u201d would turn an imported trust into a person silently and permanently, and the next FICA run would verify it as one. For the same reason the column has NO DEFAULT \u2014 existing clients read \u201cNot set\u201d until somebody says, rather than all being called individuals by a single migration. New signups are recorded as Individual, because that form signs up a person. WHY NOW: FICA verifies a person against Home Affairs, a company against CIPC and a trust against its deed and trustees, so the Datanamix integration needs to know which it is looking at.',
          where: 'Clients \u2014 the new Type column, and inside a client: Investor Type above Risk Profile. Change it with Edit Profile. Anything reading \u201cNot set\u201d has never been classified.' },
        { id: 'investor-type-filter-2026-11', area: 'admin', icon: 'fa-filter',
          title: 'Find clients by type \u2014 and fill in the types the import already knew',
          body: 'The Type column arrived with most of the book reading \u201cNot set\u201d, which is the honest answer and not a useful one. Two things close that gap. A FILTER, beside Status and KYC on the clients list: Individual, Business, Trust, Group, and \u201cNot set\u201d as a choice of its own \u2014 which is the one that matters, because an unclassified client is what both an unmapped import and an untouched legacy client look like, and you cannot work through a list you cannot isolate. The choice survives a reload like the other filters do. A BACKFILL that reads the Firebase export and writes that one column. The export has carried investorType all along; re-running the whole migration WOULD set it, and would also rewrite names, phone numbers, ID numbers, addresses, KYC and FICA statuses, risk profiles and notes from a file that predates every correction staff have made since the import \u2014 on every client, to fill in one field. This reads the same users.json and writes investor_type and nothing else. It PREVIEWS by default and writes nothing without --apply. It NEVER GUESSES: a spelling the mapper does not recognise is listed by name and skipped, with the file to add it to. It DEFERS to the console: a type somebody has already set by hand is left alone and the disagreement is reported, unless you pass --overwrite. And it is one transaction, so the book is never half-classified. ALSO ON EVERY ROW: the kinds of sub-account that client has actually opened, as pills under the type badge. That is a different fact and sits beside it \u2014 an Individual may hold a trust and a group, a Business client may hold none at all. One says what the client IS, the other what they have opened.',
          where: 'Clients \u2014 the Type dropdown beside Status and KYC; pick \u201cNot set\u201d to see what is still unclassified. The pills under each type badge are that client\u2019s sub-accounts. The backfill runs from the server: DATABASE_URL=\u2026 node server/scripts/backfill-investor-types.cjs (add --apply to write).' },
        { id: 'investor-export-live-2026-11', area: 'admin', icon: 'fa-file-csv',
          title: 'The clients CSV showed R0,00 invested for clients holding real money',
          body: 'Reported on Puno Stokvel Association, CODE NXT Stokvel, Junior Ramela Burial Aid and Tshegofatso Burial Society: the exported file did not reflect their invested or active funds. IT EXPORTED investors.total_invested, a running total kept BY HAND and not kept by every path that creates an investment. From the client\u2019s own wallet it is kept. FROM A SUB-ACCOUNT WALLET IT IS NOT \u2014 the increment goes to the sub-account\u2019s own column and the client\u2019s is never touched. A ROLLOVER AT MATURITY DOES NOT TOUCH IT AT ALL \u2014 the nightly engine writes the investment and leaves the column behind. Recurring investments do keep it. So the column drifts, permanently and in one direction, and it drifts most for the clients who invest through a sub-account AND roll over, which is exactly what a stokvel or a burial society does. Reproduced against the live code before fixing: an investment of R50\u00a0000 placed from a sub-account leaves the client\u2019s recorded total at zero. THE SCREEN WAS ALWAYS RIGHT \u2014 the clients table counts the investment rows \u2014 which is why the file and the page beside it disagreed. THE EXPORT NOW COUNTS THE ROWS, through the same function the table uses, so the two cannot disagree again. New columns: ACTIVE INVESTED (the live position, including anything invested through the client\u2019s sub-accounts), ACTIVE INVESTMENTS and TOTAL INVESTMENTS as counts, and INVESTOR TYPE. The hand-kept figure is still exported as RECORDED LIFETIME INVESTED, renamed so nobody mistakes it for the position \u2014 note it is a lifetime total that is never reduced at maturity even where it is accurate. WORTH SOMEBODY LOOKING AT: that same column is what IFA commission is worked out from.',
          where: 'Clients \u2192 Export. Compare Active Invested against the Portfolio column on screen \u2014 they are now the same number from the same code.' },
        { id: 'client-type-filter-subaccounts-2026-11', area: 'admin', icon: 'fa-filter-circle-xmark',
          title: 'Filtering clients by type now filters the sub-account rows too',
          body: 'The clients list shows sub-account rows beneath the investors, and those rows ignored every dropdown \u2014 the code said so in as many words. So filtering the list to GROUP showed the group clients and then every trust, business and minor sub-account on the platform underneath them. A list that shows everything is not a filtered list. Now a sub-account shows only when its own kind matches the type chosen: Group shows the stokvel sub-accounts, Business the businesses, Trust the trusts. A kind with NO investor-type equivalent \u2014 a minor\u2019s account \u2014 is hidden while a type filter is on and appears under \u201cNot set\u201d, because it is not a business, a trust or a group, and calling it an Individual would be exactly the guess the investor type exists to refuse. Individual therefore shows no sub-accounts at all: no sub-account kind is a natural person. WITH NO TYPE CHOSEN NOTHING CHANGES \u2014 every sub-account still shows, and status, KYC and province still do not filter them, because those belong to the parent client and not to the sub-account. The kind is matched through the labels both sides already use, so there is no third table mapping a stored \u201cstokvel\u201d to a \u201cGroup\u201d and nothing to fall out of step when a kind is added.',
          where: 'Clients \u2192 the Type dropdown beside Status and KYC. Pick Group to see the investment groups and their group sub-accounts only.' },
        { id: 'facility-target-cover-2026-11', area: 'admin', icon: 'fa-bullseye',
          title: 'The facility now answers the question that matters: does it earn its target?',
          body: 'The capital in the Grain Co facility came from the SHORT-TERM INVESTMENT, where investors are on a target of 8% every five months. So the useful question is not what the facility earned but whether it earned its keep, and the report now answers it. AGAINST THE TARGET shows the whole-period target on our capital, the pro-rata target for the days elapsed, what we have actually earned, and whether that is ahead or behind \u2014 with the cover stated two ways, because they answer different questions: how far ahead of the target TO DATE, and how much of the WHOLE five months is already earned. As at today, the facility has earned more than the entire five-month target in a fifth of the period. IT IS A TARGET, NOT A LIABILITY, and that governs every word on the panel: ahead and behind, surplus and shortfall \u2014 never owed, due or arrears. Being behind a target is a fact to act on; it is not a debt the facility carries and it is not a provision. AND IT IS COVER ON THIS FACILITY\u2019S CAPITAL ONLY. The short-term book is much larger and deployed in other places too, so the panel names the capital the figure was computed on and says in as many words that it is not cover for the product. Reading it as cover for the product would be the same mistake as reading the facility\u2019s 7% trading margin as our return. THE ARITHMETIC: pro rata on days against a period measured in CALENDAR MONTHS from the day our capital went in \u2014 not a monthly rate compounded, because 8% over five months is one rate over one period and compounding 1.6% a month would invent a target nobody set. Past the end of the period the target is the whole target and no more. The start date is the earliest deposit STILL IN; money taken back out does not pull it earlier. If the target rate, the period, our capital or the start date is missing, the panel says which one rather than showing a figure resting on a guess \u2014 and where the start date is stood in for by the first load, it says so.',
          where: 'Fund Console \u2192 Short-Term Loans \u2192 Trading Facilities \u2014 the Against the target panel, above Tons and timing. The 8% and the 5 months are fields on the facility, so a change to the product\u2019s target is an edit and not a deploy.' },
        { id: 'facility-metrics-2026-11', area: 'admin', icon: 'fa-clock-rotate-left',
          title: 'The facility report re-reads itself, and now says tons and timing',
          body: 'TWO CHANGES. FIRST, IT NO LONGER WAITS TO BE ASKED. The report only moved when somebody pressed Re-read, which is the wrong default: a report nobody has refreshed is not neutral, it is wrong, and wrong in the direction of looking finished. The sheets are now re-read every six hours. The button stays, because a person about to change what the fund reports wants to see what would change first; the schedule has nobody to show that to, so it applies, and it writes an audit row only when something actually moved so the runs that changed a figure are the ones in the log. It goes through the watched-cron wrapper, so a schedule that quietly stops being scheduled raises an incident rather than producing a stale screen that looks correct. SECOND, THE OPERATING SHAPE. Tons funded to date, split into settled and still out \u2014 counted when the load is BOUGHT, because that is when the money goes out, not when the buyer pays. The average buyer repayment period, which is the facility\u2019s real working-capital cycle and how long our money is tied up in a load. The lag from the buyer paying to Pool A being paid out. How long the unpaid loads have been outstanding, with THE OLDEST ONE NAMED rather than averaged away, because that is the one worth asking about. Our margin per ton and per settled load. EVERY AVERAGE CARRIES THE NUMBER OF LOADS BEHIND IT AND THE RANGE: an average over three loads is not an average, and a bare figure on a fund screen gets read as settled fact. An average with nothing behind it shows a dash, never \u201c0 days\u201d, which would read as the buyer paying instantly. A load with no tonnage on the sheet is counted and said, so the total is never read as complete when it is not. AND THE FACILITY\u2019S OWN TRADING IS KEPT APART: what it paid for maize, its gross margin on cost, its largest single load \u2014 under a heading that says not our money, because the facility\u2019s 7% margin on cost and our return on capital differ by more than tenfold and conflating them is the most misleading thing this report could do.',
          where: 'Fund Console \u2192 Short-Term Loans \u2192 Trading Facilities \u2014 the Tons and timing panel. The screen says when the sheet was last read and that it re-reads every 6 hours.' },
        { id: 'trading-facility-grainco-2026-11', area: 'admin', icon: 'fa-wheat-awn',
          title: 'The Grain Co maize facility now reports in the console \u2014 our share of it, load by load',
          body: 'Capital from the SHORT-TERM INVESTMENT is placed in Grain Co\u2019s maize facility, and the only record of what it earns was a spreadsheet. It is now a screen. WHY IT IS NOT A LIST OF LOANS: Grain Co buys a load of maize for around R120\u00a0000, sells it, and the MARGIN is split between two pools by their capital on the day the load was bought \u2014 then Pool A\u2019s share is split 60/40 between Grain Co and us. None of that R120\u00a0000 principal is ours. Sixteen loads written as loan rows would have reported R1,9 MILLION deployed against capital at risk of R141\u00a0990, which is why facilities and their loads have their own tables and nothing is written into the loan book. EVERY LOAD SHOWS OUR SHARE. The facility\u2019s own gross margin sits beside it, labelled as not ours, because it is the figure somebody would otherwise read as a return and because without it the report cannot be checked against the sheet. A LOAD THE BUYER HAS NOT PAID FOR SHOWS A DASH, NEVER R0,00 \u2014 margin is split only on payment, and most of the facility at any moment is simply not due yet; zero would read as a trade that earned nothing. THE SHEET\u2019S OWN ARITHMETIC IS CHECKED, against its Pool A margin rather than its printed pool percentage: that percentage is displayed to one decimal and computed at full precision, so re-deriving from what is printed flagged four live loads as wrong by cents. A verification that cries wolf is the one somebody turns off. A load whose share does not tie is reported WITH the discrepancy and still imported, never silently dropped, and a load that disappears from the sheet is reported and kept, because a row vanishing from somebody else\u2019s spreadsheet is not authority to drop what we have reported. IT PREVIEWS: Check for changes says what a re-read would alter and writes nothing. AND IT DRIVES NO PAYOUT. The margin is what BACKS what short-term investors are paid; it is not fed into NAV or into any payout, which run on the product\u2019s contracted rate. Reconciling the two is a separate, deliberate step.',
          where: 'Fund Console \u2192 Short-Term Loans \u2192 Trading Facilities. Re-read the sheet there; the spreadsheet URL and our 40% share are stored on the facility, so a republished or re-tabbed sheet is a field to edit, not a deploy.' },
        { id: 'stokvel-founding-mandate-2026-11', area: 'portal', icon: 'fa-pen-nib',
          title: 'A group now sets its own signing rules \u2014 staff no longer type the first mandate',
          body: 'Changing a mandate was already a vote. The FIRST one was a staff job, because the argument that makes the vote safe collapses there: a mandate change is safe because the signatories approving it could already move the money, and a brand-new group HAS no signatories, so nothing bounds whoever sets it. Staff therefore captured it against the group\u2019s constitution \u2014 safe, and a queue, and the thing that stopped a committee running its own group. SO THE CHECK IS NOT A VOTE. IT IS CONSENT AT THE POINT OF JOINING. Nobody\u2019s money is in a group until they accept an invitation, and the invitation now carries the rules in full: how many signatories must approve before money leaves, how the pot divides, any date the money is locked until, and whether that person is being asked to sign. The founder sets the rules when the group is created; everybody else agrees to them by joining a group whose rules they were shown, which is how a stokvel adopts a constitution at its first meeting. The rules are in the email AND the SMS, because for many members the SMS is the only one they read. AN INVITATION STILL CONFERS NOTHING \u2014 Terms 26.3 says it cannot. It carries a NOMINATION, which is only disclosure, and the person becomes a signatory by confirming it themselves after they have joined. Nothing anybody else does makes somebody a signatory. ONCE ENOUGH HAVE CONFIRMED, the rules come into force and the setup window shuts PERMANENTLY \u2014 deliberately a stamp and not a count, because a count would reopen the moment a signatory left the group, and the chairperson could then nominate a replacement who confirms themselves in, appointing a signatory with no vote. From then on every change is a vote, as before. Also fixed: the invitation email\u2019s plain-text version told everybody to \u201csign in\u201d, including the people with no account \u2014 who are most of its recipients and the whole reason it is sent.',
          where: 'Sub-accounts \u2192 Create \u2192 Stokvel asks for the signing rules. Inside a group: Approvals, at the top, shows where it stands and carries the Confirm button for anybody asked to sign. Invitations: the Members section, with a tick to ask somebody to be a signatory while the group is still setting up. Clients need the new build.' },
        { id: 'investor-type-panel-2026-11', area: 'admin', icon: 'fa-file-arrow-up',
          title: 'The investor-type backfill is now a panel \u2014 no database URL, no shell',
          body: 'Filling in the investor types from the Firebase export needed somebody with a production connection string and a terminal. It is now a screen: choose the export\u2019s users.json, press Preview, read what it would do, press Apply. THE PREVIEW IS THE POINT. It writes nothing, and reports four things \u2014 how many clients it would classify and of which kinds; how many are already correct; which clients are in the export but not in this database; and, the part worth reading, EVERY SPELLING OF investorType IT DOES NOT RECOGNISE, quoted exactly, with the file to add it to. Those are skipped and never guessed, because calling an unknown \u201cIndividual\u201d would turn an imported trust into a natural person and the next FICA check would verify it against Home Affairs rather than its deed and trustees. A TYPE ALREADY SET IN THE CONSOLE IS LEFT ALONE and the disagreement is reported with both answers side by side \u2014 the console is the more recent authority. Taking the export\u2019s answer instead needs the Overwrite tick, and every client whose type that overrules is written to the audit log by name, before and after. Apply does not appear until a preview has found something to do, the whole write is ONE TRANSACTION so the book is never half-classified, and the uploaded file is held in memory and never lands on the server\u2019s disk. The classification and the write are the same code the command-line script runs, so the panel and the terminal cannot drift apart. Admins and directors only.',
          where: 'Settings \u2192 Data Migration \u2192 Post-Migration Utilities \u2192 Investor Types from the Export. Then Clients \u2192 filter Type by \u201cNot set\u201d to see what is left.' },
        { id: 'ledger-gap-explained-2026-11', area: 'admin', icon: 'fa-magnifying-glass-dollar',
          title: 'A statement that does not tie now says WHY, before anybody adds a transaction',
          body: 'A statement flags a discrepancy when the wallet holds more than the transaction history accounts for, and it states the SIZE. A client reading it asks what it consists of, and until now the only answer was a command-line script that needed a production database URL \u2014 so who could answer depended on who held credentials. IT IS NOW A SCREEN, and it decomposes the gap by cause. CAUSE 1, A ROLLOVER THAT LOST ITS CREDIT: matured money arrives and is spent in the same breath, written as a matched pair, and where the matured_funds half was never written the debit alone leaves the history short by the whole amount \u2014 once per rollover, compounding on an account that has rolled over for years. Each one is listed by reference, with the exact figure the existing Backfill Matured Funds repair would close. Any whose reference is not in the shape that repair matches on are listed SEPARATELY, because counting them would promise a repair that will not touch them. CAUSE 2, ROWS CARRYING NO CASH EFFECT, are reported by type and DELIBERATELY NOT COUNTED \u2014 a return is an accrual by design, and calling a genuine accrual cash would invent money. Whatever is left is called UNEXPLAINED rather than folded into a cause: that is a wallet that moved with no row written, which cannot be named from the ledger alone. WHY THIS MATTERS BEFORE ADDING A MISSING TRANSACTION. Two different things get called a missing transaction. Where money never reached the wallet, the remedy is an adjustment, which moves the balance. Where the wallet is ALREADY CORRECT and only the row is missing \u2014 which is what a rollover gap is \u2014 adding a credit pays the client twice. The panel says which one it is. AN ACCOUNT NUMBER THAT MATCHES NOBODY IS REPORTED AS NOT FOUND, never as balancing, so a typo cannot read as a clean bill of health. It writes nothing: the connection is held read-only, so the report cannot change what it reports on. The arithmetic is the same code the script runs and the same definition of cash movement the statement uses, so a figure quoted from this screen and one from a terminal cannot disagree. Admins and directors only.',
          where: 'Ops Console \u2192 Ledger Gap Explained. Leave the account blank to sweep every client above a minimum gap. The repair it names is Reconciliation \u2192 Backfill Matured Funds \u2014 dry run first.' },
        { id: 'record-past-investment-2026-11', area: 'admin', icon: 'fa-clock-rotate-left',
          title: 'Record an investment that already happened, backdated, into a chosen pool',
          body: 'There was no way to put an investment on the platform that had already been made \u2014 a holding from before this system, or one the migration missed. The client-facing route cannot do it, and that is not an oversight: every safeguard on it protects somebody whose money is ABOUT TO MOVE, and this money moved long ago. It demands a signed agreement, checks the wallet, DEBITS it, charges the 1% fee, overwrites the maturity with the pool\u2019s own, and emails the client. Used to record history, that route takes the money a second time and sends a stranger a notice about an investment from last year. SO THIS IS A DIFFERENT OPERATION, not the same one with the dates unlocked. It writes the holding and nothing else: no wallet is debited, no fee is charged, nobody is emailed, no agreement is required. THE PART THAT WOULD HAVE COST REAL MONEY. A backdated holding whose maturity has already passed looks, to the nightly engine, exactly like one that matured last night \u2014 the maturity job takes anything active whose end date has passed, and the payout job takes anything matured that has not been settled. A holding that matured in March and was paid in March would therefore be PAID AGAIN on the night it was recorded. Anything past its maturity is written as settled WITH the stamp that takes it out of both queries at once; marking it matured alone is not enough, because the payout job keys on the stamp and not the status. The check for this runs both jobs against a row the tool wrote and proves neither moved a cent \u2014 then clears the stamp and proves the same job does pay, so the first result cannot be passing by accident. WHAT IT DOES NOT KNOW: the return actually paid is left at zero unless you type it. The contracted rate says what the holding should have earned; only a person knows what was paid, and inventing the difference would put money on a tax document. IT PREVIEWS, and the preview is the safety argument \u2014 it shows the dates, whether the holding counts as settled, and what the optional ledger debit would do, before anything is written. Recording the same holding twice is refused rather than duplicated. A start date in the future is refused as the typo it is. A sub-account belonging to another client is refused, and only the chosen client\u2019s own groups are offered. Every record is written to the audit log by name. Admins and directors only.',
          where: 'Ops Console \u2192 Record a Past Investment. Tick the ledger debit only where the client\u2019s wallet already reflects the money leaving but their history does not \u2014 Ops Console \u2192 Ledger Gap Explained says which case the account is in.' },
      ];

      let added = 0;
      for (const n of NOTICES) {
        const { rowCount } = await pool.query(
          `INSERT INTO feature_announcements
             (id, title, body, where_to_find, area, audience, icon, published_at, created_by)
           VALUES ($1,$2,$3,$4,$5,'staff',$6, NOW(), 'setup')
           ON CONFLICT (id) DO NOTHING`,
          [n.id, n.title, n.body, n.where, n.area, n.icon]);
        added += rowCount;
      }
      if (added) console.log(`\u2705 Announced ${added} feature(s) to staff.`);

      /* The notice fund's first notice described staff POSTING unit prices,
         which the fund no longer does: its return is a declared monthly rate
         and money in carries the 1% fee. Inserted ON CONFLICT DO NOTHING, so
         a database that already has the first wording keeps it unless it is
         corrected here — and only while it is still the original, so a
         version somebody has edited is left alone. */
      {
        const nf = NOTICES.find(n => n.id === 'ANN-2026-NOTICE-FUND');
        if (nf) {
          const { rowCount } = await pool.query(
            `UPDATE feature_announcements SET body = $2, where_to_find = $3
              WHERE id = $1 AND body LIKE '%Posting a price deals every order%'`, [nf.id, nf.body, nf.where]);
          if (rowCount) console.log('\u2705 Notice fund announcement corrected: declared monthly rate and 1% fee.');
        }
      }
    });

    await step("30. The income-reference notice no longer promises a banner", async () => {
      /* That notice went out saying the excluded entry is NAMED on the face
         of the document. It is not, and deliberately: a tax document goes to
         SARS with a client's return, and a red box about an SV Capital data
         defect on it raises a question the client cannot answer and did not
         ask. The adjustment is silent on their copy and raised as an incident
         for staff instead.

         Step 19 inserts ON CONFLICT DO NOTHING by design, so editing the text
         there reaches a brand-new database and nowhere else. Matched on the
         exact old sentence, so a notice somebody has reworded keeps their
         wording and a second run finds nothing to do. */
      const { rowCount } = await pool.query(`
        UPDATE feature_announcements
           SET body = replace(body,
                 'is taken out of Returns Credited \u2014 and then NAMED on the face of the ' ||
                 'document, beside the investment it settles, with the capital and return it ' ||
                 'is made of, so the exclusion can be checked rather than taken on trust.',
                 'is taken out of Returns Credited. NOTHING ABOUT IT IS SHOWN TO THE CLIENT: ' ||
                 'the document goes to SARS with their return, and a notice about an SV Capital ' ||
                 'data defect on it raises a question they cannot answer and did not ask. You ' ||
                 'are told instead \u2014 see the incident below.'),
               where_to_find = 'Clients \u2192 open a client \u2192 Documents \u2192 Investment Income Reference, ' ||
                 'and the client\u2019s own copy in the portal. Nothing marks the adjustment on the ' ||
                 'document itself \u2014 look for the incident on the Dashboard.'
         WHERE id = 'income-settlement-guard-2026-11'
           AND POSITION('NAMED on the face of the document' IN COALESCE(body, '')) > 0`);
      if (rowCount) console.log('\u2705 Corrected the income-reference notice: no banner on the client copy.');
    });

    await step("31. Announce Datanamix automated FICA checks", async () => {
      /* ON CONFLICT DO NOTHING, as for every notice: a redeploy must never
         overwrite wording somebody has edited or switched off. */
      const { rowCount } = await pool.query(
        `INSERT INTO feature_announcements
           (id, title, body, where_to_find, area, audience, icon, published_at, created_by)
         VALUES ($1,$2,$3,$4,'admin','staff','fa-shield-halved', NOW(), 'setup')
         ON CONFLICT (id) DO NOTHING`,
        ['datanamix-fica-checks-2026-11',
         'Automated FICA checks: ID, bank account and sanctions screening, with the results on screen',
         'Datanamix can now run the automated FICA check. It verifies a South African ID number '
         + 'directly with Home Affairs, confirms with the bank that the client\u2019s account is open '
         + 'and held under their ID, and screens every client against sanctions and PEP lists. '
         + 'Passports are still verified by Smile Identity. A possible sanctions or PEP match is '
         + 'never cleared automatically: the client is held as pending and a critical incident is '
         + 'raised. Until now these results were written to the database with nowhere to read them. '
         + 'Each step\u2019s outcome and reasons are now shown per client, and a check can be run on demand.',
         'KYC / FICA \u2192 FICA Pipeline tab \u2192 the Checks button on a client\u2019s row. The strip at the top of '
         + 'the FICA Pipeline shows which provider is running the checks and whether it can run.']);
      if (rowCount) console.log('\u2705 Announced Datanamix automated FICA checks.');
    });

    await step("32. Announce FICA review decisions", async () => {
      const { rowCount } = await pool.query(
        `INSERT INTO feature_announcements
           (id, title, body, where_to_find, area, audience, icon, published_at, created_by)
         VALUES ($1,$2,$3,$4,'admin','staff','fa-gavel', NOW(), 'setup')
         ON CONFLICT (id) DO NOTHING`,
        ['fica-review-decisions-2026-11',
         'Approve or decline an automated FICA check that needs review \u2014 with the reason on record',
         'When an automated check cannot decide on its own \u2014 a possible sanctions or PEP match, a name '
         + 'that differs from Home Affairs, a bank that could not confirm the account \u2014 the client is held '
         + 'as pending until somebody decides. You now decide it on the check itself: Approve marks the client '
         + 'KYC verified, Decline marks them KYC rejected, and a reason is required either way. Who decided, '
         + 'when, which way and why is recorded on the check and kept in its history. For a possible sanctions '
         + 'or PEP match you also say whether it is the client: \u201cnot this person\u201d, or \u201cconfirmed\u201d. '
         + 'A confirmed match puts a standing PEP / watch-list banner at the top of the client\u2019s profile, '
         + 'and an undecided one a \u201creview pending\u201d banner; clients never see either. Approving a possible '
         + 'sanctions or PEP match is for directors only. A check whose sanctions screen did not run cannot be '
         + 'approved until it is run again. Declined clients are not emailed. While a check is waiting on a '
         + 'decision, approving the client\u2019s documents or FICA elsewhere no longer approves them around it, '
         + 'and neither does the hourly document reconcile.',
         'KYC / FICA \u2192 FICA Pipeline tab \u2192 Checks on a client marked \u201cAuto check: Needs review\u201d '
         + '\u2192 Review decision, under the latest check. The PEP banner is at the top of the client\u2019s '
         + 'profile (Clients \u2192 open a client), above the tabs.']);
      if (rowCount) console.log('\u2705 Announced FICA review decisions.');
    });

    await step("33. Announce that a declined FICA review holds the client", async () => {
      const { rowCount } = await pool.query(
        `INSERT INTO feature_announcements
           (id, title, body, where_to_find, area, audience, icon, published_at, created_by)
         VALUES ($1,$2,$3,$4,'admin','staff','fa-lock', NOW(), 'setup')
         ON CONFLICT (id) DO NOTHING`,
        ['fica-decline-hold-2026-11',
         'A declined FICA review now holds the client until a director reverses it',
         'Before, declining a review could be quietly undone: approving the client\u2019s documents, the FICA '
         + 'approval on their profile or the hourly document reconcile would approve and activate them anyway. '
         + 'Now a declined review holds the client rejected. Nothing approves them while it stands \u2014 not their '
         + 'documents, not the profile approval, not a newer review, and not a later automated check that passes. '
         + 'Only a director can lift it, with Reverse decline and a reason. The client then goes back to KYC '
         + 'pending, to be approved in the usual way. The decline and its reversal both stay on the check.',
         'KYC / FICA \u2192 FICA Pipeline tab \u2192 Checks on the client \u2192 the \u201cHeld: FICA review declined\u201d '
         + 'box at the top. Reverse decline is shown to directors only.']);
      if (rowCount) console.log('\u2705 Announced the FICA decline hold.');
    });

    await step("36. Correct how an app fix actually reaches a phone", async () => {
      /* The app-document-fixes notice told staff the fixes "arrive on next
         launch" because the service-worker cache was bumped. That is true of
         the WEB PORTAL and false of the PACKAGED APP, and the difference
         matters when a client reports a fix that has not reached them.

         capacitor.config.json carries no server.url, so the app runs assets
         bundled into its binary at build time, and no live-update plugin is
         configured. A Railway deploy, and a service-worker bump with it,
         changes nothing on an installed app: the only route is a new build
         and a store release.

         Step 19's notices insert ON CONFLICT DO NOTHING by design, so editing
         the text there reaches a brand-new database and nowhere else. Matched
         on the exact sentence, so a notice somebody has reworded keeps their
         wording and a second run finds nothing to do. */
      const { rowCount } = await pool.query(`
        UPDATE feature_announcements
           SET where_to_find = replace(where_to_find,
                 'Clients need the new build \u2014 the service-worker cache is bumped, so it '
                 || 'arrives on next launch.',
                 'THE WEB PORTAL HAS THESE NOW. The packaged app does NOT: it runs assets '
                 || 'bundled into the binary, there is no live update, and a deploy cannot '
                 || 'change an installed app \u2014 these reach a phone only in a new app build '
                 || 'and store release. A client still seeing one of these is on the old build.')
         WHERE id = 'app-document-fixes-2026-11'
           AND where_to_find LIKE '%service-worker cache is bumped%'`);
      if (rowCount) console.log('   \u2713 app-document-fixes notice corrected');
    });

    await step("35. Register the Grain Co maize facility", async () => {
      /* The first external trading facility. Our capital sits in Grain Co's
         account and earns 40% of each load's Pool A margin; the loads
         themselves are R120 000 maize trades of which none of the principal
         is ours, which is why they are not rows in shortterm_loans.

         The URLs are the operator's PUBLISHED sheet, tab by tab. Registered
         rather than hardcoded in a route so the operator can republish or
         re-tab without a deploy, and ON CONFLICT DO NOTHING so a redeploy
         never overwrites a URL or a share somebody has corrected.

         NO LOADS ARE READ HERE. Somebody presses Re-read in the console, sees
         what it would change, and applies it \u2014 a deploy must not silently
         restate what the fund reports. */
      await pool.query(
        `INSERT INTO stl_facilities
           (id, name, partner_name, our_name, our_column, our_share_pct,
            funded_from, target_rate, target_months, loads_url, capital_url, status, notes)
         VALUES ('FAC-GRAINCO','Grain Co maize facility','Grain Co','SV Capital',
                 'SV Capital from Pool A (R)', 0.40, 'short_term', 0.08, 5, $1, $2, 'active',
                 'One bank account, two pools. Each load\u2019s margin is split between the pools '
                 || 'by their capital on the day the load was bought, then Pool A\u2019s share is '
                 || 'split 60/40 between Grain Co and SV Capital. Margin is split only once the '
                 || 'buyer has paid, so an unsettled load has no share yet.')
         ON CONFLICT (id) DO NOTHING`,
        ['https://docs.google.com/spreadsheets/d/e/2PACX-1vRlrDmF_WKFH798d1PB7iZjB2paIAVK0CAVCurBkZ__ELDLbFinBT9JKxo78xzw6_MhJsCoRiKfseXF/pubhtml/sheet?gid=1291242987', 'https://docs.google.com/spreadsheets/d/e/2PACX-1vRlrDmF_WKFH798d1PB7iZjB2paIAVK0CAVCurBkZ__ELDLbFinBT9JKxo78xzw6_MhJsCoRiKfseXF/pubhtml/sheet?gid=1623775025']);
      /* The row was registered before the target columns existed, so the
         INSERT above cannot fill them — ON CONFLICT DO NOTHING leaves the
         facility exactly as the earlier deploy created it, with the targets
         NULL and the coverage panel reading "not worked out yet".

         Filled ONLY where they are still NULL, so this never overwrites a
         target somebody has since corrected in the console. Same principle
         as the COALESCE on the sync: a column that did not exist is a gap to
         close, a value somebody set is not. */
      await pool.query(
        `UPDATE stl_facilities
            SET target_rate = 0.08, target_months = 5, updated_at = NOW()
          WHERE id = 'FAC-GRAINCO'
            AND target_rate IS NULL AND target_months IS NULL`);
      await pool.query(
        `UPDATE stl_facilities SET funded_from = 'short_term', updated_at = NOW()
          WHERE id = 'FAC-GRAINCO' AND funded_from IS NULL`);
    });

    /* An invitation's contact used to be stored as the last NINE digits of
       the number, which is a South African shorthand: it makes 061 420 7723
       and +27 61 420 7723 the same number by discarding the country code.
       Nine digits do not identify a person on earth, so +44 7614 207723
       matched a South African mobile — and an invitation that matches is an
       invitation shown to that person, with a working Accept button beside
       it. Harmless while only South Africans could register; reachable the
       day international sign-up opened.

       The matcher keeps the country code now. These rows are rewritten to
       the same canonical form so the compatibility branch that still reads
       the old nine-digit key has nothing left to read. Only rows of exactly
       nine digits are touched, so running it twice changes nothing. */
    await step("37. Give stored invitation numbers their country code back", async () => {
      const { rowCount } = await pool.query(
        `UPDATE stokvel_invites
            SET cell = '27' || cell
          WHERE cell ~ '^[0-9]{9}$'`);
      return rowCount ? `canonicalised ${rowCount} invitation contact(s)` : 'nothing to change';
    });

    await step("34. Announce the address check", async () => {
      const { rowCount } = await pool.query(
        `INSERT INTO feature_announcements
           (id, title, body, where_to_find, area, audience, icon, published_at, created_by)
         VALUES ($1,$2,$3,$4,'admin','staff','fa-house-circle-check', NOW(), 'setup')
         ON CONFLICT (id) DO NOTHING`,
        ['fica-address-check-2026-11',
         'The automated FICA check now verifies the client\u2019s address',
         'A fourth step, through Datanamix: the residential address the credit bureaus hold for the client '
         + 'is compared with the address on their profile \u2014 street number, street name and postal code, '
         + 'with abbreviations like \u201cCres\u201d read as \u201cCrescent\u201d. A match passes the step. It goes to '
         + 'review when the addresses differ, when the profile only matches an older bureau address (the client '
         + 'may have moved), when there is no address on the profile, when the bureaus hold none for the client, '
         + 'or when the client is listed with the Southern African Fraud Prevention Service (SAFPS). It never '
         + 'fails a client on its own. The panel shows the address on file beside the bureaus\u2019, current and '
         + 'past. It does not replace the proof-of-address document.',
         'KYC / FICA \u2192 FICA Pipeline tab \u2192 Checks on a client \u2192 the Address row of a check. Run check now '
         + 'to run it for a client checked before it existed.']);
      if (rowCount) console.log('\u2705 Announced the address check.');
    });

    await step("29. Say which pool each platform fee was charged against", async () => {
      /* transactions.investment_id and .pool_id existed and the fee written
         at investment time filled neither, so the fee report's Pool column
         was a dash on every line and nobody could total a month's fees by
         pool without parsing an id out of a string.

         The only trace was the reference, which is FEE-<investment id> —
         both write paths set the row's id to the same thing. So the link is
         recoverable, and recovered here rather than left to a join that
         guesses at the shape of a reference every time the page loads.

         Matched on the FEE- prefix explicitly. Stripping it unconditionally
         would leave a reference that never had it intact, and an ordinary
         transaction reference that happened to equal an investment id would
         then be attached to that investment.

         Fees with no investment behind them are left alone and SHOULD read
         as a dash: a fee on a manual credit (FEE-<random>) and a gateway fee
         on a deposit were not charged against a pool. */
      const { rowCount } = await pool.query(`
        UPDATE transactions t
           SET investment_id = i.id,
               pool_id       = COALESCE(t.pool_id, i.pool_id)
          FROM investments i
         WHERE t.type IN ('fee', 'platform_fee')
           AND (t.investment_id IS NULL OR t.pool_id IS NULL)
           AND (
                 (t.reference LIKE 'FEE-%' AND i.id = SUBSTRING(t.reference FROM 5))
              OR (t.id        LIKE 'FEE-%' AND i.id = SUBSTRING(t.id        FROM 5))
               )`);
      if (rowCount) console.log(`✅ Fees: ${rowCount} now name the pool they were charged against.`);
    });

    await step("28. Every stokvel's chairperson is a member of it", async () => {
      /* Nothing created a stokvel_members row for whoever opened a stokvel
         account, so their place in the group rested on
         sub_accounts.parent_investor_id alone. That is the column that let a
         chairperson who had LEFT keep seeing the money \u2014 their membership
         said exited and the ownership column still said yes \u2014 and it is
         also why such a person could not be exited cleanly at all: the exit
         flow works on membership, and they had none.

         NOT MADE A SIGNATORY. Adding signing power to an existing mandate is
         a change to who can move a group's money, and this step must not
         make one quietly. The row is created so membership is complete;
         naming signatories stays a deliberate act, done against the group's
         constitution.

         ON CONFLICT DO NOTHING, so a stokvel whose chairperson is already on
         the roster keeps the row they have, with whatever role and signing
         power it carries. */
      const { rowCount } = await pool.query(`
        INSERT INTO stokvel_members
          (id, sub_account_id, investor_id, role, is_signatory, status, joined_at)
        SELECT 'SM-BF' || SUBSTR(MD5(a.id || a.parent_investor_id), 1, 12),
               a.id, a.parent_investor_id, 'chairperson', false, 'active', NOW()
          FROM sub_accounts a
         WHERE a.account_type = 'stokvel'
           AND a.parent_investor_id IS NOT NULL
           AND EXISTS (SELECT 1 FROM investors i WHERE i.id = a.parent_investor_id)
           AND NOT EXISTS (SELECT 1 FROM stokvel_members m
                            WHERE m.sub_account_id = a.id
                              AND m.investor_id = a.parent_investor_id)
        ON CONFLICT (sub_account_id, investor_id) DO NOTHING`);
      if (rowCount) console.log(`\u2705 Added ${rowCount} stokvel chairperson(s) to their own roster.`);
    });

    await step("27. Narrow the withdrawal-notice notice to stokvels", async () => {
      /* That row went out saying the 48 hours applies to every wallet on the
         platform. It applies to stokvel wallets and to nothing else, and a
         staff member reading the console would otherwise tell a client their
         own money needs two days' notice when it does not.

         Step 19 inserts ON CONFLICT DO NOTHING by design, so editing the text
         above reaches a brand-new database and nowhere else. Matched on the
         exact old opening so a notice somebody has reworded keeps their
         wording and a second run finds nothing to do. */
      const { rowCount } = await pool.query(`
        UPDATE feature_announcements
           SET title = 'Stokvel withdrawals now take 48 hours \u2014 or wait for a date the group has set',
               body = replace(body,
                 'A CHANGE EVERY CLIENT WILL NOTICE. Wallets on this platform bear interest, and notice is what pays for it: a withdrawal is now payable 48 HOURS after it is requested rather than the same day.',
                 'STOKVELS ONLY. Every wallet bears interest, but the notice applies to STOKVEL wallets and to nothing else \u2014 personal wallets, trusts and children''s accounts all keep same-day access. A stokvel withdrawal is now payable 48 HOURS after it is requested.')
         WHERE id = 'ANN-2026-WITHDRAWAL-NOTICE-48H'
           AND POSITION('A CHANGE EVERY CLIENT WILL NOTICE' IN COALESCE(body, '')) > 0`);
      if (rowCount) console.log('\u2705 Narrowed the withdrawal-notice announcement to stokvels.');
    });

    await step("26. Correct the no-figure claim in the private-client notice", async () => {
      /* That notice went out saying neither audience page carries a rand
         figure. The private-client page now carries one \u2014 allocations start
         at R1 million \u2014 so the sentence is wrong on every database that
         already took the row, and step 19 inserts ON CONFLICT DO NOTHING by
         design, which means editing the text above reaches a brand-new
         database and nowhere else.

         Matched on the exact old sentence, so a notice somebody has edited
         in the console keeps their wording and a second run finds nothing
         to do. */
      const { rowCount } = await pool.query(`
        UPDATE feature_announcements
           SET body = replace(body,
                 ', and neither carries a rand figure \u2014 size is quoted in conversation.',
                 '. The institutional page carries no figure \u2014 a mandate is quoted in ' ||
                 'conversation \u2014 and the private-client page carries one: allocations ' ||
                 'start at R1 million.')
         WHERE id = 'ANN-2026-PRIVATE-CLIENTS-PAGE'
           AND POSITION('neither carries a rand figure' IN COALESCE(body, '')) > 0`);
      if (rowCount) console.log('\u2705 Corrected the no-figure claim in the private-client notice.');
    });

    await step("16c. A factsheet outlives the pool it was uploaded against", async () => {
      /* product_factsheets.pool_id was declared ON DELETE CASCADE, and a
         factsheet is attached to a POOL rather than to the product. A new pool
         is created every month, so the archive for one product is scattered
         across dozens of pool rows — and deleting ANY of them destroyed that
         month's published document, permanently and without a word.

         The pool merge made it worse. It moves the investments to the target
         pool and then deletes the source, so a routine tidy-up of duplicate
         pools took the source pool's factsheets with it. The investments were
         carefully preserved; the documents were not.

         Two changes. The factsheet now carries its own product_type, so it is
         findable without the pool at all; and the key becomes SET NULL, so a
         deleted pool orphans a document rather than destroying it. */
      await pool.query(
        `ALTER TABLE product_factsheets ADD COLUMN IF NOT EXISTS product_type TEXT`);

      /* Backfill from the pool while the link still exists. */
      const { rowCount: filled } = await pool.query(`
        UPDATE product_factsheets f SET product_type = ip.product_type
          FROM investment_pools ip
         WHERE ip.id = f.pool_id AND f.product_type IS NULL AND ip.product_type IS NOT NULL`);
      if (filled) console.log(`\u2705 Factsheets: product recorded on ${filled} sheet(s).`);

      const { rows: [fk] } = await pool.query(`
        SELECT conname, confdeltype FROM pg_constraint
         WHERE conrelid = 'product_factsheets'::regclass AND contype = 'f'
           AND conname LIKE '%pool_id%' LIMIT 1`);
      if (fk && fk.confdeltype === 'c') {
        await pool.query(`ALTER TABLE product_factsheets DROP CONSTRAINT ${fk.conname}`);
        await pool.query(`
          ALTER TABLE product_factsheets
            ADD CONSTRAINT product_factsheets_pool_id_fkey
            FOREIGN KEY (pool_id) REFERENCES investment_pools(id) ON DELETE SET NULL`);
        console.log('\u2705 Factsheets no longer die with their pool (CASCADE \u2192 SET NULL).');
      }

      /* An orphan with no product cannot be shown anywhere, so it is the one
         state worth reporting rather than leaving to be discovered. */
      const { rows: [lost] } = await pool.query(
        `SELECT COUNT(*)::int AS n FROM product_factsheets WHERE product_type IS NULL AND pool_id IS NULL`);
      if (lost.n) console.log(`\u26a0\ufe0f  ${lost.n} factsheet(s) have neither a pool nor a product and will not appear anywhere.`);
    });

    await step("16b. Cattle dressing percentage assumption", async () => {
      /* Needed to turn a CARCASS price into a price per live animal. Stored
         beside the other cattle assumptions rather than written into code, so
         the fund manager can correct it without a deploy — and so the report
         can show the reader which number the projection used. */
      const { rowCount } = await pool.query(
        `INSERT INTO cattle_nav_settings (setting_key, setting_value)
         VALUES ('dressing_pct', '0.57')
         ON CONFLICT (setting_key) DO NOTHING`);
      if (rowCount) console.log('\u2705 Cattle dressing percentage seeded at 57%.');
    });

    await step("16. Give every investor a nationality", async () => {
      /* The column above defaults every row to South African, which is right
         for the SA path — that form never asks the question, because a 13-digit
         SA ID number answers it.

         It is wrong for the international path, which does ask, requires an
         answer, and then puts it in the notes field rather than a column of its
         own: "DocType: Passport. Nationality: Zimbabwean. Country: …". Leaving
         those rows on the default would write South African into a FICA field
         for a Zimbabwean passport holder, which is worse than the crash it
         replaces — a null tells you that you do not know, and a confident wrong
         answer does not.

         So the answer they gave is taken back out of notes. The pattern is the
         one signup writes, anchored to DocType: Passport so a stray mention of
         a nationality anywhere else in the field cannot be mistaken for one. */
      const { rowCount: fromNotes } = await pool.query(`
        UPDATE investors
           SET nationality = btrim(substring(notes FROM 'Nationality:\\s*([^.]+)'))
         WHERE notes LIKE '%DocType: Passport%'
           AND notes ~ 'Nationality:\\s*[^.]+'
           AND btrim(COALESCE(substring(notes FROM 'Nationality:\\s*([^.]+)'), '')) <> ''
           AND COALESCE(nationality, '') IN ('', 'South African')`);

      /* A row that predates the column default, or was inserted by something
         that wrote an explicit NULL. */
      const { rowCount: defaulted } = await pool.query(
        `UPDATE investors SET nationality = 'South African' WHERE nationality IS NULL`);

      console.log(`✅ nationality: ${fromNotes} recovered from passport details, ` +
                  `${defaulted} defaulted to South African.`);
    });

    await step("38. Announce the split between personal and group money", async () => {
      const { rowCount } = await pool.query(
        `INSERT INTO feature_announcements
           (id, title, body, where_to_find, area, audience, icon, published_at, created_by)
         VALUES ($1,$2,$3,$4,'both','everyone','fa-scale-balanced', NOW(), 'setup')
         ON CONFLICT (id) DO NOTHING`,
        ['personal-vs-group-money-2026-11',
         'A personal wallet and statement now show only personal money',
         'A group’s transactions carry the member’s own reference as well as the group’s, '
         + 'so a client who belongs to a stokvel saw the group’s contributions, payouts and '
         + 'holdings listed on their own wallet and their own statement — beside their own '
         + 'money, and often instead of it, since the eight most recent movements were as likely '
         + 'to be the group’s. The group’s money now appears on the group’s screens and the '
         + 'group’s statement only. What does stay on the personal side is the transfer that '
         + 'funds the group: that is this wallet’s money leaving, and it used to be the one row '
         + 'missing. This is also what stopped a statement balancing: every figure on one is '
         + 'anchored to the client’s own wallet, so listing money that never passed through it '
         + 'left a difference the footer reported on every statement a client with a group was '
         + 'issued. Those statements now tie.',
         'Portal → Wallet (the Activity list) and the Income chart on the dashboard; a group’s '
         + 'own figures are under My Groups → open the group. Statements: Console → Clients → '
         + 'open a client → Statement, and for the group, Sub-accounts → open the group → '
         + 'Statement.']);
      if (rowCount) console.log('✅ Announced the personal/group money split.');
    });

    await step("39. Announce that a flagged deposit is now held", async () => {
      const { rowCount } = await pool.query(
        `INSERT INTO feature_announcements
           (id, title, body, where_to_find, area, audience, icon, published_at, created_by)
         VALUES ($1,$2,$3,$4,'admin','staff','fa-hand', NOW(), 'setup')
         ON CONFLICT (id) DO NOTHING`,
        ['aml-funds-held-2026-11',
         'A deposit the AML rules flag is no longer credited — it is held for you to release',
         'The rules (a single deposit of R50 000 or more, or more than R100 000 in 24 hours) '
         + 'raised a high-priority ticket and the money was credited to the wallet in the same '
         + 'breath — so a client could invest or withdraw it before anybody opened the ticket. '
         + 'A flagged card deposit now sits as “Being checked” and reaches no wallet until a '
         + 'person releases it; the client is emailed to say their payment arrived and is being '
         + 'checked, without being told which threshold it crossed. Releasing credits it to the '
         + 'wallet or sub-account it was paid into and closes the ticket; rejecting credits '
         + 'nothing and leaves the refund as a manual step through the gateway, which the ticket '
         + 'says in as many words. A manual EFT credit is now assessed too — it never was, so '
         + 'the largest deposits on the platform met no rule at all — but it is NOT held: a '
         + 'staff member has already verified that money, so it raises a ticket and goes through.',
         'Console → Support → AML Review → the “Funds held for AML review” table at the top '
         + 'of the tab. It only appears when something is waiting.']);
      if (rowCount) console.log('✅ Announced the AML hold.');
    });

    await step("41. Announce the notice-account rate from the maize book", async () => {
      const { rowCount } = await pool.query(
        `INSERT INTO feature_announcements
           (id, title, body, where_to_find, area, audience, icon, published_at, created_by)
         VALUES ($1,$2,$3,$4,'admin','staff','fa-calculator', NOW(), 'setup')
         ON CONFLICT (id) DO NOTHING`,
        ['notice-fund-facility-rate-2026-11',
         'The notice account’s monthly rate can be worked out from the trading facility',
         'Pick a month and the console reads what our share of the maize loads came to in it, '
         + 'over the capital in the facility, and shows the rate that follows — capped at 1.5%. '
         + 'Below the cap, the rate is the figure itself; above it, you see both: what the book '
         + 'actually made and the 1.5% it was cut to. One button fills it into the projection, '
         + 'another into the actual. It declares nothing on its own: the Declare and Post buttons '
         + 'are still the only things that publish a rate, because the loads come from a '
         + 'spreadsheet maintained by hand and a hand-edited document must not move what a client '
         + 'is paid. Declaring a rate by hand works exactly as it did.',
         'Console → Groups (Stokvels) → the 30-day notice fund panel → “From the trading '
         + 'facility”, beside the rate boxes.']);
      if (rowCount) console.log('✅ Announced the facility-derived rate.');
    });

    await step("93. Announce removing a matured-funds credit that no wallet received", async () => {
      const { rowCount } = await pool.query(
        `INSERT INTO feature_announcements
           (id, title, body, where_to_find, area, audience, icon, published_at, created_by)
         VALUES ($1,$2,$3,$4,'admin','staff','fa-clone', NOW(), 'setup')
         ON CONFLICT (id) DO NOTHING`,
        ['wallet-fallback-extra-credits-2027-01',
         'A \u201CMatured Funds\u201D credit shown twice after a maturity was put back can be removed',
         'WHAT HAPPENED. On 1 January, after a maturity that had been paid to wallets was put back '
         + 'into a pool, \u201CBackfill Matured Funds\u201D was run. It pairs every reinvestment with a '
         + '\u201CMatured Funds\u201D credit, and it gave one to each put-back as well \u2014 which '
         + 'needs none, because the payout the night before is already its other half. No wallet '
         + 'received that credit. The wallets are right; each client\u2019s transaction list shows '
         + 'their capital credited twice, and a statement drawn for them is out by that amount.\u000A\u000A'
         + 'WHAT IS NEW. Matured Into Wallets now says when such credits exist, how many and how '
         + 'much, and removes them. Removing them changes no wallet and no investment, and every row '
         + 'removed is written to the audit log.\u000A\u000A'
         + 'WHAT HAS CHANGED. The backfill now leaves a put-back alone, and so does the ledger-gap '
         + 'explanation that recommends it, so running it again does not bring them back.',
         'Console \u2192 Ops Console (under Operations in the menu) \u2192 scroll to \u201CMatured '
         + 'Into Wallets\u201D \u2192 Run Audit. If there are any, a red box headed \u201CCredited '
         + 'twice on the ledger\u201D leads the results: Show them, type the phrase, Remove them.']);
      if (rowCount) console.log('\u2705 Announced removing a matured-funds credit no wallet received.');
    });

    await step("92. Announce that a maturity rolls by its pool's product when its own names none", async () => {
      const { rowCount } = await pool.query(
        `INSERT INTO feature_announcements
           (id, title, body, where_to_find, area, audience, icon, published_at, created_by)
         VALUES ($1,$2,$3,$4,'admin','staff','fa-route', NOW(), 'setup')
         ON CONFLICT (id) DO NOTHING`,
        ['rollover-uses-pool-product-2027-01',
         'A maturity now rolls over by its pool\u2019s product when its own product type is blank or wrong',
         'WHY. On 31 December the December 2025 cattle pool matured and all 168 of its investments '
         + 'were paid to wallets instead of rolling into the next cattle round. The pool was typed '
         + '\u201Ccattle\u201D; the investments, which came across in the migration, were typed '
         + '\u201Cother\u201D. The maturity run looked only at the investment, found no pool typed '
         + '\u201Cother\u201D, and paid the wallets.\u000A\u000A'
         + 'WHAT HAS CHANGED. The run still goes by the investment\u2019s own product type whenever '
         + 'that is a real product. Where it is blank, \u201Cother\u201D, \u201Cgeneral\u201D or a '
         + 'type nothing on the platform uses, it now goes by the product of the pool the investment '
         + 'is in. So the next migrated pool to mature rolls into the right round by itself.\u000A\u000A'
         + 'WHAT HAS NOT. An investment with a real product type of its own keeps it, even if its '
         + 'pool says something else. A switch still goes where the client asked. Where neither the '
         + 'investment nor its pool names a product, the money is paid to the wallet as before, and '
         + 'Matured Into Wallets lists it.\u000A\u000A'
         + 'The Maturity Pre-flight tells you beforehand: it lists each pool whose investments it is '
         + 'treating as the pool\u2019s product, and how many. The lasting fix for such a pool is '
         + 'still to correct the type on it, which also corrects its investments.',
         'Console \u2192 Ops Console (under Operations in the menu) \u2192 Maturity Pre-flight \u2192 '
         + 'Run Pre-flight. Look for the \u201Cproduct-type\u201D lines in the findings, and for '
         + 'where each pool \u201Crolls into\u201D.']);
      if (rowCount) console.log('\u2705 Announced rolling a maturity by its pool\u2019s product.');
    });

    await step("91. Announce moving a maturity that was put back into the wrong pool", async () => {
      const { rowCount } = await pool.query(
        `INSERT INTO feature_announcements
           (id, title, body, where_to_find, area, audience, icon, published_at, created_by)
         VALUES ($1,$2,$3,$4,'admin','staff','fa-right-left', NOW(), 'setup')
         ON CONFLICT (id) DO NOTHING`,
        ['wallet-fallback-move-2027-01',
         'A maturity put back into the wrong pool can be moved to the right one',
         'When a maturity has been paid to wallets and you put it back, the pool is typed in by '
         + 'its id \u2014 and a wrong id puts the whole maturity in the wrong round. Until now the '
         + 'only way out was Pools \u2192 Move Investments, which changes the pool on the investment '
         + 'and leaves its maturity date, its rate and both pools\u2019 totals as they were.\u000A\u000A'
         + 'The screen now lists what has been put back and which pool it is sitting in, and moves '
         + 'it. No wallet is touched. Each investment takes the maturity date, rate and term of the '
         + 'pool it joins, both pools\u2019 totals follow, and the client\u2019s statement names the '
         + 'right pool. You see every investment\u2019s maturity date before and after, and type a '
         + 'phrase to confirm, as you do when putting the money back.\u000A\u000A'
         + 'It moves only investments this screen made, that are still active and have had nothing '
         + 'recorded against them since. Anything else is left where it is and listed.\u000A\u000A'
         + 'ALSO. Putting money back now shows the date the new investments will mature before you '
         + 'confirm. It used to date them a full term from the day you pressed the button instead '
         + 'of the day their pool matures.',
         'Console \u2192 Ops Console (under Operations in the menu) \u2192 scroll to \u201CMatured '
         + 'Into Wallets\u201D \u2192 Run Audit \u2192 \u201CPut back into the wrong pool?\u201D '
         + 'underneath. It appears once something has been put back. Admin and director only.']);
      if (rowCount) console.log('\u2705 Announced moving a corrected maturity between pools.');
    });

    await step("90. Announce that a sign-up must confirm its email before it is a client", async () => {
      const { rowCount } = await pool.query(
        `INSERT INTO feature_announcements
           (id, title, body, where_to_find, area, audience, icon, published_at, created_by)
         VALUES ($1,$2,$3,$4,'both','staff','fa-user-clock', NOW(), 'setup')
         ON CONFLICT (id) DO NOTHING`,
        ['signup-confirm-first-2026-12',
         'A new sign-up is not a client until they confirm their email address',
         'WHY. On 30 December somebody opened three accounts under addresses at example.com \u2014 '
         + 'a domain nobody can own a mailbox on \u2014 and used them to test the platform. They '
         + 'got nowhere, but the three \u201Cclients\u201D were left in your list.\u000A\u000A'
         + 'WHAT HAS CHANGED FOR SOMEBODY SIGNING UP.\u000A'
         + '\u2022 An address that cannot receive mail is refused on the form: made-up domains, '
         + 'throwaway inboxes, and domains with no mail server (usually a typing mistake).\u000A'
         + '\u2022 After the form, they are told to open the link we emailed them. Until they do '
         + 'they cannot sign in. Signing in sends the link again.\u000A'
         + '\u2022 The welcome email, and a referrer\u2019s points, now follow the confirmation '
         + 'rather than the form.\u000A\u000A'
         + 'WHAT HAS CHANGED FOR YOU.\u000A'
         + '\u2022 A sign-up that has not confirmed is NOT in the Clients list, and its documents '
         + 'are not in the FICA queue. Both appear the moment the address is confirmed, and that '
         + 'is when you are emailed about the documents.\u000A'
         + '\u2022 One that is never confirmed is removed by itself after three days, documents '
         + 'and all. It is kept only if it holds money or you have suspended it.\u000A'
         + '\u2022 If a client says they cannot sign in after signing up: they have not opened '
         + 'the link. Ask them to check their spam folder, or to use \u201CForgot password\u201D '
         + '\u2014 completing a reset confirms the address as well.\u000A\u000A'
         + 'WHO IS NOT AFFECTED. Every client who already had an account, including anyone who '
         + 'signed up before today and has not confirmed yet.',
         'Console \u2192 Clients \u2192 \u201CUnconfirmed sign-ups\u201D, beside the status '
         + 'filter \u2014 who is waiting, where they signed up from, and when each will be '
         + 'removed. Admin and director only.']);
      if (rowCount) console.log('✅ Announced that a sign-up must confirm its email first.');
    });

    await step("89. Announce suspending a client", async () => {
      const { rowCount } = await pool.query(
        `INSERT INTO feature_announcements
           (id, title, body, where_to_find, area, audience, icon, published_at, created_by)
         VALUES ($1,$2,$3,$4,'admin','staff','fa-ban', NOW(), 'setup')
         ON CONFLICT (id) DO NOTHING`,
        ['client-suspend-2026-12',
         'A client can now be suspended, and reinstated, from their record',
         'WHAT IT IS FOR. An account that is not a real client, or one you need to stop while '
         + 'you look into it. \u201CSuspended\u201D has been a status for a long time but it only '
         + 'changed a word \u2014 the client could still sign in.\u000A\u000A'
         + 'WHAT SUSPEND DOES. In one step: the record is marked suspended with your name, the '
         + 'time and your reason; the client\u2019s login is switched off; and every session they '
         + 'have open ends at once, on every device.\u000A\u000A'
         + 'WHAT IT DOES NOT DO. It does not touch the wallet, the investments or the documents, '
         + 'and nothing is deleted. Returns and maturities are still paid to the wallet, and you '
         + 'can still work on the record. The client is not told by the platform.\u000A\u000A'
         + 'REINSTATE puts the record back to what it was and switches the login back on. The '
         + 'client signs in again as usual. A reason is required both ways and both are on the '
         + 'audit log.\u000A\u000A'
         + 'The status can no longer be set to or from \u201CSuspended\u201D by editing a record: '
         + 'it is done here, so the login always follows.',
         'Console \u2192 Clients \u2192 open the client \u2192 Activity tab \u2192 Account Access '
         + '\u2192 \u201CSuspend this client\u201D. Admin and director only. Suspended clients are '
         + 'under the \u201CSuspended\u201D status filter on the Clients page.']);
      if (rowCount) console.log('✅ Announced suspending a client.');
    });

    await step("88. Announce reversing a completed transaction", async () => {
      const { rowCount } = await pool.query(
        `INSERT INTO feature_announcements
           (id, title, body, where_to_find, area, audience, icon, published_at, created_by)
         VALUES ($1,$2,$3,$4,'admin','staff','fa-rotate-left', NOW(), 'setup')
         ON CONFLICT (id) DO NOTHING`,
        ['transaction-reversal-2026-12',
         'A completed deposit or wallet adjustment can now be reversed when it was a mistake',
         'WHAT IT IS FOR. A wallet credited twice for one deposit, or an adjustment entered '
         + 'against the wrong client. Until now the only way to put that right was a second '
         + 'entry the other way, which left two rows reading COMPLETED for money that never '
         + 'existed.\u000A\u000A'
         + 'WHAT IT DOES. The status on a completed deposit or wallet debit is now a control. '
         + 'Choose \u201CReversed\u201D, say why, and the entry\u2019s effect is taken back out of '
         + 'the wallet in the same step: a deposit is taken out, a debit is put back. The row '
         + 'stays on the ledger marked REVERSED with your name, the time and the reason, and no '
         + 'longer counts on the client\u2019s statement or in any total. The client sees the row '
         + 'marked reversed; they do not see who did it or the reason.\u000A\u000A'
         + 'IF THE REVERSAL WAS THE MISTAKE. A reversed row offers \u201CCompleted\u201D, which '
         + 'puts it back the same way, with a reason.\u000A\u000A'
         + 'WHAT IT WILL NOT DO.\u000A'
         + '\u2022 Take a wallet below zero. If the client has already invested or withdrawn the '
         + 'money it says what the wallet holds and changes nothing.\u000A'
         + '\u2022 Reverse an investment, withdrawal, payout, fee, gift or transfer. Each of those '
         + 'changed something besides a wallet, and undoing the wallet alone would leave the '
         + 'other half standing.\u000A'
         + '\u2022 Reverse a card payment. That money is with Paystack and comes back by a refund '
         + 'there, which the platform records by itself.',
         'Console \u2192 Transactions \u2192 the Status column on a completed deposit or debit. '
         + 'Admin and director only.']);
      if (rowCount) console.log('✅ Announced reversing a completed transaction.');
    });

    await step("87. Announce the month-by-month view on the maize facility", async () => {
      const { rowCount } = await pool.query(
        `INSERT INTO feature_announcements
           (id, title, body, where_to_find, area, audience, icon, published_at, created_by)
         VALUES ($1,$2,$3,$4,'admin','staff','fa-calendar-days', NOW(), 'setup')
         ON CONFLICT (id) DO NOTHING`,
        ['facility-monthly-2026-12',
         'The maize facility now shows, month by month, what was paid over to us and the return on what we advanced',
         'WHAT IT SHOWS. One row for each month since our money went into the Grain Co facility:\u000A'
         + '\u2022 MARGIN PAID OVER \u2014 our share of the loads paid out in that month.\u000A'
         + '\u2022 ADVANCED \u2014 what we had in the facility that month. Our own capital, not the cost '
         + 'of the loads, which is Grain Co\u2019s and far larger.\u000A'
         + '\u2022 RETURN IN THE MONTH \u2014 the first over the second.\u000A'
         + '\u2022 RETURN TO DATE \u2014 everything paid over up to the end of that month, over what '
         + 'was advanced. The last row is the return to date as it stands today; the row for the '
         + 'month we are in is marked \u201Cso far\u201D.\u000A\u000A'
         + 'HOW A LOAD IS PUT IN A MONTH. By the date Pool A was paid out. Where the sheet has '
         + 'recorded the buyer\u2019s payment and not yet a payout date, by the day the buyer paid '
         + '\u2014 and the row says how much of its figure rests on that. It is the same rule the '
         + 'notice account\u2019s \u201CFrom the trading facility\u201D rate uses, so the two always '
         + 'agree on what a month earned.\u000A\u000A'
         + 'WHAT IT IS NOT. Not annualised: a month\u2019s return is not multiplied up. Not a '
         + 'ledger: like everything on this screen it is read from Grain Co\u2019s spreadsheet and '
         + 'moves no money. Loads the buyer has not paid for are not in it \u2014 they have earned '
         + 'nothing yet \u2014 and are counted underneath.\u000A\u000A'
         + 'ONE THING TO DO ONCE. Press \u201CRe-read the sheet\u201D. Until the sheet has been '
         + 're-read (it is also re-read on its own every six hours) the advanced amount is taken '
         + 'as today\u2019s capital for every month, and the screen says so.',
         'Fund console \u2192 Short-Term Investments \u2192 Trading Facilities \u2192 \u201CMonth by '
         + 'month\u201D, under the target panel.']);
      if (rowCount) console.log('✅ Announced the month-by-month facility view.');
    });

    await step("86. Announce the two-factor key replacement, and count who is still to do it", async () => {
      const { rowCount } = await pool.query(
        `INSERT INTO feature_announcements
           (id, title, body, where_to_find, area, audience, icon, published_at, created_by)
         VALUES ($1,$2,$3,$4,'portal','staff','fa-shield-halved', NOW(), 'setup')
         ON CONFLICT (id) DO NOTHING`,
        ['totp-replace-2026-12',
         'Clients with two-factor on are being asked to set it up again',
         'WHY. Until 21 December the client portal drew the two-factor setup QR code by asking '
         + 'an outside service for it, which meant each client\u2019s setup key was sent outside '
         + 'SV Capital. That has been stopped, but a key already sent cannot be recalled \u2014 '
         + 'only replaced. Staff sign-in was never affected.\u000A\u000A'
         + 'WHAT A CLIENT SEES. If they turned two-factor on before the fix, the portal shows '
         + '\u201CPlease set up two-factor again\u201D when they sign in, and a notice on their '
         + 'profile until it is done. They can choose \u201CRemind me later\u201D; it comes back '
         + 'the next day. It takes about a minute: a code from their authenticator as it is now, '
         + 'scan a new QR code, then a code from the new entry. Two-factor stays on '
         + 'the whole time. They are given new backup codes \u2014 the old ones stop working \u2014 '
         + 'and are signed out everywhere except the device they are using.\u000A\u000A'
         + 'IF A CLIENT ASKS. It is genuine and it is from us. Nothing is wrong with their '
         + 'account. After finishing they should delete the OLD \u201CSV Capital\u201D entry from '
         + 'their authenticator app, which no longer works; the new one has the month in its '
         + 'name. Somebody who has lost their phone '
         + 'cannot do this step; they sign in with a backup code as before, and are asked again '
         + 'after.\u000A\u000A'
         + 'THE APP. A client using app version 5.3 or earlier does not see the request there, '
         + 'only on the website. Version 5.4 shows it.',
         'Client side: Portal \u2192 Profile \u2192 Security \u2192 \u201CSet up two-factor again\u201D '
         + '(shown only to clients it applies to). A client who has done it appears in Console '
         + '\u2192 Compliance \u2192 Audit Log as \u201Creplaced their two-factor key\u201D.']);
      if (rowCount) console.log('✅ Announced the two-factor key replacement.');
      /* The clients were then written to as well. Staff reading this notice
         will be the ones who take the replies, so it has to say so — added to
         the notice as first written, and only where nobody has reworded it. */
      await pool.query(
        `UPDATE feature_announcements
            SET body = body || $2
          WHERE id = $1 AND body LIKE '%Version 5.4 shows it.' AND body NOT LIKE '%THEY HAVE ALSO BEEN EMAILED%'`,
        ['totp-replace-2026-12',
         '\u000A\u000ATHEY HAVE ALSO BEEN EMAILED. Each of these clients was sent one email, from '
         + 'the platform, headed \u201CPlease set up two-factor authentication again on your SV '
         + 'Capital account\u201D. It explains the same thing and lists the steps. It contains no '
         + 'sign-in link, on purpose, and says so \u2014 a client who asks whether it is genuine can '
         + 'be told that is how to tell. Console \u2192 Comms \u2192 Email Logs shows who it went to.']);
      /* A count and nothing else, so the directors can be told how far this
         has got without anybody opening the database. */
      const { rows } = await pool.query(
        `SELECT COUNT(*) FILTER (WHERE totp_enabled AND totp_set_at IS NULL)     AS due,
                COUNT(*) FILTER (WHERE totp_enabled AND totp_set_at IS NOT NULL) AS done
           FROM users WHERE role NOT IN ('admin', 'director')`);
      console.log(`🔑 Two-factor keys: ${rows[0].due} client(s) still to replace theirs, ${rows[0].done} on a key set since the fix.`);
    });

    await step("85. Announce the address and ID type in the app", async () => {
      const { rowCount } = await pool.query(
        `INSERT INTO feature_announcements
           (id, title, body, where_to_find, area, audience, icon, published_at, created_by)
         VALUES ($1,$2,$3,$4,'portal','staff','fa-mobile-screen', NOW(), 'setup')
         ON CONFLICT (id) DO NOTHING`,
        ['app-address-id-type-2026-12',
         'The app now takes a full address, and an ID can be uploaded from it',
         'WHAT CHANGED. Two things a client could do on the website and not in the app.\u000A'
         + '• ADDRESS. The app\u2019s profile had city and province only. It now has the same '
         + 'address search, street address, suburb and postal code as the website, saved to the '
         + 'same place.\u000A'
         + '• IDENTITY DOCUMENTS. Uploading an ID from the app did not work: the upload asks '
         + 'which kind of ID it is (SA ID, passport, or asylum permit), and the app had nowhere '
         + 'to answer. It has now. The app also no longer offers \u201CSelfie\u201D as a '
         + 'document type, which the website stopped offering some time ago.\u000A\u000A'
         + 'WHO HAS IT. Clients on app version 5.4 (build 96) or later, once that build is in '
         + 'the stores. A client on an older version still sees the old profile and still cannot '
         + 'upload an ID from the app \u2014 ask them to update, or to use the website for that '
         + 'one step.\u000A\u000A'
         + 'IF A CLIENT SAYS THE APP WOULD NOT TAKE THEIR ID, that was this, and it is not '
         + 'something they did wrong.',
         'In the app: Profile \u2192 Personal Information \u2192 Address Search. And Profile \u2192 '
         + 'Upload Document \u2192 Document Type \u201CSouth African ID / Passport\u201D \u2192 ID '
         + 'Document Type. What a client enters shows where it always has: Console \u2192 Clients '
         + '\u2192 open a client \u2192 Street Address, and the KYC queue for the document.']);
      if (rowCount) console.log('✅ Announced the address and ID type in the app.');
    });

    await step("84. Announce that scan alerts are now one daily summary", async () => {
      const { rowCount } = await pool.query(
        `INSERT INTO feature_announcements
           (id, title, body, where_to_find, area, audience, icon, published_at, created_by)
         VALUES ($1,$2,$3,$4,'admin','staff','fa-shield-halved', NOW(), 'setup')
         ON CONFLICT (id) DO NOTHING`,
        ['attack-alerts-daily-2026-12',
         'Scan alerts now arrive once a day; anything aimed at us is still immediate',
         'WHY. In their first six days the attempted-hack alerts sent sixteen emails to '
         + 'directors@svcapital.co.za. Every one was about an automated scan — the kind every '
         + 'public website receives — and six arrived on one day. An inbox that fills with '
         + 'messages needing no action is one people stop opening, and then the message that '
         + 'matters is missed.\u000A\u000A'
         + 'WHAT CHANGED. There are now two speeds.\u000A'
         + '• IMMEDIATE, as before — within about two minutes, and at most every 15 minutes '
         + 'while it continues: a signed-in client trying to change or read what clients cannot, '
         + 'or calling staff functions; a payment notification Paystack did not sign; an '
         + 'identity result Smile ID did not sign; and staff sign-ins refused again and again.\u000A'
         + '• ONE SUMMARY A DAY, at 07:00: scans for secret files and source code, attack '
         + 'strings in a web address, client sign-ins refused for too many tries, and a client '
         + 'refused an unusual number of times.\u000A\u000A'
         + 'HOW TO TELL THEM APART. The summary’s subject line reads "Attempted hack detected — '
         + 'daily summary: …" and needs no action unless something in it looks familiar. Any '
         + 'other "Attempted hack detected" message is the immediate kind and deserves a look '
         + 'the same day.\u000A\u000A'
         + 'A DAY WITH NOTHING TO REPORT SENDS NOTHING. No summary is not a fault.',
         'The directors@svcapital.co.za inbox, at about 07:00. To act on an immediate alert '
         + 'that names a client: Console → Clients → search for the email address in the alert.']);
      if (rowCount) console.log('✅ Announced the daily scan summary.');
      /* The first notice promised "background scanning at most once an hour".
         Somebody who has not dismissed it yet should not be told that. Only
         the one sentence is replaced, and only if it is still there — wording
         somebody has edited is left as they left it. */
      await pool.query(
        `UPDATE feature_announcements
            SET body = replace(body,
                  'it continues; background scanning at most once an hour. A single stray request is not reported at all.',
                  'it continues; background scanning is held for one summary a day, at 07:00. A single stray request is not reported at all.')
          WHERE id = 'attack-alerts-2026-12'
            AND body LIKE '%background scanning at most once an hour%'`);
    });

    await step("83. Announce the attempted-hack alerts", async () => {
      const { rowCount } = await pool.query(
        `INSERT INTO feature_announcements
           (id, title, body, where_to_find, area, audience, icon, published_at, created_by)
         VALUES ($1,$2,$3,$4,'admin','staff','fa-shield-halved', NOW(), 'setup')
         ON CONFLICT (id) DO NOTHING`,
        ['attack-alerts-2026-12',
         'Attempted hacks are now emailed to directors@svcapital.co.za',
         'WHAT IT DOES. The platform already refused these requests; until now nobody was told. '
         + 'It now counts them and, when one source has done enough to be worth a person’s '
         + 'attention, emails directors@svcapital.co.za with who, when, what they tried and what '
         + 'to do about it.\u000A\u000A'
         + 'WHAT IT WATCHES FOR.\u000A'
         + '• A signed-in client trying to change or read records clients cannot, or calling '
         + 'functions only staff may use — what the attacker of 13 December did.\u000A'
         + '• A payment notification Paystack did not sign, or an identity-check result Smile ID '
         + 'did not sign.\u000A'
         + '• Sign-in attempts refused again and again from one address.\u000A'
         + '• Scans for secret files, backups and the platform’s source code, and attack strings '
         + 'in a web address.\u000A\u000A'
         + 'WHAT AN ALERT MEANS. Somebody tried. Every request in it was refused — it is not a '
         + 'report that anything was read, changed or taken. An alert marked "aimed at the '
         + 'platform" names an account and deserves a look the same day; one about an automated '
         + 'scan is for your information and needs no action.\u000A\u000A'
         + 'HOW OFTEN. One email describes everything due at that moment. An attack aimed at the '
         + 'platform is reported within about two minutes and then at most every 15 minutes while '
         + 'it continues; background scanning is held for one summary a day, at 07:00. A single stray request is '
         + 'not reported at all.\u000A\u000A'
         + 'WHAT IT DOES NOT DO. It blocks nobody and suspends no account — that stays a '
         + 'decision for a person. A staff member refused a tool they have not been given is '
         + 'never counted.',
         'The directors@svcapital.co.za inbox — the subject line begins "Attempted hack '
         + 'detected". There is nothing to switch on in the console. To act on one that names a '
         + 'client: Console → Clients → search for the email address in the alert.']);
      if (rowCount) console.log('✅ Announced the attempted-hack alerts.');
    });

    await step("82. Announce that clients are pointed at the platform while the main site is down", async () => {
      const { rowCount } = await pool.query(
        `INSERT INTO feature_announcements
           (id, title, body, where_to_find, area, audience, icon, published_at, created_by)
         VALUES ($1,$2,$3,$4,'both','staff','fa-triangle-exclamation', NOW(), 'setup')
         ON CONFLICT (id) DO NOTHING`,
        ['main-site-suspended-2026-12',
         'svcapital.co.za is showing "Account Suspended" — clients are pointed at the platform instead',
         'WHAT HAPPENED. On 15 December 2026 the main website, svcapital.co.za, began showing its '
         + 'hosting provider’s "Account Suspended" page. That site is hosted separately from the '
         + 'platform. The platform — platform.svcapital.co.za, the portal, the app and this console '
         + '— is not affected and has been working throughout.\u000A\u000A'
         + 'WHAT WE CHANGED SO CLIENTS ARE NOT SENT THERE.\u000A'
         + '• The Fraud Alerts page gave www.svcapital.co.za as our official website, in the '
         + 'channels list and in the footer. Both now give platform.svcapital.co.za.\u000A'
         + '• Two text messages — "your deposit has been confirmed" and "your investment has '
         + 'matured" — told clients to log in at svcapital.co.za. They now give the platform’s '
         + 'address.\u000A\u000A'
         + 'WHAT STILL NAMES THE MAIN SITE. The definition of "Website" in the Terms of Use, and '
         + 'the address printed at the foot of statements and tax documents. Those are wording, '
         + 'not something a client follows to log in, and were left as they are.\u000A\u000A'
         + 'IF A CLIENT ASKS. The main website is temporarily unavailable; their account and money '
         + 'are not on it. They sign in at platform.svcapital.co.za or in the app, as always.\u000A\u000A'
         + 'WHEN THE MAIN SITE IS BACK, tell whoever maintains the platform, so the Fraud Alerts '
         + 'page can give www.svcapital.co.za again.',
         'What clients now see: platform.svcapital.co.za/fraud-alerts → "Stay connected through '
         + 'our official channels" → Website. The main site itself is restored through its '
         + 'hosting provider’s client area, not from this console.']);
      if (rowCount) console.log('✅ Announced the main-site suspension and where clients are pointed.');
    });

    await step("81. Announce that the public page now says Group accounts", async () => {
      const { rowCount } = await pool.query(
        `INSERT INTO feature_announcements
           (id, title, body, where_to_find, area, audience, icon, published_at, created_by)
         VALUES ($1,$2,$3,$4,'both','staff','fa-people-group', NOW(), 'setup')
         ON CONFLICT (id) DO NOTHING`,
        ['groups-page-wording-2026-12',
         'The public page now says "Group accounts", not "Stokvels"',
         'WHAT CHANGED. The page at platform.svcapital.co.za/groups was titled "Stokvels" and '
         + 'called the product a stokvel account throughout. It is now "Group savings accounts", '
         + 'and the product is a group account — the name it has had in the portal and the app '
         + 'since November.\u000A\u000A'
         + 'WHY. The account is for any group that saves together: a family, friends saving for a '
         + 'trip, an investment club, a stokvel. A page that said only "stokvels" told the others '
         + 'it was not for them.\u000A\u000A'
         + 'STOKVELS ARE STILL NAMED. The line under the logo reads "Group accounts · families, '
         + 'friends, stokvels & clubs", and the description a search engine shows says the same, '
         + 'so somebody searching for a stokvel account still finds the page.\u000A\u000A'
         + 'WHAT TO SAY TO A CLIENT. "Group account". To open one: My Accounts → Add Account → '
         + 'Investment & Savings Group — the page now gives those three names, as they appear on '
         + 'screen.\u000A\u000A'
         + 'THE RULES HAVE NOT CHANGED, and nor has the clause of the Terms that governs them: it '
         + 'is still clause 26, "Stokvel (Group) Accounts". What the page says about the mandate, '
         + 'notice, fees and risk is word for word what it said before.',
         'platform.svcapital.co.za/groups. From the home page: the footer, under Get in Touch → '
         + '"Group accounts & stokvels" (it read "Stokvels & savings groups").']);
      if (rowCount) console.log('✅ Announced the Group accounts wording.');

      /* Yesterday's notice about the address named the home-page link by
         what it then said. Brought up to date where nobody has reworded it. */
      await pool.query(`
        UPDATE feature_announcements
           SET where_to_find = replace(where_to_find, '"Stokvels & savings groups"', '"Group accounts & stokvels"')
         WHERE id = 'groups-page-address-2026-12'`);
    });

    await step("80. Announce that the group accounts page has moved to /groups", async () => {
      const { rowCount } = await pool.query(
        `INSERT INTO feature_announcements
           (id, title, body, where_to_find, area, audience, icon, published_at, created_by)
         VALUES ($1,$2,$3,$4,'both','staff','fa-people-group', NOW(), 'setup')
         ON CONFLICT (id) DO NOTHING`,
        ['groups-page-address-2026-12',
         'The public page about group accounts is now at /groups',
         'WHAT CHANGED. The page that explains group accounts was at '
         + 'platform.svcapital.co.za/stokvels. It is now at platform.svcapital.co.za/groups.\u000A\u000A'
         + 'WHY. A stokvel is one kind of group that uses these accounts. A family saving for a '
         + 'wedding, friends saving for a trip and an investment club are others, and an address '
         + 'that says "stokvels" tells them it is not for them.\u000A\u000A'
         + 'THE OLD ADDRESS STILL WORKS. Anybody who opens /stokvels — from an old message, a '
         + 'search result or something printed — is taken to /groups automatically, with any '
         + 'tracking or referral code on the link kept. Nothing already sent out is broken.\u000A\u000A'
         + 'USE THE NEW ONE from now on, in posts, emails and anything printed.\u000A\u000A'
         + 'Only the address has changed. The page itself, and everything in the portal and the '
         + 'app, is as it was.',
         'platform.svcapital.co.za/groups — and from the home page: the footer, under Get in '
         + 'Touch → "Group accounts & stokvels".']);
      if (rowCount) console.log('✅ Announced the /groups address.');
    });

    await step("79. Announce email confirmation for new accounts", async () => {
      const { rowCount } = await pool.query(
        `INSERT INTO feature_announcements
           (id, title, body, where_to_find, area, audience, icon, published_at, created_by)
         VALUES ($1,$2,$3,$4,'both','staff','fa-envelope-circle-check', NOW(), 'setup')
         ON CONFLICT (id) DO NOTHING`,
        ['email-confirmation-2026-12',
         'New clients are asked to confirm their email address',
         'WHY. Anybody could open an account under any email address — nothing was ever sent '
         + 'to it that had to come back. So an account could carry a stranger’s address, and '
         + 'everything we sent about it went to them.\u000A\u000A'
         + 'WHAT A NEW CLIENT SEES. When they sign up they are emailed a link, "Confirm your '
         + 'email address for SV Capital". It opens a page with one button; pressing it confirms. '
         + 'The link works for 3 days. Until then a banner at the top of their dashboard says the '
         + 'address is not confirmed and offers "Send it again".\u000A\u000A'
         + 'WHAT WAITS FOR IT. Only money leaving the account: a withdrawal and a gift are refused '
         + 'with "Please confirm your email address first". Everything else works — documents, '
         + 'top-ups, investing.\u000A\u000A'
         + 'WHO IS NOT ASKED. Every client who already had an account, and anybody whose account '
         + 'was created by staff or by an invitation. Only the public sign-up form asks.\u000A\u000A'
         + 'IF A CLIENT SAYS THE EMAIL NEVER CAME. Ask them to check spam, then press "Send it '
         + 'again" on their dashboard (one a minute, five a day). A password reset also confirms '
         + 'the address, because it too is a link only the holder of the address can open.\u000A\u000A'
         + 'IF SOMEBODY SAYS THEY NEVER OPENED AN ACCOUNT. They should ignore the email. Without '
         + 'the button being pressed, nothing can be paid out of that account. They can take the '
         + 'account over with "Forgot password" if they want it, or ask us to close it.\u000A\u000A'
         + 'An app that has not been updated shows no banner; the email and the refusal message '
         + 'both tell the client what to do.',
         'Client portal and app → the banner at the top of the dashboard → "Send it again". '
         + 'The client confirms from the email itself: the link opens platform.svcapital.co.za/confirm-email.']);
      if (rowCount) console.log('✅ Announced email confirmation.');
    });

    await step("78. Announce who may read the console's reports and change a person's tools", async () => {
      const { rowCount } = await pool.query(
        `INSERT INTO feature_announcements
           (id, title, body, where_to_find, area, audience, icon, published_at, created_by)
         VALUES ($1,$2,$3,$4,'admin','staff','fa-user-shield', NOW(), 'setup')
         ON CONFLICT (id) DO NOTHING`,
        ['staff-access-tightened-2026-12',
         'Staff access has been tightened in four places',
         'Found in the review that followed the attack of 13 December. If something you used '
         + 'yesterday now says "Forbidden", it is one of these four, and a director can put it right.\u000A\u000A'
         + 'THE CONSOLE’S REPORTS ARE FOR PEOPLE WHO HAVE THE CONSOLE. The dashboards, client '
         + 'personas, the referral list, the sign-up and investment funnels, gifts and the insights '
         + 'editor were open to every employee. They are now for admins, directors and anybody '
         + 'granted the Admin Console.\u000A\u000A'
         + 'ONLY A DIRECTOR CHANGES WHAT A PERSON CAN DO. A person’s job title, level, status, '
         + 'sign-in address and tools — and adding or removing a person — are a director’s to '
         + 'change. An admin or a fund manager can still edit the rest of a staff record.\u000A\u000A'
         + 'A JOB TITLE IS READ AS WORDS. "COO" and "CTO" in a title make a director. They used to '
         + 'be matched as letters anywhere in it, so a Coordinator, a Contractor and a Doctor signed '
         + 'in as directors. Anybody who had director access only because of that has lost it at '
         + 'their next sign-in; if they should have it, grant them the tools.\u000A\u000A'
         + 'THE PE MONITOR, COURSE GENERATOR AND CHANGE REQUESTS ASK FOR STAFF. They accepted any '
         + 'signed-in user. The PE monitor now needs the PE Monitor tool, and only a reviewer can '
         + 'change a change request’s status.',
         'To give somebody a tool: Director app → Employees → the person → app access. The '
         + 'Admin Console tool is what opens the reports above.']);
      if (rowCount) console.log('✅ Announced the tightened staff access.');
    });

    await step("77. Announce the code that joining a group now takes, and the other group changes", async () => {
      const { rowCount } = await pool.query(
        `INSERT INTO feature_announcements
           (id, title, body, where_to_find, area, audience, icon, published_at, created_by)
         VALUES ($1,$2,$3,$4,'both','staff','fa-people-group', NOW(), 'setup')
         ON CONFLICT (id) DO NOTHING`,
        ['group-invite-code-2026-12',
         'Joining a group now takes a code, and five other group rules have changed',
         'These came out of the security review. Clients will ask about the first one.\u000A\u000A'
         + 'ACCEPTING AN INVITATION TAKES A CODE. When somebody taps Accept, a six-digit code is '
         + 'sent to the email address or cell number THE INVITATION WAS SENT TO, and they type it '
         + 'in to join. It lasts 15 minutes; "Send a new code" sends another. Before this, anybody '
         + 'whose account listed the invited number or address could join — and a phone number '
         + 'on a profile can be edited to anything. An app too old to show the code box tells the '
         + 'member to update it or to accept at platform.svcapital.co.za.\u000A\u000A'
         + 'A SIGNATORY HAS TO BE VERIFIED. While a group is being founded, a nominee can only '
         + 'confirm as a signatory once their FICA is approved. They are told so when they try.\u000A\u000A'
         + 'SIGNATORIES SEE THE ACCOUNT NUMBER. A withdrawal request shows the bank and the account '
         + 'number, on screen and in the notification. It used to show only the bank’s name. '
         + 'This also fixes approved group withdrawals that could not be sent.\u000A\u000A'
         + 'NOTHING CHANGES A PAYOUT AFTER IT IS APPROVED. While a payout or a member’s exit is '
         + 'waiting to be paid, that member cannot be fined, and in a group that shares equally '
         + 'nobody new can join until it has been paid.\u000A\u000A'
         + 'A CLOSED OR SUSPENDED GROUP DOES NOTHING. Members can still read it; nothing in it can '
         + 'be changed, paid in, voted on or paid out.\u000A\u000A'
         + 'A WITHDRAWAL GOES TO THE VERIFIED ACCOUNT ON FILE. For a client and for a minor’s, '
         + 'trust’s or business sub-account, the server now requires the bank account to be '
         + 'approved and pays to that account, whatever the request says. The portal already '
         + 'worked this way; the server did not insist on it.',
         'Client portal and app → My groups → the invitation card → Accept, then enter the code. '
         + 'To see a group’s withdrawal requests with the account number: the group → Approvals. '
         + 'To approve a client’s bank account: Admin console → Clients → open the client → the '
         + 'Bank Account panel → Approve.']);
      if (rowCount) console.log('✅ Announced the group invitation code.');
    });

    await step("76. Announce the card payment reconciliation", async () => {
      const { rowCount } = await pool.query(
        `INSERT INTO feature_announcements
           (id, title, body, where_to_find, area, audience, icon, published_at, created_by)
         VALUES ($1,$2,$3,$4,'admin','staff','fa-scale-balanced', NOW(), 'setup')
         ON CONFLICT (id) DO NOTHING`,
        ['card-reconciliation-2026-12',
         'You can now check every card top-up against what Paystack actually took',
         'WHY IT EXISTS. Until 14 December 2026 a card top-up could be credited for more than the '
         + 'card was charged. That is closed. The logs cannot say whether it was ever used, because '
         + 'they do not record amounts — only Paystack knows what was paid. This asks it.\u000A\u000A'
         + 'WHAT IT DOES. For a period you choose, it fetches every successful charge from Paystack '
         + 'and sets each beside the wallet credit recorded for it. It reads both and changes '
         + 'neither.\u000A\u000A'
         + 'WHAT IT LISTS. A wallet credited more than was paid. A payment credited to a different '
         + 'account from the one it was made for. One payment credited twice. A "card" credit '
         + 'Paystack has no payment for. A payment in another currency. And the other way round: a '
         + 'client who was charged and never credited.\u000A\u000A'
         + 'A CLEAN RESULT says "Nothing wrong found", with credits a little under what was paid — '
         + 'the difference is the gateway fee.\u000A\u000A'
         + 'RUN IT FIRST for the whole of the past year, a year at a time, and then whenever you '
         + 'want to be sure. Admins and directors only. Each run is recorded in the audit log.',
         'Admin console → Transactions → "Reconcile card payments" (beside Export CSV). Choose the '
         + 'dates, press Run; "Export CSV" downloads the findings.']);
      if (rowCount) console.log('✅ Announced the card payment reconciliation.');
    });

    await step("75. Quarantine the accounts created in the attack of 13 December 2026", async () => {
      /* Six client accounts, registered by one script, that approved their
         own FICA and credited their own wallets through the table API. The
         hole is closed in services/clientWriteRules.js; this freezes what
         came through it. Nothing is deleted, the before-state goes to the
         audit log, and a second run does nothing. See the service. */
      const out = await require('../services/incident20261213').quarantine(pool);
      if (out.already) return;
      if (out.quarantined.length) {
        console.log(`✅ Quarantined ${out.quarantined.length} attack account(s): ${out.quarantined.join(', ')} — `
                  + `${out.transactions} transaction(s) voided.`);
      }
    });

    await step("74. Announce the email when solar distributions are credited", async () => {
      const { rowCount } = await pool.query(
        `INSERT INTO feature_announcements
           (id, title, body, where_to_find, area, audience, icon, published_at, created_by)
         VALUES ($1,$2,$3,$4,'admin','staff','fa-solar-panel', NOW(), 'setup')
         ON CONFLICT (id) DO NOTHING`,
        ['solar-distribution-email-2026-12',
         'You are now emailed when solar clients’ yearly distributions are paid',
         'NOBODY HAS TO OPEN EACH CLIENT TO SEE WHETHER THEY WERE PAID. Whenever a yearly solar '
         + 'distribution is credited to a wallet, every admin user is emailed the list.\u000A\u000A'
         + 'WHAT IS IN IT. Each client credited, with their client number; the pool and which '
         + 'year it was; the rate and the capital it was paid on; the amount; and the balance of '
         + 'the wallet it went to, after the credit. A sub-account’s distribution names the '
         + 'sub-account and shows that wallet.\u000A\u000A'
         + 'IT ALSO SAYS WHAT WAS NOT PAID. A payment that failed is listed with the reason. An '
         + 'anniversary that fell due that day with no rate posted for the pool’s year is '
         + 'listed too, on the day it arrives, with a count of everything still waiting on a '
         + 'rate. If the subject says "NOT paid", something needs a person.\u000A\u000A'
         + 'WHEN IT IS SENT. After the daily 06:10 run, and after a director distributes a pool '
         + 'from the console — and only when there is something to say. On a day with no solar '
         + 'anniversary there is no email.\u000A\u000A'
         + 'WHO GETS IT. Every active member of staff who can use the Admin Console, and anybody '
         + 'with an admin or director login. To add somebody, grant them the Admin Console app; '
         + 'to stop it, remove the app or deactivate them.\u000A\u000A'
         + 'Clients are not emailed by this. It is a notice to staff.',
         'Nothing to open: it arrives by email, subject "Solar distributions credited". To see '
         + 'or post a pool’s yearly rate: Admin console → Investment Pools → the solar pool → '
         + 'Returns. To change who receives it: Director app → Employees → the person → app access.']);
      if (rowCount) console.log('✅ Announced the solar distribution email.');
    });

    await step("73. Announce the referral list behind the Referred Investors card", async () => {
      const { rowCount } = await pool.query(
        `INSERT INTO feature_announcements
           (id, title, body, where_to_find, area, audience, icon, published_at, created_by)
         VALUES ($1,$2,$3,$4,'admin','staff','fa-handshake', NOW(), 'setup')
         ON CONFLICT (id) DO NOTHING`,
        ['referrals-list-2026-12',
         'The Referred Investors card now opens the list: who was referred, and by whom',
         'THE CARD USED TO SHOW A NUMBER AND, PRESSED, OPEN THE WHOLE CLIENT LIST. It now opens '
         + 'the referrals themselves.\u000A\u000A'
         + 'REFERRED CLIENTS. One row for each client who signed up with a referral code: their '
         + 'name, client number and email, the date they joined, their FICA status, what they have '
         + 'invested — and beside them the investor who referred them, with the code that was '
         + 'used.\u000A\u000A'
         + 'BY REFERRER. The same thing turned round: every investor whose code has been used, '
         + 'most referrals first, with how many of their referrals went on to invest, the '
         + 'conversion rate, and the capital those clients brought. "See who" on any row shows '
         + 'that investor’s referrals.\u000A\u000A'
         + 'SEARCH AND EXPORT. Search by a name, an email, a client number or a code, on either '
         + 'side of the referral. Export CSV saves exactly what is on screen, search and filter '
         + 'included.\u000A\u000A'
         + 'THREE THINGS WORTH KNOWING. (1) "Invested" is new capital, counted from the '
         + 'investments themselves; reinvested money is not counted twice and a cancelled '
         + 'investment is not counted at all. (2) Some clients typed a code that matches no '
         + 'investor — a typing mistake, or a campaign code. They are listed and marked '
         + 'Unmatched, with what they typed, rather than left out. (3) The number on the card is '
         + 'now the full count. It was counted from the clients loaded on your screen, so on a '
         + 'long client list it could read low.',
         'Admin console → Analytics → Investor Segments → press the Referred Investors card.']);
      if (rowCount) console.log('✅ Announced the referral list.');
    });

    await step("72. Announce the Fraud Alerts page", async () => {
      /* A public page rather than a console or portal screen, and announced
         anyway: it is the link staff will be asked for the first time a
         client forwards a message that claims to be from SV Capital, and the
         only way they know it exists is to be told. */
      const { rowCount } = await pool.query(
        `INSERT INTO feature_announcements
           (id, title, body, where_to_find, area, audience, icon, published_at, created_by)
         VALUES ($1,$2,$3,$4,'portal','staff','fa-shield-halved', NOW(), 'setup')
         ON CONFLICT (id) DO NOTHING`,
        ['fraud-alerts-page-2026-12',
         'There is now a Fraud Alerts page to send clients to',
         'A PUBLIC PAGE FOR ANYBODY UNSURE WHETHER A MESSAGE IS REALLY FROM US.\u000A\u000A'
         + 'It lists our official channels — the website, enquiry@svcapital.co.za and the '
         + 'WhatsApp line 072 226 9415 — and says in as many words that SV Capital has NO '
         + 'official Telegram channel. It then gives six warning signs of a scam, five things '
         + 'an investor can do to protect themselves, and what to do if something looks wrong: '
         + 'tell us by email or WhatsApp, and if money has moved, call their bank at once.\u000A\u000A'
         + 'WHEN TO USE IT. A client forwards a message, a WhatsApp or Telegram group, or a '
         + 'payment request in our name and asks whether it is real. Send them the link, and '
         + 'ask them to send what they received to the enquiry address so it is on record.\u000A\u000A'
         + 'It is linked from the Legal column of the website footer, from the "Your money is '
         + 'in safe hands" section, and from a short reminder under the Sign In and Get Started '
         + 'forms. The yellow strip across the top of the home page is temporary and will come '
         + 'down after the first few weeks; the other links stay.',
         'platform.svcapital.co.za/fraud-alerts.html — or from the home page: scroll to the '
         + 'footer → Legal → Fraud Alerts, directly under Complaints Policy.']);
      if (rowCount) console.log('✅ Announced the Fraud Alerts page.');
    });

    await step("71. Announce setup codes, real sign-out, and where staff are managed", async () => {
      const { rowCount } = await pool.query(
        `INSERT INTO feature_announcements
           (id, title, body, where_to_find, area, audience, icon, published_at, created_by)
         VALUES ($1,$2,$3,$4,'admin','staff','fa-user-shield', NOW(), 'setup')
         ON CONFLICT (id) DO NOTHING`,
        ['staff-setup-codes-and-signout-2026-12',
         'New staff get a setup code by email, "sign out" really signs out, and you can sign somebody else out',
         'FOUR CHANGES TO HOW STAFF GET IN AND OUT.\u000A\u000A'
         + 'A NEW MEMBER OF STAFF NO LONGER USES THEIR ID NUMBER. First sign-in used to accept '
         + 'the last four digits of an ID number as a temporary PIN — a number printed on a '
         + 'document other people hold copies of. It now takes a one-time SETUP CODE: six '
         + 'digits emailed to their work address when they enter it at the sign-in page, good '
         + 'for 15 minutes. If the email does not arrive, an administrator can issue a code and '
         + 'read it to them instead.\u000A\u000A'
         + 'FORGOTTEN PIN. The old "Reset Staff PIN" form said "Reset link sent!" and sent '
         + 'nothing. Somebody who has forgotten their PIN and has not yet set up an '
         + 'authenticator now taps "I’ve forgotten my PIN", gets a setup code from an '
         + 'administrator, and chooses a new PIN as they set up.\u000A\u000A'
         + 'SIGNING OUT NOW ENDS THE SESSION. It used to clear the browser and leave the session '
         + 'itself good for up to eight hours. Signing out ends it; "Sign out all devices" ends '
         + 'every one; so does a password reset; and a deactivated account is signed out within '
         + 'seconds rather than at the end of the day. You can also sign SOMEBODY ELSE out of '
         + 'every device — for a lost laptop, or somebody who has left.\u000A\u000A'
         + 'A COPIED SESSION IS NO USE ELSEWHERE. A session is now tied to the browser it was '
         + 'opened in. Nothing to do; you will not notice it.\u000A\u000A'
         + 'A CORRECTION. The last notice said to look under Settings → Staff & Roles to see '
         + 'who had set up an authenticator. That table was built from the wrong list and showed '
         + 'almost nobody. It is rebuilt and now lists every member of staff, with those who '
         + 'cannot sign in yet at the top.',
         'To issue a setup code, clear a lost authenticator, or sign somebody out everywhere: '
         + 'Director app → Employees → the key icon beside their name ("Sign-in & security"), '
         + 'or Admin console → Settings → Staff & Roles → the buttons on their row. Both do '
         + 'the same thing and both are recorded in the audit log. To sign yourself out everywhere: '
         + 'Admin console → Settings → Active Sessions → Sign Out All Devices. A new member of '
         + 'staff needs nothing from you unless their email fails: they go to the staff sign-in page '
         + 'and enter their work email.']);
      if (rowCount) console.log('✅ Announced setup codes and real sign-out.');
    });

    await step("70. Retire the opt-in 2FA notice, which step 69 overtook", async () => {
      /* Step 68 asked staff to please turn two-factor on and said enrolment was
         theirs to do. One deploy later it is compulsory and the PIN no longer
         signs anybody in, so that notice now tells people something false about
         how to get into the console. Switched off rather than rewritten: its
         replacement says all of it and more, and two notices on one subject is
         how somebody ends up following the older one.

         Guarded on the original wording, so a notice somebody has already
         edited is left exactly as they left it. */
      const { rowCount } = await pool.query(
        `UPDATE feature_announcements
            SET active = false
          WHERE id = 'staff-2fa-pin-login-2026-12'
            AND active
            AND POSITION('please turn it on' IN COALESCE(title, '')) > 0`);
      if (rowCount) console.log('✅ Retired the opt-in 2FA notice — step 69 replaces it.');
    });

    await step("69. Announce that the authenticator code has replaced the staff PIN", async () => {
      const { rowCount } = await pool.query(
        `INSERT INTO feature_announcements
           (id, title, body, where_to_find, area, audience, icon, published_at, created_by)
         VALUES ($1,$2,$3,$4,'admin','staff','fa-mobile-screen-button', NOW(), 'setup')
         ON CONFLICT (id) DO NOTHING`,
        ['staff-login-authenticator-only-2026-12',
         'Your PIN no longer signs you in — the six digits are now your Google Authenticator code',
         'The staff login asks for the same six digits it always did, but they now come '
         + 'from Google Authenticator instead of from memory. THE PIN WILL NOT SIGN YOU IN, '
         + 'on any account, from the moment this deploys.\u000A\u000A'
         + 'FIRST TIME: enter your email, and if you have not set up an authenticator yet you '
         + 'will be asked for your existing PIN ONCE. That gets you a QR code, not a session — '
         + 'scan it, type the code it shows, and you are in. Nobody was enrolled when this '
         + 'shipped, so this is how everyone gets across; it takes about a minute and the PIN '
         + 'stops working for setup the moment you finish.\u000A\u000A'
         + 'SAVE THE EIGHT RECOVERY CODES. They are shown exactly once. With your recovery PIN '
         + 'they are the only way in if you lose your phone — each works once, and we ask for '
         + 'both so that a lost phone does not leave a single secret standing between anyone '
         + 'and the console.\u000A\u000A'
         + 'YOUR PIN IS NOW A RECOVERY PIN. Keep it. It is asked for when you set up an '
         + 'authenticator and when you use a recovery code, and nowhere else.\u000A\u000A'
         + 'CHANGING PHONES: there is no longer a way to switch two-factor off, because an '
         + 'account with no authenticator cannot be signed into at all. Use “Move to a new '
         + 'phone”, which asks for a code from the old one and the new one and swaps them in '
         + 'one step, so there is never a moment you cannot get in.\u000A\u000A'
         + 'THE PASSWORD LOGIN IS COVERED TOO. An admin or director signing in at /login.html '
         + 'with an email and password is now asked to set up an authenticator before being let '
         + 'through — otherwise the second door would have made all of this optional. Clients '
         + 'are unaffected: two-factor stays theirs to choose.',
         'The staff sign-in is unchanged at /team/login.html — the code just comes from your '
         + 'phone now. “I don’t have my phone” on that screen is the recovery route. To change '
         + 'devices: Settings → Account Security → Move to a new phone. To see who has enrolled, '
         + 'Settings → Staff & Roles → the “2FA · PIN login” column. If somebody has lost both '
         + 'their phone and their recovery codes, an admin clears their authenticator from that '
         + 'same column and they set it up again at the sign-in screen.']);
      if (rowCount) console.log('✅ Announced the authenticator-only staff login.');
    });

    /* STEP 68 WAS DELETED, and it is worth saying why rather than leaving a
       gap in the numbering.

       It announced two-factor as an OPT-IN: "please turn it on", "enrolment is
       yours to do", "turning 2FA off asks for a current code". One deploy
       later the authenticator replaced the PIN outright, enrolment happens at
       the sign-in screen, and 2FA cannot be turned off at all — so every
       instruction in it had become false, in the particular way that sends
       somebody hunting for a setting that is not there, during the one week
       they most need the right instructions. Step 69 says all of it correctly.

       Deleted rather than left in place with step 70 cleaning up after it,
       because the order those two run in decides the outcome and the order was
       wrong: steps execute top to bottom, 70 sits above 68, so on a database
       that had NEITHER notice — production, which never took the opt-in
       deploy — 70 found nothing to retire, and then 68 inserted the false
       notice with nothing left to remove it. It only looked right on staging,
       where 68 had already run that morning. Removing the INSERT makes the
       ordering irrelevant: a fresh environment never gets it, and step 70
       still retires it wherever it already exists. */

    await step("67. Announce the notice fund's client-facing page", async () => {
      const { rowCount } = await pool.query(
        `INSERT INTO feature_announcements
           (id, title, body, where_to_find, area, audience, icon, published_at, created_by)
         VALUES ($1,$2,$3,$4,'both','staff','fa-file-lines', NOW(), 'setup')
         ON CONFLICT (id) DO NOTHING`,
        ['notice-fund-client-document-2026-12',
         'There is now a client-facing page explaining the notice fund',
         'The 30-day notice fund had a panel in the group workspace and a detailed note '
         + 'for staff, but nothing a committee could read, print and take to a meeting. '
         + 'There is now a page that says in full what the panel summarises: that the 1% '
         + 'platform fee is charged ON TOP so the full amount reaches the fund, that the '
         + 'minimum is measured against what reaches the fund rather than what leaves the '
         + 'wallet, that money out needs at least 30 days and is priced on the day the '
         + 'notice ends, that it comes back to the GROUP’S WALLET and still needs the '
         + 'signatories before it can leave the group, and that the monthly return is a '
         + 'PROJECTION which is replaced by the month’s actual once it is posted. It '
         + 'carries a worked example, the FSP disclosure, and a plain list of what the '
         + 'fund is not — not a bank deposit, not instant access, not guaranteed. IT IS '
         + 'MARKED A DRAFT until notice_fund_live is switched on, and the draft notice '
         + 'clears itself the moment it is: the fund is held back until finance and '
         + 'compliance approve “the fund, its documents and its pricing”, and this is one '
         + 'of those documents. A check pins its figures to the code, so if the fee or the '
         + 'notice period ever moves, the page cannot quietly go on saying the old number.',
         'The page is /group-notice-fund.html. Groups reach it from Portal → the group → '
         + 'Investments → the notice fund panel → “How this fund works”. To release it, '
         + 'switch notice_fund_live on; also remove the noindex line from the page if it '
         + 'should appear in search.']);
      if (rowCount) console.log('✅ Announced the notice fund client page.');
    });

    await step("66. Announce that a chairperson can hand the chair over", async () => {
      const { rowCount } = await pool.query(
        `INSERT INTO feature_announcements
           (id, title, body, where_to_find, area, audience, icon, published_at, created_by)
         VALUES ($1,$2,$3,$4,'portal','everyone','fa-user-tie', NOW(), 'setup')
         ON CONFLICT (id) DO NOTHING`,
        ['stokvel-chair-handover-2026-12',
         'A group can change its chairperson itself',
         'Standing down as chairperson used to mean speaking to us, because the chair is '
         + 'two things at once: the office, and the group’s account. Moving one without '
         + 'the other leaves either two people with the chairperson’s powers or an '
         + 'account belonging to somebody who no longer runs the group. A chairperson '
         + 'can now offer the chair to any active member from the group’s People tab, '
         + 'and when that member ACCEPTS, both move together. NOTHING HAPPENS UNTIL THEY '
         + 'ACCEPT — an account holding a group’s savings should not land on somebody '
         + 'who has not said yes, which is the same reason a signatory confirms their '
         + 'own appointment. The offer can be withdrawn by the chairperson or turned '
         + 'down by the member, the whole group is told when it is made and when it is '
         + 'taken up, and the outgoing chairperson stays in the group as an ordinary '
         + 'member with their share untouched. WHO MAY SIGN FOR THE GROUP’S MONEY DOES '
         + 'NOT CHANGE: that is the mandate, and a chairperson could never move the '
         + 'money alone in the first place.',
         'Portal → Sub-accounts → open the group → People → “Hand the chair over” (the '
         + 'chairperson). The member who has been asked sees Accept or Not now on the '
         + 'same tab. Shows in Compliance & Audit as stokvel.chair_offered and '
         + 'stokvel.chair_handed_over.']);
      if (rowCount) console.log('✅ Announced chairperson handover.');
    });

    await step("65. Announce that a chairperson can appoint a committee", async () => {
      const { rowCount } = await pool.query(
        `INSERT INTO feature_announcements
           (id, title, body, where_to_find, area, audience, icon, published_at, created_by)
         VALUES ($1,$2,$3,$4,'portal','everyone','fa-user-gear', NOW(), 'setup')
         ON CONFLICT (id) DO NOTHING`,
        ['stokvel-chairperson-appoints-2026-12',
         'A group’s chairperson can now appoint a treasurer and a secretary',
         'The platform has always said “the chairperson, secretary or treasurer” can '
         + 'invite members, record a fine, plan a payout and propose a change to the '
         + 'mandate — but there was no way to make anybody a treasurer or a secretary. '
         + 'Every group’s roster said “Member” beside everyone except the person who '
         + 'opened it, and that one person carried every committee power alone, with no '
         + 'way to share it or hand it over while they were away. The chairperson can '
         + 'now set a member’s office from the group’s People tab, and take it back the '
         + 'same way. THE WHOLE GROUP IS TOLD when it changes, because an office lets '
         + 'its holder invite people and fine the other members. AN OFFICE IS NOT A '
         + 'SIGNATURE: who may sign for the group’s money is still the mandate, granted '
         + 'by each signatory’s own act to the quorum, and nothing here touches it. The '
         + 'chairperson is deliberately not on the list — the chair also owns the '
         + 'group’s account, so handing it over moves the account too and we do that '
         + 'with the group.',
         'Portal → Sub-accounts → open the group → People → the Office column beside '
         + 'each member (the chairperson sees a dropdown; everybody else sees the office '
         + 'as text). Changes show in Compliance & Audit as stokvel.role_changed.']);
      if (rowCount) console.log('✅ Announced chairperson role assignment.');
    });

    await step("64. Announce finding a client by sub-account number", async () => {
      const { rowCount } = await pool.query(
        `INSERT INTO feature_announcements
           (id, title, body, where_to_find, area, audience, icon, published_at, created_by)
         VALUES ($1,$2,$3,$4,'admin','staff','fa-magnifying-glass', NOW(), 'setup')
         ON CONFLICT (id) DO NOTHING`,
        ['sub-account-number-search-2026-12',
         'A sub-account number now finds the client it belongs to',
         'Searching the investor list for a sub-account number — the SA- number '
         + 'printed on the statement a client is reading to you over the phone — used '
         + 'to return the sub-account row on its own, under a heading saying "0 '
         + 'investors", with nothing to say whose account it was. The search now '
         + 'matches the parent too, so you get the client and their sub-accounts '
         + 'together, exactly as if you had searched the client’s name. Part of the '
         + 'number is enough, and the sub-account’s name works as well. The '
         + 'sub-account number is also now listed in the client’s own profile, beside '
         + 'each sub-account, so you can read them all off one screen instead of '
         + 'opening each in turn.',
         'Console → Clients → the search box (type the SA- number). The numbers are '
         + 'listed at Console → Clients → open a client → Sub-accounts tab → '
         + '“Account No.”.']);
      if (rowCount) console.log('✅ Announced sub-account number search.');
    });

    await step("63. Announce adding funds to a sub-account by hand", async () => {
      const { rowCount } = await pool.query(
        `INSERT INTO feature_announcements
           (id, title, body, where_to_find, area, audience, icon, published_at, created_by)
         VALUES ($1,$2,$3,$4,'admin','staff','fa-wallet', NOW(), 'setup')
         ON CONFLICT (id) DO NOTHING`,
        ['sub-account-manual-credit-2026-12',
         'Funds can be added to a sub-account’s wallet by hand',
         'A sub-account holds its own wallet, separate from its parent’s, and there '
         + 'was no way to put money into it by hand — the manual credit could only '
         + 'reach the parent. There is now an Add Funds button on the sub-account '
         + 'itself. IT CREDITS THAT SUB-ACCOUNT AND NOT THE PARENT: the two are '
         + 'separate pots, and the window says which one it is about before you '
         + 'confirm. A closed sub-account is refused, because closing one sweeps its '
         + 'wallet and settles it, so a credit afterwards would sit where nobody can '
         + 'use it. Every manual credit — to a client or a sub-account — is now '
         + 'assessed by the AML rules and written to the audit log with your name on '
         + 'it. The Add Funds button on the client list used to do neither; it now '
         + 'opens the same window as everything else, with a notes field and a '
         + 'confirmation instead of a browser prompt.',
         'Console → Clients → open a client → Sub-accounts tab → open a sub-account → '
         + '“Add Funds”, beside Wallet Balance. For a client’s own wallet it is the '
         + 'Add Funds button on their row in Console → Clients. Both show in '
         + 'Compliance & Audit as wallet.manual_credit.']);
      if (rowCount) console.log('✅ Announced sub-account manual credit.');
    });

    await step("62. Announce that the home page cards follow the product record", async () => {
      const { rowCount } = await pool.query(
        `INSERT INTO feature_announcements
           (id, title, body, where_to_find, area, audience, icon, published_at, created_by)
         VALUES ($1,$2,$3,$4,'admin','staff','fa-house-chimney', NOW(), 'setup')
         ON CONFLICT (id) DO NOTHING`,
        ['homepage-cards-from-products-2026-12',
         'Editing a product now changes its card on the public home page',
         'The product cards on svcapital.co.za were hand-written markup, and the page only '
         + 'showed or hid them — so a product edited in the console changed its own detail view '
         + 'and left the card in front of it saying something else. The solar card was the one '
         + 'where every leftover showed at once: “5–7 yrs”, three tier rows quoting 5, 6 and '
         + '7-year pools that have closed, a R10 000 minimum, and “Avg. Return 12.00%” on a '
         + 'product with no matured pool anywhere behind it. The term, the minimum, the partner '
         + 'and the headline figure are now read from the product, and the tier rows only show '
         + 'where a family really has more than one product to compare. THE HEADLINE FIGURE IS '
         + 'THREE DIFFERENT NUMBERS AND THE CARD NOW SAYS WHICH: the average a product’s '
         + 'matured pools actually paid, labelled “Avg. Return”; failing that, the target of a '
         + 'pool it is raising now, labelled “Target Return”; and only failing both, the '
         + 'product’s benchmark — which is the hurdle a performance fee is charged above, not a '
         + 'return anybody was paid, and is never labelled an average. A field you leave empty '
         + 'is left as the page has it, so a half-filled product cannot blank a card.',
         'Console → Products → open a product → Term (months), Minimum Investment, Partner Name '
         + 'and Benchmark Rate, plus “Show on home page”. The target return comes from the pool: '
         + 'Console → Investment Pools → the open pool → “Target Return”. The home page is '
         + 'svcapital.co.za; the card updates on the next load.']);
      if (rowCount) console.log('✅ Announced the product-driven home page cards.');
    });

    await step("61. Announce one name for the target return", async () => {
      const { rowCount } = await pool.query(
        `INSERT INTO feature_announcements
           (id, title, body, where_to_find, area, audience, icon, published_at, created_by)
         VALUES ($1,$2,$3,$4,'both','everyone','fa-bullseye', NOW(), 'setup')
         ON CONFLICT (id) DO NOTHING`,
        ['target-return-one-name-2026-12',
         'A pool’s target return is called a target return everywhere now',
         'Clients were reading “Target Return” and “Benchmark” as two different numbers, and so were '
         + 'we: the console asked for a pool’s rate under the label “Benchmark Rate”, while the '
         + 'marketplace card printed the same figure to the client as a benchmark and the pool '
         + 'listing called it a target. It is one number — what the pool aims to return — and it is '
         + 'now called the target return on the pool card, in the new-pool notification, on the '
         + 'marketplace card, and on the form where staff enter it. Nothing about the figure itself '
         + 'has changed. THE PRODUCT’S “BENCHMARK RATE” IS DELIBERATELY STILL CALLED THAT: it is a '
         + 'different number, the hurdle a performance fee is charged above, and each field now says '
         + 'which it is. The public site’s fee wording is untouched for the same reason — “20% above '
         + 'benchmark” is a contractual term, not a pool’s target.',
         'Console → Investment Pools → create or edit a pool → “Target Return”. The product hurdle is '
         + 'Console → Products → “Benchmark Rate”.']);
      if (rowCount) console.log('✅ Announced the target-return naming.');
    });

    await step("60. Announce buttons, tables and preview on insight articles", async () => {
      const { rowCount } = await pool.query(
        `INSERT INTO feature_announcements
           (id, title, body, where_to_find, area, audience, icon, published_at, created_by)
         VALUES ($1,$2,$3,$4,'admin','staff','fa-table', NOW(), 'setup')
         ON CONFLICT (id) DO NOTHING`,
        ['insights-buttons-tables-preview-2026-12',
         'Insight articles can carry a button and a table, and you can see the page before you publish it',
         'The article editor could do headings, bold, lists, alignment and links, and nothing else — '
         + 'a call to action had to be an ordinary underlined link, and anything tabular had to be '
         + 'written out as a list. There are now two more buttons on the toolbar. A BUTTON is a link '
         + 'wearing a button’s clothes: it asks what it should say and where it should go, drops onto '
         + 'its own line so the alignment buttons can centre it, and only accepts https://, mailto: or '
         + 'a path starting with / — anything else is refused while you are writing rather than '
         + 'silently dropped at publish. A TABLE asks how many rows and columns and builds one with a '
         + 'proper header row; empty cells stay empty, the alignment buttons work inside a cell so a '
         + 'column of rands lines up on the right, and a wide table scrolls inside the article on a '
         + 'phone instead of dragging the whole page sideways. Merged cells are deliberately not '
         + 'offered: two tables beside each other are better than markup the published page cannot '
         + 'check. And there is now a PREVIEW button. It does not draw the article itself — it sends '
         + 'the draft to the server and shows you back exactly what the live page will render, in the '
         + 'live page’s own fonts and spacing. Anything the published page refuses appears in the '
         + 'preview as plain words, so a broken link or a mangled cell is something you see before a '
         + 'reader does rather than after.',
         'Console → Insights → open or create an article → the toolbar above the article box. The '
         + 'button and table icons sit beside the link icon; Preview is at the right-hand end.']);
      if (rowCount) console.log('✅ Announced insight buttons, tables and preview.');
    });

    await step("59. Announce that a notice fund's minimum can be changed", async () => {
      const { rowCount } = await pool.query(
        `INSERT INTO feature_announcements
           (id, title, body, where_to_find, area, audience, icon, published_at, created_by)
         VALUES ($1,$2,$3,$4,'admin','staff','fa-sliders', NOW(), 'setup')
         ON CONFLICT (id) DO NOTHING`,
        ['notice-fund-minimum-editable-2026-11',
         'A notice fund’s minimum can be changed without touching the database',
         'The minimum a group has to put into the 30-day notice fund at a time was asked for '
         + 'once, on the form that creates the fund, and then printed as text for ever. The '
         + 'panel’s only other control was open and close, and the fund is not reachable from '
         + 'the generic table editor — so changing the figure meant writing an UPDATE against '
         + 'the database by hand, on a fund whose every rate change is otherwise logged. The '
         + 'minimum is now a box on the fund’s row with a Save button beside it, it asks you '
         + 'to confirm the figure before it saves (R15 000 and R150 000 are one keystroke '
         + 'apart), and the change is written to the audit log by name, with what it was and '
         + 'what it became. The notice period is still fixed: a group was told a period and it '
         + 'is theirs. The minimum governs money not yet in — it does not disturb what a group '
         + 'already holds or a notice already given, but it does stop a group adding less than '
         + 'the new figure, and the panel says so.',
         'Console → Groups (Stokvels) → the 30-day notice fund card → the fund’s row → '
         + '“Minimum in at a time”. The change shows in Compliance & Audit as '
         + 'notice_fund.minimum_changed.']);
      if (rowCount) console.log('✅ Announced the editable notice-fund minimum.');
    });

    await step("58. Correct the handbook: FICA gates withdrawing, not investing", async () => {
      /* THE SEED CANNOT DO THIS. seedStandardCourses inserts the course
         ON CONFLICT (id) DO NOTHING and only writes its modules when that
         insert created a row, so editing STANDARD_COURSES changes nothing
         on any database that already has the course — which is every one
         of them, production included. Correcting the text up there and
         stopping would have left the wrong lesson live and looked fixed.

         WHAT WAS WRONG. The module taught "Clients cannot invest until
         their FICA status is Approved", and its quiz graded that as the
         right answer. The platform does not work that way and is not
         meant to: a client may invest at any FICA status, and may not
         withdraw until it is approved. Staff were being trained, and
         tested, on a rule the platform does not apply — on a regulated
         product, to clients who would find out.

         MATCHED ON THE OLD TEXT, so it is a no-op once corrected and
         leaves alone any module somebody has since rewritten. */
      const { rowCount } = await pool.query(
        `UPDATE course_modules
            SET content = REPLACE(content,
                  'Status moves from Pending → Submitted → Approved/Rejected. Clients cannot invest until their FICA status is Approved.</p>',
                  $1)
          WHERE content LIKE '%Clients cannot invest until their FICA status is Approved%'`,
        ['Status moves from Pending → Submitted → Approved/Rejected.</p>'
         + '<h3>What FICA Status Actually Gates</h3><p><strong>A client can invest before their '
         + 'FICA status is Approved. A client cannot withdraw.</strong> Money may reach the '
         + 'platform before we have identified who sent it; it may not leave until we have. '
         + 'Nothing an unverified client pays in can be taken out by them, and that is what stops '
         + 'the platform being used to move money. So do not tell a client their investment is '
         + 'blocked on FICA — it is not, and they will find that out. Tell them their '
         + '<em>withdrawal</em> will be, and that chasing their documents now is what keeps their '
         + 'money reachable later.</p>']);

      /* The graded answer, which is the half that actually marks somebody
         wrong for knowing how the platform works. */
      const { rowCount: quizzed } = await pool.query(
        /* THE TITLE CONDITION WAS TOO MUCH. On the first production run
           this reported "1 module text, 0 quiz": the content rewrite
           found its row, the quiz rewrite found none. Both WHERE clauses
           match the original seeded text in a local database, so the row
           in production is not titled what this expected — an older seed,
           or a title somebody edited.

           The quiz sentence alone is the honest guard: nothing else in
           any course contains it, so matching on it cannot touch another
           module, and a quiz that does not contain it is not the one this
           was written to correct. */
        `UPDATE course_modules
            SET quiz = $1::jsonb, key_points = $2::jsonb
          WHERE quiz::text LIKE '%clients cannot invest until FICA status is Approved%'`,
        [JSON.stringify([
          { question: 'What proof of address document is acceptable for FICA verification?',
            options: ['A handwritten letter from the client',
                      'A utility bill or bank statement not older than 3 months',
                      'A lease agreement from any year',
                      'A social media profile showing the client’s address'],
            correct: 1,
            explanation: 'FICA requires a utility bill or bank statement dated within the last 3 months — this proves current residency and is recent enough to be reliable.' },
          { question: 'A client’s FICA status is still Pending. What can they do?',
            options: ['Nothing — the account is frozen until FICA is Approved',
                      'They can invest, but they cannot withdraw until FICA is Approved',
                      'They can withdraw, but they cannot invest',
                      'Both, as long as a team member approves it'],
            correct: 1,
            explanation: 'Money may come in before we have identified who sent it; it may not go out until we have. An unverified client can invest, and the platform refuses the withdrawal — so nothing they pay in can be taken out again by them. Telling a client their investment is blocked on FICA is wrong, and they will find out it is wrong.' },
          { question: 'Why is FICA compliance critical for SV Capital specifically?',
            options: ['It increases our returns',
                      'It prevents SV Capital from being used for money laundering or fraud, protecting our FSP licence',
                      'It is optional but recommended',
                      'It only applies to investments over R1 million'],
            correct: 1,
            explanation: 'Processing funds from a sanctioned or fraudulent source exposes SV Capital to criminal liability and FSP licence revocation. FICA is our legal and reputational shield.' },
        ]),
         JSON.stringify([
           'A client CAN invest before FICA is approved — they CANNOT withdraw until it is',
           'Required documents: SA ID/passport, proof of address (under 3 months), source of funds',
           'Money may come in unverified; it may not go out — that is what stops the platform moving money',
           'Verification uses SARS, Home Affairs, and internal systems',
           'KYC prevents money laundering, fraud, and terrorism financing — protecting the licence',
         ])]);

      await pool.query(
        `UPDATE course_modules
            SET content = REPLACE(content,
                  'Every investor must provide three categories of documents before investing:',
                  'Every investor must provide three categories of documents:')
          WHERE content LIKE '%three categories of documents before investing%'`);

      /* A setting staff can see, edit and switch off, that nothing has
         ever read. It sat in the console's Settings panel describing a
         rule the platform does not have. */
      const { rowCount: dropped } = await pool.query(
        `DELETE FROM platform_settings WHERE key = 'kyc_required'`);

      if (rowCount || quizzed || dropped) {
        console.log(`✅ Handbook corrected: FICA gates withdrawing, not investing `
          + `(${rowCount} module text, ${quizzed} quiz, ${dropped} dead setting).`);
      }
    });

    await step("57. Announce the Gifts section and the gift filter on the ledger", async () => {
      const { rowCount } = await pool.query(
        `INSERT INTO feature_announcements
           (id, title, body, where_to_find, area, audience, icon, published_at, created_by)
         VALUES ($1,$2,$3,$4,'admin','staff','fa-gift', NOW(), 'setup')
         ON CONFLICT (id) DO NOTHING`,
        ['admin-gifts-section-2026-11',
         'Gifts have their own section, and the ledger can filter to them',
         'A gift could only be met in the Transaction Ledger, as two rows nothing joined — '
         + 'gift_sent against the sender and, if it was ever claimed, gift_received against the '
         + 'recipient. Who sent what to whom, and whether it arrived, was on no screen. There is '
         + 'now a Gifts section listing every gift with both names, the amount and its state, '
         + 'searchable by sender, recipient or recipient email, with a CSV export of whatever is '
         + 'on screen. It counts a state the gifts table does not store: a gift sent to somebody '
         + 'with no account leaves the sender’s wallet at once and waits on a claim, and nothing '
         + 'clears the expiry date — so the row still reads “pending” long after the claim link '
         + 'stopped working. Those are now counted as Lapsed, badged red, and the nav badge '
         + 'points at them; the notice says what to do, because only the client who sent it can '
         + 'get the money back, from Send a Gift in their own portal. The Transaction Ledger’s '
         + 'Type filter has a single Gifts option covering all three gift transaction types. '
         + 'While fixing that: a gift sent and a platform fee were both drawn as green credits '
         + 'in the ledger and in a client’s drawer, because the sign came from a four-name list '
         + 'that had neither in it. They now read negative, as fees always should.',
         'Console → Gifts, under Finance in the sidebar. The filter is Console → Transactions → '
         + 'the Type dropdown → “Gifts (sent, received & refunded)”.']);
      if (rowCount) console.log('✅ Announced the Gifts section.');
    });

    await step("56. Announce that the statement's section choices work", async () => {
      const { rowCount } = await pool.query(
        `INSERT INTO feature_announcements
           (id, title, body, where_to_find, area, audience, icon, published_at, created_by)
         VALUES ($1,$2,$3,$4,'portal','everyone','fa-list-check', NOW(), 'setup')
         ON CONFLICT (id) DO NOTHING`,
        ['statement-sections-2026-11',
         'The statement’s Include Sections tick boxes now change the statement',
         'A client could clear Investment Details and Transaction Ledger, generate '
         + 'their statement, and get back every section exactly as before. The '
         + 'portal read the four boxes and then built the document without them — '
         + 'and the panel beside the boxes printed “Included sections: Portfolio, '
         + 'Transactions” while it did so, so the client was told a choice had been '
         + 'honoured that had not. All four now do what they say, in the preview, '
         + 'in Print, and in the PDF the app saves.\n\n'
         + 'PERFORMANCE ANALYSIS IS BACK. The portal used to build its own '
         + 'statement and that version had the section; when the portal moved to '
         + 'the same document the console sends — so a client and staff could not '
         + 'hold two different answers — the section went and the tick box stayed. '
         + 'It now shows return by product, with what has been realised at '
         + 'maturity kept apart from what is still projected on running '
         + 'investments. The two are never added: a projected figure is the pool’s '
         + 'rate applied to capital that has not come back yet, and summing it '
         + 'with money already credited would report it as earned.\n\n'
         + 'The console’s own statement is unchanged — it offers no such choice '
         + 'and still sends the whole document.',
         'Client portal → Statements → Statement Options → Include Sections. If a '
         + 'client says a section is missing, check which boxes they left ticked — '
         + 'it is their choice now, and it carries into the PDF.']);
      if (rowCount) console.log('✅ Announced the statement section choices.');
    });

    await step("55. Announce the automated FICA threshold and the sanctions backfill", async () => {
      const { rowCount } = await pool.query(
        `INSERT INTO feature_announcements
           (id, title, body, where_to_find, area, audience, icon, published_at, created_by)
         VALUES ($1,$2,$3,$4,'admin','staff','fa-id-card-clip', NOW(), 'setup')
         ON CONFLICT (id) DO NOTHING`,
        ['fica-threshold-and-screen-2026-11',
         'Automated FICA now starts at R2 000, and approved clients who were never screened are being screened',
         'Three changes to when an automated check runs.\n\n'
         + 'IT IS TRIGGERED BY AN INVESTMENT, NOT A DEPOSIT. Money arriving in a '
         + 'wallet used to fire the check and placing it fired nothing, because '
         + 'nothing watched investments at all. A deposit is not a purchase, so '
         + 'the check now runs when a client commits.\n\n'
         + 'AND ONLY FROM R2 000 UP. An automated check is three or four paid '
         + 'provider calls per client — Home Affairs, a bank, a sanctions list, '
         + 'a credit bureau. Below R2 000 the client submits an ID, a proof of '
         + 'address and a proof of bank and a person reads them, which is the '
         + 'route that already existed. The amount tested is what reaches the '
         + 'pool: a R2 000 investment costs R2 020 from the wallet, and it is '
         + 'the R2 000 that counts.\n\n'
         + 'AND AN APPROVED CLIENT WHO WAS NEVER SCREENED NOW GETS THE SCREEN, '
         + 'ON ITS OWN. Sanctions screening was added after many clients were '
         + 'already approved, so there is a population who went through ID and '
         + 'bank and never past a sanctions or PEP list. The nightly sweep works '
         + 'through them 25 a night, running the screen only — not the whole '
         + 'check again. A possible match is held for review and raised as an '
         + 'incident, exactly as in a full check; a clear screen leaves the '
         + 'client approved and does not reset their annual re-check.\n\n'
         + 'Nothing repeats inside 12 months. A staff member can still run a '
         + 'check by hand at any time, which is what to do when a client has '
         + 'corrected the detail that failed.\n\n'
         + 'NON-RESIDENT CLIENTS ARE ALL MANUAL, whatever they invest. The '
         + 'automated ID step reads Home Affairs, which holds South African ID '
         + 'numbers only, so run against a non-resident it answers "not found" '
         + '— a failure on the record of a client whose documents are in '
         + 'order. They are excluded from all three nightly batches and a '
         + '"Run check" by hand will not override it. Note what follows: the '
         + 'sanctions and PEP screen will not run for them either, so '
         + 'screening a non-resident is part of the manual review and will not '
         + 'happen on its own.',
         'KYC / FICA → FICA Pipeline → open a client. Two new fields: '
         + '“Screened” says when the sanctions screen last ran, or “Never”; '
         + 'a client on the manual route now carries a line saying why. To run '
         + 'one by hand: the same client page, Run check.']);
      if (rowCount) console.log('✅ Announced the FICA threshold and sanctions backfill.');
    });

    await step("53. Announce that the console's group screen works and names people", async () => {
      const { rowCount } = await pool.query(
        `INSERT INTO feature_announcements
           (id, title, body, where_to_find, area, audience, icon, published_at, created_by)
         VALUES ($1,$2,$3,$4,'admin','staff','fa-people-group', NOW(), 'setup')
         ON CONFLICT (id) DO NOTHING`,
        ['stokvel-console-view-2026-11',
         'The console’s group screen opens, and every row now carries a name',
         'Opening a stokvel in the console returned “Could not load: Unknown table: '
         + 'stokvel_members”, and had done since the screen shipped — it reads eight '
         + 'stokvel tables and not one of them was readable. They are now readable by staff, '
         + 'and by staff only; writing to them is refused with a message, because a roster, a '
         + 'quorum, a vote and an allocation are changed by the group to its own quorum, in '
         + 'the app, and never from a table editor. The two member controls that wrote to '
         + 'them have gone; neither had ever worked.\n\n'
         + 'Every row on the screen used to be an investor id — the roster, the shares, the '
         + 'exit debt, the attribute list — so somebody ringing in and giving their name left '
         + 'you holding four identifiers and no way to match them. All of those rows now read '
         + 'as names. The arrears were a single total; they now list who owes what, for which '
         + 'period, since when, with a fine shown as a fine rather than as FINE-<id>.',
         'Clients → Stokvels → Open on a group. The arrears breakdown is under Activity, '
         + 'below Outstanding contributions.']);
      if (rowCount) console.log('✅ Announced the console group screen fix.');
    });

    await step("52. Announce that a group notice is no longer lost when a send fails", async () => {
      const { rowCount } = await pool.query(
        `INSERT INTO feature_announcements
           (id, title, body, where_to_find, area, audience, icon, published_at, created_by)
         VALUES ($1,$2,$3,$4,'admin','staff','fa-envelope-circle-check', NOW(), 'setup')
         ON CONFLICT (id) DO NOTHING`,
        ['stokvel-notify-durability-2026-11',
         'A group notice that fails to send is now retried instead of logged and lost',
         'Every message a group sends — a request for a signature, a payout, a fine, a changed '
         + 'contribution — went straight to the mail provider, and a failure became a line in '
         + 'the server log. Meanwhile the monthly statement, which matters far less, already '
         + 'went through a queue with three attempts and a dead-letter state. The one that '
         + 'holds up a group’s money had the weaker delivery of the two.\n\n'
         + 'Group notices now use the same queue: the message is written down before it is '
         + 'sent, so it survives both a failed send and a deploy that lands mid-send, and it is '
         + 'still sent immediately so nothing waits for the retry cron. Anything that fails '
         + 'three times lands as “dead” in email_queue, where it can be found — which is where '
         + 'to look if a committee says they were never asked.',
         'Nothing to do. If a member reports a missing notice, look in email_queue for their '
         + 'address — status “dead” means we tried three times and gave up.']);
      if (rowCount) console.log('✅ Announced the notification durability change.');
    });

    await step("51. Announce the group's investments showing the full product", async () => {
      const { rowCount } = await pool.query(
        `INSERT INTO feature_announcements
           (id, title, body, where_to_find, area, audience, icon, published_at, created_by)
         VALUES ($1,$2,$3,$4,'portal','everyone','fa-file-lines', NOW(), 'setup')
         ON CONFLICT (id) DO NOTHING`,
        ['stokvel-investments-product-cards-2026-11',
         'A group now sees the whole product — overview, returns and factsheets — not just a pool name',
         'The Investments tab listed the pools open to a group as a line of names with a rate '
         + 'beside each. A committee deciding where its savings go was shown less than a member '
         + 'deciding for themselves, which is the wrong way round: it is more people’s money. '
         + 'It is the same card the marketplace draws now — what the product is, what it has '
         + 'actually returned a year, the minimum, the term, when the next pool closes and the '
         + 'factsheet — with two buttons: ask the signatories, or open the product and its '
         + 'factsheets first.',
         'My Groups → open the group → Investments.']);
      if (rowCount) console.log('✅ Announced the group product cards.');
    });

    await step("50. Announce that a signatory is not offered a vote on their own removal", async () => {
      const { rowCount } = await pool.query(
        `INSERT INTO feature_announcements
           (id, title, body, where_to_find, area, audience, icon, published_at, created_by)
         VALUES ($1,$2,$3,$4,'portal','everyone','fa-user-shield', NOW(), 'setup')
         ON CONFLICT (id) DO NOTHING`,
        ['stokvel-vote-refusal-2026-11',
         'A signatory being removed is no longer shown a vote they cannot cast',
         'A group can change who signs for its money, and a signatory cannot vote on their own '
         + 'removal — the other signatories decide it. The rule was enforced and the form that '
         + 'raises the change said so, but the approvals screen still showed the person being '
         + 'removed Approve and Reject. They pressed one and got an error about a rule the app '
         + 'had already told them. The request now says plainly that it is not theirs to vote '
         + 'on, and offers no buttons; everybody else votes exactly as before.',
         'My Groups → open the group → Decisions, on a request to change the mandate.']);
      if (rowCount) console.log('✅ Announced the vote-refusal fix.');
    });

    await step("49. Announce the Investments tab and that a group can be closed", async () => {
      const { rowCount } = await pool.query(
        `INSERT INTO feature_announcements
           (id, title, body, where_to_find, area, audience, icon, published_at, created_by)
         VALUES ($1,$2,$3,$4,'portal','everyone','fa-seedling', NOW(), 'setup')
         ON CONFLICT (id) DO NOTHING`,
        ['stokvel-investments-tab-endings-2026-11',
         'Investments is its own tab and shows what the group can invest in — and a group can now be wound up',
         'What a group can put its savings into is the decision a committee opens the app to make, and it '
         + 'was six scrolls down the Money tab, showing only what the group already held. It is its own tab '
         + 'now, and it lists everything open to the group — the target return, the term, the minimum — with '
         + 'a button on each that asks the signatories. A group holding nothing still sees the list.\n\n'
         + 'Winding a group up also works for the first time. It could not even be asked for: the request '
         + 'was refused with a message about bank account details, about a decision that moves no money. '
         + 'Once asked, it showed to the signatories as a R 0,00 withdrawal rather than as the end of the '
         + 'group, and carrying it out failed silently. A wind-up now reads as what it is, closes the group '
         + 'when the members have been paid out, and a group that has been wound up says so instead of '
         + 'asking the committee to get it going again.',
         'My Groups → open the group → Investments. Winding up: Decisions → “Wind the group up”.']);
      if (rowCount) console.log('✅ Announced the Investments tab and the wind-up.');
    });

    await step("48. Announce the switch for the notice account", async () => {
      const { rowCount } = await pool.query(
        `INSERT INTO feature_announcements
           (id, title, body, where_to_find, area, audience, icon, published_at, created_by)
         VALUES ($1,$2,$3,$4,'admin','staff','fa-hourglass-half', NOW(), 'setup')
         ON CONFLICT (id) DO NOTHING`,
        ['notice-fund-switch-2026-11',
         'The notice account can now be offered to groups, or taken away, from the console',
         'Every group-facing notice-account route is gated on one setting, and the panel told '
         + 'you for months that it lived in “Settings → notice_fund_live” — a screen that did '
         + 'not exist. The flag could only be changed by writing to the database by hand, so '
         + 'the product could not be switched on without a developer and, more to the point, '
         + 'could not be switched off in a hurry either. The panel now has the button. It is '
         + 'off everywhere until somebody presses it, it asks before it offers the account to '
         + 'every group, and who turned it on is recorded. Turning it off stops new money; it '
         + 'does not touch money already in the fund or a withdrawal already asked for.\n\n'
         + 'The Agriculture Notice Account itself now exists as an account — 30 days’ notice, '
         + 'no minimum — and is waiting behind that switch.',
         'Console → Investments → 30-day notice fund, the button beside “Not offered to groups”.']);
      if (rowCount) console.log('✅ Announced the notice-account switch.');
    });

    await step("47. Announce recording what a member paid in the room", async () => {
      const { rowCount } = await pool.query(
        `INSERT INTO feature_announcements
           (id, title, body, where_to_find, area, audience, icon, published_at, created_by)
         VALUES ($1,$2,$3,$4,'portal','everyone','fa-hand-holding-dollar', NOW(), 'setup')
         ON CONFLICT (id) DO NOTHING`,
        ['stokvel-cash-receipts-2026-11',
         'A group can record what a member paid in cash at the meeting',
         'A stokvel collects in a room, and until now a member could pay only from their own '
         + 'SV Capital wallet — so a member who put R500 on the table stayed marked as overdue, '
         + 'the arrears list was wrong, and the reminder chased somebody who had paid. The '
         + 'committee can now record it: who paid, how much, when, and how.\n\n'
         + 'Recording it moves no money and changes nobody’s share, because the money is still '
         + 'in the treasurer’s hands — the row says “waiting for the deposit” instead of '
         + '“overdue”, and the whole group can see it with the name of whoever recorded it. '
         + 'When the group banks the takings, the committee matches the deposit to what was '
         + 'recorded; the payments then count against what each member owed, oldest first, and '
         + 'never for more than the deposit actually brought in.',
         'My Groups → open the group → Money → “Paid in the room”. Recording and matching are '
         + 'the committee’s; every member can see what has been recorded.']);
      if (rowCount) console.log('✅ Announced cash receipts.');
    });

    await step("46. The Agriculture Notice Account exists, switched off", async () => {
      /* THE ACCOUNT, as a row. notice_fund_live is what decides whether any
         group is offered it, and that is a deliberate act per environment
         with a name against it — see routes/settings.js. This step only
         makes sure there is something to offer.

         ON CONFLICT DO NOTHING on both, so a redeploy never reopens a fund
         somebody closed, never renames one somebody renamed, and above all
         never turns the switch back on. */
      const { rows: [existing] } = await pool.query(
        `SELECT id FROM notice_funds ORDER BY created_at ASC LIMIT 1`);
      if (!existing) {
        await pool.query(
          `INSERT INTO notice_funds (id, name, notice_days, min_deposit, description, status, created_by)
           VALUES ('NF-AGRI-30','Agriculture Notice Account',30,0,$1,'draft','setup')
           ON CONFLICT (id) DO NOTHING`,
          /* DRAFT, NOT OPEN, and that is not timidity. noticeFund.openFund
             takes the OLDEST OPEN fund, so a fund planted open by setup
             would shadow any fund anybody sets up afterwards: a group
             would be offered this one and its rates rather than theirs,
             and nobody would be able to see why. Opening it is the panel's
             own button, beside the one that offers it to groups. The
             account exists and is not taking money — which is exactly the
             state it should arrive in. */
          ['Maize trading and other short-term agricultural opportunities. Thirty days’ '
           + 'notice to take money out. The monthly return is declared before each month '
           + 'and the actual is posted once the month ends.']);
        console.log('✅ Agriculture Notice Account created (not yet offered to groups).');
      }
      /* The switch itself, recorded as off so the console can read and show
         it without inventing a default. */
      await pool.query(
        `INSERT INTO platform_settings (key, value, description, updated_at)
         VALUES ('notice_fund_live','false',$1,NOW())
         ON CONFLICT (key) DO NOTHING`,
        ['true offers the 30-day notice account to groups. Off by default.']);
    });

    await step("45. Announce the pasted roster and the year-end pack", async () => {
      const { rowCount } = await pool.query(
        `INSERT INTO feature_announcements
           (id, title, body, where_to_find, area, audience, icon, published_at, created_by)
         VALUES ($1,$2,$3,$4,'portal','everyone','fa-users', NOW(), 'setup')
         ON CONFLICT (id) DO NOTHING`,
        ['stokvel-roster-and-pack-2026-11',
         'A whole roster can be invited at once, and the group can print its year',
         'A stokvel that already exists arrives with its members written down somewhere — a '
         + 'WhatsApp group, a book, the treasurer’s notes. The committee can now paste that '
         + 'list, one person a line in any order, read it back as a table with anything wrong '
         + 'marked on its own line, and send every invitation in one go. Up to fifty at a time, '
         + 'and one bad line no longer stops the others.\n\n'
         + 'The group’s statement is now the document itself rather than a summary of one: what '
         + 'each member paid over the period, every member’s share at the closing date with the '
         + 'proof that the shares add up to what the group holds, and the register of which '
         + 'signatories approved each movement — with a button to print it or save it as a PDF. '
         + 'This is the pack to table at an AGM.',
         'My Groups → open the group → People → Invite someone → “Invite several at once”. The '
         + 'year-end pack: the Records tab → Statement, choose the dates, Build it.']);
      if (rowCount) console.log('✅ Announced the roster and the year pack.');
    });

    await step("44. Announce that a group can send an approved withdrawal to the bank", async () => {
      const { rowCount } = await pool.query(
        `INSERT INTO feature_announcements
           (id, title, body, where_to_find, area, audience, icon, published_at, created_by)
         VALUES ($1,$2,$3,$4,'portal','everyone','fa-paper-plane', NOW(), 'setup')
         ON CONFLICT (id) DO NOTHING`,
        ['stokvel-bank-payout-2026-11',
         'A group can now send an approved withdrawal to its bank account',
         'Once the signatories have approved a withdrawal, any member can send it. It goes '
         + 'through exactly the same process as a person’s own withdrawal — the same finance '
         + 'queue, the same people, the same 1–2 business days — and the amount and the '
         + 'destination come off the approval rather than off the screen, so nobody can send a '
         + 'different figure to a different account. The group’s share ledger is reconciled in '
         + 'the same step. Money that has been approved and not yet sent is now shown as '
         + '“approved, waiting to be sent” against the pot, and a payout is raised for what is '
         + 'left rather than for the whole pot — a group cannot promise the same rand twice.',
         'My Groups → open the group → Decisions, on the approved request. The committed figure '
         + 'is on the Money tab under Shares.']);
      if (rowCount) console.log('✅ Announced the group bank payout.');
    });

    await step("43. Announce that an approved decision can now be carried out", async () => {
      const { rowCount } = await pool.query(
        `INSERT INTO feature_announcements
           (id, title, body, where_to_find, area, audience, icon, published_at, created_by)
         VALUES ($1,$2,$3,$4,'portal','everyone','fa-circle-check', NOW(), 'setup')
         ON CONFLICT (id) DO NOTHING`,
        ['stokvel-approved-authority-2026-11',
         'Once the signatories approve something, the group can now carry it out',
         'A decision the signatories had carried showed as “2 of 2 · approved” and then nothing '
         + 'happened: the buttons that pay the group out, settle a member’s exit, move money into '
         + 'the notice fund and place an approved investment were all waiting for a state the '
         + 'request never reached, so none of them appeared. Placing an approved investment at '
         + 'the marketplace answered “a group investment needs the signatories to approve it '
         + 'first” — about the investment they had just approved. An approved decision now sits '
         + 'at the top of Decisions with the button that carries it out, the Decisions tab counts '
         + 'it, and the payout panel says the signatories have approved it and offers to pay the '
         + 'group out instead of asking for an approval it already has.',
         'My Groups → open the group → Decisions, where an approved request now carries its own '
         + 'button. A payout also shows “Pay the group out” on the Money tab once it is approved.']);
      if (rowCount) console.log('✅ Announced the approved-authority fix.');
    });

    await step("42. Announce the group screen changes", async () => {
      const { rowCount } = await pool.query(
        `INSERT INTO feature_announcements
           (id, title, body, where_to_find, area, audience, icon, published_at, created_by)
         VALUES ($1,$2,$3,$4,'portal','everyone','fa-people-group', NOW(), 'setup')
         ON CONFLICT (id) DO NOTHING`,
        ['group-workspace-ux-2026-11',
         'A member who is short can now top up and pay in one go, and the treasurer can chase',
         'Paying a contribution with too little in your wallet used to end at “Not enough in '
         + 'your wallet” and nothing else. It now says how much more is needed and opens the '
         + 'top-up with that amount already filled in. The committee sees a Remind button beside '
         + 'anyone behind, which opens WhatsApp with the group, the period and the amount in the '
         + 'message — nothing is sent by us, and the number is shown to the committee only. '
         + 'A group with no money in it yet says what it is waiting for instead of showing four '
         + 'zeros. And the tour and the top-up prompt no longer appear on top of a group you '
         + 'opened from a notification.',
         'My Groups → open the group. Paying: the Money tab. Chasing: “Who is behind” on '
         + 'the Overview or in Money, for the chairperson, secretary and treasurer.']);
      if (rowCount) console.log('✅ Announced the group screen changes.');
    });

    await step("40. Announce weekly and fortnightly contributions", async () => {
      const { rowCount } = await pool.query(
        `INSERT INTO feature_announcements
           (id, title, body, where_to_find, area, audience, icon, published_at, created_by)
         VALUES ($1,$2,$3,$4,'both','everyone','fa-calendar-week', NOW(), 'setup')
         ON CONFLICT (id) DO NOTHING`,
        ['stokvel-cadences-2026-11',
         'A group can now collect weekly or every second week, not only monthly',
         'Contributions were monthly only, so a stokvel that collects on payday could not be '
         + 'set up at all. A group can now be set to every month, every second week or every '
         + 'week. The day asked for changes with it: a day of the month when monthly, a day of '
         + 'the week when weekly, and nothing when fortnightly — that one is counted from the '
         + 'day it starts and falls on the same weekday from then on. Changing the rule still '
         + 'does not restate what anybody already owes: each period keeps the amount it opened '
         + 'at. One sentence now says what the rule is — “R 500,00 a week, due every Friday” '
         + '— and the screen, the console and the email that tells every member all print that '
         + 'same sentence instead of writing their own, which is why they all used to say '
         + '“a month”.',
         'The committee sets it in the app: My Groups → open the group → Contributions → Set '
         + 'or Change the contribution. Staff can set it in Console → Groups (Stokvels) → open '
         + 'a group → Contribution schedule.']);
      if (rowCount) console.log('✅ Announced the contribution cadences.');
    });



  } catch (err) {
    // Anything outside a step — the runner itself, or a connection that dies
    // mid-setup. Still not fatal, but reported alongside the rest.
    failures.push({ name: 'auto-setup', message: err.message });
    console.error('❌ Auto-setup error:', err.message);
  }

  /* Say plainly what the schema is. The server still boots either way — a
     database that is 90% migrated serves most traffic, and refusing to start
     would turn a partial problem into an outage — but "some of this did not
     apply" must not be something you have to go looking for. */
  if (failures.length) {
    console.error(`\n❌ [setup] ${failures.length} step${failures.length === 1 ? '' : 's'} did not apply:`);
    for (const f of failures) console.error(`   · ${f.name} — ${f.message}`);
    console.error('   The server is starting anyway. Whatever those steps add is MISSING.\n');
  } else {
    console.log('✅ [setup] all steps applied.');
  }

  _lastResult = { ok: failures.length === 0, failures, at: new Date().toISOString() };
  return _lastResult;
}

/* The outcome of the last run, for the readiness endpoint. A log line scrolls
   away; a health check does not. */
let _lastResult = { ok: null, failures: [], at: null };
autoSetup.lastResult = () => _lastResult;

/* ─────────────────────────────────────────────────────────────
   Standard SV Capital course library — seeded once, idempotent
───────────────────────────────────────────────────────────── */
/* The three Ethical & Interest-Free structures are taught in their own file.
   They are long — the offering is the one place where a confident, wrong
   sentence from a staff member is a compliance problem rather than a service
   one — and inlining them here would add several hundred lines to a file that
   is already the longest in the repository. */
const { EIF_COURSES } = require('./courses-eif');

const STANDARD_COURSES = [
  {
    id: 'CRS-OB-001',
    title: 'Welcome to SV Capital',
    description: 'An introduction to SV Capital\'s mission, values, culture, and the team structure that powers our growth. Every new team member completes this first.',
    category: 'company_culture', difficulty: 'beginner', estimated_minutes: 40,
    xp_reward: 150, role_target: 'all', kpi_dimension: 'team_collaboration',
    kpi_boost_points: 8, modules_count: 3, quiz_questions: 3, pass_score: 60,
    is_required: true, thumbnail_icon: 'fa-building', thumbnail_color: '#eda5ff',
    learning_objectives: 'Understand SV Capital\'s mission and products, know how the EVA pool works, and explain our values to a client.',
    modules: [
      {
        module_index: 1, title: 'Our Mission, Vision & Values', estimated_minutes: 12, xp_reward: 45,
        content: `<h3>Why SV Capital Exists</h3><p>SV Capital was founded with a clear purpose: to give everyday South Africans access to the same alternative investment opportunities historically reserved for the ultra-wealthy. We connect retail investors with cattle farming, renewable energy, and short-term lending deals — asset classes that produce real, tangible returns.</p><h3>Our Core Values</h3><ul><li><strong>Transparency</strong> — every investor knows exactly where their money is and what it's earning</li><li><strong>Accountability</strong> — we own our results, celebrate wins honestly, and fix mistakes fast</li><li><strong>Growth</strong> — we invest in our clients' futures and in each other's careers</li><li><strong>Integrity</strong> — we are FSCA-regulated under FAIS and hold ourselves to the highest standard</li></ul><h3>What This Means for You</h3><p>Every action you take — a client call, an email, a data entry — either builds or erodes trust. Our values aren't wall art; they're the standard by which we measure every decision.</p>`,
        key_points: ['SV Capital democratises access to alternative investments for South African retail investors','Our four core values are Transparency, Accountability, Growth, and Integrity','We are FSCA-regulated under FAIS — compliance is non-negotiable','Everything you do either builds or erodes client trust','Your daily work directly contributes to growing AUM and the EVA pool'],
        quiz: [
          { question: 'What is SV Capital\'s primary purpose?', options: ['To serve only HNW individuals', 'To give retail investors access to alternative investments', 'To compete with JSE-listed funds', 'To provide banking services'], correct: 1, explanation: 'SV Capital\'s founding mission is democratising access to asset classes like cattle, solar, and short-term lending for everyday South Africans.' },
          { question: 'Which regulatory body oversees SV Capital?', options: ['SARB', 'JSE', 'FSCA under FAIS', 'National Treasury'], correct: 2, explanation: 'We are regulated by the FSCA (Financial Sector Conduct Authority) under the FAIS Act — this governs how we advise and interact with clients.' },
          { question: 'Which of the following best reflects the SV Capital value of Accountability?', options: ['Escalating all mistakes to management immediately', 'Owning results, celebrating wins honestly, and fixing mistakes fast', 'Never admitting errors to clients', 'Passing responsibility to other departments'], correct: 1, explanation: 'Accountability means owning outcomes at every level — not just when things go right.' },
        ],
      },
      {
        module_index: 2, title: 'How SV Capital Makes Money', estimated_minutes: 15, xp_reward: 53,
        content: `<h3>Our Three Investment Pillars</h3><p>SV Capital generates returns through three core asset classes. Understanding these is essential — you'll discuss them with clients daily.</p><h3>1. Cattle Farming Investments</h3><p>We finance cattle farming cycles with farmers across Limpopo, Mpumalanga, and the Free State. Investors earn returns when cattle are sold at market. Typical cycle: 5–8 months. Target return: 14–17% per annum. Risk: medium — hedged through insurance and experienced farming partners.</p><h3>2. Solar Energy Projects</h3><p>We raise capital for commercial solar installations with signed Power Purchase Agreements (PPAs). Investors earn long-term, inflation-linked returns over 5–7 year terms. Target return: 6–21% per annum depending on structure. Risk: low — government-backed offtake agreements.</p><h3>3. Short-Term Lending</h3><p>We provide bridge lending to SMMEs and private borrowers. Shorter terms (3–6 months), higher returns (13–16% per annum). Risk: higher, managed through credit assessment and collateral requirements.</p><h3>The AUM Equation</h3><p>Assets Under Management (AUM) is the most important number in our business. More AUM means more fee income, more EVA pool to share, and more capacity to hire and grow. Every investment we facilitate, every client we retain, directly grows AUM.</p>`,
        key_points: ['Our three pillars are cattle farming, solar energy, and short-term lending', 'Cattle cycles run 5–8 months with 14–17% target returns', 'Solar projects are long-term (5–7 years) with stable PPA-backed returns', 'Short-term lending offers higher returns with higher managed risk', 'AUM growth is the north-star metric — everything traces back to it'],
        quiz: [
          { question: 'Which SV Capital product typically has the longest investment term?', options: ['Short-term lending', 'Cattle farming', 'Solar energy projects', 'Bridge lending'], correct: 2, explanation: 'Solar projects are structured over 5–7 years with Power Purchase Agreements providing stable, long-term cashflows.' },
          { question: 'What does AUM stand for and why does it matter?', options: ['Accounts Under Management — it determines headcount', 'Assets Under Management — it drives fee income and the EVA pool', 'Annual Utility Measure — a compliance KPI', 'Allocated Unit Model — a pricing methodology'], correct: 1, explanation: 'AUM (Assets Under Management) is the total value of client investments we manage. More AUM = more revenue = larger EVA pool for the team.' },
          { question: 'Which product carries the highest risk profile at SV Capital?', options: ['Solar energy', 'Cattle farming', 'Short-term lending', 'Government bonds'], correct: 2, explanation: 'Short-term lending to SMMEs carries the highest risk, managed through credit assessments and collateral — hence the higher returns.' },
        ],
      },
      {
        module_index: 3, title: 'Your Role in Our Growth Story', estimated_minutes: 13, xp_reward: 52,
        content: `<h3>The EVA Pool — How You Benefit</h3><p>Economic Value Added (EVA) is the profit SV Capital generates after covering all costs. A portion of this is shared with the team through the EVA pool. The split: <strong>60% is distributed based on individual KPI scores</strong>, and <strong>40% based on collective team performance</strong>. This means your personal KPIs directly affect your payout — and your collaboration affects everyone's.</p><h3>Your 8 KPI Dimensions</h3><p>You are scored monthly across 8 dimensions: Revenue Contribution, Client Satisfaction, Task Completion, Response Time, Compliance, Innovation, Team Collaboration, and Attendance. These aren't abstract — each ties to a real behaviour that grows the business.</p><h3>OKRs: Your Personal Roadmap</h3><p>Beyond KPIs, you set quarterly Objectives and Key Results (OKRs). These are ambitious goals that push you beyond the baseline. Strong OKR completion is a signal for promotion consideration.</p><h3>Growing Together</h3><p>SV Capital promotes from within. The fastest route to Lead, Senior, or Executive level is consistent KPI performance, strong OKRs, high peer feedback scores, and demonstrated leadership — which starts by completing this onboarding and contributing immediately.</p>`,
        key_points: ['The EVA pool is split 60% individual KPI-weighted, 40% collective team performance', 'You are scored monthly across 8 KPI dimensions', 'OKRs are quarterly personal goals that drive promotion consideration', 'SV Capital promotes from within — performance is the path', 'Your learning directly boosts KPI scores through course completion bonuses'],
        quiz: [
          { question: 'How is the SV Capital EVA pool distributed?', options: ['Equally among all staff', '100% based on seniority', '60% individual KPI-weighted, 40% collective team performance', '80% to leadership, 20% to staff'], correct: 2, explanation: 'The 60/40 split incentivises both personal excellence and team collaboration — the two pillars of SV Capital\'s culture.' },
          { question: 'How many KPI dimensions are you scored on monthly?', options: ['4', '6', '8', '10'], correct: 2, explanation: 'The 8 dimensions are: Revenue Contribution, Client Satisfaction, Task Completion, Response Time, Compliance, Innovation, Team Collaboration, and Attendance.' },
          { question: 'What is the primary pathway to promotion at SV Capital?', options: ['Tenure — time with the company', 'Consistent KPI performance, OKRs, peer feedback, and leadership behaviour', 'Academic qualifications only', 'Being assigned to senior projects'], correct: 1, explanation: 'SV Capital promotes from within based on demonstrated performance, not seniority. Strong KPIs, OKRs, and peer feedback are the signal.' },
        ],
      },
    ],
  },
  {
    id: 'CRS-OB-002',
    title: 'Investment Products Deep Dive',
    description: 'A thorough walkthrough of each SV Capital investment product — returns, risk, timelines, and how to discuss them confidently with investors.',
    category: 'products', difficulty: 'intermediate', estimated_minutes: 55,
    xp_reward: 200, role_target: 'all', kpi_dimension: 'revenue_contribution',
    kpi_boost_points: 10, modules_count: 3, quiz_questions: 3, pass_score: 70,
    is_required: true, thumbnail_icon: 'fa-chart-pie', thumbnail_color: '#fec24f',
    learning_objectives: 'Explain each product\'s mechanics, risk, and return profile to a prospective investor and match the right product to a client\'s needs.',
    modules: [
      {
        module_index: 1, title: 'Cattle Farming & Agricultural Finance', estimated_minutes: 18, xp_reward: 60,
        content: `<h3>How the Cattle Cycle Works</h3><p>SV Capital finances cattle acquisition and fattening cycles with vetted farming partners. Investors' capital is pooled into a farming tranche; when the herd is sold at market, returns are distributed proportionally. The typical cycle runs <strong>5–8 months</strong>.</p><h3>The Numbers</h3><ul><li>Target return: <strong>14–17% per annum</strong> (prorated for the cycle length)</li><li>Minimum investment: <strong>R500</strong></li><li>Risk level: <strong>Medium</strong></li><li>Collateral: Livestock insurance + farming partner guarantees</li></ul><h3>Risk Management</h3><p>All herds are insured against death, disease, and theft. We partner only with experienced, accredited farmers with proven track records. SV Capital monitors herd health and market conditions throughout the cycle.</p><h3>Client Conversation Guide</h3><p>When discussing cattle farming with clients, emphasise: (1) the tangible nature of the asset — real animals with insurance, (2) the short-term liquidity cycle — 5–8 months is accessible, (3) the return premium over traditional savings — 14–17% vs 8–10% from banks.</p>`,
        key_points: ['Cattle cycles run 5–8 months with 14–17% per annum target returns', 'Minimum investment is R500', 'All herds are insured against death, disease, and theft', 'We only partner with accredited, experienced farmers', 'Emphasise: tangible asset, short cycle, return premium over banks'],
        quiz: [
          { question: 'What is the typical duration of a SV Capital cattle farming cycle?', options: ['1–2 months', '3–4 months', '5–8 months', '12–18 months'], correct: 2, explanation: 'Cattle farming cycles typically run 5–8 months from acquisition to sale, making them attractive medium-term investments.' },
          { question: 'What is the minimum investment amount for SV Capital cattle farming products?', options: ['R500', 'R1 000', 'R2 500', 'R5 000'], correct: 0, explanation: 'The minimum investment for cattle farming is R500, keeping it accessible while maintaining viable pool sizes.' },
          { question: 'Which risk mitigation is applied to all cattle farming investments?', options: ['Government guarantees', 'Livestock insurance covering death, disease, and theft', 'Capital protection from SV Capital reserves', 'JSE-listed bond backing'], correct: 1, explanation: 'All cattle herds are insured against the primary risks — death, disease, and theft — as the core risk mitigation tool.' },
        ],
      },
      {
        module_index: 2, title: 'Solar Energy & Renewable Investments', estimated_minutes: 20, xp_reward: 70,
        content: `<h3>The Solar Opportunity</h3><p>South Africa's electricity crisis has created a powerful tailwind for commercial solar investments. SV Capital finances commercial-scale solar installations — factories, farms, and municipalities — that have signed <strong>Power Purchase Agreements (PPAs)</strong> guaranteeing electricity offtake for 5–7 years.</p><h3>Product Variants</h3><ul><li><strong>Solar 5-Year:</strong> 6–8% per annum — lower risk, shorter term, ideal for conservative investors</li><li><strong>Solar 7-Year:</strong> 18–21% per annum — higher return, infrastructure scale, ideal for growth-focused investors</li><li><strong>Grid Farmer Program:</strong> Co-ownership of distributed solar assets across the SV Capital portfolio</li></ul><h3>Why Solar is Low Risk</h3><p>PPAs are legally binding contracts between the solar operator and the energy buyer. The buyer is contractually obligated to purchase electricity at a fixed price — this creates predictable, recurring cashflows that underpin investor returns. We only fund projects with signed PPAs and creditworthy offtakers.</p><h3>Client Fit</h3><p>Solar suits investors with a longer horizon (5–7 years) who want stable, inflation-linked returns with the added benefit of contributing to South Africa's energy transition. Ideal for retirement-planning investors or those building a passive income base.</p>`,
        key_points: ['Solar investments are backed by signed Power Purchase Agreements (PPAs)', '5-Year Solar offers 6–8% p.a.; 7-Year Solar offers 18–21% p.a.', 'PPA creates predictable cashflows — this is the core risk mitigation', 'Suitable for investors with 5–7 year horizons', 'Solar investments contribute to South Africa\'s energy transition'],
        quiz: [
          { question: 'What is a Power Purchase Agreement (PPA) and why is it important?', options: ['A government subsidy for solar', 'A legally binding contract guaranteeing electricity offtake at a fixed price', 'An insurance policy for solar panels', 'A bank guarantee on returns'], correct: 1, explanation: 'A PPA is a legally binding contract where the buyer agrees to purchase electricity at a fixed price — this predictable cashflow underpins solar investment returns.' },
          { question: 'Which SV Capital solar product offers the highest returns?', options: ['Solar 5-Year at 6–8% p.a.', 'Grid Farmer Program', 'Solar 7-Year at 18–21% p.a.', 'Both are identical'], correct: 2, explanation: 'The 7-Year Solar product offers 18–21% p.a. — higher than the 5-Year due to longer lock-in and infrastructure scale.' },
          { question: 'Which investor profile is best suited to solar energy products?', options: ['Investors needing money within 12 months', 'Investors with 5–7 year horizons seeking stable returns', 'Speculative investors seeking 50%+ returns', 'Investors who only want JSE-listed assets'], correct: 1, explanation: 'Solar suits investors with a 5–7 year horizon who want stable, PPA-backed returns — ideal for retirement planning or building passive income.' },
        ],
      },
      {
        module_index: 3, title: 'Short-Term Lending & Fixed Returns', estimated_minutes: 17, xp_reward: 70,
        content: `<h3>Our Lending Products</h3><p>SV Capital's short-term lending arm provides bridge capital to SMMEs and individuals who cannot access conventional bank credit quickly enough. Loan terms run <strong>3–6 months</strong> with monthly interest payments. Target investor return: <strong>13–16% per annum</strong>.</p><h3>Credit Assessment Process</h3><p>Every loan application goes through our internal credit committee. We assess: business cashflow, repayment history, collateral availability, and sector risk. Only applications meeting our threshold are funded — this discipline is what protects investor capital.</p><h3>Risk Profile & Management</h3><ul><li>Risk level: <strong>Higher</strong> than cattle or solar</li><li>Mitigation: Collateral requirements, credit scoring, portfolio diversification</li><li>No single loan may exceed 15% of a pool — concentration risk is managed structurally</li><li>Investors are warned of the higher risk in disclosure documents</li></ul><h3>Disclosure Obligations (FAIS)</h3><p>Under FAIS, you must disclose the risk profile of this product clearly before any investor commits. Short-term lending must be positioned as higher-risk, higher-reward — never sold as "safe" or "guaranteed". Document every disclosure in writing.</p>`,
        key_points: ['Short-term lending runs 3–6 months at 13–16% p.a. target returns', 'All loans go through a credit committee assessment before funding', 'Risk is higher than cattle or solar — must be disclosed under FAIS', 'No single loan exceeds 15% of a pool — concentration risk managed structurally', 'Always disclose risk profile in writing before a client commits'],
        quiz: [
          { question: 'What is the typical loan term for SV Capital short-term lending products?', options: ['1–2 weeks', '1–3 months', '3–6 months', '12–24 months'], correct: 2, explanation: 'Short-term lending products run 3–6 months, offering faster liquidity than cattle or solar while delivering 13–16% p.a. returns.' },
          { question: 'Under FAIS, what must you do before a client invests in short-term lending?', options: ['Nothing — returns speak for themselves', 'Disclose the higher risk profile in writing', 'Get approval from the CEO', 'Only explain the returns, not the risks'], correct: 1, explanation: 'FAIS requires clear, written disclosure of a product\'s risk profile before a client commits. Short-term lending must be presented as higher-risk, never "safe" or "guaranteed".' },
          { question: 'Why is no single loan allowed to exceed 15% of a pool?', options: ['To comply with tax requirements', 'To manage concentration risk and protect investor capital', 'To limit company exposure to any one sector', 'To meet reserve ratio requirements'], correct: 1, explanation: 'Capping individual loan exposure at 15% of the pool prevents a single default from significantly impacting the whole investor pool — a core risk management principle.' },
        ],
      },
    ],
  },
  {
    id: 'CRS-OB-003',
    title: 'FAIS & FSCA Compliance Essentials',
    description: 'The regulatory framework every SV Capital team member must understand. Covers FAIS obligations, KYC/FICA requirements, and how we protect our clients and our licence.',
    category: 'compliance', difficulty: 'intermediate', estimated_minutes: 50,
    xp_reward: 200, role_target: 'all', kpi_dimension: 'compliance_score',
    kpi_boost_points: 12, modules_count: 3, quiz_questions: 3, pass_score: 80,
    is_required: true, thumbnail_icon: 'fa-shield-halved', thumbnail_color: '#22c55e',
    learning_objectives: 'Identify FAIS obligations when communicating with clients, complete a KYC/FICA verification correctly, and flag potential AML red flags to the compliance team.',
    modules: [
      {
        module_index: 1, title: 'What FAIS Requires of Us', estimated_minutes: 18, xp_reward: 60,
        content: `<h3>The Financial Advisory and Intermediary Services Act</h3><p>FAIS (Act 37 of 2002) governs how financial services providers in South Africa advise clients and render intermediary services. SV Capital holds an FSP licence — this licence is our permission to operate. Losing it means losing the business.</p><h3>Key Obligations Under FAIS</h3><ul><li><strong>Fit and Proper:</strong> All representatives must be competent and have the required qualifications</li><li><strong>Disclosure:</strong> We must disclose who we are, our remuneration, and product risks before any advice is given</li><li><strong>Suitability:</strong> We must ensure any investment recommended is appropriate for the client's risk profile and financial situation</li><li><strong>Record-Keeping:</strong> All advice must be documented and records kept for 5 years</li></ul><h3>What This Means in Practice</h3><p>Never promise specific returns to a client. Never describe a product as "safe" without qualifying it. Always provide the Key Information Document (KID) before a client invests. If a client asks for advice beyond your scope, escalate to a licensed representative immediately.</p>`,
        key_points: ['FAIS Act 37 of 2002 governs all financial advisory and intermediary services', 'SV Capital\'s FSP licence allows us to operate — protecting it is everyone\'s job', 'Key obligations: Disclosure, Suitability, Record-Keeping, Fit and Proper', 'Never promise specific returns or describe any product as "safe" without qualification', 'All advice must be documented and records kept for 5 years'],
        quiz: [
          { question: 'What does FAIS stand for?', options: ['Financial Assets and Investment Scheme', 'Financial Advisory and Intermediary Services Act', 'Formal Advice and Investment Standards', 'Financial Authorisation and Investor Safeguard'], correct: 1, explanation: 'FAIS stands for Financial Advisory and Intermediary Services Act (Act 37 of 2002) — the primary legislation governing SV Capital\'s advisory activities.' },
          { question: 'How long must SV Capital keep records of financial advice given to clients?', options: ['1 year', '2 years', '5 years', '10 years'], correct: 2, explanation: 'FAIS requires records of all advice to be kept for a minimum of 5 years. This enables regulatory audits and client dispute resolution.' },
          { question: 'A client asks you to "just tell them" which product is the best investment right now. What should you do?', options: ['Recommend the highest-returning product', 'Refuse to engage entirely', 'Assess their risk profile first and only recommend a suitable product with proper disclosure', 'Pass them to someone else without explanation'], correct: 2, explanation: 'FAIS requires that any recommendation be suitable for the client\'s risk profile and circumstances, and that all relevant disclosures are made. Suitability before recommendation.' },
        ],
      },
      {
        module_index: 2, title: 'KYC, FICA & Client Verification', estimated_minutes: 17, xp_reward: 70,
        content: `<h3>Know Your Client (KYC)</h3><p>KYC is the process of verifying who our clients are before they invest. This is both a FICA requirement and a core risk management practice. At SV Capital, KYC is completed digitally through our investor portal — but you need to understand what's required and why.</p><h3>Required FICA Documents</h3><ul><li><strong>Identity verification:</strong> SA ID document or passport (both sides)</li><li><strong>Proof of address:</strong> Utility bill or bank statement, not older than 3 months</li><li><strong>Source of funds:</strong> Payslip, bank statement, or letter of employment for initial investments over R25 000</li></ul><h3>The Verification Process</h3><p>Once documents are uploaded, our compliance team verifies against SARS, Home Affairs, and our internal credit-check systems. Status moves from Pending → Submitted → Approved/Rejected.</p><h3>What FICA Status Actually Gates</h3><p><strong>A client can invest before their FICA status is Approved. A client cannot withdraw.</strong> Money may reach the platform before we have identified who sent it; it may not leave until we have. Nothing an unverified client pays in can be taken out by them, and that is what stops the platform being used to move money. So do not tell a client their investment is blocked on FICA — it is not, and they will find that out. Tell them their <em>withdrawal</em> will be, and that chasing their documents now is what keeps their money reachable later.</p><h3>Why This Protects Everyone</h3><p>FICA compliance prevents us from being used for money laundering, fraud, or terrorism financing. If SV Capital processes funds from a sanctioned person or entity, we face criminal liability and licence revocation. KYC isn't admin — it's our shield.</p>`,
        key_points: ['A client CAN invest before FICA is approved — they CANNOT withdraw until it is', 'Required documents: SA ID/passport, proof of address (under 3 months), source of funds', 'Money may come in unverified; it may not go out — that is what stops the platform moving money', 'Verification uses SARS, Home Affairs, and internal systems', 'KYC prevents money laundering, fraud, and terrorism financing — protecting the licence'],
        quiz: [
          { question: 'What proof of address document is acceptable for FICA verification?', options: ['A handwritten letter from the client', 'A utility bill or bank statement not older than 3 months', 'A lease agreement from any year', 'A social media profile showing the client\'s address'], correct: 1, explanation: 'FICA requires a utility bill or bank statement dated within the last 3 months — this proves current residency and is recent enough to be reliable.' },
          { question: 'A client\'s FICA status is still Pending. What can they do?', options: ['Nothing — the account is frozen until FICA is Approved', 'They can invest, but they cannot withdraw until FICA is Approved', 'They can withdraw, but they cannot invest', 'Both, as long as a team member approves it'], correct: 1, explanation: 'Money may come in before we have identified who sent it; it may not go out until we have. An unverified client can invest, and the platform refuses the withdrawal — so nothing they pay in can be taken out again by them. Telling a client their investment is blocked on FICA is wrong, and they will find out it is wrong.' },
          { question: 'Why is FICA compliance critical for SV Capital specifically?', options: ['It increases our returns', 'It prevents SV Capital from being used for money laundering or fraud, protecting our FSP licence', 'It is optional but recommended', 'It only applies to investments over R1 million'], correct: 1, explanation: 'Processing funds from a sanctioned or fraudulent source exposes SV Capital to criminal liability and FSP licence revocation. FICA is our legal and reputational shield.' },
        ],
      },
      {
        module_index: 3, title: 'Anti-Money Laundering & Red Flags', estimated_minutes: 15, xp_reward: 70,
        content: `<h3>What is Money Laundering?</h3><p>Money laundering is the process of making illegally obtained funds appear legitimate. South Africa's Financial Intelligence Centre Act (FICA) requires all financial institutions — including SV Capital — to implement AML controls and report suspicious activity to the FIC.</p><h3>Red Flags to Watch For</h3><ul><li>A client insists on paying cash or through an untraceable method</li><li>Investment amounts are suspiciously round or structured to fall just below reporting thresholds</li><li>The client cannot explain the source of their funds or gives inconsistent answers</li><li>A third party wants to invest on behalf of the client with no explanation</li><li>The client shows unusual urgency to complete a transaction without completing KYC</li></ul><h3>What to Do if You Spot a Red Flag</h3><p>Do not confront the client. Do not complete the transaction. Report the concern immediately to your line manager or the Compliance Officer. Log the interaction in writing. SV Capital has a legal obligation to file a Suspicious Transaction Report (STR) with the FIC within 15 days of identification.</p><h3>Tipping Off is a Crime</h3><p>Once a suspicious transaction report has been filed, you are legally prohibited from telling the client that a report was made. This is known as "tipping off" and is a criminal offence under FICA.</p>`,
        key_points: ['Money laundering is disguising illegal funds as legitimate — SV Capital must actively prevent it', 'Watch for: cash insistence, round amounts, third-party payers, unexplained urgency', 'Never confront the client — report to your line manager or Compliance Officer', 'SV Capital must file a Suspicious Transaction Report (STR) within 15 days of identification', 'Telling a client they\'ve been reported ("tipping off") is a criminal offence under FICA'],
        quiz: [
          { question: 'A client insists on paying cash for a R50 000 investment and becomes aggressive when asked about the source of funds. What do you do?', options: ['Process the transaction to avoid conflict', 'Ask a colleague to handle it instead', 'Do not complete the transaction — report it to the Compliance Officer immediately', 'Request an ID document and continue'], correct: 2, explanation: 'Insisting on cash payment and inability to explain source of funds are classic AML red flags. Do not complete the transaction and report it to the Compliance Officer.' },
          { question: 'Within how many days must SV Capital file a Suspicious Transaction Report (STR)?', options: ['5 days', '10 days', '15 days', '30 days'], correct: 2, explanation: 'FICA requires financial institutions to file an STR with the Financial Intelligence Centre within 15 days of identifying a suspicious transaction.' },
          { question: 'After an STR has been filed, what is prohibited by law?', options: ['Processing further transactions with the client', 'Telling the client that a report was filed (tipping off)', 'Discussing the report with your manager', 'Keeping a written record of the interaction'], correct: 1, explanation: '"Tipping off" — informing a client that a suspicious transaction report has been filed against them — is a criminal offence under FICA.' },
        ],
      },
    ],
  },
  {
    id: 'CRS-FIN-001',
    title: 'Financial Reconciliation & Reporting',
    description: 'A practical guide to SV Capital\'s reconciliation processes — matching deposits to wallets, identifying discrepancies, and producing accurate financial reports.',
    category: 'finance', difficulty: 'intermediate', estimated_minutes: 45,
    xp_reward: 180, role_target: 'staff', kpi_dimension: 'task_completion_rate',
    kpi_boost_points: 8, modules_count: 3, quiz_questions: 3, pass_score: 70,
    is_required: false, thumbnail_icon: 'fa-scale-balanced', thumbnail_color: '#60a5fa',
    learning_objectives: 'Perform a wallet reconciliation, identify and escalate discrepancies, and produce a clean reconciliation report for the weekly finance review.',
    modules: [
      {
        module_index: 1, title: 'Understanding Our Reconciliation Process', estimated_minutes: 15, xp_reward: 54,
        content: `<h3>What We Reconcile and Why</h3><p>Reconciliation is the process of verifying that our internal wallet balances match actual deposits and investment activity. At SV Capital, we reconcile three things: <strong>investor wallet balances</strong> against transaction history, <strong>investment amounts</strong> against pool raised totals, and <strong>bank statements</strong> against recorded deposits.</p><h3>The Three-Source Rule</h3><p>Every rand must be traceable through three sources: (1) the investor's transaction record, (2) the investment pool record, and (3) the bank statement or payment gateway confirmation. If any of these three don't align, we have a discrepancy.</p><h3>The Admin Console Reconciliation Tab</h3><p>The SV Capital admin panel has a dedicated Reconciliation tab showing every investor's: total deposits, total invested, wallet balance, expected wallet, variance, and status. A "Discrepancy" flag means the wallet balance doesn't match what the transaction history predicts. Your job is to investigate and resolve.</p><h3>Common Causes of Discrepancies</h3><ul><li>Payment gateway (Paystack/Ozow) fees deducted before crediting</li><li>EFT deposits not yet matched to an investor account</li><li>Duplicate transaction entries from system errors</li><li>Manual credits applied without corresponding transaction records</li></ul>`,
        key_points: ['Reconciliation verifies wallet balances match deposits and investment activity', 'The three-source rule: transaction record, pool record, and bank statement must all align', 'Use the Admin Console Reconciliation tab as your primary reconciliation tool', 'A variance > R1.00 flags a discrepancy requiring investigation', 'Common causes: gateway fees, unmatched EFTs, duplicate entries, unrecorded manual credits'],
        quiz: [
          { question: 'What does a "Discrepancy" flag on the Reconciliation tab mean?', options: ['The investor hasn\'t completed KYC', 'The wallet balance doesn\'t match what the transaction history predicts', 'The investor has overdue investments', 'A payment is pending approval'], correct: 1, explanation: 'A Discrepancy flag means the investor\'s current wallet balance doesn\'t match the expected balance calculated from their transaction history. This requires investigation.' },
          { question: 'What is the "three-source rule" in reconciliation?', options: ['Every reconciliation must be approved by three managers', 'Every transaction must be traceable through the transaction record, pool record, and bank statement', 'Three team members must sign off on every credit', 'Every discrepancy requires three attempts to resolve before escalation'], correct: 1, explanation: 'Every rand must trace through: (1) the investor transaction record, (2) the investment pool record, and (3) the bank statement or gateway confirmation.' },
          { question: 'What is the minimum variance amount that triggers a discrepancy flag?', options: ['R0.01', 'R1.00', 'R10.00', 'R100.00'], correct: 1, explanation: 'A variance greater than R1.00 is flagged as a discrepancy. This tolerance accounts for rounding differences while catching genuine reconciliation errors.' },
        ],
      },
      {
        module_index: 2, title: 'Identifying & Resolving Discrepancies', estimated_minutes: 16, xp_reward: 63,
        content: `<h3>Step-by-Step Investigation</h3><p>When you find a discrepancy, follow this process before making any adjustments:</p><ol><li>Check the investor's full transaction history — look for missing entries or duplicates</li><li>Pull the payment gateway confirmation for any deposit in the relevant period</li><li>Check if a pending EFT matches the variance amount</li><li>Review the audit log for any manual changes to the wallet balance</li><li>If unresolved, escalate to the Finance Manager with a written summary</li></ol><h3>Resolution Methods</h3><p>There are two resolution paths, and they are not interchangeable:</p><ul><li><strong>Wallet Reconciliation (preferred):</strong> The system recalculates the wallet balance from all completed transactions. Use this when transactions are complete and correct but the balance is wrong.</li><li><strong>Manual Credit (audit trail required):</strong> A direct balance adjustment with a mandatory note. Use only when a legitimate deposit occurred but no transaction record exists. Every manual credit must reference the source: bank statement line, Paystack reference, or EFT proof.</li></ul><h3>What Not to Do</h3><p>Never adjust a wallet balance without an audit note. Never mark a pending transaction as completed without payment confirmation. When in doubt, escalate — a wrong balance that gets investigated is far better than a wrong balance that gets hidden.</p>`,
        key_points: ['Always investigate before adjusting — check transaction history, gateway records, and audit logs', 'Wallet Reconciliation is preferred — recalculates from transaction history', 'Manual Credit is a last resort — always requires a written reason and source reference', 'Never adjust a balance without an audit note', 'When in doubt, escalate to the Finance Manager with a written summary'],
        quiz: [
          { question: 'What is the preferred method to resolve a wallet discrepancy?', options: ['Manual credit directly to the wallet', 'Wallet Reconciliation — recalculates from completed transactions', 'Deleting the incorrect transaction', 'Asking the investor to re-submit their payment'], correct: 1, explanation: 'Wallet Reconciliation is preferred because it recalculates the balance from the underlying transaction data — no manual entry, no audit risk.' },
          { question: 'When is a Manual Credit appropriate?', options: ['Whenever the wallet balance looks wrong', 'Only when a legitimate deposit occurred but no transaction record exists', 'As a shortcut when reconciliation takes too long', 'To add bonus returns for long-term clients'], correct: 1, explanation: 'Manual credits are only appropriate when a legitimate, confirmed deposit exists (bank statement, gateway receipt) but wasn\'t recorded. Every manual credit requires a written reference.' },
          { question: 'You find a discrepancy but cannot identify the cause after checking all sources. What should you do?', options: ['Apply a manual credit to clear the variance', 'Ignore it — small variances self-correct', 'Escalate to the Finance Manager with a written summary of what you checked', 'Delete the investor\'s transaction history and start fresh'], correct: 2, explanation: 'Escalation with documentation is the correct path when investigation doesn\'t resolve a discrepancy. A documented escalation protects you and the business.' },
        ],
      },
      {
        module_index: 3, title: 'Reporting Standards & Documentation', estimated_minutes: 14, xp_reward: 63,
        content: `<h3>The Weekly Finance Review</h3><p>Every week, SV Capital's Finance Manager reviews a reconciliation summary covering: total AUM, total wallet balances, total invested, unresolved discrepancies, and pending deposits. Your role is to ensure this data is accurate before the report is compiled.</p><h3>What Good Documentation Looks Like</h3><ul><li>Every discrepancy has a reference number, date identified, amount, investor ID, and resolution status</li><li>Every manual credit has: date, amount, investor ID, reason, and supporting document reference</li><li>Every EFT match has: bank statement date, amount, and investor account linked</li><li>The weekly report is dated, signed off by the preparer, and archived</li></ul><h3>Exporting Reconciliation Data</h3><p>The Admin Console Reconciliation tab has a CSV export function that downloads all investor data — name, account number, email, total deposited, total invested, wallet balance, expected wallet, variance, and status. This export is the source of truth for the weekly finance report. Use it; don't recreate it manually.</p><h3>Retention & Compliance</h3><p>Under FICA and general financial record-keeping law, all financial records must be retained for a minimum of 5 years. All reconciliation reports, manual credit notes, and EFT matching records fall under this requirement.</p>`,
        key_points: ['Prepare reconciliation data before the weekly Finance Manager review', 'Every discrepancy must be documented: reference, date, amount, investor ID, status', 'Use the Admin Console CSV export as the source of truth — don\'t recreate data manually', 'Every manual credit needs: date, amount, investor ID, reason, and supporting document', 'Financial records must be retained for a minimum of 5 years under FICA'],
        quiz: [
          { question: 'Where should you export reconciliation data for the weekly finance report?', options: ['Manually compile it from individual investor profiles', 'Use the Admin Console Reconciliation tab CSV export', 'Ask the IT team to run a database query', 'Copy it from the investor\'s statement emails'], correct: 1, explanation: 'The Admin Console Reconciliation tab CSV export is the authoritative source — use it directly rather than manually compiling data, which risks errors.' },
          { question: 'What must every manual credit record include?', options: ['Only the amount and date', 'Date, amount, investor ID, reason, and supporting document reference', 'The Finance Manager\'s verbal approval only', 'Just a note in the team chat'], correct: 1, explanation: 'Every manual credit must be fully documented: date, amount, investor ID, reason, and a reference to the supporting document (bank statement, gateway receipt, etc.).' },
          { question: 'For how long must SV Capital retain financial reconciliation records?', options: ['1 year', '3 years', '5 years', '10 years'], correct: 2, explanation: 'FICA and financial record-keeping law require a minimum of 5 years\' retention for all financial records, including reconciliation reports and manual credit notes.' },
        ],
      },
    ],
  },
  {
    id: 'CRS-OPS-001',
    title: 'Client Onboarding Excellence',
    description: 'The end-to-end investor onboarding journey — from first contact through FICA verification to first investment. Master every touchpoint to deliver a five-star experience.',
    category: 'client_service', difficulty: 'intermediate', estimated_minutes: 45,
    xp_reward: 180, role_target: 'staff', kpi_dimension: 'client_satisfaction',
    kpi_boost_points: 10, modules_count: 3, quiz_questions: 3, pass_score: 70,
    is_required: false, thumbnail_icon: 'fa-user-plus', thumbnail_color: '#f97316',
    learning_objectives: 'Guide a new investor through signup, KYC verification, and first investment with zero dropped steps and maximum confidence.',
    modules: [
      {
        module_index: 1, title: 'The Investor Journey — First Impressions', estimated_minutes: 15, xp_reward: 54,
        content: `<h3>Why First Impressions Define Everything</h3><p>Research consistently shows that the first 24 hours of a client's experience determines whether they invest, stay, and refer others. At SV Capital, the onboarding journey begins the moment someone submits a signup — before they've spoken to a human.</p><h3>The Onboarding Touchpoints</h3><ol><li><strong>Welcome Email:</strong> Automated, sent immediately on signup. Sets expectations about the FICA process and timeline.</li><li><strong>FICA Prompt:</strong> Appears on the portal dashboard until documents are uploaded. Clear, simple, and not punitive.</li><li><strong>Human Follow-Up:</strong> Within 48 hours of signup, a team member checks if the client has uploaded documents and offers to assist.</li><li><strong>FICA Approved Notification:</strong> Sent immediately on approval — "You're ready to invest!" — with a direct link to the marketplace.</li><li><strong>First Investment Confirmation:</strong> Personalised confirmation with investment details, timeline, and what to expect next.</li></ol><h3>The 48-Hour Rule</h3><p>If a newly signed-up investor has not uploaded FICA documents within 48 hours, they receive a personal outreach from the operations team. This single intervention is the highest-ROI activity in the entire onboarding process — it converts hesitant signups into first-time investors.</p>`,
        key_points: ['The first 24 hours of onboarding determines if a client invests, stays, and refers', 'Five key touchpoints: Welcome email → FICA prompt → Human follow-up → Approval → First investment', 'The 48-hour follow-up for non-uploaders is the highest-ROI onboarding intervention', 'FICA approval notification should include a direct link to the marketplace', 'First investment confirmation should be personalised with timeline and next steps'],
        quiz: [
          { question: 'What is the 48-hour rule in SV Capital client onboarding?', options: ['All FICA documents must be verified within 48 hours', 'If a new signup hasn\'t uploaded FICA documents within 48 hours, they receive a personal outreach', 'New investors can only invest 48 hours after signup', 'All new clients receive a call within 48 hours of their first investment'], correct: 1, explanation: 'The 48-hour follow-up for non-uploaders is the highest-ROI onboarding intervention — it converts hesitant signups into first-time investors before they disengage.' },
          { question: 'Which touchpoint should include a direct link to the investment marketplace?', options: ['The welcome email', 'The FICA prompt in the portal', 'The FICA Approved notification', 'The first investment confirmation'], correct: 2, explanation: 'The FICA Approved notification — "You\'re ready to invest!" — should include a direct link to the marketplace to capitalise on the moment of approval excitement.' },
          { question: 'When does the client onboarding journey begin?', options: ['When the client makes their first call to SV Capital', 'The moment a signup is submitted — before any human interaction', 'When FICA documents are first uploaded', 'When the first investment is made'], correct: 1, explanation: 'Onboarding begins at signup submission — the automated welcome email and portal experience shape first impressions before any human touchpoint occurs.' },
        ],
      },
      {
        module_index: 2, title: 'KYC Verification & Common Pitfalls', estimated_minutes: 16, xp_reward: 63,
        content: `<h3>The FICA Document Checklist</h3><p>Every investor must provide three categories of documents: identity verification, proof of address, and (for larger amounts) source of funds. They are not a gate on investing — a client can invest while these are outstanding — they are a gate on getting money back out, so a client whose documents are stuck is a client whose money is stuck. Getting this right the first time prevents exactly that call.</p><h3>Identity Verification — Common Pitfalls</h3><ul><li><strong>Expired ID/passport:</strong> Documents must be current — check the expiry date</li><li><strong>Poor scan quality:</strong> All four corners must be visible, no glare or blur</li><li><strong>Smart ID card:</strong> Both the front AND back are required</li><li><strong>Foreign nationals:</strong> Must provide passport — South African ID is not applicable</li></ul><h3>Proof of Address — Common Pitfalls</h3><ul><li><strong>Older than 3 months:</strong> Must be recent — check the document date carefully</li><li><strong>Wrong name:</strong> Must match the ID document exactly — married names must be consistent</li><li><strong>Handwritten documents:</strong> Not accepted — must be a utility bill or bank statement</li><li><strong>P.O. Box address:</strong> Not accepted — must be a physical address</li></ul><h3>Handling Rejections Gracefully</h3><p>When a document is rejected, the client receives an automated notification with the specific reason. Your role is to follow up personally within 24 hours, explain clearly what's needed, and offer to walk them through re-uploading. Never leave a rejection sitting — every day of delay is a day without investment.</p>`,
        key_points: ['Smart ID cards require both front and back', 'Proof of address must be under 3 months old and match the name on the ID exactly', 'Follow up personally within 24 hours of any document rejection', 'Handwritten documents and P.O. Box addresses are not accepted', 'Getting documents right first time prevents client frustration and delays'],
        quiz: [
          { question: 'A client uploads only the front of their Smart ID card. What should you do?', options: ['Approve it — the front contains all necessary information', 'Contact the client and request the back of the card as well', 'Reject the application permanently', 'Request a passport instead'], correct: 1, explanation: 'Smart ID cards require both front and back — the back contains the barcode and additional security features needed for FICA verification.' },
          { question: 'A client\'s proof of address is 4 months old. What is the correct action?', options: ['Accept it — a month over is close enough', 'Reject it and contact the client for a document dated within the last 3 months', 'Approve with a manager note', 'Request a bank statement instead'], correct: 1, explanation: 'Proof of address must be dated within the last 3 months — FICA requires recent proof of residency. A 4-month-old document must be rejected and the client asked to provide a current one.' },
          { question: 'After a document rejection, what is the expected response time for personal follow-up?', options: ['Within 24 hours', 'Within 48 hours', 'Within 1 week', 'When the client contacts us next'], correct: 0, explanation: 'Personal follow-up within 24 hours of a rejection is the standard. Every day without follow-up risks losing the investor to disengagement or a competitor.' },
        ],
      },
      {
        module_index: 3, title: 'From Verified to First Investment', estimated_minutes: 14, xp_reward: 63,
        content: `<h3>The Critical Window After FICA Approval</h3><p>The 72 hours after FICA approval is when conversion from "verified client" to "first-time investor" is highest. Clients are engaged, excited, and ready — your job is to capitalise on this window by making the first investment as frictionless as possible.</p><h3>Guiding the First Deposit</h3><p>When helping a new investor make their first deposit, walk them through the payment options available on the portal: <strong>Paystack</strong> (instant card payment), <strong>Ozow</strong> (instant EFT), and <strong>Manual EFT</strong> (1–2 business days). Emphasise Paystack or Ozow for the fastest credit — instant wallet credit means they can invest immediately.</p><h3>First Investment Conversations</h3><p>New investors often have two questions: "Which product should I choose?" and "How much should I start with?" Your answers must be FAIS-compliant: (1) ask about their risk tolerance and investment horizon before recommending, (2) never suggest a specific amount — guide them to use what they're comfortable with, starting from the minimum. Document the conversation.</p><h3>Post-Investment Nurture</h3><p>After the first investment: send a personalised confirmation, set a reminder to check in at the midpoint of their investment term, and flag them as a potential referral source at maturity. Clients who receive proactive mid-term communication are 3× more likely to reinvest and refer.</p>`,
        key_points: ['The 72 hours after FICA approval is the highest conversion window', 'Recommend Paystack or Ozow for instant wallet credit and immediate investment capability', 'All product recommendations must follow FAIS suitability assessment — ask before recommending', 'Never suggest a specific investment amount — guide clients to start from the minimum', 'Mid-term check-ins make clients 3× more likely to reinvest and refer'],
        quiz: [
          { question: 'Why is the 72-hour window after FICA approval important?', options: ['It is when the investor\'s risk profile expires', 'Conversion from verified client to first investor is highest in this window', 'All investments must be made within 72 hours of approval', 'It is when the system auto-credits a welcome bonus'], correct: 1, explanation: 'Clients are most engaged and ready to act immediately after approval. The 72-hour window is when conversion rates are highest — proactive outreach in this period maximises first investments.' },
          { question: 'A new investor asks which product they should choose. What is the correct FAIS-compliant response?', options: ['Recommend the highest-returning product immediately', 'Ask about their risk tolerance and investment horizon before making any recommendation', 'Tell them all products are equally suitable', 'Refer them to the website FAQ'], correct: 1, explanation: 'FAIS requires a suitability assessment before any recommendation. Ask about risk tolerance and investment horizon first, then match the appropriate product to their profile.' },
          { question: 'Which payment method results in the fastest wallet credit and immediate investment capability?', options: ['Manual EFT — banks process fastest', 'Paystack or Ozow — instant credit', 'Cheque deposit', 'Cash at the SV Capital office'], correct: 1, explanation: 'Paystack and Ozow are instant payment methods — the wallet is credited immediately, allowing the client to invest right away. Manual EFT takes 1–2 business days.' },
        ],
      },
    ],
  },
  {
    id: 'CRS-SALES-001',
    title: 'Growing Our AUM',
    description: 'Strategies for growing Assets Under Management through IFA partnerships, referral programmes, and effective product positioning for HNW clients.',
    category: 'sales', difficulty: 'advanced', estimated_minutes: 50,
    xp_reward: 200, role_target: 'director', kpi_dimension: 'revenue_contribution',
    kpi_boost_points: 12, modules_count: 3, quiz_questions: 3, pass_score: 70,
    is_required: false, thumbnail_icon: 'fa-chart-line', thumbnail_color: '#00d4aa',
    learning_objectives: 'Identify and qualify IFA partnership opportunities, structure a product pitch for an HNW client, and implement a referral strategy that compounds AUM growth.',
    modules: [
      {
        module_index: 1, title: 'Understanding Our Target Market', estimated_minutes: 17, xp_reward: 60,
        content: `<h3>Who We Serve</h3><p>SV Capital's core investor base is South African HNW (high-net-worth) individuals investing between R25 000 and R500 000 per product. Our fastest-growing segment is the emerging middle class: professionals aged 28–45 with disposable income seeking higher returns than traditional savings products.</p><h3>The Investor Mindset</h3><p>Most SV Capital investors come to us because banks and money market funds no longer satisfy them. They've done basic investing; now they want <strong>real assets</strong>, <strong>higher returns</strong>, and <strong>transparency</strong> about where their money is. Our job is to show them we deliver on all three.</p><h3>Segmenting Your Pipeline</h3><ul><li><strong>Conservative (40–60+ years):</strong> Solar 5-Year — long-term, stable, PPA-backed</li><li><strong>Growth-Seeking (30–50 years):</strong> Cattle cycles + Solar 7-Year — higher return, acceptable medium term</li><li><strong>Income-Seeking (any age):</strong> Short-term lending — quarterly income, higher return, higher risk disclosure required</li></ul><h3>The Decision Trigger</h3><p>Most investors don't act on the first conversation. They research, compare, and return. Your follow-up cadence is what converts interest to investment: Day 1 (first contact), Day 3 (send product summary), Day 7 (check-in call), Day 14 (ask for a decision). After Day 14, move to monthly nurture.</p>`,
        key_points: ['Core target: SA HNW investors aged 28–45, R25 000–R500 000 investment range', 'Investors come to us wanting real assets, higher returns, and transparency', 'Segment: Conservative → Solar 5-Year, Growth → Cattle + Solar 7-Year, Income → Short-term', 'Follow-up cadence: Day 1 → Day 3 → Day 7 → Day 14 → monthly nurture', 'Most investors don\'t act on the first conversation — the follow-up converts'],
        quiz: [
          { question: 'Which product best suits a conservative investor aged 55 who prioritises stability?', options: ['Short-term lending at 16% p.a.', 'Solar 5-Year at 6–8% p.a. with PPA backing', 'Cattle farming cycle', 'Solar 7-Year at 21% p.a.'], correct: 1, explanation: 'A conservative investor prioritising stability is best suited to Solar 5-Year — PPA-backed, lower risk, and providing steady returns over a defined term.' },
          { question: 'An interested prospect hasn\'t responded to your first two messages. It\'s Day 10. What is the correct next action?', options: ['Stop following up — they\'re not interested', 'Send a Day 7 check-in call (you\'re behind schedule)', 'Wait until Day 30 to follow up', 'Escalate to the director immediately'], correct: 1, explanation: 'The follow-up cadence calls for a Day 7 check-in call. By Day 10, this is overdue — make the call now and log the interaction.' },
          { question: 'What is the primary reason HNW investors choose SV Capital over banks?', options: ['SV Capital is government-guaranteed', 'Real assets, higher returns, and full transparency about where money is invested', 'Lower minimum investments than banks', 'SV Capital is the only FAIS-licensed firm in SA'], correct: 1, explanation: 'Investors come to SV Capital because banks don\'t offer real assets or transparency about deployment. Our pitch is: know exactly where your money is and earn more than the bank pays.' },
        ],
      },
      {
        module_index: 2, title: 'IFA Partnerships & Referral Networks', estimated_minutes: 18, xp_reward: 70,
        content: `<h3>Why IFAs Matter</h3><p>Independent Financial Advisors (IFAs) are the most efficient AUM growth channel available to SV Capital. A single IFA with 50–200 clients represents a potential pipeline of millions of rands in new investment — and they're already trusted by their clients. One IFA relationship, properly managed, can outperform months of direct marketing.</p><h3>Finding IFA Partners</h3><ul><li>FPI (Financial Planning Institute) member directory</li><li>CFP (Certified Financial Planner) networks</li><li>Direct outreach to boutique advisory firms in Gauteng, Western Cape, and KZN</li><li>Referrals from existing IFA partners — the most effective source</li></ul><h3>The IFA Pitch</h3><p>IFAs choose SV Capital because: (1) our products are genuinely differentiated from what banks offer their clients, (2) we handle all investor servicing — they introduce, we maintain, (3) our platform is professional and auditable under FAIS. The pitch is: "Give your clients something genuinely different. We do the work; you add the value."</p><h3>Managing IFA Relationships</h3><p>IFA relationships require regular maintenance: quarterly product updates, performance reporting for their client portfolios, and annual strategy conversations. IFAs who feel informed and supported send referrals consistently. IFAs who feel ignored switch to competitors.</p>`,
        key_points: ['A single IFA can represent millions in potential AUM — the highest-ROI growth channel', 'Find IFAs through FPI/CFP directories, boutique advisory firms, and existing partner referrals', 'IFA pitch: differentiated products + we handle servicing + FAIS-auditable platform', 'Maintain IFA relationships with quarterly updates and annual strategy sessions', 'IFAs who feel informed send consistent referrals; IFAs who feel ignored switch'],
        quiz: [
          { question: 'Why are IFA partnerships considered the highest-ROI AUM growth channel?', options: ['They require no ongoing maintenance', 'One IFA can represent 50–200 pre-qualified clients with existing trust', 'They are the cheapest marketing channel', 'IFAs invest their own capital through SV Capital'], correct: 1, explanation: 'An IFA brings access to a client base they\'ve already built trust with — one relationship converts into potentially millions in AUM without the cost of building that trust from scratch.' },
          { question: 'What is the key message in the IFA pitch about client servicing?', options: ['IFAs must service clients themselves', 'SV Capital handles all investor servicing — IFAs introduce, SV Capital maintains', 'IFAs need to monitor investments daily', 'SV Capital and IFAs share servicing equally'], correct: 1, explanation: 'The IFA pitch emphasises that we handle all investor servicing — IFAs introduce clients and we maintain the relationship. This makes SV Capital low-effort for the IFA.' },
          { question: 'An IFA partner hasn\'t received a product update in 6 months and is becoming less responsive. What should you do?', options: ['Wait for them to reach out when they have a client referral', 'Send a quarterly product performance update immediately and schedule a call', 'Replace them with a new IFA partner', 'Send a formal complaint about their lack of referrals'], correct: 1, explanation: 'IFAs who feel uninformed stop sending referrals. An immediate catch-up with performance data and a scheduled strategy call re-establishes the relationship before it goes cold.' },
        ],
      },
      {
        module_index: 3, title: 'Pitching Products to HNW Clients', estimated_minutes: 15, xp_reward: 70,
        content: `<h3>The HNW Conversation Framework</h3><p>High-net-worth clients are sophisticated. They've heard pitches before. The most effective approach is <strong>curiosity-led, not product-led</strong>: ask about their current portfolio, what's working, and what they wish was different. Only when you understand their context do you introduce SV Capital products.</p><h3>The Three-Question Discovery</h3><ol><li>"What does your current investment portfolio look like?" — understand their baseline</li><li>"What return are you currently achieving, and are you happy with it?" — identify the gap</li><li>"How would you feel about a portion of your portfolio in real assets — cattle, solar, lending — with higher returns?" — plant the idea</li></ol><h3>Handling the Most Common Objections</h3><ul><li><strong>"Is it safe?"</strong> — "No investment is without risk, but here's exactly how we manage it: [insurance/PPA/credit assessment]. We believe risk disclosure is the foundation of trust."</li><li><strong>"I've never heard of SV Capital."</strong> — "We're a licensed FSP (licence number on request) — you can verify us on the FSCA register. Here's our client performance history."</li><li><strong>"I need to think about it."</strong> — "Of course. Can I send you the Key Information Document? And would a follow-up call next week work?" — always define the next step.</li></ul><h3>The FAIS Constraint as a Selling Point</h3><p>FAIS compliance isn't a limitation — it's a trust signal. HNW clients are increasingly suspicious of unregulated platforms. Positioning our regulatory compliance upfront ("We are FAIS-regulated and can show you our licence") differentiates SV Capital from less scrupulous alternatives.</p>`,
        key_points: ['Use a curiosity-led, not product-led, approach with HNW clients', 'Three-question discovery: current portfolio → current returns → openness to real assets', 'Handle "Is it safe?" with honest risk disclosure and specific mitigation — never deny risk', 'Always define the next step before ending any client conversation', 'FAIS compliance is a trust signal — use it as a differentiator, not a disclaimer'],
        quiz: [
          { question: 'What is the most effective approach when pitching to a sophisticated HNW client?', options: ['Lead with your highest-returning product immediately', 'Use a curiosity-led approach — understand their portfolio before introducing products', 'Focus only on returns and avoid mentioning risk', 'Present all three products simultaneously'], correct: 1, explanation: 'HNW clients are sophisticated and distrust pushy pitches. A curiosity-led approach — asking about their current portfolio and gaps — builds trust before introducing SV Capital solutions.' },
          { question: 'A prospect says "Is it safe?" How should you respond under FAIS?', options: ['Say "Yes, absolutely" to close the deal', 'Acknowledge that no investment is without risk and explain specifically how SV Capital manages it', 'Avoid the question and redirect to returns', 'Tell them to speak to their accountant'], correct: 1, explanation: 'FAIS prohibits misrepresentation. Saying "absolutely safe" is false and a regulatory violation. The correct response is honest: acknowledge risk and explain specific mitigation measures.' },
          { question: 'A prospect says "I need to think about it." What is the best next step?', options: ['Say "Okay, call me when you\'re ready."', 'Offer the KID and define a specific follow-up time — "Would next Tuesday work for a call?"', 'Send a formal proposal and wait 30 days', 'Escalate to the director to close the deal'], correct: 1, explanation: 'Never end a conversation without a defined next step. Offering the KID and scheduling a specific follow-up call keeps the prospect in the pipeline without pressure.' },
        ],
      },
    ],
  },
  // ── CATTLE INVESTMENT PRODUCT ──────────────────────────────────────
  {
    id: 'CRS-PROD-CATTLE-001',
    title: 'Cattle Investment: The Complete Guide',
    description: 'Master SV Capital\'s flagship product — the Cattle Investment. Understand the full agricultural value chain, how returns are generated through the Beefcor partnership, and how to confidently present this product to clients.',
    category: 'products', difficulty: 'intermediate', estimated_minutes: 50,
    xp_reward: 200, role_target: 'all', kpi_dimension: 'revenue_contribution',
    kpi_boost_points: 12, modules_count: 3, quiz_questions: 3, pass_score: 70,
    is_required: true, thumbnail_icon: 'fa-cow', thumbnail_color: '#f97316',
    learning_objectives: 'Explain exactly how the Cattle Investment works, calculate indicative returns for a client, describe what protects investor capital, and handle the top objections with confidence and FAIS compliance.',
    modules: [
      {
        module_index: 1, title: 'The Cattle Investment: Product Fundamentals', estimated_minutes: 15, xp_reward: 60,
        content: `<h3>SV Capital's Flagship Product</h3><p>The Cattle Investment is SV Capital's foundational product — the one that started it all. It gives everyday South Africans the ability to participate in the commercial cattle value chain, an asset class that has historically been accessible only to large agri-businesses and family farming operations.</p><p>Investors pool their capital into a collective cattle investment backed by South African livestock, managed through an experienced farming and feedlot network. The underlying asset is real, physical, and essential — cattle that feed the nation.</p><h3>Key Product Parameters</h3><ul><li><strong>Target Return:</strong> 14.58% per annum</li><li><strong>Investment Term:</strong> 12 months</li><li><strong>Minimum Investment:</strong> R500</li><li><strong>Payment:</strong> At maturity (lump sum — capital + returns)</li><li><strong>Early Withdrawal:</strong> Not available during the investment term</li><li><strong>Underlying Asset:</strong> Livestock / cattle assets</li></ul><h3>Why Cattle?</h3><p>South Africa's commercial cattle industry is a multi-billion-rand sector with consistent demand driven by population growth and food consumption. Unlike equity markets, cattle values are anchored to real biological growth and market prices for beef — not sentiment or speculation. This makes cattle an effective inflation hedge and portfolio diversifier.</p><p>As a team member, understanding that this product offers returns <em>above</em> typical bank deposit rates (7–8% p.a.) while being backed by physical assets is your first selling point. The comparison is stark: a bank deposit earns 7–8% backed by a bank's balance sheet; our Cattle Investment targets 14.58% backed by real animals with real commercial value.</p>`,
        key_points: [
          'The Cattle Investment targets 14.58% p.a. over a fixed 12-month term with R500 minimum entry',
          'It is SV Capital\'s flagship product — asset-backed by physical South African livestock',
          'Capital is pooled with other investors and deployed into the full cattle farming cycle',
          'Payment of capital plus returns is made at maturity — no early withdrawal is permitted',
          'Cattle provide a natural inflation hedge as their value is tied to real food demand, not market sentiment',
        ],
        quiz: [
          { question: 'What is the target annual return for the SV Capital Cattle Investment?', options: ['7–8% p.a.', '21.40% p.a.', '14.58% p.a.', '±13.64% p.a.'], correct: 2, explanation: 'The Cattle Investment targets 14.58% per annum — significantly above traditional bank deposit rates of 7–8% p.a., backed by real livestock assets.' },
          { question: 'When is the investor\'s capital and return paid out in the Cattle Investment?', options: ['Monthly over 12 months', 'Quarterly in equal instalments', 'At maturity (end of the 12-month term)', 'Early withdrawal is available at any time'], correct: 2, explanation: 'All returns are paid at maturity — as a lump sum of capital plus applicable returns. Early withdrawal is not available during the 12-month term.' },
          { question: 'What is the minimum investment amount for the Cattle Investment?', options: ['R1,000', 'R5,000', 'R500', 'R10,000'], correct: 2, explanation: 'The Cattle Investment has a minimum of just R500, making it accessible to a wide range of investors — from first-time retail investors to HNW clients adding diversification.' },
        ],
      },
      {
        module_index: 2, title: 'How Returns Are Generated: The Cattle Value Chain', estimated_minutes: 18, xp_reward: 70,
        content: `<h3>The Agricultural Engine Behind Your Returns</h3><p>Understanding how returns are actually generated is critical — both for your confidence as an advisor and for your clients' trust. This module unpacks the full cattle investment cycle from capital deployment to payout.</p><h3>Step 1: Capital Pooling & Deployment</h3><p>When an investor places funds through platform.svcapital.co.za, their capital is pooled with other investors and collectively deployed into the cattle farming cycle. This pooling model allows SV Capital to operate at commercial farming scale — accessing Beefcor's world-class feedlot infrastructure — while allowing individuals to participate from just R500.</p><h3>Step 2: Backgrounding Phase (~60 Days at Beefcor)</h3><p>Cattle sourced using pooled investor capital undergo approximately <strong>60 days of backgrounding</strong> at Beefcor's facilities. Backgrounding is the process of preparing cattle for the feedlot through optimised feeding, health management, and conditioning. Beefcor is one of South Africa's leading feedlot operators, providing institutional-grade infrastructure, veterinary oversight, and biosecurity standards.</p><h3>Step 3: Offtake Agreement for Finishing</h3><p>After backgrounding, cattle are sold under an <strong>offtake agreement to Beefcor for finishing</strong>. Finishing is the final feeding phase where cattle reach market weight and readiness. The offtake agreement is a pre-negotiated commercial contract ensuring Beefcor takes the cattle at a defined price — this is a key risk-reduction mechanism that removes price uncertainty at the point of sale.</p><h3>Step 4: Market Sale & Return Distribution</h3><p>At maturity, when cattle reach market readiness and are sold, the proceeds generate the return on investment. After all costs, the net return is calculated and investors receive their capital plus applicable returns — targeting 14.58% p.a. over the 12-month cycle.</p><h3>What Makes This Structurally Sound</h3><p>The two most important structural features are: (1) the Beefcor partnership — a regulated, experienced commercial operator managing real cattle under professional standards; and (2) the offtake agreement — which provides a defined exit pathway for the cattle, reducing market price risk at the end of the cycle.</p>`,
        key_points: [
          'Investor capital is pooled and deployed into the commercial cattle farming cycle via Beefcor\'s facilities',
          'Cattle undergo ~60 days of backgrounding at Beefcor — a leading SA feedlot operator — before the finishing phase',
          'An offtake agreement with Beefcor defines the sale terms for finished cattle, reducing price uncertainty',
          'Returns are generated through the cattle value cycle: sourcing → backgrounding → offtake → market sale',
          'The Beefcor partnership provides institutional-grade farming, veterinary care, and biosecurity standards',
        ],
        quiz: [
          { question: 'What happens during the "backgrounding" phase of the Cattle Investment?', options: ['Investor funds are collected and pooled', 'Cattle are prepared for the feedlot through optimised feeding and health management over ~60 days', 'Cattle are sold at market and proceeds distributed', 'Legal documentation and KYC are completed'], correct: 1, explanation: 'Backgrounding is the ~60-day phase at Beefcor where cattle are conditioned through nutrition, veterinary care, and health management — preparing them for the finishing phase.' },
          { question: 'What is an "offtake agreement" and why is it important for the Cattle Investment?', options: ['An agreement for early investor withdrawal', 'A pre-negotiated contract for Beefcor to purchase the finished cattle at defined terms — reducing price risk', 'A tax certificate issued at maturity', 'An insurance policy covering disease risk'], correct: 1, explanation: 'The offtake agreement with Beefcor is a commercial contract securing the cattle sale at defined terms. This removes market price uncertainty at the critical point of realising the investment return.' },
          { question: 'How does the pooling model benefit small investors in the Cattle Investment?', options: ['It reduces the investment term to 6 months', 'It allows individuals investing from R500 to access commercial-scale Beefcor feedlot infrastructure', 'It guarantees the 14.58% return regardless of cattle prices', 'It provides monthly income distributions'], correct: 1, explanation: 'Pooling aggregates capital from many investors, enabling SV Capital to operate at commercial scale through Beefcor — infrastructure normally only accessible to large agri-businesses — while individual entry starts at just R500.' },
        ],
      },
      {
        module_index: 3, title: 'Capital Protection, Risk Management & Client Conversations', estimated_minutes: 17, xp_reward: 70,
        content: `<h3>How Investor Capital Is Protected</h3><p>When a client asks "What protects my money?" — this is the most important question you will answer. The Cattle Investment has three layers of capital protection that you must be able to articulate clearly and accurately under FAIS.</p><h3>Protection Layer 1: Asset Backing</h3><p>The investment is backed by real, physical cattle. Unlike paper assets, cattle have intrinsic commercial value — they produce income through the beef supply chain. The underlying assets are not abstract; they are living, productive assets whose value is verifiable and tangible.</p><h3>Protection Layer 2: Experienced Operators</h3><p>Capital is managed through Beefcor — an experienced feedlot operator with deep industry expertise, established commercial relationships, and professional farming protocols. This is not a startup operation; Beefcor represents institutional-grade agricultural management.</p><h3>Protection Layer 3: Insurance Coverage</h3><p>Cattle are <strong>insured against key risks including disease, theft, and natural hazards</strong>. This insurance layer provides a financial safety net against the unpredictable events that can occur in agricultural environments. When you communicate this to clients, you're demonstrating that SV Capital has thought carefully about downside scenarios.</p><h3>Handling the Top Client Objections</h3><p><strong>"Is my money guaranteed?"</strong><br>Under FAIS, you cannot say an investment is guaranteed unless it legally is. The correct response: "No investment is without risk, but the Cattle Investment is structured with specific protections — physical asset backing, experienced operators through Beefcor, and insurance against disease, theft, and natural hazards. SV Capital has a 0% historical capital loss record across completed investments."</p><p><strong>"Why can't I withdraw early?"</strong><br>The response: "The investment is tied to a specific agricultural cycle — the cattle need approximately 12 months to complete the backgrounding and finishing phases. Early withdrawal would disrupt the cycle and could result in selling assets before they've reached full value. This is why the 12-month term is fixed, and why the returns are higher than a flexible bank deposit."</p><p><strong>"What happens if the cattle die?"</strong><br>The response: "That's exactly why we insure all cattle against disease, theft, and natural hazards. Beefcor also maintains professional veterinary oversight and biosecurity standards. SV Capital has managed multiple cattle cycles with a 0% capital loss record."</p><h3>The EVA Pool Connection</h3><p>Every successful Cattle Investment you facilitate contributes to AUM growth and your KPI score in the revenue_contribution dimension. A client investing R50,000 in the Cattle Investment earns SV Capital management fees that flow directly into the EVA pool — the 60% individual component of which is linked directly to your contribution.</p>`,
        key_points: [
          'Three layers protect investor capital: physical asset backing (real cattle), experienced operators (Beefcor), and insurance against disease, theft and natural hazards',
          'Under FAIS you cannot claim investments are "guaranteed" — always explain specific risk mitigants instead',
          'The 12-month fixed term exists because it matches the agricultural cycle — early withdrawal would disrupt it',
          'SV Capital has a 0% historical capital loss record across all completed investment cycles',
          'Every Cattle Investment you facilitate grows AUM and your revenue_contribution KPI score',
        ],
        quiz: [
          { question: 'A client asks: "Is my money guaranteed in the Cattle Investment?" What is the FAIS-compliant response?', options: ['"Yes, absolutely — Beefcor guarantees your capital"', '"No investment is without risk, but the Cattle Investment has specific protections: asset backing, experienced operators, and insurance"', '"Don\'t worry about that — we\'ve never had a problem"', '"It depends on cattle prices — no one can say"'], correct: 1, explanation: 'FAIS prohibits misrepresentation. Saying "guaranteed" is false and a regulatory violation. Always explain the specific risk mitigants: asset backing, Beefcor expertise, and insurance coverage.' },
          { question: 'Which three risks are cattle insured against in the Cattle Investment?', options: ['Market price risk, currency risk, interest rate risk', 'Disease, theft, and natural hazards', 'Fraud, drought, and inflation', 'Operator default, currency depreciation, and tax changes'], correct: 1, explanation: 'Cattle in the SV Capital Cattle Investment are insured against disease, theft, and natural hazards — three of the most common risk events in agricultural operations.' },
          { question: 'What is SV Capital\'s historical capital loss rate across completed investments?', options: ['2–3%', 'Under 5%', '0%', 'Around 1%'], correct: 2, explanation: 'SV Capital has a 0% historical capital loss record across completed investments — across 3,000+ investors in Cattle, Solar, Logistics, and Short-Term products. This is a powerful trust signal when speaking with clients.' },
        ],
      },
    ],
  },

  // ── SHORT-TERM INVESTMENT PRODUCT ──────────────────────────────────
  {
    id: 'CRS-PROD-STI-001',
    title: 'Short-Term Investment: The Portfolio Liquidity Anchor',
    description: 'Deep-dive into SV Capital\'s Short-Term Investment — the 5-month SMME-funded opportunity that gives clients both strong returns and the quickest path back to liquidity in our product suite. Learn the mechanics, risk profile, and how to position it in a client\'s portfolio.',
    category: 'products', difficulty: 'intermediate', estimated_minutes: 45,
    xp_reward: 180, role_target: 'all', kpi_dimension: 'revenue_contribution',
    kpi_boost_points: 10, modules_count: 3, quiz_questions: 3, pass_score: 70,
    is_required: true, thumbnail_icon: 'fa-clock-rotate-left', thumbnail_color: '#fec24f',
    learning_objectives: 'Explain how the Short-Term Investment generates returns through SMME funding, articulate what "portfolio liquidity anchor" means in practical terms, and position this product correctly for different client risk appetites.',
    modules: [
      {
        module_index: 1, title: 'Understanding the Short-Term Investment', estimated_minutes: 14, xp_reward: 54,
        content: `<h3>The Portfolio Liquidity Anchor</h3><p>The Short-Term Investment occupies a specific and strategic role in the SV Capital product suite. While the Cattle Investment (12 months) and Solar Investment (7 years) offer longer commitment horizons, the Short-Term Investment provides investors with a <strong>5-month pathway to returns</strong> — making it the most liquid option in the standard product range and an ideal entry point for first-time or cautious investors.</p><h3>What Is the Investment?</h3><p>The Short-Term Investment provides funding to South African SMMEs (Small, Medium, and Micro Enterprises) — productive businesses that need working capital to execute commercial activities. By connecting retail investor capital with SMME funding needs, SV Capital creates a return-generating cycle that supports real economic activity across South Africa.</p><h3>Key Product Parameters</h3><ul><li><strong>Target Return:</strong> ±13.64% per annum</li><li><strong>Investment Term:</strong> 5 months</li><li><strong>Minimum Investment:</strong> R1,000</li><li><strong>Payment:</strong> At maturity</li><li><strong>Early Withdrawal:</strong> May be available after 5 months, subject to applicable terms and a reduced return</li><li><strong>Underlying Asset:</strong> Short-term productive assets (SMME funding)</li></ul><h3>Why This Product Matters</h3><p>Not every client can lock capital away for 12 months or 7 years. The Short-Term Investment is the answer for clients who want above-market returns but need confidence that they can access their capital within a shorter cycle. The 5-month term positions it as a higher-yield alternative to money market accounts or fixed deposits, backed by productive economic activity rather than bank balance sheets.</p><p>From a portfolio strategy perspective, advise clients to consider using the Short-Term Investment as a "liquidity anchor" — keeping a portion of their SV Capital portfolio in this product while allocating to longer-term opportunities like Cattle or Solar. This gives them flexibility without sacrificing the entire portfolio's return potential.</p>`,
        key_points: [
          'The Short-Term Investment targets ±13.64% p.a. over a 5-month term with a R1,000 minimum',
          'Capital funds South African SMMEs — supporting real productive economic activity',
          'It is the most liquid product in the SV Capital suite, making it ideal for cautious or first-time investors',
          'Early exit may be available after 5 months but subject to applicable terms and a reduced return',
          'Position it as a "liquidity anchor" alongside longer-term products like Cattle and Solar',
        ],
        quiz: [
          { question: 'What is the investment term for the Short-Term Investment?', options: ['12 months', '7 years', '3 months', '5 months'], correct: 3, explanation: 'The Short-Term Investment has a 5-month term — the shortest in the SV Capital suite, making it the most accessible for investors concerned about locking up capital.' },
          { question: 'What does the Short-Term Investment fund with investor capital?', options: ['Solar panel infrastructure', 'South African SMMEs and their productive commercial activities', 'Cattle farming cycles at Beefcor', 'Government infrastructure bonds'], correct: 1, explanation: 'The Short-Term Investment deploys capital to fund South African SMMEs — small and medium enterprises executing productive commercial activities. Returns are generated from the performance of these funded businesses.' },
          { question: 'What does "portfolio liquidity anchor" mean in the context of the Short-Term Investment?', options: ['The product locks capital for the longest term available', 'It provides the most liquid option in the SV Capital suite, giving clients a shorter-cycle return pathway', 'It is backed by government liquidity guarantees', 'It allows daily withdrawals like a money market account'], correct: 1, explanation: 'A "liquidity anchor" means the Short-Term Investment keeps a portion of a client\'s portfolio accessible within a shorter timeframe (5 months), balancing flexibility with the higher returns of longer-term products like Cattle and Solar.' },
        ],
      },
      {
        module_index: 2, title: 'SMME Funding Mechanics & Return Generation', estimated_minutes: 16, xp_reward: 63,
        content: `<h3>How Your Client\'s Capital Works</h3><p>When an investor commits R5,000 to the Short-Term Investment, that capital doesn't sit in a bank account — it goes to work immediately in the SMME economy. Understanding the mechanics of this cycle helps you explain returns with confidence and positions you as a knowledgeable advisor.</p><h3>The Funding Cycle</h3><p><strong>Step 1 — Pooling:</strong> Investor capital is pooled with other investors to reach commercially viable funding amounts for SMME borrowers. This collective approach allows SV Capital to work with businesses that require capital beyond what a single retail investor could provide.</p><p><strong>Step 2 — SMME Deployment:</strong> Pooled capital is deployed to fund SMMEs and their productive activities. These are real South African businesses — in sectors like manufacturing, logistics, construction, and services — that require short-term working capital to execute contracts, purchase stock, or fund operations.</p><p><strong>Step 3 — Returns from Performance:</strong> Returns are generated from the performance of the funded SMME businesses and their underlying commercial activities. The target return of ±13.64% p.a. reflects the yield from this productive deployment.</p><p><strong>Step 4 — Maturity Payout:</strong> At the end of the 5-month term, investors receive their capital plus applicable returns. If early exit is available and a client exercises it after 5 months, the return may be reduced under applicable terms.</p><h3>Understanding the "±" in the Target Return</h3><p>The target return is expressed as <strong>±13.64% p.a.</strong> — the "±" (plus/minus) notation is important. It indicates that this is a target, not a guaranteed fixed return. Returns are subject to the performance of the underlying SMME investments and are disclosed in the applicable investment documentation.</p><p>When communicating this to clients, always use language like "the current target return is approximately 13.64% per annum" — never state it as a guaranteed figure. This is both accurate and FAIS-compliant.</p><h3>Comparing to Alternatives</h3><p>Help clients contextualise the return. A standard 5-month fixed deposit at a major South African bank pays roughly 7–8% p.a. The Short-Term Investment targets approximately 13.64% p.a. — nearly double — backed by productive SMME activity rather than a bank's funding margin. The trade-off is that returns are not guaranteed in the same way as a bank deposit, which is why you must be transparent about this distinction.</p>`,
        key_points: [
          'Capital is pooled and deployed to fund South African SMMEs executing productive commercial activities',
          'Returns are generated from SMME business performance — not guaranteed but targeted at ±13.64% p.a.',
          'The "±" notation means the target return can be above or below 13.64% — always present it as a target, not a guarantee',
          'At maturity, investors receive capital plus applicable returns; early exit may be available with reduced return',
          'The Short-Term Investment targets roughly double the return of a 5-month bank fixed deposit',
        ],
        quiz: [
          { question: 'Why is the Short-Term Investment target return expressed as "±13.64% p.a." rather than a fixed number?', options: ['It means returns are guaranteed to always exceed 13.64%', 'The ± indicates this is a target based on SMME performance, not a guaranteed fixed return', 'It adjusts with the South African repo rate monthly', 'It means different investors receive different rates based on their investment size'], correct: 1, explanation: 'The ± notation is critical for FAIS compliance — it signals that 13.64% p.a. is a target return subject to the underlying SMME investment performance, disclosed in investment documentation. Never present it as a guaranteed fixed return.' },
          { question: 'Which of the following best describes how the Short-Term Investment generates returns?', options: ['Through stock market dividends from listed SMME shares', 'Through cattle sales at the end of a farming cycle', 'Through the commercial performance of funded SMME businesses and their productive activities', 'Through solar energy tariff revenues over 7 years'], correct: 2, explanation: 'Returns in the Short-Term Investment are generated from the performance of South African SMMEs funded with investor capital — their productive commercial activities create the yield that investors receive.' },
          { question: 'How should you position the Short-Term Investment\'s return to a client comparing it to a fixed deposit?', options: ['"It\'s the same as a bank fixed deposit but slightly more flexible"', '"It targets approximately double the return of a 5-month bank fixed deposit, backed by productive SMME activity, though returns are not guaranteed in the same way"', '"It\'s guaranteed to outperform any fixed deposit on the market"', '"The return is exactly 13.64% regardless of SMME performance"'], correct: 1, explanation: 'The accurate, FAIS-compliant position is that the Short-Term Investment targets approximately double a bank\'s fixed deposit rate (~7–8% p.a.) but involves a different risk profile — returns are linked to SMME performance and are not bank-guaranteed.' },
        ],
      },
      {
        module_index: 3, title: 'Positioning, Risk Disclosure & Portfolio Strategy', estimated_minutes: 15, xp_reward: 63,
        content: `<h3>Who Is the Short-Term Investment For?</h3><p>Matching the right product to the right client is a core FAIS obligation. The Short-Term Investment is particularly well-suited for specific client profiles that you should recognise quickly in a conversation.</p><p><strong>Profile 1 — The First-Time Investor:</strong> A client who has never invested in alternatives before. The 5-month term reduces commitment anxiety. Starting with R1,000–R5,000 lets them experience the SV Capital platform, receive a payout, and build confidence before committing to longer-term products.</p><p><strong>Profile 2 — The Cash Manager:</strong> A client who holds excess cash in a money market or savings account earning 5–6% p.a. For capital they don't need immediately but will need within the year, the Short-Term Investment offers a significantly better return with a defined exit.</p><p><strong>Profile 3 — The Portfolio Diversifier:</strong> A client who has already invested in Cattle or Solar but wants to maintain some shorter-cycle liquidity within their SV Capital portfolio. The Short-Term Investment anchors that liquidity position while still earning above-market returns.</p><h3>Risk Disclosure — What You Must Always Say</h3><p>Under FAIS, you are required to ensure clients understand the material risks before investing. For the Short-Term Investment, the key disclosures are:</p><ul><li>Returns and capital are <strong>not guaranteed</strong> and are subject to the applicable investment documentation and underlying investment performance</li><li>The investment is structured around a <strong>defined objective and term</strong> — it is not a bank deposit</li><li>Early exit may be available after 5 months but is subject to applicable terms and may result in a <strong>reduced return</strong></li><li>SV Capital operates under an <strong>FSCA FAIS licence</strong> — all advice must be suitable for the client's risk profile and financial position</li></ul><h3>The Portfolio Approach</h3><p>The most sophisticated advisors at SV Capital don't sell individual products — they build client portfolios. A balanced SV Capital portfolio might look like: 40% Cattle Investment (core, 12-month), 20% Short-Term Investment (liquidity anchor, rolling 5-month), 40% Solar (long-term inflation-linked, 7 years). This spread gives the client exposure to multiple return cycles, different asset types, and a defined liquidity window every 5 months.</p><h3>EVA Pool Impact</h3><p>The Short-Term Investment re-deploys every 5 months. A client who reinvests their Short-Term capital generates AUM contribution twice per year rather than once — this has a compounding positive effect on your revenue_contribution KPI and on the collective EVA pool.</p>`,
        key_points: [
          'Best client profiles: first-time investors, cash managers with idle savings, and portfolio diversifiers needing liquidity',
          'Must disclose: returns are not guaranteed, subject to SMME performance and investment documentation',
          'Early exit after 5 months may be available but results in a reduced return — always communicate this clearly',
          'A balanced SV Capital portfolio might split 40% Cattle / 20% Short-Term / 40% Solar for diversified return cycles',
          'Short-Term Investment re-deploys every 5 months — twice yearly AUM contribution boosts your revenue KPI',
        ],
        quiz: [
          { question: 'Under FAIS, what must you always disclose about the Short-Term Investment?', options: ['That returns are guaranteed at exactly 13.64% p.a.', 'That returns and capital are not guaranteed and are subject to investment documentation and underlying performance', 'That early withdrawal is always available at full return', 'That the investment is backed by a government guarantee'], correct: 1, explanation: 'FAIS requires material risk disclosure. The Short-Term Investment\'s returns and capital are not guaranteed — they depend on SMME performance. You must communicate this clearly before any investment is made.' },
          { question: 'Which client profile is LEAST suited to the Short-Term Investment as their only SV Capital product?', options: ['A first-time investor testing the platform with R5,000', 'A client with 7-year savings goals who wants maximum long-term return', 'A client holding excess cash in a money market account', 'A portfolio diversifier needing liquidity within their SV Capital allocation'], correct: 1, explanation: 'A client with a 7-year horizon and maximum return objective is better served by the Solar Investment (21.40% p.a., 7 years). The Short-Term Investment\'s shorter cycle and lower target return don\'t maximise their long-term wealth creation goals.' },
          { question: 'Why does the Short-Term Investment\'s 5-month re-deployment cycle benefit your KPI performance?', options: ['It reduces compliance obligations per transaction', 'It re-deploys AUM twice per year, creating double the annual revenue contribution per reinvesting client', 'It qualifies for a higher platform fee than other products', 'It has no KPI impact — only completed Solar investments count'], correct: 1, explanation: 'Because the Short-Term Investment matures and redeploys every 5 months, a reinvesting client creates two AUM contribution events per year. This doubles their positive impact on your revenue_contribution KPI versus a once-per-year Cattle cycle.' },
        ],
      },
    ],
  },

  // ── SOLAR INVESTMENT PRODUCT ────────────────────────────────────────
  {
    id: 'CRS-PROD-SOLAR-001',
    title: 'Solar Investment: The Renewable Infrastructure Asset',
    description: 'Understand SV Capital\'s highest-returning product — the Solar Investment at 21.40% p.a. over 7 years. Learn the renewable energy infrastructure model, why long-term structured returns outperform short-cycle products, and how to match this product to the right client.',
    category: 'products', difficulty: 'advanced', estimated_minutes: 55,
    xp_reward: 220, role_target: 'all', kpi_dimension: 'revenue_contribution',
    kpi_boost_points: 15, modules_count: 3, quiz_questions: 3, pass_score: 70,
    is_required: true, thumbnail_icon: 'fa-solar-panel', thumbnail_color: '#fec24f',
    learning_objectives: 'Explain what drives the Solar Investment\'s 21.40% p.a. return, articulate why South Africa\'s energy crisis creates a structural investment opportunity, describe the 7-year structure and capital protection, and confidently present this product to HNWI and long-term investors.',
    modules: [
      {
        module_index: 1, title: 'The Solar Investment: South Africa\'s Energy Opportunity', estimated_minutes: 18, xp_reward: 66,
        content: `<h3>The Renewable Infrastructure Asset</h3><p>The Solar Investment is SV Capital's highest-returning and longest-duration product. At a target return of <strong>21.40% per annum over 7 years</strong>, it represents a fundamentally different value proposition from the Cattle or Short-Term products — one anchored in South Africa's structural energy transformation rather than an agricultural or lending cycle.</p><h3>Key Product Parameters</h3><ul><li><strong>Target Return:</strong> 21.40% per annum</li><li><strong>Investment Term:</strong> 7 years</li><li><strong>Minimum Investment:</strong> From R10,000*</li><li><strong>Underlying Asset:</strong> Solar infrastructure</li><li><strong>Asset Class:</strong> Renewable energy / infrastructure</li></ul><p><em>*The first Solar Investment Project had a minimum investment of R10,000. Minimum investment varies by project.</em></p><h3>Why Solar? South Africa\'s Structural Opportunity</h3><p>South Africa's energy crisis has created a once-in-a-generation investment opportunity in renewable infrastructure. The country faces a structural electricity supply shortfall — driven by ageing Eskom infrastructure, delayed new generation capacity, and rising electricity demand from a growing economy. Commercial solar installations solve this problem directly for businesses that need reliable power.</p><p>The key insight: <strong>solar energy generates a predictable, contractually secured revenue stream</strong> through Power Purchase Agreements (PPAs) — long-term contracts where businesses commit to purchasing solar-generated electricity. These PPAs are the commercial anchor that makes solar infrastructure a relatively stable, long-term investment.</p><h3>Why 21.40%? Understanding the Return Premium</h3><p>The Solar Investment commands the highest target return in the SV Capital suite for three reasons:</p><ol><li><strong>Capital Lock-Up Premium:</strong> You are committing capital for 7 years — significantly longer than the Cattle (12 months) or Short-Term (5 months) products. Investors are compensated for this illiquidity with a higher return.</li><li><strong>Infrastructure Scale:</strong> Solar installations represent significant capital expenditure — R10,000+ minimums reflect the larger-scale commercial infrastructure being funded.</li><li><strong>Long-Term Inflation Linkage:</strong> Solar energy tariffs are often structured with inflation escalators, meaning returns can keep pace with or exceed inflation over the 7-year term — a characteristic the short-cycle products don\'t offer.</li></ol><h3>The Strategic Role: "Solar for Inflation-Linked Yield"</h3><p>Within the SV Capital partner onboarding framework, Solar occupies the specific role of "inflation-linked yield" in a client portfolio. While Cattle provides capital growth, and Short-Term provides liquidity, Solar provides the long-term, inflation-resistant income stream — the equivalent of a long-duration bond but backed by real energy infrastructure rather than a government's creditworthiness.</p>`,
        key_points: [
          'The Solar Investment targets 21.40% p.a. over 7 years — the highest return in the SV Capital suite',
          'South Africa\'s structural energy crisis creates a durable, long-term commercial solar opportunity',
          'Power Purchase Agreements (PPAs) provide contracted revenue streams that anchor solar investment returns',
          'The 21.40% premium reflects three factors: illiquidity (7 years), infrastructure scale (R10,000+ min), and inflation linkage',
          'Solar\'s strategic portfolio role is "inflation-linked yield" — a long-duration income anchor',
        ],
        quiz: [
          { question: 'What is the target return for the SV Capital Solar Investment?', options: ['14.58% p.a.', '21.40% p.a.', '±13.64% p.a.', '7–8% p.a.'], correct: 1, explanation: 'The Solar Investment targets 21.40% per annum over a 7-year term — the highest target return in the SV Capital product suite, reflecting the long commitment period and infrastructure scale.' },
          { question: 'What is a Power Purchase Agreement (PPA) and why does it matter to Solar Investment returns?', options: ['A partner profit agreement between SV Capital and Beefcor', 'A long-term contract where a business commits to purchasing solar-generated electricity — providing contracted revenue that anchors investment returns', 'A government subsidy for solar panel installation', 'A payment plan for investors to fund solar projects in instalments'], correct: 1, explanation: 'A PPA (Power Purchase Agreement) is a commercial contract between the solar installation operator and a business buyer committing to purchase electricity. PPAs provide the predictable, contractually secured revenue stream that makes solar a relatively stable long-term investment.' },
          { question: 'Why does the Solar Investment command a higher target return (21.40%) than Cattle (14.58%) or Short-Term (±13.64%)?', options: ['Solar is safer than the other products, justifying higher returns', 'The higher return reflects the 7-year lock-up premium, larger infrastructure scale, and inflation-linked structure', 'Solar investments are unregulated, allowing higher returns without disclosure', 'It is a government-subsidised return that does not depend on market performance'], correct: 1, explanation: 'The 21.40% target reflects three premia: (1) 7-year illiquidity — investors cannot access capital for the full term; (2) infrastructure scale — larger commercial deployments with R10,000+ minimums; (3) inflation-linkage — solar tariff structures can keep pace with CPI.' },
        ],
      },
      {
        module_index: 2, title: 'How Solar Infrastructure Returns Are Generated', estimated_minutes: 19, xp_reward: 77,
        content: `<h3>From Capital to Current: The Solar Value Chain</h3><p>Understanding exactly how your client's R10,000+ generates a 21.40% p.a. return over 7 years is essential. Unlike the cattle product (which has a clear biological cycle) or the short-term product (which has a 5-month funding cycle), the Solar Investment operates on an infrastructure model — capital is deployed into a physical asset that generates revenue continuously over years.</p><h3>The Infrastructure Model</h3><p>Commercial solar installations are built to generate electricity for specific business customers under long-term contracts. The investment structure works as follows:</p><p><strong>1. Capital Deployment:</strong> Investor capital is pooled and used to fund the construction or acquisition of commercial solar infrastructure. This infrastructure — rooftop or ground-mounted solar panels, inverters, cabling, and monitoring systems — is a physical, real-world asset with tangible and insurable value.</p><p><strong>2. Energy Generation & Revenue:</strong> Once operational, the solar installation generates electricity sold to the commercial offtake customer under a Power Purchase Agreement. The energy tariff (often with CPI escalation clauses) creates a regular, contracted revenue stream.</p><p><strong>3. Returns Accumulating Over 7 Years:</strong> Over the 7-year investment term, returns accumulate from the ongoing PPA revenue. The target of 21.40% p.a. reflects the annual yield from this revenue stream after operational costs, management fees, and the required return to investors.</p><p><strong>4. Capital + Returns at Maturity:</strong> At the end of the 7-year term, investors receive their original capital plus accumulated applicable returns — the full cycle of the infrastructure investment realised.</p><h3>The R200M+ Portfolio Context</h3><p>SV Capital manages R200M+ in assets across productive real assets. Solar forms a key part of the Renewable Energy pillar within the R450M strategic product architecture — targeted at R20M AUM in the near term and scaling as part of the broader platform transition. When you sell the Solar Investment, you're contributing to the growth of this pillar and its long-term institutional credibility.</p><h3>Asset Protection: What Backs the Investment</h3><p>The Solar Investment is backed by physical solar infrastructure assets. These are immovable, tangible assets with a clear commercial purpose and insurable value. Unlike financial instruments backed by a counterparty's creditworthiness, solar infrastructure provides collateral that exists independently of any single business's financial health.</p><p>Key risk factors that clients should be aware of (and that you must disclose): technology performance (panels degrade ~0.5% per year, which is modelled into return projections), regulatory changes (energy policy can affect tariff structures), and operator performance (the company managing the installation's operations).</p>`,
        key_points: [
          'Solar infrastructure generates returns through PPAs — contracted electricity sales over the 7-year term',
          'Solar panels are physical, insurable assets with tangible commercial value — not paper investments',
          'Returns accumulate over 7 years from ongoing PPA revenue; capital plus returns paid at maturity',
          'Solar forms SV Capital\'s Renewable Energy pillar within the R450M strategic product architecture',
          'Key risks to disclose: panel degradation (~0.5%/year, modelled in), regulatory changes, and operator performance',
        ],
        quiz: [
          { question: 'How does the Solar Investment generate its 21.40% p.a. target return?', options: ['Through daily electricity spot-market trading on the JSE', 'Through contracted PPA revenue from commercial solar energy sales, accumulating over the 7-year infrastructure cycle', 'Through quarterly dividends from listed solar companies on the JSE', 'Through cattle sales and agricultural income linked to seasonal crop cycles'], correct: 1, explanation: 'Returns come from Power Purchase Agreements — commercial electricity sales contracts that generate regular revenue from the solar installation over the full 7-year term. This contracted revenue model is what makes solar a relatively predictable long-term investment.' },
          { question: 'What is the approximate annual degradation rate of solar panels, and why is it important to know?', options: ['5% per year — this is why returns decline sharply after year 3', '~0.5% per year — this is modelled into the return projections so it does not surprise investors', '0% — modern panels do not degrade', '10% per year — this is the primary risk in the Solar Investment'], correct: 1, explanation: 'Solar panels degrade at approximately 0.5% per year in output efficiency. This is a known, predictable factor that is modelled into the 21.40% p.a. return projections — so it doesn\'t represent a hidden risk, but it is a material fact advisors should be able to explain.' },
          { question: 'Why is physical solar infrastructure considered a stronger collateral base than a financial instrument?', options: ['Physical assets always increase in value', 'Solar infrastructure exists independently of any single counterparty\'s credit risk — it is a real, insurable, productive asset', 'Physical assets are exempt from FSCA regulation', 'Solar panels are the only government-insured investment class in South Africa'], correct: 1, explanation: 'Unlike bonds or financial instruments whose value depends on a counterparty\'s ability to pay, solar infrastructure exists as a tangible, productive asset. It can generate revenue independently and has insurable physical value — separating it from counterparty credit risk.' },
        ],
      },
      {
        module_index: 3, title: 'Matching Solar to the Right Client & Building Long-Term Relationships', estimated_minutes: 18, xp_reward: 77,
        content: `<h3>Who Should Invest in Solar?</h3><p>The Solar Investment's 7-year term and R10,000+ minimum mean it targets a specific client profile. Matching this product correctly is one of your most important advisory responsibilities under FAIS.</p><p><strong>Ideal Client Profile 1 — The Long-Horizon Wealth Builder:</strong> A client aged 25–50 with long-term wealth accumulation goals who is not dependent on the invested capital for near-term expenses. The 7-year commitment aligns with their investment horizon, and 21.40% p.a. delivers material wealth compounding over that period.</p><p><strong>Ideal Client Profile 2 — The Inflation-Conscious Saver:</strong> A client concerned that inflation (currently 4–6% p.a. in South Africa) is eroding their savings. With inflation-linked revenue structures, the Solar Investment is designed to outpace inflation by a significant margin over 7 years — a powerful narrative for clients watching purchasing power decline.</p><p><strong>Ideal Client Profile 3 — The ESG-Motivated Investor:</strong> Many HNW clients actively look for investments that align with environmental or social values. Solar energy is inherently an ESG-compatible investment — it reduces carbon emissions, supports South Africa's energy transition, and creates jobs in the renewable energy sector.</p><p><strong>Profile to Approach with Caution:</strong> Clients who may need the invested capital within 7 years (e.g., funding a child's university education in 3 years, purchasing property in 4 years). The 7-year lock-up must be compatible with their full financial picture before you recommend Solar.</p><h3>Handling the "7 Years is Too Long" Objection</h3><p>This is the most common objection to the Solar Investment. The effective response combines three elements:</p><ol><li><strong>Reframe the horizon:</strong> "Seven years sounds long, but most people don't touch their pension funds for 20–30 years and earn 8–10%. You're achieving more than double that return for just 7 years of commitment."</li><li><strong>Contextualise with real outcomes:</strong> "On R100,000, targeting 21.40% p.a. compounded over 7 years means your total return at maturity could be significantly above your principal — let me show you what the numbers look like."</li><li><strong>Portfolio balance:</strong> "This doesn't have to be your only SV Capital product. Many clients run Short-Term or Cattle alongside Solar — so they have shorter-cycle liquidity while Solar builds long-term wealth."</li></ol><h3>The Bigger Picture: SV Capital's Energy Strategy</h3><p>The Solar Investment is not just a product — it's a statement about where South Africa's economy is going. By FY28 (Portfolio Diversification phase), SV Capital targets systematic expansion of its Renewable Energy pillar. Clients who invest now are participating in the foundation of that growth story. When you present Solar, you're selling a vision of Africa's energy future — not just a return percentage.</p><h3>FAIS Obligations for Solar</h3><p>Because of the 7-year term and larger minimum investment, Solar conversations carry heightened advisory responsibility. Always: document the client's risk profile before recommending, ensure they understand capital is not liquid for 7 years, disclose that returns are subject to investment documentation and underlying infrastructure performance, and confirm they have sufficient liquid savings outside this investment for their near-term needs.</p>`,
        key_points: [
          'Ideal Solar clients: long-horizon wealth builders, inflation-conscious savers, and ESG-motivated investors',
          'Approach with caution: clients who may need the invested capital within the 7-year term',
          'Reframe the 7-year objection: compare to pension funds, show real rand outcomes, and offer a portfolio balance approach',
          'FAIS obligation: always document risk profile, confirm capital can be locked for 7 years, and disclose all material risks',
          'Selling Solar means selling SV Capital\'s long-term energy vision — a powerful narrative for sophisticated clients',
        ],
        quiz: [
          { question: 'Which client is LEAST suited to the Solar Investment as a standalone recommendation?', options: ['A 35-year-old with R50,000 in savings they won\'t need for 10 years', 'A 45-year-old HNW investor building a diversified long-term portfolio', 'A 40-year-old who needs R100,000 in 3 years to fund their child\'s university fees', 'An ESG-conscious investor who wants exposure to South Africa\'s energy transition'], correct: 2, explanation: 'A client who needs R100,000 in 3 years cannot lock capital in a 7-year Solar Investment. Under FAIS, suitability requires confirming the client has adequate liquidity outside the investment for their near-term financial needs.' },
          { question: 'A prospect says "7 years is too long." What is the MOST effective response?', options: ['"You\'re right — maybe this isn\'t for you. Let me show you the Cattle Investment instead."', '"Reframe: pension funds lock capital for 20–30 years at 8–10%. Solar delivers more than double that return for just 7 years — and you can balance it with shorter-cycle products."', '"The 7-year term is mandatory — no exceptions. Would you like to invest?"', '"We can reduce the term to 5 years if you invest more than R50,000."'], correct: 1, explanation: 'Effective objection handling reframes the concern rather than surrendering or misrepresenting the product. Comparing to pension fund time horizons and returns contextualises 7 years as a reasonable commitment for the reward — and offering a portfolio balance approach removes the "all or nothing" pressure.' },
          { question: 'What additional FAIS obligation applies to Solar Investment recommendations compared to lower-minimum products?', options: ['No additional obligations — all products carry the same advisory requirements', 'Because of the 7-year term and larger minimum, you must document the client\'s risk profile, confirm the capital can be locked for 7 years, and ensure sufficient liquid savings remain outside the investment', 'Solar is exempt from FAIS because it is an infrastructure product', 'You only need verbal confirmation that the client understands the term'], correct: 1, explanation: 'The larger minimum and longer term heighten your FAIS advisory duty. Document the risk profile, confirm 7-year liquidity tolerance, disclose all material risks in writing, and verify the client retains adequate liquid savings outside the Solar Investment for their near-term needs.' },
        ],
      },
    ],
  },
  ...EIF_COURSES,
];

async function seedStandardCourses(pool) {
  try {
    let seeded = 0;
    for (const course of STANDARD_COURSES) {
      const { modules, ...courseData } = course;
      const { rowCount } = await pool.query(
        `INSERT INTO employee_courses
           (id, title, description, category, difficulty, estimated_minutes, xp_reward,
            role_target, kpi_dimension, kpi_boost_points, modules_count, quiz_questions,
            pass_score, is_required, is_active, thumbnail_icon, thumbnail_color,
            learning_objectives, ai_generated)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)
         ON CONFLICT (id) DO NOTHING`,
        [courseData.id, courseData.title, courseData.description, courseData.category,
         courseData.difficulty, courseData.estimated_minutes, courseData.xp_reward,
         courseData.role_target, courseData.kpi_dimension, courseData.kpi_boost_points,
         courseData.modules_count, courseData.quiz_questions, courseData.pass_score,
         courseData.is_required, true, courseData.thumbnail_icon, courseData.thumbnail_color,
         courseData.learning_objectives, false]
      );
      if (rowCount > 0) {
        for (const m of modules) {
          await pool.query(
            `INSERT INTO course_modules
               (course_id, module_index, title, estimated_minutes, xp_reward, content, key_points, quiz)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
             ON CONFLICT DO NOTHING`,
            [courseData.id, m.module_index, m.title, m.estimated_minutes, m.xp_reward,
             m.content, JSON.stringify(m.key_points), JSON.stringify(m.quiz)]
          );
        }
        seeded++;
      }
    }
    if (seeded > 0) console.log(`✅ Standard courses seeded: ${seeded} new course(s).`);
  } catch (err) {
    console.warn('⚠️  Standard course seed warning:', err.message);
  }
}

module.exports = autoSetup;
