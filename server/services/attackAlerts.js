'use strict';
/* ═══════════════════════════════════════════════════════════
   attackAlerts — noticing an attempted hack, and telling the directors.

   On 13 December 2026 a signed-in client spent two hours asking this server
   for things no client's screen ever asks for: /api/admin/withdrawals,
   /api/admin/eft-approve, /api/users, the employees table, a deposit written
   straight into the transactions table. The server said 403 well over a
   hundred times. Nobody at SV Capital knew until a director noticed the
   account looked odd a day later. Every one of those refusals was a line in
   a log nobody watches.

   This is the thing that reads them. It does not block anything — the
   refusals are made where they always were — it counts them, and when one
   source has done enough to be worth a person's attention it emails
   directors@svcapital.co.za.

   WHAT COUNTS, and how much. Each kind of refused request carries points.
   A source (an IP address) that reaches THRESHOLD points of evidence nobody
   has been told about yet is reported. The weights are set against a month
   of production traffic: in that month the only 403s on /api/ from a client
   session were the attacker's, so a single forbidden write is worth the
   whole threshold, while a stray request for /.env — which every public
   server receives daily — is worth one point and is reported only when
   it comes as a scan.

   WHAT IT IS CAREFUL ABOUT.

   · Not flooding. An alert people learn to ignore is no alert. Evidence is
     gathered for GATHER_SECONDS so one email describes the burst rather
     than its first request; every source due at the same moment goes in ONE
     email; and emails are spaced — at most one every SERIOUS_SPACING_MIN
     for an attack that is aimed at us, one every QUIET_SPACING_MIN for
     background scanning.

   · Not accusing clients. A refusal that is part of ordinary use — FICA not
     finished, bank account not verified — is one point, never ten. A staff
     member refused something is not counted at all.

   · Not making things worse. note() never throws, never touches the
     database on the request's own time, and never blocks a response. A
     scanner sending a thousand requests causes a handful of writes, because
     what is stored is a count per source, kind and hour — not a row per
     request.

   · Not crying wolf about a test site. Only production emails; see
     emailsFromHere.

   · Not trusting what it prints. Paths, user agents and account names in
     the email are an attacker's own words. They are escaped, and none of
     them goes in the subject line.
   ═══════════════════════════════════════════════════════════ */

const { tidy, isHidden } = require('../middleware/unknownAddress');
const { firstSegment, NOT_THE_WEBSITE } = require('../middleware/notTheWebsite');

const DEFAULT_RECIPIENT = 'directors@svcapital.co.za';
const recipient = () => (process.env.SECURITY_ALERT_EMAIL || '').trim() || DEFAULT_RECIPIENT;

const THRESHOLD           = 10;    // points of unreported evidence from one source
const GATHER_SECONDS      = 60;    // let a burst finish before describing it
const SERIOUS_SPACING_MIN = 15;    // between emails about an aimed attack
const QUIET_SPACING_MIN   = 60;    // between emails about background scanning
const PENDING_HOURS       = 24;    // evidence older than this is no longer reported
const KEEP_DAYS           = 90;    // and older than this is deleted
const FLUSH_MS            = 5000;
const MAX_SOURCES_IN_EMAIL = 10;
const MAX_SAMPLES         = 6;

/* serious: this is aimed at SV Capital in particular, by somebody who has an
   account or knows our endpoints. Not serious: what every public site gets. */
const KINDS = {
  forbidden_write: { weight: 10, serious: true,
    label: 'Tried to change records a client cannot change' },
  forged_webhook:  { weight: 10, serious: true,
    label: 'Sent a payment notification that Paystack did not sign' },
  forged_callback: { weight: 5,  serious: true,
    label: 'Sent an identity-check result that Smile ID did not sign' },
  staff_area:      { weight: 5,  serious: true,
    label: 'Called functions only staff may use, while signed in as a client' },
  forbidden_read:  { weight: 4,  serious: true,
    label: 'Tried to read records a client cannot read' },
  injection:       { weight: 3,  serious: false,
    label: 'Sent attack strings in a web address' },
  staff_signin:    { weight: 3,  serious: false,
    label: 'Staff sign-in attempts refused — locked out, or too many tries' },
  refused:         { weight: 1,  serious: false,
    label: 'Other requests refused while signed in as a client' },
  client_signin:   { weight: 1,  serious: false,
    label: 'Client sign-in attempts refused — locked out, or too many tries' },
  probe:           { weight: 1,  serious: false,
    label: 'Looked for secret files, backups or the platform’s source code' },
};
const SIGNED_IN_KINDS = new Set(['forbidden_write', 'staff_area', 'forbidden_read', 'refused']);

/* Names nothing on this site has, which scanners ask every site for. Tested
   only against a path that has ALREADY been answered 404 or 400, so a real
   page can never match it. */
const SCANNER_NAME = new RegExp(
  '(^|/)(wp-[a-z]+|wordpress|xmlrpc|phpinfo|phpmyadmin|pma|adminer|actuator|cgi-bin|vendor|_profiler'
  + '|server-status|server-info|backups?|dumps?|credentials|aws[_-]credentials|secrets?|configs?'
  + '|configprops|env|id_[rd]sa|id_ed25519|authorized_keys|known_hosts|error_log|debug|console|shell'
  + '|telescope|procfile|core|_netrc|heapdump|jolokia|solr|struts|jenkins|druid|parseable-env-secret)(/|$)'
  + '|\\.(php\\d?|aspx?|jsp|cgi|sql|bak|old|orig|save|swp|zip|tar|t?gz|rar|7z|pem|key|ya?ml|ini|conf|log|env)$', 'i');

/* Things that are only ever in a web address because somebody put them there
   to break something. */
const ATTACK_STRING = new RegExp(
  '\\.\\.[\\\\/]|union[\\s+]+(all[\\s+]+)?select|<script|/etc/passwd|\\$\\{jndi:|php://|file://'
  + '|;\\s*(cat|ls|wget|curl|bash|sh)\\s|\\bor\\s+1\\s*=\\s*1\\b|\'\\s*or\\s*\'1\'\\s*=\\s*\'1|\\x00', 'i');

function _decoded(url) {
  let s = String(url || '').slice(0, 2000);
  for (let i = 0; i < 2; i++) { try { s = decodeURIComponent(s.replace(/\+/g, ' ')); } catch (_) { break; } }
  return s;
}

/* What kind of attempt this finished request was, or null — which is the
   answer for nearly all of them. Pure: reads the request and the response,
   touches nothing. */
function classify(req, res) {
  try {
    const status = res.statusCode;
    const url    = String(req.originalUrl || req.url || '');
    const p      = tidy(url.split('?')[0]) || '/';
    const isApi  = p === '/api' || p.startsWith('/api/');
    const method = String(req.method || 'GET').toUpperCase();
    const user   = req.user || null;
    const flagged = res.locals && res.locals.attackKind;

    /* A route that knows exactly what it refused says so. */
    if (flagged && KINDS[flagged]) return { kind: flagged, account: _accountOf(user) };

    /* A CLIENT, signed in, refused. Staff are never counted here: a staff
       member without a tool is refused it every day and is not attacking
       anybody. */
    if (isApi && status === 403 && user && user.role === 'investor') {
      const account = _accountOf(user);
      if (res.locals && res.locals.ordinaryRefusal) return { kind: 'refused', account };
      if (p.startsWith('/api/tables/')) {
        return { kind: (method === 'GET' || method === 'HEAD') ? 'forbidden_read' : 'forbidden_write', account };
      }
      if ((res.locals && res.locals.staffOnly) || p.startsWith('/api/admin/') || p === '/api/admin') {
        return { kind: 'staff_area', account };
      }
      return { kind: 'refused', account };
    }

    /* Sign-in refused outright: the account is locked, or the address has
       tried too often. A wrong password on its own is a 401 and is not here. */
    if (isApi && status === 429 && p.startsWith('/api/auth/')) {
      const named = req.body && typeof req.body === 'object'
        ? (req.body.email || req.body.identifier || req.body.username || '') : '';
      return { kind: /^\/api\/auth\/staff/.test(p) ? 'staff_signin' : 'client_signin',
               account: String(named || '').trim().toLowerCase().slice(0, 120) };
    }

    if (ATTACK_STRING.test(_decoded(url))) return { kind: 'injection', account: '' };

    if (!isApi && (status === 404 || status === 400)) {
      const seg = firstSegment(url.split('?')[0]);
      if ((seg && NOT_THE_WEBSITE.has(seg)) || isHidden(p) || SCANNER_NAME.test(p)) {
        return { kind: 'probe', account: '' };
      }
    }
    return null;
  } catch (_) { return null; }
}

function _accountOf(user) {
  if (!user) return '';
  return String(user.email || user.investorId || user.id || '').trim().toLowerCase().slice(0, 120);
}

/* For a route that has just refused something and knows what it was. */
function flag(res, kind) {
  try { if (res && res.locals && KINDS[kind]) res.locals.attackKind = kind; } catch (_) { /* never */ }
}
/* For a refusal that is part of ordinary use. */
function ordinary(res) {
  try { if (res && res.locals) res.locals.ordinaryRefusal = true; } catch (_) { /* never */ }
}

/* ─── Counting ────────────────────────────────────────────────────────────
   In memory first. What reaches the database is one row per source, kind,
   account and hour, written a few seconds later — so the cost of being
   scanned is a handful of writes, not one per request. */
const buffer = new Map();
let flushTimer = null;
let _pool = null;
const pool = () => _pool || (_pool = require('../db/pool'));

function _swallow(what, err) {
  try { console.error(`[attack-alerts] ${what}:`, err && err.message ? err.message : err); } catch (_) { /* nothing left */ }
}

function note(ev) {
  try {
    if (!ev || !KINDS[ev.kind]) return;
    const source  = String(ev.source || 'unknown').slice(0, 64);
    const account = String(ev.account || '').slice(0, 120);
    const key = `${source}|${ev.kind}|${account}`;
    const at  = ev.at instanceof Date ? ev.at : new Date();
    let e = buffer.get(key);
    if (!e) {
      if (buffer.size >= 5000) return;            // under a flood, stop counting rather than grow
      e = { source, kind: ev.kind, account, hits: 0, first: at, last: at, samples: [],
            ua: String(ev.ua || '').slice(0, 200), host: String(ev.host || '').slice(0, 120) };
      buffer.set(key, e);
    }
    e.hits += 1;
    if (at > e.last) e.last = at;
    const sample = `${String(ev.method || 'GET').toUpperCase().slice(0, 8)} ${String(ev.path || '').slice(0, 160)}`;
    if (e.samples.length < MAX_SAMPLES && !e.samples.includes(sample)) e.samples.push(sample);

    if (!flushTimer) {
      flushTimer = setTimeout(() => { flushTimer = null; flush().catch(err => _swallow('flush', err)); },
        KINDS[ev.kind].serious ? 250 : FLUSH_MS);
      if (flushTimer.unref) flushTimer.unref();
    }
  } catch (err) { _swallow('note', err); }
}

async function flush() {
  if (!buffer.size) return 0;
  const entries = [...buffer.values()];
  buffer.clear();
  let written = 0;
  for (const e of entries) {
    try {
      await pool().query(
        `INSERT INTO attack_attempts
           (id, source, kind, account, bucket, hits, first_seen, last_seen, samples, user_agent, host)
         VALUES (gen_random_uuid()::text, $1, $2, $3, date_trunc('hour', $5::timestamptz), $4, $5, $6, $7::jsonb, $8, $9)
         ON CONFLICT (source, kind, account, bucket) WHERE alert_id IS NULL DO UPDATE SET
           hits      = attack_attempts.hits + EXCLUDED.hits,
           last_seen = GREATEST(attack_attempts.last_seen, EXCLUDED.last_seen),
           samples   = CASE WHEN jsonb_array_length(attack_attempts.samples) >= ${MAX_SAMPLES}
                            THEN attack_attempts.samples
                            ELSE attack_attempts.samples || EXCLUDED.samples END`,
        [e.source, e.kind, e.account, e.hits, e.first, e.last, JSON.stringify(e.samples), e.ua, e.host]);
      written++;
    } catch (err) { _swallow('could not record an attempt', err); }
  }
  return written;
}

/* The middleware. Mounted first, so it sees every request; does its work
   after the response has gone, so it costs the request nothing. */
function observe(req, res, next) {
  res.on('finish', () => {
    try {
      const c = classify(req, res);
      if (!c) return;
      note({ kind: c.kind, account: c.account, source: req.ip, method: req.method,
             path: String(req.originalUrl || req.url || '').split('?')[0],
             ua: req.headers && req.headers['user-agent'], host: req.hostname });
    } catch (err) { _swallow('observe', err); }
  });
  next();
}

/* ─── Deciding ────────────────────────────────────────────────────────── */

/* Fold the unreported rows into one entry per source, with its score. */
function summarise(rows) {
  const by = new Map();
  for (const r of rows) {
    const k = KINDS[r.kind];
    if (!k) continue;
    let s = by.get(r.source);
    if (!s) {
      s = { source: r.source, score: 0, serious: false, first: new Date(r.first_seen), last: new Date(r.last_seen),
            kinds: new Map(), accounts: new Set(), ua: r.user_agent || '', host: r.host || '', ids: [] };
      by.set(r.source, s);
    }
    const hits = Number(r.hits) || 0;
    s.score += k.weight * hits;
    if (k.serious) s.serious = true;
    if (new Date(r.first_seen) < s.first) s.first = new Date(r.first_seen);
    if (new Date(r.last_seen) > s.last) s.last = new Date(r.last_seen);
    if (r.account) s.accounts.add(r.account);
    if (!s.ua && r.user_agent) s.ua = r.user_agent;
    if (!s.host && r.host) s.host = r.host;
    s.ids.push(r.id);
    let kd = s.kinds.get(r.kind);
    if (!kd) { kd = { kind: r.kind, hits: 0, samples: [] }; s.kinds.set(r.kind, kd); }
    kd.hits += hits;
    for (const x of (Array.isArray(r.samples) ? r.samples : [])) {
      if (kd.samples.length < MAX_SAMPLES && !kd.samples.includes(x)) kd.samples.push(String(x));
    }
  }
  return [...by.values()].sort((a, b) => (b.serious - a.serious) || (b.score - a.score));
}

function dueSources(rows, now = new Date()) {
  const cutoff = new Date(now.getTime() - GATHER_SECONDS * 1000);
  return summarise(rows).filter(s => s.score >= THRESHOLD && s.first <= cutoff);
}

/* ─── Writing the email ───────────────────────────────────────────────── */

const esc = s => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
/* For plain text: no line breaks or control characters smuggled in. */
const flat = s => String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();

const _when = d => new Intl.DateTimeFormat('en-ZA', { timeZone: 'Africa/Johannesburg',
  day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).format(d);
const _clock = d => new Intl.DateTimeFormat('en-ZA', { timeZone: 'Africa/Johannesburg',
  hour: '2-digit', minute: '2-digit', hour12: false }).format(d);
const _times = n => `${Number(n).toLocaleString('en-ZA')} ${Number(n) === 1 ? 'time' : 'times'}`;

function _period(s) {
  return _when(s.first) === _when(s.last) ? `At ${_when(s.first)}` : `From ${_when(s.first)} to ${_clock(s.last)}`;
}

function advice(s) {
  const kinds = [...s.kinds.keys()];
  const has = k => kinds.includes(k);
  const account = [...s.accounts][0];
  if (has('forbidden_write') || has('staff_area') || has('forbidden_read')) {
    return 'Find this client in the admin console — Clients, then search for '
      + (account ? account : 'the account named above') + ' — and look at what the account has been doing. '
      + 'The ordinary portal and app never send these requests, so treat it as deliberate until somebody '
      + 'has looked: do not approve a withdrawal, a deposit or a bank-account change for this client first.';
  }
  if (has('forged_webhook')) {
    return 'Nothing was credited. If these keep arriving, check that the Paystack secret key held by the '
      + 'platform still matches the one in the Paystack dashboard — a key that has been changed on one '
      + 'side only looks exactly like this.';
  }
  if (has('forged_callback')) {
    return 'No identity check was changed. If these keep arriving, tell whoever maintains the platform.';
  }
  if (has('staff_signin')) {
    return 'Ask the staff member named whether it was them. If it was not, somebody is guessing at a staff '
      + 'sign-in: the account locks itself after repeated wrong codes, and the person should not approve '
      + 'any sign-in prompt they did not start.';
  }
  if (has('client_signin')) {
    return 'One address failing to sign in again and again, especially to several accounts, is password '
      + 'guessing. The accounts lock themselves. If a client named here phones in, confirm who they are '
      + 'before helping them reset anything.';
  }
  if (has('refused')) {
    return 'These are refusals a client can meet in ordinary use — an unfinished FICA check, an unverified '
      + 'bank account — but this many in an hour is unusual. Worth a look at the account; it may simply '
      + 'be a client who is stuck and needs a call.';
  }
  return 'No action is needed. This is an automated scan of the kind every public website receives; it is '
    + 'reported so that you know it happened and where it came from.';
}

function headline(due) {
  const serious = due.filter(s => s.serious);
  const n = due.length;
  if (serious.length === 1 && n === 1) {
    const s = serious[0];
    if (s.kinds.has('forged_webhook')) return 'a forged payment notification was refused';
    if (s.kinds.has('forged_callback')) return 'a forged identity-check result was refused';
    return 'a signed-in client tried to reach what clients cannot';
  }
  if (serious.length) return `${n} sources, ${serious.length} of them aimed at the platform`;
  const only = k => due.every(s => [...s.kinds.keys()].every(x => x === k));
  if (due.some(s => s.kinds.has('staff_signin'))) return 'repeated staff sign-in attempts were refused';
  if (due.some(s => s.kinds.has('client_signin')) && !due.some(s => s.kinds.has('probe'))) {
    return 'repeated sign-in attempts were refused';
  }
  if (only('refused')) return 'a client was refused an unusual number of times';
  return n === 1 ? 'an automated scan was refused' : `${n} automated scans were refused`;
}

/* ONLY PRODUCTION EMAILS THE DIRECTORS. Staging and Future Developments are
   public addresses too and are scanned just as often; an inbox that gets an
   alert about a test site alongside every alert about the real one is an
   inbox people stop reading. Everywhere else the attempts are still counted
   and the alert is still written to attack_alerts — marked undelivered — so
   the feature can be watched working on staging without anybody being sent
   anything.

   Railway names the environment for us. The question asked is "is this
   KNOWN to be somewhere other than production", not "is this known to be
   production": if the name were ever missing, the failure that matters is
   production falling silent, so no name means the email goes. */
function environmentName() {
  return String(process.env.RAILWAY_ENVIRONMENT_NAME || '').trim().toLowerCase();
}
function emailsFromHere() {
  const name = environmentName();
  return !name || name === 'production';
}

/* { subject, text, html } for the sources that are due. */
function compose(due, { host } = {}) {
  const shown = due.slice(0, MAX_SOURCES_IN_EMAIL);
  const more  = due.length - shown.length;
  const site  = flat(host || (due.find(s => s.host) || {}).host || 'platform.svcapital.co.za');
  const anySerious = due.some(s => s.serious);
  const subject = `Attempted hack detected — ${headline(due)}`;

  const intro = anySerious
    ? `Somebody has tried to get at things on ${site} that they are not allowed to reach.`
    : `${site} has been scanned by somebody looking for a way in.`;
  const reassurance = 'Every request described here was REFUSED. This message means somebody tried — '
    + 'not that they got in, and not that anything was read, changed or taken.';

  const text = [intro, '', reassurance, ''];
  const html = [`<h2>Attempted hack detected</h2>`, `<p>${esc(intro)}</p>`,
    `<p><strong>${esc(reassurance)}</strong></p>`];

  shown.forEach((s, i) => {
    const accounts = [...s.accounts];
    const signedIn = [...s.kinds.keys()].some(k => SIGNED_IN_KINDS.has(k));
    const who = accounts.length
      ? (signedIn ? 'Signed in as ' : 'Accounts tried: ') + accounts.slice(0, 5).join(', ')
        + (accounts.length > 5 ? ` and ${accounts.length - 5} more` : '')
      : '';
    text.push(`${i + 1}. From ${flat(s.source)}${s.serious ? '  —  AIMED AT THE PLATFORM' : ''}`);
    if (who) text.push(`   ${flat(who)}`);
    text.push(`   ${_period(s)} (South African time)`);
    html.push(`<div class="box"><p><strong>${i + 1}. From ${esc(s.source)}</strong>`
      + (s.serious ? ' &nbsp;—&nbsp; <strong>aimed at the platform</strong>' : '') + '</p>'
      + (who ? `<p>${esc(who)}</p>` : '')
      + `<p>${esc(_period(s))} (South African time)</p>`);
    for (const kd of s.kinds.values()) {
      const label = KINDS[kd.kind].label;
      text.push(`   • ${label} — ${_times(kd.hits)}`);
      html.push(`<p>• ${esc(label)} — <strong>${esc(_times(kd.hits))}</strong>`);
      if (kd.samples.length) {
        text.push(`       for example: ${kd.samples.map(flat).join(', ')}`);
        html.push(`<br><span style="font:12px/1.5 ui-monospace,Menlo,Consolas,monospace;color:#666">`
          + kd.samples.map(esc).join('<br>') + '</span>');
      }
      html.push('</p>');
    }
    if (s.ua) { text.push(`   Software used: ${flat(s.ua)}`); html.push(`<p>Software used: ${esc(s.ua)}</p>`); }
    const what = advice(s);
    text.push(`   What to do: ${what}`, '');
    html.push(`<p><strong>What to do:</strong> ${esc(what)}</p></div>`);
  });
  if (more > 0) {
    const line = `…and ${more} more ${more === 1 ? 'source' : 'sources'} doing the same. All were refused.`;
    text.push(line, ''); html.push(`<p>${esc(line)}</p>`);
  }
  const foot = 'You are receiving this because it is sent to ' + recipient() + ' whenever the platform '
    + 'detects an attempted hack. Repeats from the same source are folded into one message, and messages '
    + 'are spaced so this inbox is not flooded during a long attack.';
  text.push(foot); html.push(`<p style="font-size:0.8rem;color:#888">${esc(foot)}</p>`);
  return { subject, text: text.join('\n'), html: html.join('\n') };
}

/* ─── Telling somebody ────────────────────────────────────────────────────
   Run every minute by jobs/attackAlertCron. Safe on more than one instance:
   the whole decision is made under an advisory lock, and the rows are marked
   reported in the same transaction as the record of the email. */
async function sweep({ now = new Date(), send = null } = {}) {
  await flush();
  const client = await pool().connect();
  try {
    await client.query('BEGIN');
    const { rows: got } = await client.query(`SELECT pg_try_advisory_xact_lock(hashtext('attack_alerts_sweep')) AS ok`);
    if (!got[0].ok) { await client.query('ROLLBACK'); return { sent: false, reason: 'another instance is sweeping' }; }

    const { rows } = await client.query(
      `SELECT id, source, kind, account, hits, first_seen, last_seen, samples, user_agent, host
         FROM attack_attempts
        WHERE alert_id IS NULL AND last_seen > $1::timestamptz - ($2 || ' hours')::interval
        ORDER BY first_seen`, [now, String(PENDING_HOURS)]);
    const due = dueSources(rows, now);
    if (!due.length) { await client.query('COMMIT'); return { sent: false, reason: 'nothing due', pending: rows.length }; }

    const serious = due.some(s => s.serious);
    const { rows: lastRows } = await client.query(
      `SELECT MAX(sent_at) AS last_any, MAX(sent_at) FILTER (WHERE serious) AS last_serious FROM attack_alerts`);
    const since = t => (t ? (now.getTime() - new Date(t).getTime()) / 60000 : Infinity);
    if (serious ? since(lastRows[0].last_serious) < SERIOUS_SPACING_MIN
                : since(lastRows[0].last_any) < QUIET_SPACING_MIN) {
      await client.query('COMMIT');
      return { sent: false, reason: 'spaced', due: due.length, serious };
    }

    const mail = compose(due);
    const to   = recipient();
    /* A send that THROWS leaves everything unreported, to be tried again in
       a minute. A send that answers "not sent" — email switched off, no key
       in this environment — is recorded as undelivered and not retried, or
       it would be tried and logged every minute for a day. */
    const deliver = send || ((t, m) => require('./email').sendSecurityAlert(t, m));
    const here = emailsFromHere();
    const delivered = here ? !!(await deliver(to, mail)) : false;

    const { rows: made } = await client.query(
      `INSERT INTO attack_alerts (id, sent_at, serious, sources, score, recipient, delivered, subject, body)
       VALUES (gen_random_uuid()::text, $1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
      [now, serious, due.length, due.reduce((a, s) => a + s.score, 0), to, delivered, mail.subject, mail.text]);
    await client.query('UPDATE attack_attempts SET alert_id = $1 WHERE id = ANY($2::text[])',
      [made[0].id, due.flatMap(s => s.ids)]);
    await client.query(`DELETE FROM attack_attempts WHERE last_seen < $1::timestamptz - ($2 || ' days')::interval`,
      [now, String(KEEP_DAYS)]);
    await client.query('COMMIT');
    console.log(`[attack-alerts] ${delivered ? `emailed ${to}`
      : here ? `COULD NOT EMAIL ${to}` : `recorded, not emailed (${environmentName()} — only production emails the directors)`}: `
      + `${due.length} source(s), ${serious ? 'aimed at the platform' : 'scanning'} — "${mail.subject}"`);
    return { sent: true, delivered, emailedFromHere: here, serious, sources: due.length, subject: mail.subject, to, id: made[0].id };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

module.exports = {
  observe, classify, note, flush, flag, ordinary, sweep, compose, summarise, dueSources, advice, headline,
  recipient, emailsFromHere, environmentName, esc,
  KINDS, THRESHOLD, GATHER_SECONDS, SERIOUS_SPACING_MIN, QUIET_SPACING_MIN, PENDING_HOURS, DEFAULT_RECIPIENT,
  SCANNER_NAME, ATTACK_STRING,
  _buffer: buffer,
};
