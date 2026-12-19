// Build with the measured revision's native shell. Use a fresh nonpersistent
// WebKit data store and never open an installed app or a user project.
import AppKit
import WebKit

@main struct ModelWindow {
    // Test-only process lookup, as in tests/macos-workbench-recovery.swift.
    // A missing selector leaves RSS unavailable. Never ship this in the app.
    @MainActor static func webContentPID(_ view: WKWebView) -> pid_t? {
        let selector = NSSelectorFromString("_webProcessIdentifier")
        guard view.responds(to: selector), let implementation = view.method(for: selector) else { return nil }
        let call = unsafeBitCast(implementation, to: (@convention(c) (AnyObject, Selector) -> pid_t).self)
        let pid = call(view, selector)
        return pid > 1 ? pid : nil
    }

    @MainActor static func main() {
        guard CommandLine.arguments.count == 2,
              let url = URL(string: CommandLine.arguments[1]),
              url.scheme == "http", url.host == "127.0.0.1", url.port != nil else { exit(2) }
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        let host = NativeWorkbench(url: url, autosaveName: nil, dataStore: .nonPersistent())
        host.window.title = "Arachne — 视口刷新测试"
        host.window.makeKeyAndOrderFront(nil)
        print(host.window.screen?.maximumFramesPerSecond ?? 0)
        fflush(stdout)
        Timer.scheduledTimer(withTimeInterval: 0.1, repeats: true) { timer in
            MainActor.assumeIsolated {
                guard let view = host.window.contentView as? WKWebView,
                      view.url?.host == url.host, let pid = webContentPID(view) else { return }
                print("content \(pid)")
                fflush(stdout)
                timer.invalidate()
            }
        }
        DispatchQueue.main.asyncAfter(deadline: .now()+70) { exit(3) }
        withExtendedLifetime(host) { app.run() }
    }
}
