// devflow-web-widget-rev: 13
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


/// R.276 fast lane: reads the relay's event stream (~/.devflow/relay.json) and hands each sealed payload to the page, which opens it.
/// No parsing or decryption here. Reconnects after any failure; the git feed (snapshot.json) keeps working as the fallback.
final class RelayReader: NSObject, URLSessionDataDelegate {
    let url: URL
    let onPayload: (String) -> Void
    var buffer = Data()
    var fails = 0
    var session: URLSession!
    init(url: URL, onPayload: @escaping (String) -> Void) {
        self.url = url
        self.onPayload = onPayload
        super.init()
        let cfg = URLSessionConfiguration.ephemeral
        cfg.timeoutIntervalForRequest = 3600
        cfg.timeoutIntervalForResource = 86400
        session = URLSession(configuration: cfg, delegate: self, delegateQueue: OperationQueue.main)
    }
    func start() {
        buffer = Data()
        var req = URLRequest(url: url)
        req.setValue("text/event-stream", forHTTPHeaderField: "Accept")
        session.dataTask(with: req).resume()
    }
    func urlSession(_ s: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        fails = 0
        buffer.append(contentsOf: data.filter { $0 != 13 }) // CRLF streams: drop CR so the blank-line split below still works
        try? "\(Int(Date().timeIntervalSince1970)) bytes \(data.count)".write(toFile: NSHomeDirectory() + "/.devflow/web/relay.txt", atomically: true, encoding: .utf8)
        let sep = Data("\n\n".utf8)
        while let r = buffer.range(of: sep) {
            let block = buffer.subdata(in: buffer.startIndex..<r.lowerBound)
            buffer.removeSubrange(buffer.startIndex..<r.upperBound)
            guard let text = String(data: block, encoding: .utf8) else { continue }
            for line in text.split(separator: "\n") where line.hasPrefix("data: ") { onPayload(String(line.dropFirst(6))) }
        }
        if buffer.count > 4_000_000 { buffer = Data() } // a stream that never sends a separator must not grow forever
    }
    func urlSession(_ s: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        let line = "\(Int(Date().timeIntervalSince1970)) closed: \(error?.localizedDescription ?? "ended")"
        try? line.write(toFile: NSHomeDirectory() + "/.devflow/web/relay.txt", atomically: true, encoding: .utf8)
        fails += 1
        let wait = Double(min(30, 1 << min(fails - 1, 5))) // 1 s, then 2, 4 ... capped at 30 s while the relay is down
        DispatchQueue.main.asyncAfter(deadline: .now() + wait) { [weak self] in self?.start() }
    }
}

final class Shell: NSObject, NSApplicationDelegate, WKScriptMessageHandler, WKNavigationDelegate {
    var panel: Panel!
    var web: Web!
    var lastStamp: Date?
    // R.291: mini pill. The panel shrinks to a 58 pt pill unless the pointer is over it, the page holds it open (pin, sheet) or a QA shot is on.
    var collapsed = false
    var hold = false
    var loaded = false
    var leftAt: Date?
    var relay: RelayReader?
    var relayKey = ""
    let home = NSHomeDirectory()
    var pagePath: String { ProcessInfo.processInfo.environment["WIDGET_HTML"] ?? home + "/.devflow/web/widget.html" }

    func applicationDidFinishLaunching(_ n: Notification) {
        let cfg = WKWebViewConfiguration()
        cfg.userContentController.add(self, name: "widget")
        web = Web(frame: NSRect(x: 0, y: 0, width: 460, height: 900), configuration: cfg)
        web.setValue(false, forKey: "drawsBackground")
        web.navigationDelegate = self
        web.wantsLayer = true
        web.layer?.cornerRadius = 22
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
        // owner 04.12 (battery): coalescible timers, no 4 Hz poll
        for (every, work) in [(0.5, { [weak self] in self?.pump(); self?.qa(); self?.updateCollapse() }), (20.0, { [weak self] in self?.flushQueue() })] as [(Double, () -> Void)] {
            let t = Timer(timeInterval: every, repeats: true) { _ in work() }
            t.tolerance = max(0.1, every * 0.5)
            RunLoop.main.add(t, forMode: .common)
        }
        frontChanged()
        startRelay()
    }

    /// Reads ~/.devflow/relay.json (url, channel, readKey, key); no file or a bad one means the git feed alone.
    func startRelay() {
        guard let data = try? Data(contentsOf: URL(fileURLWithPath: home + "/.devflow/relay.json")),
              let cfg = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let base = cfg["url"] as? String, let channel = cfg["channel"] as? String,
              let read = cfg["readKey"] as? String, let key = cfg["key"] as? String,
              var comps = URLComponents(string: base + "/c/" + channel) else { return }
        comps.queryItems = [URLQueryItem(name: "k", value: read)]
        guard let url = comps.url else { return }
        relayKey = key
        relay = RelayReader(url: url) { [weak self] sealed in
            guard let self = self,
                  let lit = try? JSONSerialization.data(withJSONObject: [sealed], options: []),
                  let arr = String(data: lit, encoding: .utf8) else { return }
            self.web.evaluateJavaScript("window.widgetRelay && window.widgetRelay(\(arr)[0])", completionHandler: nil)
        }
        relay?.start()
    }

    /// The first snapshot used to arrive before the page had loaded and was dropped (the file's mtime never changed again): resend once the page is ready.
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { lastStamp = nil; loaded = true; sendRelayKey() }
    func sendRelayKey() {
        guard let lit = try? JSONSerialization.data(withJSONObject: [relayKey], options: []), let arr = String(data: lit, encoding: .utf8) else { return }
        web.evaluateJavaScript("window.widgetRelayKey && window.widgetRelayKey(\(arr)[0])", completionHandler: nil)
    }

    /// Forward the snapshot file to the page whenever it changes (poll of one mtime, no parsing in Swift).
    var lastBranchStamp = Date.distantPast
    func pump() {
        let path = home + "/.devflow/snapshot.json"
        let bpath = home + "/.devflow/branches.json"
        guard let attrs = try? FileManager.default.attributesOfItem(atPath: path), let stamp = attrs[.modificationDate] as? Date else { return }
        let bstamp = ((try? FileManager.default.attributesOfItem(atPath: bpath))?[.modificationDate] as? Date) ?? Date.distantPast
        if stamp == lastStamp && bstamp == lastBranchStamp { return }
        guard var obj = (try? Data(contentsOf: URL(fileURLWithPath: path))).flatMap({ try? JSONSerialization.jsonObject(with: $0) }) as? [String: Any] else { return }
        lastStamp = stamp
        lastBranchStamp = bstamp
        // the old widget's merged branch list (GitHub + local clone) replaces the published one, so both widgets show the same rows
        if let rows = (try? Data(contentsOf: URL(fileURLWithPath: bpath))).flatMap({ try? JSONSerialization.jsonObject(with: $0) }) as? [[String: Any]] { obj["branches"] = rows }
        guard let merged = try? JSONSerialization.data(withJSONObject: obj, options: []), let text = String(data: merged, encoding: .utf8) else { return }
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
        if cmd == "sweep" {
            // QA: every tab in both modes, one picture each (shots/web-sweep/<full|bento>-t<N>.png), same names as the old widget's sweep
            let tabs = ["Tasks", "In dev", "cpd", "Pipeline", "Old", "Waiting", "Activity"] // internal tab numbers of the old widget (3 Pipeline, 4 Old, 5 Waiting, 6 Activity)
            let sdir = dir + "/web-sweep"
            try? FileManager.default.createDirectory(atPath: sdir, withIntermediateDirectories: true)
            var jobs: [(String, String, String)] = []
            for mode in ["Full", "Bento"] { for (i, t) in tabs.enumerated() { jobs.append((t, mode, "\(mode.lowercased())-t\(i)")) } }
            func run(_ k: Int) {
                if k >= jobs.count { try? "\(Int(Date().timeIntervalSince1970)) done".write(toFile: sdir + "/done.txt", atomically: true, encoding: .utf8); return }
                let j = jobs[k]
                web.evaluateJavaScript("window.__go && window.__go('\(j.0)', '\(j.1)')") { _, _ in
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) {
                        self.web.takeSnapshot(with: nil) { image, _ in
                            if let img = image, let tiff = img.tiffRepresentation, let rep = NSBitmapImageRep(data: tiff), let png = rep.representation(using: .png, properties: [:]) {
                                try? png.write(to: URL(fileURLWithPath: sdir + "/" + j.2 + ".png"))
                            }
                            run(k + 1)
                        }
                    }
                }
            }
            run(0)
        } else if cmd.hasPrefix("js ") {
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

    // ---- Owner queue (same transport as the native widget): one commit on wf-state adds inbox/<task>/<id>.json; failures are retried.
    var pending: [[String: Any]] = []
    var flushing = false
    var clone: String { home + "/.devflow/wf-state" }

    func git(_ args: [String], input: String? = nil, env: [String: String] = [:]) -> (String, Int32) {
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/usr/bin/git")
        p.arguments = args
        p.currentDirectoryURL = URL(fileURLWithPath: clone)
        var e = ProcessInfo.processInfo.environment
        for (k, v) in env { e[k] = v }
        p.environment = e
        let out = Pipe()
        p.standardOutput = out
        p.standardError = Pipe()
        var inPipe: Pipe? = nil
        if input != nil { inPipe = Pipe(); p.standardInput = inPipe }
        do { try p.run() } catch { return ("", 127) }
        if let ip = inPipe, let text = input { ip.fileHandleForWriting.write(text.data(using: .utf8) ?? Data()); ip.fileHandleForWriting.closeFile() }
        let d = out.fileHandleForReading.readDataToEndOfFile()
        p.waitUntilExit()
        return (String(data: d, encoding: .utf8) ?? "", p.terminationStatus)
    }

    func pushInbox(_ op: [String: Any]) -> Bool {
        guard let id = op["id"] as? String, let task = op["task"] as? String,
              let data = try? JSONSerialization.data(withJSONObject: op), let json = String(data: data, encoding: .utf8) else { return true }
        let path = "inbox/" + task + "/" + id + ".json"
        let idx = NSTemporaryDirectory() + "devflow-web-inbox.index"
        let env = ["GIT_INDEX_FILE": idx, "GIT_AUTHOR_NAME": "Progress Widget", "GIT_AUTHOR_EMAIL": "widget@localhost", "GIT_COMMITTER_NAME": "Progress Widget", "GIT_COMMITTER_EMAIL": "widget@localhost"]
        let trim = CharacterSet.whitespacesAndNewlines
        for _ in 0..<3 {
            _ = git(["fetch", "-q", "origin", "+refs/heads/wf-state:refs/remotes/origin/wf-state"])
            let parent = git(["rev-parse", "refs/remotes/origin/wf-state"]).0.trimmingCharacters(in: trim)
            if parent.isEmpty { return false }
            try? FileManager.default.removeItem(atPath: idx)
            if git(["read-tree", parent], env: env).1 != 0 { return false }
            let blob = git(["hash-object", "-w", "--stdin"], input: json + "\n", env: env).0.trimmingCharacters(in: trim)
            if blob.isEmpty { return false }
            if git(["update-index", "--add", "--cacheinfo", "100644," + blob + "," + path], env: env).1 != 0 { return false }
            let tree = git(["write-tree"], env: env).0.trimmingCharacters(in: trim)
            if tree.isEmpty { return false }
            let commit = git(["commit-tree", tree, "-p", parent, "-m", "widget queue: " + (op["op"] as? String ?? "") + " " + id], env: env).0.trimmingCharacters(in: trim)
            if commit.isEmpty { return false }
            if git(["push", "-q", "origin", commit + ":refs/heads/wf-state"], env: env).1 == 0 { return true }
        }
        return false
    }

    func queueOp(_ d: [String: Any]) {
        let id = "w" + String(Int(Date().timeIntervalSince1970 * 1000), radix: 36) + String(Int.random(in: 0..<1296), radix: 36)
        var body: [String: Any] = ["v": 1, "id": id, "op": d["op"] as? String ?? "enqueue", "task": d["task"] as? String ?? "", "ts": Date().timeIntervalSince1970 * 1000]
        if let t = d["text"] as? String, !t.isEmpty { body["text"] = t }
        if let t = d["stage"] as? String, !t.isEmpty { body["stage"] = t }
        if let t = d["item"] as? String, !t.isEmpty { body[(body["op"] as? String) == "answer" ? "question" : "item"] = t }
        pending.append(body)
        flushQueue()
    }

    func flushQueue() {
        if flushing || pending.isEmpty { return }
        flushing = true
        let todo = pending
        DispatchQueue.global().async {
            var sent = 0
            for op in todo { if self.pushInbox(op) { sent += 1 } else { break } }
            DispatchQueue.main.async {
                self.pending.removeFirst(sent)
                self.flushing = false
                let msg = self.pending.isEmpty ? "" : "Not sent, no connection. Retrying\u{2026}"
                self.web.evaluateJavaScript("window.widgetQueueStatus && window.widgetQueueStatus(\(sent), \"\(msg)\")", completionHandler: nil)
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
        case "queue-op": queueOp(d)
        case "hold": hold = (d["on"] as? Bool) ?? false
        case "restart":
            // owner 06.12: Restart only closed the widget. Start a fresh copy of this binary a second after this process is gone, then quit.
            let p = Process()
            p.executableURL = URL(fileURLWithPath: "/bin/sh")
            p.arguments = ["-c", "sleep 1; nohup \"$0\" >/dev/null 2>&1 &", CommandLine.arguments[0]]
            try? p.run()
            NSApp.terminate(nil)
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
        let h = collapsed ? CGFloat(58) : min(954, f.height - 40)
        let w: CGFloat = collapsed ? 340 : 460
        panel.setFrame(NSRect(x: f.maxX - w - 16, y: f.maxY - h - 16, width: w, height: h), display: true)
    }

    /// Open while the pointer is over the panel (with a short grace period), pinned, a sheet is open, a QA shot is on, or the page has not loaded.
    func updateCollapse() {
        let over = panel.isVisible && panel.frame.insetBy(dx: -6, dy: -6).contains(NSEvent.mouseLocation)
        let shot = FileManager.default.fileExists(atPath: home + "/.devflow/shot-on")
        var wantOpen = over || hold || shot || !loaded
        if wantOpen { leftAt = nil }
        else if !collapsed {
            if leftAt == nil { leftAt = Date() }
            if Date().timeIntervalSince(leftAt!) < 0.6 { wantOpen = true }
        }
        let want = !wantOpen
        if want == collapsed { return }
        collapsed = want
        place()
        web.evaluateJavaScript("window.widgetCollapsed && window.widgetCollapsed(\(want))", completionHandler: nil)
    }
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let shell = Shell()
app.delegate = shell
app.run()
