#!/usr/bin/env node
/* What the web portal can do, the app can do — and the app claims nothing
 * it does not do.
 *
 * The app carries its own copy of the portal page and the portal script, so
 * a feature added to the web does not arrive in the app by itself, and
 * nothing said so. Found on 21 December 2026, closing the gaps before a
 * store release:
 *
 *  - A client using the app could not give a street address, suburb or
 *    postal code: the profile had city and province only, and the address
 *    search lived in the web's own portal.js.
 *  - An identity document could not be submitted from the app at all. The
 *    shared upload code refuses one without "which kind of ID", and the
 *    app's dialog had no such field. It still offered "Selfie", which the
 *    web had removed.
 *  - Six calls in code the app inherits addressed the server as "/api/…".
 *    On the web that is the server. Inside the app it is the phone: the
 *    request went nowhere and the error was swallowed. Viewing an
 *    agreement, the duplicate-ID check at sign-up, the address search at
 *    sign-up, an invitation's details, and two funnels' analytics.
 *  - When the address search was brought across, its suggestions were
 *    drawn but invisible: the app's stylesheet turns every direct child of
 *    a panel into a scroll box, which clipped the list entirely.
 *  - The iOS build told Apple the app uses Face ID "to securely
 *    authenticate you" and location "to comply with financial
 *    regulations". It does neither. Android declared two biometric
 *    permissions for the same absent feature, and sign-in wrote a second
 *    copy of the session token to the phone for it — read by nothing, and
 *    left behind on sign-out.
 *  - The iOS privacy manifest did not declare the address, the identity
 *    documents, the ID number or the analytics the app does collect.
 *
 * Run: node scripts/check-app-parity.cjs
 */
'use strict';

const fs   = require('fs');
const path = require('path');
const http = require('http');

const ROOT = path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

let pass = 0, fail = 0;
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}${detail ? `\n      ${detail}` : ''}`); }
};

function lift(src, name) {
  const at = src.search(new RegExp(`(?:async\\s+)?function\\s+${name}\\s*\\(`));
  if (at < 0) return null;
  let i = src.indexOf('{', src.indexOf(')', at)), depth = 0;
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}' && --depth === 0) return src.slice(at, i + 1);
  }
  return null;
}
const block = (html, id) => { const at = html.indexOf(`id="${id}"`); return at < 0 ? '' : html.slice(at, html.indexOf('</select>', at)); };

const WEB_PAGE = read('portal/index.html'),  APP_PAGE = read('mobile/src/index.html'), BUILT = read('mobile/www/index.html');
const WEB_JS   = read('portal/js/portal.js'), APP_JS   = read('mobile/src/js/portal.js');
const CORE     = read('js/portal-core.js');

(async () => {

console.log('the profile asks for the same address in both');
{
  const ids = html => { const at = html.indexOf('id="view-profile"'); const seg = html.slice(at, html.indexOf('id="view-', at + 20));
    return [...seg.matchAll(/<(?:input|select)[^>]*\bid="(prof[A-Za-z]+)"/g)].map(m => m[1]); };
  const web = ids(WEB_PAGE), app = ids(APP_PAGE);
  ok('the web profile has its address fields', ['profAddressSearch', 'profStreetAddress', 'profSuburb', 'profCity', 'profPostalCode', 'profProvince'].every(i => web.includes(i)), web.join(', '));
  ok('the app profile has every field the web has', web.every(i => app.includes(i)), 'missing in the app: ' + web.filter(i => !app.includes(i)).join(', '));
  ok('…in the same order', JSON.stringify(app.filter(i => web.includes(i))) === JSON.stringify(web));
  ok('the built bundle carries them', ['profAddressSearch', 'profAddressDrop', 'profStreetAddress', 'profSuburb', 'profPostalCode'].every(i => BUILT.includes(`id="${i}"`)));

  const keys = fn => [...(fn || '').matchAll(/^\s*([a-z_]+):\s/gm)].map(m => m[1]);
  const wf = keys(lift(WEB_JS, '_profileFields')), af = keys(lift(APP_JS, '_profileFields'));
  ok('a draft keeps the same fields in both', wf.length >= 9 && JSON.stringify(af) === JSON.stringify(wf), `web ${wf.join(',')} | app ${af.join(',')}`);

  const sent = fn => keys(((fn || '').match(/const updates = \{([\s\S]*?)\n  \};/) || [])[1] || '');
  const ws = sent(lift(WEB_JS, 'saveProfile')), as = sent(lift(APP_JS, 'saveProfile'));
  ok('Save sends the same fields in both', ws.includes('street_address') && ws.includes('postal_code') && JSON.stringify(as) === JSON.stringify(ws), `web ${ws.join(',')} | app ${as.join(',')}`);

  const applied = fn => [...(fn || '').matchAll(/set\('(prof[A-Za-z]+)'/g)].map(m => m[1]);
  ok('a draft is put back into the same fields', JSON.stringify(applied(lift(APP_JS, '_applyProfileDraft'))) === JSON.stringify(applied(lift(WEB_JS, '_applyProfileDraft'))));
  const bound = fn => ((fn || '').match(/\[('prof[^\]]+)\]\.forEach/) || [])[1];
  ok('typing in any of them saves the draft', !!bound(lift(APP_JS, 'bindProfileDraft')) && bound(lift(APP_JS, 'bindProfileDraft')) === bound(lift(WEB_JS, 'bindProfileDraft')));
  for (const id of ['profStreetAddress', 'profSuburb', 'profPostalCode']) {
    ok(`the app fills ${id} from what is on file`, new RegExp(`_set\\('${id}',\\s*inv\\.`).test(APP_JS));
  }
}

console.log('\nthe address search is one function, shared');
{
  const decl = /function\s+_initAddressSearch\s*\(/g;
  ok('it lives in the shared code', (CORE.match(decl) || []).length === 1);
  ok('the web portal no longer carries its own', (WEB_JS.match(decl) || []).length === 0);
  ok('the app does not carry a copy either', (APP_JS.match(decl) || []).length === 0);
  const call = /_initAddressSearch\('profAddressSearch', 'profAddressDrop', \{\s*street: 'profStreetAddress', suburb: 'profSuburb',\s*city: 'profCity', postal: 'profPostalCode', province: 'profProvince',\s*\}\)/;
  ok('the web calls it with its five fields', call.test(lift(WEB_JS, 'bindProfileDraft') || ''));
  ok('the app calls it with the same five', call.test(lift(APP_JS, 'bindProfileDraft') || ''));
  const fn = lift(CORE, '_initAddressSearch') || '';
  ok('it asks through the API base', /fetch\(\(window\.__SVC_API_BASE__ \|\| '\/api\/'\) \+ `address\/autocomplete\?q=\$\{encodeURIComponent\(q\)\}`/.test(fn));
  ok('a result is chosen by a finger as well as a mouse', /addEventListener\('click', _choose\)/.test(fn) && /addEventListener\('mousedown', _choose\)/.test(fn));
  ok('what the lookup returns is escaped before it is drawn', /\$\{esc\(line1\)\}/.test(fn) && /\$\{esc\(line2\)\}/.test(fn));
}

console.log('\nan identity document can be submitted from the app');
{
  const opts = html => [...html.matchAll(/<option value="([^"]*)"/g)].map(m => m[1]).filter(Boolean);
  const wt = opts(block(WEB_PAGE, 'kycDocType')), at = opts(block(APP_PAGE, 'kycDocType'));
  ok('both offer the same kinds of document', wt.length >= 5 && JSON.stringify(at) === JSON.stringify(wt), `web ${wt.join(',')} | app ${at.join(',')}`);
  ok('neither offers a selfie', !wt.includes('selfie') && !at.includes('selfie'));
  const ws = opts(block(WEB_PAGE, 'kycDocSubtype')), as = opts(block(APP_PAGE, 'kycDocSubtype'));
  ok('the app asks which kind of ID, with the web\'s three answers', JSON.stringify(ws) === JSON.stringify(['rsa_id', 'passport', 'asylum_permit']) && JSON.stringify(as) === JSON.stringify(ws), as.join(',') || 'the app has no such field');
  ok('choosing "ID" reveals the question', /id="kycDocType" onchange="_kycDocTypeChanged\(this\.value\)"/.test(APP_PAGE));
  ok('it starts hidden, as on the web', /id="kycDocSubtypeGroup" style="display:none"/.test(APP_PAGE));
  ok('the file is required', /id="kycFileInput"[^>]*\brequired\b/.test(APP_PAGE));
  const submit = lift(CORE, 'submitKycDocument') || '';
  ok('the shared code still refuses an ID with no kind given — which is why the field must exist',
     /docType === 'id_document' && !docSubtype/.test(submit) && /getElementById\('kycDocSubtype'\)/.test(submit));
  ok('the built bundle carries the field', /id="kycDocSubtype"/.test(BUILT) && !/value="selfie"/.test(block(BUILT, 'kycDocType')));
}

console.log('\nthe app calls the server, not the phone');
{
  /* A script the app loads, and the reason it may say "/api/…" outright. */
  const WEB_ONLY = { 'js/app-banner.js': 'the "get the app" banner, which is never shown — or asked about — inside the app' };
  const www = 'mobile/www';
  const offenders = [];
  let scanned = 0;
  const scan = (label, src) => {
    scanned++;
    src.split('\n').forEach((line, i) => {
      for (const m of line.matchAll(/(['"`])\/api\/[^'"`]*\1?/g)) {
        const before = line.slice(0, m.index);
        /* The one legitimate shape: the fallback for the web, behind the base. */
        if (/__SVC_API_BASE__\)?\s*(?:\|\||:)\s*$/.test(before) || /\?\s*window\.__SVC_API_BASE__\s*:\s*$/.test(before)) continue;
        offenders.push(`${label}:${i + 1}  ${line.trim().slice(0, 110)}`);
      }
    });
  };
  for (const p of ['index.html', 'login.html', 'signup.html', 'reset-password.html']) {
    const html = read(`${www}/${p}`);
    scan(`${p} (in the page)`, [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map(m => m[1]).join('\n'));
    for (const m of html.matchAll(/<script[^>]*\bsrc="([^"?]+)(?:\?[^"]*)?"/g)) {
      if (/^https?:/.test(m[1]) || /vendor\//.test(m[1])) continue;
      const rel = m[1].startsWith('/') ? m[1].slice(1) : path.posix.normalize(m[1]).replace(/^(\.\.\/)+/, '');
      if (WEB_ONLY['js/' + path.posix.basename(rel)] && rel.startsWith('js/')) continue;
      const file = `${www}/${rel}`;
      if (fs.existsSync(path.join(ROOT, file))) scan(rel, read(file));
      else offenders.push(`${p} loads ${m[1]}, which is not in the bundle`);
    }
  }
  ok('the app\'s scripts were read', scanned >= 12, `${scanned}`);
  ok('none addresses the server as a path on the page it is running in', offenders.length === 0, [...new Set(offenders)].slice(0, 8).join('\n      '));
  const banner = read('js/app-banner.js');
  ok('the one exception is the banner the app never shows', Object.keys(WEB_ONLY).length === 1 && /__SVC_NATIVE__/.test(banner) && /isNative/.test(banner));

  /* The six, by name, in the source they were fixed in. */
  const signup = read('signup.html');
  const B = String.raw`\(window\.__SVC_API_BASE__ \|\| '\/api\/'\) \+ `;
  ok('viewing an agreement', new RegExp(B + String.raw`\`agreements\/\$\{encodeURIComponent\(id\)\}\/document\``).test(CORE));
  ok('the invest funnel', new RegExp(B + `'analytics/invest-funnel'`).test(CORE));
  ok('sign-up: is this ID already registered', new RegExp(B + String.raw`\`auth\/check-id\?id_number=\$\{raw\}\``).test(signup));
  ok('sign-up: the address search', new RegExp(B + String.raw`\`address\/autocomplete\?q=`).test(signup));
  ok('sign-up: who invited you', new RegExp(B + `'invite-preview/'`).test(signup));
  ok('sign-up: where people give up', new RegExp(`ENDPOINT\\s*=\\s*` + B + `'analytics/signup-friction'`).test(signup));
  ok('the app is told where the server is on every page',
     ['index.html', 'login.html', 'signup.html', 'reset-password.html'].every(p => /window\.__SVC_API_BASE__ = 'https:\/\/[^']+\/api\/'/.test(read(`${www}/${p}`))));
}

console.log('\nthe app claims only what it does');
{
  const plist    = read('mobile/ios-config/App/App/Info.plist');
  const manifest = read('mobile/android-config/app/src/main/AndroidManifest.xml').replace(/<!--[\s\S]*?-->/g, '');
  const deps     = Object.keys({ ...JSON.parse(read('mobile/package.json')).dependencies, ...JSON.parse(read('mobile/package.json')).devDependencies });
  const appCode  = ['index.html', 'login.html', 'signup.html', 'reset-password.html'].map(p => read(`mobile/www/${p}`)).join('\n')
                 + fs.readdirSync(path.join(ROOT, 'mobile/www/js')).filter(f => f.endsWith('.js')).map(f => read(`mobile/www/js/${f}`)).join('\n');

  /* A purpose string or permission, and what would have to be true for the
     app to be entitled to it. */
  const biometric = deps.some(d => /biometric|face-?id|fingerprint|native-auth/i.test(d));
  const location  = deps.some(d => /geolocation|location/i.test(d)) || /navigator\.geolocation|getCurrentPosition/.test(appCode);
  const picksFile = /<input[^>]+type="file"/.test(appCode);
  const CLAIMS = {
    NSFaceIDUsageDescription:              biometric,
    NSLocationWhenInUseUsageDescription:   location,
    NSLocationAlwaysUsageDescription:      location,
    NSLocationAlwaysAndWhenInUseUsageDescription: location,
    NSCameraUsageDescription:              picksFile,
    NSPhotoLibraryUsageDescription:        picksFile,
    NSMicrophoneUsageDescription:          false,
    NSContactsUsageDescription:            false,
    NSUserTrackingUsageDescription:        false,
  };
  const declared = [...plist.replace(/<!--[\s\S]*?-->/g, '').matchAll(/<key>(NS\w+UsageDescription)<\/key>/g)].map(m => m[1]);
  ok('the iOS purpose strings were read', declared.length >= 2, declared.join(', '));
  const unknown = declared.filter(k => !(k in CLAIMS));
  ok('each is one this check knows how to test', unknown.length === 0, unknown.join(', ') + ' — add it to CLAIMS with what entitles the app to it');
  const untrue = declared.filter(k => CLAIMS[k] === false);
  ok('each is for something the app does', untrue.length === 0, untrue.join(', ') + ' — the app has no such feature');
  ok('the app does not claim Face ID', !declared.includes('NSFaceIDUsageDescription') || biometric);
  ok('the app does not claim location', !declared.some(k => /Location/.test(k)) || location);
  ok('it still explains the camera and photo library, which the document upload uses', picksFile && declared.includes('NSCameraUsageDescription') && declared.includes('NSPhotoLibraryUsageDescription'));

  const perms = [...manifest.matchAll(/<uses-permission android:name="([^"]+)"/g)].map(m => m[1].split('.').pop());
  ok('the Android permissions were read', perms.includes('INTERNET') && perms.length >= 5, perms.join(', '));
  ok('Android declares no biometric permission', biometric || !perms.some(p => /BIOMETRIC|FINGERPRINT/.test(p)), perms.filter(p => /BIOMETRIC|FINGERPRINT/.test(p)).join(', '));
  ok('Android declares no location permission', location || !perms.some(p => /LOCATION/.test(p)));
  ok('…nor contacts, microphone, SMS or the phone', !perms.some(p => /CONTACTS|RECORD_AUDIO|SMS|READ_PHONE|CALL_LOG/.test(p)));

  /* The spare copy of the session. */
  const everywhere = ['login.html', 'signup.html', 'mobile/src/login.html', 'mobile/src/index.html', 'mobile/src/reset-password.html', 'js/api.js', 'js/portal-core.js',
                      'mobile/src/js/portal.js', 'mobile/src/js/native.js', 'portal/js/portal.js', 'mobile/www/login.html', 'mobile/www/js/api.js'].map(f => [f, read(f)]);
  const writers = everywhere.filter(([, s]) => /setItem\(\s*['"]svc_bio_token['"]/.test(s)).map(([f]) => f);
  ok('nothing stores a second copy of the session', writers.length === 0, writers.join(', '));
  ok('nothing reads one', !everywhere.some(([, s]) => /getItem\(\s*['"]svc_bio_token['"]/.test(s)));
  ok('the app deletes the copy an older build left, at launch', /localStorage\.removeItem\('svc_bio_token'\)/.test(read('mobile/src/js/native.js'))
     && read('mobile/src/js/native.js').indexOf("removeItem('svc_bio_token')") < read('mobile/src/js/native.js').indexOf('if (!window.Capacitor) return;'),
     'it must run before the Capacitor guard, or a build without a plugin skips it');
  ok('signing out deletes it too', /clear\(\) \{[\s\S]{0,400}removeItem\('svc_bio_token'\)/.test(read('js/api.js')));

  /* What the app tells Apple it collects. */
  const privacy = read('mobile/ios-config/App/App/PrivacyInfo.xcprivacy');
  const types = [...privacy.matchAll(/<string>NSPrivacyCollectedDataType([A-Z]\w+)<\/string>\s*<key>NSPrivacyCollectedDataTypeLinked<\/key>\s*<(true|false)\/>\s*<key>NSPrivacyCollectedDataTypeTracking<\/key>\s*<(true|false)\/>\s*<key>NSPrivacyCollectedDataTypePurposes<\/key>\s*<array>\s*<string>NSPrivacyCollectedDataTypePurpose(\w+)<\/string>/g)]
    .map(m => ({ type: m[1], linked: m[2] === 'true', tracking: m[3] === 'true', purpose: m[4] }));
  const t = n => types.find(x => x.type === n);
  ok('the privacy manifest was read', types.length >= 8, types.map(x => x.type).join(', '));
  ok('it says the app does not track', /<key>NSPrivacyTracking<\/key>\s*<false\/>/.test(privacy) && types.every(x => !x.tracking));
  const collects = {
    PhysicalAddress:    /id="profStreetAddress"/.test(appCode),
    PhotosorVideos:     picksFile,
    OtherDataTypes:     /idNumber/.test(appCode),
    ProductInteraction: /googletagmanager\.com\/gtag/.test(appCode) || /analytics\/invest-funnel/.test(appCode),
    Name: true, EmailAddress: true, PhoneNumber: true, FinancialInfo: true, UserID: true, DeviceID: /push-token/.test(appCode),
  };
  for (const [type, does] of Object.entries(collects)) {
    if (does) ok(`collected and declared: ${type}`, !!t(type), `the app collects it and the manifest does not say so`);
  }
  ok('analytics is declared as analytics, linked to the account', !!t('ProductInteraction') && t('ProductInteraction').purpose === 'Analytics' && t('ProductInteraction').linked,
     'js/analytics.js attaches the account id');
  const extra = types.filter(x => !(x.type in collects) || !collects[x.type]).map(x => x.type);
  ok('nothing is declared that the app does not collect', extra.length === 0, extra.join(', '));
}

console.log('\non a phone-sized screen, with a finger');
{
  const CHROME = require('./lib/chromium.cjs').findChromium();
  let pw = null;
  try { pw = require('playwright'); } catch (_) {}
  if (!CHROME || !pw) {
    console.log('\n  SKIP  no headless Chromium — the address search was not driven');
    ok('a browser was available to drive the address search in', false, 'the list being visible, and a tap choosing from it, are only proved in a browser');
  } else {
    const css = f => read(`mobile/www/css/${f}`);
    const sheets = ['portal.css', 'portal-premium.css', 'mobile-overrides.css', 'mobile-app.css'].filter(f => fs.existsSync(path.join(ROOT, 'mobile/www/css', f)));
    const at = APP_PAGE.indexOf('<div class="form-group addr-search"');
    const end = APP_PAGE.indexOf('<div class="form-group">\n                  <label class="form-label">Risk Profile');
    const fields = at > 0 && end > at ? APP_PAGE.slice(at, end) : '';
    ok('the app\'s address fields were lifted from its page', fields.includes('profAddressDrop') && fields.includes('profPostalCode'));
    const pageFor = groupClass => `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
      ${sheets.map(f => `<style>${css(f).replace(/<\/style/g, '')}</style>`).join('\n')}</head>
      <body><div class="view active" id="view-profile" style="display:block"><div class="panel mb-16"><div class="panel__body">
      ${fields.replace('class="form-group addr-search"', `class="${groupClass}"`)}</div></div></div></div>
      <script>window.__SVC_API_BASE__ = 'https://api.example.test/api/'; var _profileHydrating = false; var saved = 0;
      function _persistProfileDraft() { saved++; }
      ${lift(CORE, '_initAddressSearch')}
      _initAddressSearch('profAddressSearch', 'profAddressDrop', { street: 'profStreetAddress', suburb: 'profSuburb', city: 'profCity', postal: 'profPostalCode', province: 'profProvince' });
      </script></body></html>`;
    const server = http.createServer((req, res) => { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(pageFor(req.url.includes('unfixed') ? 'form-group' : 'form-group addr-search')); });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}`;
    const browser = await pw.chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
    try {
      const drive = async (urlPath) => {
        const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
        const asked = [], elsewhere = [];
        await ctx.route('**/*', route => {
          const u = route.request().url();
          if (u.startsWith(base)) return route.continue();
          if (u.startsWith('https://api.example.test/api/address/autocomplete')) { asked.push(u);
            return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' },
              body: JSON.stringify({ results: [
                { housenumber: '10', street: 'Main Road', suburb: 'Sandton', city: 'Johannesburg', postcode: '2196', state: 'Gauteng' },
                { housenumber: '12', street: '<img src=x onerror=window.pwned=1>', suburb: 'Rosebank', city: 'Johannesburg', postcode: '2196', state: 'Gauteng' } ] }) }); }
          if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' } });
          elsewhere.push(u); return route.abort();
        });
        const page = await ctx.newPage();
        await page.goto(base + urlPath);
        await page.locator('#profAddressSearch').pressSequentially('10 Main', { delay: 15 });
        await page.locator('#profAddressDrop [data-idx]').first().waitFor({ state: 'attached', timeout: 5000 }).catch(() => {});
        await page.waitForTimeout(150);
        const seen = await page.evaluate(() => {
          const d = document.getElementById('profAddressDrop'); const row = d.querySelector('[data-idx]');
          if (!row) return { rows: 0 };
          const r = row.getBoundingClientRect(); const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          return { rows: d.querySelectorAll('[data-idx]').length, onTop: !!top && d.contains(top), x: r.left + r.width / 2, y: r.top + r.height / 2,
                   wide: document.documentElement.scrollWidth > innerWidth + 2, pwned: !!window.pwned, text: d.innerText };
        });
        return { ctx, page, asked, elsewhere, seen };
      };

      const fixed = await drive('/');
      ok('typing asks the server — through the API base, not the page', fixed.asked.length >= 1 && /^https:\/\/api\.example\.test\/api\/address\/autocomplete\?q=10%20Main$/.test(fixed.asked[fixed.asked.length - 1]), fixed.asked.join(', ') || fixed.elsewhere.join(', '));
      ok('…and nowhere else', fixed.elsewhere.length === 0, fixed.elsewhere.join(', '));
      ok('the suggestions are listed', fixed.seen.rows === 2, JSON.stringify(fixed.seen));
      ok('…and can be SEEN: nothing is drawn over them', fixed.seen.onTop === true, 'the list is in the page and hidden behind or clipped by something');
      ok('…without making the page scroll sideways', fixed.seen.wide === false);
      ok('an address that contains markup is shown as text', fixed.seen.pwned === false && /<img src=x/.test(fixed.seen.text || ''));
      await fixed.page.touchscreen.tap(fixed.seen.x, fixed.seen.y);
      await fixed.page.waitForTimeout(250);
      const after = await fixed.page.evaluate(() => ({ v: Object.fromEntries(['profStreetAddress', 'profSuburb', 'profCity', 'profPostalCode', 'profProvince', 'profAddressSearch'].map(i => [i, document.getElementById(i).value])),
        open: getComputedStyle(document.getElementById('profAddressDrop')).display, saved }));
      ok('a tap on one fills the street, suburb, city, postal code and province',
         after.v.profStreetAddress === '10 Main Road' && after.v.profSuburb === 'Sandton' && after.v.profCity === 'Johannesburg' && after.v.profPostalCode === '2196' && after.v.profProvince === 'Gauteng', JSON.stringify(after.v));
      ok('…clears the search box and closes the list', after.v.profAddressSearch === '' && after.open === 'none');
      ok('…and saves the draft once, not once per event the tap produced', after.saved === 1, `${after.saved} times`);
      /* One touch can arrive as mousedown AND click, on the same row. Which
         of them a given WebView delivers, and to what, differs; sent both
         here, by hand, the form must still be filled — and saved — once. */
      await fixed.page.locator('#profAddressSearch').pressSequentially('12 Main', { delay: 15 });
      await fixed.page.locator('#profAddressDrop [data-idx="1"]').waitFor({ state: 'visible', timeout: 5000 }).catch(() => {});
      const twice = await fixed.page.evaluate(() => {
        const row = document.querySelector('#profAddressDrop [data-idx="0"]'); const was = saved;
        row.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
        row.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
        return saved - was;
      }).catch(e => e.message);
      ok('both events from one touch still fill and save once', twice === 1, String(twice));
      await fixed.ctx.close();

      /* The same page without the one rule that lets the list out — to show
         this would have caught it. */
      const unfixed = await drive('/unfixed');
      ok('without that rule the list is hidden, so this check sees the defect it is for', unfixed.seen.rows === 2 && unfixed.seen.onTop === false, JSON.stringify(unfixed.seen));
      await unfixed.ctx.close();
    } finally {
      await browser.close();
      server.close();
    }
    ok('the rule is in the app\'s stylesheet', /\.panel__body > \.form-group\.addr-search \{ overflow: visible !important; \}/.test(read('mobile/src/css/mobile-app.css')));
    ok('…and the page asks for the sheet under a new number, so a phone fetches it',
       !/mobile-app\.css\?v=27"/.test(APP_PAGE) && /mobile-app\.css\?v=\d+"/.test(APP_PAGE));
  }
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
