#!/usr/bin/env node
/* Every check that drives a browser finds it the same way.
 *
 * Twenty-seven of them named the binary instead:
 *
 *   ['/opt/pw-browsers/chromium-1194/chrome-linux/chrome', …]
 *
 * Playwright shipped 1243, which installs to chrome-linux64 rather than
 * chrome-linux, and all twenty-seven stopped finding it on the same day.
 * Not one failed. Each prints "SKIP no headless Chromium" and exits 0, so
 * the suite reported a full green while nineteen browser halves had not run
 * for weeks — every XSS-escaping assertion, every render, every measured
 * layout among them. It was found by making the runner read each check's own
 * tally rather than its exit code.
 *
 * One file had already worked it out and left a comment saying the bundled
 * build is versioned and "a hardcoded path skips quietly for ever". The
 * lesson was learned in one place and copied nowhere. So this check exists
 * to make the copying unnecessary: one resolver, and nobody writing a
 * twenty-eighth path by hand.
 *
 * Run: node server/scripts/check-browser-resolution.cjs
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

const DIRS = [path.join(ROOT, 'server', 'scripts'), path.join(ROOT, 'scripts')];
const checks = [];
for (const dir of DIRS) {
  for (const f of fs.readdirSync(dir).filter(f => /^check-.*\.cjs$/.test(f))) {
    /* Not itself: the paths above are quoted in its own header as the thing
       that went wrong, and a check cannot be the counter-example it names. */
    if (path.join(dir, f) === __filename) continue;
    checks.push({ rel: path.relative(ROOT, path.join(dir, f)),
                  src: fs.readFileSync(path.join(dir, f), 'utf8') });
  }
}

console.log('one resolver, and no check naming a binary itself');
{
  ok('there are checks to look at', checks.length > 100, `${checks.length} found`);

  /* A path with a version in it, or an inner directory named, is a path that
     stops working when the image moves. */
  const named = checks.filter(c =>
    /\/opt\/pw-browsers\/[^'"\s]*(chrome-linux|chromium-\d)/.test(c.src));
  ok('no check names a chromium binary by path',
     named.length === 0,
     named.map(c => c.rel).join('\n      ')
     + '\n      use require(.../scripts/lib/chromium.cjs).findChromium()');

  const browserChecks = checks.filter(c => /SKIP\s+no (headless Chromium|chromium)/i.test(c.src));
  ok('every check that can skip for want of a browser uses the resolver',
     browserChecks.every(c => /findChromium\(\)/.test(c.src)),
     browserChecks.filter(c => !/findChromium\(\)/.test(c.src)).map(c => c.rel).join(', '));
  console.log(`  ${browserChecks.length} checks drive a browser`);
}

/* THE SAME ASSERTIONS ON EVERY MACHINE. This section used to branch on
   whether /opt/pw-browsers existed: three assertions where it did, one where
   it did not. The runner holds each check's count, so on GitHub — where the
   browsers live in ~/.cache/ms-playwright — this check "lost" two assertions
   and failed for that, while the resolver's real fault, that it looked in one
   directory only, went unsaid. Each layout is now built in a temporary
   directory and the resolver is asked what it finds there, so what is tested
   does not depend on what happens to be installed. */
console.log('\nand the resolver finds a browser wherever one is kept');
{
  const os = require('os');
  const { findChromium, roots, searched } = require(path.join(ROOT, 'scripts', 'lib', 'chromium.cjs'));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'svc-browsers-'));
  const exe = rel => { const f = path.join(tmp, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, '#!/bin/sh\n'); fs.chmodSync(f, 0o755); return f; };
  /* Nothing of this machine's own: no home cache, no system browser, and
     not the /opt directory this project's containers happen to have. */
  const nowhere = { home: path.join(tmp, 'no-home'), system: [], base: null };
  try {
    ok('with nothing installed it resolves to nothing, not to a guess',
       findChromium({ env: {}, ...nowhere }) === null, String(findChromium({ env: {}, ...nowhere })));

    /* Playwright's own default, which is where `npx playwright install` puts it. */
    const cached = exe('home/.cache/ms-playwright/chromium-1259/chrome-linux64/chrome');
    const optDir = exe('opt/pw-browsers/chromium-1243/chrome-linux64/chrome');
    ok('it finds the one this project\'s containers keep under /opt/pw-browsers',
       findChromium({ env: {}, home: path.join(tmp, 'no-home'), system: [], base: path.join(tmp, 'opt/pw-browsers') }) === optDir);
    ok('it finds the one Playwright installs for itself, in ~/.cache/ms-playwright',
       findChromium({ env: {}, home: path.join(tmp, 'home'), system: [], base: null }) === cached,
       String(findChromium({ env: {}, home: path.join(tmp, 'home'), system: [], base: null })));

    /* The older layout, and the newest version when two are present. */
    exe('a/chromium-1194/chrome-linux/chrome');
    ok('the older chrome-linux layout', findChromium({ env: { PW_BROWSERS_PATH: path.join(tmp, 'a') }, ...nowhere }) === path.join(tmp, 'a/chromium-1194/chrome-linux/chrome'));
    const newer = exe('a/chromium-1243/chrome-linux64/chrome');
    ok('the newest version when a machine holds two', findChromium({ env: { PW_BROWSERS_PATH: path.join(tmp, 'a') }, ...nowhere }) === newer,
       String(findChromium({ env: { PW_BROWSERS_PATH: path.join(tmp, 'a') }, ...nowhere })));
    exe('a/chromium-999/chrome-linux64/chrome');
    ok('by number, not by spelling — 1243 is newer than 999', findChromium({ env: { PW_BROWSERS_PATH: path.join(tmp, 'a') }, ...nowhere }) === newer);

    /* The unversioned "chromium": a link to the binary on some images… */
    const target = exe('b/real/chrome');
    fs.mkdirSync(path.join(tmp, 'b/root'), { recursive: true });
    fs.symlinkSync(target, path.join(tmp, 'b/root/chromium'));
    const viaLink = findChromium({ env: { PW_BROWSERS_PATH: path.join(tmp, 'b/root') }, ...nowhere });
    ok('an unversioned "chromium" that links to the binary is returned as the binary',
       viaLink === path.join(tmp, 'b/root/chromium') && fs.statSync(viaLink).isFile(), String(viaLink));
    /* …and a directory on others. */
    const inDir = exe('c/chromium/chrome-linux64/chrome');
    const viaDir = findChromium({ env: { PW_BROWSERS_PATH: path.join(tmp, 'c') }, ...nowhere });
    ok('and one that is a DIRECTORY is looked inside, never handed over as if it were a program',
       viaDir === inDir && fs.statSync(viaDir).isFile(), String(viaDir));
    fs.mkdirSync(path.join(tmp, 'd/chromium'), { recursive: true });
    ok('an empty one resolves to nothing', findChromium({ env: { PW_BROWSERS_PATH: path.join(tmp, 'd') }, ...nowhere }) === null);

    /* The headless shell is the same engine under another name. */
    const shell = exe('e/chromium-1243/chrome-linux64/headless_shell');
    ok('the headless shell will do where that is all there is', findChromium({ env: { PW_BROWSERS_PATH: path.join(tmp, 'e') }, ...nowhere }) === shell);

    /* Which place wins. */
    const pw = exe('f/chromium-1300/chrome-linux64/chrome');
    ok('PLAYWRIGHT_BROWSERS_PATH — Playwright\'s own variable — is honoured',
       findChromium({ env: { PLAYWRIGHT_BROWSERS_PATH: path.join(tmp, 'f') }, ...nowhere }) === pw);
    ok('PW_BROWSERS_PATH, the one named for this suite, comes before it',
       findChromium({ env: { PW_BROWSERS_PATH: path.join(tmp, 'a'), PLAYWRIGHT_BROWSERS_PATH: path.join(tmp, 'f') }, ...nowhere }) === newer);
    const sys = exe('usr/bin/google-chrome');
    ok('the operating system\'s Chrome is used when Playwright has none',
       findChromium({ env: {}, home: path.join(tmp, 'no-home'), base: null, system: [path.join(tmp, 'usr/bin/absent'), sys] }) === sys);
    ok('but Playwright\'s own comes first — it is the one Playwright was tested against',
       findChromium({ env: {}, home: path.join(tmp, 'home'), base: null, system: [sys] }) === cached);
    ok('CHROME_PATH beats all of them', findChromium({ env: { CHROME_PATH: sys, PW_BROWSERS_PATH: path.join(tmp, 'a') }, home: path.join(tmp, 'home'), base: null, system: [] }) === sys);
    ok('unless it names something that is not there, which is ignored rather than returned',
       findChromium({ env: { CHROME_PATH: path.join(tmp, 'nope'), PW_BROWSERS_PATH: path.join(tmp, 'a') }, ...nowhere }) === newer);
    ok('or names a directory', findChromium({ env: { CHROME_PATH: path.join(tmp, 'a'), PW_BROWSERS_PATH: path.join(tmp, 'a') }, ...nowhere }) === newer);

    ok('it looks in Playwright\'s default cache without being told to',
       roots({}, '/home/somebody').includes('/home/somebody/.cache/ms-playwright') && roots({}, '/home/somebody').includes('/opt/pw-browsers'));
    ok('and can say everywhere it looked', searched({}, '/home/somebody').some(x => /ms-playwright/.test(x)) && searched({}, '/home/somebody').some(x => /google-chrome/.test(x)));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  /* And on THIS machine. Three assertions whether or not there is a browser,
     so the count the runner holds is the same everywhere; a machine with
     none passes them by resolving to nothing, and the browser checks
     themselves are what then report that they could not run. */
  const here = findChromium();
  const stat = here ? (() => { try { return fs.statSync(here); } catch (_) { return null; } })() : null;
  ok('here, what it resolves to exists — or it resolves to nothing', here === null || !!stat, String(here));
  ok('is a file, not a directory', here === null || (!!stat && stat.isFile()),
     'handing a directory to --headless fails in a way that reads like a crash');
  ok('and is executable', here === null || (!!stat && !!(stat.mode & 0o111)), String(here));
  console.log(`  ${here || 'no browser on this machine — looked in: ' + searched().join(', ')}`);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
