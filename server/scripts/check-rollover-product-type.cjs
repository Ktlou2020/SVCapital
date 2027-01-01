#!/usr/bin/env node
/* An investment typed as nothing the platform has rolls as the product of its pool.
 *
 * On 31 December 2026 "Cattle Investment - December 2025" matured. Its 168
 * investments came through the migration, which could not read a product off
 * an investment and filed every one under 'other'. The pool itself was typed
 * 'cattle'. The engine finds the pool to roll into by product type, read off
 * the investment and nowhere else, and nothing is typed 'other' — so R3.6m
 * that belonged in the next cattle round was paid to 168 wallets.
 *
 * The rule (services/maturityPolicy.js):
 *
 *   · the investment's own type, when it names a real product — always;
 *   · otherwise the type of the pool it is in, when THAT names one;
 *   · otherwise the investment's own type, unchanged, and the engine does
 *     what it always did.
 *
 * A real product is one the catalogue lists or a pool carries. 'other',
 * 'general' and an empty type never are, whatever else is typed that way.
 *
 * Asserted against the real engine, with one maturity of each shape in the
 * same run — and against the pre-flight and the instruction report, which
 * exist to say beforehand what the engine will do and are worthless the
 * moment they say something else.
 *
 * Run: DATABASE_URL=… DATABASE_SSL=false node server/scripts/check-rollover-product-type.cjs
 */
'use strict';

const fs   = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const strip = s => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

let pass = 0, fail = 0;
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}${detail ? `\n      ${detail}` : ''}`); }
};
const round2 = n => Math.round((Number(n) || 0) * 100) / 100;

const policy = require(path.join(ROOT, 'server', 'services', 'maturityPolicy.js'));

/* ── The rule itself ─────────────────────────────────────────────────── */
console.log('\nwhich product a maturing investment belongs to');
{
  const known = new Set(['cattle', 'short_term', 'eif_murabaha', 'solar_7yr']);
  const r = (inv, pool) => policy.rolloverProductType(inv, pool, known);

  ok('its own type, when that is a real product', r('cattle', 'cattle') === 'cattle');
  ok('its own type even when the pool says something else', r('short_term', 'cattle') === 'short_term',
     'what the client was sold is never second-guessed by the pool it was filed in');
  ok("'other' in a cattle pool is cattle", r('other', 'cattle') === 'cattle');
  ok("so is 'general', which is only the engine's own default", r('general', 'cattle') === 'cattle');
  ok('and a type that is empty, blank or missing',
     r('', 'cattle') === 'cattle' && r('   ', 'cattle') === 'cattle' && r(null, 'cattle') === 'cattle' && r(undefined, 'cattle') === 'cattle');
  ok('and one that is a typing mistake', r('catle', 'cattle') === 'cattle',
     'a type nothing on the platform uses is a rollover that silently becomes a wallet payout');
  ok('the case of a placeholder does not matter', r('Other', 'cattle') === 'cattle' && r('OTHER', 'cattle') === 'cattle');
  ok('a pool that names nothing either changes nothing',
     r('other', 'other') === 'other' && r('other', null) === 'other' && r('catle', 'general') === 'catle' && r(null, '') === null);
  ok('and neither does a pool typed as something nothing uses', r('other', 'catle') === 'other');
  ok('a product in the catalogue with no pool yet is still a product', r('solar_7yr', 'cattle') === 'solar_7yr');

  ok("a placeholder is never a product, whatever the list says",
     policy.isRealProduct('other', new Set(['other', 'cattle'])) === false
     && policy.isRealProduct('general', new Set(['general'])) === false
     && policy.isRealProduct('', new Set([''])) === false);
  ok('without a list, anything that is not a placeholder counts',
     policy.isRealProduct('cattle') === true && policy.isRealProduct('other') === false);
  ok('however the placeholder is capitalised',
     policy.isRealProduct('Other') === false && policy.isRealProduct('GENERAL') === false && policy.isRealProduct(' other ') === false);

  const rows = [
    { id: 1, pool_id: 'P', product_type: 'other',  pool_product_type: 'cattle' },
    { id: 2, pool_id: 'P', product_type: 'cattle', pool_product_type: 'cattle' },
    { id: 3, pool_id: 'P', product_type: null,     pool_product_type: 'cattle' },
    { id: 4, pool_id: 'Q', product_type: 'other',  pool_product_type: 'other' },
  ];
  const adopted = policy.adoptPoolProductType(rows, known);
  ok('the rows are changed where they are read, and only the ones in doubt',
     rows.map(x => x.product_type).join() === 'cattle,cattle,cattle,other' && adopted.map(x => x.id).join() === '1,3');
  ok('what each row said is kept', rows[0].stated_product_type === 'other' && rows[2].stated_product_type === null
     && !('stated_product_type' in rows[1]) && !('stated_product_type' in rows[3]));
  const said = policy.describeAdopted(adopted);
  ok('and it is summed up by pool, from what to what',
     said.length === 2 && said.some(g => g.poolId === 'P' && g.was === 'other' && g.now === 'cattle' && g.count === 1)
     && said.some(g => g.poolId === 'P' && g.was === '(empty)' && g.now === 'cattle' && g.count === 1), JSON.stringify(said));
}

/* ── One rule, three readers ─────────────────────────────────────────── */
console.log('\nthe engine, the pre-flight and the report all ask the same question');
{
  const CRON = strip(read('server/jobs/maturityCron.js'));
  const PRE  = strip(read('server/services/maturityPreflight.js'));
  const REP  = strip(read('server/services/maturityInstructionReport.js'));
  for (const [who, src, rows] of [['the engine', CRON, 'investments'], ['the pre-flight', PRE, 'maturing'], ['the instruction report', REP, 'invs']]) {
    ok(`${who} reads the pool's type beside the investment's`, /p\.product_type AS pool_product_type/.test(src));
    ok(`${who} resolves it on the rows it has just read`,
       new RegExp(`adoptPoolProductType\\(${rows}, await knownProductTypes\\((pool|db)\\)\\)`).test(src));
  }
  /* Before the loop, not inside one branch of it: every use of
     inv.product_type below has to be the same answer. */
  ok('the engine resolves it before it processes anything',
     CRON.indexOf('adoptPoolProductType(investments') > 0
     && CRON.indexOf('adoptPoolProductType(investments') < CRON.indexOf('for (const inv of investments)'));
  ok('the pre-flight resolves it before it reads a single type',
     PRE.indexOf('adoptPoolProductType(maturing') > 0
     && PRE.indexOf('adoptPoolProductType(maturing') < PRE.indexOf('const result = {'));
  ok('nothing writes the resolved type back onto the matured investment',
     !/UPDATE investments[\s\S]{0,200}product_type\s*=/.test(CRON),
     'it says what it said; the new investment takes its type from the pool it joins');
  const HTML = read('admin/index.html');
  ok('the console no longer says the investment\'s type is all that is read',
     !/by <strong>product type<\/strong> and nothing else/.test(HTML) && /the product of the pool it is in/.test(HTML));
  const SETUP = read(path.join('server', 'db', 'setup.js'));
  const at = SETUP.indexOf("'rollover-uses-pool-product-2027-01'");
  ok('staff are told, and where to see it', at > 0 && /Maturity Pre-flight/.test(SETUP.slice(at, at + 2600))
     && /ON CONFLICT \(id\) DO NOTHING/.test(SETUP.slice(at - 400, at)));
}

/* ── Against the real engine ─────────────────────────────────────────── */
if (!process.env.DATABASE_URL) {
  console.log('\n  (skipping the database half — DATABASE_URL not set)');
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

const { Pool } = require('pg');
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_SSL === 'false' ? false : { rejectUnauthorized: false },
});

function isScratchDatabase(url) {
  const n = (String(url).split('?')[0].split('/').pop() || '').toLowerCase();
  return /(^|[-_])(test|tests|scratch|local|dev|tmp)([-_]|$)/.test(n) || /^svctest/.test(n);
}
async function ensureSchema() {
  const { rows } = await pool.query(
    `SELECT bool_and(to_regclass('public.' || t) IS NOT NULL) AS ready FROM unnest($1::text[]) AS t`,
    [['investors', 'investments', 'investment_pools', 'transactions']]);
  if (rows[0].ready) return true;
  if (!isScratchDatabase(process.env.DATABASE_URL) && process.env.CHECK_ALLOW_RESET !== '1') {
    console.log('  SKIP  incomplete schema and this is not a scratch database.');
    return false;
  }
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  const q = console.log; console.log = () => {};
  try { await require(path.join(ROOT, 'server', 'db', 'setup.js'))(); } finally { console.log = q; }
  return true;
}

const wipe = async () => {
  await pool.query(`DELETE FROM transactions     WHERE investor_id LIKE 'RP-%'`);
  await pool.query(`DELETE FROM investments      WHERE investor_id LIKE 'RP-%'`);
  await pool.query(`DELETE FROM investment_pools WHERE id LIKE 'RPP-%'`);
  await pool.query(`DELETE FROM investors        WHERE id LIKE 'RP-%'`);
  await pool.query(`DELETE FROM products         WHERE id LIKE 'RPP-%'`);
};

/* One maturity of each shape. Every one is R100 000 at a posted 10%, so
   R110 000 is due and the only question is where it goes.

     who   its type      its pool        instruction      → should go to
     A     other         cattle          (none)             the open cattle pool
     B     short_term    cattle          (none)             the open short-term pool — its own type is real
     C     general       general         (none)             the wallet — neither names a product
     E     catle         cattle          (none)             the open cattle pool
     F     other         eif_murabaha    reinvest           the wallet, in full — that product only pays out
     G     other         cattle          switch → short     the open short-term pool
     H     other         cattle          40 000 → short     40 000 short-term, 70 000 cattle
     I     (null)        cattle          reinvest           the open cattle pool
     J     other         other           (none)             the open pool typed 'other', exactly as before      */
const CASES = [
  ['A', 'other',      'RPP-OLD', null,             null,  null],
  ['B', 'short_term', 'RPP-OLD', null,             null,  null],
  ['C', 'general',    'RPP-GEN', null,             null,  null],
  ['E', 'catle',      'RPP-OLD', null,             null,  null],
  ['F', 'other',      'RPP-EIF', 'reinvest',       null,  null],
  ['G', 'other',      'RPP-OLD', 'switch_product', null,  'short_term'],
  ['H', 'other',      'RPP-OLD', 'switch_amount',  40000, 'short_term'],
  ['I', null,         'RPP-OLD', 'reinvest',       null,  null],
  ['J', 'other',      'RPP-OTH', null,             null,  null],
];

async function seed() {
  await wipe();
  await pool.query(`
    INSERT INTO investment_pools (id, name, product_type, status, end_date, annual_rate, actual_rate, term_months, current_invested, max_investment) VALUES
      ('RPP-OLD',      'Cattle Round - last year',  'cattle',       'active', CURRENT_DATE,      0.16, 0.10, 12, 0, NULL),
      ('RPP-GEN',      'Unlabelled - last year',    'general',      'active', CURRENT_DATE,      0.16, 0.10, 12, 0, NULL),
      ('RPP-EIF',      'Trade Finance - last year', 'eif_murabaha', 'active', CURRENT_DATE,      0.16, 0.10, 12, 0, NULL),
      ('RPP-OTH',      'Other - last year',         'other',        'active', CURRENT_DATE,      0.16, 0.10, 12, 0, NULL),
      ('RPP-CAT-NEW',  'Cattle Round - this year',  'cattle',       'open',   CURRENT_DATE + 30, 0.16, NULL, 12, 0, NULL),
      ('RPP-ST-NEW',   'Short Term - this year',    'short_term',   'open',   CURRENT_DATE + 30, 0.12, NULL,  6, 0, NULL),
      ('RPP-OTH-NEW',  'Other - this year',         'other',        'open',   CURRENT_DATE + 30, 0.12, NULL,  6, 0, NULL)`);
  for (const [who, type, poolId, instruction, custom, switchTo] of CASES) {
    await pool.query(
      `INSERT INTO investors (id, first_name, last_name, email, status, wallet_balance)
       VALUES ($1, 'Case', $2, $3, 'active', 0)`, [`RP-${who}`, who, `case.${who.toLowerCase()}@example.test`]);
    await pool.query(
      `INSERT INTO investments (id, investor_id, pool_id, pool_name, amount, status, start_date, end_date,
           annual_rate, term_months, expected_return, actual_return, product_type,
           maturity_instruction, custom_payout_amount, switch_product_type)
       VALUES ($1, $2, $3, 'Last year', 100000, 'active', CURRENT_DATE - 360, CURRENT_DATE,
               0.16, 12, 99999, 0, $4, $5, $6, $7)`,
      [`RP-IV-${who}`, `RP-${who}`, poolId, type, instruction, custom, switchTo]);
  }
}

const wallet = async who => round2((await pool.query(`SELECT wallet_balance b FROM investors WHERE id = $1`, [`RP-${who}`])).rows[0].b);
const made = async who => (await pool.query(
  `SELECT pool_id, product_type, amount::float amount FROM investments
    WHERE investor_id = $1 AND is_reinvestment = true ORDER BY amount DESC`, [`RP-${who}`])).rows;
const fellBack = async who => (await pool.query(
  `SELECT COUNT(*)::int n FROM transactions WHERE investor_id = $1 AND reference LIKE 'MAT-FALLBACK-%'`, [`RP-${who}`])).rows[0].n;
const into = (rows, poolId, amount, type) =>
  rows.length === 1 && rows[0].pool_id === poolId && round2(rows[0].amount) === amount && rows[0].product_type === type;

(async () => {
  try {
    if (!await ensureSchema()) { await pool.end(); process.exit(0); }
    await seed();

    /* ── What the previews say first ──────────────────────────────── */
    console.log('\nthe pre-flight says beforehand what the engine is about to do');
    const known = await policy.knownProductTypes(pool);
    ok("'other' is not a product, though two pools here are typed that way", !known.has('other') && !known.has('general') && !known.has(''),
       [...known].join(', '));
    ok('the pools\' real types are', known.has('cattle') && known.has('short_term') && known.has('eif_murabaha'));
    ok('and a typing mistake on an investment is not', !known.has('catle'));
    /* The first pool of a product is exactly when its type is on nothing but
       the catalogue — asking the pools alone once refused solar_7yr. */
    await pool.query(`INSERT INTO products (id, product_type, label, is_active) VALUES ('RPP-PROD', 'rp_catalogue_only', 'In the catalogue, no pool yet', true)`);
    const withCatalogue = await policy.knownProductTypes(pool);
    ok('a product the catalogue lists is one, before any pool carries it', withCatalogue.has('rp_catalogue_only') && !known.has('rp_catalogue_only'));

    const { runMaturityPreflight } = require(path.join(ROOT, 'server', 'services', 'maturityPreflight.js'));
    const pre = await runMaturityPreflight(pool, { horizonDays: 14 });
    const ours = (pre.productTypeAdopted || []).filter(g => /^RPP-/.test(g.poolId));
    ok('it names the investments whose type it is not taking at face value',
       ours.some(g => g.poolId === 'RPP-OLD' && g.was === 'other' && g.now === 'cattle' && g.count === 3)
       && ours.some(g => g.poolId === 'RPP-OLD' && g.was === 'catle' && g.now === 'cattle' && g.count === 1)
       && ours.some(g => g.poolId === 'RPP-OLD' && g.was === '(empty)' && g.now === 'cattle' && g.count === 1)
       && ours.some(g => g.poolId === 'RPP-EIF' && g.was === 'other' && g.now === 'eif_murabaha' && g.count === 1), JSON.stringify(ours));
    ok('  and says nothing about the ones it leaves alone', !ours.some(g => g.poolId === 'RPP-GEN' || g.poolId === 'RPP-OTH'));
    ok('  as a finding a person reads', pre.findings.some(f => f.section === 'product-type' && /RPP-OLD: 3 investment\(s\) carry product type "other"[\s\S]*treated as "cattle"/.test(f.message)));
    const oldPool = pre.pools.find(p => p.poolId === 'RPP-OLD');
    const rolls = (oldPool && oldPool.rollsInto) || [];
    ok('the cattle pool\'s rollovers are shown reaching the next cattle round',
       rolls.some(x => x.productType === 'cattle' && x.poolId === 'RPP-CAT-NEW' && !x.toWallet), JSON.stringify(rolls));
    ok('  none of them looking for a pool typed "other"', !rolls.some(x => x.productType === 'other' || x.productType === 'catle' || x.toWallet), JSON.stringify(rolls));
    const walletBound = (pre.affected || []).filter(a => a.issue === 'rollover_to_wallet').map(a => a.investmentId);
    ok('the one maturity with no product anywhere is still named as becoming cash',
       walletBound.includes('RP-IV-C'), walletBound.join());
    ok('  and the mislabelled cattle ones are not', !['A', 'E', 'G', 'H', 'I'].some(w => walletBound.includes(`RP-IV-${w}`)), walletBound.join());

    const { buildMaturityReport } = require(path.join(ROOT, 'server', 'services', 'maturityInstructionReport.js'));
    const rep = await buildMaturityReport(pool, 'RPP-OLD');
    const rowFor = who => (rep.rows || []).find(r => r.investmentId === `RP-IV-${who}`) || { legs: [] };
    ok('the instruction report sends the mislabelled investment to the cattle round too',
       rowFor('A').legs.length === 1 && rowFor('A').legs[0].destinationPoolId === 'RPP-CAT-NEW' && rowFor('A').fallbackToWallet === 0, JSON.stringify(rowFor('A').legs));
    ok('  and splits the split between the two products',
       rowFor('H').legs.some(l => l.destinationPoolId === 'RPP-ST-NEW' && l.amount === 40000)
       && rowFor('H').legs.some(l => l.destinationPoolId === 'RPP-CAT-NEW' && l.amount === 70000), JSON.stringify(rowFor('H').legs));
    const eif = await buildMaturityReport(pool, 'RPP-EIF');
    const f = (eif.rows || []).find(r => r.investmentId === 'RP-IV-F') || {};
    ok('  and knows an investment in a payout-only pool pays out, whatever it is typed',
       f.effectiveInstruction === 'payout_all' && f.toWallet === 110000 && f.reinvested === 0, JSON.stringify([f.effectiveInstruction, f.toWallet, f.reinvested]));

    /* ── The engine ───────────────────────────────────────────────── */
    delete require.cache[require.resolve(path.join(ROOT, 'server', 'jobs', 'maturityCron.js'))];
    const cron = require(path.join(ROOT, 'server', 'jobs', 'maturityCron.js'));
    const said = []; const quiet = console.log; console.log = (...a) => said.push(a.join(' '));
    try { await cron.runMaturityProcessing(); } finally { console.log = quiet; }

    console.log('\nthe 31 December maturity, replayed: typed "other", in a cattle pool');
    ok('A: IT ROLLS INTO THE NEXT CATTLE ROUND', into(await made('A'), 'RPP-CAT-NEW', 110000, 'cattle'), JSON.stringify(await made('A')));
    ok('   and nothing is paid to the wallet', (await wallet('A')) === 0 && (await fellBack('A')) === 0, `${await wallet('A')} / ${await fellBack('A')}`);
    ok('   not into the open pool that happens to be typed "other"', !(await made('A')).some(r => r.pool_id === 'RPP-OTH-NEW'));
    const { rows: [src] } = await pool.query(`SELECT product_type, status FROM investments WHERE id = 'RP-IV-A'`);
    ok('   the matured investment still says what it said', src.product_type === 'other' && src.status === 'matured', JSON.stringify(src));
    ok('   and the run says, in its log, that it did this',
       said.some(l => /3 investment\(s\) in RPP-OLD carry product type "other", which nothing uses — treated as "cattle"/.test(l)), said.filter(l => /carry product type/.test(l)).join(' | '));

    console.log('\nand the shapes around it');
    ok('E: a typing mistake in the type is the pool\'s product as well', into(await made('E'), 'RPP-CAT-NEW', 110000, 'cattle') && (await wallet('E')) === 0, JSON.stringify(await made('E')));
    ok('I: so is no type at all', into(await made('I'), 'RPP-CAT-NEW', 110000, 'cattle') && (await wallet('I')) === 0, JSON.stringify(await made('I')));
    ok('B: AN INVESTMENT WITH A REAL TYPE OF ITS OWN KEEPS IT, whatever its pool says',
       into(await made('B'), 'RPP-ST-NEW', 110000, 'short_term') && (await wallet('B')) === 0, JSON.stringify(await made('B')));
    ok('G: a switch still goes where the client said', into(await made('G'), 'RPP-ST-NEW', 110000, 'short_term') && (await wallet('G')) === 0, JSON.stringify(await made('G')));
    const h = await made('H');
    ok('H: a split switches the named amount and keeps the rest in the pool\'s product',
       h.length === 2 && h.some(r => r.pool_id === 'RPP-ST-NEW' && round2(r.amount) === 40000)
       && h.some(r => r.pool_id === 'RPP-CAT-NEW' && round2(r.amount) === 70000 && r.product_type === 'cattle') && (await wallet('H')) === 0, JSON.stringify(h));
    ok('F: in a pool that only pays out, it is paid out in full — not "reinvested" into nothing',
       (await made('F')).length === 0 && (await wallet('F')) === 110000 && (await fellBack('F')) === 0, `${await wallet('F')} / fallback rows ${await fellBack('F')}`);
    ok('C: WHERE NEITHER NAMES A PRODUCT, it is paid to the wallet as it always was',
       (await made('C')).length === 0 && (await wallet('C')) === 110000 && (await fellBack('C')) === 1, `${await wallet('C')} / ${await fellBack('C')}`);
    ok('J: and a pool typed "other" still rolls into an open pool typed "other"',
       into(await made('J'), 'RPP-OTH-NEW', 110000, 'other') && (await wallet('J')) === 0, JSON.stringify(await made('J')));
    const { rows: [left] } = await pool.query(
      `SELECT COUNT(*)::int n FROM investments WHERE investor_id LIKE 'RP-%' AND id LIKE 'RP-IV-%' AND maturity_processed_at IS NULL`);
    ok('every one of them was processed, none left to retry', left.n === 0, String(left.n));

    await wipe();
  } catch (err) {
    console.error('\n  ✗ threw:', err.stack || err.message);
    fail++;
  } finally {
    await pool.end().catch(() => {});
    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
  }
})();
