/* ═══════════════════════════════════════════════════════════
   What a Paystack charge is allowed to credit, and to whom.

   Found in the review that followed the attack of 13 December 2026. The
   card-payment path had the same fault as the table API in a different
   place: it believed what the browser told it.

   A top-up is started in the client's browser, which hands Paystack the
   amount to charge and, beside it, a note for us — metadata.wallet_credit,
   "credit this much", and metadata.investor_id, "to this account". Paystack
   charges the card and echoes the note back untouched, in its verify answer
   and in its signed webhook. The server read the credit off the NOTE:

       Number(metadata.wallet_credit) || amount / 100

   and never compared it with the amount. So:

     - pay R1 with a note saying 49 999, and the wallet was credited R49 999;
     - pay R1 with a note naming another client and MINUS 40 000, and their
       wallet was debited — the webhook took the account from the note too,
       and nothing checked the sign;
     - send the reference of one real payment as ["R"], then [["R"]], and
       each was a "new" reference to the ledger's unique index while still
       the same payment to Paystack: one charge, credited again and again;
     - ask to verify the reference of SOMEBODY ELSE'S charge — the monthly
       ones have guessable references — and their saved card was stored
       against the caller's account, to be charged by the caller's own
       auto top-up.

   The webhook's signature was valid every time. It proves Paystack sent the
   message; it does not make the browser's note true.

   THE RULE NOW, for the browser's return and the webhook alike:

     - The amount Paystack says it took is the ceiling. The note may ask for
       less — that is how the gateway fee is carried — and never for more.
     - Rand, successful, and more than nothing. A negative or non-numeric
       credit is not a credit.
     - The reference is the one in Paystack's answer, a plain string, and
       that is what goes in the ledger: one payment, one reference.
     - A payment whose note names an account belongs to that account. The
       browser's return cannot claim another account's payment, and a card
       is only saved for the account its own payment named.
   ═══════════════════════════════════════════════════════════ */
'use strict';

const round2 = n => Math.round((Number(n) || 0) * 100) / 100;

/* A reference as Paystack issues and accepts them. Refused before it is sent
   anywhere: an array or an object here is how one payment became many. */
const REFERENCE = /^[A-Za-z0-9._=\-]{4,100}$/;
const isReference = v => typeof v === 'string' && REFERENCE.test(v);

/**
 * @param data  the `data` object of a Paystack verify response or of a
 *              charge.success webhook
 * @returns {{ok:true, amount:number, paid:number, reference:string, owner:string|null, capped:boolean}
 *          |{ok:false, reason:string}}
 */
function creditFor(data) {
  if (!data || typeof data !== 'object') return { ok: false, reason: 'no payment data' };
  if (data.status !== undefined && data.status !== 'success') return { ok: false, reason: `payment status is ${data.status}` };
  if (!isReference(data.reference)) return { ok: false, reason: 'the payment carries no usable reference' };

  const currency = String(data.currency || 'ZAR').toUpperCase();
  if (currency !== 'ZAR') return { ok: false, reason: `paid in ${currency}, not rand` };

  /* What was actually taken from the card, in cents. */
  const cents = Number(data.amount);
  if (!Number.isFinite(cents) || !(cents > 0)) return { ok: false, reason: 'the payment has no positive amount' };
  const paid = round2(cents / 100);

  const meta  = (data.metadata && typeof data.metadata === 'object') ? data.metadata : {};
  const asked = Number(meta.wallet_credit);
  /* The note is honoured only where it asks for no more than was paid.
     Anything else — more, negative, zero, not a number — and the credit is
     what was paid, which is the most this payment can be worth. */
  const honoured = Number.isFinite(asked) && asked > 0 && asked <= paid;
  const amount   = honoured ? round2(asked) : paid;
  if (!(amount > 0)) return { ok: false, reason: 'nothing to credit' };

  const owner = (meta.investor_id === undefined || meta.investor_id === null || meta.investor_id === '')
    ? null : String(meta.investor_id);
  const sub = (meta.sub_account_id === undefined || meta.sub_account_id === null || meta.sub_account_id === '')
    ? null : String(meta.sub_account_id);

  return {
    ok: true, amount, paid, reference: data.reference, owner, subAccountId: sub,
    /* True when the note asked for something it could not have. Worth a
       line in the log: it does not happen by accident. */
    capped: Number.isFinite(asked) && asked !== 0 && !honoured,
    asked: Number.isFinite(asked) ? asked : null,
  };
}

module.exports = { creditFor, isReference, round2 };
