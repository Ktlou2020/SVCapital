#!/usr/bin/env node
/* Generate the client's copy of the ledger's transaction-type lists.
 *
 * js/portal-core.js used to re-state INCOME_TYPES, CASH_CREDIT_TYPES and
 * CASH_DEBIT_TYPES by hand — the file's own comment said "keep them in step".
 * Two lists that must be kept in step by hand will not be: the client and the
 * server disagreeing about what counts as income is a future reconciliation
 * incident, on a platform whose statements are statutory records.
 *
 * So the server's ledger.js stays the single definition, and this script
 * writes it out as js/ledger-constants.js (a plain browser script setting
 * window.SVC_LEDGER). portal-core.js unions the generated lists with the few
 * types only the client ever renders, and falls back to its own literals when
 * the generated file is not loaded — a bundle that loads it gains the server's
 * answer automatically.
 *
 * `npm run pages:build` regenerates the file, and CI fails if it is stale
 * (git diff after generating). Run by hand:
 *
 *   node server/scripts/generate-client-constants.cjs
 */
'use strict';

const fs   = require('fs');
const path = require('path');

const ledger = require(path.join(__dirname, '..', 'services', 'ledger.js'));

const OUT = path.join(__dirname, '..', '..', 'js', 'ledger-constants.js');

const body = `/* GENERATED FILE — do not edit by hand.
 * Generated from server/services/ledger.js by
 * server/scripts/generate-client-constants.cjs. Regenerate with:
 *   node server/scripts/generate-client-constants.cjs
 * The server's ledger.js is the single definition of these lists.
 */
(function (g) {
  'use strict';
  g.SVC_LEDGER = {
    INCOME_TYPES:      ${JSON.stringify(ledger.INCOME_TYPES)},
    CASH_CREDIT_TYPES: ${JSON.stringify(ledger.CASH_CREDIT_TYPES)},
    CASH_DEBIT_TYPES:  ${JSON.stringify(ledger.CASH_DEBIT_TYPES)}
  };
})(typeof window !== 'undefined' ? window : globalThis);
`;

fs.writeFileSync(OUT, body);
console.log('[generate-client-constants] wrote js/ledger-constants.js');
