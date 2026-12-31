# SVCapital — Claude Code Instructions

## Branch Strategy
Develop on `staging`. Commit and push all changes to `staging`. Merge `staging` → `main` only when ready to deploy to production.

Three branches, one Railway environment each, in the SV Capital project:

| Branch                | Railway environment   | Deploys to                                     |
| --------------------- | --------------------- | ---------------------------------------------- |
| `main`                | production            | platform.svcapital.co.za — real clients, real money |
| `staging`             | staging               | svcapital-staging.up.railway.app                |
| `future-developments` | Future Developments   | svcapital-future-developments.up.railway.app    |

Each environment has its own Postgres, so nothing on a branch can reach
another's data. `future-developments` is for work that is not ready to sit in
the staging queue; it branched from `staging` and is merged back into
`staging`, never straight into `main`.

Push to the branch the work belongs on. Do not push to a branch the user did
not name.

## Pull Requests
Do not create pull requests. Push commits directly to `staging` during development.

## Announcing a New Feature
Every feature added to the admin console or the live client portal gets a row
in `feature_announcements`, so staff are told it exists and where to find it.

Add it as a step in `server/db/setup.js` alongside the others, with
`ON CONFLICT (id) DO NOTHING` so a redeploy never overwrites wording somebody
has edited or switched off. Each notice carries:

| Field | What goes in it |
| --- | --- |
| `title` | The feature, in a line. |
| `body` | What it does, and what it replaced if that is why it matters. |
| `where_to_find` | **The path to it.** "Clients → open a client → Overview tab." This is the field release notes leave out and the only one somebody can act on — a notice without it is not worth publishing. |
| `area` | `admin`, `portal`, or `both` — where the feature lives. |
| `audience` | `staff` (default), `clients`, or `everyone`. |

Staff see undismissed notices at the top of the admin dashboard and dismiss
them one at a time; the dismissal is per person and per notice, held server
side, so reading it on one machine settles it on all of them.

Fixes to existing behaviour do not need one. A change to where something is,
what it is called, or what it now does, does.

## Attempted-Hack Alerts
`server/services/attackAlerts.js` counts refused requests that look like an
attempt and `server/jobs/attackAlertCron.js` emails
`directors@svcapital.co.za` when one source has done enough (10 points; the
weights are in `KINDS`). It reads responses after they have gone and blocks
nothing.

**Two speeds, set per kind by `now` in `KINDS`.** What cannot wait is emailed
within about two minutes, at most every 15 while it continues: everything
aimed at the platform (`serious`), and a refused **staff** sign-in. Everything
else — scans, attack strings, refused client sign-ins, a client refused
unusually often — is held for ONE summary a day at 07:00 South African time,
headed "daily summary:". A day with nothing due sends nothing. In its first six
days the hourly version sent sixteen emails, all about scans; that is why. A
new kind needs `now` decided, and the default for anything every public site
receives is `false`.

**Only production emails.** Staging and Future Developments count the attempts
and write the alert to `attack_alerts` marked undelivered, so the feature can
be watched working there; they send nothing. The test is
`RAILWAY_ENVIRONMENT_NAME`: any name other than `production` is silent, and
no name at all emails, so a missing variable cannot silence production.

It already sees, without being told: a **client** session answered 403 on
`/api/` (staff are never counted), sign-in answered 429, attack strings in an
address, and 404s for secret files or the server's source. A new route needs
to say something only in two cases:

| When | Do |
| --- | --- |
| The route refuses something only an attacker sends, and the status alone does not say so (a forged signature answered 400). | `attackAlerts.flag(res, kind)` before responding, or `attackAlerts.note({...})` if the response has already gone. |
| A route under `/api/tables/` refuses a client something they meet in ordinary use (FICA not finished). | `attackAlerts.ordinary(res)` — otherwise it is counted as a forbidden write and emails the directors about an innocent client. |

A staff-only guard that is not `requireRole` or one of the `staffOnly`
guards should set `res.locals.staffOnly = true` on refusal, so a client
turned away by it counts as reaching for staff functions.

`check-attack-alerts.cjs` replays the attack of 13 December and the scan of
15 December against it.

## Rebuilding the mobile bundle
Rebuild with `node mobile/scripts/build.js` after any change that reaches the
app — anything in `mobile/src/`, and anything in `portal/` or the shared
`js|css|assets/` that the app inherits.

**There is no cache version to bump any more.** The app carried a caching
service worker with a `svc-portal-vN` version, and this file used to say to
bump it on every change. It never ran: `mobile/src/js/native.js` unregisters
every service worker and deletes every cache at launch, deliberately — a
cache-first worker over assets that are already local serves stale JS and
races network against cache, so content flashes and disappears. The bundle
now carries the push-only worker from `portal/sw.js`, which has no version.
`check-mobile-config` holds that: it asserts the app registers no worker and
that `native.js` still clears any it finds.

`mobile/www` is a BUILD OUTPUT, generated from `portal/` plus the overrides in
`mobile/src/`. A file edited in `www` is wiped by the next build.
`check-mobile-build-reproducible` catches it: it rebuilds and compares byte for
byte, and names any file edited in `www` instead of `src`.

**A file in `mobile/src/` SHADOWS the shared one, so a fix made on the web
never reaches the app.** That is what an override is for, and it is also how
`signup.html` and `staff-auth.js` quietly fell months behind. Before adding
one, check whether the difference is something `build.js` already injects —
it adds the Capacitor native config to every HTML file it copies. Delete a
file from `mobile/src/` to hand it back to the shared layer.

**The app loads nothing it could carry.** Charts, PDF, screenshots, icons and
fonts are copies in `mobile/src/vendor/` (what each is, and its hash, in
`VENDORED.json`); `mobile/scripts/vendored.js` points each CDN tag at its copy
as the bundle is built, so the pages themselves still name the CDN and the web
is untouched. **The build fails on a CDN address it does not know.** To add a
library: install it from npm, copy the file in, add it to `LOCAL` and to
`VENDORED.json`. The only hosts a page may still load from are in
`STILL_REMOTE`, each with its reason (Paystack's card form; analytics).

**Inside the app, `/api/…` is an address on the phone.** Shared code that
calls the server must go through `API._fetch`, or build the address as
`(window.__SVC_API_BASE__ || '/api/') + 'path'`. A page-relative call works on
the web, fails silently in the app, and looks fine in review.
`check-app-parity` reads every script the app loads for one.

**The app declares only what it does.** A purpose string in
`ios-config/…/Info.plist`, a permission in the Android manifest, and a data
type in `PrivacyInfo.xcprivacy` are each a claim a store reviewer tests and a
client reads. Add one in the change that adds the feature, never ahead of it;
`check-app-parity` has the table of what entitles the app to each.

## The Xcode project
`mobile/ios/` is generated by Capacitor and gitignored, so everything of ours
in it is put there by `npm run apply:ios` (which `open:ios` and `run:ios`
call): the app's `Info.plist` and privacy manifest, iOS 15.0, the version,
and then `pod install`.

**The Podfile is edited only through `mobile/scripts/ios-podfile.js`, and
never by appending a hook.** Capacitor's Podfile already has a `post_install`;
CocoaPods refuses a second, `pod install` then fails, and the Pods project
stays as first generated. That is how the first 5.4 build failed on Xcode 27
with every pod at 13.0 while the script reported "Podfile → iOS 15.0".

**Check what was built, not what was asked for.** A Podfile is a request; the
Pods project is the answer. `apply:ios` and `check:ios` both read the Pods
project. `check-apply-ios.cjs` holds the Podfile edit, with no Mac needed.

**The simulator is not the test for whether the app opens.** Build 96 opened
in the simulator and was stopped at launch on every phone: an app built with
Xcode 27 must adopt the UIScene life cycle, the simulator does not enforce
it, and Capacitor 6's template has no scene delegate. Both halves are ours
and `apply:ios` writes them — the scene manifest in `Info.plist`, and the
`SceneDelegate` class from `ios-config/App/App/SceneDelegate.swift`, appended
to `AppDelegate.swift` because that file is already compiled (a new file is
not built until the project lists it). `check:ios` fails without either. A
build is opened on a real phone, from TestFlight, before it is submitted.

**`Info.plist` replaces Capacitor's, so it must carry what Capacitor's does.**
And no `WKAppBoundDomains`: with that key and a web view not limited to the
listed domains, WebKit refuses the script injection every plugin depends on.
`check-ios-scene.cjs` holds all of this. Moving to Capacitor 8.5 or later
brings a scene delegate of its own; `apply:ios` then withdraws ours.

## Sign-Ups and Suspension
A sign-up is not a client until its email address is confirmed. On 30 December
2026 three accounts were opened under addresses at example.com and used for
four hours to try every staff route; this is what followed.

**An address that cannot receive mail is refused on the form**
(`services/emailReach.js`): reserved domains, throwaway inboxes, domains with
no mail server. A lookup that fails refuses nobody — DNS being down must not
close sign-up. `forChecks` is the only way to stub it and nothing the server
runs may call it.

**Until the link is opened the account can finish signing up and nothing
else.** `users.signup_gated` is true only on accounts the public form makes;
with `email_confirm_pending` it means "waiting". The session it holds may make
the five requests in `signupGate.ALLOWED` — a new thing the sign-up page needs
to do with that session must be added there, or it ends the session. Everything
else is answered **401**, never 403: a 403 to a client session is counted by
the attack alerts, and a new client who opens the portal early is not attacking
anybody. Sign-in is refused (after the password, so it tells a stranger
nothing) and sends the link again.

**The client record is `'unconfirmed'`, then `'active'`.** Staff lists leave
unconfirmed records out, with their documents and tickets, and so do mailings
and referral counts. The welcome email, the referrer's points and the staff
notice of documents follow the confirmation (`signupGate.completed`), not the
form. Completing a password reset confirms the address too.

**Never confirmed, it is removed after 72 hours** (`services/signupPurge.js`,
03:20 SAST) — unless money ever moved or staff suspended it. Accounts made
before this, and accounts staff create, are not gated and are never removed.

**One connection holds three sign-ups still waiting**, counted over a day, on
top of the 10-an-hour limit. Not "three a day": a family, an office or a
mobile carrier shares one address.

**Suspending a client is `services/clientSuspension.js` and nothing else.** It
changes the record, switches off the login and ends every session in one
transaction; reinstating puts back exactly what it changed. Setting
`investors.status` to or from `'suspended'` through the table API is refused
(`use_suspend`), because a status typed by hand leaves the login on. It does
not touch the wallet. Admin and director only, with a reason.

`check-signup-hardening.cjs` holds all of it.

## Two-Factor Secrets
The QR code shown when a client sets up 2FA encodes the secret itself. It is
drawn on the device by `js/vendor/qrcode.js`, a file this site serves, and by
nothing else: if it cannot be drawn the client types the key in. Never draw it
with an outside service — the secret would be in the address of the request.
That is exactly what the portal did until 21 December 2026 (see
`check-2fa-secret-stays-home.cjs`), and the security policy no longer admits
any image host that could do it.

**Clients holding a key from before that are asked to replace it.**
`users.totp_set_at` is written whenever a key is put in place and was written
by nothing before the fix, so two-factor ON with no date means a key that was
sent out: `/auth/2fa/status` answers `resetDue`, and the portal asks. **Never
backfill that column** — a date on an old key says it is safe. Replacing goes
through `/auth/2fa/replace/begin` and `/complete`, which keep two-factor on
throughout; do not send a client through off-and-on instead. It asks and does
not lock: whether to insist is the directors' decision.

**The setup address (`uri`) goes only to a caller that sends `localQr: true`.**
App builds up to 95 carry the old script and hand any `uri` they are given to
the outside service; without one they send the word "undefined" and the client
types the key in. A new caller of `/2fa/setup` that draws a QR code must draw
it locally and say so. `check-2fa-replace.cjs` holds all of this.

**Those clients are also written to, once, by the server as it starts**
(`services/totpReplaceNotice.js`). Only production sends, and here a missing
environment name does NOT count as production — the opposite of the attack
alerts, because a letter to clients is the thing that must never go by
accident. Each client is claimed in `users.totp_replace_emailed_at` before
their letter goes, and it refuses to write to more than 40 at once. The letter
carries no link and says so; keep it that way — a message asking a client to
sign in and change a security setting is the shape of a phishing email, and
the absence of a link is how a client tells ours. `check-2fa-replace-letter`.

**A dialog the portal opens by itself must not land on another.** Use
`_svcDialogOpen()` before opening one on a timer.

## Web Portal Versioning
Bump `portal/index.html` query string (`js/portal.js?v=N`) with every web portal JS change.

## Admin Console Versioning
Bump `admin/index.html` query string (`js/admin.js?v=N`) with every admin JS change. Check the current version number in `admin/index.html` before bumping.

## Running the Checks
`npm run check` — the suite, each check in its own database cloned from a
template. `npm run check:shuffle` runs them in a random order; isolation means
that should be boring, and a failure there means a check has grown a
dependency on what ran before it. Needs `DATABASE_URL` pointed at a scratch
Postgres — the runner creates and drops databases and refuses anything that
does not look like scratch.

## Purple / Brand Colour
The single canonical purple across the entire platform is `#eda5ff`. No other purple values are permitted.

**The group screens are a deliberate exception and carry no purple at all.**
Asked for in a review of the staging stokvel pages: a group's banner should
read as its own thing, what is approved should read as settled, and what is
waiting on somebody should read as waiting. The personal portal is unchanged
and still purple — if the two look different on your screen, that is why, and
it is not a bug to fix.

Their palette is four named constants at the top of the Stokvels section in
`js/portal-core.js`, and nothing in those screens writes a colour literal:

| Constant | Value | What it is for |
| --- | --- | --- |
| `SV_GREEN` | `#078e07` | The group's own colour: its banner, and anything settled — approved, confirmed, done, verified. |
| `SV_GOLD` | `#ff9b0c` | A thing waiting on a person: a vote they owe, a payment due, the step in progress, the primary button. |
| `SV_INK` | `#303030` | Text. |
| `SV_GREY` | `#656565` | Borders, dividers, and an icon that is punctuation rather than a signal. |
| `SV_WASH` | `rgba(0,0,0,0.035)` | The faint wash behind a highlighted box, so its border does the speaking. |

A border that was purple becomes `SV_GREY`, not `SV_GREEN`: it was carrying
the brand, not saying anything, and a green box round everything makes the
green that DOES mean something worthless.

`check-group-colour.cjs` holds both halves — no purple inside the group
functions, and no raw hex where a constant belongs.

## Platform Fee
Platform fee is 1% of the investment amount, charged **on top of it**. The amount a client enters is what reaches the pool; the wallet pays that amount plus the fee. Enter R500 into a pool with a R500 minimum and R500 reaches the pool, R5,00 is the fee, and R505,00 leaves the wallet.

The pool minimum is a rule about the **pool**, so it is tested against the pool amount, never against the wallet spend. Fee transactions must always display as **negative** in all transaction lists and statements.

## Sub-Account Invest Gate
`openSaInvest()` must check `wallet_balance >= min_investment + fee` before navigating to the marketplace. Uses the cheapest open pool as the threshold. A balance equal to the minimum is short by the fee.
