/* ═══════════════════════════════════════════════════════════
   Maturity pre-flight — what the maturity engine is about to do.

   The engine fires at 23:00 SAST on an investment's maturity day and moves
   real money without asking anyone. This reports what it will do while there
   is still time to change it.

   One implementation, two front ends: the admin endpoint
   (GET /api/admin/maturity-preflight) and the CLI
   (server/scripts/preflight-maturity.cjs). Keeping the logic here is the point
   — two copies of a money-adjacent check drift, and then they disagree at the
   worst moment.

   READ-ONLY. Every statement is a SELECT.
   ═══════════════════════════════════════════════════════════ */
'use strict';

const STOP = 'STOP', ATTENTION = 'ATTENTION', OK = 'OK';

/* A DATE column arrives as a JS Date from node-postgres; this is the day it
   names, for a message somebody reads. */
const iso = d => (d ? new Date(d).toISOString().slice(0, 10) : '—');

/* The cycler's own trigger expression. Importing it costs a module load that
   only defines a cron schedule (nothing is scheduled until startPoolCyclerCron
   is called), and buys a guarantee that this report and that job are looking
   at the same pools. */
/* TODAY comes from the job for the same reason INVESTMENT_START does. The
   cycler reasons on the South African business day, because that is the wall
   clock its 00:01 schedule is pinned to; the database's own date is UTC.
   Between 00:00 and 02:00 SAST those are different days — and 00:01 SAST is
   exactly when the job runs, so a pre-flight on the database's date would
   disagree with the job at the only moment the disagreement matters. */
const { INVESTMENT_START, TODAY } = require('../jobs/poolCyclerCron');

/* What the engine will actually do with an instruction, as against what the
   column says — delivery bikes pay out rather than reinvest, and Ethical &
   Interest-Free pools settle in cash whatever they carry. Imported for the
   same reason INVESTMENT_START is: a pre-flight that predicts a different
   outcome from the job it previews is worse than none. */
const { effectiveInstruction, isPayoutOnlyProduct, knownProductTypes, adoptPoolProductType, describeAdopted } = require('./maturityPolicy');

/* The posted return. investment_pools.actual_rate is the achieved return for
   the pool's PERIOD, for every product — not per annum, not prorated over
   term_months. Same rule as Utils.postedReturn in the portal and as
   maturityCron's postedReturnFor, so all three agree by construction. */
function postedReturn({ amount, actualReturn, poolActualRate }) {
  const ar = Number(actualReturn) || 0;
  if (ar > 0) return ar;
  const rate = Number(poolActualRate) || 0;
  if (rate <= 0) return null;                       // nothing posted yet
  return (Number(amount) || 0) * rate;
}

const num = v => Number(v) || 0;

/* The pool a rollover of `productType` would land in — the exact query
   maturityCron's reinvestAmount runs, floor included. Exported so the
   pre-flight and the product-type remap both answer "where would this go?"
   from one definition rather than two that can drift. */
async function resolveRolloverTarget(db, productType) {
  const { rows: [t] } = await db.query(`
    SELECT id, name, end_date, current_invested, max_investment
      FROM investment_pools
     WHERE status = 'open'
       AND product_type = $1
       AND (end_date IS NULL OR end_date >= ${TODAY})
       AND (max_investment IS NULL OR COALESCE(current_invested,0) < max_investment)
     ORDER BY end_date ASC NULLS LAST, created_at ASC
     LIMIT 1`, [productType]);
  return t || null;
}

/* Which pool an investment's rollover will actually look for.
   The engine matches on product_type and nothing else — maturityCron passes
   inv.product_type (or switch_product_type for a switch) into a query whose
   only predicate is `product_type = $1`. Pool NAMES play no part, so a pool
   called "Cattle Investment - August 2026" does not receive a rollover from
   "Cattle Investment - August 2025" unless their product_type values match.
   That is the trap worth naming out loud: the names imply a succession the
   engine cannot see. */
const targetProductType = m =>
  (['switch_product', 'custom_switch'].includes(m.maturity_instruction)
    ? (m.switch_product_type || m.product_type)
    : m.product_type) || 'general';

/* switch_amount is the one instruction that rolls into TWO products — the
   named amount switches, the balance stays put. Every grouping below goes
   through this rather than targetProductType, or the report would name one
   target and stay silent about the other: exactly the half-covered answer
   this pre-flight exists to prevent.

   Deduped, because a switch_amount whose target equals its own product type
   is a single destination however it was written. */
const targetProductTypes = m =>
  (m.maturity_instruction === 'switch_amount'
    ? [...new Set([(m.switch_product_type || m.product_type) || 'general',
                   m.product_type || 'general'])]
    : [targetProductType(m)]);

/* How much of a maturity is heading for one product type. For every other
   instruction that is the whole gross; for switch_amount it splits, and
   sizing both halves as the full amount would double-count the money. */
const legShare = (m, pt, gross) => {
  if (m.maturity_instruction !== 'switch_amount') return gross;
  const custom = Math.max(0, Math.min(gross, num(m.custom_payout_amount)));
  const switchTo = (m.switch_product_type || m.product_type) || 'general';
  const stayIn   = m.product_type || 'general';
  if (switchTo === stayIn) return gross;          // both legs land in one place
  return pt === switchTo ? custom : round2(gross - custom);
};
/* Round every rand figure that leaves this module. 100000 * 0.07 is
   7000.000000000001 in binary floating point, and a report about money should
   never show that. */
const round2 = n => Math.round((Number(n) || 0) * 100) / 100;

async function runMaturityPreflight(db, { horizonDays = 14 } = {}) {
  const horizon = Math.min(365, Math.max(1, parseInt(horizonDays, 10) || 14));
  const findings = [];
  const add = (level, section, message) => findings.push({ level, section, message });

  const { rows: [meta] } = await db.query(
    `SELECT NOW() AS now, current_setting('TimeZone') AS tz`);

  /* ── What is due to mature ───────────────────────────────────────── */
  const { rows: maturing } = await db.query(`
    SELECT i.id, i.investor_id, i.pool_id, i.pool_name, i.amount, i.end_date,
           i.expected_return, i.actual_return, i.product_type, i.term_months,
           i.maturity_instruction, i.custom_payout_amount, i.switch_product_type,
           i.maturity_alert_sent_at, i.maturity_3day_alert_sent_at,
           p.actual_rate AS pool_actual_rate, p.status AS pool_status, p.name AS pool_real_name,
           p.product_type AS pool_product_type,
           inv.email, inv.phone, inv.first_name, inv.last_name
      FROM investments i
      JOIN investors inv ON inv.id = i.investor_id
      LEFT JOIN investment_pools p ON p.id = i.pool_id
     WHERE i.status = 'active'
       AND i.end_date IS NOT NULL
       AND i.maturity_processed_at IS NULL
       AND i.end_date <= ${TODAY} + $1::int
     ORDER BY i.end_date, i.pool_id`, [horizon]);

  /* The same call the engine makes on the same rows, before anything below
     reads a product type: an investment typed as nothing the platform has is
     previewed as the product of its pool, because that is how it will be
     processed. Said as a finding, so a pool full of mislabelled investments
     is seen and can be put right with the product-type remap rather than
     relied on for ever. */
  const adopted = describeAdopted(adoptPoolProductType(maturing, await knownProductTypes(db)));
  for (const g of adopted) {
    add(OK, 'product-type',
      `${g.poolId}: ${g.count} investment(s) carry product type "${g.was}", which nothing uses. ` +
      `They are treated as "${g.now}", the product of their pool, and roll over on that basis.`);
  }

  const result = {
    generatedAt: new Date().toISOString(),
    serverTime: meta.now,
    timeZone: meta.tz,
    horizonDays: horizon,
    nothingDue: maturing.length === 0,
    totals: { investments: maturing.length, capital: round2(maturing.reduce((s, m) => s + num(m.amount), 0)) },
    pools: [], reinvestTargets: [], stalePools: [], instructions: {},
    blockers: [], notifications: {}, findings, summary: {},
    productTypeAdopted: adopted,
  };

  /* ── The handover ────────────────────────────────────────────────
     The sequence a succession depends on:

       23:00 on the close date   the maturing pool pays out, and whatever
                                 reinvests lands in the pool that is STILL
                                 OPEN and closing at midnight
       00:01 the next day        that pool deploys, and its successor opens

     What holds the two apart is one date. The cycler fires on a pool's
     INVESTMENT START DATE, and the console auto-fills that as close + 1 — so
     at 23:00 on the close date the pool has not reached it, survives the
     cycle pass, and is there to receive the money.

     Set it to the close date, or earlier, and the pool deploys during that
     same 23:00 run. The maturities then find the SUCCESSOR instead, which is
     open and raising, so nothing is lost and nothing errors — the money
     simply sits raising for another whole cycle before it is deployed, a
     month later than the client's capital should have gone to work. Nothing
     on any screen says so afterwards, which is why it is said here, before
     the night it happens. */
  const { rows: badHandover } = await db.query(`
    SELECT id, name, product_type, end_date,
           ${INVESTMENT_START} AS investment_start
      FROM investment_pools
     WHERE status = 'open'
       AND end_date IS NOT NULL
       AND product_type IN ('cattle','short_term')
       AND ${INVESTMENT_START} <= end_date
     ORDER BY end_date`);
  result.handover = badHandover.map(p => ({
    poolId: p.id, name: p.name, productType: p.product_type,
    endDate: p.end_date, investmentStartDate: p.investment_start }));
  for (const p of badHandover) {
    add(ATTENTION, 'handover',
      `${p.id} "${p.name}": it stops raising on ${iso(p.end_date)} but deploys on ` +
      `${iso(p.investment_start)} — on or before that. It will be deployed in the same ` +
      `23:00 run that pays out anything maturing that day, so those rollovers go into its ` +
      `successor and raise for another full cycle before being deployed. Set the investment ` +
      `start date to the day after it closes.`);
  }

  if (!maturing.length) {
    /* Counted, not zeroed. The handover check above runs before this return
       precisely so a badly dated pool is reported on a quiet night — which is
       when there is still time to change it — and a summary that said "0
       attentions" would hide the finding it just made. */
    result.summary = {
      stops: findings.filter(f => f.level === STOP).length,
      attentions: findings.filter(f => f.level === ATTENTION).length,
      verdict: findings.length ? 'review' : 'nothing-due',
    };
    return result;
  }

  const overdue = maturing.filter(m => new Date(m.end_date) < new Date(meta.now));
  if (overdue.length) {
    add(ATTENTION, 'maturing',
      `${overdue.length} investment(s) are already past their maturity date and still ` +
      'unprocessed — a previous run did not finish, or their pool has no posted rate.');
  }
  result.totals.overdue = overdue.length;

  /* ── Has the actual return been posted ───────────────────────────── */
  const byPool = new Map();
  for (const m of maturing) {
    const k = m.pool_id || '(no pool)';
    if (!byPool.has(k)) byPool.set(k, []);
    byPool.get(k).push(m);
  }

  for (const [poolId, list] of byPool) {
    const p = list[0];
    const rate = num(p.pool_actual_rate);
    const capital = round2(list.reduce((s, x) => s + num(x.amount), 0));
    const projected = round2(list.reduce((s, x) => s + num(x.expected_return), 0));
    const entry = {
      poolId, poolName: p.pool_real_name || p.pool_name || '', poolStatus: p.pool_status || null,
      productType: p.product_type || null, count: list.length, capital,
      maturesOn: list[0].end_date, actualRate: rate, ratePosted: rate > 0,
      projected, postedTotal: null, difference: null,
    };

    if (!p.pool_id) {
      add(ATTENTION, 'posted-rate',
        `${list.length} investment(s) have no pool attached — no rate can be posted for them.`);
    } else if (rate <= 0) {
      add(STOP, 'posted-rate',
        `${poolId}: no actual rate posted. ${list.length} investment(s) holding ` +
        `${money(capital)} will be HELD BACK and paid nothing until it is entered. ` +
        'Post it on the pool close-out; they settle on the next nightly run.');
    } else {
      entry.postedTotal = round2(list.reduce((s, x) => s + (postedReturn({
        amount: x.amount, actualReturn: x.actual_return, poolActualRate: p.pool_actual_rate }) || 0), 0));
      entry.difference = round2(entry.postedTotal - projected);
      add(OK, 'posted-rate',
        `${poolId}: will pay ${money(entry.postedTotal)} in returns on ${money(capital)} of capital.`);
    }
    result.pools.push(entry);
  }

  /* ── Where reinvested money will go ──────────────────────────────── */
  const willRoll = maturing.filter(m => effectiveInstruction(m.maturity_instruction, m.product_type) !== 'payout_all');
  result.totals.rollingOver = willRoll.length;

  /* Cached: a pool's investments almost always share one product type. */
  const targetCache = new Map();
  const resolveTarget = async pt => {
    if (!targetCache.has(pt)) targetCache.set(pt, await resolveRolloverTarget(db, pt));
    return targetCache.get(pt);
  };

  /* Pools the 23:00 job will cycle tonight, by the cycler's own selection.

     This used to carry a STOP: cycling closed every other open pool of the
     product type, including the one the rollovers were aimed at, and it ran
     before any payout. That is fixed at source — poolCyclerCron now only
     deploys pools that have reached their own investment start date, and the
     rollover target query only ever returns pools that have not. The two sets
     are disjoint, so a valid target can no longer be swept, and a warning that
     cannot come true would only teach people to ignore warnings.

     Still reported, because a pool sitting uncycled says the cycler has not
     run, and because cycling one tonight will create a successor.

     The predicate is imported, not restated. A pre-flight that predicts a
     different set from the job it is previewing is worse than no pre-flight:
     someone reads "these two will cycle", three cycle, and the report is never
     trusted again. */
  const { rows: pendingCycle } = await db.query(`
    SELECT id, name, product_type, status, end_date,
           ${INVESTMENT_START} AS investment_start
      FROM investment_pools
     WHERE end_date IS NOT NULL
       AND ${INVESTMENT_START} <= ${TODAY}
       AND ${INVESTMENT_START} >= ${TODAY} - INTERVAL '60 days'
       AND cycled_at IS NULL
       AND product_type IN ('cattle','short_term')
       AND COALESCE(status, '') <> 'closed'
     ORDER BY ${INVESTMENT_START}`);
  result.pendingCycle = pendingCycle.map(p => ({
    poolId: p.id, name: p.name, productType: p.product_type,
    status: p.status, endDate: p.end_date,
    investmentStartDate: p.investment_start }));

  /* Per maturing pool, name the pool its rollovers actually land in. The
     aggregate below answers "how much"; this answers "from here, to where",
     which is the question anyone actually asks of a succession. */
  for (const entry of result.pools) {
    const list = byPool.get(entry.poolId) || [];
    const rolling = list.filter(m => effectiveInstruction(m.maturity_instruction, m.product_type) !== 'payout_all');
    entry.rollsInto = [];
    for (const pt of [...new Set(rolling.flatMap(targetProductTypes))]) {
      const t = await resolveTarget(pt);
      entry.rollsInto.push({
        productType: pt,
        poolId: t ? t.id : null,
        poolName: t ? t.name : null,
        endDate: t ? t.end_date : null,
        toWallet: !t,
        count: rolling.filter(m => targetProductTypes(m).includes(pt)).length,
      });
    }
    if (entry.rollsInto.some(x => x.toWallet)) {
      const types = entry.rollsInto.filter(x => x.toWallet).map(x => x.productType).join(', ');
      add(ATTENTION, 'reinvest-target',
        `${entry.poolId} "${entry.poolName}": its rollovers look for an open pool of ` +
        `product_type "${types}" and find none, so they become wallet payouts. The engine ` +
        'matches on product_type only — a similarly named pool does not receive them.');
    }
  }

  for (const pt of [...new Set(maturing.flatMap(targetProductTypes))]) {
    const t = await resolveTarget(pt);

    /* Capital plus the POSTED return, which is what actually moves — not
       expected_return, which the engine no longer pays. On the migrated pools
       expected_return is 0 across the board, so using it understated the
       figure by the entire return: R6.07m reported against R6.65m real. The
       number people size a decision on has to be the number that moves. */
    const incoming = round2(willRoll.filter(m => targetProductTypes(m).includes(pt))
      .reduce((s, m) => {
        const gross = num(m.amount) + (postedReturn({
          amount: m.amount, actualReturn: m.actual_return,
          poolActualRate: m.pool_actual_rate }) || 0);
        /* Only the share heading HERE. A switch_amount counted at full gross
           under both of its targets would report more money arriving than
           matured. */
        return s + legShare(m, pt, gross);
      }, 0));

    if (!t) {
      result.reinvestTargets.push({ productType: pt, poolId: null, incoming });
      add(ATTENTION, 'reinvest-target',
        `${pt}: no open pool is still accepting funds — every rollover becomes a wallet ` +
        `payout instead (about ${money(incoming)}).`);
      continue;
    }
    const room = t.max_investment != null ? round2(num(t.max_investment) - num(t.current_invested)) : null;
    result.reinvestTargets.push({
      productType: pt, poolId: t.id, poolName: t.name, endDate: t.end_date, room, incoming });
    add(OK, 'reinvest-target', `${pt}: rollovers go to ${t.id} "${t.name}", closing ${dateOnly(t.end_date)}.`);
    if (room != null && incoming > room) {
      add(ATTENTION, 'reinvest-target',
        `${pt}: about ${money(incoming)} is heading for a pool with ${money(room)} of room. ` +
        'The excess falls back to wallets.');
    }
  }

  /* ── Pools left open past their close date ───────────────────────── */
  /* Two different situations look alike here and must not be reported alike.

     A pool that has closed but not yet reached its investment start date is
     WAITING, by design — the cycler deploys it on that date, not on the close
     date. With the auto value that is one night. With a date an admin set by
     hand it can be weeks, and for those weeks the pool reads "open" in the
     console and in the marketplace although it has stopped raising. That is
     worth saying out loud, but it is not a fault.

     A pool past BOTH dates is a fault: the cycler should have deployed it and
     did not. Past 60 days it never will, because that is where its window
     ends. */
  const { rows: stale } = await db.query(`
    SELECT id, name, product_type, status, end_date,
           ${INVESTMENT_START} AS investment_start,
           (${TODAY} - end_date) AS days_closed,
           (${INVESTMENT_START} > ${TODAY}) AS awaiting_start
      FROM investment_pools
     WHERE status = 'open' AND end_date IS NOT NULL AND end_date < ${TODAY}
     ORDER BY end_date`);
  result.stalePools = stale.map(s => ({
    poolId: s.id, name: s.name, productType: s.product_type, endDate: s.end_date,
    investmentStartDate: s.investment_start,
    awaitingInvestmentStart: s.awaiting_start === true,
    daysClosed: Number(s.days_closed), beyondCyclerWindow: Number(s.days_closed) > 60 }));

  const waiting     = result.stalePools.filter(s => s.awaitingInvestmentStart);
  const notDeployed = result.stalePools.filter(s => !s.awaitingInvestmentStart);

  if (waiting.length) {
    add(ATTENTION, 'stale-pools',
      `${waiting.length} pool(s) have closed but are still "open" because their investment ` +
      'start date has not arrived. The cycler deploys each at 00:01 on that date. Until then ' +
      'they still read as open to investors.');
  }

  if (!notDeployed.length) {
    if (!waiting.length) add(OK, 'stale-pools', 'No pool is sitting open past its close date.');
  } else {
    const stuck = notDeployed.filter(s => s.beyondCyclerWindow).length;
    add(ATTENTION, 'stale-pools',
      `${notDeployed.length} pool(s) are still "open" past their investment start date — the cycler ` +
      'should already have deployed them. They no longer capture rollovers, but they show as ' +
      'open in the console' +
      (stuck ? ` and ${stuck} of them are beyond the cycler's 60-day window, so they will never ` +
               'clear themselves. Set them to "active".' : '.'));
  }

  /* ── Maturity instructions ───────────────────────────────────────── */
  const counts = {};
  for (const m of maturing) {
    const k = m.maturity_instruction || 'none';
    counts[k] = (counts[k] || 0) + 1;
  }
  /* A blank instruction is only a gap where the product has a choice to make.
     A payout-only product does not: it settles in cash, that is the agreed
     default, and flagging it would bury the rows that genuinely need chasing. */
  const missing   = maturing.filter(m => !m.maturity_instruction && !isPayoutOnlyProduct(m.product_type));
  const badCustom = maturing.filter(m =>
    ['payout_custom', 'custom_switch', 'switch_amount'].includes(m.maturity_instruction) && !(num(m.custom_payout_amount) > 0));
  const badSwitch = maturing.filter(m =>
    ['switch_product', 'custom_switch', 'switch_amount'].includes(m.maturity_instruction) && !m.switch_product_type);
  result.instructions = { counts, missing: missing.length, badCustom: badCustom.length, badSwitch: badSwitch.length };

  if (missing.length) {
    add(ATTENTION, 'instructions',
      `${missing.length} investor(s) never chose an instruction. Their money is reinvested ` +
      'automatically — right only if that is the agreed default.');
  }
  if (badCustom.length) {
    /* The failure differs by instruction and both are silent. On payout_custom
       and custom_switch the amount computes to zero and the whole balance
       rolls over instead of paying out; on switch_amount the switch leg is
       zero and everything reinvests where it already is, so the switch the
       client asked for simply never happens. */
    const splits = badCustom.filter(m => m.maturity_instruction === 'switch_amount').length;
    add(STOP, 'instructions',
      `${badCustom.length} instruction(s) carrying an amount have none set. ` +
      (splits ? `${splits} of them switch an amount into another product, which becomes zero — ` +
                'the whole balance reinvests where it is and no switch happens. ' : '') +
      'The rest compute a zero custom portion, so the whole balance rolls over instead of paying out.');
  }
  if (badSwitch.length) {
    add(ATTENTION, 'instructions',
      `${badSwitch.length} switch instruction(s) name no target product — they fall back to the same product.`);
  }

  /* ── Who, by name ────────────────────────────────────────────────
     Counts say how much is wrong; they do not say who to call. Every finding
     that resolves to specific people is listed here with the investor, the
     investment and the money involved, so the report can be acted on rather
     than only read.

     Admin/director only — this is the same endpoint that already reports
     investors' capital, and the CLI needs a production DATABASE_URL. */
  const person = m => ({
    investorId: m.investor_id,
    name: [m.first_name, m.last_name].filter(Boolean).join(' ') || m.investor_id,
    email: m.email || '',
    phone: m.phone || '',
    investmentId: m.id,
    poolId: m.pool_id,
    poolName: m.pool_real_name || m.pool_name || '',
    amount: round2(num(m.amount)),
    postedReturn: round2(postedReturn({
      amount: m.amount, actualReturn: m.actual_return, poolActualRate: m.pool_actual_rate }) || 0),
    instruction: m.maturity_instruction || null,
    productType: m.product_type || null,
  });

  const affected = [];
  for (const m of badCustom) {
    affected.push({ ...person(m), issue: 'custom_payout_no_amount', severity: STOP,
      detail: m.maturity_instruction === 'switch_amount'
        ? 'A split switch with no amount — the switch leg computes to zero, so the whole ' +
          'balance reinvests into the same product and no switch happens.'
        : 'A custom payout with no amount — the custom portion computes to zero, so the ' +
          'whole balance rolls over instead of paying out.' });
  }
  for (const m of badSwitch) {
    affected.push({ ...person(m), issue: 'switch_no_target', severity: ATTENTION,
      detail: 'A switch instruction naming no target product — it falls back to the same product.' });
  }
  /* Rollovers with nowhere to go. Resolved through the same target lookup the
     engine uses, so this names exactly the people whose money becomes cash. */
  for (const m of willRoll) {
    /* Both legs of a split, or the report would clear a client whose switch
       target has a pool while the half staying put has none — half the money
       quietly becoming cash under an all-clear. */
    for (const pt of targetProductTypes(m)) {
      const t = await resolveTarget(pt);
      if (t) continue;
      const split = targetProductTypes(m).length > 1;
      affected.push({ ...person(m), issue: 'rollover_to_wallet', severity: ATTENTION,
        targetProductType: pt,
        detail: `Expects to roll over${split ? ` the "${pt}" half of a split` : ''}, but no ` +
                `open pool has product_type "${pt}" — the money is paid to the wallet instead.` });
    }
  }
  affected.sort((a, b) => (a.severity === STOP ? 0 : 1) - (b.severity === STOP ? 0 : 1)
                       || b.amount - a.amount);
  result.affected = affected;

  /* Listed separately: not an error, but 163 people being auto-reinvested is
     worth seeing by name before it happens, not only as a count. */
  result.noInstruction = missing.map(person);

  /* ── Anything blocking the pool status flip ──────────────────────── */
  for (const [poolId] of byPool) {
    if (poolId === '(no pool)') continue;
    const { rows: blockers } = await db.query(`
      SELECT status, COUNT(*)::int n
        FROM investments
       /* COALESCE, because NULL <> 'active' is NULL, not true. An investment
          with no status still blocks the pool flip — the engine's NOT EXISTS
          counts every unprocessed row regardless of status — so missing it
          here would hide the very thing this check is for. */
       WHERE pool_id = $1 AND maturity_processed_at IS NULL AND COALESCE(status, '') <> 'active'
       GROUP BY status`, [poolId]);
    if (blockers.length) {
      const detail = blockers.map(b => `${b.n} ${b.status}`).join(', ');
      result.blockers.push({ poolId, detail });
      add(ATTENTION, 'pool-flip',
        `${poolId}: ${detail} investment(s) are unprocessed and are not picked up by the run, ` +
        'so the pool will not flip to "matured" and no summary is stored.');
    }
    const { rows: [ps] } = await db.query(`SELECT status FROM investment_pools WHERE id = $1`, [poolId]);
    if (ps && !['open', 'filling', 'active', 'waitlist'].includes(ps.status)) {
      add(ATTENTION, 'pool-flip',
        `${poolId}: pool status is already "${ps.status}". The engine only flips pools in ` +
        'open/filling/active/waitlist, so the maturity summary will not be stored.');
    }
  }

  /* ── Can investors be told ───────────────────────────────────────── */
  const noEmail = maturing.filter(m => !m.email).length;
  const noPhone = maturing.filter(m => !m.phone).length;
  const noAlert = maturing.filter(m => !m.maturity_alert_sent_at && !m.maturity_3day_alert_sent_at).length;
  result.notifications = { noEmail, noPhone, noAlert };
  if (noEmail) add(ATTENTION, 'notifications', `${noEmail} investor(s) have no email address.`);
  if (noAlert) {
    add(ATTENTION, 'notifications',
      `${noAlert} investment(s) have had no advance maturity alert — they will learn at payout.`);
  } else {
    add(OK, 'notifications', 'Every maturing investment has had an advance alert.');
  }

  const stops = findings.filter(f => f.level === STOP).length;
  const attentions = findings.filter(f => f.level === ATTENTION).length;
  result.summary = {
    stops, attentions,
    verdict: stops ? 'blocked' : attentions ? 'review' : 'clear',
  };
  return result;
}

function money(n) {
  /* en-ZA like every other figure the platform writes. */
  return 'R ' + Number(n || 0).toLocaleString('en-ZA', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function dateOnly(d) {
  return d ? new Date(d).toISOString().slice(0, 10) : '—';
}

module.exports = {
  runMaturityPreflight, postedReturn, resolveRolloverTarget,
  targetProductType, targetProductTypes, legShare,
  LEVELS: { STOP, ATTENTION, OK },
};
