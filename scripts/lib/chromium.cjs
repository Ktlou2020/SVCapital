/* Where the headless Chromium actually is.
 *
 * Thirty-two checks drive a real browser, and twenty-seven of them named it:
 *
 *   ['/opt/pw-browsers/chromium-1194/chrome-linux/chrome',
 *    '/opt/pw-browsers/chromium/chrome-linux/chrome'].find(fs.existsSync)
 *
 * Playwright then shipped 1243, which installs to chrome-linux64 rather than
 * chrome-linux, and every one of those twenty-seven stopped finding it. None
 * of them failed: each prints "SKIP no headless Chromium" and exits 0, so the
 * suite went on reporting a full green while nineteen browser halves had not
 * run for weeks — every XSS-escaping assertion, every render, every measured
 * layout among them.
 *
 * One file knew. check-audience-chooser already carried a comment saying the
 * bundled build is versioned "chromium-1194 one week, chromium-1243 the next,
 * and a hardcoded path skips quietly for ever", and resolved it properly. The
 * lesson was learned in one place and copied nowhere, which is the argument
 * for this module existing rather than a twenty-eighth correct copy of it.
 *
 * So: find it by shape, not by name — newest version first, both layouts —
 * and let the caller say what it could not do without one.
 *
 * AND LOOK WHERE PLAYWRIGHT PUTS IT, not only where one machine keeps it.
 * This searched /opt/pw-browsers and nowhere else. When the suite first ran
 * on GitHub (17 December 2026) the workflow installed Chromium with
 * `npx playwright install`, which puts it in ~/.cache/ms-playwright, and
 * forty-five checks reported that the machine had no browser. It had two:
 * Playwright's, and the Chrome the runner image ships with.
 */
'use strict';

const fs   = require('fs');
const os   = require('os');
const path = require('path');

const DEFAULT_BASE = '/opt/pw-browsers';

/* Both layouts Playwright has used. */
const INNER = ['chrome-linux64', 'chrome-linux'];

/* Chrome or Chromium installed by the operating system. Last resort: the
   checks that drive Playwright pass it as executablePath, which works with a
   branded Chrome, but a browser Playwright installed for itself is the one
   it was tested against. */
const SYSTEM = ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable',
                '/usr/bin/chromium', '/usr/bin/chromium-browser'];

const isFile = p => { try { return fs.statSync(p).isFile(); } catch (_) { return false; } };

/* The directories Playwright-style browsers are looked for in, in order:
   one named for this suite, the one Playwright itself is told to use, the
   one this project's containers use, and Playwright's own default. */
function roots(env = process.env, home = os.homedir(), base = DEFAULT_BASE) {
  const out = [env.PW_BROWSERS_PATH, env.PLAYWRIGHT_BROWSERS_PATH, base,
               home ? path.join(home, '.cache', 'ms-playwright') : null];
  return [...new Set(out.filter(Boolean))];
}

/* The Chromium under one such directory, or null. */
function inRoot(base) {
  let entries;
  try { entries = fs.readdirSync(base); } catch (_) { return null; }

  /* Some images leave an unversioned "chromium" beside the versioned
     directories. It is a SYMLINK TO THE BINARY in this one and a directory
     in others, and five checks returned it without looking which — handing
     a directory to --headless on any image where it is one. statSync
     follows the link, so this tells the two apart. */
  const plain = path.join(base, 'chromium');
  if (isFile(plain)) return plain;

  /* Newest first: a container that has upgraded in place holds both. */
  const versioned = entries
    .filter(d => /^chromium-\d+$/.test(d))
    .sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]));

  for (const dir of [...versioned, 'chromium']) {
    for (const inner of INNER) {
      const bin = path.join(base, dir, inner, 'chrome');
      if (isFile(bin)) return bin;
    }
    /* chromium_headless_shell ships the same engine under another name. */
    const shell = path.join(base, dir, 'chrome-linux64', 'headless_shell');
    if (isFile(shell)) return shell;
  }
  return null;
}

/* opts exists for check-browser-resolution, which builds each layout in a
   temporary directory and asks what this finds there. Nothing else passes it. */
function findChromium(opts = {}) {
  const env    = opts.env    || process.env;
  const home   = opts.home   !== undefined ? opts.home : os.homedir();
  const system = opts.system || SYSTEM;
  const base   = opts.base   !== undefined ? opts.base : DEFAULT_BASE;

  /* An explicit path wins, so a machine with Chrome somewhere else can say so
     rather than lose the measured half of the suite. */
  const named = env.CHROME_PATH;
  if (named && isFile(named)) return named;

  for (const root of roots(env, home, base)) {
    const found = inRoot(root);
    if (found) return found;
  }
  return system.find(isFile) || null;
}

/* Everywhere that was looked, for the message a check prints when it finds
   nothing — "no browser" is only useful beside "here is where I looked". */
function searched(env = process.env, home = os.homedir()) {
  return [env.CHROME_PATH ? `CHROME_PATH (${env.CHROME_PATH})` : null, ...roots(env, home), ...SYSTEM].filter(Boolean);
}

module.exports = { findChromium, roots, searched, PW_BROWSERS: process.env.PW_BROWSERS_PATH || DEFAULT_BASE, SYSTEM };
