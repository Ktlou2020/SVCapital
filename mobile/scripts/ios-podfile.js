'use strict';
/* The Podfile, edited so that every pod is built for the iOS version the app
 * is.
 *
 * WHAT WENT WRONG (21 December 2026, the first build of 5.4 on Xcode 27):
 *
 *   Pods.xcodeproj: error: The iOS Simulator deployment target
 *   'IPHONEOS_DEPLOYMENT_TARGET' is set to 13.0, but the range of supported
 *   deployment target versions is 15.0 to 27.3.x.
 *
 * — eleven times, once for each pod, and nothing built.
 *
 * The app target was already 15.0. The pods were not, although apply:ios had
 * "pinned" them: it did so by APPENDING a post_install block to the Podfile,
 * and the Podfile Capacitor generates already has one. CocoaPods refuses a
 * Podfile with two —
 *
 *   [!] Invalid `Podfile` file: Specifying multiple `post_install` hooks is
 *   unsupported.
 *
 * — so `pod install` failed from then on, the Pods project stayed exactly as
 * it was first generated (13.0, and missing the two plugins added since),
 * and the script that broke it printed "Podfile → iOS 15.0". On an older
 * Xcode a 13.0 pod is a warning, which is how it went unnoticed; Xcode 27
 * will not build below 15.
 *
 * So the pin goes INSIDE the hook that is there, and a Podfile that already
 * carries the broken second block is repaired by the same call. Pure text
 * in, text out, so it can be checked without a Mac.
 */

const MARK = '# svc: pin pod deployment targets';

function pinLines(target, installer = 'installer') {
  return [
    `  ${MARK}`,
    `  ${installer}.pods_project.targets.each do |t|`,
    `    t.build_configurations.each do |c|`,
    `      c.build_settings['IPHONEOS_DEPLOYMENT_TARGET'] = '${target}'`,
    `    end`,
    `  end`,
  ].join('\n');
}

/* The block apply:ios used to append: the marker at the start of a line,
   then a whole post_install of its own. */
const APPENDED = new RegExp(
  `\\n*^${MARK}\\npost_install do \\|\\w+\\|\\n(?:[ \\t]+.*\\n)*end\\n?`, 'm');
/* The pin where it belongs, indented, inside a hook. */
const INSIDE = new RegExp(
  `^[ \\t]+${MARK}\\n[ \\t]+\\w+\\.pods_project\\.targets\\.each do \\|t\\|\\n[ \\t]+t\\.build_configurations\\.each do \\|c\\|\\n[ \\t]+c\\.build_settings\\['IPHONEOS_DEPLOYMENT_TARGET'\\] = '[0-9.]+'\\n[ \\t]+end\\n[ \\t]+end\\n`, 'm');

const hooks = text => (text.match(/^post_install do \|\w+\|/gm) || []).length;

/* ── The privacy manifest ────────────────────────────────────────────────
 * PrivacyInfo.xcprivacy says what the app collects. Copying it into
 * ios/App/App/ does not put it in the app: Xcode bundles only what the
 * project lists, and a project Capacitor has just generated lists nothing
 * of ours. It used to be added by hand in Xcode, once per machine, and
 * nothing said when it had not been.
 *
 * CocoaPods can do it: after it has wired the pods into the app's project
 * it runs `post_integrate`, with the project open. This adds the file to
 * the App target's resources if it is not there, and does nothing if it is.
 * ─────────────────────────────────────────────────────────────────────── */
const MANIFEST_MARK = '# svc: ship the privacy manifest';
const MANIFEST_HOOK = `${MANIFEST_MARK}
post_integrate do |installer|
  installer.aggregate_targets.map(&:user_project).uniq.each do |project|
    name = 'PrivacyInfo.xcprivacy'
    app = project.targets.find { |t| t.name == 'App' }
    group = project.main_group['App']
    next unless app && group && File.exist?(File.join(project.project_dir, 'App', name))
    ref = group.files.find { |f| f.path == name } || group.new_file(name)
    unless app.resources_build_phase.files_references.include?(ref)
      app.resources_build_phase.add_file_reference(ref)
    end
    project.save
  end
end
`;
const MANIFEST_BLOCK = new RegExp(`\\n*^${MANIFEST_MARK}\\npost_integrate do \\|\\w+\\|\\n(?:[ \\t]+.*\\n)*end\\n?`, 'm');
const integrateHooks = text => (text.match(/^post_integrate do \|\w+\|/gm) || []).length;

/* Returns the Podfile as it should be for `target` (e.g. "15.0"). Running it
   on its own output changes nothing. */
function pin(podfile, target) {
  if (!/^\d+(\.\d+)?$/.test(String(target))) throw new Error(`not an iOS version: ${target}`);
  let pod = String(podfile).replace(/\r\n/g, '\n');

  /* The platform line: what the app's own aggregate target is built for. */
  if (/^platform :ios/m.test(pod)) pod = pod.replace(/^platform :ios, ?'[0-9.]+'/m, `platform :ios, '${target}'`);
  else pod = `platform :ios, '${target}'\n` + pod;

  /* Take out whatever pin is there, in either form, then put one back. */
  while (APPENDED.test(pod)) pod = pod.replace(APPENDED, '\n');
  while (INSIDE.test(pod))   pod = pod.replace(INSIDE, '');
  pod = pod.replace(/\n{3,}/g, '\n\n').replace(/\s*$/, '\n');

  const open = pod.match(/^post_install do \|(\w+)\|\n/m);
  if (open) {
    /* First thing in the hook. Capacitor's own assertDeploymentTarget, which
       follows, only ever raises a target that is below 13, so the order
       does not matter to it. */
    const at = open.index + open[0].length;
    pod = pod.slice(0, at) + pinLines(target, open[1]) + '\n' + pod.slice(at);
  } else {
    pod += `\npost_install do |installer|\n${pinLines(target)}\nend\n`;
  }

  /* Ours is replaced whole, so a change to it here reaches a Podfile that
     has the old one. Somebody else's post_integrate is left alone — there
     can only be one, and check:ios says the manifest is then theirs to add. */
  while (MANIFEST_BLOCK.test(pod)) pod = pod.replace(MANIFEST_BLOCK, '\n');
  pod = pod.replace(/\n{3,}/g, '\n\n').replace(/\s*$/, '\n');
  if (integrateHooks(pod) === 0) pod += `\n${MANIFEST_HOOK}`;
  return pod;
}

/* What is wrong with a Podfile, for check:ios. Empty when nothing is. */
function problems(podfile, target) {
  const out = [];
  const pod = String(podfile);
  const n = hooks(pod);
  if (n > 1) out.push(`Podfile has ${n} post_install hooks — CocoaPods refuses more than one, so \`pod install\` fails and the pods are never rebuilt. Run \`npm run apply:ios\`.`);
  const m = pod.match(/^platform :ios, ?'([0-9.]+)'/m);
  if (!m) out.push('Podfile declares no `platform :ios` line');
  else if (target && m[1] !== String(target)) out.push(`Podfile platform is ${m[1]}, ios-config says ${target}`);
  if (!INSIDE.test(pod)) out.push('Podfile does not pin pod deployment targets inside its post_install hook — a pod built lower sets the minimum for the whole archive, and Xcode 27 will not build one below 15.0');
  else if (target && !pod.includes(`'IPHONEOS_DEPLOYMENT_TARGET'] = '${target}'`)) out.push(`Podfile pins pods to a version other than ${target}`);
  if (integrateHooks(pod) > 1) out.push('Podfile has more than one post_integrate hook — CocoaPods refuses that');
  else if (!pod.includes(MANIFEST_HOOK)) out.push('Podfile does not add the privacy manifest to the app — run `npm run apply:ios`');
  return out;
}

/* Deployment targets found in a generated Pods project, lowest first. This
   is what Xcode actually builds from: the Podfile can be right and this
   stale, if `pod install` has not run since. */
function builtTargets(pbxproj) {
  return [...new Set([...String(pbxproj).matchAll(/IPHONEOS_DEPLOYMENT_TARGET = ([0-9.]+);/g)].map(m => m[1]))]
    .sort((a, b) => parseFloat(a) - parseFloat(b));
}

/* What is wrong with the pods as INSTALLED, for check:ios. */
function builtProblems(pbxproj, target) {
  const low = builtTargets(pbxproj).filter(v => parseFloat(v) < parseFloat(target));
  return low.length
    ? [`the installed pods are built for iOS ${low.join(', ')}, below ${target} — Xcode will refuse them. Run \`npm run apply:ios\`, which runs \`pod install\`.`]
    : [];
}

module.exports = { pin, problems, builtTargets, builtProblems, hooks, integrateHooks, MARK, MANIFEST_MARK, MANIFEST_HOOK };
