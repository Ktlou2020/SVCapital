#!/usr/bin/env node
/* The client-facing page for the notice fund says what the fund does.
 *
 * ASKED FOR: "Build the client facing document for the Groups Notice
 * product."
 *
 * A product document is not a template. The constitution and the
 * investment policy are the GROUP'S documents, which they fill in and
 * adopt; this one describes a product of OURS, so every figure on it is a
 * claim we are making to people deciding where to put a savings club's
 * money.
 *
 * WHICH IS WHY THIS CHECK EXISTS AT ALL. A document like this rots in one
 * direction: the code changes and the page goes on saying what used to be
 * true. The fee moves, the notice period moves, a role is added to the
 * list that may give notice — and nobody re-reads an HTML file in the
 * repository root. So the page's load-bearing claims are pinned to the
 * code they describe, and when one moves this fails rather than the page
 * quietly misleading a group.
 *
 * It also holds the two things that must not drift the other way:
 *  - the page must NEVER call the return guaranteed. The rate is declared
 *    before a month, amendable while it runs, and replaced by an actual
 *    once it ends. services/noticeFund.js says "It is a PROJECTION: the
 *    screens call it that, and nothing here or on them calls it a
 *    guarantee." Nor may the page.
 *  - the draft notice must be gated on the fund's OWN switch. The fund is
 *    held off until finance and compliance have approved "the fund, its
 *    documents and its pricing", and this page is one of those documents:
 *    there is no state in which a group can put money in while the page
 *    still calls itself a draft, nor one where the page goes live while
 *    the fund has not.
 *
 * Run: node server/scripts/check-notice-fund-document.cjs
 */
'use strict';

const fs   = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');

let pass = 0, fail = 0;
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}${detail ? `\n      ${detail}` : ''}`); }
};

const DOC    = read('group-notice-fund.html');
const RULES  = read('server/services/noticeFund.js');
const SCHEMA = read(path.join('server', 'db', 'setup.js'));
const ROUTES = read('server/routes/stokvels.js');
const LEGAL  = read('server/routes/legal.js');

/* ONLY THE WORDS A READER SEES. The comments in the page quote the rules
   they implement, so a claim could otherwise be satisfied by a comment
   explaining the claim rather than by anything on the screen. */
const PROSE = DOC.replace(/<!--[\s\S]*?-->/g, ' ')
                 .replace(/<script[\s\S]*?<\/script>/gi, ' ')
                 .replace(/<[^>]+>/g, ' ')
                 .replace(/&nbsp;/g, ' ').replace(/&mdash;/g, '—')
                 .replace(/&rsquo;/g, '’').replace(/&amp;/g, '&')
                 .replace(/\s+/g, ' ')
                 /* A stripped tag leaves a space behind, so "wallet</strong>,"
                    comes out as "wallet ," and a claim written as one phrase
                    no longer reads as one. */
                 .replace(/\s+([,.;:!?])/g, '$1');

console.log('\nthe page exists, and says it is a draft until the fund is open');
{
  ok('there is a client-facing page for the fund', DOC.length > 2000, `${DOC.length} bytes`);
  ok('it is not indexed while it is a draft',
     /<meta name="robots" content="noindex, nofollow"/.test(DOC),
     'a product that is not open should not be in search results');
  ok('it carries a draft notice', /id="tpDraft"/.test(DOC));

  /* THE GATE IS THE FUND'S OWN SWITCH, not the templates' one. Reading
     group_templates_live here would clear the draft notice the day the
     constitution template was approved, on a page about a fund nobody
     can yet put money into. */
  ok('AND THE NOTICE IS GATED ON THE FUND BEING LIVE',
     /d\.notice_fund_live === true/.test(DOC),
     'templates_live is a different decision about different documents');
  ok('  which the gate endpoint actually reports',
     /notice_fund_live:/.test(LEGAL) && /'notice_fund_live'/.test(LEGAL),
     'the page would otherwise read undefined and stay a draft for ever');
  ok('  and the platform holds that switch off until it is signed off',
     /'notice_fund_live', 'false'/.test(SCHEMA)
     && /approved the fund, its documents and its pricing/.test(SCHEMA),
     'this page is one of those documents');
}

console.log('\nand the fee it quotes is the fee the code charges');
{
  const FEES = read('server/services/poolFees.js');
  const pct = (FEES.match(/const PLATFORM_FEE_PCT = ([\d.]+)/) || [])[1];
  ok('the platform fee is findable in the code', pct === '0.01', String(pct));
  ok('AND THE PAGE SAYS 1%', /platform fee of 1%/i.test(PROSE), PROSE.slice(0, 200));

  /* ON TOP, which is the half a group gets wrong. The approved amount
     reaches the fund and the wallet pays that plus the fee. */
  ok('  and says it is charged ON TOP of what goes in',
     /charged on top of what you put in/i.test(PROSE),
     'a fee taken out of the deposit would mean less reaching the fund');
  ok('  which is what the service does',
     /THE 1% PLATFORM FEE IS CHARGED ON TOP/.test(RULES));
  /* SECTION BY SECTION. The page states the arithmetic twice \u2014 once
     where the fee is explained and again in the worked example \u2014 and a
     probe over the whole page is satisfied by either, so one of them
     could go wrong and still pass. */
  const section = (from, to) => {
    const a = PROSE.indexOf(from);
    const b = a >= 0 ? PROSE.indexOf(to, a) : -1;
    return a >= 0 && b > a ? PROSE.slice(a, b) : '';
  };
  const putting = section('2. Putting money in', '3. What the money earns');
  const example = section('5. A worked example', '6. How it shows');
  ok('the two sections that carry the arithmetic are findable',
     !!putting && !!example, `${putting.length} / ${example.length}`);
  ok('  the fee section shows R100 000 in, R101 000 out of the wallet',
     /R100 000[\s\S]{0,160}R101 000/.test(putting), putting.slice(0, 200));
  ok('  and the worked example shows it too',
     /R101 000[\s\S]{0,200}R100 000/.test(example)
     || /R100 000[\s\S]{0,200}R101 000/.test(example), example.slice(0, 200));

  /* AND THE MINIMUM IS MEASURED ON THE RIGHT SIDE OF THE FEE. */
  ok('AND THE MINIMUM IS MEASURED ON WHAT REACHES THE FUND',
     /minimum[\s\S]{0,160}amount reaching the fund/i.test(PROSE), PROSE.slice(0, 200));
  ok('  as the service says',
     /minimum is tested against the amount reaching the fund, never against the wallet spend/
       .test(RULES.replace(/\s+/g, ' ')));
}

console.log('\nand the notice period it quotes is the one the record enforces');
{
  ok('the schema requires at least 30 days',
     /notice_days\s+INT\s+NOT NULL DEFAULT 30 CHECK \(notice_days >= 30\)/.test(SCHEMA));
  ok('AND THE PAGE SAYS NO SOONER THAN 30 DAYS',
     /no sooner than 30 days/i.test(PROSE), PROSE.slice(0, 200));
  ok('  and allows for a fund with a longer one',
     /longer, if the fund your group is in has a longer notice period/i.test(PROSE),
     'notice_days is a per-fund setting, not a constant');
  ok('AND THAT IT IS PRICED ON THE DAY THE NOTICE ENDS',
     /priced on the day the notice ends/i.test(PROSE),
     'not the day you asked — the two differ by the notice period');
  /* The phrase lives in the schema header, which is where the record's
     own rules are written down. */
  ok('  which is what the record says',
     /money out is priced on the day its notice ends/.test(SCHEMA.replace(/\s+/g, ' ')));
}

console.log('\nand it is honest about where the money lands');
{
  /* THE THING A MEMBER MOST NEEDS TO KNOW. Money out of the fund is not
     money out of the group: it lands in the group wallet and still needs
     the signatories before it can leave. */
  ok('THE PAGE SAYS IT IS PAID TO THE GROUP WALLET, NOT TO A PERSON',
     /group’s wallet, never to a person/i.test(PROSE), PROSE.slice(0, 200));
  ok('  and that it still needs the signatories to leave the group',
     /still needs the signatories’ approval/i.test(PROSE), PROSE.slice(0, 200));
  ok('  which is what the service says',
     /goes back to the group's wallet, where it is still the group's/i
       .test(RULES.replace(/\s+/g, ' ')));

  ok('AND NAMES WHO MAY GIVE NOTICE',
     /chairperson, the secretary, the treasurer or any signatory can give notice/i.test(PROSE),
     PROSE.slice(0, 200));
  ok('  the same four the route admits',
     /Only the chairperson, secretary, treasurer or a signatory can take money out of the fund/
       .test(ROUTES));

  ok('and that only one notice may be waiting', /one notice at a time/i.test(PROSE));
  ok('  which is what the service enforces',
     /already has a withdrawal from the fund waiting/.test(RULES));
}

console.log('\nand it never calls the return a promise');
{
  ok('THE PAGE CALLS IT A PROJECTION',
     /projection, not a promise/i.test(PROSE), PROSE.slice(0, 200));
  ok('  and says the actual replaces it and is final',
     /actual[\s\S]{0,200}final/i.test(PROSE), PROSE.slice(0, 200));
  ok('  and that the actual can come in under the projection',
     /actual can be lower than the projection/i.test(PROSE), PROSE.slice(0, 200));

  /* THE WORDS THAT MUST NOT APPEAR. A product document for a savings
     club is exactly where a guarantee would do the most damage. */
  for (const banned of [/\bguaranteed\s+return/i, /\breturns?\s+(?:are|is)\s+guaranteed/i,
                        /\bcapital\s+(?:is\s+)?guaranteed/i, /\brisk[- ]free\b/i,
                        /\bno\s+risk\b/i, /\bassured\s+return/i]) {
    ok(`  and never says ${String(banned)}`, !banned.test(PROSE),
       (PROSE.match(banned) || [''])[0]);
  }

  /* AND THE ILLUSTRATION IS MARKED AS ONE. The page needs a number to
     show the arithmetic with, and a number on a product page is read as
     an offer unless it says otherwise. */
  ok('AND THE EXAMPLE RATE IS MARKED AN ILLUSTRATION',
     /an illustration, not a rate we are offering/i.test(PROSE),
     '0.8% on a product page reads as an offer unless it says it is not');
  ok('  with arithmetic that is right', /R100 800/.test(PROSE),
     'R100 000 at 0.8% for a month is R100 800');
}

console.log('\nand it says what the fund is not');
{
  ok('NOT A BANK, AND NOT A DEPOSIT',
     /not a bank account and SV Capital is not a bank/i.test(PROSE)
     && /not covered by the Deposit Insurance Scheme/i.test(PROSE), PROSE.slice(0, 200));
  ok('  and not instant access',
     /not an emergency fund/i.test(PROSE) && /not instant access/i.test(PROSE),
     PROSE.slice(0, 200));
  ok('  and that past returns are not a guide', /past returns are not a guide/i.test(PROSE));
  ok('AND IT CARRIES THE FSP DISCLOSURE',
     /FSP 52449/.test(PROSE) && /SmartVest Financial Services/.test(PROSE), PROSE.slice(0, 200));
  ok('  and says it is not advice',
     /not financial (?:or legal )?advice/i.test(PROSE), PROSE.slice(0, 200));
}

console.log('\nand it is a product page, not a template');
{
  /* The other two are the GROUP'S documents and are filled in on screen.
     This one describes a product of ours: an editable field on it would
     invite a group to change the terms of something they do not own. */
  ok('NOTHING ON IT IS EDITABLE', !/contenteditable/.test(DOC),
     'the constitution and policy templates are editable because they are '
     + 'the group’s own documents; this one is not');
  ok('it sits with the other group documents',
     /group-constitution-template\.html/.test(DOC)
     && /group-investment-policy-template\.html/.test(DOC));
  ok('and can be printed', /window\.print\(\)/.test(DOC),
     'a committee agrees things off paper');
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
