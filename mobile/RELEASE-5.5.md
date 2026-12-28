# Release 5.5 (build 97) — iOS first, Android when convenient

**5.4 build 96 does not open on an iPhone.** Tap the icon: a black screen,
and the app is gone again in a third of a second. It opens in the simulator.

This release is that fix and one other iOS setting. Everything else in it is
what 5.4 already carried — see `RELEASE-5.4.md`.

## What was wrong

Build 96 was the first built with Xcode 27. An app built against the iOS 27
SDK must adopt the **UIScene life cycle** — a scene manifest in `Info.plist`
and a scene delegate class — or the system stops it as it launches (Apple
technote TN3187). **The simulator does not enforce this**, so the build ran
there and nothing on the Mac said otherwise.

Capacitor's project template has included a scene delegate since 8.5. This
app is on Capacitor 6, whose template has none, and `mobile/ios/` is
generated from that template.

## What changed

- **`Info.plist` carries the scene manifest**, and `npm run apply:ios` writes
  a `SceneDelegate` into the project's `AppDelegate.swift` (from
  `ios-config/App/App/SceneDelegate.swift`). `check:ios` now fails if either
  half is missing from the project, because the simulator will not.
- **`WKAppBoundDomains` is removed from `Info.plist`.** With that key
  present and the web view not limited to the listed domains — which is how
  this app is configured — WebKit refuses the script injection every
  Capacitor plugin depends on. Nothing in the app needs the key.
- **Version 5.5, build 97.** A new version rather than 5.4 build 97, so the
  upload is accepted whether or not build 96 was approved for sale.

## Releasing it — iOS

```bash
git pull
cd mobile
npm install
npm run open:ios
```

`open:ios` prints `ios: SceneDelegate written into AppDelegate.swift` the
first time, and ends with `[check:ios] OK`. If it prints a `MISMATCH`
instead, stop and send it.

In Xcode: **Product → Clean Build Folder**, confirm **General → Identity**
reads Version `5.5`, Build `97`, then **Product → Archive → Distribute App →
App Store Connect**.

**The Swift in this fix has not been compiled** — there is no Swift compiler
where it was written. If Xcode reports an error in `AppDelegate.swift`, send
the error text; do not edit that file, `apply:ios` rewrites the block.

## Before submitting for review: open it on a phone

The simulator is not a test for this fault and never was. When the build
appears in **TestFlight**, install it on a real phone and open it. It should
reach the sign-in screen. Then, in the same sitting:

- sign in, and open a document upload far enough to see the camera or photo
  picker offered;
- put the app in the background and bring it back;
- tap a link to `https://platform.svcapital.co.za/portal/` in a message.

Only then submit it.

## If build 96 is already on the App Store

Every client whose iPhone updates to it has an app that will not open, and a
version cannot be rolled back. Submit 5.5 and ask for an **expedited review**
(App Store Connect → Contact Us → App Review → Request an Expedited App
Review), saying the current version crashes at launch. If 5.4 is on a phased
release, pause it.

### App Store "What's New in This Version" (copy this)

```
Fixes the app closing as soon as it is opened on iPhone.
```

## Android

Android was not affected. `version.json` is shared, so the next Android
bundle is 5.5 (97); there is no need to ship one for this.
