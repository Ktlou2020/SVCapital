#!/usr/bin/env node
/* Text a client typed must not reach innerHTML unescaped.
 *
 * The inline handlers were swept first, because an apostrophe in a surname
 * genuinely broke them — S'busiso, Ma'roof and MEN'S FORUM(CMF) had five
 * money-adjacent buttons silently dead. That sweep left the rest of the console:
 * roughly a hundred interpolations of the same fields into markup that is not a
 * handler attribute.
 *
 * Most were harmless in practice and none was known to be exploited: the write
 * paths are closed (non-privileged writes are stripped at the server, email and
 * id_number refused) and the stored-markup audit reports what is actually
 * sitting in the database. But "closed today" and "safe" are different claims,
 * and neither survives a migration, an import, or a column that was not on the
 * strip list. The escaping is the part that holds regardless.
 *
 * WHAT COUNTS AS A FINDING
 *
 * A `${…}` inside a template literal that contains real markup, whose expression
 * still names a field a person can type after every `_esc(…)` call and string
 * literal is removed from it. That last step matters: `${_esc(a)} ${b}` must
 * report b and not be excused by a, and `${x ? 'yes' : 'no'}` on a tainted x is
 * not a finding because neither branch carries the value.
 *
 * Sort comparators, search haystacks, CSV rows and toast strings are not markup
 * and are not scanned — three separate local helpers in this file are called
 * `esc` and escape for CSV, which is why the check looks for `_esc` specifically.
 *
 * Run: node scripts/check-markup-interpolation.cjs
 */
'use strict';

const fs   = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');

/* Two consoles now, checked by the same machinery.
 *
 * The Fund Ops console was added after the admin sweep and had no escaper at
 * all — a second detector written for it would have drifted from this one, and
 * the two disagreeing about what counts is how a residue survives a sweep.
 *
 * SAFE differs per file only because the number and badge helpers are named
 * differently in each; the taint list is shared, because it describes the
 * database, not the console. */
const TARGETS = [
  { rel: 'admin/js/admin.js',
    safe: /^(Utils\.(rand|pct|date|dateTime|num|money|statusBadge|productInfo|initials|poolFillPct|effectiveRate)|Number|parseFloat|parseInt|encodeURIComponent|String\(.*\)\.length)\s*\(/ },
  { rel: 'fund/js/fund.js',
    safe: /^(fmt\.(rand|randK|pct|date|dateTime|num|days|money)|(product|runStatus|runType|poolStatus|schedStatus)Badge|Number|parseFloat|parseInt|Math\.\w+|encodeURIComponent|String\(.*\)\.length)\s*\(/ },
];
const ONLY = (process.argv.find(a => a.startsWith('--file=')) || '').slice(7);
const FILES = ONLY ? TARGETS.filter(t => t.rel === ONLY) : TARGETS;

let FILE, SRC, SAFE_CALL;

/* Fields a client, a sub-account holder or a ticket author can type. The
   denormalised copies are included deliberately: investor_name is written onto
   transactions, investments and maturity rows, and is the same text. */
const TAINTED = /\b(first_name|last_name|investor_name|full_name|nickname|email|phone|id_number|address|city|province|bank_name|account_holder|description|notes?|message|subject|body|reason|comment|reference|pool_name|title|file\.name|\bname\b|\w+_name|product_label|\w+_message|\w+_reason|\w+_notes?|\w+_title|\w+_description|\w+_text)\b/;

/* Helpers that produce their own safe output — numbers, dates, fixed badge
   markup — are listed per target above. Escaping their result would show
   entities to the operator. */

/* Template literals, with nesting tracked so an inner literal inside ${…} is
   collected in its own right rather than swallowed by the outer one. */
function templateLiterals(src) {
  const out = [], stack = [];
  const top = () => stack[stack.length - 1];
  const inCode = () => !stack.length || top().type === 'sub';
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === '\\') { i++; continue; }
    /* CODE, as opposed to the text of a literal: the top level of the file,
       and the inside of a ${…}. Three things in code are not what they look
       like, and this scanner used to know none of them.

       A `}` closed the substitution it was in — whichever `}` came first. So
       the body of `${rows.map(r => { … })}` ended the substitution at its own
       closing brace, the literal the row was built in was then read as the
       END of the outer one, and everything after it in that function was
       scanned inside-out or not at all. Four unescaped client values sat in
       those blind stretches of the admin console — an email address, a
       product label, an error message, a search-result subtitle — through
       every run of this check.

       A backtick or a brace inside a comment or a quoted string is not
       syntax either: "the `status` column" in a comment opened a literal
       that never closed. */
    if (inCode()) {
      if (c === '/' && src[i + 1] === '/') { while (i < src.length && src[i] !== '\n') i++; continue; }
      if (c === '/' && src[i + 1] === '*') { i = src.indexOf('*/', i + 2); if (i < 0) break; i++; continue; }
      if (c === "'" || c === '"') {
        const q = c; i++;
        while (i < src.length && src[i] !== q && src[i] !== '\n') { if (src[i] === '\\') i++; i++; }
        continue;
      }
      if (c === '{' && stack.length) { top().depth++; continue; }
      if (c === '}' && stack.length) {
        if (top().depth > 0) { top().depth--; continue; }
        stack.pop(); continue;
      }
    }
    if (c === '`') {
      if (stack.length && top().type === 'tpl') out.push({ start: stack.pop().start, end: i });
      else stack.push({ type: 'tpl', start: i });
      continue;
    }
    if (c === '$' && src[i + 1] === '{' && stack.length && top().type === 'tpl') {
      stack.push({ type: 'sub', depth: 0 }); i++; continue;
    }
  }
  return out;
}

/* Remove every _esc(…) call, balanced, along with its argument. What is left is
   the part of the expression that reaches the page raw. */
function stripEscaped(expr) {
  let s = expr, guard = 0;
  while (guard++ < 40) {
    const at = s.search(/(^|[^A-Za-z0-9_$])_esc\s*\(/);
    if (at < 0) break;
    const open = s.indexOf('(', at);
    let i = open, depth = 0;
    for (; i < s.length; i++) {
      if (s[i] === '(') depth++;
      else if (s[i] === ')') { depth--; if (depth === 0) break; }
    }
    if (i >= s.length) break;
    s = s.slice(0, at === 0 ? 0 : at + 1) + ' SAFE ' + s.slice(i + 1);
  }
  return s;
}

const stripStrings = s => s.replace(/'(?:[^'\\]|\\.)*'/g, "''").replace(/"(?:[^"\\]|\\.)*"/g, '""');

/* A ternary may TEST a tainted value and print only constants —
   `${(inv.province||'') === p ? 'selected' : ''}` decides an attribute, it does
   not carry the province into the page. Reporting those would push someone to
   "fix" them by wrapping a literal in _esc, which is noise that makes the real
   findings harder to see. Only the branches are examined; the condition is not
   printed. Split at the top level so a nested ternary inside a branch still
   gets looked at. */
function ternaryBranches(expr) {
  let depth = 0, q = -1;
  for (let i = 0; i < expr.length; i++) {
    const c = expr[i];
    if ('([{'.includes(c)) depth++;
    else if (')]}'.includes(c)) depth--;
    else if (c === '?' && depth === 0 && expr[i + 1] !== '.' && expr[i + 1] !== '?') { q = i; break; }
  }
  if (q < 0) return null;
  depth = 0;
  for (let i = q + 1; i < expr.length; i++) {
    const c = expr[i];
    if ('([{'.includes(c)) depth++;
    else if (')]}'.includes(c)) depth--;
    else if (c === '?' && depth === 0) return null;      // nested ternary, treat whole thing as printed
    else if (c === ':' && depth === 0) return [expr.slice(q + 1, i), expr.slice(i + 1)];
  }
  return null;
}

/* Does this expression CALL a local helper that returns markup?
 *
 * `${card('…', maxSeg.name + ' is largest', …)}` is tainted, but wrapping the
 * whole call in _esc escapes the card's own HTML and renders a wall of angle
 * brackets to the operator. The value has to be escaped where it goes IN, not
 * where the finished markup comes out. --fix wrapped exactly one of these
 * before this rail existed, and it looked right in the diff.
 *
 * Detected by finding the helper's own definition and asking whether it
 * produces a template literal containing a tag. */
function callsMarkupHelper(expr, src) {
  const m = /^([A-Za-z_$][\w$]*)\s*\(/.exec(expr.trim());
  if (!m) return null;
  const name = m[1];
  const def = new RegExp(`(?:const|let|var)\\s+${name}\\s*=[^;]{0,200}?\`|function\\s+${name}\\s*\\(`).exec(src);
  if (!def) return null;
  const after = src.slice(def.index, def.index + 900);
  return /`[^`]*<[a-zA-Z][a-zA-Z0-9-]*[\s>/]/.test(after) ? name : null;
}

/* What actually reaches the page: a ternary contributes only its branches. */
function printedPart(expr) {
  const t = ternaryBranches(expr);
  return t ? t.map(printedPart).join(' ') : expr;
}

/* The top-level `${…}` spans of one literal, found by walking rather than by
   regex, so nesting is respected: braces, nested literals and quoted strings
   all keep their own depth. */
function substitutions(lit) {
  const out = [];
  let i = lit.start + 1;
  while (i < lit.end) {
    const c = SRC[i];
    if (c === '\\') { i += 2; continue; }
    if (c === '$' && SRC[i + 1] === '{') {
      const start = i;
      let depth = 0; i += 1;
      for (; i < lit.end; i++) {
        const d = SRC[i];
        if (d === '\\') { i++; continue; }
        if (d === "'" || d === '"') {                     // skip a quoted string whole
          const q = d; i++;
          while (i < lit.end && SRC[i] !== q) { if (SRC[i] === '\\') i++; i++; }
          continue;
        }
        if (d === '`') {                                  // skip a nested literal whole
          let td = 0; i++;
          while (i < lit.end) {
            if (SRC[i] === '\\') { i += 2; continue; }
            if (SRC[i] === '$' && SRC[i + 1] === '{') { td++; i += 2; continue; }
            if (SRC[i] === '}' && td > 0) { td--; i++; continue; }
            if (SRC[i] === '`' && td === 0) break;
            i++;
          }
          continue;
        }
        if (d === '{') depth++;
        else if (d === '}') { depth--; if (depth === 0) { out.push({ start, end: i + 1 }); break; } }
      }
      i++;
      continue;
    }
    i++;
  }
  return out;
}

/* A call to a local helper that escapes what it is given.
 *
 *   const row = (label, value) => `<span>${_esc(label)}</span><b>${_esc(value || '—')}</b>`;
 *   …${row('Bank', inv.foreign_bank_name)}…
 *
 * The value is typed text and nothing at the call site escapes it — but the
 * helper does, and wrapping the argument as well would print &amp;amp; to the
 * operator. So the call is cleared, on evidence and not on the helper's name:
 * the nearest definition of that name above the call is read, and every
 * parameter that RECEIVES a tainted argument must be escaped everywhere the
 * helper prints it. Several helpers in this file are called `row`; some
 * escape and some do not, and the ones that do not stay findings.
 */
function splitArgs(inner) {
  const out = []; let depth = 0, q = null, cur = '';
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i];
    if (q) { cur += c; if (c === '\\') { cur += inner[++i] || ''; } else if (c === q) q = null; continue; }
    if (c === "'" || c === '"' || c === '`') { q = c; cur += c; continue; }
    if ('([{'.includes(c)) depth++;
    if (')]}'.includes(c)) depth--;
    if (c === ',' && depth === 0) { out.push(cur.trim()); cur = ''; continue; }
    cur += c;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

function callsEscapingHelper(expr, offset) {
  const call = expr.match(/^([A-Za-z_$][\w$]*)\s*\(([\s\S]*)\)$/);
  if (!call) return false;
  const [, name, inner] = call;
  /* The nearest definition above the call site. */
  const defRe = new RegExp('(?:const|let|var)\\s+' + name + '\\s*=\\s*\\(([^)]*)\\)\\s*=>', 'g');
  let def = null, m;
  const before = SRC.slice(0, offset);
  while ((m = defRe.exec(before))) def = m;
  if (!def) return false;
  const params = def[1].split(',').map(x => x.trim().replace(/\s*=.*$/, '')).filter(Boolean);
  const bodyStart = def.index + def[0].length;
  /* The body: up to the statement's end. A helper longer than this is not
     the one-expression kind this is about. */
  const tail = SRC.slice(bodyStart, bodyStart + 1500);
  const end  = tail.search(/;\s*\n/);
  if (end < 0) return false;
  const body = tail.slice(0, end);
  const args = splitArgs(inner);
  for (let i = 0; i < args.length; i++) {
    if (!TAINTED.test(stripStrings(stripEscaped(args[i])))) continue;
    const param = params[i];
    if (!param) return false;
    /* Every ${…} in the body that mentions this parameter must be clean once
       its _esc(…) calls are taken out. */
    const subs = body.match(/\$\{[^{}]*(?:\{[^{}]*\}[^{}]*)*\}/g) || [];
    const word = new RegExp('(^|[^\\w$.])' + param.replace(/\$/g, '\\$') + '(?![\\w$])');
    if (!subs.some(x => word.test(x))) return false;                 // the helper does not print it at all: not this pattern
    for (const sub of subs) {
      const printed = printedPart(sub.slice(2, -1));
      if (word.test(stripStrings(stripEscaped(printed)))) return false;
    }
  }
  return true;
}

function findings() {
  const lits = templateLiterals(SRC).filter(l =>
    /<[a-zA-Z][a-zA-Z0-9-]*[\s>/]/.test(SRC.slice(l.start, l.end)));

  const lineStarts = [];
  { let n = 0; for (const ln of SRC.split('\n')) { lineStarts.push(n); n += ln.length + 1; } }
  const lineOf = off => { let lo = 0, hi = lineStarts.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (lineStarts[m] <= off) lo = m; else hi = m - 1; } return lo + 1; };

  const seen = new Set(), out = [];
  for (const l of lits) {
    for (const sub of substitutions(l)) {
      const expr = SRC.slice(sub.start + 2, sub.end - 1).trim();
      /* A substitution holding its own template literal is a block of code —
         a .map() body, a helper call — not a value being printed. Its markup
         is a literal in its own right and is scanned as one. Matching `${…}`
         with a regex over the outer literal's raw text did not know that: it
         reached inside those blocks and reported ordinary statements, and the
         fixer then wrapped a variable's CONSTRUCTION in _esc while the sink
         escaped it again. */
      if (!expr || expr.includes('`')) continue;
      if (SAFE_CALL.test(expr)) continue;
      const bare = stripStrings(stripEscaped(printedPart(expr)));
      if (!TAINTED.test(bare)) continue;
      if (callsEscapingHelper(expr, sub.start)) continue;
      /* Deduped on the OFFSET, not on line+expression. Nested literals mean
         the same physical `${…}` is reached several times and must collapse to
         one finding — but two distinct occurrences of the same expression on
         one line are two findings. Keying on line+expr conflated those: it
         dropped the second, --fix left it behind, and the sweep needed a
         second pass to converge. */
      const start = sub.start;
      const line = lineOf(start);
      if (seen.has(start)) continue;
      seen.add(start);
      out.push({ line, start, end: sub.end, raw: expr,
                 markupHelper: callsMarkupHelper(expr, SRC),
                 expr: expr.replace(/\s+/g, ' ').slice(0, 120) });
    }
  }
  return out.sort((a, b) => a.line - b.line);
}

/* Analysis is per file: FILE/SRC/SAFE_CALL are rebound for each target and the
   pure functions above read them. */
function analyse(target) {
  FILE = path.join(ROOT, target.rel);
  SRC = fs.readFileSync(FILE, 'utf8');
  SAFE_CALL = target.safe;
  return findings();
}

/* --fix wraps each finding in _esc at the point of interpolation, using the
   SAME detection as the report. A separate fixer would drift from the check
   that guards it, and the two disagreeing about what counts is exactly how a
   sweep like this leaves a residue behind.

   Escaping happens at the sink rather than where the value is built: a variable
   escaped at construction is "already HTML" and quietly wrong the next time it
   is used for a title attribute, a CSV cell or a comparison. */
if (process.argv.includes('--fix')) {
  for (const target of FILES) {
    const all = analyse(target).sort((a, b) => b.start - a.start);  // back to front, so offsets hold
    if (!all.length) { console.log(`${target.rel}: already clean`); continue; }
    /* A call that returns markup is left for a person: escaping its result
       would show the operator the HTML instead of rendering it. */
    const manual = all.filter(f => f.markupHelper);
    const edits  = all.filter(f => !f.markupHelper);
    let out = SRC;
    for (const f of edits) out = out.slice(0, f.start) + '${_esc(' + f.raw.trim() + ')}' + out.slice(f.end);
    if (edits.length) fs.writeFileSync(FILE, out);
    console.log(`${target.rel}: wrapped ${edits.length} interpolation(s) in _esc`);
    for (const f of manual)
      console.log(`  ! ${target.rel}:${f.line} calls ${f.markupHelper}(), which returns markup — ` +
                  `escape the argument inside the call, not the call itself:\n      ${f.expr}`);
  }
  process.exit(0);
}

if (process.argv.includes('--list')) {
  for (const target of FILES) {
    const list = analyse(target);
    console.log(`\n${target.rel}: ${list.length} unescaped tainted interpolation(s) in markup`);
    for (const f of list) console.log(`  ${target.rel}:${f.line}  ${f.expr}`);
  }
  process.exit(0);
}

let pass = 0, fail = 0;
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}${detail ? `\n      ${detail}` : ''}`); }
};

console.log('\nno client-typed text reaches innerHTML unescaped');
for (const target of FILES) {
  const list = analyse(target);
  ok(`${target.rel} is clean`, list.length === 0,
     list.length
       ? list.slice(0, 20).map(f => `${target.rel}:${f.line}  ${f.expr}`).join('\n      ') +
         (list.length > 20 ? `\n      …and ${list.length - 20} more (run with --list)` : '')
       : '');
}

/* The detector has to be able to see a defect, or a clean run means nothing.
   Both directions are exercised on synthetic input rather than trusted. */
console.log('\nthe detector itself works');
{
  const probe = (expr, hasMarkup = true) => {
    const body = hasMarkup ? '`<div>${' + expr + '}</div>`' : '`${' + expr + '}`';
    const saveSrc = body;
    const lits = templateLiterals(saveSrc).filter(l =>
      /<[a-zA-Z][a-zA-Z0-9-]*[\s>/]/.test(saveSrc.slice(l.start, l.end)));
    if (!lits.length) return false;
    const inner = saveSrc.slice(lits[0].start, lits[0].end);
    const m = [...inner.matchAll(/\$\{([^{}]*(?:\{[^{}]*\}[^{}]*)*)\}/g)][0];
    if (!m) return false;
    const e = m[1].trim();
    if (SAFE_CALL.test(e)) return false;
    return TAINTED.test(stripStrings(stripEscaped(printedPart(e))));
  };

  ok('a raw name is caught',                probe('inv.first_name'));
  ok('an escaped one is not',              !probe('_esc(inv.first_name)'));
  ok('escaped beside raw still reports',    probe('_esc(a.first_name) + b.last_name'),
     'one escaped value must not excuse an unescaped one next to it');
  ok('a nested _esc is unwrapped correctly',!probe('_esc(x.email || fallbackFn(y))'));
  ok('a constant ternary on a tainted test is not a finding',
     !probe("(inv.province || '') === p ? 'selected' : ''"),
     'the value is tested, not printed');
  ok('but printing either branch is',       probe("x ? inv.email : ''"));
  ok('a number helper is not a finding',   !probe('Utils.rand(t.amount)'));
  ok('and text outside markup is ignored', !probe('inv.first_name', false),
     'CSV rows, sort keys and search haystacks are not sinks');
}

/* The scanner, on whole source rather than one expression. These are the
   shapes it could not read, each of which hid real unescaped values from
   every earlier run. */
console.log('\nand it reads the code the values are actually written in');
{
  const scan = source => {
    const save = [SRC, SAFE_CALL];
    SRC = source; SAFE_CALL = FILES[0].safe;
    try { return findings().map(f => f.expr); } finally { [SRC, SAFE_CALL] = save; }
  };
  const BT = '`';
  /* A row built inside a .map() whose body is a block. The block's closing
     brace used to end the substitution, and the row's literal was then read
     as the end of the outer one. */
  const nested = 'el.innerHTML = ' + BT + '<table>${rows.map(r => {\n'
    + '  const n = r.count + 1;\n'
    + '  if (n > 1) { total += n; }\n'
    + '  return ' + BT + '<tr><td>${r.email}</td></tr>' + BT + ';\n'
    + '}).join("")}</table>' + BT + ';\n';
  ok('a value printed inside a .map() with a block body is found', scan(nested).includes('r.email'), JSON.stringify(scan(nested)));
  const afterBlock = nested + 'box.innerHTML = ' + BT + '<p>${inv.first_name}</p>' + BT + ';\n';
  ok('and so is everything after that block', scan(afterBlock).includes('inv.first_name'), JSON.stringify(scan(afterBlock)));
  /* A backtick in a comment, and a brace in a string, inside the code. */
  const comment = 'el.innerHTML = ' + BT + '<ul>${items.map(i => {\n'
    + '  /* the ' + BT + 'status' + BT + ' column is shown as a badge */\n'
    + '  // don' + "'" + 't close on }\n'
    + '  const open = "{";\n'
    + '  return ' + BT + '<li>${i.email}</li>' + BT + ';\n'
    + '}).join("")}</ul>' + BT + ';\n';
  ok('a backtick in a comment or a brace in a string does not derail it', scan(comment).includes('i.email'), JSON.stringify(scan(comment)));
  ok('an escaped value in the same place is still clean',
     scan(nested.replace('${r.email}', '${_esc(r.email)}')).length === 0, JSON.stringify(scan(nested.replace('${r.email}', '${_esc(r.email)}'))));

  /* The names the four missed values went by. */
  const one = e => scan('el.innerHTML = ' + BT + '<div>${' + e + '}</div>' + BT + ';');
  for (const e of ['e.error_message', 'r.product_label', 'f.field_name', 'k.file_name', 'r.rejection_reason', 'r.sub_account_name']) {
    ok(`${e} counts as typed text`, one(e).length === 1, JSON.stringify(one(e)));
  }
  ok('a code-defined label does not', one('tab.label').length === 0 && one('level_label').length === 0);

  /* A helper that escapes its argument clears the call; one that does not,
     does not — whatever it is called. */
  const helper = body => 'const row = (label, value) => ' + BT + body + BT + ';\n'
    + 'el.innerHTML = ' + BT + '<div>${row("Bank", inv.bank_name)}</div>' + BT + ';\n';
  ok('a call to a helper that escapes the value is not a finding',
     scan(helper('<span>${_esc(label)}</span><b>${_esc(value || "—")}</b>')).length === 0,
     JSON.stringify(scan(helper('<span>${_esc(label)}</span><b>${_esc(value || "—")}</b>'))));
  ok('a call to a helper of the same name that does not escape it, is',
     scan(helper('<span>${_esc(label)}</span><b>${value || "—"}</b>')).length === 1,
     JSON.stringify(scan(helper('<span>${_esc(label)}</span><b>${value || "—"}</b>'))));
  ok('nor is a helper that escapes it in one place and prints it raw in another',
     scan(helper('<b title="${value}">${_esc(value)}</b>')).length === 1);
  /* Cleared only when the escaping can be SEEN. A helper whose template
     never prints the value does something else with it — passes it on,
     concatenates it — and that is not taken on trust. */
  ok('nor one where the value is not seen being printed at all',
     scan(helper('<span>${_esc(label)}</span>')).length === 1, JSON.stringify(scan(helper('<span>${_esc(label)}</span>'))));
}

console.log('\nnothing is escaped twice');
{
  /* The failure mode of a sweep like this is not a missed site, it is a value
     escaped at construction AND again at the sink, which shows the operator
     &amp;#39; where a client typed an apostrophe. Asserted by round-tripping a
     name through the shipped _esc in a browser: escaped once, the rendered
     text must equal the input exactly. */
  const doubled = [...SRC.matchAll(/_esc\([^)]*_esc\(/g)].length;
  ok('no expression escapes inside another', doubled === 0, `${doubled} nested _esc calls`);

  const CHROME = require('./lib/chromium.cjs').findChromium();
  const escSrc = require(path.join(ROOT, 'scripts/lib/lift-esc.cjs')).asPageRuns(SRC);
  ok('the shipped _esc was found', !!escSrc);

  if (!CHROME) {
    console.log('  SKIP  no headless Chromium — the round trip was not rendered');
  } else {
    const os = require('os');
    const { execFileSync } = require('child_process');
    const NAME = `Mokoena & Sons <img src=x onerror="window.pwned=1"> O'Brien`;
    const page = `<!doctype html><meta charset="utf-8"><body><div id="h"></div><div id="a"></div><div id="out"></div><script>
${escSrc}
window.pwned = 0;
var v = ${JSON.stringify(NAME)};
document.getElementById('h').innerHTML = '<td><div class="td-strong clip">' + _esc(v) + '</div></td>';
document.getElementById('a').innerHTML = '<li data-name="' + _esc(v) + '"><span>' + _esc(v) + '</span></li>';
document.getElementById('out').textContent = JSON.stringify({
  pwned: window.pwned,
  imgs: document.querySelectorAll('#h img,#a img').length,
  roundTrip: document.getElementById('h').textContent === v,
  attr: document.querySelector('#a li').getAttribute('data-name') === v,
});
<\/script></body>`;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'escrt-'));
    const file = path.join(dir, 'p.html');
    fs.writeFileSync(file, page);
    let dom = '';
    try {
      dom = execFileSync(CHROME, ['--headless', '--disable-gpu', '--no-sandbox',
        '--virtual-time-budget=4000', '--dump-dom', 'file://' + file],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 30000 });
    } catch (err) { dom = (err.stdout || '').toString(); }
    const mm = dom.match(/id="out">([^<]*)</);
    let r = null;
    try { r = JSON.parse((mm ? mm[1] : '').replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')); }
    catch (_) { /* reported below */ }
    ok('the page reported', !!r, (mm ? mm[1] : dom).slice(0, 200));
    if (r) {
      ok('the name renders as typed, escaped exactly once', r.roundTrip === true,
         'a second escape would show &amp;#39; where the client typed an apostrophe');
      ok('and survives an attribute unchanged', r.attr === true);
      ok('markup in a name does not execute', r.pwned === 0);
      ok('and creates no element', r.imgs === 0, `${r.imgs} <img>`);
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
