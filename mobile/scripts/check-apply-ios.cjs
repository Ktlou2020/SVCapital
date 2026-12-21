#!/usr/bin/env node
/* apply:ios must leave a Podfile CocoaPods will accept, from any starting
 * point — including the broken one it used to produce.
 *
 * 21 December 2026, the first build of 5.4, on Xcode 27:
 *
 *   Pods.xcodeproj: error: The iOS Simulator deployment target
 *   'IPHONEOS_DEPLOYMENT_TARGET' is set to 13.0, but the range of supported
 *   deployment target versions is 15.0 to 27.3.x.
 *
 * Eleven times, and nothing built. apply:ios had "pinned the pods to 15.0"
 * by appending a post_install block to a Podfile that already had one.
 * CocoaPods refuses two, so `pod install` failed from then on and the Pods
 * project stayed as first generated — 13.0, and without the two plugins
 * added since. The script printed "Podfile → iOS 15.0" and check:ios passed,
 * because both looked at the Podfile and neither at what was built from it.
 *
 * This runs the Podfile edit against the Podfile Capacitor 6 really
 * generates, and against the broken one, with no Mac, no Xcode and no
 * CocoaPods. Where Ruby is installed it also asks Ruby whether each result
 * parses.
 *
 * Run: node mobile/scripts/check-apply-ios.cjs
 */
'use strict';

const fs   = require('fs');
const os   = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const MOBILE = path.join(__dirname, '..');
const podfile = require('./ios-podfile');
const read = f => fs.readFileSync(path.join(MOBILE, f), 'utf8');

let pass = 0, fail = 0;
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log(`  PASS  ${name}`); }
  else { fail++; console.log(`  FAIL  ${name}${detail ? `  <- ${detail}` : ''}`); }
};

/* What `npx cap add ios` writes on Capacitor 6, with this app's plugins. */
const STOCK = `require_relative '../../node_modules/@capacitor/ios/scripts/pods_helpers'

platform :ios, '13.0'
use_frameworks!

# workaround to avoid Xcode caching of Pods that requires
# Product -> Clean Build Folder after new Cordova plugins installed
# Requires CocoaPods 1.6 or newer
install! 'cocoapods', :disable_input_output_paths => true

def capacitor_pods
  pod 'Capacitor', :path => '../../node_modules/@capacitor/ios'
  pod 'CapacitorCordova', :path => '../../node_modules/@capacitor/ios'
  pod 'CapacitorApp', :path => '../../node_modules/@capacitor/app'
  pod 'CapacitorFilesystem', :path => '../../node_modules/@capacitor/filesystem'
  pod 'CapacitorHaptics', :path => '../../node_modules/@capacitor/haptics'
  pod 'CapacitorLocalNotifications', :path => '../../node_modules/@capacitor/local-notifications'
  pod 'CapacitorNetwork', :path => '../../node_modules/@capacitor/network'
  pod 'CapacitorPushNotifications', :path => '../../node_modules/@capacitor/push-notifications'
  pod 'CapacitorShare', :path => '../../node_modules/@capacitor/share'
  pod 'CapacitorSplashScreen', :path => '../../node_modules/@capacitor/splash-screen'
  pod 'CapacitorStatusBar', :path => '../../node_modules/@capacitor/status-bar'
end

target 'App' do
  capacitor_pods
  # Add your Pods here
end

post_install do |installer|
  assertDeploymentTarget(installer)
end
`;

/* Exactly what the old apply:ios left behind — the Podfile on the Mac. */
const BROKEN = STOCK.replace("platform :ios, '13.0'", "platform :ios, '15.0'") + `
# svc: pin pod deployment targets
post_install do |installer|
  installer.pods_project.targets.each do |t|
    t.build_configurations.each do |c|
      c.build_settings['IPHONEOS_DEPLOYMENT_TARGET'] = '15.0'
    end
  end
end
`;

const hasRuby = (() => { const r = spawnSync('ruby', ['-v']); return !r.error && r.status === 0; })();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'svc-podfile-'));
const parses = (text, label) => {
  if (!hasRuby) return true;
  const f = path.join(tmp, label.replace(/\W+/g, '-') + '.rb');
  fs.writeFileSync(f, text);
  return spawnSync('ruby', ['-c', f]).status === 0;
};
const count = (text, re) => (text.match(re) || []).length;
/* For a machine with no Ruby: every line that opens a block (`… do`,
   `… do |x|`, or a line beginning def / unless / if) against every `end`. */
const balanced = text => count(text, /\bdo( \|[^|\n]*\|)?[ \t]*$/gm) + count(text, /^[ \t]*(def|unless|if) /gm) === count(text, /^[ \t]*end[ \t]*$/gm);

console.log('the fixtures are what they claim to be');
ok('the stock Podfile has one post_install hook, and is 13.0', podfile.hooks(STOCK) === 1 && /^platform :ios, '13\.0'$/m.test(STOCK));
ok('the broken one has two — the thing CocoaPods refuses', podfile.hooks(BROKEN) === 2);
ok('this app still uses the Capacitor version these were taken from', /"@capacitor\/ios": "\^6\./.test(read('package.json')), 'a new major version writes a different Podfile: regenerate the fixture');
if (!hasRuby) console.log('  (Ruby is not installed here: results are checked for shape, not parsed)');

console.log('\nfrom a freshly generated project');
const fixed = podfile.pin(STOCK, '15.0');
ok('one post_install hook, not two', podfile.hooks(fixed) === 1, `${podfile.hooks(fixed)}`);
ok('the pin is inside it', /^post_install do \|installer\|\n  # svc: pin pod deployment targets\n  installer\.pods_project\.targets\.each do \|t\|\n    t\.build_configurations\.each do \|c\|\n      c\.build_settings\['IPHONEOS_DEPLOYMENT_TARGET'\] = '15\.0'\n    end\n  end\n  assertDeploymentTarget\(installer\)\nend$/m.test(fixed));
ok('Capacitor\'s own check is still called', count(fixed, /assertDeploymentTarget\(installer\)/g) === 1);
ok('the platform line is 15.0', /^platform :ios, '15\.0'$/m.test(fixed) && count(fixed, /^platform :ios/gm) === 1);
ok('the list of pods is untouched', fixed.includes(STOCK.slice(STOCK.indexOf('def capacitor_pods'), STOCK.indexOf("target 'App' do"))));
ok('nothing else in the file is touched', fixed.startsWith(STOCK.slice(0, STOCK.indexOf("platform :ios")).trimEnd()) && fixed.includes("install! 'cocoapods', :disable_input_output_paths => true") && fixed.includes("target 'App' do\n  capacitor_pods\n  # Add your Pods here\nend"));
ok('the privacy manifest is added to the app by one post_integrate hook', podfile.integrateHooks(fixed) === 1 && fixed.includes(podfile.MANIFEST_HOOK));
ok('…which only adds it when it is there, and only once', /File\.exist\?\(File\.join\(project\.project_dir, 'App', name\)\)/.test(podfile.MANIFEST_HOOK) && /unless app\.resources_build_phase\.files_references\.include\?\(ref\)/.test(podfile.MANIFEST_HOOK));
ok('every block that opens closes', balanced(fixed));
ok('…and that count does notice one left open', !balanced(fixed.replace(/\nend\n$/, '\n')) && !balanced(BROKEN.replace('    end\n  end\nend\n', '    end\n  end\n')) && balanced(STOCK) && balanced(BROKEN));
ok('Ruby accepts it', parses(fixed, 'fixed'));
ok('it reports nothing wrong with its own work', podfile.problems(fixed, '15.0').length === 0, podfile.problems(fixed, '15.0').join(' | '));

console.log('\nrun again');
ok('a second run changes nothing', podfile.pin(fixed, '15.0') === fixed);
ok('nor a third', podfile.pin(podfile.pin(fixed, '15.0'), '15.0') === fixed);

console.log('\nfrom the broken Podfile the old script left');
const repaired = podfile.pin(BROKEN, '15.0');
ok('the second hook is gone', podfile.hooks(repaired) === 1, `${podfile.hooks(repaired)}`);
ok('it ends up exactly where a fresh project does', repaired === fixed);
ok('Ruby accepts it', parses(repaired, 'repaired'));
ok('appended twice over, still repaired', podfile.pin(BROKEN + BROKEN.slice(BROKEN.indexOf('\n# svc: pin')), '15.0') === fixed);

console.log('\nother starting points');
const sixteen = podfile.pin(fixed, '16.0');
ok('a new version reaches the platform line and the pin', /^platform :ios, '16\.0'$/m.test(sixteen) && sixteen.includes("['IPHONEOS_DEPLOYMENT_TARGET'] = '16.0'") && !sixteen.includes("'15.0'") && podfile.hooks(sixteen) === 1);
const bare = podfile.pin(STOCK.replace(/\npost_install do \|installer\|\n  assertDeploymentTarget\(installer\)\nend\n/, '\n'), '15.0');
ok('a Podfile with no hook is given one', podfile.hooks(bare) === 1 && bare.includes("['IPHONEOS_DEPLOYMENT_TARGET'] = '15.0'") && parses(bare, 'bare'));
const renamed = podfile.pin(STOCK.replace('post_install do |installer|\n  assertDeploymentTarget(installer)', 'post_install do |pi|\n  assertDeploymentTarget(pi)'), '15.0');
ok('a hook that names its argument differently is used as it is', /^post_install do \|pi\|\n  # svc[^\n]*\n  pi\.pods_project/m.test(renamed) && podfile.hooks(renamed) === 1 && parses(renamed, 'renamed'));
const noPlatform = podfile.pin(STOCK.replace("platform :ios, '13.0'\n", ''), '15.0');
ok('a missing platform line is added', /^platform :ios, '15\.0'$/m.test(noPlatform));
ok('Windows line endings do not defeat it', podfile.hooks(podfile.pin(BROKEN.replace(/\n/g, '\r\n'), '15.0')) === 1 && podfile.pin(BROKEN.replace(/\n/g, '\r\n'), '15.0') === fixed);
const theirs = STOCK + "\npost_integrate do |installer|\n  puts 'somebody else is here'\nend\n";
const kept = podfile.pin(theirs, '15.0');
ok('somebody else\'s post_integrate is left alone, not doubled', podfile.integrateHooks(kept) === 1 && kept.includes("puts 'somebody else is here'") && parses(kept, 'theirs'));
ok('…and it says the manifest is then not being added', podfile.problems(kept, '15.0').some(p => /privacy manifest/.test(p)));
let threw = null; try { podfile.pin(STOCK, 'fifteen'); } catch (e) { threw = e; }
ok('a version that is not a version is refused', !!threw);

console.log('\ncheck:ios can tell a bad Podfile from a good one');
ok('the stock one: wrong platform, no pin', podfile.problems(STOCK, '15.0').some(p => /platform is 13\.0/.test(p)) && podfile.problems(STOCK, '15.0').some(p => /does not pin/.test(p)));
ok('the broken one: two hooks, named as the reason pod install fails', podfile.problems(BROKEN, '15.0').some(p => /2 post_install hooks/.test(p) && /pod install/.test(p)), podfile.problems(BROKEN, '15.0').join(' | '));
ok('the right one pinned to another version', podfile.problems(fixed, '16.0').length >= 1);

console.log('\nwhat was BUILT is looked at, not only what was asked for');
const PBX = n => `buildSettings = {\n\t\t\t\tIPHONEOS_DEPLOYMENT_TARGET = ${n};\n\t\t\t};`;
ok('targets are read out of a Pods project, lowest first', JSON.stringify(podfile.builtTargets(PBX('15.0') + PBX('13.0') + PBX('15.0'))) === '["13.0","15.0"]');
const APPLY = read('scripts/apply-ios-config.js'), CHECK = read('scripts/check-ios-config.js');
ok('apply:ios edits the Podfile through this module, and appends no hook of its own', /podfile\.pin\(before, target\)/.test(APPLY) && !/post_install do/.test(APPLY));
ok('apply:ios runs `pod install` when the pods are not what the Podfile asks for', /installPods\(deploymentTarget\)/.test(APPLY) && /spawnSync\('pod', \['install'\]/.test(APPLY));
ok('…treats pods built below the target as stale', /podfile\.builtTargets\(/.test(APPLY) && /the pods are built for iOS/.test(APPLY));
ok('…and a pod named in the Podfile but absent from the project', /the pods project is missing/.test(APPLY));
ok('…stops if `pod install` fails, instead of reporting success', /`pod install` failed/.test(APPLY) && /if \(run\.status !== 0\) die\(/.test(APPLY));
ok('…and checks the result afterwards', /const still = podsAreStale\(target\);\s*\n\s*if \(still\) die\(/.test(APPLY));
ok('pods installed at 13.0 are a problem, named as the thing Xcode refuses', podfile.builtProblems(PBX('13.0') + PBX('15.0'), '15.0').length === 1 && /built for iOS 13\.0, below 15\.0/.test(podfile.builtProblems(PBX('13.0'), '15.0')[0]) && /pod install/.test(podfile.builtProblems(PBX('13.0'), '15.0')[0]));
ok('pods installed at the target, or above it, are not', podfile.builtProblems(PBX('15.0') + PBX('16.0'), '15.0').length === 0);
ok('check:ios reads the installed pods and reports what that finds', /for \(const p of podfile\.builtProblems\(fs\.readFileSync\(PODS_PBX, 'utf8'\), want\)\) problems\.push\(p\)/.test(CHECK));
ok('check:ios uses the same reading of the Podfile', /podfile\.problems\(pod, want\)/.test(CHECK));

console.log('\nwhat the generated project lacks is put in, not left to a `cp`');
ok('Info.plist and the privacy manifest are copied from ios-config', /for \(const name of \['Info\.plist', 'PrivacyInfo\.xcprivacy'\]\)/.test(APPLY) && APPLY.indexOf("for (const name of ['Info.plist'") < APPLY.indexOf("const hasProject = applyTo(PROJECT, 'ios')"));
ok('check:ios fails if the manifest is in the folder and not in the project', /PrivacyInfo\\\.xcprivacy\/\.test\(pbx\)/.test(CHECK) && /not in the Xcode project, so it is not shipped/.test(CHECK));
ok('the template the copy takes has the purpose strings the app needs', /NSCameraUsageDescription/.test(read('ios-config/App/App/Info.plist')) && /NSPhotoLibraryUsageDescription/.test(read('ios-config/App/App/Info.plist')));

console.log('\nthe commands a person runs');
const scripts = JSON.parse(read('package.json')).scripts;
for (const name of ['open:ios', 'run:ios']) {
  const s = scripts[name] || '';
  const at = t => s.indexOf(t);
  ok(`${name}: the Podfile is put right BEFORE anything runs CocoaPods`, at('npm run apply:ios -- --no-pods') >= 0 && at('npm run apply:ios -- --no-pods') < at('npx cap sync ios'), s);
  ok(`${name}: and the pods are checked again after, before Xcode opens`, s.lastIndexOf('npm run apply:ios') > at('npx cap sync ios') && s.lastIndexOf('npm run apply:ios') < at('npx cap ' + (name === 'open:ios' ? 'open' : 'run') + ' ios'), s);
}
ok('the release notes no longer ask for the copies by hand', !/^cp ios-config\/App\/App\//m.test(read('RELEASE-5.4.md')));
ok('…and say what to do with a project already on the Mac', /two `post_install`|two post_install/.test(read('RELEASE-5.4.md')));

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
