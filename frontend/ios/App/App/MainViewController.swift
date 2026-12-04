import UIKit
import Capacitor

/// The app's bridge view controller, named in Main.storyboard in place of the stock
/// CAPBridgeViewController for one reason: to register the plugins that live in this target.
///
/// Capacitor 6+ no longer scans the Objective-C runtime for plugins. It registers only the
/// classes `cap sync` writes into `packageClassList` in capacitor.config.json, and `cap sync`
/// only knows about plugins that come from npm packages. A plugin compiled into the app
/// itself (Plugins/*.swift) is never on that list, so without this it is simply absent: the
/// JS call finds no native implementation and every guard in lib/native.js quietly reports
/// "unavailable". That is how Health and the Lock Screen rest timer shipped switched off
/// with no error anywhere.
class MainViewController: CAPBridgeViewController {
    override open func capacitorDidLoad() {
        bridge?.registerPluginInstance(HealthPlugin())
        bridge?.registerPluginInstance(RestTimerPlugin())
    }
}
