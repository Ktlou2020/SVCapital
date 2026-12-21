'use strict';
/* Nothing the app needs in order to draw comes from somebody else's server.
 *
 * The app's pages were written as web pages, and a web page takes its chart
 * library, its PDF library, its icons and its fonts from a CDN. Inside the
 * app that meant six script and stylesheet tags in <head>, each of which the
 * WebView has to fetch — or give up on — before it draws anything. Every
 * file the app itself owns is already on the phone; on a poor connection the
 * app sat on a blank screen waiting for the ones that were not.
 *
 * So the build points each of those tags at a copy the app carries, in
 * mobile/src/vendor/ (mobile/src/vendor/VENDORED.json says what each file is
 * and where it came from; scripts/check-app-vendored.cjs verifies them).
 *
 * It is done HERE, at build time, rather than by editing the pages, because
 * one of them — signup.html — is the web's own page copied in, and the web
 * should go on using its CDN. And it FAILS THE BUILD on a CDN address it
 * does not know: the next library somebody adds to a page the web way has
 * to be a decision — carry it, or say why not — not a tag that quietly
 * waits on the network at launch.
 */

/* Exact address → the copy the app carries. */
const LOCAL = {
  'https://cdn.jsdelivr.net/npm/chart.js@4.4.0/dist/chart.umd.min.js':                          '/vendor/chartjs/chart.umd.js',
  'https://cdn.jsdelivr.net/npm/html2canvas@1.4.1/dist/html2canvas.min.js':                     '/vendor/html2canvas/html2canvas.min.js',
  'https://cdn.jsdelivr.net/npm/jspdf@2.5.1/dist/jspdf.umd.min.js':                             '/vendor/jspdf/jspdf.umd.min.js',
  'https://cdn.jsdelivr.net/npm/jspdf-autotable@3.8.2/dist/jspdf.plugin.autotable.min.js':      '/vendor/jspdf/jspdf.plugin.autotable.min.js',
  'https://cdn.jsdelivr.net/npm/@fortawesome/fontawesome-free@6.5.0/css/all.min.css':           '/vendor/fontawesome/css/all.min.css',
};
const FONTS_CSS = '/vendor/fonts/fonts.css';

/* Hosts a page may still load from, and why each cannot be carried. */
const STILL_REMOTE = {
  'js.paystack.co':            'the card form is Paystack\'s and must come from Paystack',
  'www.googletagmanager.com':  'analytics, loaded async — the page does not wait for it',
};

/* Every address in a tag that makes the browser fetch something. */
function fetched(html) {
  const out = [];
  const re = /<(script|link)\b[^>]*?\b(?:src|href)\s*=\s*"(https?:\/\/[^"]+)"[^>]*>/gi;
  for (const m of html.matchAll(re)) {
    const tag = m[0], url = m[2];
    /* <link rel="canonical"> and the Open Graph tags name an address without
       fetching it; preconnect only opens a connection, and is removed below. */
    if (/^<link/i.test(tag) && !/rel\s*=\s*"(?:stylesheet|preload|modulepreload)"/i.test(tag)) continue;
    out.push({ tag, url });
  }
  return out;
}

function localise(html, file = 'a page') {
  let out = html;

  for (const [remote, local] of Object.entries(LOCAL)) out = out.split(remote).join(local);

  /* Google Fonts: whichever families and weights the page asked for, the
     app's own stylesheet has them. The preconnect hints go too — there is
     nothing left to connect to. */
  out = out.replace(/<link\b[^>]*\bhref="https:\/\/fonts\.googleapis\.com\/css2\?[^"]*"[^>]*>/g,
                    `<link rel="stylesheet" href="${FONTS_CSS}" />`);
  out = out.replace(/[ \t]*<link\b[^>]*\brel="preconnect"[^>]*\bhref="https:\/\/fonts\.(?:googleapis|gstatic)\.com"[^>]*>\n?/g, '');
  /* The same page can ask twice; one stylesheet is enough. */
  let seen = false;
  out = out.replace(new RegExp(`[ \\t]*<link rel="stylesheet" href="${FONTS_CSS.replace(/[/.]/g, '\\$&')}" />\\n?`, 'g'),
                    m => (seen ? '' : (seen = true, m)));

  const unknown = fetched(out).filter(f => !Object.keys(STILL_REMOTE).includes(new URL(f.url).host));
  if (unknown.length) {
    const e = new Error(
      `${file} loads ${unknown.length} thing(s) from another server that the app does not carry:\n`
      + unknown.map(u => '    ' + u.url).join('\n')
      + '\n  Copy the file into mobile/src/vendor/ and add it to LOCAL in mobile/scripts/vendored.js'
      + '\n  (and to VENDORED.json), or add its host to STILL_REMOTE there with the reason.');
    e.unknown = unknown.map(u => u.url);
    throw e;
  }
  return out;
}

module.exports = { LOCAL, FONTS_CSS, STILL_REMOTE, fetched, localise };
