/* ═══════════════════════════════════════════════════════════════════════
   Can this address receive mail?

   On 30 December 2026 one source opened three accounts on production in an
   hour, each under an address at example.com — a domain reserved so that
   nobody can ever own a mailbox on it — and used the sessions they came
   with to test every staff route on the platform for four and a half hours.
   The sign-up form asked only that an address LOOKED like one.

   Three questions, cheapest first. A no to any of them refuses the sign-up
   before anything is written:

     1. Is the domain one that exists so that it can never be real?
        example.com, anything under .test, .invalid, .example, .localhost.
     2. Is it a throwaway inbox — one made to be used once and abandoned?
        Statements, withdrawal notices and the password reset all go to this
        address for years.
     3. Does the domain accept mail at all? Asked of the DNS: a mail
        exchanger, or failing that an address record (a domain with no MX
        takes mail on its own address — RFC 5321 §5.1). A domain that
        publishes a "null MX" has said in so many words that it takes none.

   WHEN THE DNS CANNOT BE ASKED, THE ANSWER IS YES. A timeout or a resolver
   error is not evidence about the address, and turning a real client away
   because a lookup stalled is worse than letting a bad address through to
   the next gate — which is that the account does nothing until a link sent
   to the address has been opened (services/emailConfirm).

   This is not proof that the mailbox exists: only the confirmation link is.
   It is what stops an address that cannot possibly be confirmed from ever
   becoming a row.
   ═══════════════════════════════════════════════════════════════════════ */
'use strict';

const dns = require('dns');

const LOOKUP_TIMEOUT_MS = 2500;

/* Reserved by RFC 2606 / RFC 6761 / RFC 6762, or private by convention. A
   name under one of these resolves nowhere on the public internet. */
const RESERVED_TLDS = new Set(['test', 'example', 'invalid', 'localhost', 'local',
                               'internal', 'lan', 'home', 'corp', 'onion']);
const RESERVED_DOMAINS = ['example.com', 'example.net', 'example.org'];

/* Inboxes made to be thrown away. Not every one there is — the list is the
   ones a person finds on the first page of a search — and it does not need
   to be: the confirmation link is the real test, and this only saves a
   client's record being opened for somebody who has said, by their choice of
   address, that they do not mean to be reachable. Matched with subdomains. */
const THROWAWAY = [
  '10minutemail.com', '10minutemail.net', '20minutemail.com', '33mail.com',
  'anonaddy.me', 'burnermail.io', 'byom.de', 'discard.email', 'discardmail.com',
  'dispostable.com', 'dropmail.me', 'emailondeck.com', 'emailfake.com',
  'fakeinbox.com', 'fakemail.net', 'fakemailgenerator.com', 'getairmail.com',
  'getnada.com', 'guerrillamail.biz', 'guerrillamail.com', 'guerrillamail.de',
  'guerrillamail.info', 'guerrillamail.net', 'guerrillamail.org', 'guerrillamailblock.com',
  'grr.la', 'harakirimail.com', 'inboxkitten.com', 'jetable.org', 'mail-temp.com',
  'mailcatch.com', 'maildrop.cc', 'mailinator.com', 'mailinator.net', 'mailnesia.com',
  'mailsac.com', 'mailtemp.net', 'mintemail.com', 'moakt.com', 'mohmal.com',
  'mytemp.email', 'nada.email', 'pokemail.net', 'sharklasers.com', 'spam4.me',
  'spamgourmet.com', 'temp-mail.io', 'temp-mail.org', 'tempail.com', 'tempinbox.com',
  'tempmail.com', 'tempmail.dev', 'tempmail.net', 'tempmailo.com', 'tempr.email',
  'throwawaymail.com', 'tmpmail.net', 'tmpmail.org', 'trashmail.com', 'trashmail.de',
  'trashmail.net', 'yopmail.com', 'yopmail.fr', 'yopmail.net',
];

const under = (domain, list) => list.some(d => domain === d || domain.endsWith('.' + d));

const UNREACHABLE = 'That email address cannot receive mail. Please check it for a typing mistake, or use a different address.';
const NOT_PERMANENT = 'Please use a permanent email address. Your statements and security notices are sent to it.';

function domainOf(email) {
  const s = String(email == null ? '' : email).trim().toLowerCase();
  const at = s.lastIndexOf('@');
  return at < 1 ? '' : s.slice(at + 1).replace(/\.$/, '');
}

/* The part that needs no network. Returns a refusal, or null. */
function refusalByName(email) {
  const domain = domainOf(email);
  if (!domain || !domain.includes('.')) return { ok: false, reason: 'reserved', error: UNREACHABLE };
  const tld = domain.slice(domain.lastIndexOf('.') + 1);
  if (RESERVED_TLDS.has(tld) || under(domain, RESERVED_DOMAINS)) {
    return { ok: false, reason: 'reserved', error: UNREACHABLE };
  }
  if (under(domain, THROWAWAY)) return { ok: false, reason: 'throwaway', error: NOT_PERMANENT };
  return null;
}

/* ─── The DNS ──────────────────────────────────────────────────────────── */

function systemResolver() {
  const r = new dns.promises.Resolver({ timeout: LOOKUP_TIMEOUT_MS, tries: 1 });
  return {
    mx:   domain => r.resolveMx(domain),
    host: async domain => {
      const found = await Promise.allSettled([r.resolve4(domain), r.resolve6(domain)]);
      const hit = found.find(f => f.status === 'fulfilled' && f.value && f.value.length);
      if (hit) return hit.value;
      /* Both failed: "no such name" from either is the answer; anything else
         is a lookup that did not finish and must not be read as a no. */
      const gone = found.every(f => f.status === 'fulfilled'
        || ['ENOTFOUND', 'ENODATA'].includes(f.reason && f.reason.code));
      if (gone) return [];
      throw found.find(f => f.status === 'rejected').reason;
    },
  };
}

/* ─── For the checks ───────────────────────────────────────────────────────
   The suite has no DNS to ask and must not depend on one, and its fixtures
   live under example.test precisely because nobody can own a mailbox there —
   which is the first thing this file refuses. So a check may hand in a
   resolver, and may name the domains its own fixtures use as reachable.

   Nothing a request carries reaches this: it is a function, called by a
   script. check-signup-hardening fails if anything under server/ outside
   the check scripts calls it. */
let resolver = null;
let checkDomains = null;
function forChecks({ resolver: r, reachable } = {}) {
  resolver = r || null;
  checkDomains = Array.isArray(reachable) && reachable.length
    ? reachable.map(d => String(d).toLowerCase()) : null;
}

const NO_SUCH = new Set(['ENOTFOUND', 'ENODATA']);

function withTimeout(promise) {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error('lookup timed out'), { code: 'ETIMEOUT' })),
                       LOOKUP_TIMEOUT_MS + 500);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

/* true: takes mail. false: demonstrably does not. null: could not be asked. */
async function domainTakesMail(domain) {
  const r = resolver || systemResolver();
  let noMx = false;
  try {
    const records = await withTimeout(Promise.resolve().then(() => r.mx(domain)));
    const real = (records || []).filter(x => x && x.exchange && x.exchange !== '.');
    if (real.length) return true;
    /* Records, and every one of them the null exchanger: RFC 7505, "this
       domain accepts no mail". Nothing further to ask. */
    if ((records || []).length) return false;
    noMx = true;
  } catch (err) {
    if (!NO_SUCH.has(err && err.code)) return null;
    /* ENOTFOUND is "no such domain" and ENODATA is "a domain, with no MX" —
       resolvers do not agree on which they say, so both go on to the
       address lookup, which settles it either way. */
    noMx = true;
  }
  if (!noMx) return null;
  try {
    const hosts = await withTimeout(Promise.resolve().then(() => r.host(domain)));
    return !!(hosts && hosts.length);
  } catch (err) {
    return NO_SUCH.has(err && err.code) ? false : null;
  }
}

/* { ok: true } or { ok: false, reason, error }. Never throws. */
async function check(email) {
  if (checkDomains && under(domainOf(email), checkDomains)) return { ok: true, looked: false };
  const named = refusalByName(email);
  if (named) return named;
  let takes = null;
  try { takes = await domainTakesMail(domainOf(email)); }
  catch (err) { takes = null; }
  if (takes === false) return { ok: false, reason: 'no_mail', error: UNREACHABLE };
  if (takes === null) {
    console.warn(`[emailReach] could not look up ${domainOf(email)} — the address is let through to the confirmation link`);
  }
  return { ok: true, looked: takes === true };
}

module.exports = { check, refusalByName, domainOf, forChecks,
                   RESERVED_TLDS, RESERVED_DOMAINS, THROWAWAY, UNREACHABLE, NOT_PERMANENT };
