# Release 5.4 (build 96) — Android and iOS

Build 95 was cut on 16 November. Forty-four commits have changed the app's
bundle since, and none of it has reached a phone: the app runs the files it was
built with, not the files on the server. A client on the web and a client in
the app are, today, using two different products.

`mobile/version.json` is `5.4` / `androidVersionCode 96` / `iosBuildNumber 96`,
`ios-config/Info.plist` is propagated to match, and `www/` is rebuilt and points
at `https://svcapital-production.up.railway.app/api/`.

**Why 5.4 and 96, whatever the stores currently hold.** Only Play and App Store
Connect know what has been uploaded, so this was chosen to be right either way.
Play needs a version code above every one it has seen: 96 is above 95 whether
or not 95 went up. App Store Connect closes a version train once a build on it
is approved: 5.4 is a new train, so it cannot collide with 5.3 whether or not
5.3 was approved.

---

## What is in it

| | |
|---|---|
| **Links that opened nothing** | The app carries five pages; the rest of the site lives on the web. Links to those pages were written the way a web page writes them, and inside the app they pointed at files that are not there — so sign-up's "I agree to the **terms**", the POPIA link, the group **constitution** and **investment policy** templates, and the notice fund's "How this fund works" all did nothing when tapped. They now open on the site. Fixed once in the app's native layer, so the next link written for the web works too. |
| **Sign-up for clients outside South Africa** | One form for everybody: where you live and which document you hold are two separate questions, every country is listed, and it opens on South Africa. |
| **No more selfie at sign-up** | It was asked for and never checked against anything. |
| **A failed upload keeps your file** | A KYC document that failed to send had to be chosen again while the screen still showed it attached. The retry now sends the file that is there. |
| **Your money is your money** | The personal wallet, statement, chart and transaction list show the person's own money only, and money leaving is drawn as leaving. |
| **"Pending maturity", not R0,00** | An investment whose return has not been worked out yet no longer shows as worth nothing. |
| **Target return says target return** | The pool's target is shown under a label that calls it that. |
| **Statement sections** | The tick boxes that choose what goes on the statement now do something. |
| **Staying signed in** | One token refresh at a time and one sign-out, instead of several racing each other. |
| **Group workspace** | Investments gets its own tab and shows the whole product; approved decisions can be carried out, including sending an approved withdrawal to the bank; cash can be recorded at the meeting; a roster goes in and the year comes out as a document; a group can collect weekly; a group can be wound up; the chairperson can appoint a treasurer and a secretary, and can hand the chair over to a member who accepts it. The group screens have their own colours — green for the group and for what is settled, gold for what is waiting on somebody. |
| **A minor's account can be closed** | The balance goes back to whoever opened it. |
| **Invitations** | An invitation reaches the person it was sent to and nobody else. |
| **Staff sign-in** | An admin or director signing in through the app is told to set up two-factor in a browser first, instead of being left with an app that looks signed in and is not. |

### Play Console "What's new" (copy this)

```
• Links to our terms, privacy notice and group documents now open properly
• Sign-up now works for clients outside South Africa
• Sign-up no longer asks for a selfie
• A document that fails to upload can be retried without choosing it again
• Investments awaiting their return show "Pending maturity" instead of R0,00
• Group savings: appoint a treasurer and secretary, hand over the chair,
  record cash at a meeting, and carry out approved decisions
• Clearer personal wallet, statement and transaction history
• More reliable sign-in
```

### App Store "What's New in This Version" (copy this)

```
Links to our terms, privacy notice and group documents now open properly.
Sign-up now works for clients outside South Africa, and no longer asks for a
selfie. A document that fails to upload can be retried without choosing it
again. Investments awaiting their return show "Pending maturity". Group
savings clubs can appoint a treasurer and secretary, hand over the chair,
record cash at a meeting and carry out approved decisions. Sign-in is more
reliable.
```

---

## Releasing it — Android

The signing key is gitignored and must stay out of any chat or log, so this can
only be done on a machine that already has it.

```bash
git pull                     # the branch this release was committed on
cd mobile
npm install
npm run add:android          # first time on this machine only

# the keystore and its passwords — never committed, never pasted anywhere
cp android-config/uploadkeystore.jks android/app/uploadkeystore.jks
cp android-config/key.properties.template android/key.properties
#   then fill in storePassword / keyAlias / keyPassword by hand
#   and make sure google-services.json is at android/app/

npm run release:android      # sync, apply, check, ./gradlew bundleRelease
```

The bundle is left at `android/app/build/outputs/bundle/release/app-release.aab`.
Upload it to Play Console → Production. `release:android` stops with a hard
exit code if the project does not match `android-config`, so a bundle that
comes out the other end has been checked.

- Use alias **`upload`**, not `keystore` — the JKS holds both.
- Without `key.properties` the bundle comes out UNSIGNED and Play rejects it.
- Without `google-services.json` at `android/app/` push notifications are
  silently dead in the build.
- If Play says 96 is already used, raise `androidVersionCode` in
  `mobile/version.json`, run `npm run apply:android`, and rebuild. Leave
  `versionName` alone.

## Releasing it — iOS

Needs a Mac with Xcode 15 or later.

```bash
git pull
cd mobile
npm install
npm run add:ios              # first time on this machine only
npm run open:ios             # everything below, then opens Xcode
```

`open:ios` rebuilds `www/`, copies the app's `Info.plist` and privacy
manifest into the project, sets iOS 15.0 and version 5.4 / build 96, runs
`pod install`, checks the result, and opens Xcode. Needs CocoaPods
(`sudo gem install cocoapods` or `brew install cocoapods`).

**If the build fails with "deployment target … is set to 13.0"** — as the
first 5.4 build did, on Xcode 27 — the project on that Mac was set up by an
older copy of these scripts, which left the Podfile with two `post_install`
hooks. CocoaPods refuses that, so the pods were never rebuilt. `git pull`
and run `npm run open:ios` again: it repairs the Podfile and rebuilds the
pods. In Xcode, Product → Clean Build Folder once, then build.

In Xcode: confirm **General → Identity** reads Version `5.4`, Build `96` — the
Xcode project, not the plist, is what ships, and `apply:ios` cannot reach
build settings — then **Product → Archive → Distribute App → App Store
Connect**. Submit the build for review from App Store Connect.

---

## Links that open the app (Android)

From this build the app claims `platform.svcapital.co.za` for four paths:
`/portal`, `/get-app`, `/signup` and `/login`. A client who has the app and
taps one of those links — in an invitation, a notification email, an SMS —
gets the app instead of a browser tab.

- **It only works because the server now publishes
  `/.well-known/assetlinks.json`.** The route existed since November; the file
  was never copied into the server image, so production answered 404 and no
  earlier build's claim on this host could ever have been verified.
- **Password-reset and account-set-up emails are deliberately NOT claimed.**
  They open the browser, as they always have. The app's link handler can only
  switch to a view of the portal; handed a reset link it does nothing, and the
  person would be left on the sign-in screen with a token they cannot use.
- **The fingerprint in that file must be the Play signing key's.** If the app
  is signed by Play App Signing, take the SHA-256 from Play Console → Setup →
  App signing and compare it with `.well-known/assetlinks.json`. A mismatch
  fails silently: links simply keep opening the browser.
- **To confirm on a phone** after installing this build: tap a link to
  `https://platform.svcapital.co.za/portal/` in an email or message — it
  should open the app — then request a password reset and tap that link — it
  should open the browser.

---

## Driven on a phone-sized screen — 17 December

The bundle was signed into and tapped through at Pixel and iPhone sizes, with
a stand-in for the native layer and the API pointed at a local server. Every
screen was opened and the main controls tapped, recording script errors.

Found and fixed, all in this build:

- **A child's or business account would not open.** "Hub" and "Details" on My
  Accounts threw an error and did nothing. Once it opened, the business sheet
  had no background and its text sat over the page behind; it has one now.
- **Tapping an investment on the home screen did nothing.** It now opens the
  maturity screen, which is what "tap to choose" on the card means.
- **Analytics showed "Loading…" for ever and Export CSV did nothing** — on the
  web too, since 11 November.
- **The marketplace headed a pool's figure "benchmark"** and read the
  product's benchmark before the pool's own target. It now matches the web:
  the pool's target, under "target return".

The four differences from the web listed here on 17 December were closed on
21 December — see the next section.

`scripts/check-app-bundle-wiring.cjs` now holds the first list: every tap
handler in the app names a function the app has, and the shared code writes to
no element the app's page lacks.

---

## The remaining gaps, closed — 21 December

All in this build (96). Driven again at Pixel and iPhone sizes afterwards,
this time with the real libraries rather than stand-ins: no script error, and
no request to any server but the API, Paystack and analytics.

- **Nothing is fetched from a CDN at launch.** Chart.js, jsPDF and its tables,
  html2canvas, Font Awesome and the three typefaces are carried in the app
  (about 1.8 MB). The build rewrites each tag and refuses a CDN address it
  does not know.
- **The profile takes a full address** — search, street, suburb, postal code —
  saved to the same fields as the web.
- **An ID can be uploaded.** The dialog now asks which kind of ID, which the
  upload has always required; without it the app could not submit one.
  "Selfie" is no longer offered.
- **Six calls that went to the phone instead of the server now reach it:**
  viewing an agreement, the "already registered" ID check and the address
  search at sign-up, an invitation's details, and two funnels' analytics.
- **The app claims only what it does.** The Face ID and location purpose
  strings are gone from iOS, the two biometric permissions from Android, and
  sign-in no longer keeps a spare copy of the session (the app deletes the one
  an older build left). The iOS privacy manifest now declares the address, the
  identity documents, the ID number and analytics.
- **The 2FA setup code is drawn on the phone.** It was being drawn by an
  outside service, with the client's secret in the request — on the web as
  well. See `scripts/check-2fa-secret-stays-home.cjs`.

**Before submitting, two store forms must agree with the build**, and only a
person with the store accounts can fill them in:

- App Store Connect → App Privacy: add Physical Address, Photos or Videos,
  Other Data (ID number) under App Functionality, and Product Interaction
  under Analytics — all linked to the user, none used for tracking.
- Google Play Console → Data safety: the same four.

Held by `check-app-vendored`, `check-app-parity` and
`check-2fa-secret-stays-home`.

---

## What has been verified, and what has not

Done here, on the code as committed:

- `www/` rebuilds byte for byte from `portal/` plus `mobile/src/`.
- All four pages of the bundle — sign-in, sign-up, password reset and the
  portal — load in a browser with no script error, on local files only.
- The link fix works on a real tap: sign-up's terms link goes from `terms.html`
  to `https://platform.svcapital.co.za/terms.html`. `check-app-external-links`
  holds it, on Android's origin and on iOS's, and confirms every page it sends
  somebody to is deployed.
- `npx cap add android` generates cleanly against Capacitor 6, and
  `npm run apply:android` writes `versionCode 96`, `versionName "5.4"`.
- `npm run check:android` passes: minSdk 22, compileSdk 36, targetSdk 36,
  applicationId `co.za.svcapital.app`.
- `check:version` passes: 96 is above every earlier build number on both
  platforms.

Not done, and not possible from a cloud session:

- **Compiling.** The Android SDK comes from `dl.google.com`, which is not
  reachable from here. iOS needs macOS.
- **Signing and uploading.** The keystore and the Apple distribution
  certificate belong on your machine.
- **A run on a real phone.** Everything above was checked in a desktop
  browser. Whether a tapped link opens in the phone's browser or inside the
  app's own window is decided by the WebView and was not observed; either way
  it now reaches a page that exists, which before it did not. Tap sign-up's
  terms link and a group's constitution template once on each platform before
  submitting.
