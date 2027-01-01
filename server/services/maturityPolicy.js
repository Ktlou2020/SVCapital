/* ═══════════════════════════════════════════════════════════
   Maturity policy — which instructions a product may carry.

   Most products may be reinvested, switched, or split at maturity. Two
   families may not, for different reasons, and both have to be settled in
   cash when the term ends:

     • Ethical & Interest-Free (product_type `eif_*`). Each EIF pool is a
       discrete contract — a murabaha sale, an ijara lease, a mudarabah
       venture. It is concluded when the underlying transaction concludes;
       there is nothing to roll. "Reinvesting" would silently enter the
       client into a NEW contract they never agreed, which is the one thing
       an interest-free client came here to avoid. So: payout only, and
       payout by default.

     • Delivery bikes, which have always paid out rather than reinvested.
       Unlike EIF, a switch into another product is still offered there; only
       the reinvest default is overridden.

   Matched on the `eif_` PREFIX rather than a list of the three products that
   exist today. product_type is the category's naming convention (setup.js
   seeds eif_murabaha, eif_ijara, eif_mudarabah; agreements.js keys off the
   same names), so a fourth EIF structure added later inherits the rule
   instead of quietly defaulting to reinvest — which is the failure that
   would cost a client their compliance.

   The portal mirrors this in Utils.isPayoutOnlyProduct; a check asserts the
   two agree, because a client-side form that offers an option the server
   refuses is a dead end the client cannot get out of.
   ═══════════════════════════════════════════════════════════ */
'use strict';

/* The only instruction a payout-only product may carry. */
const PAYOUT_ONLY_INSTRUCTION = 'payout_all';

function isPayoutOnlyProduct(productType) {
  return /^eif(_|$)/i.test(String(productType == null ? '' : productType).trim());
}

/* What the maturity engine will ACTUALLY do with an investment, as opposed to
   what its column says. Used by the engine, by the pre-flight that previews
   the engine, and by the instruction report — one expression, so a preview
   cannot predict something the engine will not do. */
function effectiveInstruction(instruction, productType) {
  if (isPayoutOnlyProduct(productType)) return PAYOUT_ONLY_INSTRUCTION;
  const raw = String(instruction == null ? '' : instruction).trim();
  const pt  = String(productType == null ? '' : productType);
  if ((!raw || raw === 'pending' || raw === 'reinvest') && pt.includes('delivery_bike')) {
    return PAYOUT_ONLY_INSTRUCTION;
  }
  return (!raw || raw === 'pending') ? 'reinvest' : raw;
}

/* Returns an error string when this product may not carry this instruction,
   or null when the combination is allowed. */
function instructionRefusal(instruction, productType) {
  if (!isPayoutOnlyProduct(productType)) return null;
  if (instruction === PAYOUT_ONLY_INSTRUCTION) return null;
  return 'Ethical & Interest-Free investments are settled in cash at maturity. ' +
         'Each pool is its own contract, so it cannot be reinvested or switched — ' +
         'the only instruction available is to pay out the full capital and return.';
}

/* ── Which product a maturing investment belongs to ───────────────────
   The engine finds the pool to roll into by product type and nothing else,
   and it used to read that type off the INVESTMENT alone. On 31 December
   2026 a cattle pool matured whose 168 investments all carried the type
   'other' — the migration could not read the product off an investment and
   filed every one of them under that — while the pool itself said 'cattle'.
   Nothing is typed 'other', so R3.6m that should have rolled into the next
   cattle round was paid to wallets instead.

   The investment's own type still comes first: it is what the client was
   sold, and where it names a real product it is never second-guessed. Only
   when it names nothing the platform has does the pool it sits in speak for
   it — the pool is the contract the investment was made under.

   A real product is one the catalogue lists or a pool carries. The
   placeholders are never one, whatever else is typed that way: a stub pool
   the migration made for orphaned investments inherited 'other' from them,
   and that must not make 'other' a product.

   If neither names a product, the investment's own type is returned
   unchanged and the engine does what it always did: finds no pool, pays the
   wallet, and says which type it looked for. */
const NO_PRODUCT = new Set(['', 'other', 'general', 'unknown', 'none', 'null', 'undefined']);
const typeOf = v => String(v == null ? '' : v).trim();

function isRealProduct(productType, known) {
  const t = typeOf(productType);
  if (NO_PRODUCT.has(t.toLowerCase())) return false;
  return known ? known.has(t) : true;
}

function rolloverProductType(investmentType, poolType, known) {
  if (isRealProduct(investmentType, known)) return typeOf(investmentType);
  if (isRealProduct(poolType, known)) return typeOf(poolType);
  return investmentType;
}

/* Every product type the platform has: the catalogue, and the pools. Read
   once per run and handed to the functions above. The catalogue is asked
   separately and allowed to fail — a database without that table still has
   pools, and the pools alone are enough to answer for an investment in one. */
async function knownProductTypes(db) {
  const known = new Set();
  const take = rows => rows.forEach(r => { if (isRealProduct(r.product_type)) known.add(typeOf(r.product_type)); });
  take((await db.query(`SELECT DISTINCT product_type FROM investment_pools WHERE product_type IS NOT NULL`)).rows);
  try {
    take((await db.query(`SELECT DISTINCT product_type FROM products WHERE product_type IS NOT NULL`)).rows);
  } catch (_) { /* no catalogue: the pools stand */ }
  return known;
}

/* The engine, the pre-flight and the instruction report all call this on the
   rows they have just read — each selected with the pool's type beside the
   investment's as pool_product_type — and read product_type afterwards as
   they always have. One call, so a preview cannot name a destination the
   engine will not use, and so nothing downstream needs to know the type was
   ever in doubt. What the row said is kept, for the log and the report.
   Returns the rows it changed. */
function adoptPoolProductType(rows, known) {
  const adopted = [];
  for (const r of rows || []) {
    const resolved = rolloverProductType(r.product_type, r.pool_product_type, known);
    if (typeOf(resolved) === typeOf(r.product_type)) continue;
    r.stated_product_type = r.product_type;
    r.product_type = resolved;
    adopted.push(r);
  }
  return adopted;
}

/* "12 in POOL-A: other → cattle", for a log line or a finding. */
function describeAdopted(adopted) {
  const groups = new Map();
  for (const r of adopted) {
    const k = `${r.pool_id || '(no pool)'}|${typeOf(r.stated_product_type) || '(empty)'}|${r.product_type}`;
    groups.set(k, (groups.get(k) || 0) + 1);
  }
  return [...groups].map(([k, n]) => {
    const [poolId, was, now] = k.split('|');
    return { poolId, was, now, count: n };
  });
}

module.exports = {
  PAYOUT_ONLY_INSTRUCTION,
  isPayoutOnlyProduct,
  effectiveInstruction,
  instructionRefusal,
  isRealProduct,
  rolloverProductType,
  knownProductTypes,
  adoptPoolProductType,
  describeAdopted,
};
