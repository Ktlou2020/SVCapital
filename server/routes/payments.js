/* ════════════════════════════════════════════════════════════
   Payment routes
   GET  /api/payments/config              — returns public Paystack key
   POST /api/payments/paystack/verify     — server-verifies a reference & credits wallet
   POST /api/payments/paystack/webhook    — Paystack server-to-server event (charge.success)
   POST /api/payments/ozow-hash           — generates Ozow SHA-512 HashCheck
   ════════════════════════════════════════════════════════════ */
'use strict';

const router       = require('express').Router();
const crypto       = require('crypto');
const pool         = require('../db/pool');
const { requireAuth, requireRole } = require('../middleware/auth');
const emailService = require('../services/email');
const smsService   = require('../services/sms');
const audit        = require('../services/audit');
const aml          = require('../services/aml');
const { recordTransaction, actorFromRequest, systemActor } = require('../services/ledger');
const reversals    = require('../services/reversals');
const incidents    = require('../services/incidents');
/* What a charge may credit, and to whom. The amount paid is the ceiling;
   see the file for what happened when it was not. */
const paystackCredit = require('../services/paystackCredit');

/* ──────────────────────────────────────────────────────────
   GET /api/payments/config
   Returns the Paystack public key so the frontend can be
   configured without hardcoded keys in source code.
────────────────────────────────────────────────────────── */
router.get('/config', requireAuth, (req, res) => {
  const paystackPublicKey = (process.env.PAYSTACK_PUBLIC_KEY || '').trim();
  res.json({ paystackPublicKey });
});

/* ──────────────────────────────────────────────────────────
   Shared helper — atomically credit wallet and record deposit
   Idempotent: skips silently if the reference is already processed.
────────────────────────────────────────────────────────── */
async function creditWallet(investorId, amount, reference, actorEmail = null, source = 'paystack', subAccountId = null, actor = null) {
  /* The last line before the wallet, whatever called this. A credit is a
     positive number of rand against a plain reference. A negative one is a
     debit of somebody's wallet by a route that has no business making one,
     and a reference that is not a string is how one payment was recorded
     under several. */
  amount = Number(amount);
  if (!Number.isFinite(amount) || !(amount > 0)) {
    throw new Error(`creditWallet refused a non-positive amount for ${reference}`);
  }
  if (!paystackCredit.isReference(reference)) {
    throw new Error('creditWallet refused a reference that is not a plain string');
  }
  amount = paystackCredit.round2(amount);
  const client = await pool.connect();
  let investor;
  /* Where the money ACTUALLY went, as opposed to where it was asked to go.
     Everything after the transaction — the confirmation email, the log line,
     the returned value — must use this. Using the requested id told an
     investor their deposit had been credited to a sub-account that had not
     received it, and in the wrong-owner case named an account belonging to
     somebody else. */
  let creditedSubAccountId = null;
  try {
    await client.query('BEGIN');

    const invRes = await client.query('SELECT * FROM investors WHERE id = $1', [investorId]);
    if (!invRes.rows[0]) { await client.query('ROLLBACK'); throw new Error(`Investor ${investorId} not found`); }
    investor = invRes.rows[0];

    const sourceLabel = source === 'webhook' ? 'Paystack (confirmed)' : 'Paystack';
    const dest = subAccountId ? `sub-account` : 'wallet';

    /* ── IS THIS ONE HELD? ────────────────────────────────────────────
       Decided HERE: before the row is written, inside the transaction that
       would otherwise credit the wallet, and against the same client row
       that is already locked by the time money moves.

       It used to be decided after the credit, by a fire-and-forget call
       whose result was discarded — so the rules fired, a high-priority
       ticket was raised, and the money was in the wallet and spendable
       before anybody read it. An alert that arrives after the money has
       moved is a record of a decision nobody got to make.

       A flagged deposit is recorded and NOT credited. The row exists, so
       the client can see their payment arrived and is being checked, and
       the reference is taken, so neither the browser's return nor the
       webhook can credit it later. Every balance counts completed rows
       only, so nothing else had to learn about holds. */
    const verdict = await aml.assess(client, { investorId, amount });
    const held = !!verdict.flagged;

    const desc = held
      ? `Top-up via ${sourceLabel} — R${Number(amount).toLocaleString('en-ZA')} received, `
        + 'being checked before it reaches the wallet'
      : `Top-up via ${sourceLabel} — R${Number(amount).toLocaleString('en-ZA')} credited to ${dest}`;

    // Atomic idempotency guard — ON CONFLICT DO NOTHING means rowCount = 0 if duplicate
    /* A card deposit has two ways in: the client returning from Paystack,
       and Paystack's own webhook. The second is nobody's action, so it is
       recorded as the system rather than as whoever happened to be signed
       in — the row has to be able to say which one credited the wallet. */
    const written = await recordTransaction(client, {
      investorId, type: 'deposit', amount, reference, description: desc,
      subAccountId: subAccountId || null, gateway: 'paystack',
      status: held ? aml.HELD_STATUS : 'completed',
      notes: held ? `AML: ${verdict.reason}` : null,
    }, actor || systemActor(`payments:${source}`), { onConflict: 'reference' });
    if (!written) {
      await client.query('ROLLBACK');
      console.log(`[payments] ${reference} already processed — skipping duplicate credit`);
      return { alreadyProcessed: true };
    }

    /* Route the credit: a sub-account takes it when one is named AND resolves.

       This used to credit whatever id it was handed, discarding the UPDATE
       result. Two things followed. An id matching no row credited nothing
       while the ledger row above was already written as a COMPLETED deposit —
       money paid, nothing moved, and no way to tell success from silence. And
       an id belonging to someone else's sub-account credited that account,
       with the transaction still recording the payer as investor_id.

       The id is not trustworthy. The Paystack webhook reads it from
       data.metadata.sub_account_id; the webhook is HMAC-verified, but Paystack
       is echoing what the browser set at initiation and there is no
       server-side initiate route to validate it. sub_accounts is in
       ALLOWED_TABLES, so one deleted between payment and webhook is enough.

       So: resolve it against this investor, and fall back to their own wallet
       when it does not resolve. Refusing outright would be worse — the money
       has already been taken, and a deposit with nowhere to go is not
       something to discover later from a support ticket. */
    let creditedTo = 'investor';
    let routingNote = null;

    /* NOTHING MOVES FOR A HELD DEPOSIT. Not the wallet, not a sub-account's,
       not the routing note — the row keeps the sub_account_id it was paid
       for, and release resolves the destination then, the same way this
       does. Returning early here rather than wrapping each statement in a
       condition: a credit path with `if (!held)` scattered through it is a
       credit path where one of them will eventually be missed. */
    if (held) {
      await client.query('COMMIT');
      console.warn(`[payments] ${reference}: R${amount} HELD for AML review `
                   + `(${verdict.reason}) — investor ${investorId} not credited`);
      await aml.raiseTicket(pool, {
        investorId, amount, reference, reason: verdict.reason, held: true,
      }).catch(e => console.error('[aml] could not raise the ticket:', e.message));

      await audit.log({
        actorEmail: 'system',
        action: 'payment.held_for_aml',
        entityType: 'transactions',
        entityId: reference,
        description: `R${amount} received from ${investorId} and HELD: ${verdict.reason}. `
                   + 'Not credited to any wallet. Awaiting release or rejection.',
      }).catch(() => {});

      /* The client is told, because the alternative is a payment that has
         left their card and appears nowhere. */
      Promise.resolve().then(() =>
        emailService.sendDepositUnderReview
          ? emailService.sendDepositUnderReview(investor, amount, reference)
          : null
      ).catch(e => console.error('[payments] review email error:', e.message));

      return { alreadyProcessed: false, held: true, amount, investorId,
               reason: verdict.reason, subAccountId: null };
    }

    if (subAccountId) {
      const { rows: [sa] } = await client.query(
        `SELECT id, name FROM sub_accounts
          WHERE id = $1 AND parent_investor_id = $2 AND COALESCE(status, '') <> 'closed'
          FOR UPDATE`,
        [subAccountId, investorId]
      );
      if (sa) {
        creditedTo = 'sub_account';
        creditedSubAccountId = sa.id;
      } else {
        routingNote = `sub-account ${subAccountId} did not resolve for ${investorId} — ` +
                      'credited to the main wallet instead';
        console.warn(`[payments] ${reference}: ${routingNote}`);
      }
    }

    /* rowCount on both branches. A credit that applied to nothing must not
       reach COMMIT looking like one that worked. */
    const credit = creditedTo === 'sub_account'
      ? await client.query(
          'UPDATE sub_accounts SET wallet_balance = wallet_balance + $1, updated_at = NOW() WHERE id = $2',
          [parseFloat(amount), subAccountId])
      : await client.query(
          'UPDATE investors SET wallet_balance = wallet_balance + $1, updated_at = NOW() WHERE id = $2',
          [parseFloat(amount), investorId]);

    if (!credit.rowCount) {
      await client.query('ROLLBACK');
      throw new Error(
        `Deposit ${reference}: credit of R${amount} applied to no wallet ` +
        `(${creditedTo === 'sub_account' ? `sub-account ${subAccountId}` : `investor ${investorId}`}). ` +
        'Nothing was recorded — the payment needs to be credited by hand.');
    }

    /* If it was rerouted, say so on the row itself. The investor sees the
       money in their main wallet rather than the sub-account they chose, and
       the reason should be on the record rather than only in a log line. */
    if (routingNote) {
      /* Replace the description rather than append to it. It was written
         before the destination was known and says "credited to sub-account";
         appending would leave the row contradicting itself. */
      await client.query(
        `UPDATE transactions
            SET sub_account_id = NULL,
                description = $2
          WHERE reference = $1`,
        [reference,
         `Top-up via ${sourceLabel} — R${Number(amount).toLocaleString('en-ZA')} credited to wallet ` +
         '(routed to main wallet — the sub-account selected was not found on this account)']
      );
    }

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  // Email + SMS confirmation (non-blocking)
  Promise.resolve().then(async () => {
    let subAccount = null;
    if (creditedSubAccountId) {
      try {
        const saRes = await pool.query('SELECT name, sa_reference FROM sub_accounts WHERE id = $1', [creditedSubAccountId]);
        if (saRes.rows[0]) subAccount = { name: saRes.rows[0].name, reference: saRes.rows[0].sa_reference };
      } catch (_) {}
    }
    await Promise.all([
      emailService.sendDepositConfirmed(investor, amount, reference, 'Paystack', subAccount).catch(e => console.error('[payments] email error:', e.message)),
      smsService.sendDepositConfirmed(investor.phone, investor.first_name, amount).catch(e => console.error('[payments] sms error:', e.message)),
    ]);
  }).catch(() => {});

  // Audit trail
  await audit.log({
    actorEmail: actorEmail || investor.email,
    action: 'transaction.completed',
    entityType: 'transactions',
    entityId: reference,
    description: `Paystack deposit R${amount} credited to ${investorId}`,
  }).catch(() => {});

  console.log(`[payments] Credited R${amount} to ${creditedSubAccountId ? `sub-account ${creditedSubAccountId}` : `investor ${investorId}`}, ref: ${reference}`);
  return { alreadyProcessed: false, amount, investorId, subAccountId: creditedSubAccountId };
}

/* ──────────────────────────────────────────────────────────
   POST /api/payments/paystack/verify
   Called by the frontend after PaystackPop onSuccess fires.
   Verifies the reference with Paystack's API, then atomically
   credits the investor's wallet.
────────────────────────────────────────────────────────── */
router.post('/paystack/verify', requireAuth, async (req, res) => {
  const { reference, subAccountId } = req.body;
  /* A plain string, checked before it is sent anywhere. ["R"] reaches
     Paystack as R and the database as {"R"} — the same payment to one and a
     new reference to the other. */
  if (!paystackCredit.isReference(reference)) {
    return res.status(400).json({ error: 'reference is required' });
  }

  const investorId = req.user.investorId;
  if (!investorId) return res.status(400).json({ error: 'investorId is required' });

  const secretKey = (process.env.PAYSTACK_SECRET_KEY || '').trim();

  if (!secretKey) {
    console.error('[payments] PAYSTACK_SECRET_KEY not set — rejecting payment verification request');
    return res.status(503).json({ error: 'Payment verification is unavailable. Please contact support.' });
  }

  // Verify with Paystack REST API
  try {
    const psRes = await fetch(
      `https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`,
      { headers: { Authorization: `Bearer ${secretKey}` } }
    );
    const psData = await psRes.json();

    if (!psData.status || psData.data?.status !== 'success') {
      const psMsg = psData.message || '';
      const hint = psMsg.toLowerCase().includes('not found')
        ? ' — likely test/live key mismatch: PAYSTACK_PUBLIC_KEY and PAYSTACK_SECRET_KEY must both be from the same environment (both test or both live)'
        : '';
      console.error('[payments] Paystack verification failed:', JSON.stringify(psData), hint);
      return res.status(400).json({
        error: 'Payment not verified by Paystack',
        details: psMsg || 'Verification returned non-success status',
      });
    }

    /* What this payment may credit. Never more than Paystack says was paid:
       the "wallet_credit" in the metadata is a note the browser wrote, and
       it used to be believed outright. */
    const charge = paystackCredit.creditFor(psData.data);
    if (!charge.ok) {
      console.warn(`[payments] ${reference}: verified with Paystack but not creditable — ${charge.reason}`);
      return res.status(400).json({ error: 'Payment not verified by Paystack', details: charge.reason });
    }
    if (charge.capped) {
      console.warn(`[payments] ${charge.reference}: metadata asked for R${charge.asked} on a payment of R${charge.paid} — crediting R${charge.amount}`);
    }
    /* Whose payment it is. A payment that names an account is that
       account's: asking to verify somebody else's reference used to "find it
       already processed" and then save THEIR card against the caller. */
    if (charge.owner && charge.owner !== String(investorId)) {
      console.warn(`[payments] ${charge.reference}: ${investorId} asked to verify a payment made for ${charge.owner} — refused`);
      return res.status(403).json({ error: 'That payment belongs to a different account.' });
    }

    /* The AML assessment happens INSIDE creditWallet now, before the money
       moves, and a flagged deposit is held rather than credited. The
       fire-and-forget call that used to sit here raised the ticket after
       the wallet had already been credited.

       Recorded under Paystack's own reference, not the caller's spelling of
       it: one payment, one reference, one credit. */
    const result = await creditWallet(investorId, charge.amount, charge.reference, req.user?.email, 'paystack', subAccountId || null, actorFromRequest(req));

    // Save reusable authorization code for future auto top-ups
    let authSaved = false;
    const auth = psData.data?.authorization;
    /* Only for a payment that named this account AND is on this account's
       ledger. A saved card is charged without its owner present; it is
       stored for nobody but whoever paid with it. */
    const { rows: [ledgerRow] } = await pool.query(
      'SELECT investor_id FROM transactions WHERE reference = $1', [charge.reference]);
    const cardIsTheirs = charge.owner === String(investorId)
      && !!ledgerRow && String(ledgerRow.investor_id) === String(investorId);
    if (cardIsTheirs && auth?.reusable && auth?.authorization_code && psData.data?.customer?.email) {
      try {
        await pool.query(
          `INSERT INTO paystack_authorizations
             (investor_id, authorization_code, email, card_type, last4, exp_month, exp_year, bank, channel, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,NOW())
           ON CONFLICT (investor_id) DO UPDATE SET
             authorization_code=$2, email=$3, card_type=$4, last4=$5,
             exp_month=$6, exp_year=$7, bank=$8, channel=$9, updated_at=NOW()`,
          [investorId, auth.authorization_code, psData.data.customer.email,
           auth.card_type, auth.last4, auth.exp_month, auth.exp_year, auth.bank, auth.channel]
        );
        authSaved = true;
      } catch (e) {
        console.warn('[payments] Could not save Paystack authorization:', e.message);
      }
    }

    return res.json({ success: true, verified: true, authSaved, ...result });

  } catch (err) {
    console.error('[payments] Paystack verify error:', err.message);
    return res.status(500).json({ error: 'Payment verification failed.' });
  }
});

/* ──────────────────────────────────────────────────────────
   POST /api/payments/paystack/webhook
   Paystack sends this server-to-server for every charge.success.
   This is the reliable backup path — fires even if the browser
   crashed or onSuccess didn't complete.
   No auth required (uses HMAC signature verification instead).
────────────────────────────────────────────────────────── */
router.post('/paystack/webhook', async (req, res) => {
  const secretKey = (process.env.PAYSTACK_SECRET_KEY || '').trim();
  if (!secretKey) {
    console.error('[payments] PAYSTACK_SECRET_KEY not set — rejecting webhook');
    return res.status(500).json({ error: 'Webhook verification unavailable' });
  }

  if (!req.rawBody) {
    console.error('[payments] rawBody missing — HMAC verification failed');
    return res.status(400).json({ error: 'Signature verification failed' });
  }
  // Verify HMAC-SHA512 signature using the raw body (captured in server/index.js middleware)
  const expectedSig = crypto.createHmac('sha512', secretKey).update(req.rawBody).digest('hex');
  if (expectedSig !== req.headers['x-paystack-signature']) {
    console.warn('[payments/webhook] Invalid Paystack signature — ignoring');
    /* Somebody other than Paystack is telling us a payment was made. */
    require('../services/attackAlerts').flag(res, 'forged_webhook');
    return res.status(400).json({ error: 'Invalid signature' });
  }

  // Acknowledge immediately — Paystack requires a 200 within 5 seconds
  res.sendStatus(200);

  const { event, data } = req.body;

  /* MONEY GOING THE OTHER WAY.

     This handler used to be `if (event !== 'charge.success') return;` — so a
     dispute, a refund or a reversal was dropped on the floor while Paystack
     took the money back from us and the client's wallet went on showing the
     credit. Automatic collection made that likely rather than rare: a card
     charged every month without the client present is the exact pattern
     that produces "I do not recognise this debit". */
  if (reversals.REVERSING_EVENTS[event]) {
    reversals.record({ event, data }).catch(err =>
      incidents.report(err, {
        source: 'paystack:webhook', severity: 'critical',
        details: { event, reference: data?.reference } }));
    return;
  }

  if (event !== 'charge.success') return;

  /* The signature proves Paystack sent this. It does not make the metadata
     true: that is the browser's note, echoed back. The same rule as the
     browser's return — the amount paid is the ceiling, and nothing negative,
     non-numeric or in another currency is a credit. */
  const charge = paystackCredit.creditFor(data);
  if (!charge.ok) {
    console.warn(`[payments/webhook] charge.success not creditable — ${charge.reason}, ref:`, data?.reference);
    return;
  }
  const reference    = charge.reference;
  const investorId   = charge.owner;
  const creditAmt    = charge.amount;
  const subAccountId = charge.subAccountId;
  if (charge.capped) {
    console.warn(`[payments/webhook] ${reference}: metadata asked for R${charge.asked} on a payment of R${charge.paid} — crediting R${creditAmt}`);
  }

  if (!investorId) {
    console.warn('[payments/webhook] No investor_id in metadata, ref:', reference);
    return;
  }

  try {
    const result = await creditWallet(investorId, creditAmt, reference, null, 'webhook', subAccountId);
    if (!result.alreadyProcessed && !result.held) {
      console.log(`[payments/webhook] charge.success — credited R${creditAmt} to ${investorId}`);
    }
  } catch (err) {
    /* Last line of defence for a payment the customer has already made. Paystack
       has taken their money and this is the path that credits it; if it throws
       here the money is gone from their card and absent from their wallet, and
       nothing retries once Paystack stops. It used to end at console.error, so a
       failure was invisible unless somebody happened to be tailing Railway logs
       at that moment. Persist it where it can be found, with enough detail to
       credit by hand. */
    console.error('[payments/webhook] creditWallet FAILED — customer charged, wallet NOT credited:',
      { reference, investorId, creditAmt, error: err.message });
    audit.log({
      actorEmail:  'system',
      action:      'payment.webhook_credit_failed',
      entityType:  'transactions',
      entityId:    reference,
      description: `Paystack charge.success could not be credited. Investor ${investorId}, `
                 + `R${creditAmt}, ref ${reference}. Reason: ${err.message}. `
                 + `Customer has been charged — credit manually after confirming no duplicate.`,
    }).catch(e => console.error('[payments/webhook] audit write failed:', e.message));
  }
});

/* ──────────────────────────────────────────────────────────
   GET /api/payments/paystack/reconcile?from=YYYY-MM-DD&to=YYYY-MM-DD[&format=csv]

   Every successful card charge Paystack has for the period, set against
   the wallet credit recorded for it. Reads both; changes neither. See
   services/cardCreditAudit.js for what it looks for and why it exists.

   Admin and director only: it names clients and what they paid.
────────────────────────────────────────────────────────── */
router.get('/paystack/reconcile', requireAuth, requireRole('admin', 'director'), async (req, res) => {
  const reconcile = require('../services/cardCreditAudit');
  try {
    const report = await reconcile.reconcile({
      db: pool,
      from: req.query.from, to: req.query.to,
      secretKey: (process.env.PAYSTACK_SECRET_KEY || '').trim(),
    });
    if (report.error) return res.status(400).json({ error: report.error });

    await audit.log({
      actorId: req.user && req.user.id, actorEmail: req.user && req.user.email, actorRole: req.user && req.user.role,
      action: 'payments.reconciled', entityType: 'transactions', entityId: `${report.period.from}..${report.period.to}`,
      description: `Card payments reconciled against Paystack for ${report.period.from} to ${report.period.to}: `
        + `${report.totals.credits} credit(s), ${report.totals.charges} charge(s), ${report.wrong} that need looking at.`,
    }).catch(() => {});

    if (String(req.query.format || '') === 'csv') {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition',
        `attachment; filename="card-payment-reconciliation-${report.period.from}-to-${report.period.to}.csv"`);
      return res.send('\ufeff' + reconcile.toCSV(report));
    }
    return res.json(report);
  } catch (err) {
    console.error('[payments] reconciliation failed:', err.message);
    /* Paystack refusing to answer is said as that, so nobody reads an empty
       report as a clean one. */
    return res.status(err.paystack ? 502 : 500).json({
      error: err.paystack ? err.message : 'The reconciliation could not be run.' });
  }
});

/* ──────────────────────────────────────────────────────────
   POST /api/payments/ozow-hash
   Generates the server-side Ozow SHA-512 HashCheck.
   (Unchanged from previous implementation)
────────────────────────────────────────────────────────── */
router.post('/ozow-hash', requireAuth, (req, res) => {
  const siteCode   = (process.env.OZOW_SITE_CODE   || '').trim();
  const privateKey = (process.env.OZOW_PRIVATE_KEY || '').trim();
  // IsTest is server-controlled — set OZOW_IS_TEST=true in env for sandbox
  const isTestEnv  = (process.env.OZOW_IS_TEST || 'false').trim().toLowerCase() === 'true' ? 'true' : 'false';

  if (!siteCode)   return res.status(503).json({ error: 'OZOW_SITE_CODE not configured. Set it in Railway → Variables.' });
  if (!privateKey) return res.status(503).json({ error: 'OZOW_PRIVATE_KEY not configured. Set it in Railway → Variables (use the Private Key, NOT the API Key).' });

  const {
    countryCode  = 'ZA',
    currencyCode = 'ZAR',
    amount,
    transactionRef,
    bankRef    = '',
    notifyUrl  = '',
    cancelUrl  = '',
    errorUrl   = '',
    successUrl,
  } = req.body;

  if (!amount || !transactionRef || !successUrl)
    return res.status(400).json({ error: 'amount, transactionRef and successUrl are required.' });

  const lc = v => String(v).toLowerCase();
  // notifyUrl is optional but MUST be in the hash when provided (Ozow spec §3.2)
  const hashParts = [
    lc(siteCode), lc(countryCode), lc(currencyCode),
    lc(amount), lc(transactionRef), lc(bankRef),
  ];
  if (notifyUrl) hashParts.push(lc(notifyUrl));
  hashParts.push(lc(cancelUrl), lc(errorUrl), lc(successUrl), isTestEnv);
  const payload = hashParts.join('') + privateKey;

  const hash = crypto.createHash('sha512').update(payload).digest('hex').toLowerCase();

  console.log('[Ozow] hash — ref:', transactionRef, 'siteCode:', siteCode,
    'isTest:', isTestEnv, 'pkLen:', privateKey.length, 'payloadLen:', hashParts.join('').length);
  return res.json({ hash, siteCode, isTest: isTestEnv });
});

/* ──────────────────────────────────────────────────────────
   GET  /api/payments/topup-card   — return saved Paystack card
   DELETE /api/payments/topup-card — remove saved card + disable auto top-up
────────────────────────────────────────────────────────── */
router.get('/topup-card', requireAuth, async (req, res) => {
  try {
    const investorId = req.user.investorId;
    if (!investorId) return res.status(400).json({ error: 'investorId required' });
    const { rows } = await pool.query(
      `SELECT card_type, last4, exp_month, exp_year, bank, channel, created_at
       FROM paystack_authorizations WHERE investor_id = $1`,
      [investorId]
    );
    res.json({ card: rows[0] || null });
  } catch (err) {
    console.error('[payments]', err);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

router.delete('/topup-card', requireAuth, async (req, res) => {
  try {
    const investorId = req.user.investorId;
    if (!investorId) return res.status(400).json({ error: 'investorId required' });
    await pool.query('DELETE FROM paystack_authorizations WHERE investor_id = $1', [investorId]);
    await pool.query(
      `UPDATE investors SET auto_topup_enabled=false, auto_topup_amount=NULL, auto_topup_day=1, updated_at=NOW()
       WHERE id=$1`,
      [investorId]
    );
    res.json({ success: true });
  } catch (err) {
    console.error('[payments]', err);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

/* ──────────────────────────────────────────────────────────
   GET  /api/payments/auto-topup  — return current settings
   POST /api/payments/auto-topup  — save settings
────────────────────────────────────────────────────────── */
router.get('/auto-topup', requireAuth, async (req, res) => {
  try {
    const investorId = req.user.investorId;
    if (!investorId) return res.status(400).json({ error: 'investorId required' });
    const { rows } = await pool.query(
      `SELECT auto_topup_enabled, auto_topup_amount, auto_topup_day,
              auto_topup_prompt_dismissed_at
         FROM investors WHERE id=$1`,
      [investorId]
    );
    res.json(rows[0] || {
      auto_topup_enabled: false, auto_topup_amount: null, auto_topup_day: 1,
      auto_topup_prompt_dismissed_at: null,
    });
  } catch (err) {
    console.error('[payments]', err);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

router.post('/auto-topup', requireAuth, async (req, res) => {
  try {
    const investorId = req.user.investorId;
    if (!investorId) return res.status(400).json({ error: 'investorId required' });

    const { enabled, amount, day } = req.body;
    const amountNum = paystackCredit.round2(parseFloat(amount));
    const dayNum    = parseInt(day, 10);

    if (enabled) {
      if (!Number.isFinite(amountNum) || amountNum < 50) return res.status(400).json({ error: 'Minimum auto top-up amount is R50' });
      if (!dayNum || dayNum < 1 || dayNum > 31) return res.status(400).json({ error: 'Day must be between 1 and 31' });

      // Require saved card to enable
      const { rows } = await pool.query(
        'SELECT id FROM paystack_authorizations WHERE investor_id=$1', [investorId]
      );
      if (!rows.length) return res.status(400).json({ error: 'No saved card found. Complete a Paystack top-up first to save your card.' });
    }

    await pool.query(
      `UPDATE investors SET
         auto_topup_enabled=$1, auto_topup_amount=$2, auto_topup_day=$3, updated_at=NOW()
       WHERE id=$4`,
      [!!enabled, enabled ? amountNum : null, enabled ? dayNum : 1, investorId]
    );
    res.json({ success: true });
  } catch (err) {
    console.error('[payments]', err);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

/* ──────────────────────────────────────────────────────────
   POST /api/payments/auto-topup/dismiss

   "Not now" on the offer made after a card top-up. Recorded so the offer
   can wait a while before being made again — a prompt that returns on every
   deposit is a prompt people learn to dismiss without reading, and then it
   is worth nothing on the one occasion they would have said yes.

   The server stamps the time. A client-supplied timestamp could be set into
   the future to silence the offer for ever, which is not the client's call
   to make silently.
────────────────────────────────────────────────────────── */
router.post('/auto-topup/dismiss', requireAuth, async (req, res) => {
  try {
    const investorId = req.user.investorId;
    if (!investorId) return res.status(400).json({ error: 'investorId required' });
    await pool.query(
      `UPDATE investors SET auto_topup_prompt_dismissed_at = NOW(), updated_at = NOW()
        WHERE id = $1`, [investorId]);
    res.json({ success: true });
  } catch (err) {
    console.error('[payments]', err);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

/* ──────────────────────────────────────────────────────────
   POST /api/payments/wallet-transfer
   Transfer funds from the investor's main wallet to a sub-account wallet.
   Both sides recorded in transactions; entire operation is atomic.
────────────────────────────────────────────────────────── */
router.post('/wallet-transfer', requireAuth, async (req, res) => {
  try {
    const investorId = req.user.investorId;
    if (!investorId) return res.status(400).json({ error: 'investorId required' });

    const { sub_account_id, amount } = req.body;
    /* Whole cents. R10,004 moved between two balances is not R10,00 on
       both sides once each has been rounded on its own. */
    const amountNum = paystackCredit.round2(parseFloat(amount));
    if (!sub_account_id) return res.status(400).json({ error: 'sub_account_id required' });
    if (!Number.isFinite(amountNum) || amountNum < 10) return res.status(400).json({ error: 'Minimum transfer is R10' });

    // Verify sub-account belongs to this investor and is active
    const { rows: saRows } = await pool.query(
      `SELECT id, name FROM sub_accounts WHERE id=$1 AND parent_investor_id=$2 AND status='active'`,
      [sub_account_id, investorId]
    );
    if (!saRows.length) return res.status(404).json({ error: 'Sub-account not found' });

    const saName    = saRows[0].name;
    const reference = `WT-${Date.now()}-${investorId.replace(/[^A-Z0-9]/gi, '').slice(0, 8).toUpperCase()}`;

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      // Debit parent wallet atomically — fails if balance insufficient
      const { rowCount } = await client.query(
        `UPDATE investors SET wallet_balance = wallet_balance - $1, updated_at=NOW()
         WHERE id=$2 AND wallet_balance >= $1`,
        [amountNum, investorId]
      );
      if (!rowCount) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: 'Insufficient wallet balance' });
      }

      /* Credit the sub-account — and check it landed. The debit above is
         guarded by rowCount; this was not, so a sub-account deleted between
         the ownership check earlier in this route and this statement would
         take the money out of the investor's wallet and put it nowhere. The
         ownership SELECT is not FOR UPDATE, so that window is real. */
      const { rowCount: credited } = await client.query(
        `UPDATE sub_accounts SET wallet_balance = wallet_balance + $1, updated_at=NOW() WHERE id=$2`,
        [amountNum, sub_account_id]
      );
      if (!credited) {
        await client.query('ROLLBACK');
        return res.status(409).json({
          error: 'That sub-account is no longer available. Nothing was transferred.' });
      }

      // Debit transaction for parent wallet
      await recordTransaction(client, {
        investorId, type: 'transfer_out', amount: amountNum, reference,
        description: `Wallet transfer to ${saName}`,
      }, actorFromRequest(req));

      // Credit transaction linked to sub-account
      await recordTransaction(client, {
        investorId, type: 'transfer_in', amount: amountNum,
        reference: reference + '-IN', subAccountId: sub_account_id,
        description: `Wallet transfer from main account to ${saName}`,
      }, actorFromRequest(req));

      await client.query('COMMIT');
      console.log(`[wallet-transfer] R${amountNum} from investor ${investorId} → sub-account ${sub_account_id} (${saName}), ref: ${reference}`);
      res.json({ success: true, reference });
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  } catch (err) {
    console.error('[wallet-transfer]', err.message);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

module.exports = router;
/* Exposed for tests. A router is a function, so this rides along without
   changing how the module is mounted — and it means the deposit-routing check
   drives the shipped helper rather than a transcription of it, which is where
   a test quietly stops describing the code. */
module.exports.creditWallet = creditWallet;
