// devflow-web-widget-rev: 4
// Thin native shell for the TypeScript widget UI (R.265, H.2/H.4).
// Native: panel level, Spaces, focus tracking, Claude's screen, URL opening, pasteboard.
// Everything visible is devflow/widget-web/dist/widget.html. Snapshot feed: ~/.devflow/snapshot.json (written by the transport
// adapters: git fetch of wf-state, or the relay subscriber); the shell only watches that file and forwards its text to the page.
// Build on the Mac: swiftc -O -o web-widget devflow/native/WebWidget.swift -framework Cocoa -framework WebKit
import Cocoa
import WebKit

/// Key-capable panel and first-click web view: wheel scrolling and the first click reach the page even though the widget never activates the app.
final class Panel: NSPanel { override var canBecomeKey: Bool { true } }
final class Web: WKWebView { override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true } }

final class Shell: NSObject, NSApplicationDelegate, WKScriptMessageHandler, WKNavigationDelegate {
    var panel: Panel!
    var web: Web!
    var lastStamp: Date?
    let home = NSHomeDirectory()
    var pagePath: String { ProcessInfo.processInfo.environment["WIDGET_HTML"] ?? home + "/.devflow/web/widget.html" }

    func applicationDidFinishLaunching(_ n: Notification) {
        let cfg = WKWebViewConfiguration()
        cfg.userContentController.add(self, name: "widget")
        web = Web(frame: NSRect(x: 0, y: 0, width: 460, height: 900), configuration: cfg)
        web.setValue(false, forKey: "drawsBackground")
        web.navigationDelegate = self
        web.wantsLayer = true
        web.layer?.cornerRadius = 28
        web.layer?.masksToBounds = true
        panel = Panel(contentRect: web.frame, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        panel.level = .statusBar
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = true
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        panel.contentView = web
        let url = URL(fileURLWithPath: pagePath)
        web.loadFileURL(url, allowingReadAccessTo: url.deletingLastPathComponent())
        for name in [NSWorkspace.didActivateApplicationNotification, NSWorkspace.activeSpaceDidChangeNotification] {
            NSWorkspace.shared.notificationCenter.addObserver(self, selector: #selector(frontChanged), name: name, object: nil)
        }
        Timer.scheduledTimer(withTimeInterval: 0.25, repeats: true) { [weak self] _ in self?.pump(); self?.qa() }
        frontChanged()
    }

    /// The first snapshot used to arrive before the page had loaded and was dropped (the file's mtime never changed again): resend once the page is ready.
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { lastStamp = nil }

    /// Forward the snapshot file to the page whenever it changes (poll of one mtime, no parsing in Swift).
    func pump() {
        let path = home + "/.devflow/snapshot.json"
        guard let attrs = try? FileManager.default.attributesOfItem(atPath: path), let stamp = attrs[.modificationDate] as? Date, stamp != lastStamp,
              let text = try? String(contentsOfFile: path, encoding: .utf8) else { return }
        lastStamp = stamp
        // the JSON text is passed as a JS string literal built by JSONSerialization, never concatenated raw
        guard let lit = try? JSONSerialization.data(withJSONObject: [text], options: []), let arr = String(data: lit, encoding: .utf8) else { return }
        web.evaluateJavaScript("window.widgetUpdate && window.widgetUpdate(\(arr)[0])", completionHandler: nil)
    }

    /// QA channel (same idea as the old widget): ~/.devflow/web-cmd holds "shot" (picture of the panel -> shots/web.png) or "js <code>"
    /// (result -> shots/web-js.txt). It lets the page be inspected from the cloud without anyone touching a terminal.
    func qa() {
        let path = home + "/.devflow/web-cmd"
        guard let raw = try? String(contentsOfFile: path, encoding: .utf8) else { return }
        try? FileManager.default.removeItem(atPath: path)
        let dir = home + "/.devflow/shots"
        try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        let cmd = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if cmd.hasPrefix("js ") {
            web.evaluateJavaScript(String(cmd.dropFirst(3))) { result, error in
                let text = error.map { "ERR \($0)" } ?? "\(result ?? "nil")"
                try? text.write(toFile: dir + "/web-js.txt", atomically: true, encoding: .utf8)
            }
        } else {
            web.takeSnapshot(with: nil) { image, _ in
                guard let img = image, let tiff = img.tiffRepresentation, let rep = NSBitmapImageRep(data: tiff),
                      let png = rep.representation(using: .png, properties: [:]) else { return }
                try? png.write(to: URL(fileURLWithPath: dir + "/web.png"))
                try? "\(Int(Date().timeIntervalSince1970)) shot".write(toFile: dir + "/web.txt", atomically: true, encoding: .utf8)
            }
        }
    }

    func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) {
        guard let d = m.body as? [String: Any], let type = d["type"] as? String else { return }
        switch type {
        case "open-url":
            if let s = d["url"] as? String, s.hasPrefix("https://"), let u = URL(string: s) { NSWorkspace.shared.open(u) }
        case "copy-prompt":
            if let t = d["text"] as? String { NSPasteboard.general.clearContents(); NSPasteboard.general.setString(t, forType: .string) }
        case "activate-claude":
            NSWorkspace.shared.runningApplications.first { ($0.localizedName ?? "").lowercased() == "claude" }?.activate(options: [])
        default: break
        }
    }

    @objc func frontChanged() {
        let app = NSWorkspace.shared.frontmostApplication
        let name = (app?.localizedName ?? "").lowercased()
        let id = (app?.bundleIdentifier ?? "").lowercased()
        let isClaude = id.contains("claude") || id.contains("anthropic") || name.contains("claude")
        let isSelf = app?.processIdentifier == ProcessInfo.processInfo.processIdentifier
        if isClaude || isSelf { place(); panel.orderFrontRegardless() } else { panel.orderOut(nil) }
    }

    /// The screen that holds Claude's window (NSScreen.main follows this app's key window and is wrong for an accessory app).
    func claudeScreen() -> NSScreen? {
        guard let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else { return nil }
        let primaryH = NSScreen.screens.first?.frame.height ?? 0
        for w in list {
            let owner = (w[kCGWindowOwnerName as String] as? String ?? "").lowercased()
            guard owner.contains("claude"), (w[kCGWindowLayer as String] as? Int) == 0,
                  let bd = w[kCGWindowBounds as String] as? NSDictionary,
                  let r = CGRect(dictionaryRepresentation: bd as CFDictionary), r.width > 200, r.height > 200 else { continue }
            let p = NSPoint(x: r.midX, y: primaryH - r.midY)
            if let s = NSScreen.screens.first(where: { $0.frame.contains(p) }) { return s }
        }
        return nil
    }

    func place() {
        guard let s = claudeScreen() ?? NSScreen.main else { return }
        let f = s.visibleFrame
        let h = min(900, f.height - 40)
        panel.setFrame(NSRect(x: f.maxX - 460 - 16, y: f.maxY - h - 16, width: 460, height: h), display: true)
    }
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let shell = Shell()
app.delegate = shell
app.run()
