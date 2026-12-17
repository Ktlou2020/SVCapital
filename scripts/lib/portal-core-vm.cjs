/* js/portal-core.js, loaded and callable, without a browser.
 *
 * The file declares functions and nothing else (check-portal-split holds
 * that), so it can be run whole in a bare context with stand-ins for the
 * page. That lets a check ask what a function DOES — which way a
 * transaction is drawn, what counts as income — instead of reading how its
 * source happens to be laid out this week.
 *
 * load({ ledger: true })  — as the web portal runs it, with the generated
 *                           js/ledger-constants.js loaded first;
 * load({ ledger: false }) — as the app runs it: its own page does not load
 *                           that file, so the code uses its built-in lists.
 */
'use strict';

const fs   = require('fs');
const path = require('path');
const vm   = require('vm');

const ROOT = path.join(__dirname, '..', '..');

function load({ ledger = false, extra = {} } = {}) {
  const els = {};
  const el = id => (els[id] = els[id] || { id, innerHTML: '', textContent: '', value: '', style: {},
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    setAttribute() {}, appendChild() {}, querySelector: () => null, querySelectorAll: () => [], addEventListener() {} });
  const ctx = {
    console: { log() {}, warn() {}, error() {} },
    setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {},
    document: { getElementById: el, querySelector: () => null, querySelectorAll: () => [], addEventListener() {}, body: el('body'),
                createElement: () => ({ click() {}, setAttribute() {}, style: {}, remove() {} }) },
    navigator: { userAgent: 'check' },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    location: { href: '', search: '', pathname: '/portal/' },
    ...extra,
  };
  ctx.window = ctx; ctx.globalThis = ctx; ctx.__els = els;
  if (ledger) vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'js/ledger-constants.js'), 'utf8'), ctx, { filename: 'ledger-constants.js' });
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'js/portal-core.js'), 'utf8'), ctx, { filename: 'portal-core.js' });
  return ctx;
}

module.exports = { load };
