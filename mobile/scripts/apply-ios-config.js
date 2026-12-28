#!/usr/bin/env node
/* Write mobile/version.json into ios-config/Info.plist, and into the generated
 * Xcode project if one exists.
 *
 * iOS and Android drifted apart because their versions lived in unrelated
 * files: Android reached 5.2 while Info.plist still said 4.1.0, so one release
 * described itself two different ways. Both now read mobile/version.json.
 *
 * What this CANNOT do: mobile/ios/ is gitignored and, at archive time, the
 * Xcode project — not Info.plist — is the source of truth. Where the project
 * sets MARKETING_VERSION / CURRENT_PROJECT_VERSION in build settings rather
 * than in the plist, those have to be changed in Xcode. This says so rather
 * than reporting success it cannot vouch for.
 *
 * Run: npm run apply:ios
 */
'use strict';

const fs   = require('fs');
const path = require('path');
const { readVersion } = require('./version');

const MOBILE   = path.join(__dirname, '..');
const TEMPLATE = path.join(MOBILE, 'ios-config', 'App', 'App', 'Info.plist');
const PROJECT  = path.join(MOBILE, 'ios', 'App', 'App', 'Info.plist');

const changes = [];
const notes   = [];

function die(msg) { console.error(`[apply:ios] ${msg}`); process.exit(1); }

let v;
try { v = readVersion(); } catch (e) { die(e.message); }

/* Replace the <string> that follows a given <key> in a plist. Deliberately
   narrow: it matches one key/value pair and leaves the surrounding comments —
   which carry the closed-train reasoning — untouched. */
function setPlistString(text, key, value) {
  const re = new RegExp(`(<key>${key}</key>\\s*\\n\\s*<string>)([^<]*)(</string>)`);
  const m = text.match(re);
  if (!m) return { text, before: null, found: false };
  if (m[2] === String(value)) return { text, before: m[2], found: true, changed: false };
  return { text: text.replace(re, `$1${value}$3`), before: m[2], found: true, changed: true };
}

function applyTo(file, label) {
  if (!fs.existsSync(file)) return false;
  let text = fs.readFileSync(file, 'utf8');
  const original = text;

  for (const [key, value] of [
    ['CFBundleShortVersionString', v.versionName],
    ['CFBundleVersion', v.iosBuildNumber],
  ]) {
    const r = setPlistString(text, key, value);
    if (!r.found) { notes.push(`${label}: no ${key} in the plist — set it in Xcode`); continue; }
    text = r.text;
    if (r.changed) changes.push(`${label}: ${key} ${JSON.stringify(r.before)} → ${JSON.stringify(String(value))}`);
  }

  if (text !== original) fs.writeFileSync(file, text);
  return true;
}

if (!applyTo(TEMPLATE, 'ios-config')) die('missing mobile/ios-config/App/App/Info.plist.');

/* ── What the generated project is missing ──────────────────────────────
 * `cap add ios` writes a stock Info.plist: no camera or photo-library
 * purpose string (the document upload crashes the moment it opens the
 * camera without one, and the store rejects the build), none of the app's
 * own settings, and no privacy manifest at all. The release notes said to
 * `cp` both across by hand, between two other commands; a step a person has
 * to remember is a step that gets missed. Copied here, every time, before
 * the version is written into it.
 * ─────────────────────────────────────────────────────────────────────── */
const APP_DIR = path.dirname(PROJECT);
if (fs.existsSync(APP_DIR)) {
  for (const name of ['Info.plist', 'PrivacyInfo.xcprivacy']) {
    const from = path.join(MOBILE, 'ios-config', 'App', 'App', name);
    const to   = path.join(APP_DIR, name);
    if (!fs.existsSync(from)) { notes.push(`ios-config has no ${name}`); continue; }
    const want = fs.readFileSync(from);
    if (!fs.existsSync(to) || !fs.readFileSync(to).equals(want)) { fs.writeFileSync(to, want); changes.push(`ios: ${name} copied from ios-config`); }
  }
}

/* ── The scene life cycle ───────────────────────────────────────────────
 * Info.plist, just copied, names a SceneDelegate class. The generated
 * project has none: Capacitor 6's template predates the requirement. Built
 * with Xcode 27 without one, the app is stopped as it launches on a phone
 * and still opens in the simulator — which is what build 96 did. The class
 * goes into AppDelegate.swift, which the project already compiles. See
 * ios-scene.js.
 * ─────────────────────────────────────────────────────────────────────── */
const scene = require('./ios-scene');
const SCENE_SOURCE = path.join(MOBILE, 'ios-config', 'App', 'App', 'SceneDelegate.swift');
const APP_DELEGATE = path.join(APP_DIR, 'AppDelegate.swift');
if (fs.existsSync(APP_DIR)) {
  if (!fs.existsSync(SCENE_SOURCE)) die('missing mobile/ios-config/App/App/SceneDelegate.swift.');
  if (!fs.existsSync(APP_DELEGATE)) die('mobile/ios/App/App/AppDelegate.swift is missing — the project is not one `cap add ios` made. The scene delegate has nowhere to go; do not archive this.');
  const others = fs.readdirSync(APP_DIR).filter(f => /\.swift$/.test(f) && f !== 'AppDelegate.swift')
    .map(f => fs.readFileSync(path.join(APP_DIR, f), 'utf8'));
  const before = fs.readFileSync(APP_DELEGATE, 'utf8');
  const r = scene.adopt(before, fs.readFileSync(SCENE_SOURCE, 'utf8'), others);
  if (r.text !== before) {
    fs.writeFileSync(APP_DELEGATE, r.text);
    changes.push(r.state === 'ours' ? 'ios: SceneDelegate written into AppDelegate.swift' : 'ios: our SceneDelegate withdrawn from AppDelegate.swift — the project has its own');
  }
  if (r.state === 'theirs') notes.push('the project declares its own SceneDelegate — ours was not added');
  const wrong = [...scene.plistProblems(fs.readFileSync(path.join(APP_DIR, 'Info.plist'), 'utf8')),
                 ...scene.sourceProblems([r.text, ...others])];
  if (wrong.length) die(wrong.join('\n[apply:ios] ') + '\n[apply:ios] Do not archive this.');
}

const hasProject = applyTo(PROJECT, 'ios');
if (!hasProject) {
  notes.push('mobile/ios/ not generated — run `npm run add:ios` on macOS, then `npm run apply:ios`');
}


/* ── Deployment target ──────────────────────────────────────────────────
 *
 * Capacitor's stock project pins IPHONEOS_DEPLOYMENT_TARGET to the framework
 * floor (13.0 on Capacitor 6), and App Store Connect warns on anything below
 * 15.0 — a warning now, a rejection from Spring 2027. mobile/ios/ is
 * regenerated and gitignored, so the number has to be re-applied every time
 * rather than set once in Xcode and forgotten.
 *
 * Three places, and all three matter:
 *   project.pbxproj  every build configuration, debug and release
 *   Podfile          the platform line
 *   Podfile          a post_install hook, because each pod carries its own
 *                    target and one built for 13.0 drags the archive's
 *                    effective minimum back down with it
 * ─────────────────────────────────────────────────────────────────────── */
const SETTINGS_FILE = path.join(MOBILE, 'ios-config', 'build-settings.json');
const PBXPROJ = path.join(MOBILE, 'ios', 'App', 'App.xcodeproj', 'project.pbxproj');
const PODFILE = path.join(MOBILE, 'ios', 'App', 'Podfile');
const PODS_DIR = path.join(MOBILE, 'ios', 'App', 'Pods');
const PODS_PBX = path.join(PODS_DIR, 'Pods.xcodeproj', 'project.pbxproj');
const podfile  = require('./ios-podfile');

function readDeploymentTarget() {
  if (!fs.existsSync(SETTINGS_FILE)) return null;
  let raw;
  try { raw = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')); }
  catch (_) { die('ios-config/build-settings.json is not valid JSON.'); }
  const t = raw && raw.iosDeploymentTarget;
  if (!t || !/^\d+(\.\d+)?$/.test(String(t))) {
    die('ios-config/build-settings.json: iosDeploymentTarget must be a version like "15.0".');
  }
  if (parseFloat(t) < 15) {
    notes.push(`iosDeploymentTarget is ${t}; App Store Connect requires 15.0 from Spring 2027`);
  }
  return String(t);
}

function applyDeploymentTarget(target) {
  if (!target) { notes.push('no ios-config/build-settings.json — deployment target left as generated'); return; }

  if (fs.existsSync(PBXPROJ)) {
    const before = fs.readFileSync(PBXPROJ, 'utf8');
    /* Every configuration, not just the first: a project carries Debug and
       Release, and an archive is built from Release. */
    const after = before.replace(/IPHONEOS_DEPLOYMENT_TARGET = [0-9.]+;/g,
                                 `IPHONEOS_DEPLOYMENT_TARGET = ${target};`);
    if (after !== before) { fs.writeFileSync(PBXPROJ, after); changes.push(`project.pbxproj → iOS ${target}`); }
    if (!/IPHONEOS_DEPLOYMENT_TARGET/.test(after)) {
      notes.push('project.pbxproj declares no IPHONEOS_DEPLOYMENT_TARGET — set it in Xcode once');
    }
  } else {
    notes.push('mobile/ios/App/App.xcodeproj not generated — deployment target not applied');
  }

  if (fs.existsSync(PODFILE)) {
    const before = fs.readFileSync(PODFILE, 'utf8');
    /* Inside the post_install hook Capacitor already wrote — never a second
       one, which CocoaPods refuses. See ios-podfile.js for what that cost. */
    const repaired = podfile.hooks(before) > 1;
    const after = podfile.pin(before, target);
    if (after !== before) {
      fs.writeFileSync(PODFILE, after);
      changes.push(repaired
        ? `Podfile → iOS ${target}, and REPAIRED: it had two post_install hooks, which is why \`pod install\` was failing`
        : `Podfile → iOS ${target}`);
    }
  } else {
    notes.push('mobile/ios/App/Podfile not generated — platform line not applied');
  }
}

/* ── The pods themselves ─────────────────────────────────────────────────
 * Editing the Podfile changes nothing Xcode builds from. The Pods project is
 * written by `pod install`, and until that runs it still holds whatever the
 * Podfile said last time — which is how a correct app target came to sit on
 * top of eleven pods at 13.0. So this runs it, when the pods are not what
 * the Podfile now asks for.
 *
 * Only where CocoaPods is installed. Without it (a Linux machine, a check)
 * there is no Pods project to be wrong, and it says what to run on the Mac.
 * ─────────────────────────────────────────────────────────────────────── */
function podsAreStale(target) {
  const lock = path.join(MOBILE, 'ios', 'App', 'Podfile.lock');
  const manifest = path.join(PODS_DIR, 'Manifest.lock');
  if (!fs.existsSync(PODS_PBX) || !fs.existsSync(lock) || !fs.existsSync(manifest)) return 'the pods have not been installed';
  const built = podfile.builtTargets(fs.readFileSync(PODS_PBX, 'utf8'));
  const low = built.filter(v => parseFloat(v) < parseFloat(target));
  if (low.length) return `the pods are built for iOS ${low.join(', ')}`;
  if (fs.readFileSync(lock, 'utf8') !== fs.readFileSync(manifest, 'utf8')) return 'the list of pods has changed since they were installed';
  /* Every plugin the Podfile names must be in the project. */
  const named = [...fs.readFileSync(PODFILE, 'utf8').matchAll(/^\s*pod '([^']+)'/gm)].map(m => m[1]);
  const pbx = fs.readFileSync(PODS_PBX, 'utf8');
  const missing = named.filter(n => !new RegExp(`name = ${n};`).test(pbx) && !pbx.includes(`/* ${n} */`));
  if (missing.length) return `the pods project is missing ${missing.join(', ')}`;
  /* `pod install` is also what puts the privacy manifest into the app. */
  if (fs.existsSync(path.join(APP_DIR, 'PrivacyInfo.xcprivacy')) && fs.existsSync(PBXPROJ)
      && !/PrivacyInfo\.xcprivacy/.test(fs.readFileSync(PBXPROJ, 'utf8'))) return 'the privacy manifest is not in the Xcode project yet';
  return null;
}

function installPods(target) {
  if (!fs.existsSync(PODFILE) || !target) return;
  if (process.argv.includes('--no-pods')) { notes.push('`pod install` skipped (--no-pods)'); return; }
  const why = podsAreStale(target);
  if (!why) return;
  const { spawnSync } = require('child_process');
  const has = spawnSync('pod', ['--version'], { encoding: 'utf8' });
  if (has.error || has.status !== 0) {
    if (process.platform === 'darwin') die(`${why}, and CocoaPods is not installed — install it (\`sudo gem install cocoapods\` or \`brew install cocoapods\`) and run \`npm run apply:ios\` again.`);
    notes.push(`${why} — run \`pod install\` in mobile/ios/App on the Mac (CocoaPods is not installed here)`);
    return;
  }
  console.log(`[apply:ios] ${why} — running \`pod install\` in ios/App …`);
  const run = spawnSync('pod', ['install'], { cwd: path.join(MOBILE, 'ios', 'App'), stdio: 'inherit' });
  if (run.status !== 0) die('`pod install` failed — the output above says why. Nothing will build until it succeeds.');
  const still = podsAreStale(target);
  if (still) die(`\`pod install\` ran but ${still}. Do not archive this.`);
  changes.push(`pods rebuilt for iOS ${target} (\`pod install\`)`);
}

const deploymentTarget = readDeploymentTarget();
applyDeploymentTarget(deploymentTarget);
installPods(deploymentTarget);

console.log('[apply:ios] mobile/version.json → Info.plist');
console.log(`            version ${v.versionName} · build ${v.iosBuildNumber}`);
if (!changes.length) console.log('            already up to date');
for (const c of changes) console.log(`            ${c}`);
for (const n of notes)   console.log(`            note: ${n}`);

console.log(`
[apply:ios] Xcode holds the values that actually ship. If the project sets
            MARKETING_VERSION / CURRENT_PROJECT_VERSION in build settings,
            change them there too — General → Identity, or the build settings
            editor. \`npm run check:ios\` compares the two and will say so.

[apply:ios] ${v.versionName} is a NEW marketing version. Anything already
            uploaded under the previous one stays there: a train cannot be
            reopened once its build is approved for sale (error 90186).`);
