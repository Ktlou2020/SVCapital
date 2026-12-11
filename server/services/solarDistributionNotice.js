/* ═══════════════════════════════════════════════════════════
   Telling the admins that solar distributions have been credited.

   ASKED FOR:
     "Could you please set up notifications for when Solar Clients' wallets
      are credited with their yearly distributions? Currently, I have to
      manually check each client's account to ensure that the funds have been
      transferred."
     "notification should be sent via email to all the admin users on the
      platform"

   The distributions were paid in silence. services/anniversaryReturns credits
   a wallet and writes a payout row; the daily job logged a count to the
   server's console and an audit line; a director running a pool from the
   console saw a total on the screen. Nobody was told, so the only way to know
   a client had been paid was to open that client.

   WHAT IS SENT, AND WHEN.

   One email to every admin user after any run — the 06:10 daily job, or a
   director pressing Distribute — in which at least one of these is true:

     credited   a distribution reached a wallet
     failed     one was due, had a rate, and the payment threw
     unpaid     an anniversary fell due TODAY and was not paid because no rate
                has been posted for that year of the pool

   A run in which none of them happened sends nothing: most days no solar
   investment has an anniversary, and a daily "nothing to report" is how an
   alert becomes something people filter.

   THE LAST TWO ARE THE POINT AS MUCH AS THE FIRST. The question being
   answered by hand was "has the money been transferred?", and a notice that
   only ever arrives when it has leaves the other answer to be found the old
   way. `unpaid` is reported on the day the anniversary arrives and not again
   on every day after it — the email carries a running count of everything
   still waiting instead — so a rate nobody has posted produces one prompt per
   client anniversary rather than one a day.

   It never stops a payment. The money has been committed before this is
   called, and everything here is caught: an email provider being down must
   not turn a paid distribution into a failed request.
   ═══════════════════════════════════════════════════════════ */
'use strict';

const round2 = n => Math.round((Number(n) || 0) * 100) / 100;

/* A DATE column arrives from pg as a JS Date at local midnight, and a
   string from anywhere else. Either way, the calendar day it names. */
function ymd(v) {
  if (!v) return '';
  if (v instanceof Date) {
    const p = n => String(n).padStart(2, '0');
    return `${v.getFullYear()}-${p(v.getMonth() + 1)}-${p(v.getDate())}`;
  }
  return String(v).slice(0, 10);
}

/* The anniversaries that arrived on `asOf` and could not be paid for want of
   a rate. Those that arrived earlier were reported on their own day. */
function newlyUnpaid(items, asOf) {
  const today = new Date(asOf).toISOString().slice(0, 10);
  return (items || []).filter(x => x.state === 'awaiting-rate' && ymd(x.dueOn) === today);
}

/* Names and balances for everybody the report mentions, in two queries
   however long the list is. The balance is read AFTER the credits have
   committed, which is what makes it worth printing. */
async function describe(db, items) {
  const investorIds = [...new Set(items.map(x => x.investorId).filter(Boolean))];
  const subIds      = [...new Set(items.map(x => x.subAccountId).filter(Boolean))];
  const [inv, sub] = await Promise.all([
    investorIds.length
      ? db.query(`SELECT id, first_name, last_name, wallet_balance FROM investors WHERE id = ANY($1::text[])`, [investorIds])
      : { rows: [] },
    subIds.length
      ? db.query(`SELECT id, name, wallet_balance FROM sub_accounts WHERE id = ANY($1::text[])`, [subIds])
      : { rows: [] },
  ]);
  const investors = new Map(inv.rows.map(r => [r.id, r]));
  const subs      = new Map(sub.rows.map(r => [r.id, r]));
  return x => {
    const i = investors.get(x.investorId), s = x.subAccountId ? subs.get(x.subAccountId) : null;
    const name = i ? `${i.first_name || ''} ${i.last_name || ''}`.trim() : '';
    /* The wallet the money went to: a sub-account has its own. */
    const wallet = x.subAccountId ? (s ? Number(s.wallet_balance) : null) : (i ? Number(i.wallet_balance) : null);
    return {
      investorId: x.investorId, clientName: name || x.investorId,
      subAccountId: x.subAccountId || null, subAccountName: s ? s.name : null,
      investmentId: x.investmentId, poolName: x.poolName, productType: x.productType,
      yearIndex: x.yearIndex, dueOn: x.dueOn, capital: Number(x.amount), rate: x.rate,
      walletNow: wallet == null || Number.isNaN(wallet) ? null : round2(wallet),
    };
  };
}

/**
 * Build the report for one run. Returns null when there is nothing to say.
 *
 * @param db        a pg pool
 * @param run.credited  [{ item, amount, reference }]  distributions that reached a wallet
 * @param run.failed    [{ item, error }]               payments that threw
 * @param run.items     every item annual.due() returned for the run, for the waiting counts
 * @param run.asOf      the run's date
 * @param run.ranBy     who or what ran it, as it should read in the email
 * @param run.reportUnpaid  false for a run that only looked at one pool and so
 *                          cannot speak for what fell due elsewhere
 */
async function buildReport(db, { credited = [], failed = [], items = [], asOf = new Date(), ranBy = 'the daily run', reportUnpaid = true } = {}) {
  const unpaid = reportUnpaid ? newlyUnpaid(items, asOf) : [];
  if (!credited.length && !failed.length && !unpaid.length) return null;

  const tell = await describe(db, [...credited.map(c => c.item), ...failed.map(f => f.item), ...unpaid]);
  const byClient = (a, b) => String(a.clientName).localeCompare(String(b.clientName)) || a.yearIndex - b.yearIndex;
  return {
    asOf: new Date(asOf).toISOString().slice(0, 10),
    ranBy,
    total: round2(credited.reduce((s, c) => s + Number(c.amount || 0), 0)),
    credited: credited.map(c => ({ ...tell(c.item), amount: round2(c.amount), reference: c.reference })).sort(byClient),
    failed:   failed.map(f => ({ ...tell(f.item), wouldPay: f.item.wouldPay, error: f.error })).sort(byClient),
    unpaid:   unpaid.map(tell).sort(byClient),
    stillWaiting: items.filter(x => x.state === 'awaiting-rate').length,
  };
}

/**
 * Email the report to every admin user. Resolves, never rejects.
 * @returns {Promise<{sent:number, recipients:string[], source:string|null, reason?:string}>}
 */
async function notifyAdmins(db, run, deps = {}) {
  const email      = deps.email      || require('./email');
  const recipients = deps.recipients || require('./staffRecipients').adminRecipients;
  try {
    const report = await buildReport(db, run);
    if (!report) return { sent: 0, recipients: [], source: null, reason: 'nothing to report' };

    const { to, source } = await recipients();
    const results = await Promise.allSettled(
      to.map(admin => email.sendSolarDistributionReport(admin, report)));
    /* _send resolves false when the mail was suppressed or refused, and it
       has already written the reason to email_logs. */
    const delivered = to.filter((_, i) => results[i].status === 'fulfilled' && results[i].value !== false);
    results.forEach((r, i) => {
      if (r.status === 'rejected') console.error(`[solar-notice] email to ${to[i].email} failed:`, r.reason && r.reason.message);
    });
    console.log(`[solar-notice] ${report.credited.length} credited, ${report.failed.length} failed, ` +
                `${report.unpaid.length} unpaid — told ${delivered.length} of ${to.length} admin(s) (${source})`);
    return { sent: delivered.length, recipients: delivered.map(a => a.email), source, report };
  } catch (err) {
    console.error('[solar-notice] could not send the distribution report:', err.message);
    return { sent: 0, recipients: [], source: null, reason: err.message };
  }
}

module.exports = { notifyAdmins, buildReport, newlyUnpaid, ymd };
