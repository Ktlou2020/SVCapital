/* ═══════════════════════════════════════════════════════════
   Card payments, as Paystack has them, against wallet credits, as we do.

   WHY THIS EXISTS. Until 14 December 2026 a card top-up was credited with
   whatever the browser's note said rather than what Paystack took (see
   services/paystackCredit.js). That is closed. What nobody could say was
   whether it had ever been USED: the server's logs do not hold amounts, and
   a wallet credit of R49 999 against a payment of R1 looks, in the ledger
   alone, exactly like a client who topped up R49 999.

   Only Paystack knows what was paid. So this asks it — every successful
   charge in a period, in its own words — and sets each one beside the
   credit recorded under its reference. It reads; it changes nothing.

   NOT THE DAILY RECONCILIATION. services/paystackReconcile.js runs every
   night over the day before and raises an incident for a charge with no
   credit, or a credit with no charge. It matches REFERENCES. A credit of
   R49 999 under the reference of a R1 payment matches perfectly, so it
   would never have seen this; nor a payment credited to the wrong account.
   This compares the amounts and the accounts, over any period, on demand,
   and shows a person the result.

   WHAT IT LOOKS FOR, each named for what it would mean:

     credited_more_than_paid   the wallet got more than the card was charged.
                               The browser's note, believed.
     credited_to_another       Paystack's record names one account and the
                               credit went to a different one.
     reference_not_plain       a reference that is not a plain string —
                               {"R"} is how ["R"] was stored, which is how
                               one payment was credited more than once.
     same_payment_twice        two ledger references that are one payment
                               to Paystack.
     not_found_at_paystack     a "Paystack" credit Paystack has no successful
                               charge for.
     not_in_rand               credited from a charge in another currency.
     paid_not_credited         the other direction: a client was charged
                               and no wallet shows it. Not fraud — a debt.

   The first six are money that should not be in a wallet. An honest
   platform's report is: none of them, and credits a little UNDER what was
   paid, the difference being the gateway's fee.
   ═══════════════════════════════════════════════════════════ */
'use strict';

const { isReference, round2 } = require('./paystackCredit');

const PAGE_SIZE = 100;
const MAX_PAGES = 300;                 // 30 000 charges; more than that is reported as cut short
const MAX_DAYS  = 366;

const ymd = d => new Date(d).toISOString().slice(0, 10);

/* The period, as two Johannesburg days made into instants. */
function period({ from, to } = {}, now = new Date()) {
  const okDay = s => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
  const end   = okDay(to) ? String(to) : ymd(now);
  const start = okDay(from) ? String(from) : ymd(new Date(Date.parse(end + 'T00:00:00Z') - 89 * 86400000));
  const a = new Date(start + 'T00:00:00+02:00'), b = new Date(end + 'T23:59:59.999+02:00');
  if (!(a <= b)) return { error: 'The period ends before it starts.' };
  if ((b - a) / 86400000 > MAX_DAYS) return { error: `A period of at most ${MAX_DAYS} days, please — run it a year at a time.` };
  return { from: start, to: end, start: a, end: b };
}

/* What a stored reference is to Paystack. ["R"] reached the database as the
   text {"R"} or {R}; the payment it names is R. */
function plainReference(ref) {
  let r = String(ref == null ? '' : ref).trim();
  for (let i = 0; i < 4 && /^\{.*\}$/.test(r); i++) r = r.slice(1, -1).trim();
  return r.replace(/^"+|"+$/g, '');
}

/* Every successful charge in the period, from Paystack's own list. */
async function fetchCharges({ start, end, secretKey, fetchImpl }) {
  const f = fetchImpl || fetch;
  const charges = [];
  let page = 1, pages = 1, cutShort = false;
  while (page <= pages) {
    if (page > MAX_PAGES) { cutShort = true; break; }
    const url = 'https://api.paystack.co/transaction'
      + `?perPage=${PAGE_SIZE}&page=${page}&status=success`
      + `&from=${encodeURIComponent(start.toISOString())}&to=${encodeURIComponent(end.toISOString())}`;
    const res  = await f(url, { headers: { Authorization: `Bearer ${secretKey}` } });
    const body = await res.json().catch(() => null);
    if (!res.ok || !body || body.status !== true || !Array.isArray(body.data)) {
      const why = (body && body.message) || `HTTP ${res.status}`;
      throw Object.assign(new Error(`Paystack would not list the charges: ${why}`), { paystack: true });
    }
    for (const c of body.data) charges.push(c);
    const meta = body.meta || {};
    pages = Number(meta.pageCount) || (body.data.length === PAGE_SIZE ? page + 1 : page);
    page++;
  }
  return { charges, cutShort };
}

/* One named charge, for a credit whose payment fell outside the list. */
async function fetchOne({ reference, secretKey, fetchImpl }) {
  const f = fetchImpl || fetch;
  try {
    const res  = await f(`https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`,
                         { headers: { Authorization: `Bearer ${secretKey}` } });
    const body = await res.json().catch(() => null);
    if (body && body.status === true && body.data && body.data.status === 'success') return body.data;
  } catch (_) { /* treated as not found */ }
  return null;
}

/**
 * @returns {Promise<{period, totals, findings: object[], counts: object, cutShort: boolean}>}
 */
async function reconcile({ db, from, to, secretKey, fetchImpl, now, lookups = 200 } = {}) {
  const p = period({ from, to }, now);
  if (p.error) return { error: p.error };
  if (!secretKey) return { error: 'The Paystack secret key is not set on this server, so Paystack cannot be asked.' };

  /* Our side: every credit that says it came from a card. The gateway
     column where it was recorded, and the reference shapes this platform
     has ever used for card payments where it was not. */
  const { rows: ledger } = await db.query(
    `SELECT t.id, t.investor_id, t.sub_account_id, t.amount::float AS amount, t.status, t.reference,
            t.created_at, i.first_name, i.last_name, i.email
       FROM transactions t
       LEFT JOIN investors i ON i.id = t.investor_id
      WHERE t.type = 'deposit'
        AND ( t.gateway = 'paystack'
           OR t.description ILIKE '%paystack%'
           OR t.reference ~* '^[{"]*(SVC-PS-|ATU-|SAP-)' )
        AND t.created_at >= $1 AND t.created_at <= $2
      ORDER BY t.created_at, t.id`, [p.start, p.end]);
  /* Where one payment was credited twice, the credit under the plain
     reference is the payment's own and the other is the extra one —
     whichever happened to be written first. */
  ledger.sort((a, b) => (isReference(b.reference) ? 1 : 0) - (isReference(a.reference) ? 1 : 0));

  const { charges, cutShort } = await fetchCharges({ start: p.start, end: p.end, secretKey, fetchImpl });
  const byRef = new Map();
  for (const c of charges) if (c && typeof c.reference === 'string') byRef.set(c.reference.toLowerCase(), c);

  const findings = [];
  const who = r => ({
    investor_id: r.investor_id || null,
    investor: [r.first_name, r.last_name].filter(Boolean).join(' ') || null,
    email: r.email || null,
  });
  const add = (kind, r, extra) => findings.push(Object.assign({
    kind, reference: r ? r.reference : null, credited: r ? round2(r.amount) : null,
    credited_at: r ? r.created_at : null, ledger_status: r ? r.status : null,
  }, r ? who(r) : {}, extra || {}));

  const seenPayment = new Map();        // Paystack reference → first ledger row credited for it
  const matched = new Set();
  let looked = 0, notLooked = 0, creditedTotal = 0;

  for (const r of ledger) {
    /* A held deposit is recorded and not credited; a cancelled or rejected
       one was undone. Only money that reached a wallet is weighed. */
    const counts = String(r.status || '') === 'completed';
    if (counts) creditedTotal += Number(r.amount) || 0;

    const plain = plainReference(r.reference);
    if (!isReference(r.reference)) {
      add('reference_not_plain', r, { paystack_reference: plain || null,
        note: 'Stored as something other than a plain reference. One payment sent as a list was credited once for each way of writing it.' });
    }

    let c = byRef.get(plain.toLowerCase()) || null;
    if (!c && plain && looked < lookups) {
      looked++;
      c = await fetchOne({ reference: plain, secretKey, fetchImpl });
    } else if (!c && plain) notLooked++;

    if (!c) {
      if (counts) add('not_found_at_paystack', r, { paystack_reference: plain || null,
        note: 'Paystack has no successful charge under this reference.' });
      continue;
    }
    const key = String(c.reference).toLowerCase();
    matched.add(key);
    const paid = round2(Number(c.amount) / 100);
    const meta = (c.metadata && typeof c.metadata === 'object') ? c.metadata : {};
    const paystackSide = { paystack_reference: c.reference, paid, paid_at: c.paid_at || c.paidAt || null,
                           currency: c.currency || null, payer_email: (c.customer && c.customer.email) || null };

    if (!counts) continue;

    if (seenPayment.has(key)) {
      add('same_payment_twice', r, Object.assign({}, paystackSide, {
        first_reference: seenPayment.get(key).reference,
        note: `One payment of R${paid.toFixed(2)}, credited again under a second reference.` }));
    } else seenPayment.set(key, r);

    if (String(c.currency || 'ZAR').toUpperCase() !== 'ZAR') {
      add('not_in_rand', r, Object.assign({}, paystackSide, { note: `Charged in ${c.currency}, credited as rand.` }));
    }
    if (Number(r.amount) > paid + 0.005) {
      add('credited_more_than_paid', r, Object.assign({}, paystackSide, {
        excess: round2(Number(r.amount) - paid),
        note: `The card was charged R${paid.toFixed(2)} and the wallet was credited R${Number(r.amount).toFixed(2)}.` }));
    }
    const named = meta.investor_id == null || meta.investor_id === '' ? null : String(meta.investor_id);
    if (named && r.investor_id && named !== String(r.investor_id)) {
      add('credited_to_another', r, Object.assign({}, paystackSide, { paid_for: named,
        note: `Paystack's record says this payment was made for ${named}.` }));
    }
  }

  /* The other direction. Only charges that carry one of OUR accounts in
     their note: the Paystack account may take payments that were never
     meant for a wallet. */
  let paidTotal = 0;
  for (const c of charges) {
    const meta = (c.metadata && typeof c.metadata === 'object') ? c.metadata : {};
    if (!c || typeof c.reference !== 'string') continue;
    const ours = meta.investor_id != null && meta.investor_id !== '';
    if (ours || matched.has(c.reference.toLowerCase())) paidTotal += Number(c.amount) / 100 || 0;
    if (!ours || matched.has(c.reference.toLowerCase())) continue;
    const { rows } = await db.query(
      `SELECT 1 FROM transactions WHERE LOWER(reference) = LOWER($1) LIMIT 1`, [c.reference]);
    if (rows.length) continue;                 // recorded, outside the period or held
    findings.push({
      kind: 'paid_not_credited', reference: null, credited: null, credited_at: null, ledger_status: null,
      investor_id: String(meta.investor_id), investor: null, email: null,
      paystack_reference: c.reference, paid: round2(Number(c.amount) / 100),
      paid_at: c.paid_at || c.paidAt || null, currency: c.currency || null,
      payer_email: (c.customer && c.customer.email) || null,
      note: 'Paystack took this payment and no wallet credit is recorded for it.' });
  }

  const counts = {};
  for (const f of findings) counts[f.kind] = (counts[f.kind] || 0) + 1;
  const WRONG = ['credited_more_than_paid', 'credited_to_another', 'reference_not_plain',
                 'same_payment_twice', 'not_found_at_paystack', 'not_in_rand'];
  return {
    period: { from: p.from, to: p.to },
    totals: {
      credits: ledger.filter(r => String(r.status || '') === 'completed').length,
      charges: charges.length,
      credited: round2(creditedTotal),
      paid: round2(paidTotal),
      excess: round2(findings.filter(f => f.kind === 'credited_more_than_paid').reduce((s, f) => s + (f.excess || 0), 0)),
    },
    counts,
    wrong: WRONG.reduce((n, k) => n + (counts[k] || 0), 0),
    findings,
    cutShort,
    notLooked,
  };
}

const KIND_LABEL = {
  credited_more_than_paid: 'Credited more than was paid',
  credited_to_another:     'Credited to a different account',
  reference_not_plain:     'Reference is not a plain reference',
  same_payment_twice:      'One payment credited twice',
  not_found_at_paystack:   'No such charge at Paystack',
  not_in_rand:             'Charged in another currency',
  paid_not_credited:       'Paid, and not credited',
};

function toCSV(report) {
  const cell = v => {
    let s = v == null ? '' : String(v);
    /* A cell that begins with =, +, - or @ is a formula to a spreadsheet. */
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  const head = ['Finding', 'Client', 'Client ID', 'Email', 'Our reference', 'Credited (R)', 'Credited at',
                'Paystack reference', 'Paid (R)', 'Paid at', 'Payer email', 'What it means'];
  const rows = report.findings.map(f => [
    KIND_LABEL[f.kind] || f.kind, f.investor, f.investor_id, f.email, f.reference,
    f.credited == null ? '' : Number(f.credited).toFixed(2),
    f.credited_at ? new Date(f.credited_at).toISOString() : '',
    f.paystack_reference, f.paid == null ? '' : Number(f.paid).toFixed(2), f.paid_at || '', f.payer_email, f.note]);
  return [head, ...rows].map(r => r.map(cell).join(',')).join('\r\n');
}

module.exports = { reconcile, period, plainReference, toCSV, KIND_LABEL, MAX_DAYS };
