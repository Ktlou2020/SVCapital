#!/usr/bin/env node
/* A pool past its close date must not be offered to anyone.
 *
 * The marketplace decided this on status alone, with a comment saying to trust
 * the database because the cron manages transitions. That was true while the
 * cycler deployed a pool the morning after it closed. It is not true now: the
 * cycler deploys a pool on its INVESTMENT START DATE, which an admin can set
 * days or weeks after the close date, and for all of those days the pool still
 * reads 'open'. It kept appearing in the marketplace, in the calculator, in
 * the recurring-investment product list, and as the cheapest pool a
 * sub-account was measured against — after it had stopped raising.
 *
 * Two halves, because there are two places this can go wrong:
 *   · the browser, which decides what to show
 *   · the server, which decides what is allowed — a stale tab, a bookmarked
 *     modal, or a pool list loaded before midnight all reach it with a pool
 *     the marketplace would no longer offer
 *
 * Run: DATABASE_URL=… DATABASE_SSL=false node scripts/check-marketplace-close-date.cjs
 */
'use strict';

const fs   = require('fs');
const os   = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT   = path.join(__dirname, '..');
const CORE   = fs.readFileSync(path.join(ROOT, 'js', 'portal-core.js'), 'utf8');
const WEB    = fs.readFileSync(path.join(ROOT, 'portal', 'js', 'portal.js'), 'utf8');
const MOB    = fs.readFileSync(path.join(ROOT, 'mobile', 'src', 'js', 'portal.js'), 'utf8');
const TABLES = fs.readFileSync(path.join(ROOT, 'server', 'routes', 'tables.js'), 'utf8');
const CHROME = require('./lib/chromium.cjs').findChromium();

let pass = 0, fail = 0;
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}${detail ? `\n      ${detail}` : ''}`); }
};

function sliceFn(src, name) {
  const at = src.search(new RegExp(`(async\\s+)?function ${name}\\(`));
  if (at < 0) throw new Error(`${name} not found`);
  let i = src.indexOf('(', at), depth = 0;
  for (; i < src.length; i++) {
    if (src[i] === '(') depth++;
    else if (src[i] === ')') { depth--; if (depth === 0) { i++; break; } }
  }
  i = src.indexOf('{', i); depth = 0;
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') { depth--; if (depth === 0) break; }
  }
  return src.slice(at, i + 1);
}

const dayOffset = n => {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return d.toISOString().slice(0, 10);
};

/* Each pool is named for what it is. The one that matters most is CLOSED_OPEN:
   closed a week ago, still 'open' because its investment start date has not
   arrived — precisely the state the cycler now leaves a pool in. */
const POOLS = [
  { id: 'RAISING',     product_type: 'cattle',     status: 'open',     end_date: dayOffset(20),  min_investment: 5000 },
  { id: 'CLOSING_NOW', product_type: 'cattle',     status: 'open',     end_date: dayOffset(0),   min_investment: 1000 },
  { id: 'CLOSED_OPEN', product_type: 'cattle',     status: 'open',     end_date: dayOffset(-7),  min_investment: 100  },
  { id: 'CLOSED_YDAY', product_type: 'short_term', status: 'open',     end_date: dayOffset(-1),  min_investment: 250  },
  { id: 'WAITLIST_OK', product_type: 'short_term', status: 'waitlist', end_date: dayOffset(10),  min_investment: 2000 },
  { id: 'WAITLIST_LATE', product_type: 'short_term', status: 'waitlist', end_date: dayOffset(-3), min_investment: 50 },
  { id: 'ACTIVE',      product_type: 'cattle',     status: 'active',   end_date: dayOffset(30),  min_investment: 1000 },
  /* No close date at all. Left alone deliberately: it has not demonstrably
     closed, and taking a live pool off the marketplace on a guess is worse
     than leaving an undated one on it. */
  { id: 'NO_END',      product_type: 'cattle',     status: 'open',     end_date: null,           min_investment: 7500 },
];

/* THE SAME POOLS AS THE SERVER SENDS THEM.

   This check fed the marketplace "2026-12-31" and passed for a month while
   production fed it "2026-12-31T00:00:00.000Z": a DATE column, as the driver
   and JSON write it. The portal read the second as an instant — midnight UTC,
   02:00 in South Africa — so on 31 December 2026 the cattle pool was off the
   marketplace all day and a director found out at seven in the evening. A
   fixture nobody sends proves nothing about the one everybody does, so both
   spellings go through, and they must give the same answer. */
const WIRE = POOLS.map(p => ({ ...p, end_date: p.end_date ? p.end_date + 'T00:00:00.000Z' : null }));
/* And a close given as a real moment stays a moment. */
const moment = ms => {
  let d = new Date(Date.now() + ms);
  if (/T00:00:00\.000Z$/.test(d.toISOString())) d = new Date(d.getTime() + 1000);
  return d.toISOString();
};
const MOMENTS = [
  { id: 'HOUR_AGO',  product_type: 'cattle', status: 'open', end_date: moment(-3600e3), min_investment: 1000 },
  { id: 'HOUR_LEFT', product_type: 'cattle', status: 'open', end_date: moment(+3600e3), min_investment: 1000 },
];

console.log('\nthe browser: what the marketplace offers');

if (!CHROME) {
  console.log('  SKIP  no headless Chromium — the filters were not run');
} else {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mktclose-'));
  fs.writeFileSync(path.join(tmp, 'stub.js'), `
${sliceFn(CORE, '_poolEndMs')}
${sliceFn(CORE, '_poolPastClose')}
/* Both per-product filters now compare canonical product types, so the
   normaliser has to come across with them or they throw on a name that is
   not defined in here. */
${sliceFn(CORE, 'svcCanonProductType')}
${sliceFn(CORE, '_getOpenMarketplacePools')}
/* The per-product lists, taken from each platform's own file and renamed so
   the two can be exercised side by side. They differ — mobile also admits
   'filling' — and both have to exclude a closed pool. */
${sliceFn(WEB, '_openPoolsForProduct').replace('_openPoolsForProduct', '_webPoolsForProduct')}
${sliceFn(MOB, '_openPoolsForProduct').replace('_openPoolsForProduct', '_mobPoolsForProduct')}
`);

  const page = `<!doctype html><html><head><meta charset="utf-8"></head><body><div id="probe"></div>
<script>const ERRORS=[];window.onerror=m=>ERRORS.push(String(m));<\/script>
<script>const PORTAL = { pools: ${JSON.stringify(POOLS).replace(/</g, '\\u003c')}, investor: { wallet_balance: 100000 } };<\/script>
<script src="./stub.js"><\/script>
<script>
const out = { errors: ERRORS };
const ids = list => list.map(p => p.id).sort();
try {
  out.marketplace = ids(_getOpenMarketplacePools());
  out.webCattle   = ids(_webPoolsForProduct('cattle'));
  out.mobShort    = ids(_mobPoolsForProduct('short_term'));
  out.pastClose   = PORTAL.pools.filter(p => _poolPastClose(p)).map(p => p.id).sort();
  /* Cheapest open pool: the number a sub-account's balance is measured
     against before it may invest. CLOSED_OPEN has a R100 minimum, so if a
     closed pool still counts, the gate opens on a pool nobody can buy. */
  const open = _getOpenMarketplacePools().filter(p => p.status === 'open');
  const mins = open.map(p => parseFloat(p.min_investment)).filter(v => v > 0);
  out.cheapest = mins.length ? Math.min.apply(null, mins) : 0;
  /* Again, with the close dates spelled the way the server spells them. */
  PORTAL.pools = ${JSON.stringify(WIRE).replace(/</g, '\\u003c')};
  out.wireMarket = ids(_getOpenMarketplacePools());
  out.wireCattle = ids(_webPoolsForProduct('cattle'));
  out.wirePast   = PORTAL.pools.filter(p => _poolPastClose(p)).map(p => p.id).sort();
  const closing  = PORTAL.pools.find(p => p.id === 'CLOSING_NOW');
  const end      = new Date(_poolEndMs(closing.end_date));
  out.wireEnd    = [end.getHours(), end.getMinutes(), end.getDate() === new Date().getDate()];
  PORTAL.pools = ${JSON.stringify(MOMENTS)};
  out.moments  = ids(_getOpenMarketplacePools());
} catch (e) { out.threw = String(e && e.message || e); }
document.getElementById('probe').textContent = JSON.stringify(out);
<\/script></body></html>`;
  fs.writeFileSync(path.join(tmp, 'p.html'), page);

  let dom = '';
  try {
    dom = execFileSync(CHROME, ['--headless=new', '--disable-gpu', '--no-sandbox',
      '--virtual-time-budget=5000', '--dump-dom', 'file://' + path.join(tmp, 'p.html')],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 40000, maxBuffer: 32 * 1024 * 1024 });
  } catch (err) { dom = (err.stdout || '').toString(); }

  const m = dom.match(/id="probe">([\s\S]*?)<\/div>/);
  let r = null;
  try {
    r = JSON.parse((m ? m[1] : '').replace(/&quot;/g, '"').replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;/g, "'"));
  } catch (_) {}

  ok('the filters ran', !!r && !r.threw, r ? r.threw : (m ? m[1] : dom).slice(0, 300));
  if (r && !r.threw) {
    ok('nothing threw', (r.errors || []).length === 0, JSON.stringify(r.errors));

    ok('a pool closed a week ago but still marked open is excluded',
       !r.marketplace.includes('CLOSED_OPEN'),
       `marketplace: ${JSON.stringify(r.marketplace)}`);
    ok('so is one that closed yesterday', !r.marketplace.includes('CLOSED_YDAY'));
    ok('and a waitlist pool past its close date', !r.marketplace.includes('WAITLIST_LATE'));

    ok('a pool still raising is offered', r.marketplace.includes('RAISING'));
    /* The boundary the whole month-end sequence turns on: a pool closing today
       takes money all day and receives tonight's rollovers at 23:00. */
    ok('and one closing TODAY is still offered', r.marketplace.includes('CLOSING_NOW'),
       'the close date is inclusive — this pool takes money until the end of the day');
    ok('a waitlist pool inside its window is still offered', r.marketplace.includes('WAITLIST_OK'));
    ok('a pool with no close date is left alone', r.marketplace.includes('NO_END'),
       'it has not demonstrably closed; guessing takes a live pool off the marketplace');
    ok('an active pool is not offered, as before', !r.marketplace.includes('ACTIVE'));

    console.log('\n  the per-product lists behind each product page');
    ok('web: the closed cattle pool is gone, the raising ones remain',
       !r.webCattle.includes('CLOSED_OPEN') &&
       r.webCattle.includes('RAISING') && r.webCattle.includes('CLOSING_NOW'),
       JSON.stringify(r.webCattle));
    ok('mobile: the closed short_term pools are gone, the waitlist one remains',
       !r.mobShort.includes('CLOSED_YDAY') && !r.mobShort.includes('WAITLIST_LATE') &&
       r.mobShort.includes('WAITLIST_OK'),
       JSON.stringify(r.mobShort));

    console.log('\n  the same pools, with the close date as the server sends it');
    ok('a pool closing TODAY is offered when its date arrives as a timestamp',
       (r.wireMarket || []).includes('CLOSING_NOW'),
       `marketplace: ${JSON.stringify(r.wireMarket)} — "…T00:00:00.000Z" is the first instant of the closing day, not the end of it`);
    ok('and is on its product page', (r.wireCattle || []).includes('CLOSING_NOW'), JSON.stringify(r.wireCattle));
    ok('both spellings offer exactly the same pools',
       JSON.stringify(r.wireMarket) === JSON.stringify(r.marketplace),
       `day: ${JSON.stringify(r.marketplace)}  timestamp: ${JSON.stringify(r.wireMarket)}`);
    ok('and call exactly the same pools closed',
       JSON.stringify(r.wirePast) === JSON.stringify(r.pastClose),
       `day: ${JSON.stringify(r.pastClose)}  timestamp: ${JSON.stringify(r.wirePast)}`);
    ok('one that closed yesterday is still gone', !(r.wireMarket || []).includes('CLOSED_YDAY'));
    ok('it closes at 23:58 today on the clock of whoever is looking',
       JSON.stringify(r.wireEnd) === '[23,58,true]', JSON.stringify(r.wireEnd));
    ok('a close given as a real moment is still a moment',
       JSON.stringify(r.moments) === '["HOUR_LEFT"]', JSON.stringify(r.moments));

    console.log('\n  the sub-account invest gate');
    ok('the cheapest open pool is a pool that can actually be bought',
       r.cheapest === 1000,
       `cheapest minimum is R${r.cheapest} — CLOSED_OPEN's R100 must not set the bar`);
  }

  if (!process.env.DUMP) fs.rmSync(tmp, { recursive: true, force: true });
}

/* ── Every place a pool is offered, not just the marketplace ────────── */
console.log('\nevery site that treats a pool as investable applies it');
const SITES = [
  ["the marketplace list",            /function _getOpenMarketplacePools\(\)[\s\S]{0,300}_poolPastClose/],
  ["the affordable/cheapest figures", /const openPools = ranked\.filter\(p => p\.status === 'open' && !_poolPastClose\(p\)\)/],
  ["the sub-account invest gate",     /function openSaInvest\([\s\S]{0,400}_poolPastClose/],
  ["the per-product open counts",     /!_poolPastClose\(p\)\) \{[\s\S]{0,120}openCounts\[k\]/],
  /* The window has to clear a comment. This was 400 characters and the
     guard sat 418 away the moment a comment was written above the filter —
     failing on code that still applied it. A character count is a proxy for
     "in the same statement"; it only has to be loose enough not to fail on
     prose, and tight enough that the next site's guard cannot satisfy it. */
  ["the calculator's pool dropdown",  /calcPoolSelect[\s\S]{0,900}_poolPastClose/],
  ["recurring investment products",   /openProductTypes[\s\S]{0,200}_poolPastClose/],
  ["recurring minimum validation",    /const openPool = \(PORTAL\.pools \|\| \[\]\)\.find\(p => p\.status === 'open' && !_poolPastClose\(p\)/],
];
for (const [label, re] of SITES) {
  ok(label, re.test(CORE), 'no close-date guard at this site');
}
/* That one entry is deliberately loose above; assert the count site properly. */
/* The count is keyed by the canonical product type now (a delivery_bikes pool
   belongs to the delivery_bike product), so the statement is no longer one
   line. What must not change is that the close-date guard still wraps it. */
ok('the per-product open counts, precisely',
   /if \(p\.status === 'open' && !_poolPastClose\(p\)\) \{\s*\n\s*const k = svcCanonProductType\(p\.product_type\);\s*\n\s*openCounts\[k\]/.test(CORE),
   'a product still advertising "1 open pool" that cannot be invested in');

ok('the web portal\'s per-product list', /_poolPastClose\(p\)\) return false;/.test(WEB));
ok('the mobile portal\'s per-product list', /_poolPastClose\(p\)\) return false;/.test(MOB));

/* ── The server, which is the one that matters ─────────────────────── */
console.log('\nthe server refuses what the browser would no longer offer');
ok('the pool is read for status and close date on an investment POST',
   /* The same query now also reads the pool's terms, which is why the window
      is wider: a client's investment takes its rate and term from here. */
   /past_close[\s\S]{0,700}FROM investment_pools WHERE id = \$1/.test(TABLES),
   'the browser is not a security boundary');

/* One regex covering condition AND body, deliberately. Asserting the 400
   separately passes while the branch around it is unreachable — which is
   exactly what a mutation of the condition produces, and exactly the failure
   a check like this exists to catch. */
const GATE = /if \(req\.user\.role === 'investor' && !isReinvestment\) \{[\s\S]{0,1200}?past_close\)[\s\S]{0,300}?status\(400\)/;
ok('a closed pool is a 400, inside a branch investors actually reach',
   GATE.test(TABLES),
   'either the 400 is gone or the branch containing it can no longer be entered');
ok('and so is a pool whose status has left the raising states',
   /if \(req\.user\.role === 'investor' && !isReinvestment\) \{[\s\S]{0,1800}?\['open', 'waitlist', 'filling'\]\.includes[\s\S]{0,200}?status\(400\)/.test(TABLES));
ok('reinvestments are exempt — the maturity engine picks its own target',
   /!isReinvestment\) \{[\s\S]{0,1200}past_close/.test(TABLES),
   'blocking these would strand rollovers the engine has already chosen');
ok('staff are exempt — late allocations are a real corrections workflow',
   /req\.user\.role === 'investor' &&[\s\S]{0,1200}past_close/.test(TABLES),
   'an EFT that cleared after the cut-off has to be placeable by someone');

if (!process.env.DATABASE_URL) {
  console.log('\n  SKIP  DATABASE_URL not set — the SQL predicate was not executed');
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

/* The predicate itself, run by Postgres rather than reasoned about. CURRENT_DATE
   is the server's, and the server is UTC while the business is UTC+2 — so this
   also pins which way the boundary leans. */
/* pg is a server dependency and this file lives in scripts/, so it is resolved
   from there rather than from a node_modules that does not exist here. */
const { Pool } = require(path.join(ROOT, 'server', 'node_modules', 'pg'));
const db = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_SSL === 'false' ? false : { rejectUnauthorized: false },
});

(async () => {
  try {
    const { rows: ready } = await db.query(
      `SELECT to_regclass('public.investment_pools') IS NOT NULL AS ok`);
    if (!ready[0].ok) {
      console.log('\n  SKIP  no investment_pools table in this database');
    } else {
      await db.query(`DELETE FROM investment_pools WHERE id LIKE 'MC-%'`);
      for (const p of POOLS) {
        await db.query(
          `INSERT INTO investment_pools (id,name,product_type,status,annual_rate,term_months,
              start_date,end_date,maturity_date,min_investment)
           VALUES ($1,$2,$3,$4,0.16,12,CURRENT_DATE-30,$5::date,CURRENT_DATE+365,$6)`,
          [`MC-${p.id}`, `close-date fixture ${p.id}`, p.product_type, p.status,
           p.end_date, p.min_investment]);
      }
      const { rows } = await db.query(
        `SELECT id, status,
                (end_date IS NOT NULL AND end_date < CURRENT_DATE) AS past_close
           FROM investment_pools WHERE id LIKE 'MC-%' ORDER BY id`);
      const by = Object.fromEntries(rows.map(r => [r.id.slice(3), r]));

      console.log('\n  the SQL predicate, executed');
      ok('a pool closed a week ago reads as past its close date',
         by.CLOSED_OPEN.past_close === true);
      ok('one closing today does not — it still takes money',
         by.CLOSING_NOW.past_close === false,
         'strict less-than; at 23:00 SAST the server is still on the same UTC date');
      ok('one closing in three weeks does not', by.RAISING.past_close === false);
      ok('a pool with no close date does not', by.NO_END.past_close === false,
         'NULL end_date must not read as closed, or every undated pool becomes unbuyable');

      /* What the server SENDS. The half of the fix that reaches the apps
         already on people's phones, which carry the old test. */
      console.log('\n  the close date, as the route sends it');
      const http = require('http');
      process.env.JWT_SECRET = process.env.JWT_SECRET || 'check-only-secret';
      const express = require(path.join(ROOT, 'server', 'node_modules', 'express'));
      const jwt = require(path.join(ROOT, 'server', 'node_modules', 'jsonwebtoken'));
      const cookieParser = require(path.join(ROOT, 'server', 'node_modules', 'cookie-parser'));
      await db.query(
        `INSERT INTO investors (id, first_name, last_name, email, status, kyc_status, wallet_balance)
         VALUES ('INV-MC-1','Close','Day','inv@mc.example.test','active','approved',0)`);
      const uid = (await db.query(
        `INSERT INTO users (email, password_hash, role, first_name, last_name, is_active, investor_id)
         VALUES ('user@mc.example.test','x','investor','Close','Day',true,'INV-MC-1') RETURNING id`)).rows[0].id;
      const realLog = console.log, realErr = console.error;
      console.log = () => {}; console.error = () => {};
      const app = express();
      app.use(express.json());
      app.use(cookieParser());
      app.use('/api/tables', require(path.join(ROOT, 'server', 'routes', 'tables.js')));
      const srv = await new Promise(r => { const x = app.listen(0, '127.0.0.1', () => r(x)); });
      const token = jwt.sign({ id: uid, role: 'investor', email: 'user@mc.example.test', investorId: 'INV-MC-1' },
                             process.env.JWT_SECRET, { expiresIn: '1h' });
      const get = p => new Promise(res => {
        http.get({ host: '127.0.0.1', port: srv.address().port, path: p,
                   headers: { Authorization: `Bearer ${token}` } }, x => {
          let b = ''; x.on('data', c => b += c);
          x.on('end', () => { let j = null; try { j = JSON.parse(b); } catch (_) {} res({ status: x.statusCode, body: j }); });
        }).on('error', e => res({ status: 0, body: { error: e.message } }));
      });
      const wasTZ = process.env.TZ;
      const sent = {};
      try {
        for (const tz of ['UTC', 'Africa/Johannesburg', 'America/New_York']) {
          process.env.TZ = tz;
          const list = await get('/api/tables/investment_pools?limit=500');
          const one  = await get('/api/tables/investment_pools/MC-CLOSING_NOW');
          const rowsSent = (list.body && list.body.data) || [];
          sent[tz] = {
            status: [list.status, one.status],
            list: Object.fromEntries(rowsSent.filter(x => String(x.id).startsWith('MC-')).map(x => [x.id.slice(3), x.end_date])),
            one: one.body && one.body.end_date,
          };
        }
      } finally {
        if (wasTZ === undefined) delete process.env.TZ; else process.env.TZ = wasTZ;
        await new Promise(r => srv.close(r));
        console.log = realLog; console.error = realErr;
      }
      const u = sent.UTC || { list: {}, status: [] };
      ok('a client can list the pools and fetch one', String(u.status) === '200,200', JSON.stringify(u.status));
      ok('the list sends the close date as a bare day',
         u.list.CLOSING_NOW === dayOffset(0), `sent ${JSON.stringify(u.list.CLOSING_NOW)}, the pool closes ${dayOffset(0)}`);
      ok('so does a single pool', u.one === dayOffset(0), `sent ${JSON.stringify(u.one)}`);
      ok('every dated pool goes out as the day it was stored with',
         POOLS.filter(p => p.end_date).every(p => u.list[p.id] === p.end_date), JSON.stringify(u.list));
      ok('a pool with no close date still has none', u.list.NO_END === null, JSON.stringify(u.list.NO_END));
      for (const tz of ['Africa/Johannesburg', 'America/New_York']) {
        const t = sent[tz] || { list: {} };
        ok(`the same day whatever clock the server keeps (${tz})`,
           t.list.CLOSING_NOW === dayOffset(0) && t.one === dayOffset(0) && t.list.CLOSED_YDAY === dayOffset(-1),
           `sent ${JSON.stringify([t.list.CLOSING_NOW, t.one, t.list.CLOSED_YDAY])} — toISOString() east of Greenwich names the day before`);
      }
    }
  } catch (err) {
    console.error('\n  ✗ threw:', err.message);
    fail++;
  } finally {
    await db.query(`DELETE FROM investment_pools WHERE id LIKE 'MC-%'`).catch(() => {});
    await db.query(`DELETE FROM users WHERE email = 'user@mc.example.test'`).catch(() => {});
    await db.query(`DELETE FROM investors WHERE id = 'INV-MC-1'`).catch(() => {});
    await db.end();
    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
  }
})();
