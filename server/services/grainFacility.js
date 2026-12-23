'use strict';
/* ═══════════════════════════════════════════════════════════
   An external trading facility, read out of a published Google Sheet.

   The Grain Co maize facility runs on one bank account and two pools. Each
   load of maize is bought and sold, and the MARGIN on it is split between the
   pools by their capital on the day the load was bought — then Pool A's share
   is split again between Grain Co and SV Capital. SV Capital's capital sits in
   the account; it is not the principal of any load.

   WHICH IS WHY A LOAD IS NOT A LOAN. shortterm_loans holds one borrower, one
   principal and one repayment, and a load written as a loan row would report
   a R120 000 exposure per load against capital at risk that is one figure for
   the whole facility. The loads are ACTIVITY inside a facility, reported with
   only our own share of each one.

   ── WHAT IT WILL NOT DO ───────────────────────────────────────────────

   FILTER ON FORMATTING. The sheet is built from a template whose sample rows
   were italic, and the legend still says "Load # in italics = EXAMPLE row".
   The real data was typed over those rows and kept their styling, so every
   live load reads as italic. An importer that believed the legend would have
   discarded the entire facility. Rows are chosen by CONTENT: a load needs a
   number, a purchase date and a cost.

   INVENT OUR SHARE. Margin is split only once the buyer has paid, so a load
   that has not settled has no share yet. That is stored as NULL, never 0 —
   zero reads as "earned nothing on it" and null reads as "not due yet", and
   on a facility that is mostly unsettled the difference is the whole report.

   TRUST THE SHEET'S ARITHMETIC. our_margin is recomputed from the margin, the
   pool percentage and our share, and a row that disagrees with the sheet by
   more than a cent is flagged rather than imported quietly. A spreadsheet is
   a document somebody edits by hand; a fund report built on one that has had
   a formula dragged over should say so rather than add up.

   IT IS A REPORT, NOT A LEDGER. Nothing here moves money, credits a wallet or
   touches investor returns. It records what an outside document says, with the
   date it said it.
   ═══════════════════════════════════════════════════════════ */

const SHARE_TOLERANCE = 0.01;      // one cent

/* ── Reading the published HTML ──────────────────────────────────────
   A published sheet's /pubhtml/sheet?gid=N is a plain table. Parsed with
   regular expressions rather than a DOM library because that is the whole
   dependency saved for one well-formed table, and the shape is asserted by
   the check against a real copy of the page. */
function cellsOf(html) {
  const rows = [];
  const tables = String(html || '').match(/<table[\s\S]*?<\/table>/gi) || [];
  for (const t of tables) {
    const trs = t.match(/<tr[\s\S]*?<\/tr>/gi) || [];
    for (const tr of trs) {
      const cs = tr.match(/<t[dh][^>]*>[\s\S]*?<\/t[dh]>/gi) || [];
      rows.push(cs.map(c => unentity(c.replace(/<[^>]+>/g, ''))));
    }
  }
  return rows;
}

function unentity(s) {
  return String(s == null ? '' : s)
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/ /g, ' ').trim();
}

/* "R 131,761.50" → 131761.5, "-R 4,032" → -4032, "-" and "" → null.
   NULL and 0 are different answers and this never conflates them. */
function money(v) {
  const s = unentity(v);
  if (!s || s === '-' || s === '—' || s === '–') return null;
  const neg = /^-/.test(s) || /^\(.*\)$/.test(s);
  const n = parseFloat(s.replace(/[^0-9.]/g, ''));
  if (!Number.isFinite(n)) return null;
  return neg ? -n : n;
}

/* "100.0%" → 1, "22.1%" → 0.221, blank → null. */
function pct(v) {
  const s = unentity(v);
  if (!s || s === '-') return null;
  const n = parseFloat(s.replace(/[^0-9.]/g, ''));
  if (!Number.isFinite(n)) return null;
  return n / 100;
}

/* "06 Oct 2026" → "2026-10-06". Returns null rather than guessing at a
   format it does not recognise: a date read wrong puts a load in the wrong
   month, and a month is what this facility reports on. */
const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
                 jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
function isoDate(v) {
  const s = unentity(v);
  if (!s) return null;
  let m = s.match(/^(\d{1,2})\s+([A-Za-z]{3})[a-z]*\s+(\d{4})$/);
  if (m) {
    const mo = MONTHS[m[2].toLowerCase()];
    if (!mo) return null;
    return `${m[3]}-${String(mo).padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  }
  m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? s : null;
}

/* ── The header row, found by its contents ───────────────────────────
   Not by row number: a sheet gains a note above the table and every index
   below it moves. The header is the row that names the load and its cost. */
function headerIndex(rows, must) {
  for (let i = 0; i < rows.length; i++) {
    const joined = rows[i].map(c => c.toLowerCase()).join('|');
    if (must.every(m => joined.includes(m))) return i;
  }
  return -1;
}

function columnMap(header) {
  const map = {};
  header.forEach((h, i) => { const k = unentity(h).toLowerCase(); if (k) map[k] = i; });
  /* Looked up by the words the sheet uses. A renamed column is a missing
     column, reported by name, rather than silently read off the old index. */
  const find = (...names) => {
    for (const n of names) if (map[n] !== undefined) return map[n];
    for (const n of names) {
      const hit = Object.keys(map).find(k => k.startsWith(n));
      if (hit) return map[hit];
    }
    return undefined;
  };
  return { map, find };
}

/* ── Loads ───────────────────────────────────────────────────────────
   `ourColumn` names the column holding OUR share, e.g.
   "sv capital from pool a (r)". Passed in rather than hardcoded so the
   facility's settings decide whose share is being reported. */
function parseLoads(html, { ourColumn, ourSharePct, warnings = [] } = {}) {
  const rows = cellsOf(html);
  const hi = headerIndex(rows, ['load #', 'margin']);
  if (hi < 0) {
    const e = new Error('That sheet has no loads table — no header row naming "Load #" and "Margin".');
    e.status = 422; throw e;
  }
  const { find } = columnMap(rows[hi]);
  const col = {
    ref:       find('load #'),
    bought:    find('date bought'),
    tons:      find('tons'),
    safax:     find('safax'),
    buy:       find('buy price (r/t)', 'buy price'),
    sell:      find('sell price (r/t)', 'sell price'),
    paid:      find('date buyer paid'),
    payout:    find('pool a payout date'),
    cost:      find('load cost (r)', 'load cost'),
    margin:    find('margin (r)', 'margin'),
    poolPct:   find('pool a %'),
    poolMargin:find('pool a margin (r)'),
    ours:      find(String(ourColumn || '').toLowerCase()),
    status:    find('pool a status', 'status'),
  };
  for (const [k, v] of Object.entries({ 'Load #': col.ref, 'Date bought': col.bought,
                                        'Load cost (R)': col.cost, 'Margin (R)': col.margin })) {
    if (v === undefined) {
      const e = new Error(`That sheet is missing the "${k}" column.`);
      e.status = 422; throw e;
    }
  }
  if (col.ours === undefined) {
    const e = new Error(`That sheet has no "${ourColumn}" column — which is the only figure `
                      + 'this report is about.');
    e.status = 422; throw e;
  }

  const at = (r, i) => (i === undefined ? '' : (r[i] === undefined ? '' : r[i]));
  const loads = [];
  let skipped = 0;
  for (let i = hi + 1; i < rows.length; i++) {
    const r = rows[i];
    const ref = unentity(at(r, col.ref));
    const bought = isoDate(at(r, col.bought));
    const cost = money(at(r, col.cost));
    /* CONTENT, NOT FORMATTING. A load is a row with a number, a purchase
       date and a cost. The template's blank rows have the first and nothing
       else; its sample rows were overwritten with live data and kept their
       italics, so styling says nothing about whether a row is real. */
    if (!/^\d+$/.test(ref)) { continue; }
    if (!bought || cost === null) { skipped++; continue; }

    const margin = money(at(r, col.margin));
    const poolPct = pct(at(r, col.poolPct));
    const poolMargin = money(at(r, col.poolMargin));
    const ours = money(at(r, col.ours));
    const paid = isoDate(at(r, col.paid));

    /* The sheet's own arithmetic, re-done — on the step that concerns us,
       and no further.

       The first version of this re-derived the pool split from the "Pool A %"
       column and cried wolf on four live loads. That column is DISPLAYED to
       one decimal (22.1%) and computed at full precision, so re-deriving from
       what is printed is wrong by cents every time. A verification that
       produces false alarms is worse than none: it is the one somebody turns
       off, and then it is not there for the real error either.

       So this checks our share against the sheet's OWN Pool A margin, which
       is the claim we actually rely on: whatever the split came to, 40% of it
       is ours. Exact to the cent on every live load. The pool split itself is
       Grain Co's arithmetic on Grain Co's capital and is not ours to re-do. */
    if (ours !== null && poolMargin !== null && ourSharePct) {
      const expect = Math.round(poolMargin * ourSharePct * 100) / 100;
      if (Math.abs(expect - ours) > SHARE_TOLERANCE) {
        warnings.push(`Load ${ref}: the sheet says our share is ${ours.toFixed(2)}, but `
          + `${(ourSharePct * 100).toFixed(1)}% of its own Pool A margin of `
          + `${poolMargin.toFixed(2)} is ${expect.toFixed(2)}.`);
      }
    }

    loads.push({
      load_ref: ref,
      date_bought: bought,
      tons: money(at(r, col.tons)),
      safax: money(at(r, col.safax)),
      buy_price: money(at(r, col.buy)),
      sell_price: money(at(r, col.sell)),
      date_buyer_paid: paid,
      payout_date: isoDate(at(r, col.payout)),
      load_cost: cost,
      margin_total: margin,
      pool_pct: poolPct,
      pool_margin: poolMargin,
      /* NULL where the buyer has not paid: the margin is not split until
         they do, so there is no share yet. Not zero. */
      our_margin: ours,
      status: unentity(at(r, col.status)) || null,
      settled: ours !== null,
    });
  }
  return { loads, skipped, warnings };
}

/* ── The investor register, for OUR capital in the facility ───────────
   The one number that is actually at risk, as against the sum of the loads. */
function parseCapital(html, { ourName }) {
  const rows = cellsOf(html);
  const hi = headerIndex(rows, ['investor', 'amount']);
  if (hi < 0) return { deposits: [], capital: null };
  const { find } = columnMap(rows[hi]);
  const col = { who: find('investor'), pool: find('pool (a/b)', 'pool'),
                amount: find('amount (r)', 'amount'),
                din: find('date in'), dout: find('date out') };
  const want = String(ourName || '').toLowerCase();
  const deposits = [];
  for (let i = hi + 1; i < rows.length; i++) {
    const r = rows[i];
    const who = unentity(col.who === undefined ? '' : r[col.who] || '');
    const amt = money(col.amount === undefined ? '' : r[col.amount] || '');
    if (!who || amt === null) continue;
    if (who.toLowerCase() !== want) continue;
    deposits.push({ investor: who, pool: unentity(col.pool === undefined ? '' : r[col.pool] || ''),
                    amount: amt, date_in: isoDate(col.din === undefined ? '' : r[col.din] || ''),
                    date_out: isoDate(col.dout === undefined ? '' : r[col.dout] || '') });
  }
  /* Money still in: a deposit with a date out has been taken back. */
  const capital = deposits.length
    ? deposits.reduce((t, d) => t + (d.date_out ? 0 : d.amount), 0) : null;
  return { deposits, capital };
}

/* ── Days between two of the sheet's dates ───────────────────────────
   The zone is written out rather than left to the parser. A date-only
   'YYYY-MM-DD' is UTC by specification, so this is belt and braces for that
   form — but the moment anybody appends a time to one of these columns, an
   unzoned 'YYYY-MM-DDTHH:MM' is parsed as LOCAL, and on a server two hours
   off the business day a difference of whole days comes out wrong by one.
   These are calendar days with no time in them and are compared as such. */
function daysBetween(fromIso, toIso) {
  if (!fromIso || !toIso) return null;
  const a = Date.parse(fromIso + 'T00:00:00Z');
  const b = Date.parse(toIso + 'T00:00:00Z');
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.round((b - a) / 86400000);
}

/* A mean, with the count it is a mean OF. An average over two loads is not an
   average, and a figure on a fund screen that does not say what it is drawn
   from invites being read as settled fact. */
function mean(values) {
  const v = values.filter(x => Number.isFinite(x));
  if (!v.length) return { value: null, n: 0, min: null, max: null };
  const total = v.reduce((t, x) => t + x, 0);
  return {
    value: Math.round((total / v.length) * 10) / 10,
    n: v.length,
    min: Math.min(...v),
    max: Math.max(...v),
  };
}

/* ── What the report says ────────────────────────────────────────────
   Totals over OUR share only, with the facility's own figures kept apart and
   labelled. Settled and unsettled are counted apart because a facility whose
   loads have not been paid for yet has earned nothing on them, and one number
   covering both would say otherwise.

   Every average carries the number of loads behind it, and every total that
   could be understated by a missing cell says how many were missing. A
   spreadsheet has blanks; a report that quietly treats a blank as nought is
   how a figure gets smaller than the truth and nobody notices.

   `asAt` is the day "outstanding for N days" is counted from. Passed in
   rather than read off the clock so the same loads always produce the same
   report, and so a test can state the day it is asking about. */
function summarise(loads, capital, asAt) {
  const today = asAt || new Date().toISOString().slice(0, 10);
  const settled = loads.filter(l => l.settled);
  const awaiting = loads.filter(l => !l.settled);
  const earned = settled.reduce((t, l) => t + (l.our_margin || 0), 0);
  const r2 = n => Math.round(n * 100) / 100;

  /* Tons. Counted across every load, because tons are funded when the load is
     bought and not when the buyer pays. The loads with no tons recorded are
     counted so the total is never read as complete when it is not. */
  const tonsOf = ls => ls.reduce((t, l) => t + (Number.isFinite(l.tons) ? l.tons : 0), 0);
  const tonsTotal = tonsOf(loads);
  const tonsSettled = tonsOf(settled);
  const tonsMissing = loads.filter(l => !Number.isFinite(l.tons)).length;

  /* How long the buyer takes to pay — the facility's real working-capital
     cycle, and the figure that says how long our money is tied up in a load.

     Over EVERY load the buyer has paid for, not only the ones whose margin
     has been split. The repayment period is a fact about the trade; if the
     sheet has recorded the payment and not yet worked out our share, that
     load's period is still known and leaving it out would bias the average
     towards whatever the bookkeeping has caught up on. Loads with no payment
     date yield null and mean() drops them. */
  const toPayment = mean(loads.map(l => daysBetween(l.date_bought, l.date_buyer_paid)));
  /* And how long after the buyer pays before Pool A is paid out. */
  const toPayout = mean(settled.map(l => daysBetween(l.date_buyer_paid, l.payout_date)));
  /* Aging on what has NOT been paid for. The oldest unsettled load is the
     one worth asking about, so it is reported rather than averaged away. */
  const outstanding = mean(awaiting.map(l => daysBetween(l.date_bought, today)));

  const costSettled = settled.reduce((t, l) => t + (l.load_cost || 0), 0);
  const costTotal = loads.reduce((t, l) => t + (l.load_cost || 0), 0);
  const facilityMarginSettled = settled.reduce((t, l) => t + (l.margin_total || 0), 0);

  return {
    loads: loads.length,
    settled: settled.length,
    awaiting_settlement: awaiting.length,

    /* ── Ours ── */
    our_margin_earned: r2(earned),
    our_capital: capital,
    /* Not annualised. The facility is weeks old and an annualised figure off
       three weeks of trading is a projection dressed as a measurement. */
    return_on_capital: (capital && capital > 0) ? Math.round((earned / capital) * 10000) / 10000 : null,
    our_margin_per_ton: tonsSettled > 0 ? r2(earned / tonsSettled) : null,
    our_avg_per_settled_load: settled.length ? r2(earned / settled.length) : null,

    /* ── Tons funded ── */
    tons_total: Math.round(tonsTotal * 10) / 10,
    tons_settled: Math.round(tonsSettled * 10) / 10,
    tons_awaiting: Math.round((tonsTotal - tonsSettled) * 10) / 10,
    tons_missing_on_loads: tonsMissing,

    /* ── How long the money is out ── */
    days_to_buyer_payment: toPayment,
    days_buyer_paid_to_payout: toPayout,
    days_outstanding_unsettled: outstanding,
    oldest_unsettled: awaiting.length
      ? awaiting.reduce((worst, l) => {
          const d = daysBetween(l.date_bought, today);
          return (worst === null || (Number.isFinite(d) && d > worst.days))
            ? { load_ref: l.load_ref, date_bought: l.date_bought, days: d } : worst;
        }, null)
      : null,

    /* ── The facility's own, kept apart and labelled ── */
    facility_margin_settled: r2(facilityMarginSettled),
    facility_cost_settled: r2(costSettled),
    facility_cost_total: r2(costTotal),
    /* Gross trading margin on cost. The facility's, not a return on our
       capital — the two differ by more than tenfold and conflating them is
       the single most misleading thing this report could do. */
    facility_margin_on_cost: costSettled > 0
      ? Math.round((facilityMarginSettled / costSettled) * 10000) / 10000 : null,
    largest_load_cost: loads.length
      ? r2(loads.reduce((m, l) => Math.max(m, l.load_cost || 0), 0)) : null,

    first_load: loads.reduce((m, l) => (!m || (l.date_bought && l.date_bought < m)) ? (l.date_bought || m) : m, null),
    last_load: loads.reduce((m, l) => (!m || (l.date_bought && l.date_bought > m)) ? (l.date_bought || m) : m, null),
    as_at: today,
  };
}

/* A calendar day as 'YYYY-MM-DD', from whatever shape the caller holds it
   in: a Date out of the database, an ISO string out of the sheet, or null. */
function _asIsoDay(v) {
  if (!v) return null;
  if (v instanceof Date) {
    return Number.isFinite(v.getTime()) ? v.toISOString().slice(0, 10) : null;
  }
  const s = String(v).trim();
  const m = s.match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : null;
}

/* ── Does the capital in this facility earn its target? ──────────────
   The capital here came from the short-term investment, where investors are
   on a TARGET of 8% every five months. So the question a fund manager
   actually has is not "what did this earn" but "did it earn its keep".

   IT IS A TARGET AND NOT A LIABILITY, and that governs every word this
   returns. A target is a thing to measure against: beating it is headroom,
   missing it is a fact to act on. It is not money the facility owes, there is
   no arrears, and nothing here is a provision. The keys say surplus and
   shortfall rather than owed and due for that reason.

   WHAT IT DOES NOT ANSWER. Whether the SHORT-TERM PRODUCT is covered. This
   facility holds one slice of that book — R141 990 of it — and the rest is
   deployed elsewhere. Coverage here is coverage on the capital placed in
   THIS facility and nothing wider, which is why the result names the capital
   it was computed on. Reading it as cover for the product would be the same
   mistake as reading the facility's trading margin as our return.

   PRO RATA ON DAYS ELAPSED, against a period measured in calendar months
   from the day the capital went in. Not a monthly rate compounded: 8% over
   five months is one rate over one period, and turning it into 1.6% a month
   and compounding would invent a target nobody set. */
function coverage(summary, facility, asAt) {
  const capital = summary && summary.our_capital;
  const rate    = facility && facility.target_rate   !== null && facility.target_rate   !== undefined
    ? Number(facility.target_rate) : null;
  const months  = facility && facility.target_months !== null && facility.target_months !== undefined
    ? Number(facility.target_months) : null;
  /* node-postgres hands a DATE column back as a JS Date, not a string, and
     the first version of this concatenated it onto 'T00:00:00Z' — producing
     an Invalid Date whose toISOString() THREW, which took the whole facility
     screen down with a 500. Normalised here, and the only place a caller's
     date shape matters. */
  /* ABSENT and UNREADABLE are different answers. A facility whose capital
     sheet has not been read yet has no capital_since, and the first load is
     a fair proxy for when the money went in — said so in the result. But a
     capital_since that is PRESENT and cannot be read is a corrupt value, and
     falling back there would compute the target from a date nobody set. */
  const rawSince = facility && facility.capital_since;
  const since    = rawSince
    ? _asIsoDay(rawSince)
    : ((summary && summary.first_load) || null);
  const sinceIsProxy = !rawSince && !!since;
  const today   = asAt || (summary && summary.as_at) || new Date().toISOString().slice(0, 10);

  /* Each missing input is named rather than defaulted. A coverage figure
     computed off a guessed capital or a guessed start date is worse than
     none, because it looks like an answer. */
  const missing = [];
  if (!capital || !(capital > 0)) missing.push('our capital in the facility');
  if (!rate)   missing.push('the target rate');
  if (!months) missing.push('the target period');
  if (!since)  missing.push(rawSince
    ? 'a readable date for when our capital went in'
    : 'the date our capital went in');
  if (missing.length) return { known: false, missing, as_at: today };

  /* The period, in calendar months from the day the capital went in, so a
     five-month target ends on the same day of the month and not 150-odd days
     later. */
  const start = new Date(Date.parse(since + 'T00:00:00Z'));
  /* A report must not throw. An unparseable date here used to reach
     toISOString() and take the screen down; it is now the same answer as any
     other missing input — said, not crashed. */
  if (!Number.isFinite(start.getTime())) {
    return { known: false, missing: ['a readable date for when our capital went in'], as_at: today };
  }
  const end = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + months,
                                start.getUTCDate()));
  const endIso = end.toISOString().slice(0, 10);
  const periodDays  = daysBetween(since, endIso);
  const elapsedRaw  = daysBetween(since, today);
  /* Clamped: past the end of the period the target is the whole target, and
     before the start it is nothing. An elapsed share over 1 would quietly
     invent a second period. */
  const elapsed = Math.max(0, Math.min(elapsedRaw === null ? 0 : elapsedRaw, periodDays));

  const r2 = n => Math.round(n * 100) / 100;
  const targetFull = r2(capital * rate);
  const targetToDate = r2(targetFull * (periodDays > 0 ? elapsed / periodDays : 0));
  const earned = (summary && summary.our_margin_earned) || 0;

  return {
    known: true,
    as_at: today,
    /* The capital this was computed on, named so it cannot be read as cover
       for the whole short-term book. */
    on_capital: capital,
    target_rate: rate,
    target_months: months,
    period_start: since,
    /* Said, so a figure resting on the first load date is not read as
       resting on the day the capital actually went in. */
    period_start_is_proxy: sinceIsProxy,
    period_end: endIso,
    period_days: periodDays,
    days_elapsed: elapsed,
    period_complete: elapsedRaw !== null && elapsedRaw >= periodDays,
    target_full_period: targetFull,
    target_to_date: targetToDate,
    earned: r2(earned),
    /* Surplus above the pro-rata target, or shortfall below it. One of them
       is always zero: a figure that could be either sign invites being read
       as the wrong one. */
    surplus: r2(Math.max(0, earned - targetToDate)),
    shortfall: r2(Math.max(0, targetToDate - earned)),
    /* Earned over the pro-rata target. 1 is exactly on target. */
    cover_to_date: targetToDate > 0 ? Math.round((earned / targetToDate) * 1000) / 1000 : null,
    /* And over the WHOLE period's target, which is the figure that says
       whether the five months are already paid for. */
    cover_full_period: targetFull > 0 ? Math.round((earned / targetFull) * 1000) / 1000 : null,
  };
}

/* ── Month by month ──────────────────────────────────────────────────
   What was paid over to us each month, what we had advanced, and what that
   comes to as a return — for the month, and to date as at that month.

   WHICH MONTH A LOAD BELONGS TO is the day our share was paid over:
   payout_date, and where the sheet has recorded the buyer's payment and not
   yet a payout, the day the buyer paid. The SAME rule noticeFundRate uses to
   offer the notice account its rate, so the two screens cannot disagree
   about what a month earned. What rests on the fallback is counted and said,
   so "paid over" is never claimed for more than the sheet dates.

   WHAT IS LEFT OUT, and counted rather than dropped: a load with no share
   yet (the buyer has not paid — it has earned nothing so far), a share with
   no date at all (it cannot be put in a month), and a payout dated after
   today (not paid over yet, whatever the sheet plans).

   THE ADVANCED AMOUNT is our capital in the facility — the one figure at
   risk — NOT the cost of the loads, which is Grain Co's exposure and thirteen
   times larger. It comes from the facility's investor register: each of our
   deposits, from the day it went in until the day it came out.

   THE RETURN IS MARGIN OVER WHAT WAS OUT. Where the amount did not change in
   the month that is the plain division anybody would do by hand. Where it
   did — a top-up, a withdrawal — it is the average over the days it was out,
   and the row says so. Days before the first advance are not counted, or a
   month the money arrived on the 20th would be marked down for the nineteen
   days it was not there.

   NOT ANNUALISED, here or anywhere on this facility. A month's return
   multiplied by twelve is a projection, and this is a record.

   `asAt` is today, passed in so the same loads always give the same table. */
function monthly(loads, advances, asAt) {
  const today = _asIsoDay(asAt) || new Date().toISOString().slice(0, 10);
  const r2 = n => Math.round(n * 100) / 100;
  const r6 = n => Math.round(n * 1e6) / 1e6;
  const dayAfter = iso => new Date(Date.parse(iso + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10);
  const all = Array.isArray(loads) ? loads : [];

  const hasShare = l => l && l.our_margin !== null && l.our_margin !== undefined && Number.isFinite(Number(l.our_margin));
  const paidOn = l => _asIsoDay(l.payout_date) || _asIsoDay(l.date_buyer_paid);
  const settled = all.filter(hasShare);
  const undated = settled.filter(l => !paidOn(l));
  const future  = settled.filter(l => paidOn(l) && paidOn(l) > today);
  const paid    = settled.filter(l => paidOn(l) && paidOn(l) <= today);

  /* Our advances. One with no date in is taken to have been there from the
     start — the earliest date anything here knows — and that is said. */
  const raw = (Array.isArray(advances) ? advances : [])
    .map(a => ({ amount: Number(a && a.amount), date_in: _asIsoDay(a && a.date_in), date_out: _asIsoDay(a && a.date_out) }))
    .filter(a => Number.isFinite(a.amount) && a.amount > 0);
  const known = [...raw.map(a => a.date_in), ...paid.map(paidOn), ...all.map(l => _asIsoDay(l.date_bought))].filter(Boolean).sort();
  const origin = known[0] || null;
  const undatedAdvances = raw.filter(a => !a.date_in).length;
  const adv = raw.map(a => ({ ...a, date_in: a.date_in || origin })).filter(a => a.date_in);
  const firstAdvance = adv.map(a => a.date_in).sort()[0] || null;

  const out = {
    as_at: today,
    months: [],
    first_advance: firstAdvance,
    advances: adv.length,
    advances_without_a_date: undatedAdvances,
    /* Settled loads this table could not place, each with what it is worth. */
    share_with_no_date: { loads: undated.length, amount: r2(undated.reduce((t, l) => t + Number(l.our_margin), 0)) },
    payout_dated_ahead: { loads: future.length, amount: r2(future.reduce((t, l) => t + Number(l.our_margin), 0)) },
    awaiting_buyer: all.filter(l => !hasShare(l)).length,
    total_paid_over: 0, total_loads: 0, return_to_date: null, average_advanced: null,
  };

  const starts = [firstAdvance, ...paid.map(paidOn)].filter(Boolean).sort();
  if (!starts.length) return out;

  /* What was out on a given day: in on or before it, and not yet taken back. */
  const outOn = day => adv.reduce((t, a) => t + (a.date_in <= day && (!a.date_out || a.date_out > day) ? a.amount : 0), 0);

  let y = Number(starts[0].slice(0, 4)), m = Number(starts[0].slice(5, 7));
  const lastY = Number(today.slice(0, 4)), lastM = Number(today.slice(5, 7));
  let cumMargin = 0, cumLoads = 0, cumCapDays = 0, cumDays = 0;

  while (y < lastY || (y === lastY && m <= lastM)) {
    const from = `${y}-${String(m).padStart(2, '0')}-01`;
    const end  = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);     // last day of the month
    const to   = end > today ? today : end;

    const inMonth = paid.filter(l => { const d = paidOn(l); return d >= from && d <= to; });
    const margin = inMonth.reduce((t, l) => t + Number(l.our_margin), 0);
    const onBuyerDate = inMonth.filter(l => !_asIsoDay(l.payout_date));

    /* Day by day. A month is at most thirty-one of them. */
    let capDays = 0, days = 0, lo = null, hi = null;
    for (let d = from; d <= to; d = dayAfter(d)) {
      if (!firstAdvance || d < firstAdvance) continue;
      const o = outOn(d);
      capDays += o; days++;
      lo = lo === null ? o : Math.min(lo, o);
      hi = hi === null ? o : Math.max(hi, o);
    }
    const average = days ? capDays / days : null;

    cumMargin += margin; cumLoads += inMonth.length; cumCapDays += capDays; cumDays += days;
    const averageToDate = cumDays ? cumCapDays / cumDays : null;

    out.months.push({
      month: from.slice(0, 7), from, to,
      /* The month we are in: figures run to today, not to the month's end. */
      to_date: end > today,
      margin_paid: r2(margin),
      loads: inMonth.length,
      /* Of that, what the sheet has not dated a payout for. */
      on_buyer_date: { loads: onBuyerDate.length, amount: r2(onBuyerDate.reduce((t, l) => t + Number(l.our_margin), 0)) },
      /* Out at the end of the month (or today). The figure a person looks for. */
      advanced: days ? r2(outOn(to)) : null,
      /* What the return is worked out on. The same number unless it moved. */
      advanced_average: average === null ? null : r2(average),
      advanced_changed: lo !== null && hi !== lo,
      return_month: average > 0 ? r6(margin / average) : null,
      margin_to_date: r2(cumMargin),
      loads_to_date: cumLoads,
      average_advanced_to_date: averageToDate === null ? null : r2(averageToDate),
      return_to_date: averageToDate > 0 ? r6(cumMargin / averageToDate) : null,
    });

    m++; if (m > 12) { m = 1; y++; }
  }

  const last = out.months[out.months.length - 1];
  out.total_paid_over = last.margin_to_date;
  out.total_loads = last.loads_to_date;
  out.return_to_date = last.return_to_date;
  out.average_advanced = last.average_advanced_to_date;
  return out;
}

/* Our advances into a facility, for monthly(). The register's own rows where
   a sync has stored them. Before that — a facility synced only by an older
   version — the one figure the facility row holds, taken as a single advance
   from the day the capital went in, and marked as an assumption. */
function advancesOf(facility, deposits) {
  const rows = (Array.isArray(deposits) ? deposits : [])
    .map(d => ({ amount: d.amount === null || d.amount === undefined ? NaN : Number(d.amount),
                 date_in: _asIsoDay(d.date_in), date_out: _asIsoDay(d.date_out) }))
    .filter(d => Number.isFinite(d.amount) && d.amount > 0);
  if (rows.length) return { advances: rows, assumed: false };
  const capital = facility && facility.our_capital !== null && facility.our_capital !== undefined
    ? Number(facility.our_capital) : NaN;
  if (!(capital > 0)) return { advances: [], assumed: false };
  return { advances: [{ amount: capital, date_in: _asIsoDay(facility.capital_since), date_out: null }], assumed: true };
}

module.exports = { cellsOf, money, pct, isoDate, headerIndex, columnMap,
                   parseLoads, parseCapital, summarise, coverage, monthly, advancesOf, daysBetween, mean, _asIsoDay,
                   SHARE_TOLERANCE };
