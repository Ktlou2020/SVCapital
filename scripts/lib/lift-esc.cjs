/* The HTML escaper a page really runs, lifted out of its source.
 *
 * Nine checks render markup through the SHIPPED `_esc` rather than a copy of
 * their own — a local copy that escaped differently would prove nothing
 * about the real page. Each found it with /^const _esc = .*$/m, which is
 * "the definition is one line".
 *
 * On 17 December 2026 it stopped being one line: admin.js, portal.js and
 * fund.js now delegate to the canonical Utils.esc in js/api.js and keep
 * their old body as a fallback, over three lines. The pattern went on
 * matching — the FIRST line — so every one of the nine was handed
 *
 *     const _esc = (s) => (typeof Utils !== 'undefined' && Utils.esc)
 *
 * a function that returns false, or the escaper itself, and never a string.
 * Names "arrived" as false and the checks failed; nothing was wrong with the
 * escaper. Read once, here, as a whole statement.
 */
'use strict';

const fs   = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');

/* `const _esc = …;` — the whole statement, however many lines it takes. */
function statement(src, name = '_esc') {
  const m = String(src || '').match(new RegExp(`^const ${name.replace(/\$/g, '\\$')} = [\\s\\S]*?;[ \\t]*$`, 'm'));
  return m ? m[0] : null;
}

/* The same without its `const _esc = ` and its semicolon. */
function expression(src, name = '_esc') {
  const s = statement(src, name);
  return s ? s.slice(s.indexOf('=') + 1).replace(/;\s*$/, '').trim() : null;
}

/* Utils.esc, from js/api.js — what the definitions delegate to. As source
   text, for a stand-in that builds its own Utils… */
function canonicalSource() {
  const api = fs.readFileSync(path.join(ROOT, 'js/api.js'), 'utf8');
  const m = api.match(/^[ \t]*esc: (\(s\) => [^\n]*?),[ \t]*$/m);
  return m ? m[1] : null;
}
/* …and as a function. */
function canonical() {
  const src = canonicalSource();
  return src ? new Function('return ' + src)() : null;
}

/* The page's escaper AS THE PAGE RUNS IT: with Utils loaded, so the call
   goes through the canonical one. */
function fn(src, name = '_esc') {
  const e = expression(src, name);
  const c = canonical();
  return e && c ? new Function('Utils', 'return ' + e)({ esc: c }) : null;
}

/* And as it runs where Utils is not loaded: its own fallback. */
function fallback(src, name = '_esc') {
  const e = expression(src, name);
  return e ? new Function('return ' + e)() : null;
}

/* For pasting into a stand-in page or script: the statement, preceded by
   the canonical Utils.esc if the page has not loaded js/api.js itself.

   Pasting the statement alone would test the FALLBACK — the branch the real
   page never takes, because the real page always has Utils. A check that
   renders a hostile name through the fallback and passes has said nothing
   about what a client's browser runs.

   Assigned to globalThis rather than declared, so a page that goes on to
   load js/api.js (`const Utils = …`) in a LATER script does not collide with
   it. A stand-in that declares its own `const Utils` in the SAME script
   cannot use this — `typeof` of a const before its declaration throws — and
   should take statement() and put canonicalSource() into its own Utils. */
function asPageRuns(src, name = '_esc') {
  const st = statement(src, name), c = canonicalSource();
  if (!st || !c) return null;
  return `if (typeof Utils === 'undefined') { globalThis.Utils = { esc: ${c} }; }\n${st}`;
}

module.exports = { statement, expression, canonical, canonicalSource, fn, fallback, asPageRuns };
