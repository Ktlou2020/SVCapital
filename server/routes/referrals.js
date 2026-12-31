/* ═══════════════════════════════════════════════════════════
   GET /api/referrals/my — this investor's referral code, link and signups

   The portal's Refer & Earn dashboard used to build its stats from
   PORTAL.investors, filtering for `referred_by === myCode`. That array is
   never populated in the investor portal — an investor only ever loads their
   own record — so Total / Approved / Invested read zero no matter how many
   people had actually signed up.

   The referred investors are people this investor personally invited, so
   naming them back is reasonable. How much they invested is not: that is
   reduced to a yes/no, and nothing else about them is returned.
   ═══════════════════════════════════════════════════════════ */
'use strict';

const router = require('express').Router();
const pool   = require('../db/pool');
const { requireAuth, requireRole } = require('../middleware/auth');

router.get('/my', requireAuth, async (req, res) => {
  const investorId = req.user.investorId || req.user.sub;
  if (!investorId) return res.status(400).json({ error: 'No investorId on token.' });

  try {
    const { rows: me } = await pool.query(
      'SELECT referral_code FROM investors WHERE id = $1',
      [investorId]
    );
    const code = me[0]?.referral_code || null;

    if (!code) {
      return res.json({ code: null, total: 0, approved: 0, invested: 0, referrals: [] });
    }

    const { rows } = await pool.query(
      `SELECT first_name, last_name, status, fica_status, date_joined,
              (COALESCE(total_invested, 0) > 0) AS has_invested
         FROM investors
        WHERE referred_by = $1
          AND COALESCE(status, '') <> 'unconfirmed'
        ORDER BY date_joined DESC NULLS LAST
        LIMIT 200`,
      [code]
    );

    const referrals = rows.map(r => ({
      firstName:  r.first_name || '',
      lastName:   r.last_name  || '',
      status:     r.fica_status || r.status || null,
      // Deliberately a boolean — another investor's balance is not this
      // investor's business, only whether the referral converted.
      invested:   !!r.has_invested,
      joinedAt:   r.date_joined || null,
    }));

    const { REFERRAL_XP } = require('./quests');

    res.json({
      code,
      total:    referrals.length,
      // Points, not rand — the programme rewards XP only.
      pointsPerReferral: REFERRAL_XP,
      pointsEarned:      referrals.length * REFERRAL_XP,
      // "Approved" mirrors what the dashboard already counted: anyone past the
      // pending/suspended states.
      approved: referrals.filter(r => !['pending_fica', 'suspended'].includes(r.status)).length,
      invested: referrals.filter(r => r.invested).length,
      referrals,
    });
  } catch (err) {
    console.error('[referrals/my] error:', err.message);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

/* ═══════════════════════════════════════════════════════════
   GET /api/referrals/admin — every referral, and who made it. Staff only.

   The console's Referred Investors card showed one number and, pressed, opened
   the whole client list. The number itself was counted in the browser from
   whichever investors happened to be loaded, so on a large book it was an
   undercount as well as a dead end. Marketing could not answer the only
   questions a referral programme poses: who was referred, by whom, and did
   they go on to invest.

   WHAT IS IN `referred_by`. Whatever the client typed into the sign-up form,
   or arrived with on a ?ref= link — a referral code, not an investor id. So:

     - It is matched to its owner here, ignoring case and stray spaces. The
       sign-up path awards points on an exact match only; a client who typed
       "svc-ab12" for SVC-AB12 was still referred by that investor, and a
       report for Marketing should say so.
     - It may match NOBODY: a typo, a code from a campaign, a name. Those are
       returned with `referrer: null` and counted separately rather than
       dropped — a code forty people typed that belongs to no investor is the
       most interesting row on the page.

   "INVESTED" IS COUNTED FROM THE INVESTMENTS, not from investors.total_invested.
   That running total is written by the portal's invest path and by nothing
   else — a holding captured by hand or imported from history leaves it at
   zero. Reinvestments are left out so that money rolled over is not counted
   as new capital twice, and cancelled, rejected and failed rows are not
   investments.

   ?summary=1 returns the totals alone, for the card.
   ═══════════════════════════════════════════════════════════ */
const REFERRAL_STAFF = require('../middleware/staffOnly').requireConsole;

/* One place, so the list and the card cannot count differently. */
const REFERRED_SQL = `
  SELECT i.id, i.first_name, i.last_name, i.email, i.status, i.fica_status,
         COALESCE(i.date_joined, i.created_at) AS joined_at,
         (i.archived_at IS NOT NULL)           AS archived,
         BTRIM(i.referred_by)                  AS code_used,
         r.id            AS referrer_id,
         r.first_name    AS referrer_first_name,
         r.last_name     AS referrer_last_name,
         r.email         AS referrer_email,
         r.referral_code AS referrer_code,
         COALESCE(v.n, 0)       AS investments,
         COALESCE(v.capital, 0) AS capital,
         v.first_at             AS first_invested_at
    FROM investors i
    LEFT JOIN LATERAL (
           SELECT x.id, x.first_name, x.last_name, x.email, x.referral_code
             FROM investors x
            WHERE x.referral_code IS NOT NULL AND x.referral_code <> ''
              AND UPPER(BTRIM(x.referral_code)) = UPPER(BTRIM(i.referred_by))
              /* Nobody refers themselves, whatever an edited record says. */
              AND x.id <> i.id
            /* The code as typed wins over one that differs only by case. */
            ORDER BY (x.referral_code = i.referred_by) DESC, x.id
            LIMIT 1
         ) r ON TRUE
    LEFT JOIN LATERAL (
           SELECT COUNT(*) AS n, SUM(ABS(y.amount)) AS capital, MIN(y.created_at) AS first_at
             FROM investments y
            WHERE y.investor_id = i.id
              AND COALESCE(y.status, '') NOT IN ('cancelled', 'rejected', 'failed')
              AND COALESCE(y.is_reinvestment, false) = false
         ) v ON TRUE
   WHERE BTRIM(COALESCE(i.referred_by, '')) <> ''
     AND COALESCE(i.status, '') <> 'unconfirmed'
   ORDER BY COALESCE(i.date_joined, i.created_at) DESC NULLS LAST, i.id`;

function buildReferralReport(rows) {
  const round2 = v => Math.round((Number(v) || 0) * 100) / 100;
  const referrals = rows.map(r => ({
    id:          r.id,
    firstName:   r.first_name || '',
    lastName:    r.last_name  || '',
    email:       r.email      || '',
    status:      r.fica_status || r.status || null,
    archived:    !!r.archived,
    joinedAt:    r.joined_at || null,
    codeUsed:    r.code_used || '',
    investments: Number(r.investments) || 0,
    invested:    (Number(r.investments) || 0) > 0,
    capitalInvested: round2(r.capital),
    firstInvestedAt: r.first_invested_at || null,
    referrer: r.referrer_id ? {
      id:        r.referrer_id,
      firstName: r.referrer_first_name || '',
      lastName:  r.referrer_last_name  || '',
      email:     r.referrer_email      || '',
      code:      r.referrer_code       || '',
    } : null,
  }));

  /* By referrer: who is actually bringing people in. */
  const byReferrer = new Map();
  /* And the codes that belong to nobody, keyed without regard to case so
     that "PROMO" and "promo" are one row. */
  const byOrphan = new Map();
  for (const x of referrals) {
    if (x.referrer) {
      let g = byReferrer.get(x.referrer.id);
      if (!g) {
        g = { ...x.referrer, referred: 0, invested: 0, capitalInvested: 0, lastReferralAt: null };
        byReferrer.set(x.referrer.id, g);
      }
      g.referred += 1;
      if (x.invested) g.invested += 1;
      g.capitalInvested = round2(g.capitalInvested + x.capitalInvested);
      if (x.joinedAt && (!g.lastReferralAt || new Date(x.joinedAt) > new Date(g.lastReferralAt))) {
        g.lastReferralAt = x.joinedAt;
      }
    } else {
      const key = x.codeUsed.toUpperCase();
      const g = byOrphan.get(key) || { code: x.codeUsed, count: 0 };
      g.count += 1;
      byOrphan.set(key, g);
    }
  }
  const referrers = [...byReferrer.values()].sort((a, b) =>
    b.referred - a.referred || b.invested - a.invested
    || b.capitalInvested - a.capitalInvested || String(a.id).localeCompare(String(b.id)));
  const unmatchedCodes = [...byOrphan.values()].sort((a, b) =>
    b.count - a.count || a.code.localeCompare(b.code));

  const matched = referrals.filter(x => x.referrer).length;
  return {
    totals: {
      referred:  referrals.length,
      matched,
      unmatched: referrals.length - matched,
      invested:  referrals.filter(x => x.invested).length,
      capitalInvested: round2(referrals.reduce((s, x) => s + x.capitalInvested, 0)),
      referrers: referrers.length,
    },
    referrals, referrers, unmatchedCodes,
  };
}

router.get('/admin', requireAuth, REFERRAL_STAFF, async (req, res) => {
  try {
    const { rows } = await pool.query(REFERRED_SQL);
    const report = buildReferralReport(rows);
    if (String(req.query.summary || '') === '1') return res.json({ totals: report.totals });
    res.json(report);
  } catch (err) {
    console.error('[referrals/admin] error:', err.message);
    res.status(500).json({ error: 'Could not load the referral list.' });
  }
});

module.exports = router;
module.exports.buildReferralReport = buildReferralReport;
