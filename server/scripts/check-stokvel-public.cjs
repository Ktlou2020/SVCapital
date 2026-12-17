#!/usr/bin/env node
/* The stokvel product, as the public and the contract describe it.
 *
 * The platform could run a stokvel before it could tell anybody about one:
 * "stokvel" appeared nowhere on the site and nowhere in the terms, so there
 * was no page to point a committee at and nothing in the T&Cs describing a
 * group account, the mandate, or what happens when a member leaves.
 *
 * Most of what this holds is about NOT OVERSTATING. A savings club is being
 * asked to move money it has already collected from people who know each
 * other, and every sentence on that page is one they will hold us to:
 *
 *  · NO RATE IS QUOTED. The wallet is interest-bearing; the rate is set by a
 *    distribution we import and is not this page's to promise.
 *  · NO GUARANTEE, and capital at risk stated where investing is mentioned
 *    rather than only in the footer.
 *  · THE PAGE AND THE CLAUSE AGREE. A page that promises what the terms do
 *    not say, or terms that impose what the page does not mention, is worse
 *    than either alone — and the page cites clause 26 by number, so the
 *    clause has to exist.
 *  · AND IT IS PUBLISHED IN BOTH BUILDS. The front end ships twice, through
 *    the Dockerfile and through pages:build. A page in one and not the other
 *    is live on one host and a 404 on the other, which has happened here
 *    before. check-deployed-pages owns that; this only makes sure the page
 *    is a page and not a draft.
 *
 * Run: node server/scripts/check-stokvel-public.cjs
 */
'use strict';

const fs   = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
let pass = 0, fail = 0;
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}${detail ? `\n      ${detail}` : ''}`); }
};
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8');

/* Comments are not copy. An HTML comment explaining what the page should say
   must not satisfy an assertion that it says it — three assertions in this
   suite have been satisfied that way before. */
const visible = html => html.replace(/<!--[\s\S]*?-->/g, '');

/* Whitespace collapsed before anything is matched. HTML wraps where the
   author happened to wrap it, so "we do not lend to stokvels" is split
   across two lines in the source and a regex written with single spaces
   finds nothing \u2014 which reads as the sentence being absent when it is
   right there. Four assertions failed that way on the first run. */
const flat = html => visible(html).replace(/\s+/g, ' ');

const PAGE  = flat(read('groups.html'));
const TERMS = flat(read('terms.html'));
const CSS   = read('css/stokvels.css');

console.log('\nthere is a page, and it is wired up');
{
  /* The product is a GROUP ACCOUNT. It was called a stokvel account here
     until December 2026; a stokvel is one kind of group that uses it, and a
     page that says only "stokvels" tells a family or a group of friends it
     is not for them. The word stays where it names that kind of group. */
  ok('the page exists and names the product', /<title>Group savings accounts/.test(PAGE) && /Open a group account/.test(PAGE));
  ok('it has its own stylesheet', /css\/stokvels\.css/.test(PAGE) && CSS.length > 500);
  ok('it is reachable from the home page', /groups\.html/.test(read('index.html')),
     'a page nothing links to is a page nobody reads');
  ok('and it carries the canonical and social tags the other audience pages do',
     /rel="canonical"[^>]*groups\.html/.test(PAGE) && /og:title/.test(PAGE));
  ok('the single canonical purple is the only purple on it',
     !/#(?!eda5ff)[0-9a-f]*(?:[89ab][0-9a-f]ff|a5ff)\b/i.test(CSS) || /--sv-accent:\s*#eda5ff/.test(CSS),
     'the platform has one purple and it is #eda5ff');
}

console.log('\nand it does not promise what we cannot deliver');
{
  ok('no interest rate is quoted',
     !/\b\d{1,2}(?:[.,]\d+)?\s*%\s*(?:per\s*(?:annum|year)|p\.?a\.?|interest)/i.test(PAGE)
     && !/interest\s+(?:of|at)\s+\d/i.test(PAGE),
     'the rate comes from a distribution we import, and is not this page’s to promise');
  ok('the balance is still described as interest-bearing',
     /interest[- ]bearing|earns interest|earning interest/i.test(PAGE),
     'which is true, and is the reason the notice period exists');
  ok('nothing is guaranteed', !/guarantee[ds]?\s+return|guaranteed\s+\d/i.test(PAGE));
  ok('and that is said outright', /not guaranteed/i.test(PAGE));
  ok('capital at risk is stated where investing is offered, not only in the footer',
     /capital is at risk/i.test(PAGE.slice(0, PAGE.indexOf('sv-foot'))),
     'a risk warning only a footer carries is one nobody reads before deciding');
  ok('the platform fee is stated as charged ON TOP',
     /1%\s*of the amount invested/i.test(PAGE) && /on top of it/i.test(PAGE),
     'the amount a client enters is what reaches the pool; the wallet pays that plus the fee');
  ok('we are said not to be a bank', /not a bank/i.test(PAGE));
  ok('and the licence is named with its number',
     /SmartVest Financial Services/.test(PAGE) && /FSP\s*52449/.test(PAGE));
  ok('no NASASA or self-regulatory membership is claimed',
     !/NASASA/i.test(PAGE),
     'we have not verified one, and a committee would reasonably rely on it');
  ok('and no minimum is invented',
     !/minimum[^.]{0,40}R\s?\d/i.test(PAGE),
     'there is no stokvel minimum; pool minimums are per pool and move');
}

console.log('\nthe mandate is described the way the platform actually behaves');
{
  ok('no single member, including the chairperson',
     /chairperson/i.test(PAGE) && /(no one member|no single member)/i.test(PAGE));
  ok('never fewer than two approvals', /fewer than two/i.test(PAGE));
  ok('one rejection ends a request rather than being out-voted',
     /not a majority/i.test(PAGE) || /one rejection ends/i.test(PAGE));
  ok('an approval is good for one payment only', /cannot be reused|one payment/i.test(PAGE));
  ok('and staff cannot approve on the group’s behalf',
     /staff cannot approve/i.test(PAGE),
     'a page that left this out would be selling the feature short, and a page that '
     + 'claimed the opposite would be selling something we do not do');
  ok('the 48 hours is stated, and the set date with it',
     /48\s*hours/i.test(PAGE) && /set date/i.test(PAGE));
  ok('with the later of the two governing',
     /later of the two|whichever is the later/i.test(PAGE),
     'they combine rather than being alternatives');
  ok('leaving is described, including being paid in part',
     /when a member leaves/i.test(PAGE) && /paid what the group holds now/i.test(PAGE));
  ok('and we say we will not break an investment to pay one member out',
     /force an early exit|not realise an investment/i.test(PAGE));
}

console.log('\nand the terms carry a clause for a group account');
{
  ok('there is a stokvel clause', /id="s26"/.test(TERMS));
  ok('it is in the table of contents', /href="#s26"/.test(TERMS),
     'a clause nothing indexes is a clause nobody finds');
  const s26 = TERMS.slice(TERMS.indexOf('id="s26"'));

  ok('THE CLIENT IS THE STOKVEL, not the member who acts',
     /Client in respect of a stokvel account is the <strong>stokvel itself<\/strong>/.test(s26),
     'the same defect as the investment agreement named the wrong party');
  ok('and a member who acts is not personally liable',
     /not personally liable/.test(s26));
  ok('the mandate is a term, not just a feature', /may not be fewer than two/.test(s26));
  ok('and we undertake not to act on one member alone',
     /will not act on the instruction of one member alone/.test(s26));
  ok('membership requires the member to accept',
     /becomes a member only when they themselves accept/.test(s26));
  ok('an invitation confers no signatory status',
     /does not confer signatory status/.test(s26));
  ok('shares are defined, on either basis',
     /in proportion to contributions/.test(s26) && /in equal parts/.test(s26));
  ook_exit(s26);
  ok('we disclaim arbitrating between members',
     /do not arbitrate, adjudicate or mediate disputes/.test(s26),
     'the one thing a platform cannot take on for a savings club');
  ok('we do not lend to stokvels', /do not lend to stokvels/.test(s26));
  ok('and the clause says it is not a bank account',
     /not a bank account/.test(s26) && /Deposit Insurance Scheme/.test(s26));
  ok('the page’s citation of clause 26 resolves',
     /terms\.html#s26/.test(PAGE) && /id="s26"/.test(TERMS),
     'the page sends a reader to a clause by number; it has to be there');
  ok('and the fee cross-reference still resolves',
     /#s9-4/.test(s26) && /id="s9-4"/.test(TERMS),
     'clause 9.4 is cited by number, which is why 26 was appended rather than inserted');
}

/* Pulled out because the exit terms are the ones a committee will read
   hardest, and they have to match what settleExit actually does. */
function ook_exit(s26) {
  ok('an exit requires approval like any other payment out',
     /requires approval in accordance with clause 26\.2/.test(s26));
  ok('arrears are deducted and stay in the account',
     /amounts the member owes the stokvel are deducted and remain in the/.test(s26));
  ok('a short settlement becomes a recorded debt',
     /balance is recorded as owed to them/.test(s26));
  ok('which ranks ahead of remaining members and earns nothing',
     /ranks ahead/.test(s26) && /does not itself earn a return/.test(s26),
     'exactly what stokvelShares.reconcile does — the terms have to say so');
  ok('and we undertake not to realise an investment early for it',
     /will not realise an investment before its maturity/.test(s26));
}

/* ── The address ────────────────────────────────────────────────────
   The page was at /stokvels. A stokvel is one kind of group that uses it; a
   family or a group of friends are others, and the address said it was not
   for them. It is at /groups, and the old address — in forwarded messages,
   in search results, in print — is answered for good. */
(async () => {
  console.log('\nit is worded for every kind of group, and still names stokvels among them');
  {
    const SEEN = visible(read('groups.html'));                         // comments are not copy
    const body = SEEN.slice(SEEN.indexOf('<body'));
    const text = body.replace(/<script[\s\S]*?<\/script>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/&[a-z]+;/g, ' ').replace(/\s+/g, ' ');
    const head = SEEN.slice(0, SEEN.indexOf('<body'));
    ok('the title, the social cards and the structured data call it "Group savings accounts"',
       /<title>Group savings accounts &mdash; SV Capital<\/title>/.test(head)
       && /og:title" content="Group savings accounts/.test(head) && /twitter:title" content="Group savings accounts/.test(head)
       && (head.match(/"name": "Group savings accounts"/g) || []).length === 2, 'the head of groups.html');
    ok('nothing in the head still calls the page "Stokvels"', !/content="Stokvels|<title>Stokvels|"name": "Stokvels/.test(head));
    const old = ['stokvel account', 'your stokvel', 'Getting your stokvel on', 'lend to stokvels', 'most stokvels', 'a stokvel puts up', 'a stokvel actually', 'Stokvel accounts are governed']
      .filter(ph => text.toLowerCase().includes(ph.toLowerCase()));
    ok('the product is not called a stokvel account anywhere a reader sees', old.length === 0, old.join(' | '));
    for (const want of ['A group account on SV Capital', 'Open a group account', 'Getting your group started', 'We do not lend to groups',
                        'on your group s behalf', 'before you move your group s money', 'Group accounts are governed by our']) {
      ok(`it says "${want.replace(/ s /g, '’s ')}"`, text.includes(want), text.slice(0, 0));
    }
    ok('it tells a new group where the account is opened, in the portal\'s own words',
       /go to My Accounts, choose Add Account and pick Investment (&amp;|&) Savings Group/.test(body.replace(/<[^>]+>/g, '').replace(/\s+/g, ' '))
       && /<i class="fa-solid fa-layer-group"><\/i> My Accounts/.test(read('portal/index.html'))
       && /<i class="fa-solid fa-plus"><\/i> Add Account/.test(read('portal/index.html'))
       && /<strong>Investment &amp; Savings Group<\/strong>/.test(read('portal/index.html')),
       'the three labels on this page have to be the three in portal/index.html');
    /* The word people search for, kept where it is true. */
    ok('stokvels are named among the groups it is for, where a reader and a search engine both see it',
       /Group accounts &middot; families, friends, stokvels &amp; clubs/.test(body)
       && /name="description" content="A group account for families, friends, stokvels and clubs\./.test(head));
    ok('and the clause of the Terms that governs it is called by its own name',
       /clause 26 \(&ldquo;Stokvel \(Group\) Accounts&rdquo;\)/.test(body) && /<h2 id="s26">26\. Stokvel \(Group\) Accounts<\/h2>/.test(read('terms.html')));
    const d = (head.match(/name="description" content="([^"]*)"/) || [])[1] || '';
    ok('the description is the same in all three places, and within 155 characters',
       d.length > 60 && d.length <= 155 && head.split(d).length - 1 === 3, `${d.length} characters, ${head.split(d).length - 1} places`);
    ok('the home page links to it by the new name', /<a href="groups\.html"><i class="fa-solid fa-people-group"><\/i> Group accounts &amp; stokvels<\/a>/.test(read('index.html')));
  }

  console.log('\nit lives at /groups, and the old address still gets there');
  const RAW   = read('groups.html');
  const INDEX = read('server/index.js');
  const here  = 'https://platform.svcapital.co.za/groups.html';
  ok('the page is groups.html, and there is no stokvels.html beside it',
     fs.existsSync(path.join(ROOT, 'groups.html')) && !fs.existsSync(path.join(ROOT, 'stokvels.html')));
  ok('everything on the page that states its own address states the new one',
     !/svcapital\.co\.za\/stokvels/.test(RAW) && (RAW.match(new RegExp(here.replace(/[.]/g, '\\.'), 'g')) || []).length >= 6,
     'canonical, og:url and the structured data all name it');
  const strays = ['index.html', 'group-constitution-template.html', 'group-investment-policy-template.html', 'group-notice-fund.html',
                  'sitemap.xml', 'Dockerfile', 'package.json']
    .filter(f => /stokvels\.html/.test(read(f).replace(/\/stokvels\.html\s+\/groups\s+301/, '')));
  ok('nothing links to, lists or ships the old file', strays.length === 0, strays.join(', '));
  ok('the sitemap lists the new address', read('sitemap.xml').includes(`<loc>${here}</loc>`));
  ok('the image and the Cloudflare build both carry the page under its new name',
     /COPY groups\.html\s+\.\//.test(read('Dockerfile')) && require(path.join(ROOT, 'scripts/lib/pages-build.cjs')).copies('groups.html')
     && !require(path.join(ROOT, 'scripts/lib/pages-build.cjs')).copies('stokvels.html'));
  ok('and the Cloudflare build redirects the old address too',
     ['/stokvels  /groups  301', '/stokvels.html  /groups  301'].every(l => require(path.join(ROOT, 'scripts/lib/pages-build.cjs')).redirects().includes(l)),
     require(path.join(ROOT, 'scripts/lib/pages-build.cjs')).redirects().join(' | '));

  /* The server's own redirect, run: lifted out of server/index.js and
     mounted, rather than described. */
  const route = (INDEX.match(/app\.get\(\['\/stokvels', '\/stokvels\.html'\], \(req, res\) => \{[\s\S]*?\n\}\);/) || [''])[0];
  ok('the server answers the old address', route.length > 80, 'no /stokvels route in server/index.js');
  ok('  before the middleware that would otherwise look for a file called stokvels.html',
     route.length > 0 && INDEX.indexOf(route) < INDEX.indexOf("if (!req.path.endsWith('.html')) return next();"));
  if (route) {
    const express = require(path.join(ROOT, 'server', 'node_modules', 'express'));
    const http = require('http');
    const app = express();
    new Function('app', route)(app);
    app.use((_q, res) => res.status(404).send('not found'));
    const srv = await new Promise(r => { const x = app.listen(0, '127.0.0.1', () => r(x)); });
    const get = p => new Promise(res => http.get({ host: '127.0.0.1', port: srv.address().port, path: p },
      x => { x.resume(); x.on('end', () => res({ status: x.statusCode, to: x.headers.location })); }));
    const a = await get('/stokvels'), b = await get('/stokvels.html');
    ok('  /stokvels goes to /groups, permanently', a.status === 301 && a.to === '/groups', `${a.status} → ${a.to}`);
    ok('  and so does /stokvels.html', b.status === 301 && b.to === '/groups', `${b.status} → ${b.to}`);
    const c = await get('/stokvels?utm_source=linkedin&ref=AB12');
    ok('  whatever followed the ? goes with it', c.status === 301 && c.to === '/groups?utm_source=linkedin&ref=AB12', `${c.status} → ${c.to}`);
    const d = await get('/stokvels/anything'), e = await get('/groups');
    ok('  nothing else is caught by it', d.status === 404 && e.status === 404, `${d.status} / ${e.status}`);
    await new Promise(r => srv.close(r));
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
