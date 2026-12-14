#!/usr/bin/env node
/* Formatting an Insights article.
 *
 * REPORTED: "The editor does not allow us to apply basic formatting, such as
 * bold text, bullet points, or text alignment, across published articles on
 * the Insights page."
 *
 * It did not, and could not. The body was a plain textarea whose placeholder
 * read "Plain text — no HTML", and the article route rendered it with
 * `split(/\n{2,}/).map(t => '<p>' + esc(t) + '</p>')`. Every character an
 * author typed arrived on the page escaped, so a bold word was impossible by
 * construction, not by oversight.
 *
 * The escaping was never the bug and is not relaxed here. These pages are
 * server-rendered and public: a script that reached that string would run for
 * every reader and for the crawler that builds the WhatsApp share card.
 * services/articleMarkup.js escapes everything FIRST and then restores a
 * fixed allowlist, so a gap in the allowlist shows a tag as words rather than
 * running it.
 *
 * TWO HALVES, AND THE SEAM BETWEEN THEM. The console normalises what its
 * editor produces so an author sees what will be stored; the server decides
 * what actually renders. Two allowlists can drift, and the failure when they
 * do is silent — an author formats something, sees it in the editor, and
 * finds it plain on the site. So this drives the REAL toolbar in a REAL
 * browser and feeds what it produces through the REAL server renderer. If
 * the two ever disagree, a formatting button stops working here first.
 *
 * Run: node server/scripts/check-insights-formatting.cjs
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

const { renderArticleBody, safeUrl } = require(path.join(ROOT, 'server', 'services', 'articleMarkup.js'));

/* Everything the server is allowed to emit. Anything left after removing
   these is live markup that got through, which is the only question that
   matters about this file. */
const ALLOWED_OUT = new RegExp(
  '</?(?:p|h2|h3|ul|ol|li|blockquote|strong|em|u|br|table|thead|tbody|tr|th|td)'
  + '(?: class="ta-(?:left|center|right)")?>'
  /* A button is an anchor with the one fixed class in front of the href —
     listed separately from a plain link so that a DIFFERENT class, or this
     class on something that is not an anchor, still counts as residue. */
  + '|<a class="ins-btn" href="[^"]*" rel="noopener nofollow" target="_blank">'
  + '|<a href="[^"]*" rel="noopener nofollow" target="_blank">|</a>', 'g');
const liveResidue = html => html.replace(ALLOWED_OUT, '').match(/<[a-zA-Z!/]/g) || [];

/* ── The gate ────────────────────────────────────────────────────────── */
console.log('\nnothing an article body contains reaches the page as live markup');
{
  const attacks = {
    'a script tag':            '<p>hi</p><script>alert(1)</script>',
    'an image with onerror':   '<p><img src=x onerror=alert(1)></p>',
    'a javascript: link':      '<p><a href="javascript:alert(1)">click</a></p>',
    'javascript: split by a tab': '<p><a href="java\tscript:alert(1)">click</a></p>',
    'javascript: with a newline': '<p><a href="java\nscript:alert(1)">click</a></p>',
    'a data: url':             '<p><a href="data:text/html,<script>alert(1)</script>">click</a></p>',
    'a protocol-relative url': '<p><a href="//evil.test/steal">click</a></p>',
    'a style attribute':       '<p style="position:fixed;inset:0">x</p>',
    'an inline handler':       '<p onclick="alert(1)">x</p>',
    'an svg with onload':      '<svg onload=alert(1)></svg>',
    'an iframe':               '<iframe src="https://evil.test"></iframe>',
    'a class nobody allowed':  '<p class="ta-evil">x</p>',
    'an attribute broken out of': '<p class="ta-center" onload="alert(1)">x</p>',
    'a form':                  '<form action="https://evil.test"><input name="p"></form>',
    'a meta refresh':          '<meta http-equiv="refresh" content="0;url=https://evil.test">',
  };
  for (const [name, body] of Object.entries(attacks)) {
    const out = renderArticleBody(body);
    ok(`${name} is inert`, liveResidue(out).length === 0, out.slice(0, 160));
  }
  /* And the words are kept, because an article that silently loses a
     sentence is its own kind of broken. */
  ok('a refused link keeps its words and loses only the anchor',
     renderArticleBody('<p><a href="javascript:x">click</a> rest</p>') === '<p>click rest</p>',
     renderArticleBody('<p><a href="javascript:x">click</a> rest</p>'));
  ok('and leaves no close tag for an element it never opened',
     !/<\/a>/.test(renderArticleBody('<p><a href="javascript:x">click</a></p>')),
     renderArticleBody('<p><a href="javascript:x">click</a></p>'));
}

/* ── The links that should work ──────────────────────────────────────── */
/* ── The new constructs, at the gate ──────────────────────────────────
   The toolbar cases further down drive a button and a table with VALID
   input, which is the happy path and says nothing about what the gate
   refuses. These are the refusals. */
console.log('\nand a button is a link, held to a link\u2019s rules');
{
  const bad = renderArticleBody('<a class="ins-btn" href="javascript:alert(1)">Press</a>');
  ok('A BUTTON POINTING AT javascript: IS NOT RENDERED AS A LINK',
     !/<a/.test(bad) && /Press/.test(bad), JSON.stringify(bad));
  ok('  and leaves no close tag for an element it never opened',
     !/<\/a>/.test(bad), JSON.stringify(bad));
  ok('  and nothing live survives it', liveResidue(bad).length === 0, bad);

  const other = renderArticleBody('<a class="sneaky" href="https://ok.test">Press</a>');
  ok('AND A CLASS THAT IS NOT THE BUTTON CLASS IS NOT HONOURED',
     !/<a/.test(other), JSON.stringify(other) + ' \u2014 one fixed class, or the '
     + 'attribute is a free-text field on a public page');

  const good = renderArticleBody('<a class="ins-btn" href="/signup">Start</a>');
  ok('while a site-relative button works', /<a class="ins-btn" href="\/signup"/.test(good),
     good);
}

console.log('\nand a table is allowed only the shape the gate can check');
{
  const aligned = renderArticleBody('<table><tbody><tr><td class="ta-right">R1 000</td></tr></tbody></table>');
  ok('A CELL MAY CARRY AN ALIGNMENT CLASS', /<td class="ta-right">R1 000<\/td>/.test(aligned),
     JSON.stringify(aligned) + ' \u2014 a column of rands ragged-left is the whole '
     + 'reason cells were made alignable');

  const span = renderArticleBody('<table><tbody><tr><td colspan="2">x</td></tr></tbody></table>');
  ok('but colspan is refused', !/colspan/.test(span.replace(/&quot;|&lt;|&gt;/g, '')) || !/<td colspan/.test(span),
     JSON.stringify(span));
  ok('  and nothing live survives it', liveResidue(span).length === 0, span);

  /* A table with no paragraph anywhere near it. The toolbar leaves a
     trailing <p>, so every case below would pass on the strength of that
     alone even if the table tags were not recognised at all. */
  const only = '<table><tbody><tr><td>x</td></tr></tbody></table>';
  ok('AN ARTICLE THAT IS ONLY A TABLE IS READ AS MARKUP',
     renderArticleBody(only) === only,
     JSON.stringify(renderArticleBody(only)) + ' \u2014 read as plain text it '
     + 'publishes as one paragraph of escaped tags');

  const script = renderArticleBody('<table><tbody><tr><td><script>alert(1)</script></td></tr></tbody></table>');
  ok('and a script in a cell is words, not code',
     !/<script/.test(script) && liveResidue(script).length === 0, script);
}

console.log('\nwhile a real link still works');
{
  ok('https survives', /href="https:\/\/svcapital\.co\.za\/x\?a=1&amp;b=2"/.test(
     renderArticleBody('<p><a href="https://svcapital.co.za/x?a=1&b=2">l</a></p>')),
     renderArticleBody('<p><a href="https://svcapital.co.za/x?a=1&b=2">l</a></p>')
     + ' — a query string must survive the ampersand escaping');
  ok('mailto survives', !!safeUrl('mailto:someone@example.test'));
  ok('a site-relative path survives', safeUrl('/insights') === '/insights');
  ok('but // is not relative', safeUrl('//evil.test') === null);
  ok('and a bare word is not a url', safeUrl('evil.test') === null,
     String(safeUrl('evil.test')));
  /* What the control-character cleaning is ACTUALLY for. Asserting it stops
     "java\tscript:" proves nothing — the scheme allowlist refuses that on its
     own, so removing the cleaning changed no result and the assertion passed
     either way. Its real effect is that a url copied out of a PDF, which
     arrives with a line break in it, still becomes a link. */
  ok('a url pasted with a line break in it still links',
     safeUrl('https://svcapital.co.za/in\nsights') === 'https://svcapital.co.za/insights',
     String(safeUrl('https://svcapital.co.za/in\nsights')));
  ok('and one with a tab in it does too',
     safeUrl('https://svcapital.co.za/a\tb') === 'https://svcapital.co.za/ab',
     String(safeUrl('https://svcapital.co.za/a\tb')));
  ok('every outgoing link carries rel=noopener',
     /rel="noopener nofollow"/.test(renderArticleBody('<p><a href="https://x.test/">l</a></p>')));
}

/* ── Articles written before any of this existed ─────────────────────── */
console.log('\nand every article published so far renders exactly as it did');
{
  const legacy = 'First paragraph.\n\nSecond paragraph.\n\nThird.';
  ok('blank lines still become paragraphs',
     renderArticleBody(legacy) === '<p>First paragraph.</p><p>Second paragraph.</p><p>Third.</p>',
     renderArticleBody(legacy));
  ok('and its text is still escaped',
     renderArticleBody('5 < 6 & "quoted"') === '<p>5 &lt; 6 &amp; &quot;quoted&quot;</p>',
     renderArticleBody('5 < 6 & "quoted"'));
  ok('an empty body renders nothing rather than an empty paragraph',
     renderArticleBody('') === '' && renderArticleBody('   ') === '');
}

/* ── The published page can actually show it ─────────────────────────── */
console.log('\nand the page has styles for what an author can now write');
{
  const ROUTE = read('server/routes/insights.js');
  ok('the route renders through the one gate',
     /renderArticleBody\(a\.body\)/.test(ROUTE)
     && !/split\(\/\\n\{2,\}\/\)/.test(ROUTE),
     'a second copy of this rule is a second answer to what an article may contain');
  for (const sel of ['article h2', 'article h3', 'article ul', 'article li',
                     'article blockquote', 'article strong', 'article a']) {
    ok(`${sel} is styled`, new RegExp(sel.replace(/ /g, '\\s+') + '\\s*[,{]').test(ROUTE),
       'unstyled markup is its own version of "formatting does not work"');
  }
  for (const c of ['ta-left', 'ta-center', 'ta-right']) {
    ok(`.${c} is styled on the page`, new RegExp('\\.' + c + '\\s*\\{').test(ROUTE), c);
  }
  for (const sel of ['article table', 'article th', 'article thead th', 'article a.ins-btn']) {
    ok(`${sel} is styled`, new RegExp(sel.replace(/ /g, '\\s+').replace(/\./g, '\\.') + '\\s*[,{]').test(ROUTE),
       'a table with no borders and a button with no background are both '
       + '"the feature does not work" as far as an author is concerned');
  }
  /* A WIDE TABLE MUST NOT WIDEN THE ARTICLE. The gate cannot emit a
     wrapping div — div is not allowed and wrapping by regex would close
     the wrong table when one sits in a cell — so the table scrolls
     itself, and that only works if it is a block box. */
  ok('and a wide table scrolls rather than widening the column',
     /article table\{[^}]*display:block[^}]*overflow-x:auto/.test(ROUTE.replace(/\s+/g, '')
       .replace(/articletable\{/, 'article table{')),
     'without this a five-column table takes the headline sideways on a phone');
}

console.log('\nand the preview is rendered by the gate, not by the editor');
{
  const PREVIEW = read('server/routes/insightsAdmin.js');
  const ADMIN   = read('admin/js/admin.js');
  const INDEX   = read('server/index.js');

  ok('there is a preview endpoint', /router\.post\('\/preview'/.test(PREVIEW));
  ok('and it is mounted', /\/api\/admin\/insights'.*insightsAdmin/.test(INDEX)
     || /app\.use\('\/api\/admin\/insights'/.test(INDEX));
  ok('IT IS STAFF ONLY', /requireAuth,\s*(requireRole\(|require\('\.\.\/middleware\/staffOnly'\)\.requireConsole)/.test(PREVIEW),
     'a draft article is not public until somebody publishes it');

  /* THE POINT OF PREVIEW. The console normalises for the author's benefit
     and the server decides what a reader gets; the two are allowed to
     disagree. A preview drawn from the normaliser would show the author
     the editor's opinion — which is already on screen — and hide exactly
     the difference preview exists to reveal. */
  ok('AND IT RENDERS THROUGH renderArticleBody', /renderArticleBody\(body\)/.test(PREVIEW),
     'a preview drawn by the editor shows what the editor thinks, which is '
     + 'the one thing already visible');
  ok('and it writes nothing',
     !/INSERT INTO|UPDATE |DELETE FROM/i.test(PREVIEW),
     'preview is a read; the article is still saved through /api/tables/insights');

  ok('the console asks the server for it',
     /API\._fetch\('POST', 'admin\/insights\/preview'/.test(ADMIN));
  ok('and the toolbar has a way to reach it', /data-ins-preview/.test(read('admin/index.html')));
  ok('and the preview is styled like the published page, not like the console',
     /\.ins-preview a\.ins-btn\{/.test(read('admin/index.html'))
     && /\.ins-preview table\{/.test(read('admin/index.html')),
     'a preview in the console’s own fonts is honest about the markup and '
     + 'misleading about the page');
}

/* ── The seam: the real toolbar, in a real browser ───────────────────── */
async function throughTheEditor() {
  console.log('\nand every button on the toolbar produces something the server keeps');

  const ADMIN_JS   = read('admin/js/admin.js');
  const ADMIN_HTML = read('admin/index.html');

  /* The editor's own source, lifted out rather than reimplemented — a
     reimplementation here would test this file against itself. */
  const jsFrom = ADMIN_JS.indexOf('/* ── Insight article editor');
  const jsTo   = ADMIN_JS.indexOf('function openInsightEditor(');
  ok('the editor source was found', jsFrom > 0 && jsTo > jsFrom,
     'a slice that missed it would assert nothing while passing');
  const EDITOR_JS = ADMIN_JS.slice(jsFrom, jsTo);

  const htmlFrom = ADMIN_HTML.indexOf('<div class="ins-tb"');
  const htmlTo   = ADMIN_HTML.indexOf('</textarea>', htmlFrom);
  ok('the toolbar markup was found', htmlFrom > 0 && htmlTo > htmlFrom);
  const TOOLBAR = ADMIN_HTML.slice(htmlFrom, htmlTo + '</textarea>'.length);

  let chromium;
  try { ({ chromium } = require('playwright')); }
  catch (_) {
    ok('playwright is available to drive the toolbar', false,
       'without a browser the two allowlists are never compared');
    return;
  }

  const browser = await chromium.launch();
  const page = await browser.newPage();
  await page.setContent(`<!doctype html><meta charset="utf-8"><body>
    ${TOOLBAR}
    <script>
      /* The two helpers admin.js has and this page does not. */
      function _esc(s){return String(s==null?'':s).replace(/&/g,'&amp;').replace(/</g,'&lt;')
        .replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');}
      /* show() as well as the four levels: the button and table helpers
         call Toast.show, and a stub missing it throws inside the click
         handler, which reads here as "the button produced nothing". */
      window.__toasts=[];
      const _t=(m,k)=>window.__toasts.push({msg:String(m||''),kind:k||''});
      const Toast={info(m){_t(m,'info')},error(m){_t(m,'error')},success(m){_t(m,'success')},
                   warning(m){_t(m,'warning')},show(m,k){_t(m,k)}};
      ${EDITOR_JS}
      _insInitEditor();
    <\/script></body>`);

  /* Put words in, select them all, press a button, read what would be
     stored. Exactly what an author does. */
  const run = async (steps) => {
    await page.evaluate(() => { document.getElementById('insBodyRich').innerHTML = ''; });
    await page.click('#insBodyRich');
    await page.keyboard.type(steps.type || 'Hello world');
    if (steps.selectAll) await page.keyboard.press('Control+A');
    for (const sel of steps.press || []) await page.click(sel);
    return page.evaluate(() => { _insSync(); return document.getElementById('insBody').value; });
  };

  const cases = [
    { name: 'BOLD',        press: ['[data-ins-cmd="bold"]'],              want: /<strong>Hello world<\/strong>/ },
    { name: 'italic',      press: ['[data-ins-cmd="italic"]'],            want: /<em>Hello world<\/em>/ },
    { name: 'underline',   press: ['[data-ins-cmd="underline"]'],         want: /<u>Hello world<\/u>/ },
    { name: 'BULLET LIST', press: ['[data-ins-cmd="insertUnorderedList"]'], want: /<ul><li>Hello world<\/li><\/ul>/ },
    { name: 'numbered list', press: ['[data-ins-cmd="insertOrderedList"]'], want: /<ol><li>Hello world<\/li><\/ol>/ },
    { name: 'heading',     press: ['[data-ins-block="h2"]'],              want: /<h2>Hello world<\/h2>/ },
    { name: 'sub-heading', press: ['[data-ins-block="h3"]'],              want: /<h3>Hello world<\/h3>/ },
    { name: 'quote',       press: ['[data-ins-block="blockquote"]'],      want: /<blockquote>Hello world<\/blockquote>/ },
    { name: 'CENTRE',      press: ['[data-ins-align="ta-center"]'],       want: /class="ta-center"/ },
    { name: 'align right', press: ['[data-ins-align="ta-right"]'],        want: /class="ta-right"/ },
  ];

  for (const c of cases) {
    const stored = await run({ selectAll: true, press: c.press });
    ok(`${c.name} is stored`, c.want.test(stored), JSON.stringify(stored));
    /* And the half that was actually reported: does it survive publishing? */
    const published = renderArticleBody(stored);
    ok(`  …and SURVIVES the server`, c.want.test(published),
       JSON.stringify(published) + ' — the editor kept it and the page dropped it, '
       + 'which is the drift this check exists to catch');
    ok(`  …with nothing live added`, liveResidue(published).length === 0, published.slice(0, 120));
  }

  /* ── A button and a table, which ask the author questions ──────────
     Both are built by prompt(), so the browser needs an answer queued or
     the click hangs. The answers are what an author would type. */
  const answer = (...replies) => {
    const queue = replies.slice();
    const handler = async d => { await d.accept(queue.length ? String(queue.shift()) : ''); };
    page.on('dialog', handler);
    return () => page.off('dialog', handler);
  };

  {
    const done = answer('Apply now', 'https://svcapital.co.za/apply');
    await page.evaluate(() => { document.getElementById('insBodyRich').innerHTML = ''; });
    await page.click('#insBodyRich');
    await page.click('[data-ins-button]');
    const stored = await page.evaluate(() => { _insSync(); return document.getElementById('insBody').value; });
    done();

    /* THE ATTRIBUTE ORDER IS THE WHOLE RISK. The server matches a button
       as `<a class="ins-btn" href="…">`; an editor that emitted the href
       first would publish it as an ordinary link, keeping the words and
       the destination and losing only the look — which nobody notices
       until the page is live. */
    ok('A BUTTON IS STORED CLASS-FIRST, as the server matches it',
       /<a class="ins-btn" href="https:\/\/svcapital\.co\.za\/apply">Apply now<\/a>/.test(stored),
       JSON.stringify(stored));
    const published = renderArticleBody(stored);
    ok('  …and SURVIVES the server as a button',
       /<a class="ins-btn" href="https:\/\/svcapital\.co\.za\/apply"[^>]*>Apply now<\/a>/.test(published),
       JSON.stringify(published) + ' — stored as a button and published as a plain '
       + 'link is exactly the drift this check exists to catch');
    ok('  …still carrying rel=noopener', /rel="noopener nofollow"/.test(published));
    ok('  …with nothing live added', liveResidue(published).length === 0, published.slice(0, 160));
    ok('  …and on its own line, so it can be centred',
       /<p><a class="ins-btn"/.test(stored), JSON.stringify(stored));
  }

  {
    /* A url the gate refuses must not reach the editor either: the author
       finds out now rather than on the published page. */
    const done = answer('Dodgy', 'javascript:alert(1)');
    await page.evaluate(() => { document.getElementById('insBodyRich').innerHTML = ''; });
    await page.click('#insBodyRich');
    await page.click('[data-ins-button]');
    const stored = await page.evaluate(() => { _insSync(); return document.getElementById('insBody').value; });
    done();
    ok('A BUTTON POINTING AT javascript: IS REFUSED IN THE EDITOR',
       !/ins-btn/.test(stored) && !/javascript/i.test(stored), JSON.stringify(stored));
    /* AND SAYS SO. The normaliser would drop the anchor anyway, so the
       markup is safe either way and the assertion above passes with the
       prompt-time check deleted. What is lost then is the only thing the
       author sees: a refusal with a reason, instead of a button that
       silently never appeared. */
    const said = await page.evaluate(() => window.__toasts.map(t => t.msg).join(' | '));
    ok('  and the author is told why, rather than nothing happening',
       /not allowed/i.test(said), JSON.stringify(said));
  }

  {
    const done = answer('2', '3');   // 2 data rows, 3 columns
    await page.evaluate(() => { document.getElementById('insBodyRich').innerHTML = ''; });
    await page.click('#insBodyRich');
    await page.click('[data-ins-table]');
    const stored = await page.evaluate(() => { _insSync(); return document.getElementById('insBody').value; });
    done();

    ok('A TABLE IS STORED WITH A REAL HEADER ROW',
       /<table><thead><tr><th>Column 1<\/th><th>Column 2<\/th><th>Column 3<\/th><\/tr><\/thead>/.test(stored),
       JSON.stringify(stored).slice(0, 220));
    ok('  …with the rows asked for', (stored.match(/<tr>/g) || []).length === 3,
       `${(stored.match(/<tr>/g) || []).length} rows including the header`);
    /* EMPTY CELLS MUST SURVIVE. A cell placeholder trims to nothing, and
       the normaliser drops empty blocks — dropping one here would shift
       every cell after it into the wrong column. */
    ok('  …AND ITS EMPTY CELLS KEPT', (stored.match(/<td>/g) || []).length === 6,
       `${(stored.match(/<td>/g) || []).length} cells — a dropped empty cell `
       + 'moves every cell after it one column left');

    const published = renderArticleBody(stored);
    ok('  …and the whole table SURVIVES the server',
       /<table><thead>[\s\S]*<\/thead><tbody>[\s\S]*<\/tbody><\/table>/.test(published),
       JSON.stringify(published).slice(0, 220));
    ok('  …with the same number of cells it was stored with',
       (published.match(/<td>/g) || []).length === 6,
       `${(published.match(/<td>/g) || []).length}`);
    ok('  …and nothing live added', liveResidue(published).length === 0, published.slice(0, 160));

    /* THE TABLE IS A SIBLING OF THE PARAGRAPH, NOT INSIDE IT. execCommand
       drops what it is given at the caret, and the caret sits in a
       paragraph — which stored the table as `<p><table>…</table></p>`.
       A browser reparsing that closes the paragraph first, so the page
       still showed a table and the stored markup was something no two
       parsers need agree on. */
    ok('  AND IS NOT NESTED INSIDE A PARAGRAPH',
       !/<p>\s*<table/.test(stored) && !/<p>\s*<table/.test(published),
       JSON.stringify(stored).slice(0, 200));
  }

  {
    /* THE CARET INSIDE A PARAGRAPH OF TEXT, which is where an author
       actually is. The case above starts from an empty editor, and there
       the caret sits in the editor itself — so a table inserted at it
       lands at the top level whether or not the insert is block-aware,
       and the assertion passes on an accident. With words already typed
       the caret is inside a <p>, and execCommand drops the table in
       there. */
    const done = answer('1', '2');
    await page.evaluate(() => { document.getElementById('insBodyRich').innerHTML = ''; });
    await page.click('#insBodyRich');
    await page.keyboard.type('Some words already here');
    await page.click('[data-ins-table]');
    const stored = await page.evaluate(() => { _insSync(); return document.getElementById('insBody').value; });
    done();

    ok('A TABLE INSERTED MID-ARTICLE IS A SIBLING, NOT A CHILD OF THE PARAGRAPH',
       !/<p>[^<]*<table/.test(stored) && !/<p><table/.test(stored),
       JSON.stringify(stored).slice(0, 240));
    ok('  and the words already typed are still there',
       /Some words already here/.test(stored), JSON.stringify(stored).slice(0, 240));
    ok('  and the table came with them',
       /<table>/.test(stored) && (stored.match(/<td>/g) || []).length === 2,
       JSON.stringify(stored).slice(0, 240));
    const published = renderArticleBody(stored);
    ok('  …and it publishes unnested',
       !/<p>[^<]*<table/.test(published) && liveResidue(published).length === 0,
       JSON.stringify(published).slice(0, 240));
  }

  {
    /* WHAT THE BLOCK-AWARE INSERT IS ACTUALLY FOR. With the caret inside
       a cell the nearest block is that cell, so dropping a table at the
       caret puts one table inside another's row — markup no stylesheet
       can rescue. The insert walks up to the editor's own child instead,
       which is the only case that distinguishes it from execCommand. */
    const done = answer('1', '2', '1', '2');
    await page.evaluate(() => { document.getElementById('insBodyRich').innerHTML = ''; });
    await page.click('#insBodyRich');
    await page.click('[data-ins-table]');
    /* Put the caret in the first data cell, then insert another table. */
    await page.evaluate(() => {
      const td = document.querySelector('#insBodyRich td');
      const r = document.createRange();
      r.selectNodeContents(td); r.collapse(true);
      const s = window.getSelection(); s.removeAllRanges(); s.addRange(r);
    });
    await page.click('[data-ins-table]');
    const stored = await page.evaluate(() => { _insSync(); return document.getElementById('insBody').value; });
    done();

    ok('A TABLE INSERTED FROM INSIDE A CELL DOES NOT NEST IN THE ROW',
       !/<t[dh]>\s*<table/.test(stored) && !/<tr>\s*<table/.test(stored),
       JSON.stringify(stored).slice(0, 300));
    ok('  and there are two of them, side by side',
       (stored.match(/<table>/g) || []).length === 2,
       `${(stored.match(/<table>/g) || []).length} tables`);
    const published = renderArticleBody(stored);
    ok('  …and nothing live comes of it',
       liveResidue(published).length === 0, published.slice(0, 200));
  }

  /* Two formats at once, which is where a normaliser that rebuilds rather
     than patches tends to lose one of them. */
  {
    await page.evaluate(() => { document.getElementById('insBodyRich').innerHTML = ''; });
    await page.click('#insBodyRich');
    await page.keyboard.type('Hello world');
    await page.keyboard.press('Control+A');
    await page.click('[data-ins-cmd="bold"]');
    await page.click('[data-ins-block="h2"]');
    await page.click('[data-ins-align="ta-center"]');
    const stored = await page.evaluate(() => { _insSync(); return document.getElementById('insBody').value; });
    const out = renderArticleBody(stored);
    ok('a centred bold heading keeps all three', /<h2 class="ta-center"><strong>/.test(out),
       JSON.stringify(out));
  }

  /* Pasting. The reason this is here: pasted Word markup looks right in the
     editor and arrives plain on the site, so the author formats something
     twice and believes the feature is broken. */
  {
    await page.evaluate(() => {
      const el = document.getElementById('insBodyRich');
      el.innerHTML = '';
      el.focus();
      const dt = new DataTransfer();
      dt.setData('text/plain', 'Pasted line one\n\nPasted line two');
      dt.setData('text/html', '<p style="color:red"><script>alert(1)<\/script>Pasted <b>line</b> one</p>');
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    });
    const stored = await page.evaluate(() => { _insSync(); return document.getElementById('insBody').value; });
    ok('a paste arrives as text, in paragraphs', /<p>Pasted line one<\/p><p>Pasted line two<\/p>/.test(stored),
       JSON.stringify(stored));
    ok('and brings no script with it', !/script|alert|color:red/i.test(stored), JSON.stringify(stored));
  }

  /* An article written before any of this opens without changing. */
  {
    const legacy = 'First paragraph.\n\nSecond paragraph.';
    const reread = await page.evaluate(b => {
      _insWriteEditor(b); _insSync();
      return document.getElementById('insBody').value;
    }, legacy);
    ok('an old plain-text article opens as paragraphs',
       reread === '<p>First paragraph.</p><p>Second paragraph.</p>', JSON.stringify(reread));
    ok('and publishes identically to how it did before',
       renderArticleBody(reread) === renderArticleBody(legacy),
       `${renderArticleBody(reread)} vs ${renderArticleBody(legacy)}`);
  }

  await browser.close();
}

throughTheEditor()
  .catch(e => { fail++; console.log('  ✗ the browser run failed\n      ' + e.message); })
  .then(() => {
    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
  });
