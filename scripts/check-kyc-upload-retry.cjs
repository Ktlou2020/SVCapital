#!/usr/bin/env node
/* A failed KYC upload can be retried with the file still attached.
 *
 * REPORTED, with a screenshot: the modal showing "Odi ID Copy.pdf"
 * attached, and two toasts stacked beneath it reading "An attachment is
 * required - please select a file to upload".
 *
 * submitKycDocument cleared the selection in `finally`:
 *
 *     } finally {
 *       // Bug #8/12 fix: always clear _kycFile reference - prevents
 *       // stale large object sitting in memory after a failed upload
 *       _kycFile = null;
 *       if (btn) { btn.disabled = false; ... }
 *     }
 *
 * `finally` runs on the failure path too. So a failed upload set the
 * variable to null, re-enabled the button, and LEFT THE CHIP AND THE
 * FILE INPUT UNTOUCHED - the page went on naming the file the code had
 * just let go of. The retry its own toast asks for ("Upload failed -
 * please try again") could not succeed: the next tap hit the attachment
 * guard, and the user was told to do the thing they could see they had
 * already done. Each further tap added another toast.
 *
 * TWO ROUTES REACHED IT, and the quieter one is the likelier:
 *   - the upload itself failing, and
 *   - the ID-subtype check, which returns from INSIDE the try, so a
 *     client who picked a file but not the subtype lost the file to the
 *     same clear on their way to being told about the subtype.
 *
 * WHAT THE CLEAR WAS FOR, and why dropping it costs nothing: the large
 * object is the base64 string, which is a local inside the try and is
 * collected whatever happens. _kycFile is a File handle - a reference
 * to something the browser is holding anyway. The clear bought no
 * memory and cost the user the one thing a retry needs.
 *
 * THE INVARIANT THIS NOW HOLDS: what the page shows and what the page
 * holds agree. Clearing goes through _kycClearFile(), which resets the
 * variable, the chip and the input together, and it happens on success,
 * where the modal closes anyway.
 *
 * Run: node scripts/check-kyc-upload-retry.cjs
 */
'use strict';

const fs   = require('fs');
const path = require('path');
const vm   = require('vm');
const ROOT = path.join(__dirname, '..');

let pass = 0, fail = 0;
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}${detail ? `\n      ${detail}` : ''}`); }
};

const SRC   = fs.readFileSync(path.join(ROOT, 'js', 'portal-core.js'), 'utf8');
const INDEX = fs.readFileSync(path.join(ROOT, 'portal', 'index.html'), 'utf8');

/* ── The three functions that ship, lifted by their own bounds ─────── */
function cut(from, to, label) {
  const a = SRC.indexOf(from);
  const b = a >= 0 ? SRC.indexOf(to, a + from.length) : -1;
  ok(`the ${label} is findable`, a >= 0 && b > a, `${label}: ${a} → ${b}`);
  return a >= 0 && b > a ? SRC.slice(a, b + to.length) : '';
}
const SELECTED = cut('function _kycFileSelected(file) {', '\n}', 'file-select handler');
const CLEAR    = cut('function _kycClearFile() {',        '\n}', 'clear helper');
const SUBMIT   = cut('async function submitKycDocument() {', '\n}', 'submit handler');

/* ── A DOM and the globals these three reach for ───────────────────── */
function makeWorld({ uploadFails = false, docType = 'id_document',
                     docSubtype = 'rsa_id' } = {}) {
  const el = (id, extra = {}) => Object.assign({
    id, value: '', textContent: '', style: {}, innerHTML: '', disabled: false,
  }, extra);
  const nodes = {
    kycDocType:    el('kycDocType',    { value: docType }),
    kycDocSubtype: el('kycDocSubtype', { value: docSubtype }),
    kycNotes:      el('kycNotes',      { value: '' }),
    kycFileStatus: el('kycFileStatus', { style: { display: 'none' } }),
    kycFileName:   el('kycFileName'),
    kycDropZone:   el('kycDropZone',   { style: {} }),
    kycFileInput:  el('kycFileInput',  { value: '' }),
    kycSubmitBtn:  el('kycSubmitBtn'),
  };
  const toasts = { error: [], success: [], warning: [] };
  const uploads = [];
  const ctx = {
    _kycFile: null,
    document: { getElementById: id => nodes[id] || null },
    Toast: { error: m => toasts.error.push(m),
             success: m => toasts.success.push(m),
             warning: m => toasts.warning.push(m) },
    Modal: { close: () => { ctx.closed = true; } },
    PORTAL: { investor: { id: 'INV1', first_name: 'A', last_name: 'B',
                          kyc_status: 'not_started', fica_status: 'not_started' } },
    DEMO_INVESTOR_ID: 'DEMO',
    API: {
      kyc: { create: async payload => {
        uploads.push(payload);
        if (uploadFails) { const e = new Error('Network request failed'); throw e; }
      } },
      _fetch: async () => ({}),
    },
    SVC: { track: () => {} },
    _refreshKycPanels: () => {},
    console: { error: () => {}, log: () => {} },
    setTimeout: () => {},
    FileReader: class {
      readAsDataURL() { setImmediate(() => this.onload({ target: { result: 'data:application/pdf;base64,AAA' } })); }
    },
    Promise, Error, Number, String, Object, JSON,
  };
  ctx.toasts = toasts; ctx.uploads = uploads; ctx.nodes = nodes; ctx.closed = false;
  vm.createContext(ctx);
  vm.runInContext([SELECTED, CLEAR, SUBMIT].join('\n'), ctx);
  /* The browser sets the input's value when a file is chosen, so the
     stub does too — otherwise it starts empty, and "the input is reset"
     passes whether or not anything resets it. */
  ctx.pick = name => {
    nodes.kycFileInput.value = 'C:\\fakepath\\' + name;
    return vm.runInContext(
      `_kycFileSelected({ name: ${JSON.stringify(name)}, size: 2048 })`, ctx);
  };
  ctx.submit = () => vm.runInContext('submitKycDocument()', ctx);
  ctx.state = () => ({
    hasFile:  vm.runInContext('!!_kycFile', ctx),
    chipShown: ctx.nodes.kycFileStatus.style.display !== 'none',
    chipName: ctx.nodes.kycFileName.textContent,
  });
  return ctx;
}

const ATTACHMENT_REQUIRED = /attachment is required/i;

console.log('\nthe reported case: the upload fails and the client taps again');
{
  const w = makeWorld({ uploadFails: true });
  w.pick('Odi ID Copy.pdf');
  ok('choosing the file shows it and holds it',
     w.state().hasFile && w.state().chipShown
     && w.state().chipName === 'Odi ID Copy.pdf', JSON.stringify(w.state()));

  /* Not `return (async …)` — a top-level return is legal in CommonJS,
     because node wraps a module in a function, but it is not legal
     JavaScript and check-js-parses reads these files with a plain
     parser. The IIFE runs either way. */
  (async () => {
    await w.submit();
    ok('the first attempt is made and fails',
       w.uploads.length === 1 && /Upload failed/i.test(w.toasts.error[0] || ''),
       JSON.stringify(w.toasts.error));

    /* THE WHOLE REPORT. The page still names the file, so the state
       behind it must still hold the file. */
    const after = w.state();
    ok('AND THE FILE IS STILL ATTACHED AFTERWARDS',
       after.hasFile,
       'the error toast asks the client to try again, so the selection '
       + 'is exactly what must survive the failure');
    ok('  with the page still naming it, as it does',
       after.chipShown && after.chipName === 'Odi ID Copy.pdf',
       JSON.stringify(after));
    ok('  and the button usable again',
       w.nodes.kycSubmitBtn.disabled === false);

    await w.submit();
    ok('SO THE RETRY ACTUALLY RETRIES',
       w.uploads.length === 2,
       'this is the bug: the second tap reached the attachment guard '
       + 'instead of the upload');
    ok('  and never says the attachment is missing',
       !w.toasts.error.some(t => ATTACHMENT_REQUIRED.test(t)),
       JSON.stringify(w.toasts.error)
       + ' — said with the file listed on screen above it');

    console.log('\nand the quieter route in: the ID subtype was not chosen');
    {
      /* That check returns from INSIDE the try, so the clear in finally
         took the file on the way to telling the client about the
         subtype. They then could not submit at all. */
      const v = makeWorld({ docType: 'id_document', docSubtype: '' });
      v.pick('Odi ID Copy.pdf');
      await v.submit();
      ok('the client is told about the subtype',
         /ID document type/i.test(v.toasts.error[0] || ''), JSON.stringify(v.toasts.error));
      ok('AND STILL HAS THEIR FILE',
         v.state().hasFile && v.state().chipShown,
         'being told about a second field must not silently undo the first');

      vm.runInContext("document.getElementById('kycDocSubtype').value = 'rsa_id'", v);
      await v.submit();
      ok('  so choosing it and submitting works',
         v.uploads.length === 1 && v.toasts.success.length === 1,
         JSON.stringify({ uploads: v.uploads.length, errs: v.toasts.error }));
    }

    console.log('\nand a success clears everything, not just the variable');
    {
      const s = makeWorld();
      s.pick('Odi ID Copy.pdf');
      await s.submit();
      ok('the document is uploaded', s.uploads.length === 1);
      ok('and the client is told', s.toasts.success.length === 1, JSON.stringify(s.toasts));
      const t = makeWorld();
      t.pick('Odi ID Copy.pdf');
      const after = s.state();
      ok('THE FILE IS LET GO',
         !after.hasFile, 'otherwise the next upload silently resends this one');
      ok('  AND THE PAGE STOPS NAMING IT',
         !after.chipShown,
         'a variable cleared without the chip beside it is the whole '
         + 'fault this is about, in the other direction');
      ok('  and the input is reset too',
         s.nodes.kycFileInput.value === ''
         && t.nodes.kycFileInput.value !== '',
         'a file input that keeps its value will not re-fire change for '
         + 'the same file');
      ok('  and the modal closes', s.closed === true);
    }

    console.log('\nand the invariant, stated where it can be read');
    {
      /* The three are cleared together or not at all. Clearing the
         variable on its own is what produced a page that named a file
         it no longer had. */
      ok('the submit path clears through _kycClearFile, not by hand',
         /_kycClearFile\(\);/.test(SUBMIT),
         'clearing _kycFile directly leaves the chip and input behind');
      ok('AND NOTHING IN finally TOUCHES THE SELECTION',
         !/finally\s*\{[^}]*_kycFile\s*=\s*null/.test(SUBMIT),
         'that is precisely the line that ran on the failure path');
      ok('  while the button is still restored there',
         /finally\s*\{[\s\S]*?btn\.disabled = false/.test(SUBMIT),
         'a submit that fails must leave a button you can press again');
    }

    console.log('\nand the chip is hidden until there is something to show');
    {
      /* The markup declared display twice - "display:none; ... ;
         display:flex" - and the later one wins, so the green bar
         rendered before any file was chosen, with an empty name, until
         script ran and hid it. */
      const chip = (INDEX.match(/<div id="kycFileStatus"[^>]*>/) || [''])[0];
      ok('the chip markup declares display once',
         (chip.match(/display:/g) || []).length === 1, chip.slice(0, 160));
      ok('  and that one declaration hides it',
         /display:none/.test(chip), chip.slice(0, 160));
      ok('  while the handler is what makes it a row',
         /kycFileStatus'\)[\s\S]{0,80}display = 'flex'/.test(SELECTED)
         || /statusEl\.style\.display = 'flex'/.test(SELECTED),
         SELECTED.slice(0, 200));
    }

    console.log('\nand the app carries the same modal, because it has its own copy');
    {
      /* mobile/src/index.html is a 3,100-line SHADOWING COPY of the
         portal shell, modal markup and all. The report came from a
         phone, so a fix that reaches only portal/index.html reaches
         everything except the place it was reported from. The script
         itself is shared — js/portal-core.js is not shadowed — so the
         behaviour half of this travels on its own; the markup half does
         not, and had to be made twice. Asserted so the two cannot drift
         apart again in silence. */
      const APP = fs.readFileSync(path.join(ROOT, 'mobile', 'src', 'index.html'), 'utf8');
      const chipOf = h => (h.match(/<div id="kycFileStatus"[^>]*>/) || [''])[0];
      ok('the app shell has the modal too', !!chipOf(APP), 'mobile/src/index.html');
      ok('AND ITS CHIP MARKUP MATCHES THE WEB\u2019S',
         chipOf(APP) === chipOf(INDEX),
         `app: ${chipOf(APP).slice(0, 120)}\n      web: ${chipOf(INDEX).slice(0, 120)}`);
      ok('  and it is the shared script that both load',
         !fs.existsSync(path.join(ROOT, 'mobile', 'src', 'js', 'portal-core.js')),
         'an override here would mean this fix never reaches the app');
      ok('  and the app really does load that script',
         /js\/portal-core\.js/.test(APP), 'mobile/src/index.html');
    }

    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
  })();
}
