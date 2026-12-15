#!/usr/bin/env node
/* The Fraud Alerts page, and the ways somebody is meant to arrive at it.
 *
 * fraud-alerts.html is the page a client is sent to when they are holding a
 * message and do not know whether it is from us. Everything on it is a claim
 * somebody will act on with money at stake, so the things that can go quietly
 * wrong here are worse than a broken layout:
 *
 *  - A NUMBER THAT IS NOT OURS. The WhatsApp line is written twice on the
 *    page as text and twice as a link. check-support-number rewrites the
 *    LINKS when the number changes and has never heard of the text, so the
 *    page would go on printing the old number beside a link to the new one —
 *    on the one page whose whole job is to say which number is real.
 *  - A TELEGRAM LINK. The page says we have no official Telegram channel.
 *    The day somebody adds one to a footer, the page becomes the thing a
 *    fraudster screenshots.
 *  - A PAGE NOBODY CAN FIND. The brief names five places that lead to it.
 *    The first version of this work put the Get Started reminder inside the
 *    third step of the form, where it existed, passed a text search, and was
 *    invisible to everybody arriving. So the placements are looked at in a
 *    browser, at the width of a phone, and have to be VISIBLE.
 *
 * THE BANNER IS TEMPORARY, AND THIS CHECK IS WRITTEN FOR THE DAY IT GOES.
 * It is one block in index.html between two marker comments. Delete the
 * block and every banner assertion below still runs and still passes, because
 * each one is "the banner behaves, or there is no banner" — so taking it
 * down needs no edit here and no lowered floor. What does fail is taking
 * HALF of it down: the markup gone and its script left adjusting the
 * navigation for a banner that is not there.
 *
 * Shipping to both hosts is check-deployed-pages; the sitemap, the canonical
 * URL and the description length are check-public-seo; that a link to it
 * from inside the app opens something is check-app-external-links. They are
 * not repeated here.
 *
 * Run: node scripts/check-fraud-alerts.cjs
 */
'use strict';

const fs   = require('fs');
const path = require('path');
const http = require('http');

const ROOT   = path.join(__dirname, '..');
const CHROME = require('./lib/chromium.cjs').findChromium();
const read   = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

let pass = 0, fail = 0;
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}${detail ? `\n      ${detail}` : ''}`); }
};

const PAGE  = 'fraud-alerts.html';
const HTML  = read(PAGE);
const INDEX = read('index.html');

/* Markup with the comments taken out, so that a link somebody has commented
   out — or a sentence in a comment that happens to name the page — is not
   counted as a link. */
const live = s => s.replace(/<!--[\s\S]*?-->/g, '');
const text = s => live(s).replace(/<style[\s\S]*?<\/style>/gi, ' ')
  .replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<[^>]+>/g, ' ')
  .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&rarr;/g, '→')
  .replace(/\s+/g, ' ').trim();
const anchors = s => [...live(s).matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)].map(m => ({
  href: (m[1].match(/\bhref="([^"]*)"/i) || [])[1] || '',
  cls:  (m[1].match(/\bclass="([^"]*)"/i) || [])[1] || '',
  text: text(m[2]),
}));
const linksTo = (s, page) => anchors(s).filter(a => a.href.split(/[?#]/)[0] === page);

const A = anchors(HTML);

/* ══ 1. The contact details are ours, and the same everywhere ══════ */
console.log('\nthe contact details on the page are the platform\'s own');
{
  /* 27722269415 → 072 226 9415: how a South African reads the number the
     link dials. */
  const local = d => d.replace(/^27/, '0').replace(/^(\d{3})(\d{3})(\d{4})$/, '$1 $2 $3');
  const WA = /(?:api\.whatsapp\.com\/send\?phone=|wa\.me\/)(\d+)/;
  const wa = A.filter(a => WA.test(a.href));
  ok('the WhatsApp line is offered, as a link somebody can press', wa.length >= 2,
     `found ${wa.length} — one under the official channels, one where something is reported`);
  const mismatched = wa.filter(a => !a.text.includes(local(a.href.match(WA)[1])));
  ok('and every one prints the number its link dials', wa.length > 0 && mismatched.length === 0,
     mismatched.map(a => `shows "${a.text}", dials ${a.href.match(WA)[1]}`).join('; '));
  /* The homepage footer is where the number has always been; the two must
     not drift. check-support-number holds the links to each other, this
     holds the page to them. */
  const home = (INDEX.match(WA) || [])[1];
  ok('and it is the number the home page uses',
     !!home && wa.length > 0 && wa.every(a => a.href.match(WA)[1] === home),
     `home page ${home}, this page ${wa.map(a => a.href.match(WA)[1]).join(', ')}`);
  /* Any other phone-shaped number printed on the page is a second number,
     and a page about official channels gets exactly one. */
  const printed = [...new Set((text(HTML).match(/\b0\d{2}[ -]?\d{3}[ -]?\d{4}\b/g) || [])
    .map(n => n.replace(/\D/g, '')))];
  ok('and no other phone number is printed anywhere on it',
     printed.length === 1 && !!home && printed[0] === local(home).replace(/\D/g, ''),
     `printed: ${printed.join(', ') || 'none'}`);

  const mail = A.filter(a => /^mailto:/i.test(a.href));
  const addr = a => a.href.replace(/^mailto:/i, '').split('?')[0].toLowerCase();
  const addrs = [...new Set(mail.map(addr))];
  ok('one email address is given, and only one', addrs.length === 1 && mail.length >= 2,
     `found: ${addrs.join(', ') || 'none'}`);
  const homeMail = [...new Set(anchors(INDEX).filter(a => /^mailto:/i.test(a.href)).map(addr))];
  ok('and it is the address the home page gives', addrs.length === 1 && homeMail.includes(addrs[0]),
     `this page ${addrs.join(', ')}; home page ${homeMail.join(', ')}`);
  const shown = [...new Set((text(HTML).match(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g) || []).map(s => s.toLowerCase()))];
  ok('and no other address is printed on it', shown.length === 1 && shown[0] === addrs[0],
     `printed: ${shown.join(', ')}`);

  /* The card's text is its label and its value together ("Website
     www.svcapital.co.za"), so the address is picked out of the text rather
     than expected to be all of it — the first version of this compared the
     whole text, matched only the footer, and let the card point anywhere. */
  /* Any host of ours, not only a www one: since 15 December 2026 the page
     gives platform.svcapital.co.za, because the main site was answering
     "Account Suspended". An email address is not a website. */
  const WWW  = /\b(?:[\w-]+\.)+svcapital\.co\.za\b/;
  const site = A.filter(a => !/^mailto:/i.test(a.href) && !/@/.test(a.text) && WWW.test(a.text));
  ok('the website is printed in the channels and again in the footer', site.length >= 2,
     `found ${site.length} links that print a web address of ours`);
  /* The address given must be one that answers. The platform is served by
     this very application; www.svcapital.co.za is hosted elsewhere and was
     suspended. When it is restored and put back, change this with it. */
  ok('and it is the address this application itself is served at',
     site.length >= 2 && site.every(a => a.text.match(WWW)[0] === 'platform.svcapital.co.za'),
     site.map(a => a.text.match(WWW)[0]).join(', '));
  ok('nothing on the page links to the suspended site', !A.some(a => /^https?:\/\/(www\.)?svcapital\.co\.za/i.test(a.href)),
     A.filter(a => /^https?:\/\/(www\.)?svcapital\.co\.za/i.test(a.href)).map(a => a.href).join(', '));
  const astray = site.filter(a => a.href.replace(/^https:\/\//, '').replace(/\/$/, '') !== a.text.match(WWW)[0]);
  ok('and each one goes to the address it prints', site.length > 0 && astray.length === 0,
     astray.map(a => `prints ${a.text.match(WWW)[0]}, goes to ${a.href}`).join('; '));
}

/* ══ 2. Telegram ═══════════════════════════════════════════════════ */
console.log('\nit says there is no official Telegram channel, and nothing contradicts it');
{
  ok('the page says so in as many words',
     /does not operate an official Telegram channel/i.test(text(HTML)));
  /* Every page a visitor can reach, and the scripts that build their
     menus: one t.me link anywhere makes the sentence above false. */
  const SKIP = /(^|\/)(node_modules|dist|\.git|android|ios|www|server|scripts|ops)(\/|$)/;
  const offenders = [];
  (function walk(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, e.name), rel = path.relative(ROOT, abs);
      if (SKIP.test(rel)) continue;
      if (e.isDirectory()) walk(abs);
      else if (/\.(html|js)$/.test(e.name)
               && /(?:https?:)?\/\/(?:www\.)?(?:t\.me|telegram\.me|telegram\.org)\//i.test(fs.readFileSync(abs, 'utf8'))) {
        offenders.push(rel);
      }
    }
  })(ROOT);
  ok('and no page on the site links to a Telegram account', offenders.length === 0, offenders.join(', '));
}

/* ══ 3. Brand colours only ═════════════════════════════════════════ */
console.log('\nevery colour on the page is an existing brand colour');
{
  /* Where each one already lives, so "existing" is something a reader can
     go and look at rather than take on trust. */
  const BRAND = {
    '#303030': 'the dark of every legal page header',
    '#1a1a1a': 'css/style.css',
    '#fec24f': '--ci-orange, the amber of css/home-ci.css',
    '#ffd57a': '--gold-light in css/style.css',
    '#656565': '--text-muted in css/style.css',
    '#f7f8fa': '--ci-section-bg in css/home-ci.css',
    '#e5e7eb': 'the card border of every legal page',
    '#ef4444': '--red in css/style.css',
    '#ffffff': 'white',
  };
  const css  = (HTML.match(/<style>([\s\S]*?)<\/style>/) || [])[1] || '';
  const bare = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const root = (bare.match(/:root\s*\{([^}]*)\}/) || [])[1] || '';
  const rest = bare.replace(/:root\s*\{[^}]*\}/, '');
  const HEX  = /#[0-9a-fA-F]{3,8}\b/g;
  const defined = (root.match(HEX) || []).map(h => h.toLowerCase());
  ok('the palette is declared once, at the top', defined.length >= 6,
     `found ${defined.length} colours in :root`);
  const foreign = defined.filter(h => !BRAND[h]);
  ok('and every colour in it is one the platform already uses', foreign.length === 0,
     foreign.join(', ') + ' — not a brand colour');
  const loose = rest.match(HEX) || [];
  ok('and no rule below it writes a colour of its own', loose.length === 0,
     loose.join(', ') + ' — use a token from :root');
  /* Tints: white, black and the amber, at whatever strength. */
  const tints = [...bare.matchAll(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/g)].map(m => `${m[1]},${m[2]},${m[3]}`);
  const odd = [...new Set(tints)].filter(t => !['255,255,255', '0,0,0', '254,194,79'].includes(t));
  ok('and a tint is only ever white, black or the amber', odd.length === 0, `rgb(${odd.join('), rgb(')})`);
  const inlineStyles = [...live(HTML).matchAll(/\sstyle="([^"]*)"/g)].map(m => m[1]);
  ok('and nothing in the markup carries a colour inline', inlineStyles.every(s => !/#[0-9a-f]{3,8}|rgb/i.test(s)),
     inlineStyles.join(' | '));
  ok('the page asks for Poppins',
     /<link[^>]+fonts\.googleapis\.com\/css2\?family=Poppins/.test(live(HTML))
     && /body\s*\{[^}]*font-family:\s*'Poppins'/.test(bare));
}

/* ══ 4. Where the links to it are (the parts a parser can settle) ══ */
console.log('\nthe permanent links to it are where the brief put them');
{
  /* Footer → Legal → directly below Complaints Policy. */
  const legal = (live(INDEX).match(/<h4>\s*Legal\s*<\/h4>\s*<ul>([\s\S]*?)<\/ul>/) || [])[1] || '';
  const items = [...legal.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/g)].map(m => anchors(m[1])[0] || { href: '', text: '' });
  const at = items.findIndex(a => a.href === 'complaints.html');
  ok('the home page footer has a Legal column with Complaints Policy in it', at >= 0,
     `found: ${items.map(a => a.text).join(' | ')}`);
  ok('and Fraud Alerts is the very next line under it',
     at >= 0 && !!items[at + 1] && items[at + 1].href === PAGE && items[at + 1].text === 'Fraud Alerts',
     `the line after Complaints Policy is "${(items[at + 1] || {}).text || 'nothing'}"`);

  /* "Your money is in safe hands." */
  const trust = (live(INDEX).match(/<section class="trust-section"[\s\S]*?<\/section>/) || [])[0] || '';
  ok('the "Your money is in safe hands" section is still there to hold it',
     /Your money is in safe hands\./.test(text(trust)));
  ok('and it has a line that links to the page', linksTo(trust, PAGE).length === 1,
     `found ${linksTo(trust, PAGE).length} links to ${PAGE} in that section`);

  /* Every page that offers the complaints policy offers this beside it. A
     page added next year with the old footer copied into it fails here. */
  const rootPages = fs.readdirSync(ROOT).filter(f => /\.html$/.test(f));
  const withComplaints = rootPages.filter(f => linksTo(read(f), 'complaints.html').length);
  ok('several pages link the complaints policy', withComplaints.length >= 6,
     `found ${withComplaints.length} — the parser has stopped seeing footers`);
  const lacking = withComplaints.filter(f => !linksTo(read(f), PAGE).length);
  ok('and every one of them links Fraud Alerts too', lacking.length === 0, lacking.join(', '));

  /* The shadowing override: the app's sign-in page is a different file. */
  for (const f of ['login.html', 'signup.html', 'mobile/src/login.html']) {
    ok(`${f} carries the official-channels reminder`,
       /<p class="fraud-reminder"[^>]*>[\s\S]*?official channels[\s\S]*?<\/p>/.test(live(read(f)))
       && linksTo((live(read(f)).match(/<p class="fraud-reminder"[\s\S]*?<\/p>/) || [''])[0], PAGE).length === 1);
  }
}

/* ══ 5. It is served at the address the brief gives ════════════════ */
console.log('\nit is served at /fraud-alerts.html without a redirect');
{
  /* The server turns /anything.html into a 301 to /anything, except for the
     pages named here. The canonical URL of this page ends in .html, and a
     canonical that redirects is one search engines are told to distrust. */
  const src = read('server/index.js').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const list = (src.match(/\[([^\]]*)\]\.forEach\(page\s*=>\s*\{[\s\S]{0,400}?app\.get\(`\/\$\{page\}\.html`/) || [])[1] || '';
  const names = [...list.matchAll(/'([^']+)'/g)].map(m => m[1]);
  ok('the server has its list of pages served at both addresses', names.includes('complaints'),
     `found: ${names.join(', ') || 'nothing — the route has changed shape'}`);
  ok('and fraud-alerts is on it', names.includes('fraud-alerts'), `listed: ${names.join(', ')}`);
  ok('the canonical URL is that address',
     /<link rel="canonical" href="https:\/\/platform\.svcapital\.co\.za\/fraud-alerts\.html">/.test(live(HTML)));
}

/* ══ 6. In a browser ═══════════════════════════════════════════════ */
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
                '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
                '.json': 'application/json', '.webp': 'image/webp', '.jpg': 'image/jpeg' };

/* Whether index.html still carries the temporary banner. Read from the live
   markup: the marker comments are for people. */
const BANNER = /id="fraudBanner"/.test(live(INDEX));

(async () => {
  if (!CHROME) {
    ok('a headless browser is available to look at the page', false,
       'none found — the layout, the visibility of every placement and the banner are unchecked');
    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(1);
  }
  let browser, server;
  try {
    server = http.createServer((q, s) => {
      let u = decodeURIComponent(q.url.split('?')[0]);
      if (u.endsWith('/')) u += 'index.html';
      const f = path.join(ROOT, u);
      if (!f.startsWith(ROOT)) { s.writeHead(403); return s.end('no'); }
      fs.readFile(f, (e, d) => {
        if (e) { s.writeHead(404); s.end('nf'); }
        else { s.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'text/plain' }); s.end(d); }
      });
    });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    const BASE = `http://127.0.0.1:${server.address().port}`;
    const { chromium } = require('playwright');
    browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });

    const open = async (file, width, height) => {
      const ctx = await browser.newContext({ viewport: { width, height }, isMobile: width < 600, hasTouch: width < 600 });
      const page = await ctx.newPage();
      /* Nothing off this machine, and no API: a page that only lays out
         correctly once a CDN has answered is not laid out correctly. */
      await page.route('**/*', route => route.request().url().startsWith(BASE)
        && !route.request().url().includes('/api/') ? route.continue() : route.abort());
      await page.goto(`${BASE}/${file}`, { waitUntil: 'load' });
      await page.waitForTimeout(400);
      return page;
    };
    /* How many columns a grid actually laid out as: the distinct left edges
       of its children. */
    const columns = (page, sel) => page.evaluate(s => new Set(
      [...document.querySelectorAll(s)].map(e => Math.round(e.getBoundingClientRect().left))).size, sel);
    const overflow = page => page.evaluate(() =>
      document.documentElement.scrollWidth - document.documentElement.clientWidth);

    /* ── the page itself, on a desktop ── */
    console.log('\nthe page is laid out as the mockup has it');
    {
      const page = await open(PAGE, 1280, 900);
      const d = await page.evaluate(() => {
        const bg = e => getComputedStyle(e).backgroundColor;
        const secs = [...document.querySelectorAll('main > section')];
        const last = secs[secs.length - 1];
        const lastP = [...last.querySelectorAll('p')].pop();
        const btn = last.querySelector('a.fa-btn');
        return {
          h1: document.querySelectorAll('h1').length,
          bgs: secs.map(bg),
          signs: document.querySelectorAll('#warning-signs li').length,
          steps: document.querySelectorAll('#protect-yourself ol > li').length,
          lastP: lastP ? lastP.textContent.trim() : '',
          pAfterVerify: lastP ? lastP.compareDocumentPosition(btn) & Node.DOCUMENT_POSITION_FOLLOWING : 0,
          btn: btn ? { text: btn.textContent.trim(), bg: bg(btn), href: btn.getAttribute('href') } : null,
          stepBg: getComputedStyle(document.querySelector('#protect-yourself ol > li'), '::before').backgroundColor,
          font: getComputedStyle(document.body).fontFamily,
          broken: [...document.images].filter(i => !i.naturalWidth).map(i => i.getAttribute('src')),
        };
      });
      const DARK = 'rgb(48, 48, 48)', WHITE = 'rgba(0, 0, 0, 0)', AMBER = 'rgb(254, 194, 79)';
      ok('one heading at the top', d.h1 === 1, `${d.h1} h1 elements`);
      ok('a dark section at the top', d.bgs[0] === DARK, `first section is ${d.bgs[0]}`);
      ok('white and stone sections under it',
         d.bgs.length === 5 && d.bgs[1] === WHITE && d.bgs[2] === 'rgb(247, 248, 250)' && d.bgs[3] === WHITE,
         d.bgs.join(' | '));
      ok('and a dark one to close', d.bgs[4] === DARK, `last section is ${d.bgs[4]}`);
      ok('six warning signs', d.signs === 6, `${d.signs}`);
      ok('five steps', d.steps === 5, `${d.steps}`);
      ok('the last thing it says is "When in doubt, verify with SV Capital."',
         d.lastP === 'When in doubt, verify with SV Capital.', `it ends: "${d.lastP}"`);
      ok('with one button after it, to report something',
         !!d.btn && !!d.pAfterVerify && /^mailto:/.test(d.btn.href) && /report/i.test(d.btn.text),
         JSON.stringify(d.btn));
      ok('the button is amber', !!d.btn && d.btn.bg === AMBER, d.btn && d.btn.bg);
      ok('and so are the step numbers', d.stepBg === AMBER, d.stepBg);
      ok('the type is Poppins', /^"?Poppins/.test(d.font), d.font);
      ok('the logo loads', d.broken.length === 0, d.broken.join(', '));
      ok('three warning signs to a row on a desktop', await columns(page, '#warning-signs li') === 3);
      ok('and three channels to a row', await columns(page, '#official-channels a.fa-channel') === 3);
      await page.context().close();
    }

    /* ── on a phone ── */
    console.log('\nand it works at the width of a phone');
    {
      const page = await open(PAGE, 360, 740);
      ok('nothing runs off the side of the screen', await overflow(page) <= 0,
         `the page is ${await overflow(page)}px wider than the screen`);
      ok('the warning signs stack into one column', await columns(page, '#warning-signs li') === 1);
      ok('and so do the channels', await columns(page, '#official-channels a.fa-channel') === 1);
      const m = await page.evaluate(() => {
        const r = s => document.querySelector(s).getBoundingClientRect();
        const small = [...document.querySelectorAll('main p, main li, main a')]
          .map(e => parseFloat(getComputedStyle(e).fontSize)).filter(n => n < 14);
        return { btn: r('a.fa-btn').width, card: r('#report a.fa-channel').height, vw: innerWidth, small: small.length };
      });
      ok('the report button is the width of the screen, less the gutters', m.btn >= m.vw - 48, `${m.btn}px of ${m.vw}px`);
      ok('the email and WhatsApp cards are tall enough to press', m.card >= 48, `${m.card}px`);
      ok('and no body text is smaller than 14px', m.small === 0, `${m.small} elements`);
      await page.context().close();
    }

    /* ── the reminders, where somebody signing in would see them ── */
    console.log('\nthe reminders are visible to somebody arriving');
    for (const f of ['login.html', 'signup.html']) {
      const page = await open(f, 360, 740);
      const v = await page.evaluate(page => {
        const p = document.querySelector('p.fraud-reminder');
        if (!p) return null;
        const r = p.getBoundingClientRect();
        const a = p.querySelector(`a[href="${page}"]`);
        return { w: r.width, h: r.height, link: !!a && a.getBoundingClientRect().height > 0,
                 over: document.documentElement.scrollWidth - document.documentElement.clientWidth };
      }, PAGE);
      ok(`${f}: the reminder is on screen as the page opens, not inside a later step`,
         !!v && v.w > 200 && v.h > 10, v ? `${v.w}×${v.h}` : 'not in the page');
      ok(`${f}: with its link`, !!v && v.link);
      ok(`${f}: and it has not pushed the page wider than the phone`, !!v && v.over <= 0, v && `${v.over}px`);
      await page.context().close();
    }

    /* ── the home page: footer link, trust line, and the banner ── */
    console.log('\non the home page');
    {
      const page = await open('index.html', 360, 640);
      /* The first-visit chooser sits over everything; send it away the way
         a visitor does. */
      const skip = page.getByText('Just looking, thanks');
      if (await skip.count()) { await skip.first().click().catch(() => {}); await page.waitForTimeout(500); }

      const vis = await page.evaluate(page => {
        const seen = a => { const r = a.getBoundingClientRect(); const cs = getComputedStyle(a);
          return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none'; };
        const all = [...document.querySelectorAll(`a[href="${page}"]`)];
        return { footer: all.some(a => a.closest('footer') && seen(a)),
                 trust: all.some(a => a.closest('.trust-section') && seen(a)) };
      }, PAGE);
      ok('the footer link is visible on a phone', vis.footer);
      ok('and so is the line under "Your money is in safe hands"', vis.trust);

      /* The banner, or its clean absence. */
      const b = await page.evaluate(async page => {
        const wait = ms => new Promise(r => setTimeout(r, ms));
        const nav = document.getElementById('navbar');
        const el  = document.getElementById('fraudBanner');
        const top = () => Math.round(nav.getBoundingClientRect().top);
        window.scrollTo(0, 0); await wait(120);
        const out = { present: !!el, navAtTop: top(), inlineTop: nav.style.top };
        if (el) {
          const r = el.getBoundingClientRect();
          out.h = Math.round(r.height); out.bTop = Math.round(r.top);
          out.href = el.getAttribute('href');
          out.beforeNav = !!(el.compareDocumentPosition(nav) & Node.DOCUMENT_POSITION_FOLLOWING);
          out.over = document.documentElement.scrollWidth - document.documentElement.clientWidth;
          window.scrollTo(0, 10); await wait(120); out.navAt10 = top();
        }
        window.scrollTo(0, 600); await wait(160); out.navScrolled = top();
        window.scrollTo(0, 0); await wait(120);
        return out;
      }, PAGE);

      ok('the banner is either all there or all gone',
         BANNER === b.present && (BANNER || !/fraud-banner|fraudBanner/.test(live(INDEX))),
         BANNER ? 'the markup says there is a banner and the page did not render one'
                : 'the banner is gone but its styles or script are still in index.html — delete the whole block');
      ok('it is the first thing on the page, above the navigation, and links to Fraud Alerts',
         !BANNER || (b.bTop === 0 && b.beforeNav && b.href === PAGE), JSON.stringify(b));
      ok('it is slim: no more than three lines on a phone', !BANNER || (b.h > 0 && b.h <= 76), `${b.h}px`);
      ok('the navigation sits just under it and not over it', BANNER ? b.navAtTop === b.h : b.navAtTop === 0,
         `banner ${b.h || 0}px tall, navigation at ${b.navAtTop}px`);
      ok('and follows it up as the page scrolls', !BANNER || b.navAt10 === b.h - 10,
         `10px down the page the navigation is at ${b.navAt10}px`);
      ok('the navigation is at the top of the window once the page has scrolled', b.navScrolled === 0,
         `at ${b.navScrolled}px`);
      ok('with no banner, nothing is left adjusting the navigation', BANNER || !b.inlineTop,
         `navigation carries style top:${b.inlineTop}`);
      ok('the banner has not pushed the page wider than the phone', !BANNER || b.over <= 0, `${b.over}px`);

      /* The phone menu is a drawer inside the navigation. Held below the
         banner it runs off the bottom of the screen by the banner's height. */
      await page.locator('#mobileToggle').click();
      await page.waitForTimeout(500);
      const d = await page.evaluate(() => {
        const r = document.querySelector('.nav-links').getBoundingClientRect();
        return { open: document.body.classList.contains('no-scroll'), top: Math.round(r.top),
                 bottom: Math.round(r.bottom), vh: innerHeight };
      });
      ok('the phone menu opens', d.open);
      ok('and fits the screen from top to bottom, banner or no banner',
         d.open && d.top === 0 && d.bottom <= d.vh, JSON.stringify(d));
      await page.context().close();
    }
  } catch (e) {
    ok('the browser half ran to the end', false, e && e.stack || String(e));
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (server) server.close();
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
