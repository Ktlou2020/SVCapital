/* ═══════════════════════════════════════════════════════════
   SV Capital — Transactional Email Service (Resend)
   All sends are fire-and-forget. A missing RESEND_API_KEY
   silently skips delivery rather than crashing the request.
   ═══════════════════════════════════════════════════════════ */
'use strict';

const push = require('./pushService');
const pool = require('../db/pool');
/* Where the links in these emails point, and the host the footer names.
 *
 * Resolved in services/appLinks.js, which the SMS service reads too — that
 * one typed the live host straight into its message, so staging's SMS could
 * not point anywhere but production no matter what BASE_URL said. One
 * definition, and the comment on why lives with it. */
const { BASE_URL, BASE_HOST } = require('./appLinks');
const escHtml = s => String(s || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
// FROM_EMAIL must come from a domain verified in your Resend dashboard.
// Until svcapital.co.za is verified, use the Resend test address:
//   onboarding@resend.dev
const FROM = process.env.FROM_EMAIL || 'SV Capital <noreply@svcapital.co.za>';

/* ── HTML wrapper ─────────────────────────────────────────── */
/* `plainFooter`: no link in the footer. For the one kind of message that
   asks a client to sign in and do something about their security — which is
   exactly what a phishing email asks. Ours says "we have not included a
   link", and the footer must not make a liar of it. */
function _wrap(body, { plainFooter = false } = {}) {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
*{box-sizing:border-box;margin:0;padding:0}
body{background:#f0f2f5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#222}
.shell{max-width:580px;margin:32px auto;background:#fff;border-radius:18px;overflow:hidden;box-shadow:0 6px 32px rgba(0,0,0,.10)}
.hdr{background:linear-gradient(135deg,#303030 0%,#303030 100%);padding:30px 40px;text-align:center}
.logo{display:flex;align-items:center;justify-content:center}
.logo img{height:48px;width:auto;object-fit:contain;display:block}
.bdy{padding:38px 40px}
h2{font-size:1.2rem;font-weight:700;color:#303030;margin-bottom:14px}
p{font-size:0.93rem;color:#444;line-height:1.65;margin-bottom:14px}
.big{font-size:2.1rem;font-weight:800;color:#fec24f;display:block;margin:10px 0 18px}
.box{background:#f7f9fc;border-radius:12px;padding:12px 22px;margin:18px 0}
.row{overflow:hidden;padding:9px 0;border-bottom:1px solid #eee;font-size:0.87rem}
.row:last-child{border-bottom:none}
.lbl{color:#888;float:left;padding-right:24px;white-space:nowrap}
.val{font-weight:600;color:#303030;float:right;text-align:right}
.btn{display:inline-block;background:#fec24f;color:#fff!important;text-decoration:none!important;padding:13px 30px;border-radius:10px;font-weight:700;font-size:0.94rem;margin:10px 0}
.green{color:#22c55e}
.gold{color:#fec24f}
.ftr{background:#f7f9fc;border-top:1px solid #eee;padding:18px 40px;text-align:center;font-size:0.76rem;color:#aaa}
.ftr a{color:#fec24f;text-decoration:none}
@media(max-width:600px){.bdy,.hdr,.ftr{padding:24px 20px}}
</style></head><body>
<div class="shell">
  <div class="hdr"><div class="logo"><img src="${BASE_URL}/assets/sv-capital-logo-horizontal-white-text.png" alt="SV Capital" /></div></div>
  <div class="bdy">${body}</div>
  <div class="ftr">SV Capital (Pty) Ltd &nbsp;·&nbsp; ${plainFooter ? 'FSP 52449' : `<a href="${BASE_URL}">${BASE_HOST}</a>`}<br>
  This is an automated message — please do not reply directly.</div>
</div></body></html>`;
}

/* ── Core send ────────────────────────────────────────────── */
function _inferType(subject) {
  const s = (subject || '').toLowerCase();
  if (s.includes('welcome'))              return 'welcome';
  if (s.includes('set up your'))         return 'account_setup';
  if (s.includes('reset') || s.includes('password')) return 'password_reset';
  if (s.includes('deposit') && s.includes('confirm')) return 'deposit_confirmed';
  if (s.includes('investment') && (s.includes('confirmed') || s.includes('active'))) return 'investment_created';
  if (s.includes('matur'))               return 'maturity_alert';
  if (s.includes('withdrawal'))          return 'withdrawal';
  if (s.includes('bank account'))        return 'bank_approved';
  if (s.includes('statement'))           return 'monthly_statement';
  if (s.includes('director') || s.includes('monthly report')) return 'director_report';
  if (s.includes('kyc') || s.includes('fica') || s.includes('verif')) return 'kyc';
  if (s.includes('support') || s.includes('ticket') || s.includes('response')) return 'support';
  if (s.includes('login') || s.includes('sign-in') || s.includes('new device')) return 'login_alert';
  if (s.includes('gift'))                return 'gift';
  if (s.includes('waitlist'))            return 'waitlist';
  if (s.includes('leave') || s.includes('time off')) return 'staff_leave';
  return 'general';
}

let _emailToggleCache = { enabled: true, ts: 0 };
async function _isEmailEnabled() {
  if (Date.now() - _emailToggleCache.ts < 30_000) return _emailToggleCache.enabled;
  try {
    const { rows } = await pool.query(`SELECT value FROM platform_settings WHERE key = 'resend_emails_enabled'`);
    const enabled = !rows.length || rows[0].value !== 'false';
    _emailToggleCache = { enabled, ts: Date.now() };
  } catch (_) { _emailToggleCache = { enabled: true, ts: Date.now() }; }
  return _emailToggleCache.enabled;
}

async function _send({ to, subject, html, text, type }) {
  const recipient = Array.isArray(to) ? to[0] : to;
  const emailType = type || _inferType(subject);

  if (!(await _isEmailEnabled())) {
    console.log(`[email] suppressed (emails disabled): "${subject}" → ${recipient}`);
    pool.query(
      'INSERT INTO email_logs (to_email, subject, type, status, error) VALUES ($1,$2,$3,$4,$5)',
      [recipient, subject, emailType, 'failed', 'Emails disabled via platform settings']
    ).catch(() => {});
    return false;
  }

  const key = process.env.RESEND_API_KEY;
  if (!key) {
    if (process.env.NODE_ENV === 'production') throw new Error('[email] RESEND_API_KEY is required in production');
    console.warn('[email] RESEND_API_KEY not set — email suppressed:', to, subject);
    pool.query(
      'INSERT INTO email_logs (to_email, subject, type, status, error) VALUES ($1,$2,$3,$4,$5)',
      [recipient, subject, emailType, 'failed', 'RESEND_API_KEY not set']
    ).catch(() => {});
    return false;
  }
  let resendId = null, errorMsg = null;
  try {
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: FROM, to: Array.isArray(to) ? to : [to], subject, html, text }),
    });
    const data = await r.json();
    if (!r.ok) {
      errorMsg = JSON.stringify(data);
      if (r.status === 403 && data.name === 'validation_error') {
        console.error(
          `[email] ⚠️  DOMAIN NOT VERIFIED in Resend — all emails are blocked.\n` +
          `  FROM: ${FROM}\n` +
          `  Fix: verify the domain at https://resend.com/domains, or set the\n` +
          `  FROM_EMAIL env var to "onboarding@resend.dev" as a temporary workaround.`
        );
      } else {
        console.error('[email] Resend error:', errorMsg);
      }
    } else {
      resendId = data.id || null;
      console.log(`[email] ✓ "${subject}" → ${recipient}`);
    }
  } catch (err) {
    errorMsg = err.message;
    console.error('[email] send failed:', err.message);
  }
  pool.query(
    'INSERT INTO email_logs (to_email, subject, type, status, error, resend_id) VALUES ($1,$2,$3,$4,$5,$6)',
    [recipient, subject, emailType, errorMsg ? 'failed' : 'sent', errorMsg || null, resendId]
  ).catch(() => {});
  /* Whether it actually went. Nearly every caller fires and forgets, and can
     go on doing so; the one that cannot is a code somebody is waiting on at a
     sign-in screen, which has to be able to say "that did not send". */
  return !errorMsg;
}

const _fmt  = v => `R${parseFloat(v || 0).toLocaleString('en-ZA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const _pct  = v => `${(parseFloat(v || 0) * 100).toFixed(2)}%`;
const _date = v => v ? new Date(v).toLocaleDateString('en-ZA', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Africa/Johannesburg' }) : '—';

/* ── A return that has not been worked out yet is not R0,00 ──────────
   REPORTED BY A CLIENT. The maturity reminders printed "Target Return
   R0,00" for every investment whose return had not been posted — and
   for most products it cannot be, because the figure is only calculated
   near maturity. A client reads R0,00 as "this has earned nothing",
   which is the opposite of "we do not know yet".

   The old `_fmt(expected_return || 0)` could not tell the two apart:
   the `|| 0` turned a NULL into a number before anything could ask.

   Zero counts as absent here on purpose. There is no product with a
   target return of exactly R0,00, so a zero in that column is a figure
   nobody has filled in. A real loss is negative and still prints. */
const PENDING_RETURN = 'Pending maturity';
const _hasReturn = v => {
  if (v === null || v === undefined || v === '') return false;
  const n = parseFloat(v);
  return Number.isFinite(n) && n !== 0;
};

/* ── The return row of a maturity reminder ───────────────────────────
   REPORTED BY A DIRECTOR, 28 December 2026, with the email in hand:
   "Target Return: Pending maturity", three days before maturity, on a
   product whose return had been posted.

   The row used to be worked out from the INVESTMENT's actual_return and
   expected_return alone. Returns are not posted there. They are posted on the
   product — investment_pools.actual_rate — and the investment's own
   actual_return is written only when it is paid out. So for the whole of
   the period these reminders cover, a posted return was invisible to them.

   `postedReturn` is that figure, worked out by the caller with the rule the
   payout itself uses (maturityCron's postedReturnFor), so what the email
   quotes is what the wallet will receive. Null when nothing is posted.

   Posted beats projected: once a real figure is in, that is the number
   the client is owed and the one they should be reading. An actual_return
   on the investment itself still counts as posted, loss included.

   AND IT IS CALLED WHAT IT IS. A posted return is not a target, and a
   target is not a return: the row is headed "Return" once a figure is
   posted and "Target Return" until then, as the portal does.

   The rate is the return over the principal, "for the period" — a pool's
   posted rate is for its own term, not a year, and saying nothing would
   leave a five-month 2% to be read as an annual one.

   `alreadyPaid` is what has reached the client before maturity — a solar
   pool pays each year's return on its anniversary, and the payout takes
   those off what it pays at the end. Where there is any, the email says
   how much has been paid and how much is still to come, so the whole-term
   figure is not read as a sum arriving on the day. */
function _returnRow({ amount, expectedReturn, actualReturn, postedReturn, alreadyPaid } = {}) {
  const principal = parseFloat(amount);
  const posted = _hasReturn(postedReturn) ? parseFloat(postedReturn)
               : _hasReturn(actualReturn) ? parseFloat(actualReturn) : null;
  if (posted !== null) {
    const paid = Math.max(0, parseFloat(alreadyPaid) || 0);
    return { posted: true, label: 'Return', value: _fmt(posted), amount: posted,
             rate: principal > 0 && posted > 0 ? `${((posted / principal) * 100).toFixed(2)}% for the period` : null,
             paid: paid > 0 ? _fmt(paid) : null,
             due:  paid > 0 ? _fmt(Math.max(0, Math.round((posted - paid) * 100) / 100)) : null };
  }
  if (_hasReturn(expectedReturn)) {
    return { posted: false, label: 'Target Return', value: _fmt(expectedReturn), amount: parseFloat(expectedReturn), rate: null, paid: null, due: null };
  }
  return { posted: false, label: 'Target Return', value: PENDING_RETURN, amount: null, rate: null, paid: null, due: null };
}
const _returnRowHtml = r =>
  `<div class="row"><span class="lbl">${r.label}</span><span class="val green">${r.value}</span></div>`
  + (r.rate ? `<div class="row"><span class="lbl">Return rate</span><span class="val">${r.rate}</span></div>` : '')
  + (r.paid ? `<div class="row"><span class="lbl">Already paid to you</span><span class="val">${r.paid}</span></div>`
            + `<div class="row"><span class="lbl">Return due at maturity</span><span class="val green">${r.due}</span></div>` : '');
/* The same, for the plain-text copy. */
const _returnText = r => `${r.label.toLowerCase()} ${r.value}${r.rate ? ` (${r.rate})` : ''}`
  + (r.paid ? `, of which ${r.paid} has already been paid to you and ${r.due} is due at maturity` : '');

/* ── 1. Welcome ───────────────────────────────────────────── */
function sendWelcome(investor) {
  const { email, first_name, id } = investor;
  setImmediate(() => push.sendPushToInvestor(id, {
    title: 'Welcome to SV Capital 🎉',
    body: 'Complete your FICA/KYC verification to unlock all investment products.',
    url: `${BASE_URL}/portal/`,
  }).catch(() => {}));
  return _send({
    to: email,
    subject: `Welcome to SV Capital, ${first_name}! 🎉`,
    html: _wrap(`
      <h2>Welcome, ${first_name}! 👋</h2>
      <p>Your SV Capital account is live. Here's what to do next:</p>
      <div class="box">
        <div class="row"><span class="lbl">Account Number</span><span class="val">${id}</span></div>
        <div class="row"><span class="lbl">Email</span><span class="val">${email}</span></div>
        <div class="row"><span class="lbl">Account Status</span><span class="val green">Active</span></div>
      </div>
      <p><strong>1. Complete FICA/KYC verification</strong> — upload your ID, proof of address and proof of bank details to verify your account.<br>
         <strong>2. Top up your wallet</strong> — via Paystack or bank transfer.<br>
         <strong>3. Start investing</strong> — browse our open pools and put your money to work.</p>
      <a href="${BASE_URL}/portal/" class="btn">Go to My Portal →</a>
    `),
    text: `Welcome to SV Capital, ${first_name}! Your account number is ${id}. Visit ${BASE_URL}/portal/ to get started.`,
  });
}

/* ── 2. Deposit confirmed ─────────────────────────────────── */
function sendDepositConfirmed(investor, amount, reference, gateway = 'EFT', subAccount = null) {
  const { email, first_name } = investor;
  const isSa = subAccount && subAccount.name;
  const destLabel = isSa ? `sub-account <strong>${subAccount.name}</strong>` : 'your wallet';
  const saRow = isSa
    ? `<div class="row"><span class="lbl">Sub-Account</span><span class="val">${subAccount.name}</span></div>
       ${subAccount.reference ? `<div class="row"><span class="lbl">Account Number</span><span class="val">${subAccount.reference}</span></div>` : ''}`
    : '';
  return _send({
    to: email,
    subject: `Deposit confirmed — ${_fmt(amount)} credited to ${isSa ? subAccount.name : 'your wallet'}`,
    html: _wrap(`
      <h2>Deposit Confirmed ✅</h2>
      <p>Hi ${first_name}, your deposit has been received and credited to ${destLabel}.</p>
      <span class="big">${_fmt(amount)}</span>
      <div class="box">
        <div class="row"><span class="lbl">Amount</span><span class="val green">${_fmt(amount)}</span></div>
        <div class="row"><span class="lbl">Payment Method</span><span class="val">${gateway}</span></div>
        ${saRow}
        <div class="row"><span class="lbl">Reference</span><span class="val">${reference}</span></div>
        <div class="row"><span class="lbl">Status</span><span class="val green">Credited</span></div>
      </div>
      <p>Your funds are ready to invest. Browse our open pools and start growing your wealth.</p>
      <a href="${BASE_URL}/portal/" class="btn">Invest Now →</a>
    `),
    text: `Hi ${first_name}, ${_fmt(amount)} has been credited to ${isSa ? subAccount.name + (subAccount.reference ? ' (' + subAccount.reference + ')' : '') : 'your SV Capital wallet'} (ref: ${reference}). Visit ${BASE_URL}/portal/ to invest.`,
  });
}

/* ── 2b. Deposit received, and being checked ──────────────────
   A deposit the AML rules flagged is NOT credited: it waits for a person to
   release it. Which means the client's money has left their card and
   appears nowhere — and the one thing worse than a delay is a silent one.
   So this says it arrived, that it is being checked, and roughly how long,
   without stating or implying anything about them.

   IT DOES NOT SAY WHY. The thresholds are a control, and a message that
   explains which one a payment crossed teaches somebody how to stay under
   it. "Larger payments are checked" is true, is the reason, and gives
   nothing away. */
function sendDepositUnderReview(investor, amount, reference) {
  const { email, first_name } = investor;
  return _send({
    to: email,
    subject: `We have your ${_fmt(amount)} payment — it is being checked`,
    html: _wrap(`
      <h2>Payment received</h2>
      <p>Hi ${first_name}, we have your payment of ${_fmt(amount)}. Larger payments
         are checked by our compliance team before the funds reach your wallet, so
         this one is with them now.</p>
      <span class="big">${_fmt(amount)}</span>
      <div class="box">
        <div class="row"><span class="lbl">Amount</span><span class="val">${_fmt(amount)}</span></div>
        <div class="row"><span class="lbl">Reference</span><span class="val">${reference}</span></div>
        <div class="row"><span class="lbl">Status</span><span class="val">Being checked</span></div>
      </div>
      <p>You will see it in your wallet as soon as the check is done — usually within
         one business day. It shows on your transactions as being checked until then.
         Nothing is needed from you; we will come back to you if anything is.</p>
      <a href="${BASE_URL}/portal/" class="btn">View My Portal →</a>
    `),
    text: `Hi ${first_name}, we have your payment of ${_fmt(amount)} (ref: ${reference}). `
        + 'Larger payments are checked by our compliance team before the funds reach your '
        + 'wallet — usually within one business day. Nothing is needed from you.',
  });
}

/* ── 2c. A held deposit, released ─────────────────────────────── */
function sendDepositReleased(investor, amount, reference) {
  const { email, first_name } = investor;
  return _send({
    to: email,
    subject: `Deposit cleared — ${_fmt(amount)} is in your wallet`,
    html: _wrap(`
      <h2>Deposit Cleared ✅</h2>
      <p>Hi ${first_name}, the check is done and your ${_fmt(amount)} is in your wallet.</p>
      <span class="big">${_fmt(amount)}</span>
      <div class="box">
        <div class="row"><span class="lbl">Amount</span><span class="val green">${_fmt(amount)}</span></div>
        <div class="row"><span class="lbl">Reference</span><span class="val">${reference}</span></div>
        <div class="row"><span class="lbl">Status</span><span class="val green">Credited</span></div>
      </div>
      <a href="${BASE_URL}/portal/" class="btn">Invest Now →</a>
    `),
    text: `Hi ${first_name}, the check is done and ${_fmt(amount)} (ref: ${reference}) is now in your SV Capital wallet.`,
  });
}

/* ── 3. Investment created ────────────────────────────────── */
function sendInvestmentCreated(investor, { poolName, amount, termMonths, endDate, startDate }) {
  const { email, first_name } = investor;
  return _send({
    to: email,
    subject: `Investment confirmed — ${_fmt(amount)} in ${poolName}`,
    html: _wrap(`
      <h2>Investment Confirmed 🎯</h2>
      <p>Hi ${first_name}, your investment has been placed.</p>
      <span class="big">${_fmt(amount)}</span>
      <div class="box">
        <div class="row"><span class="lbl">Pool</span><span class="val">${poolName}</span></div>
        <div class="row"><span class="lbl">Amount Invested</span><span class="val gold">${_fmt(amount)}</span></div>
        <div class="row"><span class="lbl">Term</span><span class="val">${termMonths} months</span></div>
        ${startDate ? `<div class="row"><span class="lbl">Investment Start Date</span><span class="val">${_date(startDate)}</span></div>` : ''}
        <div class="row"><span class="lbl">Maturity Date</span><span class="val">${_date(endDate)}</span></div>
      </div>
      <p>Track the performance of your investment in your portal at any time.</p>
      <a href="${BASE_URL}/portal/" class="btn">View My Investments →</a>
    `),
    text: `Hi ${first_name}, your investment of ${_fmt(amount)} in ${poolName} is confirmed.${startDate ? ' Starts: ' + _date(startDate) + '.' : ''} Maturity: ${_date(endDate)}.`,
  });
}

/* ── 4. Maturity alert (N days before end) ────────────────── */
function sendMaturityAlert(investor, { poolName, amount, expectedReturn, actualReturn, postedReturn, alreadyPaid, endDate, daysLeft }) {
  const { email, first_name, id } = investor;
  const ret = _returnRow({ amount, expectedReturn, actualReturn, postedReturn, alreadyPaid });
  if (id) setImmediate(() => push.sendPushToInvestor(id, {
    title: 'Investment Maturing Soon ⏰',
    body: `${poolName} matures in ${daysLeft} day${daysLeft === 1 ? '' : 's'}. Submit your maturity instruction now.`,
    url: `${BASE_URL}/portal/`,
  }).catch(() => {}));
  return _send({
    to: email,
    subject: `Action required: ${poolName} matures in ${daysLeft} days`,
    html: _wrap(`
      <h2>Investment Maturing Soon ⏰</h2>
      <p>Hi ${first_name}, your investment in <strong>${poolName}</strong> matures in
         <strong class="gold">${daysLeft} days</strong> on <strong>${_date(endDate)}</strong>.</p>
      <div class="box">
        <div class="row"><span class="lbl">Pool</span><span class="val">${poolName}</span></div>
        <div class="row"><span class="lbl">Principal</span><span class="val">${_fmt(amount)}</span></div>
        ${_returnRowHtml(ret)}
        <div class="row"><span class="lbl">Maturity Date</span><span class="val gold">${_date(endDate)}</span></div>
      </div>
      <p>Please log in and submit your <strong>maturity instruction</strong> (reinvest or pay out) before the maturity date to avoid delays.</p>
      <a href="${BASE_URL}/portal/" class="btn">Submit Instruction →</a>
    `),
    text: `Hi ${first_name}, your ${poolName} investment matures in ${daysLeft} days (${_date(endDate)}). Principal ${_fmt(amount)}; ${_returnText(ret)}. Log in to submit your maturity instruction: ${BASE_URL}/portal/`,
  });
}

/* ── 4b. 3-day maturity reminder ────────────────────────── */
function sendMaturity3DayAlert(investor, { poolName, amount, expectedReturn, actualReturn, postedReturn, alreadyPaid, endDate }) {
  const { email, first_name, id } = investor;
  const ret = _returnRow({ amount, expectedReturn, actualReturn, postedReturn, alreadyPaid });
  if (id) setImmediate(() => push.sendPushToInvestor(id, {
    title: 'Investment Matures in 3 Days ⚠️',
    body: `${poolName} matures on ${_date(endDate)}. Submit your maturity instruction now to avoid delays.`,
    url: `${BASE_URL}/portal/`,
  }).catch(() => {}));
  return _send({
    to: email,
    subject: `Urgent: ${poolName} matures in 3 days — action required`,
    html: _wrap(`
      <h2>3-Day Maturity Reminder ⚠️</h2>
      <p>Hi ${first_name}, this is a final reminder that your investment in <strong>${poolName}</strong>
         matures in <strong class="gold">3 days</strong> on <strong>${_date(endDate)}</strong>.</p>
      <div class="box">
        <div class="row"><span class="lbl">Pool</span><span class="val">${poolName}</span></div>
        <div class="row"><span class="lbl">Principal</span><span class="val">${_fmt(amount)}</span></div>
        ${_returnRowHtml(ret)}
        <div class="row"><span class="lbl">Maturity Date</span><span class="val gold">${_date(endDate)}</span></div>
      </div>
      <p>If you haven't already, please log in and submit your <strong>maturity instruction</strong>
         (reinvest or pay out) before the maturity date to ensure your funds are processed without delay.</p>
      <a href="${BASE_URL}/portal/" class="btn">Submit Instruction Now →</a>
    `),
    text: `Hi ${first_name}, final reminder: your ${poolName} investment matures in 3 days on ${_date(endDate)}. Principal ${_fmt(amount)}; ${_returnText(ret)}. Log in to submit your maturity instruction: ${BASE_URL}/portal/`,
  });
}

/* ── 4c. Monthly maturity summary (1st of month) ─────────── */
function sendMonthlyMaturitySummary(investor, investments) {
  const { email, first_name, id } = investor;
  /* Each investment's return row, by the same rule as the single reminders:
     posted (on the investment or on its product) before projected. */
  const each = investments.map(inv => ({ inv, ret: _returnRow({ amount: inv.amount, expectedReturn: inv.expected_return,
    actualReturn: inv.actual_return, postedReturn: inv.posted_return, alreadyPaid: inv.already_paid }) }));
  const rows = each.map(({ inv, ret }) => `
    <div class="row">
      <span class="lbl">${inv.pool_name || inv.pool_id}</span>
      <span class="val gold">${_date(inv.end_date)}</span>
    </div>
    <div class="row">
      <span class="lbl" style="padding-left:16px;font-size:0.82em">Principal</span>
      <span class="val">${_fmt(inv.amount)}</span>
    </div>
    <div class="row" style="margin-bottom:10px">
      <span class="lbl" style="padding-left:16px;font-size:0.82em">${ret.label}</span>
      <span class="val green">${ret.value}${ret.rate ? ` <span style="font-weight:400;color:#888">(${ret.rate})</span>` : ''}</span>
    </div>${ret.paid ? `
    <div class="row" style="margin-top:-8px;margin-bottom:10px">
      <span class="lbl" style="padding-left:16px;font-size:0.82em">Already paid to you ${ret.paid}</span>
      <span class="val" style="font-size:0.82em">${ret.due} due at maturity</span>
    </div>` : ''}`).join('');

  const count = investments.length;
  const totalPrincipal = investments.reduce((s, i) => s + parseFloat(i.amount || 0), 0);
  /* THE TOTAL ONLY ADDS UP WHAT IS KNOWN. Summing the pending ones as
     zero produces a confident figure that is quietly too low — the same
     fault as the row above, wearing a total's authority. So the known
     ones are added, the pending ones are counted, and the line says
     which it is rather than implying the sum is complete. */
  const posted = each.filter(e => e.ret.amount !== null);
  const pendingCount = investments.length - posted.length;
  const totalReturn    = posted.reduce((s, e) => s + e.ret.amount, 0);
  /* A total of posted returns is a return; one that leans on a projection
     anywhere is still a target, and is called one. */
  const totalLabel = posted.length && posted.every(e => e.ret.posted) ? 'Total Return' : 'Total Target Return';

  if (id) setImmediate(() => push.sendPushToInvestor(id, {
    title: 'Monthly Investment Update 📋',
    body: `You have ${count} investment${count === 1 ? '' : 's'} maturing this month. Log in to review.`,
    url: `${BASE_URL}/portal/`,
  }).catch(() => {}));

  return _send({
    to: email,
    subject: `Your SV Capital monthly update — ${count} investment${count === 1 ? '' : 's'} maturing`,
    html: _wrap(`
      <h2>Monthly Investment Update 📋</h2>
      <p>Hi ${first_name}, here is a summary of your investments maturing over the next 30 days.</p>
      <div class="box">
        ${rows}
        <div class="row" style="border-top:1px solid rgba(0,0,0,0.1);margin-top:10px;padding-top:10px">
          <span class="lbl"><strong>Total Principal</strong></span>
          <span class="val"><strong>${_fmt(totalPrincipal)}</strong></span>
        </div>
        <div class="row">
          <span class="lbl"><strong>${totalLabel}</strong></span>
          <span class="val green"><strong>${posted.length ? _fmt(totalReturn) : PENDING_RETURN}</strong></span>
        </div>
      </div>
      ${pendingCount ? `<p style="font-size:0.86em;color:#666">${pendingCount === investments.length
          ? 'Returns are calculated and posted closer to maturity, so none of these show a figure yet.'
          : `${pendingCount} of these ${pendingCount === 1 ? 'is' : 'are'} still to be calculated, so the total above covers the rest.`}</p>` : ''}
      <p>Please ensure you have submitted a <strong>maturity instruction</strong> for each investment
         before its maturity date to avoid any delays in processing.</p>
      <a href="${BASE_URL}/portal/" class="btn">Review My Investments →</a>
    `),
    text: `Hi ${first_name}, you have ${count} investment${count === 1 ? '' : 's'} maturing in the next 30 days. Total principal: ${_fmt(totalPrincipal)}. Log in to review: ${BASE_URL}/portal/`,
  });
}

/* ── 5. Investment matured / paid out ────────────────────── */
function sendInvestmentMatured(investor, { poolName, amount, actualReturn }) {
  const { email, first_name } = investor;
  const total = parseFloat(amount || 0) + parseFloat(actualReturn || 0);
  return _send({
    to: email,
    subject: `Your ${poolName} investment has matured 🎉`,
    html: _wrap(`
      <h2>Investment Matured 🎉</h2>
      <p>Hi ${first_name}, your investment in <strong>${poolName}</strong> has successfully matured and been processed.</p>
      <div class="box">
        <div class="row"><span class="lbl">Pool</span><span class="val">${poolName}</span></div>
        <div class="row"><span class="lbl">Principal</span><span class="val">${_fmt(amount)}</span></div>
        <div class="row"><span class="lbl">Return Earned</span><span class="val green">${(parseFloat(actualReturn || 0) / parseFloat(amount || 1) * 100).toFixed(2)}%</span></div>
        <div class="row"><span class="lbl">Total Processed</span><span class="val gold">${_fmt(total)}</span></div>
      </div>
      <p>Funds have been processed as per your maturity instruction. Log in to view the full details.</p>
      <a href="${BASE_URL}/portal/" class="btn">View My Portfolio →</a>
    `),
    text: `Hi ${first_name}, your ${poolName} investment has matured. Return: ${(parseFloat(actualReturn || 0) / parseFloat(amount || 1) * 100).toFixed(2)}%. Total: ${_fmt(total)}. Visit ${BASE_URL}/portal/ to view details.`,
  });
}

/* ── 6. Support ticket response ──────────────────────────── */
function sendTicketResponse(investor, { subject: ticketSubject, adminResponse }) {
  const { email, first_name } = investor;
  return _send({
    to: email,
    subject: `Response to your query: "${ticketSubject}"`,
    html: _wrap(`
      <h2>Support Response 💬</h2>
      <p>Hi ${first_name}, the SV Capital support team has responded to your query.</p>
      <div class="box" style="border-left:4px solid #fec24f;padding-left:18px">
        <p style="margin:0;font-size:0.9rem;color:#333;line-height:1.7">${escHtml(adminResponse).replace(/\n/g, '<br>')}</p>
      </div>
      <p>If you have further questions, please log in and raise a follow-up ticket.</p>
      <a href="${BASE_URL}/portal/" class="btn">View My Tickets →</a>
    `),
    text: `Hi ${first_name}, the team has responded to "${ticketSubject}":\n\n${adminResponse}\n\nLog in at ${BASE_URL}/portal/`,
  });
}

/* ── 7a. Ticket assigned to admin user ──────────────────── */
function sendTicketAssigned(assignedUser, { ticketId, subject, investorName, category, priority }) {
  const { email, first_name } = assignedUser;
  const priorityColor = priority === 'urgent' ? '#ef4444' : priority === 'high' ? '#f97316' : '#6b7280';
  return _send({
    to: email,
    subject: `You've been assigned a support ticket: "${subject}"`,
    html: _wrap(`
      <h2>Support Ticket Assigned 🎫</h2>
      <p>Hi ${first_name}, a support ticket has been assigned to you.</p>
      <div class="box">
        <p style="margin:0 0 6px"><strong>Ticket:</strong> #${ticketId} — ${subject}</p>
        <p style="margin:0 0 6px"><strong>Investor:</strong> ${investorName}</p>
        ${category ? `<p style="margin:0 0 6px"><strong>Category:</strong> ${category.replace(/_/g, ' ')}</p>` : ''}
        <p style="margin:0"><strong>Priority:</strong> <span style="color:${priorityColor};font-weight:700">${priority}</span></p>
      </div>
      <p>Please log in to the admin dashboard to review and respond.</p>
      <a href="${BASE_URL}/admin/" class="btn">Open Admin Dashboard →</a>
    `),
    text: `Hi ${first_name}, ticket #${ticketId} "${subject}" from ${investorName} has been assigned to you. Log in at ${BASE_URL}/admin/`,
  });
}

/* ── 7. Password reset ───────────────────────────────────── */
function sendPasswordReset(email, firstName, resetLink) {
  return _send({
    to: email,
    subject: 'Reset your SV Capital password',
    html: _wrap(`
      <h2>Password Reset Request 🔐</h2>
      <p>Hi ${firstName || 'there'}, we received a request to reset your SV Capital password.</p>
      <p>Click the button below — this link expires in <strong>30 minutes</strong>.</p>
      <a href="${resetLink}" class="btn">Reset My Password →</a>
      <p style="margin-top:24px;font-size:0.82rem;color:#999">
        If you did not request this reset, you can safely ignore this email. Your password will not change.
      </p>
    `),
    text: `Hi ${firstName || 'there'}, reset your SV Capital password here (expires in 30 min): ${resetLink}`,
  });
}

/* ── Confirm your email address ───────────────────────────────
   Sent by the sign-up form, and again whenever the client asks. The link
   opens a page with one button; it is the button that confirms, so a mail
   scanner following the link confirms nothing. Says plainly what to do if
   the reader never opened an account, because that reader exists: it is
   whoever's address somebody else typed. */
function sendEmailConfirmation(email, { firstName, token }) {
  const link = `${BASE_URL}/confirm-email.html?token=${encodeURIComponent(token)}`;
  return _send({
    to: email,
    type: 'email_confirmation',
    subject: 'Confirm your email address for SV Capital',
    html: _wrap(`
      <h2>Confirm your email address</h2>
      <p>Hi ${escHtml(firstName || 'there')}, thank you for opening an SV Capital account.
         Please confirm that this address is yours.</p>
      <a href="${link}" class="btn">Confirm my email address →</a>
      <p style="margin-top:20px">The link opens a page with one button. It works for 3 days.</p>
      <p>You can use your account in the meantime. Withdrawals and gifts unlock once you have confirmed.</p>
      <p style="margin-top:24px;font-size:0.82rem;color:#999">
        If you did not open an SV Capital account, ignore this email and do not press the button.
        Somebody has typed your address by mistake, and without your confirmation nothing can be paid out of that account.
      </p>
    `),
    text: `Hi ${firstName || 'there'}, please confirm your email address for SV Capital: ${link} `
        + '(the link opens a page with one button, and works for 3 days). '
        + 'If you did not open an SV Capital account, ignore this email.',
  });
}

/* ── Staff setup code ─────────────────────────────────────────
   The six digits a new member of staff types to begin setting up their
   authenticator. The code is the whole message: no link, because the screen
   asking for it is already open in front of them, and a link in an email is
   the thing people are told not to click. Returns whether it was sent. */
function sendStaffSetupCode(email, firstName, code, minutes) {
  return _send({
    to: email,
    type: 'staff_setup_code',
    subject: 'Your SV Capital staff setup code',
    html: _wrap(`
      <h2>Your setup code</h2>
      <p>Hi ${firstName || 'there'}, use this code to set up your staff sign-in:</p>
      <p style="font-size:2rem;font-weight:800;letter-spacing:0.3em;margin:18px 0">${code}</p>
      <p>It expires in <strong>${minutes} minutes</strong> and works once.</p>
      <p style="margin-top:24px;font-size:0.82rem;color:#999">
        If you did not ask for this, nobody can use it without your work email —
        but please tell an administrator, because somebody tried to sign in as you.
      </p>
    `),
    text: `Hi ${firstName || 'there'}, your SV Capital staff setup code is ${code}. It expires in ${minutes} minutes and works once. If you did not ask for this, tell an administrator.`,
  });
}

/* ── 8. Account setup (migrated investors) ──────────────────── */
function sendAccountSetup(email, firstName, setupLink) {
  return _send({
    to: email,
    subject: 'Set up your SV Capital account',
    html: _wrap(`
      <h2>Welcome to SV Capital 👋</h2>
      <p>Hi ${firstName || 'there'}, your SV Capital account has been created and your investment history has been migrated to our new platform.</p>
      <p>Click the button below to set your password and access your portfolio. This link expires in <strong>7 days</strong>.</p>
      <a href="${setupLink}" class="btn">Set Up My Account →</a>
      <p style="margin-top:24px;font-size:0.82rem;color:#999">
        If you were not expecting this email, please contact us at support@svcapital.co.za.
      </p>
    `),
    text: `Hi ${firstName || 'there'}, set up your SV Capital account here (expires in 7 days): ${setupLink}`,
  });
}

/* ── 9. Withdrawal requested (investor notification) ────────── */
function sendWithdrawalRequested(investor, { amount, reference }) {
  const { email, first_name } = investor;
  return _send({
    to: email,
    subject: `Withdrawal request received — ${_fmt(amount)}`,
    html: _wrap(`
      <h2>Withdrawal Request Received 📤</h2>
      <p>Hi ${first_name}, we've received your withdrawal request and it is being processed by our team.</p>
      <span class="big">${_fmt(amount)}</span>
      <div class="box">
        <div class="row"><span class="lbl">Amount Requested</span><span class="val gold">${_fmt(amount)}</span></div>
        <div class="row"><span class="lbl">Reference</span><span class="val">${reference}</span></div>
        <div class="row"><span class="lbl">Status</span><span class="val" style="color:#fec24f">Pending Review</span></div>
      </div>
      <p>Funds will be transferred to your verified bank account on record once our team has processed the request. This typically takes 1–2 business days.</p>
      <a href="${BASE_URL}/portal/" class="btn">View Wallet →</a>
    `),
    text: `Hi ${first_name}, your withdrawal request of ${_fmt(amount)} (ref: ${reference}) has been received and is pending processing.`,
  });
}

/* ── 9. Withdrawal processed (payment sent) ─────────────────── */
function sendWithdrawalProcessed(investor, { amount, reference, bankName }) {
  const { email, first_name } = investor;
  return _send({
    to: email,
    subject: `Withdrawal processed — ${_fmt(amount)} sent to your bank`,
    html: _wrap(`
      <h2>Withdrawal Processed ✅</h2>
      <p>Hi ${first_name}, your withdrawal has been processed and the funds have been sent to your bank account.</p>
      <span class="big">${_fmt(amount)}</span>
      <div class="box">
        <div class="row"><span class="lbl">Amount Sent</span><span class="val green">${_fmt(amount)}</span></div>
        <div class="row"><span class="lbl">Bank</span><span class="val">${bankName || 'Registered bank account'}</span></div>
        <div class="row"><span class="lbl">Reference</span><span class="val">${reference}</span></div>
        <div class="row"><span class="lbl">Status</span><span class="val green">Completed</span></div>
      </div>
      <p>Funds typically appear in your bank account within 1 business day. Please contact support if you do not receive the funds within 2 business days.</p>
      <a href="${BASE_URL}/portal/" class="btn">View Portfolio →</a>
    `),
    text: `Hi ${first_name}, your withdrawal of ${_fmt(amount)} (ref: ${reference}) has been processed and sent to your bank.`,
  });
}

/* ── 10. Withdrawal rejected (funds returned to wallet) ─────── */
function sendWithdrawalRejected(investor, { amount, reference, reason }) {
  const { email, first_name } = investor;
  return _send({
    to: email,
    subject: `Withdrawal request declined — ${_fmt(amount)} returned to wallet`,
    html: _wrap(`
      <h2>Withdrawal Request Declined ⚠️</h2>
      <p>Hi ${first_name}, unfortunately your withdrawal request could not be processed at this time.</p>
      <div class="box">
        <div class="row"><span class="lbl">Amount</span><span class="val gold">${_fmt(amount)}</span></div>
        <div class="row"><span class="lbl">Reference</span><span class="val">${reference}</span></div>
        <div class="row"><span class="lbl">Status</span><span class="val" style="color:#ef4444">Declined</span></div>
        ${reason ? `<div class="row"><span class="lbl">Reason</span><span class="val">${reason}</span></div>` : ''}
      </div>
      <p><strong>${_fmt(amount)} has been returned to your SV Capital wallet.</strong></p>
      <p>If you believe this is an error or need further assistance, please contact our support team by raising a ticket.</p>
      <a href="${BASE_URL}/portal/" class="btn">Go to My Portal →</a>
    `),
    text: `Hi ${first_name}, your withdrawal of ${_fmt(amount)} (ref: ${reference}) was declined and the funds have been returned to your wallet.${reason ? ' Reason: ' + reason : ''} Contact support if you need help.`,
  });
}

/* ── 11. Bank account approved ───────────────────────────────── */
function sendBankAccountApproved(investor, { bankName, accountNumber }) {
  const { email, first_name, id } = investor;
  const masked = accountNumber ? '••••••' + String(accountNumber).slice(-4) : '—';
  if (id) setImmediate(() => push.sendPushToInvestor(id, {
    title: '✅ Bank Account Verified',
    body: `Your ${bankName || 'bank'} account has been approved. You can now withdraw funds.`,
    url: `${BASE_URL}/portal/`,
  }).catch(() => {}));
  return _send({
    to: email,
    subject: 'Your bank account has been verified ✅',
    html: _wrap(`
      <h2>Bank Account Verified ✅</h2>
      <p>Hi ${first_name}, great news! Your linked bank account has been verified and approved by our team.</p>
      <div class="box">
        <div class="row"><span class="lbl">Bank</span><span class="val">${bankName}</span></div>
        <div class="row"><span class="lbl">Account Number</span><span class="val">${masked}</span></div>
        <div class="row"><span class="lbl">Status</span><span class="val green">Approved</span></div>
      </div>
      <p>You can now request wallet withdrawals to this bank account at any time from your portal.</p>
      <a href="${BASE_URL}/portal/" class="btn">Withdraw Funds →</a>
    `),
    text: `Hi ${first_name}, your bank account (${bankName} — ${masked}) has been verified. You can now withdraw funds from your SV Capital wallet.`,
  });
}

/* ── 12. Monthly portfolio statement ─────────────────────── */
function sendMonthlyStatement(investor, { investments, recentTransactions }) {
  const { email, first_name, last_name, wallet_balance, total_invested, total_returns, id } = investor;
  if (!email) return Promise.resolve();

  const now = new Date();
  const monthName = now.toLocaleString('en-ZA', { month: 'long', year: 'numeric', timeZone: 'Africa/Johannesburg' });
  if (id) setImmediate(() => push.sendPushToInvestor(id, {
    title: '📊 Monthly Statement Ready',
    body: `Your ${monthName} portfolio statement has been sent to your email.`,
    url: `${BASE_URL}/portal/`,
  }).catch(() => {}));
  const rand = (n) => 'R' + Number(n || 0).toLocaleString('en-ZA', { minimumFractionDigits: 0, maximumFractionDigits: 0 });
  const pct = (r) => (Number(r || 0) * 100).toFixed(2) + '%';
  const fmtDate = (s) => s ? new Date(s).toLocaleDateString('en-ZA', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Africa/Johannesburg' }) : '—';
  const statusColor = (s) => ({ active: '#10b981', matured: '#eda5ff', pending: '#fec24f', cancelled: '#ef4444' }[s] || '#6b7280');

  const activeInvestments = investments.filter(i => i.status === 'active');
  const effectiveReturn = Number(total_invested) > 0 ? ((Number(total_returns) / Number(total_invested)) * 100).toFixed(2) + '%' : '—';

  const investmentRows = activeInvestments.length
    ? activeInvestments.map(i => `
      <tr>
        <td style="padding:8px 12px;border-bottom:1px solid #2a2a2a;color:#e5e7eb">${i.pool_name}</td>
        <td style="padding:8px 12px;border-bottom:1px solid #2a2a2a;color:#fec24f;font-weight:600">${rand(i.amount)}</td>
        <td style="padding:8px 12px;border-bottom:1px solid #2a2a2a;color:#10b981">${pct(i.pool_actual_rate || i.annual_rate)}</td>
        <td style="padding:8px 12px;border-bottom:1px solid #2a2a2a;color:#9ca3af">${fmtDate(i.end_date)}</td>
        <td style="padding:8px 12px;border-bottom:1px solid #2a2a2a"><span style="background:${statusColor(i.status)}22;color:${statusColor(i.status)};padding:2px 8px;border-radius:20px;font-size:12px;font-weight:600">${i.status}</span></td>
      </tr>`).join('')
    : '<tr><td colspan="5" style="padding:16px;text-align:center;color:#6b7280">No active investments</td></tr>';

  const txnRows = recentTransactions.length
    ? recentTransactions.slice(0, 5).map(t => `
      <tr>
        <td style="padding:8px 12px;border-bottom:1px solid #2a2a2a;color:#e5e7eb;text-transform:capitalize">${t.type}</td>
        <td style="padding:8px 12px;border-bottom:1px solid #2a2a2a;color:${Number(t.amount) >= 0 ? '#10b981' : '#ef4444'};font-weight:600">${Number(t.amount) >= 0 ? '+' : ''}${rand(t.amount)}</td>
        <td style="padding:8px 12px;border-bottom:1px solid #2a2a2a;color:#9ca3af">${fmtDate(t.created_at)}</td>
      </tr>`).join('')
    : '<tr><td colspan="3" style="padding:16px;text-align:center;color:#6b7280">No transactions in the past 30 days</td></tr>';

  const html = `<!DOCTYPE html><html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#0d0d0d;font-family:'Segoe UI',Helvetica,Arial,sans-serif">
<div style="max-width:600px;margin:0 auto;padding:40px 20px">
  <div style="text-align:center;margin-bottom:32px">
    <div style="margin-bottom:6px">
      <img src="${BASE_URL}/assets/sv-capital-logo-horizontal-white-text.png" alt="SV Capital" style="height:48px;width:auto;object-fit:contain;display:block;margin:0 auto">
    </div>
    <div style="font-size:13px;color:#6b7280;margin-top:4px">Monthly Statement — ${monthName}</div>
  </div>

  <div style="background:#161616;border:1px solid #262626;border-radius:16px;padding:28px;margin-bottom:20px">
    <div style="font-size:16px;font-weight:700;color:#f9fafb;margin-bottom:4px">Hi ${first_name || 'Investor'},</div>
    <div style="font-size:13px;color:#9ca3af">Here is your portfolio summary for ${monthName}.</div>
  </div>

  <div style="display:grid;gap:12px;margin-bottom:20px">
    <table width="100%" cellpadding="0" cellspacing="0"><tr>
      <td width="32%" style="background:#161616;border:1px solid #262626;border-radius:12px;padding:20px;text-align:center">
        <div style="font-size:11px;color:#6b7280;margin-bottom:6px;text-transform:uppercase;letter-spacing:0.5px">Total Invested</div>
        <div style="font-size:22px;font-weight:800;color:#fec24f">${rand(total_invested)}</div>
      </td>
      <td width="4%"></td>
      <td width="32%" style="background:#161616;border:1px solid #262626;border-radius:12px;padding:20px;text-align:center">
        <div style="font-size:11px;color:#6b7280;margin-bottom:6px;text-transform:uppercase;letter-spacing:0.5px">Total Returns</div>
        <div style="font-size:22px;font-weight:800;color:#10b981">${rand(total_returns)}</div>
      </td>
      <td width="4%"></td>
      <td width="32%" style="background:#161616;border:1px solid #262626;border-radius:12px;padding:20px;text-align:center">
        <div style="font-size:11px;color:#6b7280;margin-bottom:6px;text-transform:uppercase;letter-spacing:0.5px">Wallet Balance</div>
        <div style="font-size:22px;font-weight:800;color:#f9fafb">${rand(wallet_balance)}</div>
      </td>
    </tr></table>
  </div>

  <div style="background:#161616;border:1px solid #262626;border-radius:16px;margin-bottom:20px;overflow:hidden">
    <div style="padding:16px 20px;border-bottom:1px solid #262626">
      <span style="font-size:14px;font-weight:700;color:#f9fafb">Active Investments (${activeInvestments.length})</span>
    </div>
    <table width="100%" cellpadding="0" cellspacing="0">
      <thead><tr style="background:#1a1a1a">
        <th style="padding:8px 12px;text-align:left;font-size:11px;color:#6b7280;font-weight:600;text-transform:uppercase">Pool</th>
        <th style="padding:8px 12px;text-align:left;font-size:11px;color:#6b7280;font-weight:600;text-transform:uppercase">Amount</th>
        <th style="padding:8px 12px;text-align:left;font-size:11px;color:#6b7280;font-weight:600;text-transform:uppercase">Rate</th>
        <th style="padding:8px 12px;text-align:left;font-size:11px;color:#6b7280;font-weight:600;text-transform:uppercase">Matures</th>
        <th style="padding:8px 12px;text-align:left;font-size:11px;color:#6b7280;font-weight:600;text-transform:uppercase">Status</th>
      </tr></thead>
      <tbody>${investmentRows}</tbody>
    </table>
  </div>

  <div style="background:#161616;border:1px solid #262626;border-radius:16px;margin-bottom:24px;overflow:hidden">
    <div style="padding:16px 20px;border-bottom:1px solid #262626">
      <span style="font-size:14px;font-weight:700;color:#f9fafb">Recent Transactions (last 30 days)</span>
    </div>
    <table width="100%" cellpadding="0" cellspacing="0">
      <thead><tr style="background:#1a1a1a">
        <th style="padding:8px 12px;text-align:left;font-size:11px;color:#6b7280;font-weight:600;text-transform:uppercase">Type</th>
        <th style="padding:8px 12px;text-align:left;font-size:11px;color:#6b7280;font-weight:600;text-transform:uppercase">Amount</th>
        <th style="padding:8px 12px;text-align:left;font-size:11px;color:#6b7280;font-weight:600;text-transform:uppercase">Date</th>
      </tr></thead>
      <tbody>${txnRows}</tbody>
    </table>
  </div>

  <div style="text-align:center;margin-bottom:24px">
    <a href="${BASE_URL}/portal/" style="display:inline-block;background:linear-gradient(135deg,#fec24f,#fec24f);color:#000;font-weight:700;font-size:14px;padding:14px 32px;border-radius:10px;text-decoration:none">View Full Portfolio →</a>
  </div>

  <div style="text-align:center;font-size:11px;color:#4b5563;line-height:1.6">
    <p>SV Capital (Pty) Ltd · Registered Investment Manager · FSP #52449</p>
    <p>This statement is for information purposes only and does not constitute financial advice.</p>
    <p>Effective overall return: <strong style="color:#10b981">${effectiveReturn}</strong></p>
  </div>
</div></body></html>`;

  return _send({ to: email, subject: `Your SV Capital Statement — ${monthName}`, html });
}

/* ── 13. Director monthly report ────────────────────────── */
function sendDirectorReport(director, data) {
  const { email, first_name } = director;
  const { monthLabel, aum, aumChangePct, newInvestors, returnsTotal, depositsTotal,
          totalInvestors, reinvestedPct, pools, reportUrl } = data;
  const fmtR = v => `R${Number(v || 0).toLocaleString('en-ZA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const fmtN = v => Number(v || 0).toLocaleString('en-ZA');
  const fmtP = v => v == null ? '—' : `${v >= 0 ? '+' : ''}${Number(v).toFixed(1)}%`;
  const fmtD = d => d ? new Date(d).toLocaleDateString('en-ZA', { day:'numeric', month:'short', year:'numeric' }) : '—';

  const poolRows = (pools && pools.length)
    ? pools.map(p => `
      <tr>
        <td style="padding:8px 12px;border-bottom:1px solid #eee;font-size:0.86rem">${p.pool_name || '—'}</td>
        <td style="padding:8px 12px;border-bottom:1px solid #eee;font-size:0.86rem;text-transform:capitalize">${p.product_type || '—'}</td>
        <td style="padding:8px 12px;border-bottom:1px solid #eee;font-size:0.86rem;color:#fec24f;font-weight:600">${fmtR(p.invested)}</td>
        <td style="padding:8px 12px;border-bottom:1px solid #eee;font-size:0.86rem">${fmtD(p.maturity_date)}</td>
        <td style="padding:8px 12px;border-bottom:1px solid #eee;font-size:0.86rem;text-align:right">${fmtN(p.investors)}</td>
      </tr>`).join('')
    : '<tr><td colspan="5" style="padding:12px;text-align:center;color:#aaa;font-size:0.85rem">No active pool data</td></tr>';

  return _send({
    to: email,
    subject: `SV Capital — Monthly Director Report: ${monthLabel}`,
    html: _wrap(`
      <h2>Monthly Director Report 📊</h2>
      <p>Hi ${first_name || 'Director'}, here is the SV Capital platform summary for <strong>${monthLabel}</strong>.</p>

      <div class="box">
        <div class="row"><span class="lbl">Total AUM (Active Investments)</span><span class="val gold">${fmtR(aum)}</span></div>
        <div class="row"><span class="lbl">Month on Month</span><span class="val ${(aumChangePct || 0) < 0 ? '' : 'green'}">${fmtP(aumChangePct)}</span></div>
        <div class="row"><span class="lbl">Active Investors (money in a pool)</span><span class="val">${fmtN(totalInvestors)}</span></div>
        <div class="row"><span class="lbl">New Investors This Month</span><span class="val green">${fmtN(newInvestors)}</span></div>
        <div class="row"><span class="lbl">Investment Income Accrued</span><span class="val green">${fmtR(returnsTotal)}</span></div>
        <div class="row"><span class="lbl">New Capital Invested</span><span class="val">${fmtR(depositsTotal)}</span></div>
        <div class="row"><span class="lbl">Maturities Reinvested</span><span class="val">${reinvestedPct == null ? '—' : Number(reinvestedPct).toFixed(1) + '%'}</span></div>
      </div>

      <h2 style="margin-top:24px">Largest Pools</h2>
      <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin-top:10px;border-radius:10px;overflow:hidden;border:1px solid #eee">
        <thead>
          <tr style="background:#f7f9fc">
            <th style="padding:9px 12px;text-align:left;font-size:0.78rem;color:#888;font-weight:600;text-transform:uppercase">Pool</th>
            <th style="padding:9px 12px;text-align:left;font-size:0.78rem;color:#888;font-weight:600;text-transform:uppercase">Type</th>
            <th style="padding:9px 12px;text-align:left;font-size:0.78rem;color:#888;font-weight:600;text-transform:uppercase">Total Invested</th>
            <th style="padding:9px 12px;text-align:left;font-size:0.78rem;color:#888;font-weight:600;text-transform:uppercase">Matures</th>
            <th style="padding:9px 12px;text-align:right;font-size:0.78rem;color:#888;font-weight:600;text-transform:uppercase"># Investors</th>
          </tr>
        </thead>
        <tbody>${poolRows}</tbody>
      </table>

      <p style="margin-top:22px">The full report — the AUM bridge, the six-month trend, investor concentration, compliance, and the herd, solar and lending books behind the money — is in the Director Panel, and downloads as a PDF.</p>
      <a href="${reportUrl || BASE_URL + '/team/director.html'}" class="btn">Open the full report →</a>
    `),
    text: `Director Report — ${monthLabel}\n\nAUM: ${fmtR(aum)} (${fmtP(aumChangePct)} month on month)\nActive Investors: ${fmtN(totalInvestors)}\nNew Investors: ${fmtN(newInvestors)}\nIncome Accrued: ${fmtR(returnsTotal)}\nNew Capital: ${fmtR(depositsTotal)}\n\nFull report: ${reportUrl || BASE_URL + '/team/director.html'}`,
  });
}

/* ── 14. Waitlist notification ───────────────────────────── */
function sendWaitlistNotification(investor, { poolName }) {
  const { email, first_name, id } = investor;
  if (id) setImmediate(() => push.sendPushToInvestor(id, {
    title: `🎉 ${poolName} is Now Open!`,
    body: 'The investment pool you waitlisted for is now accepting investments. Secure your spot now.',
    url: `${BASE_URL}/portal/`,
  }).catch(() => {}));
  return _send({
    to: email,
    subject: `Good news — ${poolName} is open again!`,
    html: _wrap(`
      <h2>Investment Pool Now Open 🎉</h2>
      <p>Hi ${first_name || 'there'}, great news!</p>
      <p>The investment pool you joined the waitlist for — <strong>${poolName}</strong> — is now open for new investments.</p>
      <div class="box">
        <div class="row"><span class="lbl">Pool</span><span class="val">${poolName}</span></div>
        <div class="row"><span class="lbl">Status</span><span class="val green">Open for Investment</span></div>
      </div>
      <p>Log in now to secure your spot before it fills up again. Pools can close quickly once reopened!</p>
      <a href="${BASE_URL}/portal/" class="btn">Invest Now →</a>
    `),
    text: `Hi ${first_name || 'there'}, ${poolName} is now open for new investments. Log in to secure your spot: ${BASE_URL}/portal/`,
  });
}

/* ── 15. KYC / FICA approved ─────────────────────────────── */
function sendKycApproved(investor) {
  const { email, first_name } = investor;
  if (!email) return Promise.resolve();
  const today = new Date().toLocaleDateString('en-ZA', { day: '2-digit', month: 'long', year: 'numeric', timeZone: 'Africa/Johannesburg' });
  return _send({
    to: email,
    subject: 'Identity Verified — You\'re Ready to Invest ✅',
    html: _wrap(`
      <h2>FICA/KYC Verification Approved ✅</h2>
      <p>Hi ${first_name}, great news! Your identity documents have been reviewed and approved by our compliance team.</p>
      <div class="box">
        <div class="row"><span class="lbl">Status</span><span class="val green">Approved</span></div>
        <div class="row"><span class="lbl">Verified on</span><span class="val">${today}</span></div>
      </div>
      <p>Your account is now fully verified. You can invest in all available pools on the SV Capital platform.</p>
      <a href="${BASE_URL}/portal/" class="btn">Start Investing →</a>
    `),
    text: `Hi ${first_name}, your FICA/KYC documents have been approved. Your account is now fully verified — log in to start investing.`,
  });
}

/* ── 15b. Sub-account FICA approved ─────────────────────── */
function sendSubAccountFicaApproved(investor, { saName }) {
  const { email, first_name } = investor;
  if (!email) return Promise.resolve();
  const today = new Date().toLocaleDateString('en-ZA', { day: '2-digit', month: 'long', year: 'numeric', timeZone: 'Africa/Johannesburg' });
  return _send({
    to: email,
    subject: `Sub-Account Verified — ${saName || 'Your sub-account'} is ready to invest ✅`,
    html: _wrap(`
      <h2>Sub-Account FICA/KYC Approved ✅</h2>
      <p>Hi ${first_name}, great news! The identity and bank documents for your sub-account <strong>${saName || 'sub-account'}</strong> have been reviewed and approved by our compliance team.</p>
      <div class="box">
        <div class="row"><span class="lbl">Sub-Account</span><span class="val">${saName || '—'}</span></div>
        <div class="row"><span class="lbl">Status</span><span class="val green">Approved</span></div>
        <div class="row"><span class="lbl">Verified on</span><span class="val">${today}</span></div>
      </div>
      <p>This sub-account is now fully verified and can invest in all available pools on the SV Capital platform. You can also withdraw funds from the sub-account wallet.</p>
      <a href="${BASE_URL}/portal/" class="btn">View Sub-Account →</a>
    `),
    text: `Hi ${first_name}, the documents for your sub-account ${saName || ''} have been approved. It is now fully verified and ready to invest.`,
  });
}

/* ── 14. Login anomaly alert ─────────────────────────────── */
function sendLoginAlert(recipient, { ip, time }) {
  // recipient can be an investor row (email, first_name) or a user row (email, first_name)
  const email      = recipient.email;
  const firstName  = recipient.first_name || 'there';
  if (recipient.id) setImmediate(() => push.sendPushToInvestor(recipient.id, {
    title: '🔐 New Login Detected',
    body: `A login was detected from ${ip || 'an unknown location'}. Tap to review if this wasn't you.`,
    url: `${BASE_URL}/portal/`,
    tag: 'login-alert',
  }).catch(() => {}));
  const fmtTime    = time ? new Date(time).toLocaleString('en-ZA', {
    day: 'numeric', month: 'long', year: 'numeric',
    hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Johannesburg', timeZoneName: 'short',
  }) : 'Unknown time';
  return _send({
    to: email,
    subject: 'New login to your SV Capital account',
    html: _wrap(`
      <h2>New Login Detected 🔔</h2>
      <p>Hi ${firstName}, we detected a login to your SV Capital account from a new location.</p>
      <div class="box">
        <div class="row"><span class="lbl">IP Address</span><span class="val">${ip || 'Unknown'}</span></div>
        <div class="row"><span class="lbl">Time</span><span class="val">${fmtTime}</span></div>
      </div>
      <p>If this was you, no action is needed.</p>
      <p><strong>If this wasn't you</strong>, please contact us immediately at
         <a href="mailto:support@svcapital.co.za">support@svcapital.co.za</a>
         or change your password right away.</p>
      <a href="${BASE_URL}/portal/" class="btn">Change My Password →</a>
    `),
    text: `Hi ${firstName}, a login was detected from a new location (IP: ${ip || 'Unknown'}) at ${fmtTime}. If this wasn't you, contact us at support@svcapital.co.za or change your password immediately.`,
  });
}

/* ── 15. KYC / FICA rejected ─────────────────────────────── */
function sendKycRejected(investor, { reason, notes } = {}) {
  const { email, first_name } = investor;
  if (!email) return Promise.resolve();
  const detail = notes || reason || 'The documents provided did not meet our verification requirements.';
  return _send({
    to: email,
    subject: 'Action Required: FICA/KYC Documents Need Attention',
    html: _wrap(`
      <h2>FICA/KYC Verification Unsuccessful</h2>
      <p>Hi ${first_name}, unfortunately we could not verify your identity documents at this time.</p>
      <div class="box">
        <div class="row"><span class="lbl">Status</span><span class="val" style="color:#ef4444">Requires Re-submission</span></div>
        <div class="row"><span class="lbl">Reason</span><span class="val">${detail}</span></div>
      </div>
      <p>Please log in to your portal, update your documents, and resubmit. Our team will re-review within 1–2 business days.</p>
      <a href="${BASE_URL}/portal/" class="btn">Update Documents →</a>
    `),
    text: `Hi ${first_name}, your FICA/KYC verification was unsuccessful. Reason: ${detail}. Please update and resubmit your documents via the portal.`,
  });
}

/* ── 16. FICA re-verification reminder ───────────────────── */
function sendFicaResubmitReminder(investor) {
  if (investor.id) setImmediate(() => push.sendPushToInvestor(investor.id, {
    title: '📋 FICA/KYC Renewal Required',
    body: 'Your verification documents are approaching their 3-year renewal date. Please resubmit via My Profile.',
    url: `${BASE_URL}/portal/`,
  }).catch(() => {}));
  return _send({
    to: investor.email,
    subject: 'Action Required: Please resubmit your FICA/KYC documents',
    html: _wrap(`
      <h2>FICA/KYC Document Re-verification Required</h2>
      <p>Dear ${investor.first_name},</p>
      <p>Your FICA/KYC verification documents are approaching their 3-year validity period. To comply with South African regulatory requirements, we kindly request that you resubmit your identity documents.</p>
      <p>Please log in to your SV Capital investor portal and navigate to <strong>My Profile → FICA/KYC Documents</strong> to upload updated documents.</p>
      <a href="${BASE_URL}/portal/" class="btn">Resubmit Documents</a>
      <p>If you have any questions, please contact our support team.</p>
    `),
  });
}

/* ── Gift: received by existing investor ──────────────────── */
function sendGiftReceived(to, { senderName, amount, message, recipientName, investorId }) {
  const amt = parseFloat(amount).toLocaleString('en-ZA', { minimumFractionDigits: 2 });
  if (investorId) setImmediate(() => push.sendPushToInvestor(investorId, {
    title: `🎁 ${senderName} sent you a gift!`,
    body: `R${Math.round(amount)} has been added to your SV Capital wallet.`,
    url: `${BASE_URL}/portal/`,
  }).catch(() => {}));
  return _send({
    to,
    subject: `🎁 ${senderName} sent you a R${Math.round(amount)} investment gift`,
    text: `${senderName} sent you a R${amt} investment gift! ${message ? `"${message}" ` : ''}The funds are now in your SV Capital wallet.`,
    html: _wrap(`
      <h2>You've received an investment gift! 🎁</h2>
      <p>Hi ${recipientName},</p>
      <p><strong>${escHtml(senderName)}</strong> just sent you an investment gift on SV Capital.</p>
      ${message ? `<div class="box" style="border-left:4px solid #fec24f;background:#fffbf0"><p style="font-style:italic;color:#555;margin:0">&ldquo;${escHtml(message)}&rdquo;</p></div>` : ''}
      <span class="big">R${amt}</span>
      <p>This amount has been added directly to your wallet and is ready to invest right now.</p>
      <a href="${BASE_URL}/portal/" class="btn">Go to My Wallet →</a>
      <p style="font-size:0.8rem;color:#aaa;margin-top:24px">Gift sender: ${escHtml(senderName)} &nbsp;·&nbsp; SV Capital — Venture Beyond the Ordinary</p>
    `),
  });
}

/* ── Gift: invite to non-investor ─────────────────────────── */
function sendGiftInvite(to, { senderName, amount, message, recipientName, signupUrl }) {
  const amt = parseFloat(amount).toLocaleString('en-ZA', { minimumFractionDigits: 2 });
  return _send({
    to,
    subject: `🎁 You have a R${Math.round(amount)} investment gift waiting for you`,
    text: `${senderName} sent you a R${amt} investment gift on SV Capital! ${message ? `"${message}" ` : ''}Sign up to claim it: ${signupUrl}`,
    html: _wrap(`
      <h2>You have an investment gift waiting! 🎁</h2>
      <p>Hi${recipientName ? ` ${recipientName}` : ''},</p>
      <p><strong>${senderName}</strong> sent you an investment gift through SV Capital — South Africa's smart investment platform.</p>
      ${message ? `<div class="box" style="border-left:4px solid #fec24f;background:#fffbf0"><p style="font-style:italic;color:#555;margin:0">&ldquo;${message}&rdquo;</p></div>` : ''}
      <span class="big">R${amt}</span>
      <p>Create your free SV Capital account to claim this gift. It'll be waiting in your wallet — ready to start earning returns immediately.</p>
      <a href="${signupUrl}" class="btn" style="font-size:1rem">Claim Your Gift →</a>
      <div class="box">
        <div class="row"><span class="lbl">Gift Amount</span><span class="val gold">R${amt}</span></div>
        <div class="row"><span class="lbl">From</span><span class="val">${senderName}</span></div>
        <div class="row"><span class="lbl">Valid for</span><span class="val">30 days</span></div>
      </div>
      <p style="font-size:0.8rem;color:#aaa">SV Capital (Pty) Ltd is a licensed FSP (FSP #52449). This gift was sent by an existing SV Capital investor. To decline, simply ignore this email.</p>
    `),
  });
}

/* ── Leave request submitted → notify a director ──────────── */
function sendLeaveRequestSubmitted(director, { employeeName, leaveType, startDate, endDate, days, reason }) {
  const name = director.first_name || 'Director';
  const type = (leaveType || 'leave').replace(/_/g, ' ');
  return _send({
    to: director.email,
    subject: `Leave request from ${employeeName} — awaiting your review`,
    html: _wrap(`
      <h2>New Leave Request 🗓️</h2>
      <p>Hi ${name}, <strong>${employeeName}</strong> has submitted a leave request that needs your review.</p>
      <div class="box">
        <div class="row"><span class="lbl">Employee</span><span class="val">${employeeName}</span></div>
        <div class="row"><span class="lbl">Type</span><span class="val" style="text-transform:capitalize">${type}</span></div>
        <div class="row"><span class="lbl">From</span><span class="val">${_date(startDate)}</span></div>
        <div class="row"><span class="lbl">To</span><span class="val">${_date(endDate)}</span></div>
        <div class="row"><span class="lbl">Days</span><span class="val">${days || '—'}</span></div>
        ${reason ? `<div class="row"><span class="lbl">Reason</span><span class="val">${reason}</span></div>` : ''}
        <div class="row"><span class="lbl">Status</span><span class="val gold">Pending</span></div>
      </div>
      <p>Review and approve or decline this request in the Director Panel.</p>
      <a href="${BASE_URL}/team/director.html" class="btn">Review Leave Requests →</a>
    `),
    text: `${employeeName} submitted a ${type} leave request (${_date(startDate)} – ${_date(endDate)}, ${days} day(s)). Review it in the Director Panel: ${BASE_URL}/team/director.html`,
  });
}

/* ── Leave request outcome → notify the staff member ──────── */
function sendLeaveOutcome(employee, { status, leaveType, startDate, endDate, days, reviewedBy }) {
  const name = employee.first_name || 'there';
  const type = (leaveType || 'leave').replace(/_/g, ' ');
  const approved = status === 'approved';
  return _send({
    to: employee.email,
    subject: `Your leave request was ${approved ? 'approved' : 'declined'}`,
    html: _wrap(`
      <h2>Leave ${approved ? 'Approved ✅' : 'Declined'}</h2>
      <p>Hi ${name}, your ${type} leave request has been <strong>${approved ? 'approved' : 'declined'}</strong>${reviewedBy ? ` by ${reviewedBy}` : ''}.</p>
      <div class="box">
        <div class="row"><span class="lbl">Type</span><span class="val" style="text-transform:capitalize">${type}</span></div>
        <div class="row"><span class="lbl">From</span><span class="val">${_date(startDate)}</span></div>
        <div class="row"><span class="lbl">To</span><span class="val">${_date(endDate)}</span></div>
        <div class="row"><span class="lbl">Days</span><span class="val">${days || '—'}</span></div>
        <div class="row"><span class="lbl">Outcome</span><span class="val ${approved ? 'green' : ''}">${approved ? 'Approved' : 'Declined'}</span></div>
      </div>
      <a href="${BASE_URL}/team/employee.html" class="btn">Open My Dashboard →</a>
    `),
    text: `Your ${type} leave request (${_date(startDate)} – ${_date(endDate)}) was ${approved ? 'approved' : 'declined'}${reviewedBy ? ` by ${reviewedBy}` : ''}.`,
  });
}

/* ── Admin alert: new KYC document submitted ─────────────── */
function sendKycDocumentReceived(admin, { investorName, docType, investorId }) {
  const { email, first_name } = admin;
  if (!email) return Promise.resolve();
  const typeLabels = {
    id_document: 'ID Document', proof_of_address: 'Proof of Address',
    proof_of_bank: 'Proof of Bank Account', selfie: 'Selfie / Liveness',
    tax_certificate: 'Tax Certificate', bank_statement: 'Bank Statement', other: 'Other Document',
    stokvel_constitution: 'Group constitution', stokvel_bank_proof: 'Group proof of bank account',
    stokvel_signatory_id: 'Group signatory\u2019s ID', stokvel_resolution: 'Group resolution or minutes',
  };
  const docLabel = typeLabels[docType] || docType || 'Document';
  return _send({
    to: email,
    subject: `New KYC document submitted — ${investorName}`,
    html: _wrap(`
      <h2>New KYC Document Received</h2>
      <p>Hi ${first_name || 'there'},</p>
      <p>An investor has submitted a new KYC document that requires your review.</p>
      <div class="box">
        <div class="row"><span class="lbl">Investor</span><span class="val">${escHtml(String(investorName || ''))}</span></div>
        <div class="row"><span class="lbl">Document Type</span><span class="val">${escHtml(docLabel)}</span></div>
        <div class="row"><span class="lbl">Investor ID</span><span class="val" style="font-family:monospace">${escHtml(String(investorId || ''))}</span></div>
      </div>
      <a href="${BASE_URL}/admin/?view=compliance" class="btn">Review in Admin →</a>
    `),
    text: `Hi ${first_name || 'there'},\n\n${investorName} has submitted a ${docLabel} for KYC review.\n\nReview: ${BASE_URL}/admin/?view=compliance`,
  });
}

/* ── Generic alert (used by cron jobs) ───────────────────── */
/* ── A message that already says hello ─────────────────────────────
   sendAlert greets the recipient itself, because it is the one thing here
   that knows their name. Callers do not always know that: the KYC rejection
   built in the admin console opened with "Dear Karel," and the client got

     Hi Karel,
     Dear Karel,

   It is not only that one caller. This endpoint also carries whatever an
   admin types into the free-text composer, and a person writing an email
   naturally starts it with a greeting. Fixing the two hardcoded messages
   would leave the human path broken, so the greeting is stripped here — the
   layer that knows one has already been written.

   Deliberately narrow, because eating a line of somebody's message is worse
   than the duplicate it was written to prevent. Three things have to be true
   at once, and each rules out a real sentence:

     it is the FIRST thing in the message — anchored, so "We said hello to the
       team," in a covering note is not a salutation;
     what follows the greeting word is at most 40 characters and contains no
       comma or colon — a name, not a clause;
     the line ENDS there. "Dear Karel, thank you for your patience" is a
       sentence and keeps its words.

   A length guard sat here as well, and was dead: the 40-character bound above
   already caps the whole match below it, so nothing could reach it. */
const GREETING_RE =
  /^[ \t]*(?:hi|hey|hello|dear|greetings|good\s+(?:morning|afternoon|evening|day))\b[^\n,:]{0,40}[,:][ \t]*(?:\r?\n)+/i;

function stripLeadingGreeting(text) {
  const s = String(text == null ? '' : text);
  const m = s.match(GREETING_RE);
  return m ? s.slice(m[0].length) : s;
}

/* Ops, not a client. No greeting, no portal button, no branding — this goes
   to whoever is on call and its whole job is to be read fast on a phone.
   It is deliberately the plainest message this file sends. */
function sendOpsAlert(to, { subject, body }) {
  if (!to) return Promise.resolve();
  const esc = String(body || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return _send({
    to,
    subject,
    type: 'ops_alert',
    html: `<pre style="font:13px/1.5 ui-monospace,Menlo,Consolas,monospace;white-space:pre-wrap">${esc}</pre>`,
    text: String(body || ''),
  });
}

/* To a client whose two-factor key was sent to an outside service before
   21 December 2026: please replace it. Sent once each by
   services/totpReplaceNotice, which is also where "who" is decided.

   NO LINK, and it says so. A message asking somebody to sign in and change
   a security setting is the shape of every phishing email there is; the
   only honest way to send one is to leave out the thing a forgery needs,
   and tell the client that is how to know ours. Resolves to whether it
   went, because the caller records that. */
const TOTP_REPLACE_SUBJECT = 'Please set up two-factor authentication again on your SV Capital account';
function sendTotpReplaceNotice(user) {
  if (!user || !user.email) return Promise.resolve(false);
  const name = escHtml(String(user.first_name || '').trim()) || 'client';
  const month = new Date().toLocaleDateString('en-ZA', { month: 'short', year: 'numeric', timeZone: 'Africa/Johannesburg' });
  const steps = [
    'Sign in to the SV Capital platform on the website, the way you normally do.',
    'You will see \u201CPlease set up two-factor again\u201D. Choose \u201CSet it up again\u201D. If you do not see it, go to Profile, then Security.',
    'Enter a code from your authenticator app, scan the new QR code (or copy the key), then enter a code from the new entry.',
    'Save the new backup codes you are given. Your old backup codes stop working.',
    `Delete the old SV Capital entry from your authenticator app. The new one has \u201C${month}\u201D in its name.`,
  ];
  return _send({
    to: user.email,
    subject: TOTP_REPLACE_SUBJECT,
    type: 'totp_replace_notice',
    html: _wrap(`
      <h2>Please set up two-factor authentication again</h2>
      <p>Dear ${name},</p>
      <p>You have two-factor authentication switched on for your SV Capital account. We are asking you to set it up again, and we want to explain why.</p>
      <p><strong>What happened.</strong> When you first turned two-factor on, the QR code you scanned was drawn for us by an outside service. That meant the key behind your six-digit codes was sent outside SV Capital. We found this on 21 December 2026 and stopped it the same day: the code is now drawn on your own device and goes nowhere.</p>
      <p><strong>What this means for you.</strong> Your account still needs your password as well as a code, and your codes still work as normal. But a key that has left our systems should be replaced, so we are asking you to do that.</p>
      <p><strong>What to do.</strong> It takes about a minute, and two-factor stays on throughout.</p>
      <div class="box">
        ${steps.map((t, i) => `<p style="margin:8px 0"><strong>${i + 1}.</strong> ${t}</p>`).join('')}
      </div>
      <p>When you finish, you will be signed out on any other device you were using.</p>
      <p><strong>Please note.</strong> We have deliberately not included a sign-in link in this email. We will never ask you for your password, your codes or your backup codes by email, phone or message. If anyone does, it is not us.</p>
      <p>If you have questions, or have lost the phone your authenticator is on, write to support@svcapital.co.za.</p>
      <p>We are sorry for the inconvenience.</p>
      <p>Kind regards,<br>The SV Capital Team</p>
    `, { plainFooter: true }),
    text: [
      `Dear ${String(user.first_name || '').trim() || 'client'},`,
      'You have two-factor authentication switched on for your SV Capital account. We are asking you to set it up again, and we want to explain why.',
      'WHAT HAPPENED. When you first turned two-factor on, the QR code you scanned was drawn for us by an outside service. That meant the key behind your six-digit codes was sent outside SV Capital. We found this on 21 December 2026 and stopped it the same day: the code is now drawn on your own device and goes nowhere.',
      'WHAT THIS MEANS FOR YOU. Your account still needs your password as well as a code, and your codes still work as normal. But a key that has left our systems should be replaced, so we are asking you to do that.',
      'WHAT TO DO. It takes about a minute, and two-factor stays on throughout.',
      steps.map((t, i) => `${i + 1}. ${t}`).join('\n'),
      'When you finish, you will be signed out on any other device you were using.',
      'PLEASE NOTE. We have deliberately not included a sign-in link in this email. We will never ask you for your password, your codes or your backup codes by email, phone or message. If anyone does, it is not us.',
      'If you have questions, or have lost the phone your authenticator is on, write to support@svcapital.co.za.',
      'We are sorry for the inconvenience.',
      'Kind regards,\nThe SV Capital Team\nSV Capital (Pty) Ltd, FSP 52449',
    ].join('\n\n'),
  });
}

/* An attempted hack, to the directors. Written and escaped by
   services/attackAlerts — the paths and account names in it are an
   attacker's own words — and wrapped here like every other message. */
function sendSecurityAlert(to, { subject, html, text }) {
  if (!to) return Promise.resolve(false);
  return _send({ to, subject, type: 'security_alert', html: _wrap(html), text });
}

function sendAlert(investor, { subject, message }) {
  const { email, first_name, id } = investor;
  if (!email) return Promise.resolve();
  message = stripLeadingGreeting(message);
  if (id) setImmediate(() => push.sendPushToInvestor(id, {
    title: subject,
    body: String(message || '').slice(0, 120),
    url: `${BASE_URL}/portal/`,
  }).catch(() => {}));
  return _send({
    to: email,
    subject,
    html: _wrap(`
      <h2>${subject}</h2>
      <p>Hi ${first_name || 'there'},</p>
      <p>${message.replace(/\n/g, '<br>')}</p>
      <a href="${BASE_URL}/portal/" class="btn">Go to Portal →</a>
    `),
    text: `Hi ${first_name || 'there'},\n\n${message}\n\nLog in: ${BASE_URL}/portal/`,
  });
}

/* ── 20. International waitlist confirmation ─────────────── */
function sendInternationalWaitlistConfirmation({ full_name, email, country }) {
  const first = (full_name || '').split(' ')[0] || 'there';
  return _send({
    to: email,
    subject: `You're on the SV Capital international waitlist`,
    type: 'waitlist',
    html: _wrap(`
      <h2>You're on the list! 🌍</h2>
      <p>Hi ${escHtml(first)},</p>
      <p>Thank you for your interest in SV Capital. We've added you to our international waitlist and will reach out as soon as the platform becomes available in <strong>${escHtml(country)}</strong>.</p>
      <div class="box">
        <div class="row"><span class="lbl">Name</span><span class="val">${escHtml(full_name)}</span></div>
        <div class="row"><span class="lbl">Country</span><span class="val">${escHtml(country)}</span></div>
        <div class="row"><span class="lbl">Status</span><span class="val gold">On Waitlist</span></div>
      </div>
      <p>In the meantime, feel free to browse our <a href="${BASE_URL}">investment products</a> and learn more about what we offer.</p>
      <p>We'll be in touch soon!</p>
    `),
    text: `Hi ${first},\n\nThanks for joining the SV Capital international waitlist. We'll notify you when the platform is available in ${country}.\n\nVisit us: ${BASE_URL}`,
  });
}

/* ── The waitlist is over: registration is open where they are ───
 *
 * The one message the international waitlist was collected for. It is not a
 * marketing send: these people asked to be told when they could open an
 * account, and this is that. It says the one thing they are waiting for in
 * the first line, and the two conditions that would waste their time — rands
 * only, and no US persons — before they start, rather than after four steps
 * of a form.
 */
function sendInternationalSignupOpen({ full_name, email, country }) {
  const first = (full_name || '').split(' ')[0] || 'there';
  const signup = `${BASE_URL}/signup`;
  return _send({
    to: email,
    subject: 'You can now open your SV Capital account',
    type: 'waitlist',
    html: _wrap(`
      <h2>International registration is open 🌍</h2>
      <p>Hi ${escHtml(first)},</p>
      <p>You asked us to let you know when you could invest with SV Capital from
         <strong>${escHtml(country || 'outside South Africa')}</strong>. You can now open an
         account yourself — there is no waiting list any more.</p>
      <p style="text-align:center;margin:26px 0">
        <a href="${signup}" class="btn">Open your account</a></p>
      <div class="box">
        <div class="row"><span class="lbl">What you will need</span><span class="val">Your passport, proof of address and proof of your source of funds</span></div>
        <div class="row"><span class="lbl">How long</span><span class="val">Documents are reviewed individually, usually 1–3 business days</span></div>
      </div>
      <p><strong>Two things worth knowing before you start.</strong> Investments are made in
         South African rands, and you convert on your side — we cannot accept other
         currencies. And we are not able to accept US citizens or US persons, including
         dual citizens, green-card holders and US residents.</p>
      <p>If you would rather not hear from us again, just reply and say so.</p>
    `),
    text: `Hi ${first},\n\nInternational registration is open — you can now open an SV Capital `
        + `account yourself: ${signup}\n\nYou will need your passport, proof of address and `
        + `proof of source of funds. Documents are reviewed individually, usually within 1-3 `
        + `business days.\n\nInvestments are made in South African rands, and we are not able `
        + `to accept US citizens or US persons.\n\nReply to this email if you would rather not `
        + `hear from us again.`,
  });
}

/* ── Maturity instruction confirmed (investor) ───────────────── */
function sendMaturityInstructionConfirmed(investor, { poolName, endDate, instruction, onBehalf = false }) {
  const { email, first_name } = investor;
  if (!email) return Promise.resolve();

  const LABELS = {
    payout_all:    'Pay out full balance (principal + returns)',
    payout_return: 'Pay out returns only — reinvest principal',
    payout_custom: 'Custom payout amount',
    reinvest:      'Reinvest in full (roll over)',
    switch_product:'Switch to a different product',
    custom_switch: 'Custom switch arrangement',
    switch_amount: 'Switch an amount, reinvest the rest',
  };
  const label = LABELS[instruction] || instruction;

  const submittedAt = new Date().toLocaleString('en-ZA', {
    day: 'numeric', month: 'long', year: 'numeric',
    hour: '2-digit', minute: '2-digit',
    timeZone: 'Africa/Johannesburg', timeZoneName: 'short',
  });

  const onBehalfNote = onBehalf
    ? `<p style="font-size:0.84rem;background:#fffbf0;border-left:3px solid #fec24f;padding:10px 14px;border-radius:0 8px 8px 0;margin:14px 0">
         This instruction was submitted by the SV Capital support team on your behalf.
       </p>`
    : '';

  return _send({
    to: email,
    subject: `Maturity instruction confirmed — ${poolName || 'your investment'}`,
    type: 'maturity_alert',
    html: _wrap(`
      <h2>Maturity Instruction Confirmed ✅</h2>
      <p>Hi ${escHtml(first_name)}, your maturity instruction for <strong>${escHtml(poolName || 'your investment')}</strong> has been received and recorded.</p>
      ${onBehalfNote}
      <div class="box">
        <div class="row"><span class="lbl">Pool</span><span class="val">${escHtml(poolName || '—')}</span></div>
        <div class="row"><span class="lbl">Instruction</span><span class="val gold">${escHtml(label)}</span></div>
        <div class="row"><span class="lbl">Maturity Date</span><span class="val">${_date(endDate)}</span></div>
        <div class="row"><span class="lbl">Confirmed At</span><span class="val">${submittedAt}</span></div>
      </div>
      <p>You may update this instruction at any time before <strong>17:00 (SA time) on ${_date(endDate)}</strong>.
         After this cutoff, please contact support to make any changes.</p>
      <a href="${BASE_URL}/portal/" class="btn">Manage My Investment →</a>
      <p style="font-size:0.82rem;color:#999;margin-top:18px">
        If you did not submit this instruction or believe this is an error, contact us immediately at
        <a href="mailto:support@svcapital.co.za" style="color:#fec24f">support@svcapital.co.za</a>.
      </p>
    `),
    text: `Hi ${first_name}, your maturity instruction for ${poolName || 'your investment'} has been confirmed.\n\nInstruction: ${label}\nMaturity Date: ${_date(endDate)}\nConfirmed At: ${submittedAt}\n\nYou can update this instruction before 17:00 (SA time) on ${_date(endDate)} via your portal: ${BASE_URL}/portal/\n\nIf you did not submit this, contact support@svcapital.co.za immediately.`,
  });
}

/* ── Withdrawal alert to admins ─────────────────────────────── */
function sendWithdrawalAlert(admin, { count, total, requests }) {
  const { email, first_name } = admin;
  const fmtR = v => `R${Number(v || 0).toLocaleString('en-ZA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const fmtDate = d => d ? new Date(d).toLocaleDateString('en-ZA', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Africa/Johannesburg' }) : '—';

  const rows = (requests || []).map(r => `
    <tr>
      <td style="padding:8px 12px;border-bottom:1px solid #eee;font-size:0.85rem">${escHtml((r.first_name || '') + ' ' + (r.last_name || '')).trim() || '—'}</td>
      <td style="padding:8px 12px;border-bottom:1px solid #eee;font-size:0.85rem;color:#fec24f;font-weight:600">${fmtR(r.amount)}</td>
      <td style="padding:8px 12px;border-bottom:1px solid #eee;font-size:0.85rem;color:#888">${fmtDate(r.created_at)}</td>
    </tr>`).join('');

  const moreNote = count > 20 ? `<p style="font-size:0.82rem;color:#888;margin-top:8px">Showing first 20 of ${count} requests.</p>` : '';

  return _send({
    to: email,
    subject: `Action required: ${count} pending withdrawal${count === 1 ? '' : 's'} — ${fmtR(total)}`,
    html: _wrap(`
      <h2>Pending Withdrawal Requests ⚠️</h2>
      <p>Hi ${first_name || 'there'}, there ${count === 1 ? 'is' : 'are'} <strong>${count} pending withdrawal request${count === 1 ? '' : 's'}</strong> awaiting approval in the admin console.</p>
      <div class="box">
        <div class="row"><span class="lbl">Pending Requests</span><span class="val" style="color:#f97316;font-weight:700">${count}</span></div>
        <div class="row"><span class="lbl">Total Amount</span><span class="val gold">${fmtR(total)}</span></div>
      </div>
      <table style="width:100%;border-collapse:collapse;margin:16px 0;background:#f7f9fc;border-radius:10px;overflow:hidden">
        <thead>
          <tr style="background:#f0f2f5">
            <th style="padding:10px 12px;text-align:left;font-size:0.8rem;color:#888;font-weight:600">Investor</th>
            <th style="padding:10px 12px;text-align:left;font-size:0.8rem;color:#888;font-weight:600">Amount</th>
            <th style="padding:10px 12px;text-align:left;font-size:0.8rem;color:#888;font-weight:600">Requested</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
      ${moreNote}
      <a href="${BASE_URL}/admin/#withdrawals" class="btn">Review Withdrawals →</a>
    `),
    text: `Hi ${first_name || 'there'}, there are ${count} pending withdrawal request(s) totalling ${fmtR(total)} awaiting approval. Log in to the admin console: ${BASE_URL}/admin/`,
  });
}

/* ── Solar distributions credited — to every admin user ───────────
   Sent after a run that paid yearly distributions into clients' wallets, so
   that nobody has to open each client's account to see whether the money
   arrived. Built by services/solarDistributionNotice, which decides whether
   there is anything to say; this only says it.

   It reports what did NOT happen as plainly as what did. A report that lists
   twelve credits and is silent about the three that failed reads as fifteen
   clients paid.

   Every name here is something a person typed into a form, so every one goes
   through escHtml. */
function sendSolarDistributionReport(admin, report) {
  const { email, first_name } = admin;
  const R = v => `R${Number(v || 0).toLocaleString('en-ZA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const pct = r => r == null ? '—' : `${(Number(r) * 100).toLocaleString('en-ZA', { maximumFractionDigits: 2 })}%`;
  const day = v => v ? new Date(v).toLocaleDateString('en-ZA', { day: '2-digit', month: 'short', year: 'numeric' }) : '—';
  const plural = (n, one, many) => `${n} ${n === 1 ? one : (many || one + 's')}`;

  const credited = report.credited || [], failed = report.failed || [], unpaid = report.unpaid || [];
  const problems = failed.length + unpaid.length;
  const SHOWN = 100;

  const th = (t, right) => `<th style="padding:9px 10px;text-align:${right ? 'right' : 'left'};font-size:0.74rem;color:#888;font-weight:600;white-space:nowrap">${t}</th>`;
  const td = (t, extra) => `<td style="padding:8px 10px;border-bottom:1px solid #eee;font-size:0.82rem;vertical-align:top;overflow-wrap:anywhere;${extra || ''}">${t}</td>`;
  const who = x => `<strong>${escHtml(x.clientName || '—')}</strong><br><span style="color:#888;font-size:0.76rem">${escHtml(x.investorId)}${
    x.subAccountName ? ' · ' + escHtml(x.subAccountName) : ''}</span>`;
  const what = x => `${escHtml(x.poolName || x.productType || 'Solar')}<br><span style="color:#888;font-size:0.76rem">Year ${Number(x.yearIndex)} · due ${day(x.dueOn)}</span>`;
  const table = (head, rows) => `
      <table style="width:100%;border-collapse:collapse;margin:10px 0 6px;background:#f7f9fc;border-radius:10px;overflow:hidden">
        <thead><tr style="background:#f0f2f5">${head}</tr></thead>
        <tbody>${rows}</tbody>
      </table>`;
  const more = (n, label) => n > SHOWN
    ? `<p style="font-size:0.8rem;color:#888">Showing the first ${SHOWN} of ${n} ${label}. The rest are in the admin console.</p>` : '';

  const creditedHtml = credited.length ? `
      <h3 style="font-size:0.95rem;color:#303030;margin:22px 0 4px">Credited to wallets</h3>
      ${/* Three columns, not four. The balance sits under the amount in one
            cell: as a fourth column it was the one that ran off the edge of
            a phone, and it is the figure this email exists to show. */
        table(th('Client') + th('Investment') + th('Credited', true),
        credited.slice(0, SHOWN).map(x => `<tr>
          ${td(who(x))}${td(what(x) + `<br><span style="color:#888;font-size:0.76rem">${pct(x.rate)} on ${R(x.capital)}</span>`)}
          ${td(`<strong style="color:#16a34a">${R(x.amount)}</strong><br><span style="color:#555;font-size:0.76rem">wallet now ${x.walletNow == null ? '—' : R(x.walletNow)}</span>`, 'text-align:right;white-space:nowrap')}
        </tr>`).join(''))}
      ${more(credited.length, 'credits')}` : '';

  const failedHtml = failed.length ? `
      <h3 style="font-size:0.95rem;color:#dc2626;margin:22px 0 4px">Not credited — the payment failed</h3>
      <p style="font-size:0.84rem">These were due and had a rate posted, and the credit did not go through. Nothing reached the wallet. The next daily run will try them again.</p>
      ${table(th('Client') + th('Investment') + th('What went wrong'),
        failed.slice(0, SHOWN).map(x => `<tr>
          ${td(who(x))}
          ${td(what(x) + `<br><span style="color:#888;font-size:0.76rem">should have paid ${x.wouldPay == null ? '—' : R(x.wouldPay)}</span>`)}
          ${td(escHtml(x.error || 'Unknown error'), 'color:#dc2626')}
        </tr>`).join(''))}
      ${more(failed.length, 'failures')}` : '';

  const unpaidHtml = unpaid.length ? `
      <h3 style="font-size:0.95rem;color:#b45309;margin:22px 0 4px">Fell due and not paid — no rate posted</h3>
      <p style="font-size:0.84rem">These anniversaries arrived and nothing was paid, because the year's rate has not been posted for the pool. They will be paid by the first daily run after a director posts it.</p>
      ${table(th('Client') + th('Investment') + th('Capital', true),
        unpaid.slice(0, SHOWN).map(x => `<tr>
          ${td(who(x))}${td(what(x))}
          ${td(R(x.capital), 'text-align:right;white-space:nowrap')}
        </tr>`).join(''))}
      ${more(unpaid.length, 'anniversaries')}` : '';

  const backlog = report.stillWaiting > unpaid.length
    ? `<p style="font-size:0.84rem;color:#b45309"><strong>${plural(report.stillWaiting, 'anniversary', 'anniversaries')} in all ${report.stillWaiting === 1 ? 'is' : 'are'} waiting on a posted rate</strong>, counting earlier ones. Admin console → Investment Pools → the solar pool → Returns.</p>` : '';

  const subject = credited.length && !problems
    ? `Solar distributions credited: ${plural(credited.length, 'wallet')}, ${R(report.total)}`
    : credited.length
      ? `Solar distributions: ${credited.length} credited, ${problems} NOT paid — please check`
      : `Solar distributions NOT paid: ${problems} due — please check`;

  const lead = credited.length
    ? `<strong>${plural(credited.length, 'yearly solar distribution')}</strong> ${credited.length === 1 ? 'has' : 'have'} been paid into ${credited.length === 1 ? "a client's wallet" : "clients' wallets"}, <strong>${R(report.total)}</strong> in all.`
    : `No solar distribution was credited in this run.`;

  const textLines = [
    `Hi ${first_name || 'there'},`, '',
    credited.length ? `${plural(credited.length, 'yearly solar distribution')} credited, ${R(report.total)} in all (${report.ranBy}).`
                    : `No solar distribution was credited in this run (${report.ranBy}).`,
    ...credited.slice(0, SHOWN).map(x => `  ${x.clientName} (${x.investorId}) — ${x.poolName || 'Solar'} year ${x.yearIndex}: ${R(x.amount)}, wallet now ${x.walletNow == null ? 'unknown' : R(x.walletNow)}`),
    ...(failed.length ? ['', `NOT credited — the payment failed (${failed.length}):`,
        ...failed.slice(0, SHOWN).map(x => `  ${x.clientName} (${x.investorId}) — ${x.poolName || 'Solar'} year ${x.yearIndex}: ${x.error || 'unknown error'}`)] : []),
    ...(unpaid.length ? ['', `Fell due and NOT paid — no rate posted (${unpaid.length}):`,
        ...unpaid.slice(0, SHOWN).map(x => `  ${x.clientName} (${x.investorId}) — ${x.poolName || 'Solar'} year ${x.yearIndex}, due ${day(x.dueOn)}`)] : []),
    '', `Admin console: ${BASE_URL}/admin/`,
  ];

  return _send({
    to: email,
    type: 'solar_distribution',
    subject,
    html: _wrap(`
      <h2>${credited.length && !problems ? 'Solar distributions credited' : 'Solar distributions'}</h2>
      <p>Hi ${escHtml(first_name || 'there')}, ${lead}</p>
      <div class="box">
        <div class="row"><span class="lbl">Wallets credited</span><span class="val" style="color:#16a34a">${credited.length}</span></div>
        <div class="row"><span class="lbl">Total credited</span><span class="val gold">${R(report.total)}</span></div>
        ${problems ? `<div class="row"><span class="lbl">Not paid</span><span class="val" style="color:#dc2626">${problems}</span></div>` : ''}
        <div class="row"><span class="lbl">Run</span><span class="val">${escHtml(report.ranBy)} · ${day(report.asOf)}</span></div>
      </div>
      ${creditedHtml}${failedHtml}${unpaidHtml}${backlog}
      <p style="font-size:0.82rem;color:#888;margin-top:18px">Each credit is a completed payout on the client's transaction list, reference ANN-&lt;investment&gt;-Y&lt;year&gt;. "Wallet now" is the balance of the wallet the money went to, when this was sent.</p>
      <a href="${BASE_URL}/admin/" class="btn">Open the admin console →</a>
    `),
    text: textLines.join('\n'),
  });
}

/* ── Change Request Daily Summary ────────────────────────── */
function sendChangeRequestSummary(to, { date, stats, requests }) {
  const statusColor = s => ({ pending:'#f59e0b', reviewing:'#eda5ff', approved:'#22c55e', rejected:'#ef4444', implemented:'#3b82f6' }[s] || '#888');
  const priorityBadge = p => ({ urgent:'🔴', high:'🟠', medium:'🟡', low:'🟢' }[p] || '⚪');
  const categoryLabel = c => ({ feature:'Feature', bug:'Bug', process:'Process', data:'Data', security:'Security', ui_ux:'UI/UX', other:'Other' }[c] || c);
  const statusLabel   = s => ({ pending:'Pending', reviewing:'Reviewing', approved:'Approved', rejected:'Rejected', implemented:'Implemented' }[s] || s);

  const rows = requests.map(r => `
    <tr>
      <td style="padding:9px 8px;border-bottom:1px solid #eee;font-size:0.78rem;color:#aaa;white-space:nowrap">${escHtml(r.id)}</td>
      <td style="padding:9px 8px;border-bottom:1px solid #eee;font-size:0.87rem;font-weight:600;color:#303030">${escHtml(r.title)}</td>
      <td style="padding:9px 8px;border-bottom:1px solid #eee;font-size:0.82rem;color:#555;white-space:nowrap">${priorityBadge(r.priority)} ${categoryLabel(r.category)}</td>
      <td style="padding:9px 8px;border-bottom:1px solid #eee">
        <span style="background:${statusColor(r.status)};color:#fff;font-size:0.74rem;font-weight:700;padding:3px 9px;border-radius:20px;white-space:nowrap">${statusLabel(r.status)}</span>
      </td>
      <td style="padding:9px 8px;border-bottom:1px solid #eee;font-size:0.82rem;color:#555;white-space:nowrap">${escHtml(r.submitted_by)}</td>
      <td style="padding:9px 8px;border-bottom:1px solid #eee;font-size:0.80rem;color:#999;white-space:nowrap">${_date(r.created_at)}</td>
    </tr>`).join('');

  const tableHtml = requests.length > 0 ? `
    <div style="overflow-x:auto;margin-top:20px">
      <table style="width:100%;border-collapse:collapse;min-width:520px">
        <thead>
          <tr style="background:#f7f9fc">
            <th style="padding:9px 8px;text-align:left;font-size:0.76rem;color:#888;font-weight:600;border-bottom:2px solid #eee;white-space:nowrap">ID</th>
            <th style="padding:9px 8px;text-align:left;font-size:0.76rem;color:#888;font-weight:600;border-bottom:2px solid #eee">Title</th>
            <th style="padding:9px 8px;text-align:left;font-size:0.76rem;color:#888;font-weight:600;border-bottom:2px solid #eee;white-space:nowrap">Category</th>
            <th style="padding:9px 8px;text-align:left;font-size:0.76rem;color:#888;font-weight:600;border-bottom:2px solid #eee">Status</th>
            <th style="padding:9px 8px;text-align:left;font-size:0.76rem;color:#888;font-weight:600;border-bottom:2px solid #eee;white-space:nowrap">Submitted By</th>
            <th style="padding:9px 8px;text-align:left;font-size:0.76rem;color:#888;font-weight:600;border-bottom:2px solid #eee;white-space:nowrap">Date</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>` : `<p style="text-align:center;color:#aaa;padding:24px 0;font-size:0.9rem">No change requests have been logged yet.</p>`;

  return _send({
    to,
    subject: `Change Requests Summary — ${date}`,
    type: 'general',
    html: _wrap(`
      <h2>📋 Daily Change Requests Summary</h2>
      <p style="color:#888;font-size:0.88rem;margin-bottom:18px">${date}</p>
      <div class="box">
        <div class="row"><span class="lbl">Total Submissions</span><span class="val">${stats.total}</span></div>
        <div class="row"><span class="lbl">Pending</span><span class="val" style="color:#f59e0b">${stats.pending}</span></div>
        <div class="row"><span class="lbl">In Review</span><span class="val" style="color:#eda5ff">${stats.reviewing}</span></div>
        <div class="row"><span class="lbl">Approved</span><span class="val" style="color:#22c55e">${stats.approved}</span></div>
        <div class="row"><span class="lbl">Implemented</span><span class="val" style="color:#3b82f6">${stats.implemented}</span></div>
        <div class="row"><span class="lbl">Rejected</span><span class="val" style="color:#ef4444">${stats.rejected}</span></div>
      </div>
      ${tableHtml}
      <a href="${BASE_URL}/team/change-requests.html" class="btn" style="margin-top:24px">View All Requests →</a>
    `),
    text: `Change Requests Summary — ${date}\n\nTotal: ${stats.total} | Pending: ${stats.pending} | Reviewing: ${stats.reviewing} | Approved: ${stats.approved} | Implemented: ${stats.implemented} | Rejected: ${stats.rejected}\n\nView all: ${BASE_URL}/team/change-requests.html`,
  });
}

/* An idle wallet — money already deposited, earning the wallet rate
   rather than a pool's. It used to say the balance "is not working",
   which stopped being true when wallets became interest bearing: the
   nudge is now about the DIFFERENCE between the two returns, not about
   money sitting dead.

   It does NOT mention notice. This goes to an individual about their own
   wallet, and the 48 hours applies to stokvels alone — a first draft said
   "available on 48 hours' notice" to three thousand people whose money is
   available the same day.

   Deliberately plain. This is unsolicited mail about somebody's own money, so
   it states the balance, what it could buy, and how to stop receiving it, and
   makes no claim about returns beyond naming the pool. Under FAIS none of
   these products may be described as guaranteed, safe or capital-protected,
   and an email that nudges toward an investment is the last place to get
   loose with that. */
/* One reminder that a stokvel contribution is outstanding. Deliberately
   plain: this lands in the inbox of somebody who is behind on money owed to
   people they know, and a cheerful marketing voice reads as a taunt. State
   the amount, the period, the stokvel and where to pay it. */
function sendStokvelArrears(investor, { stokvelName, periodLabel, owed, dueDate, kind, note }) {
  const { email, first_name } = investor;
  const fmtR = v => `R${Number(v || 0).toLocaleString('en-ZA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

  /* A fine is carried on the same table as a contribution, with a
     period_label of its own so the unique index never collides. That label
     is an identifier, not a month, and this message used to read it out to
     the member: "your FINE-SCF8A2C1 contribution". */
  const isFine = kind === 'fine';
  const subject = isFine
    ? `${stokvelName}: a fine of ${fmtR(owed)} is outstanding`
    : `${stokvelName}: your ${periodLabel} contribution`;

  return _send({
    to: email,
    type: 'stokvel_arrears',
    subject,
    html: _wrap(`
      <h2>${isFine ? 'A fine is outstanding' : 'A contribution is outstanding'}</h2>
      ${isFine
        ? `<p>Hi ${escHtml(first_name || 'there')}, a fine of <strong>${fmtR(owed)}</strong> recorded
             against you by <strong>${escHtml(stokvelName)}</strong> has not been paid.
             ${note ? `It was for: <strong>${escHtml(note)}</strong>.` : ''}</p>`
        : `<p>Hi ${escHtml(first_name || 'there')}, your <strong>${escHtml(periodLabel)}</strong> contribution to
             <strong>${escHtml(stokvelName)}</strong> of <strong>${fmtR(owed)}</strong> was due on
             ${escHtml(String(dueDate))}.</p>`}
      <div class="box">
        <p style="margin:0">You can pay it from your wallet in the app. The group&rsquo;s contribution
           list shows every member&rsquo;s position, including yours.</p>
      </div>
      <p>If you have already arranged this with your treasurer, you can ignore this message.</p>
    `),
  });
}

/* An invitation to join a stokvel.
   
   Deliberately has NO LINK in it. A link in an invitation is a capability
   that can be forwarded, and what is behind this one is a group's balances
   and roster, so the invitation is addressed instead: it is found by signing
   in as the person who holds the contact it was sent to. Which means the one
   job this email absolutely must do is say HOW to find it, and say it in a
   way that survives being read on a phone by somebody who has never heard
   of us. */
function sendStokvelInvite(to, { inviteeName, inviterName, stokvelName, expiresAt,
                                 alreadyAUser, terms, asSignatory, inviteId }) {
  const when = expiresAt ? new Date(expiresAt).toISOString().slice(0, 10) : null;
  /* The plain-text fallback used to say "sign in" to everybody, including the
     people who have no account — which is most of the recipients of this
     particular email and the whole point of sending it. The HTML branched
     correctly and this did not. */
  /* WHERE THEY LAND. A person with no account was sent to the portal's
     sign-in page and told to find a "Sub-accounts screen" — two things they
     did not have. They now go to sign-up, and everybody is pointed at what
     they will actually see: the invitation at the top of the dashboard, and
     under My groups. */
  const how = alreadyAUser
    ? 'Sign in with this email address. The invitation is at the top of your dashboard, and under My groups.'
    : 'Get the SV Capital app and sign up with this email address. As soon as you have, the invitation will be at the top of your dashboard.';
  /* A new person's link opens sign-up showing THIS invitation (the group,
     who sent it, the rules, which address to use). It is not a way in:
     accepting still needs them signed in as this address — see
     routes/invitePreview.js for why that makes it safe to send. */
  const webGo = `${BASE_URL}/signup.html${inviteId ? `?invite=${encodeURIComponent(inviteId)}` : ''}`;
  const go = alreadyAUser ? `${BASE_URL}/portal/?view=groups` : webGo;
  /* THE APP IS THE WAY IN FOR SOMEBODY WHO HAS NO ACCOUNT. A stokvel is run
     from a phone — contributions, approvals, the roster — and a member who
     signs up in a browser is a member who has to be asked to install the app
     later, at a point when nothing is prompting them to. So the stores are
     the call to action here and the browser is a quiet line underneath it.
     Not removed: somebody invited at a desk, or without a smartphone, still
     has to be able to join, and an invitation that strands them is worse
     than one that sends them to the wrong surface.
     Nothing is pushed at a member who ALREADY has an account — they are
     signing in, not signing up, and their link opens the app if they have
     it. Being told to download what you already have is how a banner stops
     being read. */
  const { IOS_URL, ANDROID_URL } = require('./appLinks');
  const storeBtn = (href, small, big) =>
    `<a href="${href}" style="display:inline-block;padding:12px 18px;margin:4px;border-radius:12px;` +
    `background:#303030;color:#ffffff;text-decoration:none;font-weight:700;font-size:15px;` +
    `line-height:1.2;min-width:150px;text-align:center">` +
    `<span style="display:block;font-weight:400;font-size:11px;opacity:0.85">${small}</span>${big}</a>`;
  return _send({
    to,
    type: 'stokvel_invite',
    subject: `${inviterName} invited you to join ${stokvelName}`,
    /* The plain-text copy gets the app link too, as ONE url. Two store
       addresses in a text part is most of the message, and /get-app sends
       each phone to its own store. */
    text: `${inviterName} has invited you to join ${stokvelName} on SV Capital. `
        + (terms ? `The group's rules: ${terms} ` : '')
        + `${how} `
        + (alreadyAUser ? go
           : `${require('./appLinks').getAppUrl(BASE_URL)} (or sign up in your browser: ${webGo})`),
    html: _wrap(`
      <h2>You have been invited to join ${escHtml(stokvelName)}</h2>
      <p>Hi${inviteeName ? ` ${escHtml(inviteeName)}` : ''}, <strong>${escHtml(inviterName)}</strong>
         has invited you to join <strong>${escHtml(stokvelName)}</strong> on SV Capital \u2014 where the
         group saves together, sees what everybody has paid, and needs several
         signatories to agree before any money leaves.</p>
      ${terms ? `<div class="box" style="border-left:3px solid #eda5ff">
        <p style="margin:0 0 6px"><strong>The group&rsquo;s rules, before you decide.</strong></p>
        <p style="margin:0">${escHtml(terms)}</p>
        ${asSignatory ? `<p style="margin:8px 0 0;font-size:0.88rem">Being a signatory means the
           group&rsquo;s money cannot move unless you and the other signatories approve it. You will
           be asked to confirm this yourself after you join &mdash; this invitation does not make
           you one.</p>` : ''}
      </div>` : ''}
      <div class="box">
        <p style="margin:0"><strong>How to accept.</strong>
          ${alreadyAUser
            ? 'Sign in to SV Capital with this email address. The invitation is at the top of your dashboard, and under My groups.'
            : 'Get the SV Capital app and sign up using THIS email address. You can upload your documents later. As soon as your account exists, the invitation is at the top of your dashboard.'}</p>
      </div>
      ${alreadyAUser
        ? `<p style="text-align:center"><a class="btn" href="${go}">Sign in to SV Capital</a></p>`
        : `<p style="text-align:center;margin-bottom:6px"><strong>Get the SV Capital app</strong></p>
           <p style="text-align:center;margin-top:0">
             ${storeBtn(IOS_URL, 'Download on the', 'App Store')}
             ${storeBtn(ANDROID_URL, 'Get it on', 'Google Play')}
           </p>
           <p style="text-align:center;font-size:0.82rem;color:#777;margin-top:2px">
             <a href="${webGo}" style="color:#777">or continue in your browser</a></p>`}
      <p style="font-size:0.84rem;color:#777">${alreadyAUser ? 'The button does not' : 'These links do not'}
         let anybody join on their own: only the person signed in with this email address can accept,
         so a forwarded copy shows the group&rsquo;s name and nothing of its money.
         ${when ? `The invitation is valid until ${escHtml(when)}.` : ''}</p>
      <p style="font-size:0.84rem;color:#777">If you already have an SV Capital account under a
         different email address, ask ${escHtml(inviterName)} to send the invitation to that one
         instead. Joining a savings group means the group can see your contributions and what you owe \u2014
         if you did not expect this, simply ignore it.</p>
    `),
  });
}

/* Every message the stokvel mandate sends, from one template.
   
   One template rather than five, on purpose. These five emails differ in two
   sentences and share the facts of the request — the stokvel, the
   destination, the amount, who asked. Five templates would be five places
   for the destination to go missing from, and the destination is the whole
   point of a mandate. The caller supplies the words; the shape is fixed.
   
   Plain throughout. This is somebody's savings club asking them to authorise
   money, and a marketing voice over that reads as a sales pitch about money
   that is not ours. */
function sendStokvelMandate(investor, { subject, heading, lead, rows, note, action }) {
  const { email, first_name } = investor;
  return _send({
    to: email,
    type: 'stokvel_mandate',
    subject,
    html: _wrap(`
      <h2>${escHtml(heading)}</h2>
      <p>Hi ${escHtml(first_name || 'there')}, ${lead}</p>
      ${rows && rows.length ? `<div class="box">
        ${rows.map(([k, v]) => `<div class="row"><span class="lbl">${escHtml(k)}</span><span class="val">${escHtml(v)}</span></div>`).join('')}
      </div>` : ''}
      ${action ? `<p>${escHtml(action)}</p>` : ''}
      <p style="text-align:center"><a class="btn" href="${BASE_URL}/portal/">Open the app</a></p>
      ${note ? `<p style="font-size:0.84rem;color:#777">${escHtml(note)}</p>` : ''}
    `),
  });
}

function sendIdleWalletNudge(investor, { balance, poolName, minNeeded, poolCount }) {
  const { email, first_name } = investor;
  const fmtR = v => `R${Number(v || 0).toLocaleString('en-ZA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

  return _send({
    to: email,
    type: 'idle_wallet',
    subject: `${fmtR(balance)} is sitting in your SV Capital wallet`,
    html: _wrap(`
      <h2>Your wallet balance is not invested</h2>
      <p>Hi ${escHtml(first_name || 'there')}, you have <strong>${fmtR(balance)}</strong> in your SV Capital
         wallet. It earns interest where it is and you can draw on it whenever you like &mdash;
         but it is not in a pool, so it is not earning a pool&rsquo;s return.</p>
      <div class="box">
        <p style="margin:0">That balance covers the minimum for
           <strong>${escHtml(poolName)}</strong>${poolCount > 1 ? ` and ${poolCount - 1} other open pool${poolCount > 2 ? 's' : ''}` : ''},
           which needs <strong>${fmtR(minNeeded)}</strong> including the 1% platform fee.</p>
      </div>
      <p>If you would rather it stayed in the wallet, or you are saving towards something larger,
         no action is needed &mdash; it stays exactly where it is.</p>
      <p style="margin-top:22px">
        <a class="btn" href="https://platform.svcapital.co.za/portal/">Open the marketplace</a>
      </p>
      <p style="font-size:0.8rem;color:#888;margin-top:26px">
        Every SV Capital investment carries risk and returns are not guaranteed. You can get back less
        than you invest. We send this at most once a month, and only when your balance covers an open
        pool. To stop it, reply to this email and we will switch it off for your account.
      </p>`),
    text:
      `Hi ${first_name || 'there'},\n\n` +
      `You have ${fmtR(balance)} in your SV Capital wallet. It earns interest where it is and ` +
      `you can draw on it whenever you like — but it is not in a pool, so it is not earning a ` +
      `pool's return.\n\n` +
      `That balance covers the minimum for ${poolName}, which needs ${fmtR(minNeeded)} including the ` +
      `1% platform fee.\n\n` +
      `If you would rather it stayed in the wallet, no action is needed.\n\n` +
      `https://platform.svcapital.co.za/portal/\n\n` +
      `Every SV Capital investment carries risk and returns are not guaranteed. You can get back less ` +
      `than you invest. We send this at most once a month. To stop it, reply to this email.`,
  });
}

/* The code that proves a group invitation reached this address. */
function sendStokvelInviteCode(to, { code, stokvelName, minutes }) {
  return _send({
    to,
    type: 'stokvel_invite_code',
    subject: `${code} is your code to join ${stokvelName}`,
    text: `${code} is your SV Capital code to join ${stokvelName}. It lasts ${minutes} minutes. `
        + 'Enter it where you tapped Accept. If you did not ask for it, ignore this email: '
        + 'nobody can join the group in your name without it.',
    html: _wrap(`
      <h2>Your code to join ${escHtml(stokvelName)}</h2>
      <p>Enter this where you tapped <strong>Accept</strong>:</p>
      <div class="box" style="text-align:center">
        <p style="margin:0;font-size:2rem;font-weight:800;letter-spacing:6px">${escHtml(String(code))}</p>
        <p style="margin:6px 0 0;font-size:0.85rem;color:#777">It lasts ${escHtml(String(minutes))} minutes.</p>
      </div>
      <p>We ask for it because the invitation was sent to this address, and joining a group
         that holds people&rsquo;s savings should take more than knowing it.</p>
      <p style="font-size:0.88rem;color:#777">If you did not ask for a code, you can ignore this email.
         Nobody can join the group in your name without it.</p>`),
  });
}

module.exports = {
  sendEmailConfirmation,
  sendStokvelInviteCode,
  sendStaffSetupCode,
  sendOpsAlert,
  sendSecurityAlert,
  sendTotpReplaceNotice, TOTP_REPLACE_SUBJECT,
  sendStokvelArrears,
  sendStokvelMandate,
  sendStokvelInvite,
  sendIdleWalletNudge,
  sendWelcome,
  sendLeaveRequestSubmitted,
  sendLeaveOutcome,
  sendDepositConfirmed,
  sendDepositUnderReview,
  sendDepositReleased,
  sendInvestmentCreated,
  sendMaturityAlert,
  sendMaturity3DayAlert,
  sendMonthlyMaturitySummary,
  sendInvestmentMatured,
  sendTicketResponse,
  sendTicketAssigned,
  stripLeadingGreeting,
  sendPasswordReset,
  sendAccountSetup,
  sendWithdrawalRequested,
  sendWithdrawalProcessed,
  sendWithdrawalRejected,
  sendBankAccountApproved,
  sendMonthlyStatement,
  sendDirectorReport,
  sendWaitlistNotification,
  sendKycApproved,
  sendSubAccountFicaApproved,
  sendKycRejected,
  sendLoginAlert,
  sendFicaResubmitReminder,
  sendGiftReceived,
  sendGiftInvite,
  sendKycDocumentReceived,
  sendAlert,
  sendInternationalWaitlistConfirmation,
  sendInternationalSignupOpen,
  sendWithdrawalAlert,
  sendMaturityInstructionConfirmed,
  sendChangeRequestSummary,
  sendSolarDistributionReport,
};
