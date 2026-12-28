#!/usr/bin/env node
/* The iOS app adopts the UIScene life cycle, in the project that is built.
 *
 * REPORTED BY A DIRECTOR, with a video: build 96, the first built with
 * Xcode 27. "The iOS app that has been published doesn't want to open on
 * the phone but opens on the simulator." Three taps on the icon in the
 * video; each opens to a black screen and the app is gone a third of a
 * second later.
 *
 * WHAT IT WAS. An app built against the iOS 27 SDK must adopt the UIScene
 * life cycle or the system stops it as it launches (Apple TN3187). The
 * simulator does not enforce it, so the one test anybody could run on the
 * Mac passed. Capacitor's project template has had a scene delegate since
 * 8.5; this app is on 6, whose template has none, and mobile/ios/ is
 * generated from that template and gitignored. Nothing of ours put one in.
 *
 * So both halves are now ours, written by `npm run apply:ios`:
 *
 *   Info.plist          a UIApplicationSceneManifest naming a SceneDelegate
 *   AppDelegate.swift   that class, appended to a file the project compiles
 *
 * ── WHAT IS ASSERTED ─────────────────────────────────────────────────
 *
 *   · the Info.plist the project is given has the manifest, whole
 *   · the class it names is the class we write, in the app's own module
 *   · the delegate does what Capacitor 6 needs: it creates no second
 *     window, and it hands links to the proxy Capacitor listens at
 *   · the real apply:ios, run on a project as `cap add ios` makes it, puts
 *     both in — and a second run changes nothing
 *   · check:ios refuses a project with either half missing, because the
 *     simulator will not
 *   · the key that breaks every Capacitor plugin is gone and stays gone
 *
 * NOT ASSERTED, because it cannot be here: that Xcode compiles the Swift
 * and that a phone opens the app. There is no Swift compiler on this
 * machine. That is seen on the Mac and on a phone, and nowhere else.
 *
 * Run: node mobile/scripts/check-ios-scene.cjs
 */
'use strict';

const fs   = require('fs');
const os   = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const MOBILE = path.join(__dirname, '..');
const scene  = require('./ios-scene');
const read   = f => fs.readFileSync(path.join(MOBILE, f), 'utf8');

let pass = 0, fail = 0;
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log(`  PASS  ${name}`); }
  else { fail++; console.log(`  FAIL  ${name}${detail ? `  <- ${detail}` : ''}`); }
};
const count = (text, re) => (String(text).match(re) || []).length;
/* For what can only be read where the app's dependencies are installed —
   Capacitor's own template and source. The GitHub job does not install
   them, so a pass here is NOT counted: the count this check reports has to
   be the same on both machines or the assertion floor fails one of them
   (it did, on the first push of this file). A failure still fails. */
const also = (name, cond, detail) => {
  if (cond) console.log(`  seen  ${name}`);
  else { fail++; console.log(`  FAIL  ${name}${detail ? `  <- ${detail}` : ''}`); }
};

/* AppDelegate.swift exactly as `npx cap add ios` writes it on Capacitor 6. */
const STOCK_DELEGATE = `import UIKit
import Capacitor

@UIApplicationMain
class AppDelegate: UIResponder, UIApplicationDelegate {

    var window: UIWindow?

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        // Override point for customization after application launch.
        return true
    }

    func application(_ app: UIApplication, open url: URL, options: [UIApplication.OpenURLOptionsKey: Any] = [:]) -> Bool {
        // Called when the app was launched with a url. Feel free to add additional processing here,
        // but if you want the App API to support tracking app url opens, make sure to keep this call
        return ApplicationDelegateProxy.shared.application(app, open: url, options: options)
    }

    func application(_ application: UIApplication, continue userActivity: NSUserActivity, restorationHandler: @escaping ([UIUserActivityRestoring]?) -> Void) -> Bool {
        return ApplicationDelegateProxy.shared.application(application, continue: userActivity, restorationHandler: restorationHandler)
    }

}
`;
/* Capacitor 6's stock Info.plist: no scene manifest. */
const STOCK_PLIST = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
\t<key>CFBundleIdentifier</key>
\t<string>$(PRODUCT_BUNDLE_IDENTIFIER)</string>
\t<key>CFBundleShortVersionString</key>
\t<string>$(MARKETING_VERSION)</string>
\t<key>CFBundleVersion</key>
\t<string>$(CURRENT_PROJECT_VERSION)</string>
\t<key>UILaunchStoryboardName</key>
\t<string>LaunchScreen</string>
\t<key>UIMainStoryboardFile</key>
\t<string>Main</string>
</dict>
</plist>
`;
const PBXPROJ = `// !$*UTF8*$!
\t\t504EC3081FED79650016851F /* AppDelegate.swift in Sources */ = {isa = PBXBuildFile; fileRef = 504EC3071FED79650016851F /* AppDelegate.swift */; };
\t\t\tisa = XCBuildConfiguration;
\t\t\tbuildSettings = {
\t\t\t\tINFOPLIST_FILE = App/Info.plist;
\t\t\t\tIPHONEOS_DEPLOYMENT_TARGET = 13.0;
\t\t\t\tMARKETING_VERSION = 1.0;
\t\t\t\tPRODUCT_BUNDLE_IDENTIFIER = co.za.svcapital.app;
\t\t\t\tPRODUCT_NAME = "$(TARGET_NAME)";
\t\t\t};
\t\t\tname = Release;
`;

/* A plist, read properly: dict / array / string / true / false. Enough for
   an Info.plist, and it means the manifest is checked as a structure and
   not as a run of text that could be sitting inside a comment. */
function parsePlist(xml) {
  const toks = String(xml).replace(/<!--[\s\S]*?-->/g, '').replace(/<\?xml[^>]*\?>|<!DOCTYPE[^>]*>/g, '')
    .match(/<(dict|array|plist)[^>]*>|<\/(dict|array|plist)>|<key>[^<]*<\/key>|<string>[^<]*<\/string>|<string\/>|<true\/>|<false\/>|<integer>[^<]*<\/integer>/g) || [];
  let i = 0;
  const value = () => {
    const t = toks[i++];
    if (/^<dict/.test(t)) { const o = {}; while (!/^<\/dict>/.test(toks[i])) { const k = toks[i++].replace(/<\/?key>/g, ''); o[k] = value(); } i++; return o; }
    if (/^<array/.test(t)) { const a = []; while (!/^<\/array>/.test(toks[i])) a.push(value()); i++; return a; }
    if (t === '<true/>') return true;
    if (t === '<false/>') return false;
    if (t === '<string/>') return '';
    return t.replace(/<[^>]+>/g, '');
  };
  if (/^<plist/.test(toks[0])) i = 1;
  return value();
}

const SOURCE   = read('ios-config/App/App/SceneDelegate.swift');
const TEMPLATE = read('ios-config/App/App/Info.plist');
const plist    = parsePlist(TEMPLATE);
/* Swift with its comments and string contents taken out, for counting. */
const code = SOURCE.replace(/\/\/[^\n]*/g, '').replace(/"(?:[^"\\\n]|\\.)*"/g, '""');

console.log('the fixtures are what they claim to be');
ok('this app is still on the Capacitor these were taken from', /"@capacitor\/ios": "\^6\./.test(read('package.json')), 'a new major version writes a different project — from 8.5 one with its own scene delegate: regenerate the fixtures');
ok('the stock app delegate has no scene delegate, and the stock plist no manifest', !scene.hasSceneDelegate(STOCK_DELEGATE) && scene.plistProblems(STOCK_PLIST).length === 1 && /UIApplicationSceneManifest/.test(scene.plistProblems(STOCK_PLIST)[0]));
{
  /* Where the app's dependencies are installed, hold the fixture to the
     real template rather than to my copy of it. */
  const tar = path.join(MOBILE, 'node_modules', '@capacitor', 'cli', 'assets', 'ios-pods-template.tar.gz');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'svc-captpl-'));
  const got = fs.existsSync(tar) && spawnSync('tar', ['-xzf', tar, '-C', dir]).status === 0;
  if (got) {
    const real = fs.readFileSync(path.join(dir, 'App', 'App', 'AppDelegate.swift'), 'utf8');
    const strip = s => s.replace(/\/\/[^\n]*/g, '').replace(/\s+/g, ' ');
    also('the installed Capacitor template\'s app delegate has no scene delegate either', !scene.hasSceneDelegate(real));
    also('…and declares what the fixture does', ['class AppDelegate: UIResponder, UIApplicationDelegate', 'var window: UIWindow?', 'import Capacitor', '@UIApplicationMain'].every(t => strip(real).includes(t) && strip(STOCK_DELEGATE).includes(t)));
    also('…and its Info.plist has no scene manifest', !/UIApplicationSceneManifest/.test(fs.readFileSync(path.join(dir, 'App', 'App', 'Info.plist'), 'utf8')));
    also('…and its project compiles AppDelegate.swift', /AppDelegate\.swift in Sources/.test(fs.readFileSync(path.join(dir, 'App', 'App.xcodeproj', 'project.pbxproj'), 'utf8')));
  } else console.log('  (the app\'s dependencies are not installed here: fixtures are not compared with the real template)');
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log('\nthe Info.plist the project is given');
const manifest = plist.UIApplicationSceneManifest;
const configs = manifest && manifest.UISceneConfigurations && manifest.UISceneConfigurations.UIWindowSceneSessionRoleApplication;
ok('IT HAS A SCENE MANIFEST', !!manifest && typeof manifest === 'object');
ok('with one configuration for the app\'s window', Array.isArray(configs) && configs.length === 1, JSON.stringify(configs));
const cfg = (configs && configs[0]) || {};
ok('naming the scene delegate in the app\'s own module', cfg.UISceneDelegateClassName === '$(PRODUCT_MODULE_NAME).SceneDelegate', cfg.UISceneDelegateClassName);
ok('and the storyboard the app has always opened', cfg.UISceneStoryboardFile === 'Main' && plist.UIMainStoryboardFile === 'Main', `${cfg.UISceneStoryboardFile} / ${plist.UIMainStoryboardFile}`);
ok('a configuration name is given', typeof cfg.UISceneConfigurationName === 'string' && cfg.UISceneConfigurationName.length > 0);
ok('one scene only: this is a phone app with one window', manifest && manifest.UIApplicationSupportsMultipleScenes === false);
ok('ios-scene finds nothing wrong with it', scene.plistProblems(TEMPLATE).length === 0, scene.plistProblems(TEMPLATE).join(' | '));
ok('the launch screen and the camera strings are still there', plist.UILaunchStoryboardName === 'LaunchScreen' && !!plist.NSCameraUsageDescription && !!plist.NSPhotoLibraryUsageDescription);
ok('it carries what the stock file it replaces carried', plist.LSRequiresIPhoneOS === true && plist.CFBundleInfoDictionaryVersion === '6.0' && plist.CFBundleDevelopmentRegion === 'en' && plist.CFBundlePackageType === 'APPL');
ok('NO WKAppBoundDomains: with it WebKit refuses the script injection every plugin uses', !('WKAppBoundDomains' in plist), 'the key is back');
ok('…and the web view is not limited to bound domains, which is the pairing that broke', JSON.parse(read('capacitor.config.json')).ios.limitsNavigationsToAppBoundDomains === false);

console.log('\nwhat is wrong with a plist is named');
const drop = (re, by = '') => TEMPLATE.replace(re, by);
const noManifest = drop(/\s*<key>UIApplicationSceneManifest<\/key>\s*<dict>[\s\S]*?<\/array>\s*<\/dict>\s*<\/dict>/);
ok('no manifest at all', !/<key>UIApplicationSceneManifest<\/key>/.test(noManifest) && scene.plistProblems(noManifest).some(p => /no UIApplicationSceneManifest/.test(p) && /stopped at launch/.test(p)));
ok('a manifest that exists only in a comment is no manifest', scene.plistProblems(noManifest.replace('<dict>', '<dict>\n<!-- <key>UIApplicationSceneManifest</key> -->')).some(p => /no UIApplicationSceneManifest/.test(p)));
ok('no delegate class', scene.plistProblems(drop(/\s*<key>UISceneDelegateClassName<\/key>\s*<string>[^<]*<\/string>/)).some(p => /no UISceneDelegateClassName/.test(p)));
ok('a delegate class of another name', scene.plistProblems(TEMPLATE.replace('$(PRODUCT_MODULE_NAME).SceneDelegate', 'SceneDelegate')).some(p => /expected \$\(PRODUCT_MODULE_NAME\)\.SceneDelegate/.test(p)));
ok('no storyboard for the scene', scene.plistProblems(drop(/\s*<key>UISceneStoryboardFile<\/key>\s*<string>[^<]*<\/string>/)).some(p => /no UISceneStoryboardFile/.test(p)));
ok('a storyboard that is not the app\'s', scene.plistProblems(TEMPLATE.replace(/(<key>UISceneStoryboardFile<\/key>\s*<string>)Main/, '$1Other')).some(p => /"Other"/.test(p)));
ok('no window role', scene.plistProblems(TEMPLATE.replace('UIWindowSceneSessionRoleApplication', 'UIWindowSceneSessionRoleExternalDisplay')).some(p => /UIWindowSceneSessionRoleApplication/.test(p)));
ok('WKAppBoundDomains put back', scene.plistProblems(TEMPLATE.replace('</dict>\n</plist>', '<key>WKAppBoundDomains</key><array><string>svcapital.co.za</string></array>\n</dict>\n</plist>')).some(p => /WKAppBoundDomains/.test(p)));

console.log('\nthe scene delegate itself');
ok('it is a window scene delegate called SceneDelegate', /^class SceneDelegate: UIResponder, UIWindowSceneDelegate \{$/m.test(code));
ok('it has the `window` UIKit fills from the storyboard', /^\s+var window: UIWindow\?$/m.test(code));
ok('IT CREATES NO WINDOW OF ITS OWN — the storyboard already made one', !/UIWindow\s*\(/.test(code) && !/CAPBridgeViewController\s*\(/.test(code) && !/makeKeyAndVisible/.test(code), 'a second window over the first is the fault Capacitor\'s own 8.5 template shipped with');
ok('it implements the three calls UIKit makes, by their exact names',
   /func scene\(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene\.ConnectionOptions\) \{/.test(code)
   && /func scene\(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>\) \{/.test(code)
   && /func scene\(_ scene: UIScene, continue userActivity: NSUserActivity\) \{/.test(code));
ok('a custom-scheme link is handed to the proxy Capacitor 6 listens at', /ApplicationDelegateProxy\.shared\.application\(UIApplication\.shared, open: context\.url, options: options\)/.test(code));
ok('…and so is a universal link', /ApplicationDelegateProxy\.shared\.application\(UIApplication\.shared, continue: userActivity, restorationHandler: \{ _ in \}\)/.test(code));
ok('a link that STARTED the app is handed on too, both kinds', /connectionOptions\.urlContexts/.test(code) && /connectionOptions\.userActivities/.test(code));
ok('…and nothing returns before that but "there is no link"', (() => {
  const from = code.indexOf('let userActivities = connectionOptions.userActivities'), to = code.indexOf('DispatchQueue.main.async');
  const between = from > 0 && to > from ? code.slice(code.indexOf('\n', from), to).trim() : null;
  return between === 'if urlContexts.isEmpty && userActivities.isEmpty { return }';
})(), 'a bare return there throws the launch link away');
ok('…after the call returns, when the plugins that listen exist', /DispatchQueue\.main\.async \{[\s\S]*self\.scene\(scene, openURLContexts: urlContexts\)[\s\S]*self\.scene\(scene, continue: userActivity\)[\s\S]*?\n {8}\}/.test(code));
ok('the app delegate is given the window only if it can take one', /responds\(to: NSSelectorFromString\(""\)\)/.test(code) && /NSSelectorFromString\("setWindow:"\)/.test(SOURCE) && /setValue\(window, forKey: ""\)/.test(code));
ok('every brace, bracket and parenthesis that opens closes', count(code, /\{/g) === count(code, /\}/g) && count(code, /\(/g) === count(code, /\)/g) && count(code, /\[/g) === count(code, /\]/g), `{${count(code, /\{/g)}/${count(code, /\}/g)} (${count(code, /\(/g)}/${count(code, /\)/g)} [${count(code, /\[/g)}/${count(code, /\]/g)}`);
ok('…and that count would notice one that did not', count(code.replace(/\}\s*$/, ''), /\{/g) !== count(code.replace(/\}\s*$/, ''), /\}/g));
ok('it uses nothing but UIKit and Capacitor', JSON.stringify((SOURCE.match(/^import \w+$/gm) || []).sort()) === '["import Capacitor","import UIKit"]');
{
  const proxy = path.join(MOBILE, 'node_modules', '@capacitor', 'ios', 'Capacitor', 'Capacitor', 'CAPApplicationDelegateProxy.swift');
  if (fs.existsSync(proxy)) {
    const p = fs.readFileSync(proxy, 'utf8');
    also('the installed Capacitor has the two proxy calls it makes, with those labels', /public class ApplicationDelegateProxy\b/.test(p) && /public static let shared = ApplicationDelegateProxy\(\)/.test(p)
       && /public func application\(_ app: UIApplication, open url: URL, options: \[UIApplication\.OpenURLOptionsKey: Any\] = \[:\]\) -> Bool/.test(p)
       && /public func application\(_ application: UIApplication, continue userActivity: NSUserActivity, restorationHandler: @escaping \(\[UIUserActivityRestoring\]\?\) -> Void\) -> Bool/.test(p));
    const appPlugin = path.join(MOBILE, 'node_modules', '@capacitor', 'app', 'ios', 'Sources', 'AppPlugin', 'AppPlugin.swift');
    also('…and its App plugin keeps a link until the page is listening', fs.existsSync(appPlugin) && count(fs.readFileSync(appPlugin, 'utf8'), /notifyListeners\("appUrlOpen", data: makeUrlOpenObject\(object\), retainUntilConsumed: true\)/g) === 2);
  } else console.log('  (the app\'s dependencies are not installed here: Capacitor\'s side of the two calls is not read)');
}

console.log('\nput into a freshly generated app delegate');
const first = scene.adopt(STOCK_DELEGATE, SOURCE);
ok('it is ours to add', first.state === 'ours');
ok('everything that was there is still there, untouched and first', first.text.startsWith(STOCK_DELEGATE));
ok('ONE SceneDelegate class, after it', count(first.text, /^class SceneDelegate\b/gm) === 1 && first.text.indexOf('class SceneDelegate') > first.text.indexOf('class AppDelegate'));
ok('between its two marker lines', first.text.includes(`\n${scene.BEGIN}\n`) && first.text.trimEnd().endsWith(scene.END) && first.text.indexOf(scene.BEGIN) < first.text.indexOf('class SceneDelegate') && first.text.indexOf('class SceneDelegate') < first.text.indexOf(scene.END));
ok('the imports are not repeated half-way down the file', count(first.text, /^import UIKit$/gm) === 1 && count(first.text, /^import Capacitor$/gm) === 1);
ok('the whole class went in', ['willConnectTo', 'openURLContexts', 'continue userActivity', 'ApplicationDelegateProxy.shared'].every(t => first.text.slice(first.text.indexOf(scene.BEGIN)).includes(t)));
ok('ios-scene finds the class', scene.sourceProblems([first.text]).length === 0 && scene.sourceProblems([STOCK_DELEGATE]).length === 1);

console.log('\nrun again');
ok('a second run changes nothing', scene.adopt(first.text, SOURCE).text === first.text);
ok('nor a third', scene.adopt(scene.adopt(first.text, SOURCE).text, SOURCE).text === first.text);
const edited = SOURCE.replace('var window: UIWindow?', 'var window: UIWindow?\n    var edited = true');
const second = scene.adopt(first.text, edited);
ok('a change to the source REPLACES the block, it does not add a second', count(second.text, /^class SceneDelegate\b/gm) === 1 && /var edited = true/.test(second.text) && second.text.startsWith(STOCK_DELEGATE));
ok('Windows line endings do not defeat it', scene.adopt(first.text.replace(/\n/g, '\r\n'), SOURCE).text === first.text);

console.log('\nother starting points');
const noImport = scene.adopt(STOCK_DELEGATE.replace('import Capacitor\n', ''), SOURCE);
ok('an app delegate that does not import Capacitor is made to', count(noImport.text, /^import Capacitor$/gm) === 1 && noImport.text.indexOf('import Capacitor') < noImport.text.indexOf('class AppDelegate'));
const own = 'import UIKit\n\nclass SceneDelegate: UIResponder, UIWindowSceneDelegate {\n    var window: UIWindow?\n}\n';
const theirs = scene.adopt(first.text, SOURCE, [own]);
ok('a project with its OWN scene delegate file is left with that one only', theirs.state === 'theirs' && !scene.hasSceneDelegate(theirs.text) && theirs.text === STOCK_DELEGATE, 'two classes of one name do not compile');
ok('…and one declared in the app delegate itself is not doubled', (() => { const r = scene.adopt(STOCK_DELEGATE + '\n' + own.replace('import UIKit\n\n', ''), SOURCE); return r.state === 'theirs' && count(r.text, /^class SceneDelegate\b/gm) === 1; })());
ok('two of them is reported as the thing that will not compile', scene.sourceProblems([first.text, own]).some(p => /will not compile/.test(p)));
ok('a comment that mentions the class is not the class', !scene.hasSceneDelegate('// class SceneDelegate goes here\n') && scene.hasSceneDelegate('final class SceneDelegate: UIResponder {}') && scene.hasSceneDelegate('    public class SceneDelegate: NSObject {}'));
let threw = null; try { scene.block('import UIKit\n// nothing here\n'); } catch (e) { threw = e; }
ok('a source file with no class in it is refused, not appended', !!threw);

console.log('\nthe real apply:ios, on a project as `cap add ios` makes it');
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'svc-ios-scene-'));
  const m = path.join(dir, 'mobile');
  for (const d of ['scripts', 'ios-config']) fs.cpSync(path.join(MOBILE, d), path.join(m, d), { recursive: true });
  for (const f of ['version.json', 'capacitor.config.json', 'package.json']) fs.copyFileSync(path.join(MOBILE, f), path.join(m, f));
  const app = path.join(m, 'ios', 'App', 'App');
  fs.mkdirSync(app, { recursive: true });
  fs.mkdirSync(path.join(m, 'ios', 'App', 'App.xcodeproj'), { recursive: true });
  fs.writeFileSync(path.join(app, 'Info.plist'), STOCK_PLIST);
  fs.writeFileSync(path.join(app, 'AppDelegate.swift'), STOCK_DELEGATE);
  fs.writeFileSync(path.join(m, 'ios', 'App', 'App.xcodeproj', 'project.pbxproj'), PBXPROJ);
  const apply = () => spawnSync(process.execPath, [path.join(m, 'scripts', 'apply-ios-config.js'), '--no-pods'], { encoding: 'utf8' });
  const check = () => spawnSync(process.execPath, [path.join(m, 'scripts', 'check-ios-config.js')], { encoding: 'utf8' });
  const delegate = () => fs.readFileSync(path.join(app, 'AppDelegate.swift'), 'utf8');
  const sceneLines = r => (r.stdout + r.stderr).split('\n').filter(l => /MISMATCH/.test(l) && /Scene|scene|WKAppBound/.test(l));

  const before = check();
  ok('BEFORE: check:ios refuses the project as generated, and says the app would be stopped at launch', before.status === 1 && sceneLines(before).some(l => /stopped at launch/.test(l)), (before.stdout + before.stderr).slice(-300));

  const a1 = apply();
  ok('apply:ios runs', a1.status === 0, (a1.stdout + a1.stderr).slice(-400));
  ok('IT WRITES THE SCENE DELEGATE INTO THE APP DELEGATE', delegate() === first.text && /SceneDelegate written into AppDelegate\.swift/.test(a1.stdout), a1.stdout.slice(0, 400));
  const prj = parsePlist(fs.readFileSync(path.join(app, 'Info.plist'), 'utf8'));
  ok('AND THE PROJECT\'S Info.plist NOW HAS THE MANIFEST', !!prj.UIApplicationSceneManifest && prj.UIApplicationSceneManifest.UISceneConfigurations.UIWindowSceneSessionRoleApplication[0].UISceneDelegateClassName === '$(PRODUCT_MODULE_NAME).SceneDelegate');
  ok('…at this release\'s version', prj.CFBundleShortVersionString === JSON.parse(read('version.json')).versionName && prj.CFBundleVersion === String(JSON.parse(read('version.json')).iosBuildNumber));
  ok('the class the plist names is the class the Swift declares', scene.delegateClass(fs.readFileSync(path.join(app, 'Info.plist'), 'utf8')).split('.').pop() === (delegate().match(/^class (\w+): UIResponder, UIWindowSceneDelegate/m) || [])[1]);

  const after = check();
  ok('AFTER: check:ios has no complaint about the scene', sceneLines(after).length === 0, sceneLines(after).join(' | '));

  const a2 = apply();
  ok('a second apply:ios changes neither file', a2.status === 0 && delegate() === first.text && !/SceneDelegate written/.test(a2.stdout));

  /* The class taken out again by hand — the state of build 96 with a
     corrected plist. */
  fs.writeFileSync(path.join(app, 'AppDelegate.swift'), STOCK_DELEGATE);
  const half = check();
  ok('the manifest without the class is refused by check:ios', half.status === 1 && sceneLines(half).some(l => /declares the SceneDelegate class/.test(l)), sceneLines(half).join(' | '));
  apply();
  fs.writeFileSync(path.join(app, 'Info.plist'), STOCK_PLIST.replace('$(PRODUCT_BUNDLE_IDENTIFIER)', 'co.za.svcapital.app'));
  const other = check();
  ok('…and the class without the manifest', other.status === 1 && sceneLines(other).some(l => /no UIApplicationSceneManifest/.test(l)), sceneLines(other).join(' | '));
  apply();

  /* A Swift file holding the class that the project does not compile. */
  fs.writeFileSync(path.join(app, 'AppDelegate.swift'), STOCK_DELEGATE);
  fs.writeFileSync(path.join(app, 'Scene.swift'), 'import UIKit\nclass SceneDelegate: UIResponder, UIWindowSceneDelegate { var window: UIWindow? }\n');
  const loose = check();
  ok('a scene delegate in a file the project does not list is refused', loose.status === 1 && sceneLines(loose).some(l => /Scene\.swift/.test(l) && /not compiled/.test(l)), sceneLines(loose).join(' | '));
  const a3 = apply();
  ok('…and apply:ios does not add a second beside it', a3.status === 0 && !scene.hasSceneDelegate(delegate()) && /its own SceneDelegate/.test(a3.stdout));
  fs.rmSync(path.join(app, 'Scene.swift'));

  fs.rmSync(path.join(app, 'AppDelegate.swift'));
  const a4 = apply();
  ok('with no app delegate to write into, apply:ios stops instead of reporting success', a4.status !== 0 && /AppDelegate\.swift is missing/.test(a4.stderr), (a4.stdout + a4.stderr).slice(-200));

  fs.rmSync(dir, { recursive: true, force: true });
}

console.log('\nand it stays that way');
const APPLY = read('scripts/apply-ios-config.js'), CHECK = read('scripts/check-ios-config.js');
ok('apply:ios writes the class through ios-scene, after the plist is copied', /scene\.adopt\(before, fs\.readFileSync\(SCENE_SOURCE, 'utf8'\), others\)/.test(APPLY) && APPLY.indexOf("for (const name of ['Info.plist'") < APPLY.indexOf('scene.adopt('));
ok('…and stops if what it leaves behind is still wrong', /if \(wrong\.length\) die\(/.test(APPLY));
ok('check:ios reads the project\'s plist and its Swift', /scene\.plistProblems\(prj\)/.test(CHECK) && /scene\.sourceProblems\(/.test(CHECK));
const scripts = JSON.parse(read('package.json')).scripts;
ok('open:ios and run:ios both run apply:ios and then check:ios before Xcode', ['open:ios', 'run:ios'].every(n => /npm run apply:ios/.test(scripts[n]) && scripts[n].lastIndexOf('npm run apply:ios') < scripts[n].indexOf('check-ios-config.js')));
const NOTES = read('RELEASE-5.5.md');
ok('the release notes say a phone is the test, not the simulator', /simulator/i.test(NOTES) && /on a phone|real phone|TestFlight/i.test(NOTES));
const CLAUDE = fs.readFileSync(path.join(MOBILE, '..', 'CLAUDE.md'), 'utf8');
ok('CLAUDE.md says so too, and names the scene life cycle', /UIScene|scene life cycle/i.test(CLAUDE) && /simulator/i.test(CLAUDE.slice(CLAUDE.indexOf('## The Xcode project'), CLAUDE.indexOf('## Two-Factor Secrets'))));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
