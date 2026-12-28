import UIKit
import Capacitor

// The scene delegate an app built with Xcode 27 must have.
//
// An app built against the iOS 27 SDK that does not adopt the UIScene life
// cycle is stopped by the system as it launches: on a phone the icon opens
// to a black screen and the app is gone again in a third of a second. The
// simulator does not enforce it, so the same build opens there. That is
// build 96.
//
// Info.plist names this class (UIApplicationSceneManifest) and the Main
// storyboard; UIKit builds the window from the storyboard and hands it to
// `window` before `willConnectTo` is called, so nothing here creates one.
//
// `npm run apply:ios` writes this into AppDelegate.swift, which the project
// already compiles. Edit it here, not there.
class SceneDelegate: UIResponder, UIWindowSceneDelegate {

    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard scene is UIWindowScene else { return }

        // Code that still asks the app delegate for the window gets this one.
        if let appDelegate = UIApplication.shared.delegate as? NSObject,
           appDelegate.responds(to: NSSelectorFromString("setWindow:")) {
            appDelegate.setValue(window, forKey: "window")
        }

        // A link that STARTED the app arrives here and nowhere else. The
        // plugins that listen for it are not loaded until the window is up,
        // so it is handed on after this call returns.
        let urlContexts = connectionOptions.urlContexts
        let userActivities = connectionOptions.userActivities
        if urlContexts.isEmpty && userActivities.isEmpty { return }
        DispatchQueue.main.async {
            if !urlContexts.isEmpty {
                self.scene(scene, openURLContexts: urlContexts)
            }
            for userActivity in userActivities {
                self.scene(scene, continue: userActivity)
            }
        }
    }

    // With a scene, links come here instead of to the app delegate. Capacitor
    // 6 only listens at the app delegate's proxy, so each is passed to it.
    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        for context in URLContexts {
            var options: [UIApplication.OpenURLOptionsKey: Any] = [:]
            if let sourceApplication = context.options.sourceApplication {
                options[.sourceApplication] = sourceApplication
            }
            if let annotation = context.options.annotation {
                options[.annotation] = annotation
            }
            options[.openInPlace] = context.options.openInPlace
            _ = ApplicationDelegateProxy.shared.application(UIApplication.shared, open: context.url, options: options)
        }
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        _ = ApplicationDelegateProxy.shared.application(UIApplication.shared, continue: userActivity, restorationHandler: { _ in })
    }
}
