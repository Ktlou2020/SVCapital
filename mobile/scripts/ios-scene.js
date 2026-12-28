'use strict';
/* The UIScene life cycle, put into a generated Xcode project.
 *
 * WHAT WENT WRONG (23 December 2026, build 96, the first built with Xcode 27):
 *
 *   The app opened in the simulator. On a phone the icon opened to a black
 *   screen and the app was gone again in a third of a second, every time.
 *
 * An app built against the iOS 27 SDK must adopt the UIScene life cycle —
 * a UIApplicationSceneManifest in Info.plist and a scene delegate — or the
 * system stops it as it launches ("UIScene life cycle is required for apps
 * built with this SDK"; Apple's note is TN3187). The simulator does not
 * enforce it. Capacitor's template gained a scene delegate in 8.5; this app
 * is on 6, whose template has neither half, and mobile/ios/ is regenerated
 * from that template.
 *
 * So both halves are ours to put in, every time, like the Info.plist:
 *
 *   Info.plist          carries the manifest (ios-config's copy has it)
 *   AppDelegate.swift   is given the SceneDelegate class, appended between
 *                       two marker lines. APPENDED to a file the project
 *                       already compiles, rather than added as a new file,
 *                       because a new file is not built until the project
 *                       lists it — the mistake PrivacyInfo.xcprivacy was.
 *
 * Text in, text out, so all of it can be checked without a Mac.
 */

const BEGIN = '// svc: scene lifecycle (written by `npm run apply:ios` from ios-config/App/App/SceneDelegate.swift; edit that file, not this block)';
const END   = '// svc: end scene lifecycle';
const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const OURS = new RegExp(`\\n*^${esc(BEGIN.slice(0, BEGIN.indexOf(' (')))}[^\\n]*\\n[\\s\\S]*?^${esc(END)}[ \\t]*\\n?`, 'm');

const hasSceneDelegate = swift => /^\s*(?:(?:public|internal|final|open|@objc(?:\([^)]*\))?)\s+)*class\s+SceneDelegate\b/m.test(String(swift));

/* The class as it goes into AppDelegate.swift: the file's own imports are
   dropped (the app delegate has them, and adopt() makes sure of Capacitor). */
function block(source) {
  const body = String(source).replace(/\r\n/g, '\n').split('\n').filter(l => !/^import\s+\w+\s*$/.test(l)).join('\n').trim();
  if (!hasSceneDelegate(body)) throw new Error('ios-config/App/App/SceneDelegate.swift declares no SceneDelegate class');
  return `${BEGIN}\n${body}\n${END}\n`;
}

/* AppDelegate.swift as it should be. `others` is the text of every other
   Swift file in the app's folder: if one of them — or the app delegate
   itself, outside our block — already declares a SceneDelegate (a later
   Capacitor template does), ours is taken out and theirs is left to it;
   two classes of one name do not compile. Running it on its own output
   changes nothing. */
function adopt(appDelegate, source, others = []) {
  let text = String(appDelegate).replace(/\r\n/g, '\n');
  while (OURS.test(text)) text = text.replace(OURS, '\n');
  text = text.replace(/\s*$/, '\n');
  if (hasSceneDelegate(text) || others.some(hasSceneDelegate)) return { text, state: 'theirs' };
  if (!/^import\s+Capacitor\s*$/m.test(text)) {
    const first = text.match(/^import\s+\w+\s*\n/m);
    text = first ? text.slice(0, first.index + first[0].length) + 'import Capacitor\n' + text.slice(first.index + first[0].length)
                 : 'import UIKit\nimport Capacitor\n' + text;
  }
  return { text: `${text}\n${block(source)}`, state: 'ours' };
}

/* The scene delegate's class name as Info.plist gives it, or null. */
function delegateClass(plist) {
  const p = String(plist);
  if (!/<key>UIApplicationSceneManifest<\/key>/.test(p)) return null;
  const m = p.match(/<key>UISceneDelegateClassName<\/key>\s*<string>([^<]*)<\/string>/);
  return m ? m[1].trim() : null;
}

/* What is wrong with an Info.plist, for apply:ios and check:ios. */
function plistProblems(plist) {
  const p = String(plist).replace(/<!--[\s\S]*?-->/g, '');
  const out = [];
  if (!/<key>UIApplicationSceneManifest<\/key>/.test(p)) {
    out.push('Info.plist has no UIApplicationSceneManifest — built with Xcode 27 the app is stopped at launch on a phone (and still opens in the simulator)');
    return out;
  }
  const cls = delegateClass(p);
  if (!cls) out.push('Info.plist\'s scene manifest names no UISceneDelegateClassName');
  else if (!/^(\$\(PRODUCT_MODULE_NAME\)|[A-Za-z_]\w*)\.SceneDelegate$/.test(cls)) out.push(`Info.plist names the scene delegate "${cls}" — expected $(PRODUCT_MODULE_NAME).SceneDelegate`);
  if (!/<key>UIWindowSceneSessionRoleApplication<\/key>/.test(p)) out.push('Info.plist\'s scene manifest has no UIWindowSceneSessionRoleApplication configuration');
  const main  = (p.match(/<key>UIMainStoryboardFile<\/key>\s*<string>([^<]*)<\/string>/) || [])[1];
  const scene = (p.match(/<key>UISceneStoryboardFile<\/key>\s*<string>([^<]*)<\/string>/) || [])[1];
  if (!scene) out.push('Info.plist\'s scene manifest names no UISceneStoryboardFile — the scene would open with no window');
  else if (main && scene !== main) out.push(`Info.plist: the scene opens storyboard "${scene}" but the app's is "${main}"`);
  /* Present with limitsNavigationsToAppBoundDomains off (capacitor.config),
     this key stops WebKit injecting script into the page, which is how every
     Capacitor plugin talks to it. */
  if (/<key>WKAppBoundDomains<\/key>/.test(p)) out.push('Info.plist declares WKAppBoundDomains — with that key WebKit refuses the script injection every Capacitor plugin depends on');
  return out;
}

/* What is wrong with the Swift in the app's folder. */
function sourceProblems(swiftFiles) {
  const n = swiftFiles.filter(hasSceneDelegate).length;
  if (n === 0) return ['no Swift file in ios/App/App declares the SceneDelegate class Info.plist names — the app would be stopped at launch. Run `npm run apply:ios`.'];
  if (n > 1) return [`${n} Swift files declare a SceneDelegate class — it will not compile. Run \`npm run apply:ios\`, which withdraws ours when the project has its own.`];
  return [];
}

module.exports = { adopt, block, plistProblems, sourceProblems, delegateClass, hasSceneDelegate, BEGIN, END };
