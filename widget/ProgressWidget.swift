import Cocoa

// devflow-widget-rev: 260
// Monotonic build number. Publishers and the self-updater never move to a lower one (stops another checkout rolling the widget back).
let widgetRev = 260
func revOf(_ src: String) -> Int {
    guard let r = src.range(of: "devflow-widget-rev: ") else { return 0 }
    return Int(src[r.upperBound...].prefix(while: { $0.isNumber })) ?? 0
}

struct Item { let id: String; let text: String; let status: String; let why: String; let evidence: String; let stage: String; let stale: Bool; var about = ""; var from = ""; var cid = ""; var na = false; var locked = false; var rechecking = false; var canvas = ""; var amends = ""; var lane = ""; var rerun = ""; var reverify = false; var approval = false; var paused = false; var pausedReason = "" }
struct Card { let task: String; let pct: Int; let done: Int; let total: Int; let eta: String; let now: String; let items: [Item]; let at: Double; let source: String; let branch: String; var title = ""; var blurb = ""; var nextKind = ""; var nextLabel = ""; var nextPrompt = ""; var nextNote = ""; var nextStage = ""; var doingList: [(String, String, String)] = []; var questions: [Question] = []; var chat = ""; var doingPct: [Int] = []; var runDone = 0; var runTotal = 0; var runUp = ""; var nextPromptAll = ""; var nextLabelAll = "" }
struct Question { let id: String; let text: String; let status: String; var options: [String] = []; var answer = ""; var item = ""; var askedAt = 0.0 }
func parseQuestions(_ v: Any?) -> [Question] {
    ((v as? [[String: Any]]) ?? []).map { Question(id: str($0["id"]), text: str($0["text"]), status: str($0["status"]), options: ((($0["options"]) as? [String]) ?? []), answer: str($0["answer"]), item: str($0["item"]), askedAt: (($0["askedAt"] as? NSNumber)?.doubleValue ?? 0)) }
}
struct Branch { let name: String; let kind: String; let ahead: Int; let subject: String; let date: String; var blurb = "" }
struct Stage { let stage: String; let state: String; let detail: String; let url: String }
struct Prompt { let label: String; let text: String }
struct Snapshot { var cards: [Card] = []; var branches: [Branch] = []; var prompts: [Prompt] = []; var pipeline: [Stage] = []; var dashboard = ""; var repo = ""; var changes: [String] = []; var slowest: [String] = []; var summary = ""; var act: [Int] = []; var stalled = false; var running: [String] = []; var stallMin = 15; var lastMove = 0.0; var project = ""; var logo = ""; var logoLight = ""; var slowRows: [[String]] = []; var changeRows: [[String]] = []; var wdTs = 0.0 }

// Own clone of the wf-state branch, outside protected folders (Desktop/Documents).
let defaultClone = NSString(string: "~/.devflow/wf-state").expandingTildeInPath
// The project on screen: the first one lives in ~/.devflow/wf-state, every other one in ~/.devflow/projects/<name>.
var repo: String = {
    if let s = UserDefaults.standard.string(forKey: "devflow.project"), FileManager.default.fileExists(atPath: s + "/.git") { return s }
    return defaultClone
}()
var cloneCache: ([String], Date) = ([], Date.distantPast)
func projectClones() -> [String] {
    if Date().timeIntervalSince(cloneCache.1) < 5 { return cloneCache.0 }
    let fm = FileManager.default
    var out: [String] = [defaultClone]
    let base = NSHomeDirectory() + "/.devflow/projects"
    if let subs = try? fm.contentsOfDirectory(atPath: base) {
        for sub in subs.sorted() where fm.fileExists(atPath: base + "/" + sub + "/.git") { out.append(base + "/" + sub) }
    }
    cloneCache = (out, Date())
    return out
}
var projectNames: [String: String] = [:]
func projectLabel(_ clone: String) -> String {
    if let n = projectNames[clone], !n.isEmpty { return n }
    return clone == defaultClone ? "Project" : (clone as NSString).lastPathComponent
}
func projectDirFile(_ clone: String) -> String {
    if clone == defaultClone { return NSHomeDirectory() + "/.devflow/project-dir" }
    return NSHomeDirectory() + "/.devflow/projects/" + (clone as NSString).lastPathComponent + ".dir"
}
// The project's logo, when it publishes one; the widget looks every refresh, so a logo added later shows up by itself.
var currentLogo: NSImage? = nil
func gitData(_ args: [String]) -> Data {
    let p = Process()
    p.executableURL = URL(fileURLWithPath: "/usr/bin/git")
    p.arguments = args
    p.currentDirectoryURL = URL(fileURLWithPath: repo)
    let out = Pipe()
    p.standardOutput = out
    p.standardError = Pipe()
    do { try p.run() } catch { return Data() }
    let d = out.fileHandleForReading.readDataToEndOfFile()
    p.waitUntilExit()
    return d
}

func git(_ args: [String], in dir: String? = nil) -> String {
    let p = Process()
    p.executableURL = URL(fileURLWithPath: "/usr/bin/git")
    p.arguments = args
    p.currentDirectoryURL = URL(fileURLWithPath: dir ?? repo)
    let out = Pipe()
    p.standardOutput = out
    p.standardError = Pipe()
    var env = ProcessInfo.processInfo.environment
    env["GIT_TERMINAL_PROMPT"] = "0"  // never wait for a credential prompt
    p.environment = env
    do { try p.run() } catch { return "" }
    // a hung git (network, lock, prompt) must never freeze the snapshot loader: kill it after 60 s so the next poll retries
    let killer = DispatchWorkItem { if p.isRunning { p.terminate() } }
    DispatchQueue.global().asyncAfter(deadline: .now() + 60, execute: killer)
    let d = out.fileHandleForReading.readDataToEndOfFile()
    p.waitUntilExit()
    killer.cancel()
    return String(data: d, encoding: .utf8) ?? ""
}


// ---- Owner queue: operations typed in the widget wait in an outbox and are pushed to the wf-state branch (inbox/<task>/<id>.json).
let queueDefaultStage = "Development \u{00B7} Queue"
struct QueueOp: Codable { var id: String; var op: String; var task: String; var text: String; var stage: String; var item: String; var ts: Double; var pushed: Bool }
let outboxLock = NSLock()
/// A "Not needed" already sent from this widget that the snapshot has not confirmed yet.
func pendingNA(_ task: String, _ item: String) -> Bool {
    outboxLock.lock(); defer { outboxLock.unlock() }
    return outbox.contains { $0.op == "na" && $0.task == task && $0.item == item }
}
var outboxError = ""
func loadOutbox() -> [QueueOp] {
    guard let d = UserDefaults.standard.data(forKey: "devflow.outbox"), let o = try? JSONDecoder().decode([QueueOp].self, from: d) else { return [] }
    return o
}
var outbox: [QueueOp] = loadOutbox()
func saveOutbox() { if let d = try? JSONEncoder().encode(outbox) { UserDefaults.standard.set(d, forKey: "devflow.outbox") } }

func gitRun(_ args: [String], input: String? = nil, env: [String: String] = [:], in dir: String? = nil) -> (String, Int32) {
    let p = Process()
    p.executableURL = URL(fileURLWithPath: "/usr/bin/git")
    p.arguments = args
    p.currentDirectoryURL = URL(fileURLWithPath: dir ?? repo)
    var e = ProcessInfo.processInfo.environment
    for (k, v) in env { e[k] = v }
    p.environment = e
    let out = Pipe()
    p.standardOutput = out
    p.standardError = Pipe()
    var inPipe: Pipe? = nil
    if input != nil { inPipe = Pipe(); p.standardInput = inPipe }
    do { try p.run() } catch { return ("", 127) }
    if let ip = inPipe, let text = input {
        ip.fileHandleForWriting.write(text.data(using: .utf8) ?? Data())
        ip.fileHandleForWriting.closeFile()
    }
    let d = out.fileHandleForReading.readDataToEndOfFile()
    p.waitUntilExit()
    return (String(data: d, encoding: .utf8) ?? "", p.terminationStatus)
}

/// One commit on the wf-state branch that adds the inbox file; plumbing only, the clone's working tree is never touched.
func pushInbox(_ op: QueueOp) -> Bool {
    var body: [String: Any] = ["v": 1, "id": op.id, "op": op.op, "task": op.task, "ts": op.ts]
    if !op.text.isEmpty { body["text"] = op.text }
    if !op.stage.isEmpty { body["stage"] = op.stage }
    if !op.item.isEmpty { body[(op.op == "answer" || op.op == "dismiss") ? "question" : "item"] = op.item }
    guard let data = try? JSONSerialization.data(withJSONObject: body), let json = String(data: data, encoding: .utf8) else { return false }
    let path = "inbox/" + op.task + "/" + op.id + ".json"
    let idx = NSTemporaryDirectory() + "devflow-inbox.index"
    let env: [String: String] = ["GIT_INDEX_FILE": idx, "GIT_AUTHOR_NAME": "Progress Widget", "GIT_AUTHOR_EMAIL": "widget@localhost", "GIT_COMMITTER_NAME": "Progress Widget", "GIT_COMMITTER_EMAIL": "widget@localhost"]
    let trim = CharacterSet.whitespacesAndNewlines
    for _ in 0..<3 {
        _ = gitRun(["fetch", "-q", "origin", "+refs/heads/wf-state:refs/remotes/origin/wf-state"])
        let parent = gitRun(["rev-parse", "refs/remotes/origin/wf-state"]).0.trimmingCharacters(in: trim)
        if parent.isEmpty { return false }
        try? FileManager.default.removeItem(atPath: idx)
        if gitRun(["read-tree", parent], env: env).1 != 0 { return false }
        let blob = gitRun(["hash-object", "-w", "--stdin"], input: json + "\n", env: env).0.trimmingCharacters(in: trim)
        if blob.isEmpty { return false }
        if gitRun(["update-index", "--add", "--cacheinfo", "100644," + blob + "," + path], env: env).1 != 0 { return false }
        let tree = gitRun(["write-tree"], env: env).0.trimmingCharacters(in: trim)
        if tree.isEmpty { return false }
        let commit = gitRun(["commit-tree", tree, "-p", parent, "-m", "widget queue: " + op.op + " " + op.id], env: env).0.trimmingCharacters(in: trim)
        if commit.isEmpty { return false }
        if gitRun(["push", "-q", "origin", commit + ":refs/heads/wf-state"], env: env).1 == 0 { return true }
    }
    return false
}

/// Pushes every operation not yet sent, in order; stops at the first failure and tries again on the next refresh.
func flushOutbox(_ done: @escaping () -> Void) {
    DispatchQueue.global().async {
        outboxLock.lock()
        let todo = outbox.filter { !$0.pushed }
        outboxLock.unlock()
        var failed = false
        for op in todo {
            if pushInbox(op) {
                outboxLock.lock()
                if let i = outbox.firstIndex(where: { $0.id == op.id }) { outbox[i].pushed = true }
                saveOutbox()
                outboxLock.unlock()
            } else { failed = true; break }
        }
        outboxError = failed ? "Not sent, no connection. Retrying\u{2026}" : ""
        DispatchQueue.main.async(execute: done)
    }
}

final class KeyPanel: NSPanel { override var canBecomeKey: Bool { true } }

func str(_ v: Any?) -> String { (v as? String) ?? "" }
func num(_ v: Any?) -> Int { (v as? NSNumber)?.intValue ?? 0 }

// Live branch list straight from GitHub (light fetch: commits only, no file contents), so branches created
// outside the cloud session show up without waiting for a published snapshot.
// Naming convention decides first (work/* is in development, ready-for-cpd/* waits for cpd, even with no commits yet).
func branchKind(_ name: String, ahead: Int, when: Date) -> String {
    if name.hasPrefix("ready-for-cpd/") { return "cpd" }
    if name.hasPrefix("work/") { return "dev" }
    return ahead > 0 && Date().timeIntervalSince(when) <= 7 * 86400 ? "dev" : "stale"
}

// Local branches of the project checkout (not pushed yet), when the widget knows where it is.
func localBranches() -> [Branch] {
    guard let dir = (try? String(contentsOfFile: projectDirFile(repo), encoding: .utf8))?.trimmingCharacters(in: .whitespacesAndNewlines), !dir.isEmpty else { return [] }
    let rows = git(["for-each-ref", "--format=%(refname:short)|%(committerdate:iso-strict)|%(subject)", "refs/heads"], in: dir).split(separator: "\n")
    let iso = ISO8601DateFormatter()
    var out: [Branch] = []
    for r in rows {
        let f = r.split(separator: "|", maxSplits: 2, omittingEmptySubsequences: false).map(String.init)
        guard f.count == 3, f[0] != "main" else { continue }
        let ahead = Int(git(["rev-list", "--count", "main.." + f[0]], in: dir).trimmingCharacters(in: .whitespacesAndNewlines)) ?? 0
        out.append(Branch(name: f[0], kind: branchKind(f[0], ahead: ahead, when: iso.date(from: f[1]) ?? .distantPast), ahead: ahead, subject: f[2], date: String(f[1].prefix(10))))
    }
    return out
}

var lastLive = Date.distantPast
var liveCache: [Branch]? = nil
func liveBranches(force: Bool) -> [Branch]? {
    if !force && Date().timeIntervalSince(lastLive) < 15 { return liveCache }
    lastLive = Date()
    _ = git(["fetch", "-q", "--no-tags", "--filter=blob:none", "origin", "+refs/heads/*:refs/remotes/origin/*"])
    let rows = git(["for-each-ref", "--format=%(refname:short)|%(committerdate:iso-strict)|%(subject)", "refs/remotes/origin"]).split(separator: "\n")
    if rows.isEmpty { return liveCache }
    var out: [Branch] = []
    let week: TimeInterval = 7 * 86400
    let iso = ISO8601DateFormatter()
    for r in rows {
        let f = r.split(separator: "|", maxSplits: 2, omittingEmptySubsequences: false).map(String.init)
        guard f.count == 3, f[0].hasPrefix("origin/") else { continue }
        let name = String(f[0].dropFirst(7))
        if name == "HEAD" || name == "wf-state" || name == "main" || name.hasPrefix("dependabot/") { continue }
        let ahead = Int(git(["rev-list", "--count", "origin/main..origin/" + name]).trimmingCharacters(in: .whitespacesAndNewlines)) ?? 0
        let when = iso.date(from: f[1]) ?? .distantPast
        let kind = branchKind(name, ahead: ahead, when: when)
        out.append(Branch(name: name, kind: kind, ahead: ahead, subject: f[2], date: String(f[1].prefix(10))))
    }
    liveCache = out
    return out
}

var forceLive = false
// Loading progress shown while the widget starts or has no task yet (canvas boards Load*).
let loadLock = NSLock()
var loadStep = 0            // 0 fetch the branch, 1 read tasks, 2 check branches and CI, 3 ready
var loadPreview = -1        // QA only: `loadpreview N` shows the loading screen at step N without a restart; -1 = off
var loadFailed = ""         // title of the step that failed; empty when all is well
var loadFirstDone = false
let loadSteps: [(String, String)] = [
    ("Finding Claude", "the Claude app is running"),
    ("Reading local task state", ".claude/state/wf.json"),
    ("Fetching the wf-state branch", "git fetch origin \u{00B7} other chats"),
    ("Checking branches and CI", ""),
    ("Ready", "")
]
func setLoad(_ step: Int, failed: String = "") {
    loadLock.lock(); loadStep = step; loadFailed = failed; if step >= 3 && failed.isEmpty { loadFirstDone = true }; loadLock.unlock()
    DispatchQueue.main.async { controller.view.needsDisplay = true }
}

/// `fast`: read the already-fetched local wf-state ref only (no network), so the real widget shows at once on launch.
var lastHead = ""
var lastSnap = Snapshot()
var snapUnchanged = false
func loadSnapshot(fast: Bool = false) -> Snapshot {
    if !fast { setLoad(0) }
    if !fast { _ = git(["fetch", "-q", "origin", "+refs/heads/wf-state:refs/remotes/origin/wf-state"]) }
    // nothing new on the branch: reuse the last parsed snapshot, so an idle poll costs one fetch and no parsing or redraw (owner 29.11: keep the load on the widget minimal)
    let head = git(["rev-parse", "refs/remotes/origin/wf-state"]).trimmingCharacters(in: .whitespacesAndNewlines)
    snapUnchanged = !fast && !head.isEmpty && head == lastHead
    if snapUnchanged { return lastSnap }
    let names = git(["ls-tree", "--name-only", "refs/remotes/origin/wf-state", "wf/"]).split(separator: "\n")
    var snap = Snapshot()
    var newest = 0.0
    var wdBest = 0.0
    if names.isEmpty { if !fast { setLoad(0, failed: loadSteps[2].0) } } else if !fast { setLoad(1) }
    for n in names {
        let txt = git(["show", "refs/remotes/origin/wf-state:" + String(n)])
        guard let data = txt.data(using: .utf8),
              let o = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { continue }
        let at = (o["updatedAt"] as? NSNumber)?.doubleValue ?? 0
        let src = str(o["source"])
        if let wd = o["watchdog"] as? [String: Any], let wts = (wd["ts"] as? NSNumber)?.doubleValue, (wd["finished"] as? Bool) != true { wdBest = max(wdBest, wts) }
        for t in (o["tasks"] as? [[String: Any]]) ?? [] {
            let items = ((t["blocks"] as? [[String: Any]]) ?? []).map {
                Item(id: str($0["id"]), text: str($0["text"]), status: str($0["status"]), why: str($0["why"]), evidence: str($0["evidence"]), stage: str($0["stage"]), stale: ($0["stale"] as? Bool) ?? false, about: str($0["about"]), from: str($0["from"]), cid: str($0["cid"]), na: ($0["na"] as? Bool) ?? false, locked: ($0["lockedNow"] as? Bool) ?? false, rechecking: ($0["rechecking"] as? Bool) ?? false, canvas: str($0["canvas"]), amends: str($0["amends"]), lane: str($0["lane"]), rerun: str($0["rerun"]), reverify: ($0["reverify"] as? Bool) ?? false, approval: ($0["approval"] as? Bool) ?? false, paused: ($0["paused"] as? Bool) ?? false, pausedReason: str($0["pausedReason"]))
            }
            snap.cards.append(Card(task: str(t["task"]), pct: num(t["pct"]), done: num(t["done"]), total: num(t["total"]),
                                   eta: str(t["eta"]), now: str(t["now"]), items: items, at: at, source: src, branch: str(t["branch"]), title: str(t["title"]), blurb: str(t["summary"]),
                                   nextKind: str((t["next"] as? [String: Any])?["kind"]), nextLabel: str((t["next"] as? [String: Any])?["label"]), nextPrompt: str((t["next"] as? [String: Any])?["prompt"]), nextNote: str((t["next"] as? [String: Any])?["note"]), nextStage: str((t["next"] as? [String: Any])?["stage"]), doingList: ((t["doingCards"] as? [[String: Any]]) ?? []).map { (str($0["label"]), str($0["note"]), str($0["stage"])) }, questions: parseQuestions(t["questions"]), chat: str(t["chat"]), doingPct: ((t["doingCards"] as? [[String: Any]]) ?? []).map { ($0["pct"] as? NSNumber)?.intValue ?? -1 }, runDone: ((t["run"] as? [String: Any])?["done"] as? NSNumber)?.intValue ?? 0, runTotal: ((t["run"] as? [String: Any])?["total"] as? NSNumber)?.intValue ?? 0, runUp: str((t["run"] as? [String: Any])?["up"]), nextPromptAll: str((t["next"] as? [String: Any])?["promptAll"]), nextLabelAll: str((t["next"] as? [String: Any])?["labelAll"])))
        }
        for b in (o["branches"] as? [[String: Any]]) ?? [] {
            let br = Branch(name: str(b["name"]), kind: str(b["kind"]), ahead: num(b["ahead"]), subject: str(b["subject"]), date: str(b["date"]), blurb: str(b["summary"]))
            if let at = snap.branches.firstIndex(where: { $0.name == br.name && $0.kind == br.kind }) {
                if snap.branches[at].blurb.isEmpty { snap.branches[at].blurb = br.blurb }
            } else { snap.branches.append(br) }
        }
        if at >= newest {
            newest = at
            snap.prompts = ((o["prompts"] as? [[String: Any]]) ?? []).map { Prompt(label: str($0["label"]), text: str($0["text"])) }
            snap.pipeline = ((o["pipeline"] as? [[String: Any]]) ?? []).map { Stage(stage: str($0["stage"]), state: str($0["state"]), detail: str($0["detail"]), url: str($0["url"])) }
            let d = str(o["dashboardUrl"]); if !d.isEmpty { snap.dashboard = d }
            let rp = str(o["repo"]); if !rp.isEmpty { snap.repo = rp }
            let pj = o["project"] as? [String: Any]
            snap.project = str(pj?["name"])
            snap.logo = str(pj?["logo"])
            snap.logoLight = str(pj?["logoLight"])
            if let ins = o["insights"] as? [String: Any] {
                snap.stalled = (ins["stalled"] as? Bool) ?? false
                snap.running = (ins["running"] as? [String]) ?? []
                snap.stallMin = num(ins["stallMinutes"])
                snap.lastMove = (ins["lastMoveAt"] as? NSNumber)?.doubleValue ?? 0
                if let se = ins["session"] as? [String: Any] {
                    snap.act = [num(se["added"]), num(se["done"]), num(se["skipped"]), num(se["blocked"]), num(se["avgMin"])]
                    snap.summary = "added \(num(se["added"])) \u{00B7} closed \(num(se["done"])) \u{00B7} skipped \(num(se["skipped"])) \u{00B7} blocked \(num(se["blocked"])) \u{00B7} avg \(num(se["avgMin"])) min"
                    snap.slowest = ((se["slowest"] as? [[String: Any]]) ?? []).map { "\(str($0["item"])) \u{00B7} \(num($0["min"])) min \u{00B7} \(str($0["text"]))" }
                    snap.slowRows = ((se["slowest"] as? [[String: Any]]) ?? []).map { [String(num($0["min"])), str($0["item"]), str($0["text"])] }
                }
                let fmt = DateFormatter(); fmt.dateFormat = "HH:mm"
                let rowFmt = DateFormatter(); rowFmt.dateFormat = "HH:mm"
                snap.changeRows = ((ins["changes"] as? [[String: Any]]) ?? []).map { c in
                    let d = Date(timeIntervalSince1970: ((c["ts"] as? NSNumber)?.doubleValue ?? 0) / 1000)
                    return [rowFmt.string(from: d), str(c["type"]), str(c["item"]), str(c["text"])]
                }
                snap.changes = ((ins["changes"] as? [[String: Any]]) ?? []).map { c in
                    let d = Date(timeIntervalSince1970: ((c["ts"] as? NSNumber)?.doubleValue ?? 0) / 1000)
                    return "\(fmt.string(from: d)) \u{00B7} \(str(c["type"])) \(str(c["item"])) \(str(c["text"]))"
                }
            }
        }
    }
    snap.wdTs = wdBest
    snap.cards.sort { $0.at > $1.at }
    if !snap.project.isEmpty { projectNames[repo] = snap.project }
    // Two wordmarks when the project has them: white for the dark panel, dark ink for the day panel.
    let logoPath = (!darkTheme && !snap.logoLight.isEmpty) ? snap.logoLight : snap.logo
    if logoPath.isEmpty { currentLogo = nil }
    else {
        let data = gitData(["show", "refs/remotes/origin/wf-state:" + logoPath])
        currentLogo = data.isEmpty ? nil : NSImage(data: data)
    }
    if !names.isEmpty && !fast { setLoad(2) }
    if !fast, let live = liveBranches(force: forceLive) {
        forceLive = false
        let liveNames = Set(live.map { $0.name })
        // A stale snapshot row whose branch no longer exists on GitHub was deleted: drop it.
        snap.branches.removeAll { $0.kind == "stale" && !liveNames.contains($0.name) }
        for b in live where !snap.branches.contains(where: { $0.name == b.name }) { snap.branches.append(b) }
    }
    for b in localBranches() {
        // The naming convention wins over an older "stale" verdict; unpushed local branches are added.
        if let i = snap.branches.firstIndex(where: { $0.name == b.name }) {
            if b.kind != "stale" && snap.branches[i].kind == "stale" { snap.branches[i] = b }
        } else { snap.branches.append(b) }
    }
    if !names.isEmpty { setLoad(3) }
    // Same rule for rows that came from the snapshot or GitHub.
    snap.branches = snap.branches.map { (b: Branch) -> Branch in
        if b.kind == "stale" && (b.name.hasPrefix("work/") || b.name.hasPrefix("ready-for-cpd/")) {
            return Branch(name: b.name, kind: b.name.hasPrefix("work/") ? "dev" : "cpd", ahead: b.ahead, subject: b.subject, date: b.date, blurb: b.blurb)
        }
        return b
    }
    if !head.isEmpty { lastHead = head; lastSnap = snap }
    // the web shell shows the same branch rows as this widget (GitHub + local clone merged here), so they are handed over as a file
    let rows = snap.branches.map { ["name": $0.name, "kind": $0.kind, "ahead": $0.ahead, "subject": $0.subject, "date": $0.date, "blurb": $0.blurb] as [String: Any] }
    if let data = try? JSONSerialization.data(withJSONObject: rows, options: [.sortedKeys]) {
        let bp = NSHomeDirectory() + "/.devflow/branches.json"
        if data != (try? Data(contentsOf: URL(fileURLWithPath: bp))) { try? data.write(to: URL(fileURLWithPath: bp)) }
    }
    return snap
}


// ---- Self-update: the wf-state branch carries widget/ProgressWidget.swift and widget/VERSION (sha256).
let widgetDir = NSString(string: "~/.devflow/widget").expandingTildeInPath
var failedVersion = ""
var updateStatus = "checking for updates"
var runningVersion = ""
var lastUpdateCheck = Date.distantPast

var lastToolError = ""
// A new build must keep the SAME code identity, otherwise macOS forgets the folder permission the owner already gave.
// The certificate lives in its own keychain (~/.devflow/sign.keychain-db, throwaway password), so no login-keychain prompt ever appears.
let signScript = #"""
APP="$1"; IDENT="Devflow Widget"; SK="$HOME/.devflow/sign.keychain-db"
if [ ! -f "$SK" ]; then
  T="$(mktemp -d)"
  printf '[req]\ndistinguished_name=dn\nx509_extensions=ext\nprompt=no\n[dn]\nCN=%s\n[ext]\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=critical,codeSigning\nbasicConstraints=critical,CA:false\n' "$IDENT" > "$T/o.cnf"
  openssl req -x509 -newkey rsa:2048 -nodes -keyout "$T/k.pem" -out "$T/c.pem" -days 3650 -config "$T/o.cnf" >/dev/null 2>&1 \
    && openssl pkcs12 -export -inkey "$T/k.pem" -in "$T/c.pem" -out "$T/i.p12" -passout pass:devflow >/dev/null 2>&1 \
    && security create-keychain -p devflow "$SK" >/dev/null 2>&1 \
    && security set-keychain-settings "$SK" >/dev/null 2>&1 \
    && security import "$T/i.p12" -k "$SK" -P devflow -T /usr/bin/codesign >/dev/null 2>&1 \
    && security set-key-partition-list -S apple-tool:,apple: -s -k devflow "$SK" >/dev/null 2>&1
  rm -rf "$T"
fi
security unlock-keychain -p devflow "$SK" >/dev/null 2>&1
if security find-certificate -c "$IDENT" "$SK" >/dev/null 2>&1; then
  codesign -f --keychain "$SK" -s "$IDENT" -i dev.devflow.progresswidget "$APP"
else
  codesign -f -s - -i dev.devflow.progresswidget "$APP"
fi
"""#

func signApp(_ exe: String) {
    let app = URL(fileURLWithPath: exe).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().path
    _ = runTool("/bin/bash", ["-c", signScript, "sign", app])
}

let cpdInfo = "cpd = commit + push + deploy. You say the word; Claude runs the local checks, pushes to main, waits for green CI, deploys to the test site and then to prod, and verifies it live. Nothing is pushed or deployed without it."
func runTool(_ path: String, _ args: [String]) -> Int32 {
    let p = Process()
    p.executableURL = URL(fileURLWithPath: path)
    p.arguments = args
    p.standardOutput = Pipe()
    let err = Pipe()
    p.standardError = err
    do { try p.run() } catch { lastToolError = "cannot run \(path)"; return -1 }
    let d = err.fileHandleForReading.readDataToEndOfFile()
    p.waitUntilExit()
    let t = String(data: d, encoding: .utf8) ?? ""
    let first = t.split(separator: "\n").first(where: { $0.contains("error") }).map(String.init) ?? String(t.prefix(160))
    lastToolError = first.replacingOccurrences(of: widgetDir + "/", with: "")
    return p.terminationStatus
}

/// Perf probe (owner 01.12, R.246): real timings of scroll frames and refreshes, written to ~/.devflow/shots/perf.txt every few seconds while anything was measured.
final class Perf {
    static var blit: [Double] = [], full: [Double] = [], place: [Double] = [], snaps = 0, refreshes = 0
    static var lastWrite = Date.distantPast
    static func ms(_ t0: Double) -> Double { (CFAbsoluteTimeGetCurrent() - t0) * 1000 }
    static func line(_ n: String, _ a: [Double]) -> String {
        if a.isEmpty { return "\(n) -" }
        return "\(n) n=\(a.count) avg=\(String(format: "%.1f", a.reduce(0, +) / Double(a.count)))ms max=\(String(format: "%.1f", a.max() ?? 0))ms"
    }
    static func flush() {
        if Date().timeIntervalSince(lastWrite) < 5 { return }
        if blit.isEmpty && full.isEmpty && place.isEmpty && snaps == 0 && refreshes == 0 { return }
        lastWrite = Date()
        let body = "\(Int(Date().timeIntervalSince1970)) " + [line("blit", blit), line("full", full), line("place", place), "snapChanges=\(snaps) refreshes=\(refreshes)"].joined(separator: " | ") + "\n"
        blit = []; full = []; place = []; snaps = 0; refreshes = 0
        try? FileManager.default.createDirectory(atPath: NSHomeDirectory() + "/.devflow/shots", withIntermediateDirectories: true)
        let path = NSHomeDirectory() + "/.devflow/shots/perf.txt"
        let old = (try? String(contentsOfFile: path, encoding: .utf8)) ?? ""
        let keep = old.split(separator: "\n").suffix(30).joined(separator: "\n")
        try? ((keep.isEmpty ? "" : keep + "\n") + body).write(toFile: path, atomically: true, encoding: .utf8)
    }
}

// ---- Web shell sync (R.265): the TypeScript widget (WebWidget.swift + web/widget.html) ships on the same branch and is built here,
// so nothing has to be compiled by hand. A failed build keeps the running shell and is not retried for the same version.
var failedWebVersion = ""
func syncWebShell() {
    let base = "refs/remotes/origin/wf-state:widget/"
    let ver = git(["show", base + "WEB-VERSION"]).trimmingCharacters(in: .whitespacesAndNewlines)
    let dir = NSHomeDirectory() + "/.devflow/web"
    let fm = FileManager.default
    try? fm.createDirectory(atPath: dir, withIntermediateDirectories: true)
    // snapshot feed for the web shell: the branch's snapshot file of this project, rewritten only when its text changes
    // the branch also holds small ghost files of test runs: the live source is the largest one
    var best = ""
    var bestSize = -1
    for line in git(["ls-tree", "-l", "refs/remotes/origin/wf-state", "wf/"]).split(separator: "\n") {
        let halves = line.split(separator: "\t", maxSplits: 1).map(String.init)
        guard halves.count == 2, let size = Int(halves[0].split(separator: " ").last ?? "") else { continue }
        if size > bestSize { bestSize = size; best = halves[1] }
    }
    if !best.isEmpty {
        let n = best
        let txt = git(["show", "refs/remotes/origin/wf-state:" + n])
        let path = NSHomeDirectory() + "/.devflow/snapshot.json"
        if !txt.isEmpty && txt != ((try? String(contentsOfFile: path, encoding: .utf8)) ?? "") { try? txt.write(toFile: path, atomically: true, encoding: .utf8) }
    }
    // project logo for the web page (binary: copied only when it changes)
    let logoRel = git(["show", "refs/remotes/origin/wf-state:widget/web/LOGO-PATH"]).trimmingCharacters(in: .whitespacesAndNewlines)
    if !logoRel.isEmpty {
        let data = gitData(["show", "refs/remotes/origin/wf-state:" + logoRel])
        let lp = dir + "/logo.png"
        if !data.isEmpty && data != (try? Data(contentsOf: URL(fileURLWithPath: lp))) { try? data.write(to: URL(fileURLWithPath: lp)) }
    }
    try? "ver=\(ver) at \(Int(Date().timeIntervalSince1970)) failed=\(failedWebVersion)".write(toFile: dir + "/sync.txt", atomically: true, encoding: .utf8)
    if ver.isEmpty { return }
    let installedPath = dir + "/installed-version"
    let installed = ((try? String(contentsOfFile: installedPath, encoding: .utf8)) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    if ver == installed || ver == failedWebVersion { return }
    let swiftSrc = git(["show", base + "WebWidget.swift"])
    let html = git(["show", base + "web/widget.html"])
    if swiftSrc.isEmpty || html.isEmpty { return }
    do {
        try swiftSrc.write(toFile: dir + "/WebWidget.swift", atomically: true, encoding: .utf8)
        try html.write(toFile: dir + "/widget.html", atomically: true, encoding: .utf8)
    } catch { return }
    let binNew = NSHomeDirectory() + "/.devflow/web-widget.new"
    try? fm.removeItem(atPath: binNew)
    guard runTool("/usr/bin/swiftc", ["-O", dir + "/WebWidget.swift", "-o", binNew, "-framework", "Cocoa", "-framework", "WebKit"]) == 0 else {
        failedWebVersion = ver
        try? lastToolError.write(toFile: dir + "/build-error.txt", atomically: true, encoding: .utf8)
        return
    }
    _ = runTool("/usr/bin/killall", ["web-widget"])
    let exe = NSHomeDirectory() + "/.devflow/web-widget"
    try? fm.removeItem(atPath: exe)
    do { try fm.moveItem(atPath: binNew, toPath: exe) } catch { failedWebVersion = ver; return }
    try? (ver + "\n").write(toFile: installedPath, atomically: true, encoding: .utf8)
    let p = Process()
    p.executableURL = URL(fileURLWithPath: exe)
    try? p.run()
}

func checkForUpdate() {
    // owner 30.11: on the fly. The check reads the already-fetched local ref (no network), so it runs on every refresh tick, at most every 3 s
    if Date().timeIntervalSince(lastUpdateCheck) < 3 { return }
    lastUpdateCheck = Date()
    syncWebShell()
    let latest = git(["show", "refs/remotes/origin/wf-state:widget/VERSION"]).trimmingCharacters(in: .whitespacesAndNewlines)
    let installed = ((try? String(contentsOfFile: widgetDir + "/installed-version", encoding: .utf8)) ?? "")
        .trimmingCharacters(in: .whitespacesAndNewlines)
    runningVersion = String(installed.prefix(7))
    if latest.isEmpty { updateStatus = "update check failed (no data) \u{00B7} run devflow doctor"; return }
    if latest == installed { updateStatus = "up to date"; return }
    if latest == failedVersion { return }
    // CI gate (widget-gate workflow): a build marked GATE-FAIL did not compile on macOS, so it is never installed.
    let gate = git(["show", "refs/remotes/origin/wf-state:widget/GATE-FAIL"]).trimmingCharacters(in: .whitespacesAndNewlines)
    if !gate.isEmpty && gate == latest { failedVersion = latest; updateStatus = "build \(latest.prefix(7)) rejected by the CI gate"; return }
    updateStatus = "updating to \(latest.prefix(7))\u{2026}"
    let source = git(["show", "refs/remotes/origin/wf-state:widget/ProgressWidget.swift"])
    if source.isEmpty { return }
    if revOf(source) < widgetRev { failedVersion = latest; updateStatus = "up to date"; return }
    try? FileManager.default.createDirectory(atPath: widgetDir, withIntermediateDirectories: true)
    let srcPath = widgetDir + "/ProgressWidget.swift"
    let binNew = widgetDir + "/ProgressWidget.new"
    do { try source.write(toFile: srcPath, atomically: true, encoding: .utf8) } catch { return }
    try? FileManager.default.removeItem(atPath: binNew)
    guard runTool("/usr/bin/swiftc", ["-O", srcPath, "-o", binNew]) == 0,
          let exe = Bundle.main.executablePath else { failedVersion = latest; updateStatus = "update \(latest.prefix(7)) failed: " + lastToolError; return }
    try? FileManager.default.removeItem(atPath: exe)
    do { try FileManager.default.moveItem(atPath: binNew, toPath: exe) } catch { failedVersion = latest; updateStatus = "update \(latest.prefix(7)) failed: could not replace the app"; return }
    signApp(exe)
    try? (latest + "\n").write(toFile: widgetDir + "/installed-version", atomically: true, encoding: .utf8)
    relaunchSelf() // no KeepAlive job: the new build starts itself
}

var customAnchor: NSPoint? = {
    guard let a = UserDefaults.standard.array(forKey: "devflow.anchor") as? [Double], a.count == 2 else { return nil }
    return NSPoint(x: a[0], y: a[1])
}()
func saveAnchor(_ p: NSPoint?) {
    customAnchor = p
    if let p = p { UserDefaults.standard.set([Double(p.x), Double(p.y)], forKey: "devflow.anchor") }
    else { UserDefaults.standard.removeObject(forKey: "devflow.anchor") }
}
/// Owner 30.11 (R.187): no Day/Night button; the widget follows the macOS appearance, which itself follows the owner's schedule.
func systemIsDark() -> Bool {
    if let a = NSApp?.effectiveAppearance.bestMatch(from: [.darkAqua, .aqua]) { return a == .darkAqua }
    return UserDefaults.standard.string(forKey: "AppleInterfaceStyle") == "Dark"
}
var darkTheme: Bool { systemIsDark() }
func ink() -> NSColor { darkTheme ? NSColor.white : NSColor(srgbRed: 0.15, green: 0.12, blue: 0.22, alpha: 1) }
func ov(_ a: CGFloat) -> NSColor { ink().withAlphaComponent(a) }
func panelBg() -> NSColor { darkTheme ? NSColor(srgbRed: 0.04, green: 0.0, blue: 0.09, alpha: 1) : NSColor(srgbRed: 1.0, green: 0.98, blue: 0.94, alpha: 0.98) }
func accent() -> NSColor { darkTheme ? NSColor(srgbRed: 0.46, green: 0.30, blue: 0.78, alpha: 1) : NSColor(srgbRed: 0.90, green: 0.58, blue: 0.10, alpha: 1) }
func tipBg() -> NSColor { darkTheme ? NSColor(srgbRed: 0.10, green: 0.02, blue: 0.20, alpha: 1) : NSColor.white }

func color(_ s: String) -> NSColor {
    if darkTheme {
        switch s {
        case "done": return NSColor(srgbRed: 0.251, green: 0.741, blue: 0.471, alpha: 1)
        case "doing": return NSColor(srgbRed: 0.302, green: 0.58, blue: 0.949, alpha: 1)
        case "blocked": return NSColor(srgbRed: 0.898, green: 0.329, blue: 0.298, alpha: 1)
        case "skipped": return NSColor(srgbRed: 0.89, green: 0.671, blue: 0.251, alpha: 1)
        case "na": return NSColor(srgbRed: 0.576, green: 0.553, blue: 0.82, alpha: 1)
        case "approval": return NSColor(srgbRed: 1.0, green: 0.5, blue: 0.1, alpha: 1)
        case "paused": return NSColor(srgbRed: 0.722, green: 0.851, blue: 0.294, alpha: 1)
        default: return NSColor(srgbRed: 0.353, green: 0.373, blue: 0.408, alpha: 1)
        }
    }
    switch s {
    case "done": return NSColor(srgbRed: 0.184, green: 0.663, blue: 0.408, alpha: 1)
    case "doing": return NSColor(srgbRed: 0.302, green: 0.58, blue: 0.949, alpha: 1)
    case "blocked": return NSColor(srgbRed: 0.839, green: 0.235, blue: 0.204, alpha: 1)
    case "skipped": return NSColor(srgbRed: 0.851, green: 0.627, blue: 0.18, alpha: 1)
    case "na": return NSColor(srgbRed: 0.49, green: 0.447, blue: 0.769, alpha: 1)
    case "approval": return NSColor(srgbRed: 0.92, green: 0.4, blue: 0.0, alpha: 1)
    case "paused": return NSColor(srgbRed: 0.58, green: 0.72, blue: 0.12, alpha: 1)
    default: return NSColor(srgbRed: 0.788, green: 0.8, blue: 0.824, alpha: 1)
    }
}
/// Text colours per status (lighter on the night panel, darker on the day panel), as in the designs.
func tcolor(_ s: String) -> NSColor {
    if darkTheme {
        switch s {
        case "done": return NSColor(srgbRed: 0.345, green: 0.839, blue: 0.553, alpha: 1)
        case "doing": return NSColor(srgbRed: 0.49, green: 0.706, blue: 1.0, alpha: 1)
        case "blocked": return NSColor(srgbRed: 1.0, green: 0.478, blue: 0.451, alpha: 1)
        case "skipped": return NSColor(srgbRed: 0.949, green: 0.722, blue: 0.294, alpha: 1)
        case "rerun": return NSColor(srgbRed: 0.604, green: 0.639, blue: 0.678, alpha: 1)
        case "reverify": return NSColor(srgbRed: 0.95, green: 0.55, blue: 0.88, alpha: 1)
        case "na": return NSColor(srgbRed: 0.714, green: 0.694, blue: 0.929, alpha: 1)
        case "approval": return NSColor(srgbRed: 1.0, green: 0.64, blue: 0.32, alpha: 1)
        case "paused": return NSColor(srgbRed: 0.722, green: 0.851, blue: 0.294, alpha: 1)
        default: return NSColor(white: 0.7, alpha: 1)
        }
    }
    switch s {
    case "done": return NSColor(srgbRed: 0.122, green: 0.541, blue: 0.322, alpha: 1)
    case "doing": return NSColor(srgbRed: 0.153, green: 0.4, blue: 0.82, alpha: 1)
    case "blocked": return NSColor(srgbRed: 0.769, green: 0.208, blue: 0.18, alpha: 1)
    case "skipped": return NSColor(srgbRed: 0.659, green: 0.4, blue: 0.0, alpha: 1)
    case "rerun": return NSColor(srgbRed: 0.42, green: 0.447, blue: 0.502, alpha: 1)
    case "reverify": return NSColor(srgbRed: 0.62, green: 0.14, blue: 0.55, alpha: 1)
    case "na": return NSColor(srgbRed: 0.349, green: 0.302, blue: 0.659, alpha: 1)
    case "approval": return NSColor(srgbRed: 0.72, green: 0.3, blue: 0.0, alpha: 1)
    case "paused": return NSColor(srgbRed: 0.373, green: 0.478, blue: 0.043, alpha: 1)
    default: return NSColor(white: 0.4, alpha: 1)
    }
}
func nextBorder() -> NSColor { darkTheme ? NSColor(srgbRed: 0.627, green: 0.51, blue: 0.941, alpha: 1) : NSColor(srgbRed: 0.902, green: 0.58, blue: 0.102, alpha: 1) }
// CardKinds board: In progress = blue, Next step = teal, Open questions = amber (day variants darker)
func kindColor(_ kind: String) -> NSColor {
    switch kind {
    case "doing": return color("doing")  // the same blue as the in-progress squares (owner 29.11)
    case "action": return darkTheme ? NSColor(srgbRed: 0.980, green: 0.545, blue: 0.376, alpha: 1) : NSColor(srgbRed: 0.780, green: 0.318, blue: 0.130, alpha: 1)  // coral-amber: kin to the amber "Requires answers", apart from approval orange and blocked red
    case "ask": return darkTheme ? NSColor(srgbRed: 0.941, green: 0.651, blue: 0.302, alpha: 1) : NSColor(srgbRed: 0.706, green: 0.376, blue: 0.0, alpha: 1)
    default: return darkTheme ? NSColor(srgbRed: 0.133, green: 0.722, blue: 0.651, alpha: 1) : NSColor(srgbRed: 0.059, green: 0.514, blue: 0.455, alpha: 1)
    }
}
/// Re-verifying: its own fuchsia, apart from done green, in-progress blue and next-step teal (owner 29.11)
/// Loading screen accent: the violet of the canvas boards LoadTasks/LoadError (not the in-progress blue)
func loadAccent() -> NSColor { darkTheme ? NSColor(srgbRed: 0.663, green: 0.545, blue: 1.0, alpha: 1) : NSColor(srgbRed: 0.478, green: 0.337, blue: 0.831, alpha: 1) }
func rvColor() -> NSColor { NSColor(srgbRed: 0.86, green: 0.36, blue: 0.78, alpha: 1) }
func nextCap() -> NSColor { darkTheme ? NSColor(srgbRed: 0.725, green: 0.635, blue: 1.0, alpha: 1) : NSColor(srgbRed: 0.659, green: 0.4, blue: 0.0, alpha: 1) }
// Dashboard: start the local server first when it is not running, then open it.
func dashboardPort(_ u: URL) -> String { String(u.port ?? 5174) }
func dashboardProjectDirs() -> [String] {
    let home = NSHomeDirectory()
    let fm = FileManager.default
    let marker = "/devflow/dashboard/server/main.mjs"
    var found: [String] = []
    if let saved = try? String(contentsOfFile: home + "/.devflow/project-dir", encoding: .utf8) {
        let d = saved.trimmingCharacters(in: .whitespacesAndNewlines)
        if fm.fileExists(atPath: d + marker) { found.append(d) }
    }
    // Search nested folders of the usual project roots (depth <= 6), skipping dependencies and VCS data.
    let roots = ["Desktop", "Documents", "Developer", "Projects", "Work", "dev", "code", "src", "repos", "GitHub", "git"].map { home + "/" + $0 }
    let skip: Set<String> = ["node_modules", ".git", "Library", ".Trash", "dist", "build", ".next", "venv"]
    // Only search when the saved project folder is gone: scanning Desktop/Documents is what makes macOS ask for access.
    for root in roots where found.isEmpty && fm.fileExists(atPath: root) {
        guard let en = fm.enumerator(at: URL(fileURLWithPath: root), includingPropertiesForKeys: [.isDirectoryKey], options: [.skipsPackageDescendants]) else { continue }
        for case let url as URL in en {
            if skip.contains(url.lastPathComponent) || en.level > 6 { en.skipDescendants(); continue }
            if url.lastPathComponent == "devflow" {
                let proj = url.deletingLastPathComponent().path
                if fm.fileExists(atPath: proj + marker), !found.contains(proj) { found.append(proj) }
            }
        }
    }
    // Newest server file first: the freshest checkout is the most likely to work.
    func stamp(_ d: String) -> Date { ((try? fm.attributesOfItem(atPath: d + marker))?[.modificationDate] as? Date) ?? .distantPast }
    return found.sorted { stamp($0) > stamp($1) }
}

func nodeCandidates() -> [String] {
    let home = NSHomeDirectory()
    let fm = FileManager.default
    var out: [String] = []
    let probe = Process()
    probe.executableURL = URL(fileURLWithPath: "/bin/zsh")
    probe.arguments = ["-lic", "command -v node"]
    let pipe = Pipe()
    probe.standardOutput = pipe
    probe.standardError = Pipe()
    if (try? probe.run()) != nil {
        let d = pipe.fileHandleForReading.readDataToEndOfFile()
        probe.waitUntilExit()
        if let t = String(data: d, encoding: .utf8)?.split(separator: "\n").last { out.append(String(t).trimmingCharacters(in: .whitespaces)) }
    }
    out += ["/opt/homebrew/bin/node", "/usr/local/bin/node", home + "/.volta/bin/node", "/usr/bin/node"]
    let nvm = home + "/.nvm/versions/node"
    if let vs = try? fm.contentsOfDirectory(atPath: nvm) { out += vs.sorted(by: >).map { nvm + "/" + $0 + "/bin/node" } }
    var seen = Set<String>()
    return out.filter { fm.isExecutableFile(atPath: $0) && seen.insert($0).inserted }
}

func lastLogLine() -> String {
    let t = (try? String(contentsOfFile: NSHomeDirectory() + "/.devflow/dashboard.log", encoding: .utf8)) ?? ""
    // The cause, not the tail of a stack trace: the first line that names an error, else the last line that is not a stack frame.
    let lines = t.split(separator: "\n").map { String($0).trimmingCharacters(in: .whitespaces) }
    if let e = lines.first(where: { $0.contains("Error") || $0.contains("Cannot") || $0.contains("EADDRINUSE") }) { return String(e.prefix(160)) }
    if let l = lines.last(where: { !$0.hasPrefix("at ") && !$0.isEmpty }) { return String(l.prefix(160)) }
    return ""
}

func openDashboard(_ u: URL, _ say: @escaping (String) -> Void, _ prog: @escaping (String, CGFloat) -> Void) {
    DispatchQueue.global().async {
        let port = dashboardPort(u)
        // Older dashboard instances (another port or an old build) are stopped first, so only the current one runs.
        _ = runTool("/bin/zsh", ["-c", "for p in $(pgrep -f devflow/dashboard/server/main.mjs); do lsof -a -p $p -iTCP:\(port) -sTCP:LISTEN >/dev/null 2>&1 || kill $p; done"])
        let up = { runTool("/usr/bin/nc", ["-z", "127.0.0.1", port]) == 0 }
        DispatchQueue.main.async { prog("Checking the dashboard\u{2026}", 0.1) }
        if !up() && (u.host == "localhost" || u.host == "127.0.0.1") {
            DispatchQueue.main.async { prog("Looking for the project\u{2026}", 0.2) }
            let dirs = dashboardProjectDirs()
            if dirs.isEmpty {
                DispatchQueue.main.async { say("Dashboard project not found under Desktop/Documents/Developer/Projects/Work") }
                return
            }
            let nodes = nodeCandidates()
            if nodes.isEmpty {
                DispatchQueue.main.async { say("Node.js not found (install it or add it to the shell PATH)") }
                return
            }
            var lastWhy = ""
            var started = false
            let total = CGFloat(dirs.count * nodes.count)
            var attempt: CGFloat = 0
            outer: for dir in dirs {
                for node in nodes {
                    attempt += 1
                    let base = 0.3 + 0.65 * (attempt - 1) / total
                    DispatchQueue.main.async { prog("Starting (\(URL(fileURLWithPath: dir).lastPathComponent))\u{2026}", base) }
                    _ = runTool("/bin/zsh", ["-lic", "mkdir -p ~/.devflow; cd '\(dir)' && (CLAUDE_PROJECT_DIR='\(dir)' nohup '\(node)' devflow/dashboard/server/main.mjs > ~/.devflow/dashboard.log 2>&1 &)"])
                    var tries = 0
                    while !up() && tries < 8 { Thread.sleep(forTimeInterval: 0.5); tries += 1 }
                    if up() { started = true; break outer }
                    lastWhy = lastLogLine()
                    _ = runTool("/usr/bin/pkill", ["-f", "devflow/dashboard/server/main.mjs"])
                }
            }
            if !started {
                let why = lastWhy
                DispatchQueue.main.async { say(why.isEmpty ? "Dashboard did not start after \(Int(total)) attempts (no log output)" : "Dashboard failed: " + why) }
                return
            }
        }
        DispatchQueue.main.async { prog("Opening the dashboard", 1.0); NSWorkspace.shared.open(u) }
    }
}

func activateClaude() {
    if let app = NSWorkspace.shared.runningApplications.first(where: { $0.localizedName == "Claude" }) {
        app.activate(options: [.activateAllWindows])
    }
}

/// Types the clipboard into the Claude chat that is open: activate the app, Cmd+V, Return. Needs the Accessibility permission (asked once).
/// Returns false when the permission is missing, so the caller keeps the copy-and-paste fallback.
func branchDays(_ b: Branch) -> Int {
    let f = ISO8601DateFormatter()
    guard let d = f.date(from: b.date) else { return -1 }
    return max(0, Int(Date().timeIntervalSince(d) / 86400))
}
// fresh (<= 3 days) blue, idle (<= 14) yellow, stale red, unknown gray
func branchColor(_ b: Branch) -> NSColor {
    let d = branchDays(b)
    if d < 0 { return color("todo") }
    return d <= 3 ? color("doing") : (d <= 14 ? color("skipped") : color("blocked"))
}
func branchAge(_ b: Branch) -> String {
    let f = ISO8601DateFormatter()
    var parsed = f.date(from: b.date)
    if parsed == nil {
        let df = DateFormatter(); df.locale = Locale(identifier: "en_US_POSIX"); df.dateFormat = "yyyy-MM-dd"
        parsed = df.date(from: String(b.date.prefix(10)))
    }
    guard let d = parsed else { return "" }
    let mins = max(0, Int(Date().timeIntervalSince(d) / 60))
    if mins < 60 { return "\(max(1, mins)) min ago" }
    if mins < 1440 { return "\(mins / 60) h ago" }
    let days = mins / 1440
    return days == 1 ? "1 day ago" : "\(days) days"
}
func statusName(_ s: String) -> String {
    switch s {
    case "done": return "Done"
    case "doing": return "In progress"
    case "blocked": return "Blocked"
    case "skipped": return "Skipped"
    case "na": return "Not needed"
    default: return "To do"
    }
}
/// Display key of an item: a skipped step that is not needed for the task is its own status, "na".
func statusKey(_ i: Item) -> String { i.approval ? "approval" : i.paused ? "paused" : i.reverify ? "reverify" : i.status == "skipped" && i.na ? "na" : i.stale && i.status != "blocked" ? "rerun" : i.status }
func colorOf(_ i: Item) -> NSColor { i.approval ? color("approval") : i.paused ? color("paused") : i.reverify ? rvColor() : i.status == "skipped" && i.na ? color("na") : i.stale && i.status != "blocked" ? NSColor(srgbRed: 0.50, green: 0.64, blue: 0.56, alpha: 0.75) : color(i.status) }
func statusLabel(_ i: Item) -> String { i.approval ? "Needs owner approval" : i.paused ? "Paused \u{00B7} needs your answer" : i.reverify ? "Re-verifying" : i.rechecking ? "Re-checking now" : i.locked ? "Locked" : i.status == "skipped" && i.na ? "Not needed" : i.stale ? (i.status == "done" ? "Done \u{00B7} outdated" : "Outdated \u{00B7} waits for cpd") : statusName(i.status) }

func explain(_ i: Item) -> String {
    if i.stage == "Later" && !i.lane.isEmpty { return "Category: " + i.lane + ". " + explainBase(i) }
    return explainBase(i)
}

func explainBase(_ i: Item) -> String {
    if i.rechecking { return "Re-check is running right now: this step is being proven again by its real command. " + (i.evidence.isEmpty ? "" : "Last proof: " + i.evidence) }
    if !i.amends.isEmpty { return "Amends " + i.amends + " (extends that request, not new work). " + (i.about.isEmpty ? defaultExplain(i) : i.about) }
    return defaultExplain(i)
}

func defaultExplain(_ i: Item) -> String {
    if !i.about.isEmpty { return i.about }
    switch i.status {
    case "done":
        let proof = i.evidence.isEmpty ? "Finished." : "Proof: " + i.evidence
        return i.stale ? "Outdated: new tasks were added after this was done, so it covered older work only. Run it again before trusting it. " + proof : proof
    case "doing": return "Being worked on right now."
    case "blocked": return i.why.isEmpty ? "Blocked." : i.why
    case "skipped": return i.why.isEmpty ? "Skipped on purpose." : "Skipped: " + i.why
    default: return "Not started yet."
    }
}

struct Hit { let rect: NSRect; let action: () -> Void }
struct ChipSpec { let label: String; var on = false; var tint: NSColor? = nil; var filled = false; let action: (() -> Void)? }

final class WidgetView: NSView {
    var snap = Snapshot()
    var note = ""
    var tab = 0
    /// Widget mode (owner-approved design L.20/L.22): Full (all blocks) or Bento (tiles). Persisted in ~/.devflow/mode, default Full.
    var bentoMode: Bool = ((try? String(contentsOfFile: NSHomeDirectory() + "/.devflow/mode", encoding: .utf8)) ?? "").trimmingCharacters(in: .whitespacesAndNewlines) == "bento"
    func setMode(_ bento: Bool) {
        guard bento != bentoMode else { return }
        bentoMode = bento
        try? FileManager.default.createDirectory(atPath: NSHomeDirectory() + "/.devflow", withIntermediateDirectories: true)
        try? (bento ? "bento" : "full").write(toFile: NSHomeDirectory() + "/.devflow/mode", atomically: true, encoding: .utf8)
        scrollY = 0; selected = nil
        onChange()
    }
    var moreOpen = false
    var cardIdx = 0
    var followed = ""
    var hovering = false
    var pinned = false
    var composer = false
    var composerStage = queueDefaultStage
    var composerEdit = ""
    var composerQuestion = ""
    var composerQuestionText = ""
    var field: NSTextField? = nil
    var shotOpen = false   // Design QA: while ~/.devflow/shot-on exists the panel stays expanded, so the self-shot shows the whole widget
    /// First load running (or failed with no data yet): the widget always shows the milestone loading window, never the small plaque.
    var loadingNow: Bool { loadLock.lock(); defer { loadLock.unlock() }; return loadPreview >= 0 || (cur == nil && (!loadFirstDone || !loadFailed.isEmpty)) }
    var collapsed: Bool { !(hovering || pinned || composer || shotOpen || loadingNow) }
    var cur: Card? { snap.cards.isEmpty ? nil : snap.cards[min(cardIdx, snap.cards.count - 1)] }
    var selected: (String, String)? = nil   // task id, item id
    /// 0...1, a slow breathing cycle: the item in progress pulses so "something is running" is visible at a glance.
    var pulse: CGFloat { CGFloat(0.5 + 0.5 * sin(Date().timeIntervalSinceReferenceDate * 2 * Double.pi / 1.6)) }
    var hasDoing: Bool { snap.cards.contains { $0.items.contains { $0.status == "doing" || $0.rechecking || $0.reverify } } }
    var toast = ""
    var progress: CGFloat = -1
    var copied = ""
    var showAll = false
    var toggledStages = Set<String>()
    var showPrompts = false
    var scrollY: CGFloat = 0
    var contentHeight: CGFloat = 0
    var hits: [Hit] = []
    var squares: [(NSRect, Item)] = []
    var hover: Item? = nil
    // collapse state (owner 01.12, R.241): a fully closed category or block is shut by itself and opens by itself when it gets an open step again; a click overrides until the completeness changes
    // scroll band cache (owner 01.12, R.245): a scroll tick only blits a pre-rendered band of ~3 screens instead of laying out the whole content again
    var band: NSImage? = nil
    var bandTop: CGFloat = 0
    var bandH: CGFloat = 0
    var bandW: CGFloat = 0
    var scrollOnly = false
    var cullTop: CGFloat? = nil
    var cullH: CGFloat? = nil
    var autoOffAt: Date? = nil  // R.244: after a QA command the panel collapses by itself unless "keep" was sent
    var shutOverride: [String: Bool] = [:]
    var lastFullState: [String: Bool] = [:]
    func isShut(_ key: String, full: Bool) -> Bool {
        if lastFullState[key] != full { lastFullState[key] = full; shutOverride[key] = nil }
        return shutOverride[key] ?? full
    }
    func toggleShut(_ key: String, full: Bool) { shutOverride[key] = !(shutOverride[key] ?? full) }
    var answeredOpen = false   // the Answered questions block (R.228): closed shows the counts, open lists every question with its answer
    var frameText: [(NSRect, String)] = []  // layout guard: every text rect of the frame while a self-shot is on
    /// Text cut with an ellipsis registers its full form here while drawing; hovering it shows the whole text (owner 29.11).
    var cutTips: [(NSRect, String)] = []
    /// Where something is animating on screen (view coordinates, filled by draw): the pulse timer repaints only these rects (R.142)
    var animRects: [NSRect] = []
    func spot(_ r: NSRect, _ pad: CGFloat = 6) { animRects.append(r.insetBy(dx: -pad, dy: -pad).offsetBy(dx: 0, dy: -scrollY)) }
    var cutHover: (NSRect, String)? = nil
    /// A tapped square asks the next draw to scroll its details card into view (owner 29.11).
    var pendingScroll = false
    var detailRect: NSRect = .zero
    var hCache: [String: CGFloat] = [:]
    var hoverRect = NSRect.zero
    var hoverHit = NSRect.zero
    var onChange: () -> Void = {}
    override var isFlipped: Bool { true }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    /// Text measurements are cached (R.146): every frame re-measured each label, and `fit` measured it again log(n) times, which made scrolling stutter
    var measureCache: [String: CGFloat] = [:]
    var fitCache: [String: String] = [:]
    func cached(_ key: String, _ compute: () -> CGFloat) -> CGFloat {
        if let v = measureCache[key] { return v }
        if measureCache.count > 6000 { measureCache.removeAll(keepingCapacity: true) }
        let v = compute()
        measureCache[key] = v
        return v
    }
    func font(_ size: CGFloat, _ bold: Bool = false) -> NSFont { NSFont.systemFont(ofSize: size, weight: bold ? .semibold : .regular) }
    func attrs(_ size: CGFloat, _ bold: Bool, _ alpha: CGFloat, _ c: NSColor? = nil) -> [NSAttributedString.Key: Any] {
        [.font: font(size, bold), .foregroundColor: (c ?? ink()).withAlphaComponent(alpha)]
    }
    @discardableResult
    func text(_ s: String, _ x: CGFloat, _ y: CGFloat, _ size: CGFloat, _ bold: Bool, _ alpha: CGFloat, _ draw: Bool, right: CGFloat? = nil, c: NSColor? = nil) -> CGFloat {
        let a = attrs(size, bold, alpha, c)
        let ns = NSString(string: s)
        let w = cached("t|\(size)|\(bold)|\(s)") { ns.size(withAttributes: a).width }
        if draw { ns.draw(at: NSPoint(x: right != nil ? right! - w : x, y: y), withAttributes: a); if shotOpen { frameText.append((NSRect(x: right != nil ? right! - w : x, y: y, width: w, height: size * 1.25), s)) } }
        return w
    }
    func wrapped(_ s: String, _ x: CGFloat, _ y: CGFloat, _ w: CGFloat, _ size: CGFloat, _ alpha: CGFloat, _ draw: Bool, c: NSColor? = nil, bold: Bool = false, lh: CGFloat = 1.0) -> CGFloat {
        var a = attrs(size, bold, alpha, c)
        if lh != 1.0 {
            let ps = NSMutableParagraphStyle()
            ps.lineHeightMultiple = lh
            a[.paragraphStyle] = ps
        }
        let ns = NSString(string: s)
        let rh = cached("w|\(w)|\(size)|\(bold)|\(lh)|\(s)") { ceil(ns.boundingRect(with: NSSize(width: w, height: 600), options: [.usesLineFragmentOrigin], attributes: a).height) }
        if draw { ns.draw(with: NSRect(x: x, y: y, width: w, height: rh), options: [.usesLineFragmentOrigin], attributes: a); if shotOpen { let bw = ceil(ns.boundingRect(with: NSSize(width: w, height: 600), options: [.usesLineFragmentOrigin], attributes: a).width); frameText.append((NSRect(x: x, y: y, width: bw, height: rh), s)) } }
        return rh
    }
    @discardableResult
    func pillWidth(_ label: String) -> CGFloat { chipWidth(label, "", 12) }
    @discardableResult
    func pill(_ label: String, _ x: CGFloat, _ y: CGFloat, active: Bool, right: CGFloat? = nil, _ draw: Bool, _ action: @escaping () -> Void) -> CGFloat {
        return chip(label, x, y, on: active, right: right, draw, action)
    }
    /// Meaning of an action button: icon id and colour (owner 00:15: every button reads by colour and icon, not only by words).
    func chipKind(_ label: String) -> (Int, NSColor?)? {
        switch label {
        case "Copy design link": return (1, color("doing"))
        case "Copy approval prompt": return (2, color("approval"))
        case "Copy prompt to re-verify", "Re-run", "Re-checking\u{2026}": return (3, rvColor())
        case "Copy cpd": return (4, color("done"))
        case "Cancel item", "Dismiss": return (5, color("blocked"))
        case "Not needed": return (6, color("na"))
        case "Copy prompt", "Copy question", "Copy", "Copy queue prompt", "Copy finish prompt", "Copy reopen prompt": return (7, nil)
        case "Add to queue", "Send answer", "Answer\u{2026}": return (8, nil)
        case "Edit text": return (9, nil)
        case "Move up": return (10, nil)
        default: return nil
        }
    }
    func drawChipIcon(_ k: Int, _ cx: CGFloat, _ cy: CGFloat, _ col: NSColor) {
        let p = NSBezierPath()
        p.lineWidth = 1.6; p.lineCapStyle = .round; p.lineJoinStyle = .round
        switch k {
        case 1:
            p.append(NSBezierPath(roundedRect: NSRect(x: cx - 6.5, y: cy - 2.5, width: 7, height: 5), xRadius: 2.5, yRadius: 2.5))
            p.append(NSBezierPath(roundedRect: NSRect(x: cx - 0.5, y: cy - 2.5, width: 7, height: 5), xRadius: 2.5, yRadius: 2.5))
        case 2, 11: p.move(to: NSPoint(x: cx - 5, y: cy)); p.line(to: NSPoint(x: cx - 1.5, y: cy + 3.5)); p.line(to: NSPoint(x: cx + 5, y: cy - 3.5))
        case 3:
            p.appendArc(withCenter: NSPoint(x: cx, y: cy), radius: 4.5, startAngle: 40, endAngle: 330)
            p.move(to: NSPoint(x: cx + 3.4, y: cy - 6)); p.line(to: NSPoint(x: cx + 3.4, y: cy - 2)); p.line(to: NSPoint(x: cx + 7, y: cy - 2.5))
        case 4, 10:
            p.move(to: NSPoint(x: cx, y: cy + 5)); p.line(to: NSPoint(x: cx, y: cy - 5))
            p.move(to: NSPoint(x: cx - 4, y: cy - 1)); p.line(to: NSPoint(x: cx, y: cy - 5)); p.line(to: NSPoint(x: cx + 4, y: cy - 1))
        case 5: p.move(to: NSPoint(x: cx - 4, y: cy - 4)); p.line(to: NSPoint(x: cx + 4, y: cy + 4)); p.move(to: NSPoint(x: cx + 4, y: cy - 4)); p.line(to: NSPoint(x: cx - 4, y: cy + 4))
        case 6: p.move(to: NSPoint(x: cx - 5, y: cy)); p.line(to: NSPoint(x: cx + 5, y: cy))
        case 7:
            p.append(NSBezierPath(roundedRect: NSRect(x: cx - 2, y: cy - 5, width: 7, height: 7), xRadius: 1.5, yRadius: 1.5))
            p.move(to: NSPoint(x: cx - 4.5, y: cy - 1)); p.line(to: NSPoint(x: cx - 4.5, y: cy + 5)); p.line(to: NSPoint(x: cx + 1.5, y: cy + 5))
        case 8: p.move(to: NSPoint(x: cx - 5, y: cy - 4.5)); p.line(to: NSPoint(x: cx + 6, y: cy)); p.line(to: NSPoint(x: cx - 5, y: cy + 4.5)); p.line(to: NSPoint(x: cx - 2.5, y: cy)); p.close()
        case 9: p.move(to: NSPoint(x: cx - 5, y: cy + 5)); p.line(to: NSPoint(x: cx - 4, y: cy + 1.5)); p.line(to: NSPoint(x: cx + 3, y: cy - 5.5)); p.line(to: NSPoint(x: cx + 5.5, y: cy - 3)); p.line(to: NSPoint(x: cx - 1.5, y: cy + 4)); p.close()
        default: return
        }
        col.setStroke()
        p.stroke()
    }
    func chipWidth(_ label: String, _ count: String, _ size: CGFloat) -> CGFloat {
        let hasChev = label.hasSuffix("\u{2304}")
        let base = hasChev ? String(label.dropLast(2)) : label
        var cw: CGFloat = text(base, 0, 0, size, true, 1, false) + 24
        if chipKind(label) != nil { cw += 20 }
        if hasChev { cw += 6 + 8 }
        if !count.isEmpty { cw += 6 + text(count, 0, 0, size - 1, true, 1, false) }
        return cw
    }
    /// The one chip of the approved design: 28px, 12px semibold, optional small count, tinted text, filled call-to-action.
    @discardableResult
    func chip(_ label: String, _ x: CGFloat, _ y: CGFloat, on: Bool = false, count: String = "", tint: NSColor? = nil, filled: Bool = false, h: CGFloat = 28, size: CGFloat = 12, right: CGFloat? = nil, _ draw: Bool, _ action: (() -> Void)? = nil) -> CGFloat {
        let cw = chipWidth(label, count, size)
        let px: CGFloat = right != nil ? right! - cw : x
        let r = NSRect(x: px, y: y, width: cw, height: h)
        if draw {
            let path = NSBezierPath(roundedRect: r, xRadius: h / 2, yRadius: h / 2)
            var fgc: NSColor = ink()
            var fga: CGFloat = 0.72
            let kd = chipKind(label)
            let eff: NSColor? = tint ?? kd?.1
            if filled {
                (eff ?? accent()).setFill()
                path.fill()
                fgc = NSColor.white
                fga = 1
            } else if on {
                if darkTheme {
                    NSColor.white.withAlphaComponent(0.18).setFill()
                    path.fill()
                    NSColor.white.withAlphaComponent(0.14).setStroke()
                } else {
                    accent().withAlphaComponent(0.22).setFill()
                    path.fill()
                    accent().withAlphaComponent(0.45).setStroke()
                }
                let ip = NSBezierPath(roundedRect: r.insetBy(dx: 0.5, dy: 0.5), xRadius: h / 2, yRadius: h / 2)
                ip.lineWidth = 1
                ip.stroke()
                fga = 1
            } else {
                if tint == nil, let kt = kd?.1 { kt.withAlphaComponent(0.18).setFill() } else { ov(0.07).setFill() }
                path.fill()
                if bentoMode && kd == nil && tint == nil {
                    ov(0.22).setStroke()
                    let bp = NSBezierPath(roundedRect: r.insetBy(dx: 0.5, dy: 0.5), xRadius: h / 2, yRadius: h / 2)
                    bp.lineWidth = 1
                    bp.stroke()
                    fga = 1
                }
            }
            if let t = eff, !filled { fgc = t; fga = 1 }
            let ty = y + (h - size * 1.22) / 2
            let hasChev = label.hasSuffix("\u{2304}")
            let base = hasChev ? String(label.dropLast(2)) : label
            var tx = px + 12
            if let k = kd { drawChipIcon(k.0, tx + 7, y + h / 2, fgc.withAlphaComponent(fga)); tx += 20 }
            let lw = text(base, tx, ty, size, true, fga, true, c: fgc)
            if hasChev {
                // Drawn chevron (the font glyph sits too low): 8x4.5, centred on the text's x-height.
                let cxv = tx + lw + 6
                let cyv = y + h / 2 - 1
                let cp = NSBezierPath()
                cp.move(to: NSPoint(x: cxv, y: cyv - 1.5))
                cp.line(to: NSPoint(x: cxv + 4, y: cyv + 2.5))
                cp.line(to: NSPoint(x: cxv + 8, y: cyv - 1.5))
                cp.lineWidth = 1.6
                cp.lineCapStyle = .round
                cp.lineJoinStyle = .round
                fgc.withAlphaComponent(fga).setStroke()
                cp.stroke()
            }
            if !count.isEmpty { text(count, tx + lw + 6, ty + 1, size - 1, true, fga * 0.7, true, c: fgc) }
            if let a = action { hits.append(Hit(rect: r, action: a)) }
        }
        return cw
    }
    /// Small uppercase label with letter spacing (section names, NEXT STEP, LAST 24 H).
    @discardableResult
    func caps(_ s: String, _ x: CGFloat, _ y: CGFloat, _ size: CGFloat, _ kern: CGFloat, _ alpha: CGFloat, _ draw: Bool, right: CGFloat? = nil, c: NSColor? = nil) -> CGFloat {
        var a = attrs(size, true, alpha, c)
        a[.kern] = NSNumber(value: Double(kern * size))
        let ns = NSString(string: s.uppercased())
        let cw = cached("c|\(size)|\(kern)|\(s)") { ns.size(withAttributes: a).width }
        if draw { ns.draw(at: NSPoint(x: right != nil ? right! - cw : x, y: y), withAttributes: a) }
        return cw
    }
    func richLine(_ parts: [(String, Bool, CGFloat)], _ x: CGFloat, _ y: CGFloat, _ w: CGFloat, _ size: CGFloat, _ draw: Bool) -> CGFloat {
        let out = NSMutableAttributedString()
        for p in parts { out.append(NSAttributedString(string: p.0, attributes: attrs(size, p.1, p.2))) }
        let ps = NSMutableParagraphStyle()
        ps.lineHeightMultiple = 1.18
        out.addAttribute(.paragraphStyle, value: ps, range: NSRange(location: 0, length: out.length))
        let r = out.boundingRect(with: NSSize(width: w, height: 600), options: [.usesLineFragmentOrigin])
        if draw { out.draw(with: NSRect(x: x, y: y, width: w, height: ceil(r.height)), options: [.usesLineFragmentOrigin]) }
        return ceil(r.height)
    }
    func fit(_ s: String, _ size: CGFloat, _ bold: Bool, _ maxW: CGFloat) -> String {
        let fk = "\(size)|\(bold)|\(maxW)|\(s)"
        if let hit = fitCache[fk] { return hit }
        if fitCache.count > 4000 { fitCache.removeAll(keepingCapacity: true) }
        let out = fitUncached(s, size, bold, maxW)
        fitCache[fk] = out
        return out
    }
    func fitUncached(_ s: String, _ size: CGFloat, _ bold: Bool, _ maxW: CGFloat) -> String {
        if text(s, 0, 0, size, bold, 1, false) <= maxW { return s }
        var lo = 0
        var hi = s.count
        while lo < hi {
            let mid = (lo + hi + 1) / 2
            if text(String(s.prefix(mid)) + "\u{2026}", 0, 0, size, bold, 1, false) <= maxW { lo = mid } else { hi = mid - 1 }
        }
        return String(s.prefix(lo)) + "\u{2026}"
    }
    /// Draws one line cut to maxW and remembers the full text for a hover tooltip when it had to be cut.
    @discardableResult
    func cutText(_ s: String, _ x: CGFloat, _ y: CGFloat, _ size: CGFloat, _ bold: Bool, _ alpha: CGFloat, _ maxW: CGFloat, c: NSColor? = nil) -> CGFloat {
        let f = fit(s, size, bold, maxW)
        if f != s { cutTips.append((NSRect(x: x, y: y - 2, width: maxW, height: size + 6), s)) }
        return text(f, x, y, size, bold, alpha, true, c: c)
    }
    /// Card surface of the design: soft white gradient on the night panel, white card with a hairline on the day panel.
    func surface(_ r: NSRect, _ radius: CGFloat, _ a1: CGFloat, _ a2: CGFloat) {
        let path = NSBezierPath(roundedRect: r, xRadius: radius, yRadius: radius)
        if darkTheme {
            if let g = NSGradient(starting: NSColor.white.withAlphaComponent(a1), ending: NSColor.white.withAlphaComponent(a2)) { g.draw(in: path, angle: 70) }
            NSGraphicsContext.saveGraphicsState()
            path.addClip()
            NSColor.white.withAlphaComponent(0.10).setFill()
            NSBezierPath(rect: NSRect(x: r.minX, y: r.minY, width: r.width, height: 1)).fill()
            NSGraphicsContext.restoreGraphicsState()
        } else {
            NSColor.white.setFill()
            path.fill()
            ov(0.08).setStroke()
            let ip = NSBezierPath(roundedRect: r.insetBy(dx: 0.5, dy: 0.5), xRadius: radius, yRadius: radius)
            ip.lineWidth = 1
            ip.stroke()
        }
    }
    /// Left edge as in the design (`box-shadow: inset 3px 0 0`): the card shape minus the same shape moved 3 px right, so the
    /// edge follows the rounded corners and tapers to nothing there, instead of a flat strip cut by the corners.
    func leftEdge(_ r: NSRect, _ radius: CGFloat, _ c: NSColor) {
        let outer = NSBezierPath(roundedRect: r, xRadius: radius, yRadius: radius)
        let inner = NSBezierPath(roundedRect: r.offsetBy(dx: 3, dy: 0), xRadius: radius, yRadius: radius)
        let both = NSBezierPath()
        both.append(outer)
        both.append(inner)
        both.windingRule = .evenOdd
        NSGraphicsContext.saveGraphicsState()
        outer.addClip()
        c.setFill()
        both.fill()
        NSGraphicsContext.restoreGraphicsState()
    }
    func accentBar(_ r: NSRect, _ c: NSColor) {
        c.setFill()
        NSBezierPath(roundedRect: NSRect(x: r.minX + 8, y: r.minY + 14, width: 3, height: max(4, r.height - 28)), xRadius: 1.5, yRadius: 1.5).fill()
    }
    func bar(_ r: NSRect, _ frac: CGFloat, _ from: NSColor, _ to: NSColor, glow: Bool) {
        ov(darkTheme ? 0.12 : 0.10).setFill()
        NSBezierPath(roundedRect: r, xRadius: r.height / 2, yRadius: r.height / 2).fill()
        let fw = max(r.height, r.width * min(1, max(0, frac)))
        let fr = NSRect(x: r.minX, y: r.minY, width: fw, height: r.height)
        let fp = NSBezierPath(roundedRect: fr, xRadius: r.height / 2, yRadius: r.height / 2)
        if glow && darkTheme {
            to.withAlphaComponent(0.25).setFill()
            NSBezierPath(roundedRect: fr.insetBy(dx: -2, dy: -3), xRadius: r.height, yRadius: r.height).fill()
        }
        if let g = NSGradient(starting: from, ending: to) { g.draw(in: fp, angle: 0) }
    }
    func flow(_ specs: [ChipSpec], _ x: CGFloat, _ y: CGFloat, _ maxW: CGFloat, _ draw: Bool) -> CGFloat {
        var cx = x
        var cy = y
        for s in specs {
            let cw = chipWidth(s.label, "", 12)
            if cx + cw > x + maxW + 0.5 && cx > x { cx = x; cy += 36 }
            chip(s.label, cx, cy, on: s.on, tint: s.tint, filled: s.filled, draw, s.action)
            cx += cw + 8
        }
        return cy + 28 - y
    }
    func alertRow(_ msg: String, _ aside: String, _ kind: String, _ y: CGFloat, _ w: CGFloat, _ draw: Bool, _ action: (() -> Void)?) -> CGFloat {
        let pad: CGFloat = 20
        let rect = NSRect(x: pad, y: y, width: w - 2 * pad, height: 40)
        let tint: NSColor = kind == "blocked" ? color("blocked") : (kind == "doing" ? color("doing") : color("skipped"))
        var fg: NSColor
        if kind == "blocked" { fg = darkTheme ? NSColor(srgbRed: 1.0, green: 0.616, blue: 0.592, alpha: 1) : NSColor(srgbRed: 0.69, green: 0.165, blue: 0.137, alpha: 1) }
        else if kind == "doing" { fg = darkTheme ? NSColor(srgbRed: 0.565, green: 0.745, blue: 1.0, alpha: 1) : NSColor(srgbRed: 0.098, green: 0.341, blue: 0.784, alpha: 1) }
        else { fg = darkTheme ? NSColor(srgbRed: 0.949, green: 0.773, blue: 0.431, alpha: 1) : NSColor(srgbRed: 0.55, green: 0.32, blue: 0.0, alpha: 1) }
        if draw {
            let path = NSBezierPath(roundedRect: rect, xRadius: 12, yRadius: 12)
            tint.withAlphaComponent(darkTheme ? 0.14 : 0.12).setFill()
            path.fill()
            leftEdge(rect, 12, tint)
            if darkTheme {
                tint.withAlphaComponent(0.30).setFill()
                NSBezierPath(ovalIn: NSRect(x: rect.minX + 12, y: y + 14, width: 12, height: 12)).fill()
            }
            tint.setFill()
            NSBezierPath(ovalIn: NSRect(x: rect.minX + 14, y: y + 16, width: 8, height: 8)).fill()
            if let a = action { hits.append(Hit(rect: rect, action: a)) }
        }
        let sw: CGFloat = aside.isEmpty ? 0 : text(aside, 0, 0, 12, false, 1, false)
        let maxW: CGFloat = rect.width - 34 - 14 - (sw > 0 ? sw + 12 : 0)
        if draw && fit(msg, 12.5, true, maxW) != msg { cutTips.append((NSRect(x: rect.minX + 34, y: y + 10, width: maxW, height: 20), msg)) }
        text(fit(msg, 12.5, true, maxW), rect.minX + 34, y + 12, 12.5, true, 1, draw, c: fg)
        if sw > 0 { text(aside, 0, y + 12, 12, false, 0.6, draw, right: rect.maxX - 14) }
        return 40
    }
    func showProgress(_ m: String, _ p: CGFloat) {
        toast = m
        progress = p
        onChange()
        if p >= 1 {
            DispatchQueue.main.asyncAfter(deadline: .now() + 1.2) { if self.progress >= 1 { self.toast = ""; self.progress = -1; self.onChange() } }
        }
    }

    /// Colour by meaning: red = something failed, green = done, the accent = information.
    func toastKind(_ m: String) -> String {
        let l = m.lowercased()
        if l.contains("failed") || l.contains("did not start") || l.contains("not sent") || l.contains("error") { return "error" }
        if l.contains("copied") || l.contains("opening the dashboard") { return "ok" }
        return "info"
    }
    func toastFill() -> NSColor {
        switch toastKind(toast) {
        case "error": return color("blocked")
        case "ok": return color("done")
        default: return accent()
        }
    }
    /// Reading time: about 0.07 s per character, at least 4 s; a failure stays at least 12 s (tap the message to close it).
    func toastSeconds(_ m: String) -> Double {
        let base = max(4.0, 2.5 + Double(m.count) * 0.07)
        return toastKind(m) == "error" ? max(12.0, base) : base
    }
    func showToast(_ m: String) {
        progress = -1
        toast = m
        onChange()
        if !m.isEmpty {
            DispatchQueue.main.asyncAfter(deadline: .now() + toastSeconds(m)) { if self.toast == m { self.toast = ""; self.onChange() } }
        }
    }

    /// Mini card with the next step of the task a branch belongs to: NEXT, its title and the button that copies the prompt (or the cpd word). Returns the height used.
    func nextRow(for b: Branch, _ x: CGFloat, _ cw: CGFloat, _ y: CGFloat, _ draw: Bool) -> CGFloat {
        let found = snap.cards.first(where: { !$0.nextLabel.isEmpty && b.name.lowercased().contains($0.task.lowercased()) })
        // Board Cpd: every branch waiting for cpd carries the NEXT row "Say cpd: push, CI, deploy" with the Copy cpd button.
        guard found != nil || b.kind == "cpd" else { return 0 }
        let key = "next:" + b.name
        let nextText = found?.nextLabel ?? "Say cpd: push, CI, deploy"
        let kind = found?.nextKind ?? "cpd"
        let prompt = found?.nextPrompt ?? ""
        var label = "Copy prompt"
        if kind == "cpd" { label = "Copy cpd" } else if copied == key { label = sentMark() }
        let bw = chipWidth(label, "", 12)
        let tw = cw - 24 - bw - 12
        let th = wrapped(nextText, 0, 0, tw, 12.5, 1, false, bold: true)
        var h: CGFloat = 10 + 12 + 2
        h += th + 10
        h = max(h, 48)
        if draw {
            let r = NSRect(x: x, y: y, width: cw, height: h)
            let path = NSBezierPath(roundedRect: r, xRadius: 12, yRadius: 12)
            accent().withAlphaComponent(darkTheme ? 0.20 : 0.16).setFill()
            path.fill()
            nextBorder().withAlphaComponent(0.45).setStroke()
            let ip = NSBezierPath(roundedRect: r.insetBy(dx: 0.5, dy: 0.5), xRadius: 12, yRadius: 12)
            ip.lineWidth = 1
            ip.stroke()
            caps(kind == "cpd" ? "REQUIRES ACTION" : "NEXT", x + 12, y + 10, 10, 0.1, 1, true, c: nextCap())
            _ = wrapped(nextText, x + 12, y + 24, tw, 12.5, 1, true, bold: true)
            chip(label, 0, y + (h - 28) / 2, filled: true, right: x + cw - 12, true) {
                if kind == "cpd" { self.runCpd() } else { self.sendToClaude(prompt, key) }
            }
        }
        return h
    }

    func switchProject(_ c: String) {
        repo = c
        UserDefaults.standard.set(c, forKey: "devflow.project")
        liveCache = nil
        lastLive = Date.distantPast
        forceLive = true
        currentLogo = nil
        snap = Snapshot()
        cardIdx = 0
        selected = nil
        tab = 0
        followed = ""
        onChange()
        onRefresh()
    }

    // "Copy cpd": the word cannot be typed for you, so it is copied and the Claude app is brought forward: paste (\u{2318}V) and send.
    func runCpd() {
        sendToClaude("cpd", "cpd")
    }
    /// Copy + start: the prompt goes straight into the open Claude chat and is sent, so an idle chat wakes up.
    /// Owner decision 29.11: no automatic sending into Claude (the window cannot be pointed at the task's chat); every button copies its prompt.
    func sendToClaude(_ s: String, _ label: String) {
        copyText(s, label)
        toast = "Copied \u{2014} paste it into this task\u{2019}s chat with \u{2318}V"
        onChange()
        let shown = toast
        DispatchQueue.main.asyncAfter(deadline: .now() + 6) { if self.toast == shown { self.toast = ""; self.onChange() } }
    }
    func sentMark() -> String { "Copied \u{2713}" }
    /// First https link inside a canvas field (the field may hold a link plus board ids).
    func firstURL(_ s: String) -> String? {
        for part in s.split(whereSeparator: { $0 == " " || $0 == "\n" }) where part.hasPrefix("https://") { return String(part) }
        return nil
    }
    func copyLink(_ url: String, _ label: String) {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(url, forType: .string)
        copied = label
        toast = "Design link copied"
        onChange()
        let shown = toast
        DispatchQueue.main.asyncAfter(deadline: .now() + 3) { if self.toast == shown { self.toast = "" }; self.copied = ""; self.onChange() }
    }
    func copyText(_ s: String, _ label: String) {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(s, forType: .string)
        copied = label
        toast = "Copied to clipboard \u{2014} paste into Claude with \u{2318}V"
        onChange()
        let shown = toast
        DispatchQueue.main.asyncAfter(deadline: .now() + toastSeconds(shown)) { if self.toast == shown || self.toastKind(self.toast) == "ok" { self.toast = "" }; self.copied = ""; self.onChange() }
    }

    // ---------- owner queue ----------
    func queuedItems(_ c: Card) -> [Item] { c.items.filter { $0.from == "owner" && $0.status == "todo" } }
    func pendingOps(_ c: Card) -> [QueueOp] {
        outbox.filter { (o: QueueOp) -> Bool in o.op == "enqueue" && o.task == c.task && !c.items.contains { (it: Item) -> Bool in it.cid == o.id } }
    }
    /// A tiny padlock centered in a square (locked "bud" items).
    func drawPadlock(_ r: NSRect) {
        // outlined padlock as in the Locked boards: body outline with the shackle above it (view is flipped: smaller y = higher)
        let c: NSColor = (darkTheme ? NSColor.white : ink()).withAlphaComponent(0.8)
        let body = NSRect(x: r.midX - 2.4, y: r.midY - 0.2, width: 4.8, height: 3.6)
        let bp = NSBezierPath(roundedRect: body.insetBy(dx: 0.4, dy: 0.4), xRadius: 1.2, yRadius: 1.2)
        bp.lineWidth = 0.7
        c.setStroke()
        bp.stroke()
        let sh = NSBezierPath()
        let rad: CGFloat = 1.5
        let cy = body.minY - 0.9
        sh.move(to: NSPoint(x: r.midX - rad, y: body.minY + 0.4))
        sh.line(to: NSPoint(x: r.midX - rad, y: cy))
        for i in 0...8 {
            let a = CGFloat.pi + CGFloat.pi * CGFloat(i) / 8
            sh.line(to: NSPoint(x: r.midX + rad * cos(a), y: cy + rad * sin(a)))
        }
        sh.line(to: NSPoint(x: r.midX + rad, y: body.minY + 0.4))
        sh.lineWidth = 0.7
        sh.lineCapStyle = .round
        sh.stroke()
    }

    func queueCount(_ c: Card) -> Int { queuedItems(c).count + pendingOps(c).count }

    func queueSend(_ op: String, task: String, text: String, stage: String, item: String) {
        let id = "w" + String(Int(Date().timeIntervalSince1970 * 1000), radix: 36) + String(Int.random(in: 0..<1296), radix: 36)
        outboxLock.lock()
        outbox.append(QueueOp(id: id, op: op, task: task, text: text, stage: stage, item: item, ts: Date().timeIntervalSince1970 * 1000, pushed: false))
        saveOutbox()
        outboxLock.unlock()
        flushOutbox { self.onChange() }
        onChange()
    }

    func ensureField() {
        if field != nil { return }
        let f = NSTextField(frame: NSRect(x: 0, y: 0, width: 200, height: 18))
        f.isBordered = false
        f.drawsBackground = false
        f.focusRingType = .none
        f.font = font(13)
        f.textColor = ink()
        f.placeholderString = "Describe it in a line\u{2026}"
        f.lineBreakMode = .byTruncatingTail
        f.delegate = self
        addSubview(f)
        field = f
    }

    func openComposer(_ it: Item? = nil) {
        guard cur != nil else { return }
        composer = true
        composerEdit = it?.id ?? ""
        composerStage = it?.stage ?? queueDefaultStage
        ensureField()
        field?.stringValue = it?.text ?? ""
        field?.textColor = ink()
        field?.isHidden = false
        NSApp.activate(ignoringOtherApps: true)
        window?.makeKeyAndOrderFront(nil)
        window?.makeFirstResponder(field)
        onChange()
    }

    func openAnswer(_ q: Question) {
        guard cur != nil else { return }
        composer = true
        composerEdit = ""
        composerQuestion = q.id
        composerQuestionText = q.text
        ensureField()
        field?.placeholderString = "Your answer\u{2026}"
        field?.stringValue = ""
        field?.textColor = ink()
        field?.isHidden = false
        NSApp.activate(ignoringOtherApps: true)
        window?.makeKeyAndOrderFront(nil)
        window?.makeFirstResponder(field)
        onChange()
    }

    func closeComposer() {
        composer = false
        composerQuestion = ""
        composerQuestionText = ""
        field?.placeholderString = "Describe it in a line\u{2026}"
        field?.isHidden = true
        field?.stringValue = ""
        window?.makeFirstResponder(nil)
        onChange()
    }

    func submitComposer() {
        let t = (field?.stringValue ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty, let c = cur else { return }
        if !composerQuestion.isEmpty { queueSend("answer", task: c.task, text: t, stage: "", item: composerQuestion) }
        else if composerEdit.isEmpty {
            if composerStage == newFeatureChip {
                // Board QueueSheet: "+ New feature…" opens a category named by the text ("Name | first item"; without "|" the name is also the item).
                let parts = t.components(separatedBy: "|").map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
                let fname = parts[0]
                let itemText = parts.count > 1 && !parts[1].isEmpty ? parts[1] : fname
                guard !fname.isEmpty else { return }
                queueSend("enqueue", task: c.task, text: itemText, stage: "Development \u{00B7} " + fname, item: "")
            } else { queueSend("enqueue", task: c.task, text: t, stage: composerStage, item: "") }
        }
        else { queueSend("edit", task: c.task, text: t, stage: "", item: composerEdit) }
        closeComposer()
    }

    var newFeatureChip: String { "\u{FF0B} New feature\u{2026}" }
    func composerStages() -> [String] {
        var out: [String] = [queueDefaultStage]
        for it in cur?.items ?? [] where it.stage.hasPrefix("Development \u{00B7} ") && !out.contains(it.stage) { out.append(it.stage) }
        for s in ["Design", "Tests"] where !out.contains(s) { out.append(s) }
        return Array(out.prefix(6)) + [newFeatureChip]
    }

    /// The bottom sheet over the Tasks tab: dimmed list, one text field, the category chips and the Add button.
    func drawComposer() {
        let w = bounds.width
        let m: CGFloat = 12
        let stages = composerQuestion.isEmpty ? composerStages() : []
        let qh: CGFloat = composerQuestion.isEmpty ? 0 : wrapped(composerQuestionText, 0, 0, w - 2 * m - 32, 12, 0.7, false) + 8
        var rows = stages.isEmpty ? 0 : 1
        var cx: CGFloat = m + 16
        for s in stages {
            let cw = chipWidth(s, "", 12)
            if cx + cw > w - m - 16 && cx > m + 16 { rows += 1; cx = m + 16 }
            cx += cw + 8
        }
        var h: CGFloat = 16 + 24 + 12 + qh + 44
        if rows > 0 { h += 12 + CGFloat(rows) * 28 + CGFloat(rows - 1) * 8 }
        h += 12 + 32 + 16
        let top = scrollY + bounds.height - h - m
        NSGraphicsContext.saveGraphicsState()
        NSBezierPath(roundedRect: NSRect(x: 0.75, y: scrollY + 0.75, width: w - 1.5, height: bounds.height - 1.5), xRadius: 22, yRadius: 22).addClip()
        NSColor(white: 0, alpha: darkTheme ? 0.55 : 0.30).setFill()
        NSBezierPath(rect: NSRect(x: 0, y: scrollY, width: w, height: bounds.height)).fill()
        NSGraphicsContext.restoreGraphicsState()
        hits.append(Hit(rect: NSRect(x: 0, y: scrollY, width: w, height: bounds.height)) { self.closeComposer() })
        let sheet = NSRect(x: m, y: top, width: w - 2 * m, height: h)
        let sheetFill: NSColor = darkTheme ? NSColor(srgbRed: 0.078, green: 0.02, blue: 0.18, alpha: 1) : NSColor(srgbRed: 1.0, green: 0.97, blue: 0.92, alpha: 1)
        sheetFill.setFill()
        NSBezierPath(roundedRect: sheet, xRadius: 18, yRadius: 18).fill()
        accent().withAlphaComponent(0.55).setStroke()
        let sp = NSBezierPath(roundedRect: sheet.insetBy(dx: 0.5, dy: 0.5), xRadius: 18, yRadius: 18)
        sp.lineWidth = 1
        sp.stroke()
        hits.append(Hit(rect: sheet) {})
        let x0 = sheet.minX + 16
        let title = !composerQuestion.isEmpty ? "Answer " + composerQuestion : (composerEdit.isEmpty ? "Add to the queue" : "Edit queue item")
        text(title, x0, top + 16 + 4, 13, true, 1, true)
        chip("\u{2715}", 0, top + 16, h: 24, right: sheet.maxX - 16, true) { self.closeComposer() }
        if qh > 0 { _ = wrapped(composerQuestionText, x0, top + 16 + 24 + 8, sheet.width - 32, 12, 0.7, true) }
        let fr = NSRect(x: x0, y: top + 16 + 24 + 12 + qh, width: sheet.width - 32, height: 44)
        ov(0.10).setFill()
        NSBezierPath(roundedRect: fr, xRadius: 12, yRadius: 12).fill()
        accent().setStroke()
        let fp = NSBezierPath(roundedRect: fr.insetBy(dx: 0.75, dy: 0.75), xRadius: 12, yRadius: 12)
        fp.lineWidth = 1.5
        fp.stroke()
        field?.frame = NSRect(x: fr.minX + 14, y: fr.minY - scrollY + 13, width: fr.width - 28, height: 18)
        var chx = x0
        var chy = fr.maxY + 12
        for st in stages {
            let cw = chipWidth(st, "", 12)
            if chx + cw > sheet.maxX - 16 && chx > x0 { chx = x0; chy += 36 }
            let name = st
            chip(st, chx, chy, on: st == composerStage, true) { self.composerStage = name; self.onChange() }
            chx += cw + 8
        }
        let by = top + h - 16 - 32
        let taskName = cur?.task ?? ""
        let hint = composerQuestion.isEmpty ? "For " + taskName + " \u{00B7} Enter adds \u{00B7} Esc closes" : "For " + taskName + " \u{00B7} Enter sends \u{00B7} Esc closes"
        text(hint, x0, by + 9, 11.5, false, 0.5, true)
        let canAdd = !(field?.stringValue ?? "").trimmingCharacters(in: .whitespaces).isEmpty
        chip(!composerQuestion.isEmpty ? "Send answer" : (composerEdit.isEmpty ? "Add to queue" : "Save"), 0, by, filled: canAdd, h: 32, right: sheet.maxX - 16, true) { self.submitComposer() }
    }

    func queueLane(_ c: Card, _ qi: [Item], _ po: [QueueOp], _ w: CGFloat, _ y: CGFloat, _ draw: Bool) -> CGFloat {
        let pad: CGFloat = 20
        let n = qi.count + po.count
        let h: CGFloat = 14 + 20 + CGFloat(n) * 40 + 8
        if draw {
            surface(NSRect(x: pad, y: y, width: w - 2 * pad, height: h), 16, 0.10, 0.04)
            accentBar(NSRect(x: pad, y: y, width: w - 2 * pad, height: h), nextCap())
            text("Queued from you", pad + 20, y + 14, 13, true, 1, true)
            text("\(n) waiting", 0, y + 15, 11.5, true, 1, true, right: w - pad - 16, c: nextCap())
            var ry = y + 14 + 20
            let tw = w - 2 * pad - 130
            for it in qi {
                ov(0.08).setFill()
                NSBezierPath(rect: NSRect(x: pad + 20, y: ry, width: w - 2 * pad - 36, height: 1)).fill()
                color("todo").setFill()
                NSBezierPath(roundedRect: NSRect(x: pad + 20, y: ry + 15, width: 10, height: 10), xRadius: 3, yRadius: 3).fill()
                cutText(it.text, pad + 38, ry + 6, 12.5, true, 1, tw)
                cutText(it.id + " \u{00B7} " + it.stage, pad + 38, ry + 22, 10.5, false, 0.5, tw)
                text("queued", 0, ry + 13, 10, true, 1, true, right: w - pad - 16, c: nextCap())
                let id = it.id
                let task = c.task
                hits.append(Hit(rect: NSRect(x: pad, y: ry, width: w - 2 * pad, height: 40)) { self.tab = 0; self.selected = (task, id); self.onChange() })
                ry += 40
            }
            for o in po {
                ov(0.08).setFill()
                NSBezierPath(rect: NSRect(x: pad + 20, y: ry, width: w - 2 * pad - 36, height: 1)).fill()
                color("skipped").setFill()
                NSBezierPath(roundedRect: NSRect(x: pad + 20, y: ry + 15, width: 10, height: 10), xRadius: 3, yRadius: 3).fill()
                cutText(o.text, pad + 38, ry + 6, 12.5, true, 1, tw)
                let sub = outboxError.isEmpty ? "Sending\u{2026}" : outboxError
                cutText(sub, pad + 38, ry + 22, 10.5, false, 0.7, tw, c: tcolor("skipped"))
                text("pending", 0, ry + 13, 10, true, 1, true, right: w - pad - 16, c: tcolor("skipped"))
                ry += 40
            }
        }
        return h
    }

    @objc func moveMenuPicked(_ sender: NSMenuItem) {
        guard let pair = sender.representedObject as? [String], pair.count == 3 else { return }
        queueSend("move", task: pair[0], text: "", stage: pair[2], item: pair[1])
    }

    /// Open questions for the owner: wrapped text, Copy question only (owner 30.11); answered ones fold into a muted line.
    func questionsBlock(_ c: Card, _ w: CGFloat, _ y0: CGFloat, _ draw: Bool) -> CGFloat {
        let pad: CGFloat = 20
        let open = c.questions.filter { $0.status == "open" }
        // owner 01.12 (R.232): a dismissed question is gone from the list, only real answers stay
        let settled = c.questions.filter { $0.status == "answered" }.reversed()
        if open.isEmpty && settled.isEmpty { return 0 }
        var y = y0
        if !open.isEmpty {
            _ = caps("OPEN QUESTIONS \u{00B7} \(open.count)", pad, y, 11, 0.08, 1, draw, c: kindColor("ask"))
            y += 20
        }
        let inner = w - 2 * pad - 36
        for (qi, q) in open.enumerated() {
            let first = qi == 0
            let qstage = c.items.first { $0.id == q.item }?.stage ?? ""
            let sent = outbox.contains { $0.task == c.task && $0.item == q.id && ($0.op == "answer" || $0.op == "dismiss") }
            let th = wrapped(q.text, 0, 0, inner, 13, 1, false, bold: true) + 17
            // option chips wrap over rows
            var rows = 0
            var cx: CGFloat = 0
            for o in ([] as [String]) {
                let cw = chipWidth(o, "", 12)
                if rows == 0 || cx + cw > inner { rows += 1; cx = 0 }
                cx += cw + 8
            }
            let optH: CGFloat = rows == 0 ? 0 : CGFloat(rows) * 28 + CGFloat(rows - 1) * 8 + 10
            let h: CGFloat = 14 + th + 10 + optH + (first ? 28 + 14 : 4)
            if draw {
                let r = NSRect(x: pad, y: y, width: w - 2 * pad, height: h)
                surface(r, 16, first ? 0.16 : 0.10, 0.04)
                accentBar(r, kindColor("ask"))
                let meta = q.id + (qstage.isEmpty ? "" : " \u{00B7} " + qstage.uppercased())
                caps(meta, pad + 20, y + 12, 10, 0.1, 1, true, c: kindColor("ask"))
                if q.askedAt > 0 {
                    let d = Date(timeIntervalSince1970: q.askedAt > 1e11 ? q.askedAt / 1000 : q.askedAt)
                    let f = DateFormatter(); f.dateFormat = "HH:mm"
                    text("asked " + f.string(from: d), 0, y + 12, 10.5, false, 0.5, true, right: w - pad - 18)
                }
                _ = wrapped(q.text, pad + 20, y + 29, inner, 13, 1, true, bold: true)
                var oy = y + 14 + th + 10
                var ox = pad + 20
                if !sent {
                    for o in ([] as [String]) {
                        let cw = chipWidth(o, "", 12)
                        if ox + cw > pad + 20 + inner && ox > pad + 20 { ox = pad + 20; oy += 36 }
                        let qid = q.id
                        let task = c.task
                        let val = o
                        chip(val, ox, oy, tint: kindColor("ask"), true) { self.queueSend("answer", task: task, text: val, stage: "", item: qid) }
                        ox += cw + 8
                    }
                }
                let ay = y + h - 14 - 28
                if !first {
                } else if sent {
                    text(outboxError.isEmpty ? "Sent \u{00B7} waiting for the chat\u{2026}" : outboxError, pad + 20, ay + 7, 11.5, false, 0.7, true, c: tcolor("skipped"))
                } else {
                    var bx = pad + 20
                    let ckey = "q:" + q.id
                    let prompt = "[wfp:ask:" + q.id + "] " + c.task + " " + q.id + ": " + q.text + (q.options.isEmpty ? "" : "\nOptions: " + q.options.joined(separator: " / ")) + "\nMy answer: "
                    let cw = chip(copied == ckey ? sentMark() : "Copy question", bx, ay, true) { self.sendToClaude(prompt, ckey) }
                    bx += cw + 8
                }
            }
            y += h + 10
        }
        if !settled.isEmpty {
            // owner 01.12 (R.228): a closed block with the counts; opened it lists every question with its answer, newest first
            let nAns = settled.filter { $0.status == "answered" }.count
            let nDis = settled.count - nAns
            let hr = NSRect(x: pad, y: y, width: w - 2 * pad, height: 40)
            if draw {
                surface(hr, 14, 0.08, 0.04)
                _ = caps((answeredOpen ? "\u{25BE} " : "\u{25B8} ") + "ANSWERED \u{00B7} \(settled.count)", pad + 16, y + 14, 11, 0.08, 1, true, c: kindColor("ask"))
                let sub = (nAns > 0 ? "\(nAns) answered" : "") + (nAns > 0 && nDis > 0 ? " \u{00B7} " : "") + (nDis > 0 ? "\(nDis) dismissed" : "")
                text(sub, 0, y + 12, 11.5, false, 0.55, true, right: w - pad - 16)
                hits.append(Hit(rect: hr) { self.answeredOpen.toggle(); self.onChange() })
            }
            y += 40 + 8
            if answeredOpen {
                let aw = w - 2 * pad - 32
                for q in settled {
                    let qstage = c.items.first { $0.id == q.item }?.stage ?? ""
                    let said = q.status == "answered" ? q.answer : "Dismissed, no answer needed"
                    let qh = wrapped(q.text, 0, 0, aw, 12.5, 0.9, false, bold: true)
                    let ah = wrapped(said, 0, 0, aw, 12, 0.75, false)
                    let rh: CGFloat = 12 + 14 + 4 + qh + 6 + ah + 12
                    if draw {
                        let rr = NSRect(x: pad, y: y, width: w - 2 * pad, height: rh)
                        surface(rr, 14, 0.06, 0.03)
                        let meta = q.id + (qstage.isEmpty ? "" : " \u{00B7} " + qstage.uppercased())
                        _ = caps(meta, pad + 16, y + 12, 10, 0.1, 1, true, c: kindColor("ask"))
                        if q.askedAt > 0 {
                            let d = Date(timeIntervalSince1970: q.askedAt > 1e11 ? q.askedAt / 1000 : q.askedAt)
                            let f = DateFormatter(); f.dateFormat = "HH:mm"
                            text("asked " + f.string(from: d), 0, y + 12, 10.5, false, 0.5, true, right: w - pad - 16)
                        }
                        _ = wrapped(q.text, pad + 16, y + 30, aw, 12.5, 0.9, true, bold: true)
                        _ = wrapped(said, pad + 16, y + 30 + qh + 6, aw, 12, 0.75, true, c: q.status == "answered" ? tcolor("done") : nil)
                    }
                    y += rh + 8
                }
            }
        }
        return y - y0 + 10
    }

    /// Height of the message banner for a given panel width: the text wraps, nothing is cut or overflows.
    func toastHeight(_ w: CGFloat) -> CGFloat {
        if toast.isEmpty { return 0 }
        let th = wrapped(toast, 0, 0, w - 28 - 28, 12.5, 1, false, bold: true)
        return 14 + th + 14 + (progress >= 0 ? 14 : 0)
    }

    func drawToast(_ r: NSRect) {
        hits.append(Hit(rect: r) { self.toast = ""; self.progress = -1; self.onChange() })
        toastFill().setFill()
        NSBezierPath(roundedRect: r, xRadius: 14, yRadius: 14).fill()
        _ = wrapped(toast, r.minX + 14, r.minY + 14, r.width - 28, 12.5, 1, true, c: NSColor.white, bold: true)
        if progress >= 0 {
            let track = NSRect(x: r.minX + 14, y: r.maxY - 18, width: r.width - 28, height: 5)
            NSColor(white: 1, alpha: 0.28).setFill()
            NSBezierPath(roundedRect: track, xRadius: 2.5, yRadius: 2.5).fill()
            NSColor.white.setFill()
            NSBezierPath(roundedRect: NSRect(x: track.minX, y: track.minY, width: max(5, track.width * min(progress, 1)), height: 5), xRadius: 2.5, yRadius: 2.5).fill()
        }
    }

    /// Owner 01.12 (R.237): ONE definition of how a step card looks per kind; the Full view's top card and the mini pill both call it,
    /// so they cannot drift: doing is blue play, owner (blocked) red, cpd amber, anything else the teal next-step arrow.
    func stepStyle(_ kind: String) -> (key: String, head: String, label: String, color: NSColor) {
        switch kind {
        case "doing": return ("doing", "IN PROGRESS", "In progress", tcolor("doing"))
        case "owner": return ("blocked", "BLOCKED", "Blocked", tcolor("blocked"))
        // owner 01.12 (R.238): a step that cannot be done without the owner (the cpd word) is never "next": it is "Requires action"
        case "cpd": return ("action", "REQUIRES ACTION", "Requires action", kindColor("action"))
        default: return ("next", "NEXT STEP", "Next step", kindColor("next"))
        }
    }

    /// Owner 01.12 (R.236): the mini pill always shows what is going on right now, by the same colors as the full view:
    /// key, label, color. Priority: approval, open question, paused, re-verify, in progress, then what wf says is next.
    func miniState(_ c: Card) -> (String, String, NSColor) {
        // the pill reads the very same fields the Full view's top cards read (doingList, questions, nextKind/nextLabel), so the two can never disagree
        if c.items.contains(where: { $0.approval }) { return ("approval", "Needs your approval", color("approval")) }
        if c.questions.contains(where: { $0.status == "open" }) { return ("ask", "Open question", kindColor("ask")) }
        if c.items.contains(where: { $0.paused }) { return ("paused", "Paused", color("paused")) }
        // the Full view draws a Re-verifying card for every re-verify item, wherever it sits in the doing list
        if c.items.contains(where: { $0.reverify }) { return ("reverify", "Re-verifying", rvColor()) }
        if !c.doingList.isEmpty {
            let st = stepStyle("doing")
            return (st.key, st.label, st.color)
        }
        if c.nextLabel.isEmpty { return ("done", "Done", tcolor("done")) }
        let st = stepStyle(c.nextKind)
        return (st.key, st.label, st.color)
    }

    /// The pill's state glyph, outlined in the state color inside a rounded tile (same drawing language as the cards).
    func drawMiniGlyph(_ key: String, _ tile: NSRect, _ kc: NSColor) {
        kc.withAlphaComponent(0.20).setFill()
        NSBezierPath(roundedRect: tile, xRadius: 7, yRadius: 7).fill()
        kc.setStroke()
        let g = NSBezierPath()
        g.lineWidth = 1.6; g.lineCapStyle = .round; g.lineJoinStyle = .round
        let m = NSPoint(x: tile.midX, y: tile.midY)
        switch key {
        case "doing":
            g.move(to: NSPoint(x: m.x - 3, y: m.y - 4.5)); g.line(to: NSPoint(x: m.x + 4.5, y: m.y)); g.line(to: NSPoint(x: m.x - 3, y: m.y + 4.5)); g.close()
        case "paused":
            g.move(to: NSPoint(x: m.x - 3, y: m.y - 4.5)); g.line(to: NSPoint(x: m.x - 3, y: m.y + 4.5))
            g.move(to: NSPoint(x: m.x + 3, y: m.y - 4.5)); g.line(to: NSPoint(x: m.x + 3, y: m.y + 4.5))
        case "blocked":
            g.appendOval(in: NSRect(x: m.x - 5, y: m.y - 5, width: 10, height: 10))
            g.move(to: NSPoint(x: m.x - 3.5, y: m.y + 3.5)); g.line(to: NSPoint(x: m.x + 3.5, y: m.y - 3.5))
        case "ask":
            g.appendArc(withCenter: NSPoint(x: m.x, y: m.y - 2), radius: 3, startAngle: 180, endAngle: 450, clockwise: true)
            g.move(to: NSPoint(x: m.x, y: m.y + 3)); g.line(to: NSPoint(x: m.x, y: m.y + 4))
            g.move(to: NSPoint(x: m.x, y: m.y - 6.5)); g.line(to: NSPoint(x: m.x, y: m.y - 6.4))
        case "approval":
            g.move(to: NSPoint(x: m.x, y: m.y - 5)); g.line(to: NSPoint(x: m.x, y: m.y + 1.5))
            g.move(to: NSPoint(x: m.x, y: m.y + 5)); g.line(to: NSPoint(x: m.x, y: m.y + 5.1))
        case "reverify", "recheck":
            g.appendArc(withCenter: m, radius: 5, startAngle: 40, endAngle: 330, clockwise: false)
            g.move(to: NSPoint(x: m.x + 4, y: m.y - 5.5)); g.line(to: NSPoint(x: m.x + 4.5, y: m.y - 2)); g.line(to: NSPoint(x: m.x + 1, y: m.y - 2.6))
        case "action":
            // an arrow stepping into a bar: "your move"
            g.move(to: NSPoint(x: m.x - 6, y: m.y)); g.line(to: NSPoint(x: m.x + 2, y: m.y))
            g.move(to: NSPoint(x: m.x - 1.5, y: m.y - 4)); g.line(to: NSPoint(x: m.x + 2.5, y: m.y)); g.line(to: NSPoint(x: m.x - 1.5, y: m.y + 4))
            g.move(to: NSPoint(x: m.x + 5.5, y: m.y - 5.5)); g.line(to: NSPoint(x: m.x + 5.5, y: m.y + 5.5))
        case "done":
            g.move(to: NSPoint(x: m.x - 5, y: m.y)); g.line(to: NSPoint(x: m.x - 1.5, y: m.y + 3.5)); g.line(to: NSPoint(x: m.x + 5, y: m.y - 3.5))
        default:
            g.move(to: NSPoint(x: m.x - 5, y: m.y)); g.line(to: NSPoint(x: m.x + 5, y: m.y))
            g.move(to: NSPoint(x: m.x + 1, y: m.y - 4)); g.line(to: NSPoint(x: m.x + 5, y: m.y)); g.line(to: NSPoint(x: m.x + 1, y: m.y + 4))
        }
        g.stroke()
    }

    func collapsedWidth() -> CGFloat {
        guard let c = cur else { return 250 }
        let blocked = c.items.filter { $0.status == "blocked" }.count
        let left = text(fit(c.task, 14, true, 150), 0, 0, 14, true, 1, false) + 6 + text("\(c.pct)%", 0, 0, 14, false, 1, false)
        var rs = blocked > 0 ? "\(c.done)/\(c.total) \u{00B7} \(blocked) blocked" : "\(c.done)/\(c.total)"
        if queueCount(c) > 0 { rs += " \u{00B7} \(queueCount(c)) queued" }
        let lockedN = c.items.filter { $0.locked }.count
        if lockedN > 0 { rs += " \u{00B7} \(lockedN) locked" }
        let right = text(rs, 0, 0, 11.5, true, 1, false)
        return min(max(280, 36 + 30 + left + 16 + right), 430)
    }

    func renderCollapsed(_ w: CGFloat, _ draw: Bool) -> CGFloat {
        let p: CGFloat = 18
        guard let c = cur else {
            // Loading and failed-load states never reach here: `collapsed` is false while loadingNow (milestone window only).
            text("Ready", p, 18, 13, true, 1, draw, c: tcolor("done"))
            text("no active task", 0, 20, 11.5, false, 0.6, draw, right: w - p)
            return 58
        }
        let blocked = c.items.filter { $0.status == "blocked" }.count
        if draw && fit(c.task, 14, true, 150) != c.task { cutTips.append((NSRect(x: p + 32, y: 12, width: 150, height: 20), c.task)) }
        let ms = miniState(c)
        let tile = NSRect(x: p, y: 10, width: 24, height: 24)
        if draw {
            drawMiniGlyph(ms.0, tile, ms.2)
            cutTips.append((tile, ms.1))
        }
        let tx = p + 32
        let tw0 = text(fit(c.task, 14, true, 150), tx, 14, 14, true, 1, draw)
        text("\(c.pct)%", tx + tw0 + 6, 14, 14, false, 0.75, draw, c: ms.2)
        var rs = blocked > 0 ? "\(c.done)/\(c.total) \u{00B7} \(blocked) blocked" : "\(c.done)/\(c.total)"
        if queueCount(c) > 0 { rs += " \u{00B7} \(queueCount(c)) queued" }
        let lockedN = c.items.filter { $0.locked }.count
        if lockedN > 0 { rs += " \u{00B7} \(lockedN) locked" }
        text(rs, 0, 16, 11.5, true, blocked > 0 ? 1 : 0.8, draw, right: w - p, c: blocked > 0 ? tcolor("blocked") : nil)
        if draw {
            let r = NSRect(x: p, y: 41, width: w - 2 * p, height: 6)
            bar(r, CGFloat(c.pct) / 100, NSColor(srgbRed: 0.184, green: 0.663, blue: 0.408, alpha: 1), NSColor(srgbRed: 0.345, green: 0.839, blue: 0.553, alpha: 1), glow: false)
        }
        let th = toastHeight(w)
        if th > 0 {
            if draw { drawToast(NSRect(x: 10, y: 61, width: w - 20, height: th)) }
            return 61 + th + 12
        }
        return 61
    }

    func renderHeader(_ w: CGFloat, _ y: CGFloat, _ draw: Bool) -> CGFloat {
        let pad: CGFloat = 20
        if let img = currentLogo {
            let ih: CGFloat = 30
            let iw = min(w * 0.5, img.size.width * ih / max(1, img.size.height))
            if draw { img.draw(in: NSRect(x: pad, y: y + 1, width: iw, height: ih), from: NSRect.zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil) }
        } else {
            let pname = snap.project.isEmpty ? projectLabel(repo) : snap.project
            text(loadingNow ? pname.capitalized : pname, pad, y + 7, 16, true, 1, draw)
        }
        let dash = snap.dashboard
        let dw = chip("Dashboard \u{2197}", 0, y + 2, right: w - pad, draw) {
            if let u = URL(string: dash), !dash.isEmpty {
                openDashboard(u, { msg in self.showToast(msg) }, { msg, p in self.showProgress(msg, p) })
            }
        }
        // restart: relaunches itself on purpose and so also picks up any new build (owner 29.11)
        chip("\u{21BB} Restart", 0, y + 2, right: w - pad - dw - 8, draw) { relaunchSelf() }
        return y + 32 + 16
    }

    func renderSwitcher(_ w: CGFloat, _ y: CGFloat, _ draw: Bool) -> CGFloat {
        let clones = projectClones()
        if clones.count < 2 { return y }
        let pad: CGFloat = 20
        // Segmented control: the current project shows its logo (or name), the others their names.
        let segH: CGFloat = 44
        let segPad: CGFloat = 4
        let total = w - 2 * pad
        let segW = (total - 2 * segPad) / CGFloat(clones.count)
        if draw {
            ov(0.07).setFill()
            NSBezierPath(roundedRect: NSRect(x: pad, y: y, width: total, height: segH + 2 * segPad), xRadius: 16, yRadius: 16).fill()
        }
        for (i, c) in clones.enumerated() {
            let sr = NSRect(x: pad + segPad + CGFloat(i) * segW, y: y + segPad, width: segW, height: segH)
            let on = c == repo
            if draw {
                if on {
                    ov(0.16).setFill()
                    NSBezierPath(roundedRect: sr, xRadius: 12, yRadius: 12).fill()
                }
                if on, let img = currentLogo {
                    let ih: CGFloat = 22
                    let iw = min(segW - 16, img.size.width * ih / max(1, img.size.height))
                    img.draw(in: NSRect(x: sr.midX - iw / 2, y: sr.midY - ih / 2, width: iw, height: ih), from: NSRect.zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
                } else {
                    let nm = projectLabel(c)
                    let nw = text(nm, 0, 0, 14, true, 1, false)
                    text(nm, sr.midX - nw / 2, sr.midY - 8, 14, true, on ? 1 : 0.7, true)
                }
                hits.append(Hit(rect: sr, action: { self.switchProject(c) }))
            }
        }
        return y + segH + 2 * segPad + 16
    }

    func renderTabs(_ w: CGFloat, _ y0: CGFloat, _ draw: Bool) -> CGFloat {
        let pad: CGFloat = 20
        var y = y0
        let devN = snap.branches.filter { $0.kind == "dev" }.count + max(0, snap.cards.count - 1)
        let cpdN = snap.branches.filter { $0.kind == "cpd" }.count
        let oldN = snap.branches.filter { $0.kind == "stale" }.count
        let waitN = snap.cards.reduce(0) { $0 + $1.items.filter { $0.status == "blocked" }.count } + cpdN
        let specs: [(String, String, Int)] = [("Tasks", "", 0), ("In dev", "\(devN)", 1), ("cpd", "\(cpdN)", 2), ("Waiting", "\(waitN)", 5), ("Activity", "", 6), ("Pipeline", "", 3), ("Old", "\(oldN)", 4)]
        let size: CGFloat = 12
        var x = pad
        for sp in specs {
            let cw = chipWidth(sp.0, sp.1, size)
            if x + cw > w - pad + 0.5 && x > pad { x = pad; y += 36 }
            let tint: NSColor? = (sp.2 == 5 && waitN > 0) ? tcolor("skipped") : nil
            let id = sp.2
            chip(sp.0, x, y, on: tab == id, count: sp.1, tint: tint, size: size, draw) { self.tab = id; self.moreOpen = false; self.onChange() }
            x += cw + 8
        }
        y += 28 + 16
        return y
    }

    func render(_ w: CGFloat, _ draw: Bool) -> CGFloat {
        if draw { hits = []; squares = [] }
        if collapsed { return renderCollapsed(w, draw) }
        var y: CGFloat = 20
        y = renderHeader(w, y, draw)
        // while the first load runs (or failed) there is nothing to switch between: no tabs, no counters, no footer buttons
        if loadingNow { y = renderLoading(w, y, draw); return y + 20 }
        y = renderSwitcher(w, y, draw)
        y = renderTabs(w, y, draw)
        // R.250: a running cpd phase (push, CI, deploy) is shown as work in progress
        if !snap.running.isEmpty {
            y += alertRow("In progress: \(snap.running.joined(separator: ", "))", "cpd", "doing", y, w, draw, nil) + 16
        }
        if snap.stalled && snap.lastMove > 0 {
            let mins = Int((Date().timeIntervalSince1970 * 1000 - snap.lastMove) / 60000)
            y += alertRow("Stalled: no progress for \(mins) min", "limit \(snap.stallMin)", "skipped", y, w, draw, nil) + 16
        }
        if let bad = snap.pipeline.first(where: { $0.state == "fail" }) {
            let hasUrl = !bad.url.isEmpty
            let ah = alertRow("\(bad.stage) failed \u{00B7} \(bad.detail)", hasUrl ? "Open run \u{2197}" : "Details", "blocked", y, w, draw) {
                if let u = URL(string: bad.url), hasUrl { NSWorkspace.shared.open(u) } else { self.tab = 3; self.onChange() }
            }
            y += ah + 16
        }
        switch tab {
        case 0: y = renderTasks(w, y, draw)
        case 1, 4: y = renderBranches(w, y, draw)
        case 2: y = renderCpd(w, y, draw)
        case 3: y = renderPipeline(w, y, draw)
        case 5: y = renderWaiting(w, y, draw)
        default: y = renderActivity(w, y, draw)
        }
        y = renderFooter(w, y, draw)
        return y + 20
    }

    // MARK: Full / Bento modes (owner-approved boards Modes01-09, Bento20)
    /// Row of the Tasks tab: only the Full | Bento toggle, on the right (owner 30.11 04:23: the task name and percent beside it duplicated the page).
    func renderModeRow(_ w: CGFloat, _ y0: CGFloat, _ c: Card, _ draw: Bool) -> CGFloat {
        let pad: CGFloat = 20
        let rowH: CGFloat = 30
        if draw {
            let fw = text("Full", 0, 0, 11, true, 1, false) + 24
            let bw = text("Bento", 0, 0, 11, true, 1, false) + 24
            let seg = NSRect(x: w - pad - fw - bw - 4, y: y0 + 1, width: fw + bw + 4, height: rowH - 2)
            ov(0.35).setStroke()
            let outline = NSBezierPath(roundedRect: seg.insetBy(dx: 0.5, dy: 0.5), xRadius: seg.height / 2, yRadius: seg.height / 2)
            outline.lineWidth = 1
            outline.stroke()
            let fr = NSRect(x: seg.minX + 2, y: seg.minY + 2, width: fw, height: seg.height - 4)
            let br = NSRect(x: fr.maxX, y: seg.minY + 2, width: bw, height: seg.height - 4)
            let onR = bentoMode ? br : fr
            accent().withAlphaComponent(0.45).setFill()
            NSBezierPath(roundedRect: onR, xRadius: onR.height / 2, yRadius: onR.height / 2).fill()
            text("Full", fr.minX + 12, fr.minY + 5, 11, true, bentoMode ? 0.6 : 1, true)
            text("Bento", br.minX + 12, br.minY + 5, 11, true, bentoMode ? 1 : 0.6, true)
            hits.append(Hit(rect: fr, action: { self.setMode(false) }))
            hits.append(Hit(rect: br, action: { self.setMode(true) }))
        }
        return y0 + rowH + 12
    }

    // ---------- Bento (boards Bento11-16, Modes08/09): the same data as Full, as compact tiles ----------
    func bentoSurface(_ r: NSRect, _ tint: NSColor?) {
        (tint?.withAlphaComponent(darkTheme ? 0.14 : 0.12) ?? ov(0.06)).setFill()
        NSBezierPath(roundedRect: r, xRadius: 14, yRadius: 14).fill()
        (tint?.withAlphaComponent(0.6) ?? ov(0.18)).setStroke()
        let p = NSBezierPath(roundedRect: r.insetBy(dx: 0.5, dy: 0.5), xRadius: 14, yRadius: 14)
        p.lineWidth = 1
        p.stroke()
    }
    func flatBar(_ r: NSRect, _ frac: CGFloat, _ col: NSColor) {
        ov(darkTheme ? 0.12 : 0.14).setFill()
        NSBezierPath(roundedRect: r, xRadius: r.height / 2, yRadius: r.height / 2).fill()
        if frac > 0 {
            col.setFill()
            NSBezierPath(roundedRect: NSRect(x: r.minX, y: r.minY, width: max(r.height, r.width * min(1, frac)), height: r.height), xRadius: r.height / 2, yRadius: r.height / 2).fill()
        }
    }
    /// at most two lines, the second with an ellipsis (the boards clamp titles to 2 lines)
    func twoLines(_ s: String, _ size: CGFloat, _ iw: CGFloat) -> [String] {
        if text(s, 0, 0, size, true, 1, false) <= iw { return [s] }
        let words = s.split(separator: " ").map(String.init)
        var first = ""
        var i = 0
        while i < words.count {
            let cand = first.isEmpty ? words[i] : first + " " + words[i]
            if text(cand, 0, 0, size, true, 1, false) > iw { break }
            first = cand
            i += 1
        }
        if first.isEmpty || i >= words.count { return [fit(s, size, true, iw)] }
        return [first, fit(words[i...].joined(separator: " "), size, true, iw)]
    }

    /// uppercase caption wrapped to at most two lines (boards: «Paused · needs your answer · 1» wraps)
    func capLines(_ s: String, _ iw: CGFloat) -> [String] {
        let u = s.uppercased()
        if caps(u, 0, 0, 11, 0.1, 1, false) <= iw { return [u] }
        let words = u.split(separator: " ").map(String.init)
        var first = ""
        var i = 0
        while i < words.count {
            let cand = first.isEmpty ? words[i] : first + " " + words[i]
            if caps(cand, 0, 0, 11, 0.1, 1, false) > iw { break }
            first = cand
            i += 1
        }
        if first.isEmpty || i >= words.count { return [fit(u, 11, true, iw)] }
        return [first, words[i...].joined(separator: " ")]
    }

    struct HalfTile {
        var cap: String
        var color: NSColor?
        var title: String
        var note = ""
        var chip = ""
        var chipAction: (() -> Void)? = nil
        var chip2 = ""
        var chip2Action: (() -> Void)? = nil
        var fullTitle = false   // wrap the whole title (open questions), no ellipsis
        var tap: (() -> Void)? = nil
    }
    func halfHeight(_ t: HalfTile, _ iw: CGFloat) -> CGFloat {
        var h: CGFloat = 12 + CGFloat(capLines(t.cap, iw).count) * 14 + 6 + (t.fullTitle ? wrapped(t.title, 0, 0, iw, 15, 1, false, bold: true) : CGFloat(twoLines(t.title, 15, iw).count) * 18)
        if !t.note.isEmpty { h += 4 + wrapped(t.note, 0, 0, iw, 11.5, 0.65, false) }
        if !t.chip.isEmpty { h += 8 + 28 }
        return h + 12
    }
    func drawHalf(_ t: HalfTile, _ r: NSRect) {
        bentoSurface(r, t.color)
        let ix = r.minX + 12
        let iw = r.width - 24
        var y = r.minY + 12
        for cl in capLines(t.cap, iw) { caps(cl, ix, y, 11, 0.1, 1, true, c: t.color); y += 14 }
        y += 6
        if t.fullTitle { y += wrapped(t.title, ix, y, iw, 15, 1, true, bold: true) }
        else { for l in twoLines(t.title, 15, iw) { text(l, ix, y, 15, true, 1, true); y += 18 } }
        if !t.note.isEmpty {
            y += 4
            y += wrapped(t.note, ix, y, iw, 11.5, 0.65, true)
        }
        if !t.chip.isEmpty {
            let c1 = chip(t.chip, ix, y + 8, tint: t.color, filled: false, h: 28, true) { t.chipAction?() }
            if !t.chip2.isEmpty { _ = chip(t.chip2, ix + c1 + 8, y + 8, tint: t.color, filled: false, h: 28, true) { t.chip2Action?() } }
        }
        if let tp = t.tap { hits.append(Hit(rect: r, action: tp)) }
    }

    func renderBento(_ w: CGFloat, _ y0: CGFloat, _ c: Card, _ draw: Bool) -> CGFloat {
        let pad: CGFloat = 20
        let gap: CGFloat = 8
        let fullW = w - 2 * pad
        let ix0 = pad + 12
        let iw0 = fullW - 24
        let task = c.task
        var y = y0
        func isDone(_ i: Item) -> Bool { (i.status == "done" && !i.stale && !i.reverify) || (i.status == "skipped" && i.na) }
        func blockOf(_ g: String) -> Int {
            if ["Spike", "Design", "Risk", "Plan"].contains(g) { return 0 }
            if g.hasPrefix("Development") || g == "Design QA" || g == "Legal" { return 1 }
            if g == "Tests" || g == "Quality gate" { return 2 }
            if ["CI", "Deploy test", "Deploy prod"].contains(g) { return 3 }
            return 4
        }
        let blockNames = ["Preparation", "Development", "Verification", "cpd", "Other"]
        let apItems = c.items.filter { $0.approval }
        let pzItems = c.items.filter { $0.paused && !$0.approval }
        let blocked = c.items.filter { $0.status == "blocked" }.count
        let finished = c.total > 0 && c.done == c.total

        // 1. main tile: percent + counts, state pill, 6 px bar, task id + watchdog heartbeat, one-line description
        let mh: CGFloat = 12 + 34 + 10 + 6 + 10 + 17 + 12
        if draw {
            bentoSurface(NSRect(x: pad, y: y, width: fullW, height: mh), nil)
            var badge = "To do"
            var key = "todo"
            if finished { badge = "Finished \u{2713}"; key = "done" }
            else if !apItems.isEmpty { badge = "Approval needed"; key = "approval" }
            else if !pzItems.isEmpty { badge = "Paused"; key = "paused" }
            else if !c.doingList.isEmpty { badge = blocked > 0 ? "In progress \u{00B7} \(blocked) blocked" : "In progress"; key = "doing" }
            else if blocked > 0 { badge = "\(blocked) blocked"; key = "blocked" }
            let barCol: NSColor = (key == "approval" || key == "paused" || key == "doing") ? color(key) : color("done")
            let top = y + 12
            let bigW = text("\(c.pct)", ix0, top - 4, 34, true, 1, true)
            let pw = text("%", ix0 + bigW + 2, top + 14, 15, true, 0.8, true)
            text("\(c.done) / \(c.total)", ix0 + bigW + 2 + pw + 8, top + 17, 12, false, 0.6, true)
            let bw = text(badge, 0, 0, 11.5, true, 1, false) + 20
            let br = NSRect(x: pad + fullW - 12 - bw, y: top + 4, width: bw, height: 22)
            color(key).withAlphaComponent(0.18).setFill()
            NSBezierPath(roundedRect: br, xRadius: 11, yRadius: 11).fill()
            color(key).withAlphaComponent(0.7).setStroke()
            let pb = NSBezierPath(roundedRect: br.insetBy(dx: 0.5, dy: 0.5), xRadius: 11, yRadius: 11)
            pb.lineWidth = 1
            pb.stroke()
            text(badge, br.minX + 10, br.minY + 4, 11.5, true, 1, true, c: tcolor(key))
            flatBar(NSRect(x: ix0, y: top + 44, width: iw0, height: 6), CGFloat(c.pct) / 100, barCol)
            let ty = top + 60
            text(c.task, ix0, ty, 14, true, 1, true)
            let wdOpen = c.items.contains { ($0.status == "todo" && !$0.locked) || $0.status == "doing" }
            if snap.wdTs > 0 && wdOpen {
                let wdAge = max(0, (Date().timeIntervalSince1970 * 1000 - snap.wdTs) / 60000)
                let down = wdAge > 2
                let label = down ? "\u{25CF} watchdog down \(Int(wdAge)) min" : "\u{25CF} watchdog ok \u{00B7} \(Int(wdAge)) min"
                text(label, 0, ty + 1.5, 11.5, true, 1, true, right: pad + fullW - 12, c: tcolor(down ? "blocked" : "done"))
            } else {
                // stopped on purpose: no open work, so the watchdog is idle by design (owner 01.12)
                text(wdOpen ? "\u{25CF} watchdog down \u{00B7} no heartbeat" : "\u{25CF} watchdog stopped \u{00B7} no open work", 0, ty + 1.5, 11.5, true, 1, true, right: pad + fullW - 12, c: tcolor(wdOpen ? "blocked" : "skipped"))
            }
        }
        y += mh + gap

        // 2. in progress (up to 3 rows, "+N more", "Up next") or, with nothing running, the Next step tile
        let runHead = c.runTotal > 1 ? " \u{00B7} \(c.runDone)/\(c.runTotal)" : ""
        if !c.doingList.isEmpty {
            let shown = Array(c.doingList.prefix(3))
            let more = c.doingList.count - shown.count
            let upNext = c.runUp.isEmpty ? (c.doingList.contains { $0.0 == c.nextLabel } ? "" : c.nextLabel) : c.runUp
            let showUpNext = !upNext.isEmpty
            func rowH(_ d: (String, String, String)) -> CGFloat { 18 + (d.1.isEmpty ? 0 : 15) + 16 }
            var h: CGFloat = 12 + 14 + 6
            for (i, d) in shown.enumerated() { h += rowH(d) + (i > 0 ? 9 : 0) }
            if more > 0 { h += 4 + 15 }
            if showUpNext { h += 8 + 15 }
            h += 12
            if draw {
                let kc = kindColor("doing")
                bentoSurface(NSRect(x: pad, y: y, width: fullW, height: h), kc)
                caps("IN PROGRESS" + runHead, ix0, y + 12, 11, 0.1, 1, true, c: kc)
                var ry = y + 12 + 14 + 6
                for (i, d) in shown.enumerated() {
                    if i > 0 { ov(0.10).setFill(); NSBezierPath(rect: NSRect(x: ix0, y: ry + 4, width: iw0, height: 1)).fill(); ry += 9 }
                    let pct = i < c.doingPct.count ? c.doingPct[i] : -1
                    let pw0: CGFloat = pct >= 0 ? text("\(pct)%", 0, 0, 11, false, 1, false) + 8 : 0
                    text(fit(d.0, 13, true, iw0 - pw0), ix0, ry, 13, true, 1, true)
                    if pct >= 0 { text("\(pct)%", 0, ry + 2, 11, false, 0.65, true, right: pad + fullW - 12) }
                    ry += 18
                    if !d.1.isEmpty { text(fit(d.1, 11.5, false, iw0), ix0, ry, 11.5, false, 0.65, true); ry += 15 }
                    if pct >= 0 {
                        flatBar(NSRect(x: ix0, y: ry + 4, width: iw0, height: 4), CGFloat(pct) / 100, kc)
                    } else {
                        text("no progress reported", ix0, ry, 11, false, 0.6, true)
                    }
                    ry += 16
                    let did = d.0
                    hits.append(Hit(rect: NSRect(x: pad, y: ry - 18 - (d.1.isEmpty ? 0 : 15) - 16, width: fullW, height: rowH(d))) { self.selected = (task, did); self.pendingScroll = true; self.setMode(false) })
                }
                if more > 0 { text("+\(more) more in progress", ix0, ry + 4, 11.5, false, 0.65, true); ry += 4 + 15 }
                if showUpNext { text(fit("Up next: " + upNext, 11.5, false, iw0), ix0, ry + 8, 11.5, false, 0.65, true) }
            }
            y += h + gap
        } else if !c.nextLabel.isEmpty {
            let kc = stepStyle(c.nextKind).color
            let head = stepStyle(c.nextKind).label + runHead + (c.nextStage.isEmpty ? "" : " \u{00B7} " + c.nextStage)
            let key = "next:" + c.task + ":0"
            let prompt = c.nextPrompt
            let kind = c.nextKind
            let ht = HalfTile(cap: head, color: kc, title: c.nextLabel, chip: kind == "cpd" ? (copied == key ? sentMark() : "Copy full cpd") : (copied == key ? sentMark() : "Copy prompt"), chipAction: { if kind == "cpd" { self.runCpd() } else { self.sendToClaude(prompt, key) } })
            let h = halfHeight(ht, iw0)
            if draw { drawHalf(ht, NSRect(x: pad, y: y, width: fullW, height: h)) }
            y += h + gap
            // owner 01.12: at the Quality gate a second tile hands over every open gate step in one prompt
            if !c.nextPromptAll.isEmpty {
                let akey = "gates:" + c.task
                let allPrompt = c.nextPromptAll
                let at = HalfTile(cap: (kind == "cpd" ? "cpd \u{00B7} step by step" : c.nextStage + " \u{00B7} all at once"), color: kc, title: c.nextLabelAll, chip: copied == akey ? sentMark() : "Copy prompt (all)", chipAction: { self.sendToClaude(allPrompt, akey) })
                let ah = halfHeight(at, iw0)
                if draw { drawHalf(at, NSRect(x: pad, y: y, width: fullW, height: ah)) }
                y += ah + gap
            }
        }

        // open questions: one full-width tile (the whole question wraps), Answer + Copy question (answer in the chat)
        let openQs = c.questions.filter { $0.status == "open" }
        if let q0 = openQs.first {
            let qkey = "q:" + q0.id
            let qprompt = "[wfp:ask:" + q0.id + "] " + c.task + " " + q0.id + ": " + q0.text + (q0.options.isEmpty ? "" : "\nOptions: " + q0.options.joined(separator: " / ")) + "\nMy answer: "
            let qt = HalfTile(cap: "Open questions \u{00B7} \(openQs.count)", color: kindColor("ask"), title: q0.id + " " + q0.text, note: openQs.count > 1 ? "+\(openQs.count - 1) more waiting" : "", chip: copied == qkey ? sentMark() : "Copy question", chipAction: { self.sendToClaude(qprompt, qkey) }, fullTitle: true)
            let qh = halfHeight(qt, iw0)
            if draw { drawHalf(qt, NSRect(x: pad, y: y, width: fullW, height: qh)) }
            y += qh + gap
        }

        // 3. half tiles: Approval, Paused, Queue, Later; pairs share a row, a lone tile takes the whole row
        var halves: [HalfTile] = []
        if !pzItems.isEmpty {
            let pkey = "pz:" + task
            let pl: String = pzItems.map { "\($0.id) (\($0.text)): \($0.pausedReason.isEmpty ? "needs my answer" : $0.pausedReason)" }.joined(separator: "; ")
            let pprompt: String = "[wfp:paused:\(task)] \(task): paused and waiting for my answer: \(pl). Ask me the question here in the chat as a form with options, wait for my answer, then run wf resume <id> and continue."
            halves.append(HalfTile(cap: "Paused \u{00B7} needs your answer \u{00B7} \(pzItems.count)", color: color("paused"), title: pzItems[0].id + " " + pzItems[0].text, note: pzItems.count == 1 && !pzItems[0].pausedReason.isEmpty ? pzItems[0].pausedReason : "Claude needs your answer to continue.", chip: copied == pkey ? sentMark() : "Copy question prompt", chipAction: { self.sendToClaude(pprompt, pkey) }))
        }
        if let a = apItems.first {
            let aid = "ap:" + a.id
            let ap: String = "[wfp:approve:\(a.id)] \(task): I APPROVE \(a.id) (\(a.text)) exactly as it is described\(a.canvas.isEmpty ? "" : " on its design/canvas link: " + a.canvas)\(a.evidence.isEmpty ? "" : " (proof: " + String(a.evidence.prefix(200)) + ")"). This message is my approval: record it now with wf approve \(a.id) --owner \"approved by owner via the widget prompt: \(a.id)\", then continue the work of this feature without asking again. If I should have changed something, I will say so in a separate message."
            halves.append(HalfTile(cap: "Needs your approval \u{00B7} \(apItems.count)", color: color("approval"), title: a.id + " " + a.text, note: apItems.count > 1 ? "+\(apItems.count - 1) more waiting" : "All work waits until you approve.", chip: copied == aid ? sentMark() : "Copy approval prompt", chipAction: { self.sendToClaude(ap, aid) }))
        }
        halves.append(HalfTile(cap: "Queue" + runHead.replacingOccurrences(of: " \u{00B7} ", with: " \u{00B7} run "), color: nil, title: "+ Add to the queue\u{2026}", note: "Development \u{00B7} Queue", tap: { self.setMode(false); self.openComposer() }))
        let laterN = c.items.filter { $0.stage == "Later" && $0.locked }.count
        if laterN > 0 { halves.append(HalfTile(cap: "Later", color: nil, title: "\(laterN)", note: "locked until everything else is 100% done", tap: { self.setMode(false) })) }
        let tw = (fullW - gap) / 2
        var hi = 0
        while hi < halves.count {
            let pair = Array(halves[hi..<min(hi + 2, halves.count)])
            let widthEach = pair.count == 1 ? fullW : tw
            let h = pair.map { halfHeight($0, widthEach - 24) }.max() ?? 0
            if draw { for (k, t) in pair.enumerated() { drawHalf(t, NSRect(x: pad + CGFloat(k) * (tw + gap), y: y, width: widthEach, height: h)) } }
            y += h + gap
            hi += 2
        }

        // 4. ONE block: progress by block (the four blocks, 2 x 2), no per-category tiles
        var bl: [(Int, Int)] = []
        for b in 0..<5 {
            let bi = c.items.filter { $0.stage != "Later" && blockOf($0.stage.isEmpty ? "Development" : $0.stage) == b }
            if bi.isEmpty { continue }
            bl.append((b, bi.filter { isDone($0) }.count * 100 / bi.count))
        }
        if !bl.isEmpty {
            let rows = (bl.count + 1) / 2
            let bh: CGFloat = 12 + 14 + 10 + CGFloat(rows) * 28 + CGFloat(rows - 1) * 12 + 12
            if draw {
                bentoSurface(NSRect(x: pad, y: y, width: fullW, height: bh), nil)
                caps("PROGRESS BY BLOCK", ix0, y + 12, 11, 0.1, 0.65, true)
                let cw = (iw0 - 16) / 2
                for (k, e) in bl.enumerated() {
                    let cx = ix0 + CGFloat(k % 2) * (cw + 16)
                    let cy = y + 12 + 14 + 10 + CGFloat(k / 2) * 40
                    text(blockNames[e.0], cx, cy + 3, 12.5, true, 1, true)
                    let pcW = text("%", 0, 0, 11, true, 1, false)
                    text("%", cx + cw - pcW, cy + 6, 11, true, 1, true)
                    text("\(e.1)", 0, cy, 17, true, 1, true, right: cx + cw - pcW - 1)
                    flatBar(NSRect(x: cx, y: cy + 24, width: cw, height: 4), CGFloat(e.1) / 100, color("done"))
                    let bb = e.0
                    hits.append(Hit(rect: NSRect(x: cx, y: cy - 2, width: cw, height: 34)) { let bkey = "b\(c.task)\(bb)"; self.lastFullState[bkey] = true; self.shutOverride[bkey] = false; self.setMode(false) })
                }
            }
            y += bh + gap
        }
        return renderPrompts(w, y + 8 - gap, c, draw, plain: true)
    }

    /// Start-up milestones with a live spinner; a failed step turns red with what still works (design: LoadTasks, LoadError).
    func renderLoading(_ w: CGFloat, _ y0: CGFloat, _ draw: Bool) -> CGFloat {
        let pad: CGFloat = 20
        loadLock.lock(); let st = [2, 3, 3, 4][max(0, min(3, loadPreview >= 0 ? loadPreview : loadStep))]; let bad = loadPreview >= 0 ? "" : loadFailed; loadLock.unlock()
        let n = loadSteps.count
        let cardW = w - 2 * pad
        let ix = pad + 16
        let cardH: CGFloat = 14 + 24 + 19 + CGFloat(n) * 38 + (bad.isEmpty ? 6 : 46)
        if draw {
            let r = NSRect(x: pad, y: y0, width: cardW, height: cardH)
            surface(r, 16, 0.12, 0.05)
            if !bad.isEmpty { tcolor("blocked").setStroke(); let o = NSBezierPath(roundedRect: r.insetBy(dx: 0.75, dy: 0.75), xRadius: 16, yRadius: 16); o.lineWidth = 1.5; o.stroke() }
        }
        var y = y0 + 14
        caps(bad.isEmpty ? "Starting up" : "Offline", ix, y, 11, 0.1, 0.8, draw, c: bad.isEmpty ? loadAccent() : tcolor("blocked"))
        text("step \(min(st, n - 1) + 1) of \(n)", 0, y - 1, 11.5, false, 0.55, draw, right: w - pad - 16)
        y += 24
        if draw { flatBar(NSRect(x: ix, y: y, width: cardW - 32, height: 5), CGFloat(min(st, n - 1)) / CGFloat(n - 1), bad.isEmpty ? loadAccent() : tcolor("blocked")) }
        y += 19
        for (i, step) in loadSteps.enumerated() {
            let cy = y + 12
            let r = NSRect(x: ix, y: cy - 9, width: 18, height: 18)
            if draw {
                if i < st {
                    tcolor("done").setFill()
                    NSBezierPath(ovalIn: r).fill()
                    text("\u{2713}", ix + 4.5, cy - 7, 11, true, 1, true, c: NSColor.white)
                } else if i == st && !bad.isEmpty {
                    tcolor("blocked").setFill()
                    NSBezierPath(ovalIn: r).fill()
                    text("!", ix + 7, cy - 7, 11, true, 1, true, c: NSColor.white)
                } else if i == st {
                    let ring = NSBezierPath(ovalIn: r.insetBy(dx: 1.5, dy: 1.5))
                    ring.lineWidth = 2.5
                    loadAccent().withAlphaComponent(0.3).setStroke()
                    ring.stroke()
                    let a = CGFloat(Date().timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: 1)) * 360
                    let arc = NSBezierPath()
                    arc.appendArc(withCenter: NSPoint(x: r.midX, y: r.midY), radius: 7.5, startAngle: a, endAngle: a + 90)
                    arc.lineWidth = 2.5
                    arc.lineCapStyle = .round
                    loadAccent().setStroke()
                    arc.stroke()
                } else {
                    let ring = NSBezierPath(ovalIn: r.insetBy(dx: 1, dy: 1))
                    ring.lineWidth = 2
                    ink().withAlphaComponent(0.3).setStroke()
                    ring.stroke()
                }
            }
            let reached = i <= st
            let failedHere = i == st && !bad.isEmpty
            text(step.0, ix + 30, y + 1, 13, reached, reached ? 1 : 0.5, draw, c: failedHere ? tcolor("blocked") : nil)
            let sub = failedHere ? "git fetch failed: no network" : (i < st || i == st ? step.1 : "")
            if !sub.isEmpty { text(sub, ix + 30, y + 17, 11, false, 0.55, draw) }
            y += 38
        }
        if !bad.isEmpty {
            chip("Retry now", ix, y + 4, tint: tcolor("blocked"), filled: true, h: 32, draw) { controller.refresh() }
            text("trying again on its own", ix + 110, y + 13, 11, false, 0.55, draw)
        }
        y = y0 + cardH + 12
        // what still works / while it loads (boards LoadError, LoadTasks)
        let note = bad.isEmpty ? "Everything already cached is shown as soon as it exists; the list above fills in, nothing blocks." : "Reading the last snapshot, adding to the queue and answering questions: they are sent when the connection is back."
        let nh = wrapped(note, 0, 0, cardW - 32, 11.5, 0.6, false)
        if draw { surface(NSRect(x: pad, y: y, width: cardW, height: 14 + 14 + nh + 14), 16, 0.12, 0.05) }
        caps(bad.isEmpty ? "While it loads" : "What still works", ix, y + 14, 10.5, 0.1, 0.8, draw)
        _ = wrapped(note, ix, y + 14 + 18, cardW - 32, 11.5, 0.6, draw)
        y += 14 + 14 + nh + 14 + 12
        if draw {
            let fr = NSRect(x: pad, y: y, width: cardW, height: 40)
            ov(0.07).setFill(); NSBezierPath(roundedRect: fr, xRadius: 12, yRadius: 12).fill()
            ov(0.14).setStroke(); let fo = NSBezierPath(roundedRect: fr.insetBy(dx: 0.5, dy: 0.5), xRadius: 12, yRadius: 12); fo.lineWidth = 1; fo.stroke()
        }
        text("Add to the queue\u{2026} (works offline)", ix, y + 12, 13, false, 0.5, draw)
        return y + 40 + 8
    }

    /// Everything loaded, no active task: say so and say how to start one (design: LoadIdle).
    func renderIdle(_ w: CGFloat, _ y0: CGFloat, _ draw: Bool) -> CGFloat {
        let pad: CGFloat = 20
        var y = y0
        caps("Ready \u{00B7} no active task", pad, y, 11, 0.1, 0.9, draw, c: tcolor("done"))
        y += 24
        text("Start one from the chat", pad, y, 14, true, 1, draw)
        y += 22
        text("Say what you want in the chat and the task appears here.", pad, y, 11.5, false, 0.6, draw)
        return y + 28
    }

    // ---------- Tasks ----------
    func renderTasks(_ w: CGFloat, _ y0: CGFloat, _ draw: Bool) -> CGFloat {
        let pad: CGFloat = 20
        let sq: CGFloat = 12
        let gap: CGFloat = 4
        var y = y0
        guard let c = cur else {
            loadLock.lock(); let first = loadFirstDone; let bad = loadFailed; loadLock.unlock()
            if !first || !bad.isEmpty { return renderLoading(w, y, draw) }
            return renderIdle(w, y, draw)
        }
        if snap.cards.count >= 1 {
            var cx = pad
            for (i, cd) in snap.cards.enumerated() {
                let cw = chipWidth(cd.task, "\(cd.pct)%", 12)
                if cx + cw > w - pad + 0.5 && cx > pad { cx = pad; y += 36 }
                let idx = i
                chip(cd.task, cx, y, on: i == min(cardIdx, snap.cards.count - 1), count: "\(cd.pct)%", draw) { self.cardIdx = idx; self.selected = nil; self.onChange() }
                cx += cw + 8
            }
            y += 28 + 16
        }

        y = renderModeRow(w, y, c, draw)
        if bentoMode { return renderBento(w, y, c, draw) }

        // Main card: big percent, count, status badge, progress bar, task, branch and the short description.
        let ix = pad + 20
        let iw = w - 2 * pad - 40
        let blocked = c.items.filter { $0.status == "blocked" }.count
        let finished = c.total > 0 && c.done == c.total
        let subLine = [c.branch, c.title].filter { !$0.isEmpty }.joined(separator: " \u{00B7} ")
        let subH: CGFloat = subLine.isEmpty ? 0 : wrapped(subLine, 0, 0, iw, 12, 0.55, false, lh: 1.15)
        let blurbH: CGFloat = c.blurb.isEmpty ? 0 : wrapped(c.blurb, 0, 0, iw, 12.5, 0.92, false, lh: 1.22)
        var tbH: CGFloat = 17
        if subH > 0 { tbH += 2 + subH }
        if blurbH > 0 { tbH += 2 + blurbH }
        var cardH: CGFloat = 20 + 48 + 12
        cardH += 8 + 12
        cardH += tbH + 20
        if draw {
            surface(NSRect(x: pad, y: y, width: w - 2 * pad, height: cardH), 18, 0.10, 0.04)
            let top = y + 20
            let bigW = text("\(c.pct)", ix, top - 5, 48, true, 1, true)
            let baseline = top + 41
            let pw = text("%", ix + bigW + 1, baseline - 23, 24, false, 0.7, true)
            text("\(c.done) / \(c.total)", ix + bigW + 1 + pw + 10, baseline - 12.5, 13, false, 0.6, true)
            var badge = ""
            var badgeKey = "skipped"
            if finished { badge = "Finished \u{2713}"; badgeKey = "done" }
            else if !c.doingList.isEmpty && (blocked > 0 || c.eta.isEmpty) { badge = blocked > 0 ? "In progress \u{00B7} \(blocked) blocked" : "In progress"; badgeKey = "doing" }
            else if blocked > 0 { badge = "\(blocked) blocked"; badgeKey = "blocked" }
            else if !c.eta.isEmpty { badge = c.eta; badgeKey = "doing" }
            if !badge.isEmpty {
                let bw = text(badge, 0, 0, 12, true, 1, false) + 20
                let br = NSRect(x: w - pad - 20 - bw, y: top + 48 - 25, width: bw, height: 25)
                color(badgeKey).withAlphaComponent(0.16).setFill()
                NSBezierPath(roundedRect: br, xRadius: 10, yRadius: 10).fill()
                text(badge, br.minX + 10, br.minY + 5, 12, true, 1, true, c: tcolor(badgeKey))
            }
            bar(NSRect(x: ix, y: top + 60, width: iw, height: 8), CGFloat(c.pct) / 100, NSColor(srgbRed: 0.184, green: 0.663, blue: 0.408, alpha: 1), NSColor(srgbRed: 0.345, green: 0.839, blue: 0.553, alpha: 1), glow: true)
            var ty = top + 80
            text(c.task, ix, ty, 14, true, 1, true)
            // watchdog status always on top of the main card: heartbeat age, or down after 2 min of silence (open work only)
            let wdOpen = c.items.contains { ($0.status == "todo" && !$0.locked) || $0.status == "doing" }
            if snap.wdTs > 0 && wdOpen {
                let wdAge = max(0, (Date().timeIntervalSince1970 * 1000 - snap.wdTs) / 60000)
                let down = wdAge > 2
                let label = down ? "\u{25CF} watchdog down \(Int(wdAge)) min" : "\u{25CF} watchdog ok \u{00B7} \(Int(wdAge)) min"
                text(label, 0, ty + 1.5, 11.5, true, 1, true, right: w - pad - 20, c: tcolor(down ? "blocked" : "done"))
            } else {
                // stopped on purpose: no open work, so the watchdog is idle by design (owner 01.12)
                text(wdOpen ? "\u{25CF} watchdog down \u{00B7} no heartbeat" : "\u{25CF} watchdog stopped \u{00B7} no open work", 0, ty + 1.5, 11.5, true, 1, true, right: w - pad - 20, c: tcolor(wdOpen ? "blocked" : "skipped"))
            }
            ty += 17
            if subH > 0 { ty += 2; _ = wrapped(subLine, ix, ty, iw, 12, 0.55, true, lh: 1.15); ty += subH }
            if blurbH > 0 { ty += 2; _ = wrapped(c.blurb, ix, ty, iw, 12.5, 0.92, true, lh: 1.22) }
        }
        y += cardH + 16

        // Next step card: purple (night) or amber (day) with the one filled button.
        // one card per step in progress (each with its live note); with none in progress, the next step
        let cardsToDraw: [(String, String, String, String, String)] = c.doingList.isEmpty
            ? (c.nextLabel.isEmpty ? [] : [(c.nextKind, c.nextLabel, c.nextNote, c.nextPrompt, c.nextStage)])
            : c.doingList.map { ("doing", $0.0, $0.1, "", $0.2) }
        // several steps in progress at once: ONE card, one row per parallel step (owner 00:20)
        if c.doingList.count > 1 {
            let kc = kindColor("doing")
            let ix: CGFloat = pad + 16
            let tw = w - 2 * pad - 32
            var rows: [(String, String, Int)] = []
            for (i, d) in c.doingList.enumerated() { rows.append((fit(d.0, 13, true, tw - 22), d.1.isEmpty ? "" : fit(d.1, 11.5, false, tw - 22), i < c.doingPct.count ? c.doingPct[i] : -1)) }
            func rowH(_ note: String) -> CGFloat { return 18 + (note.isEmpty ? 0 : 16) + 14 + 12 }
            var nh: CGFloat = 14 + 28 + 12
            for r in rows { nh += rowH(r.1) }
            nh += 2
            if draw {
                let r = NSRect(x: pad, y: y, width: w - 2 * pad, height: nh)
                kc.withAlphaComponent(darkTheme ? 0.14 : 0.10).setFill()
                NSBezierPath(roundedRect: r, xRadius: 16, yRadius: 16).fill()
                kc.withAlphaComponent(0.45).setStroke()
                let ip = NSBezierPath(roundedRect: r.insetBy(dx: 0.5, dy: 0.5), xRadius: 16, yRadius: 16)
                ip.lineWidth = 1
                ip.stroke()
                let tile = NSRect(x: ix, y: y + 14, width: 28, height: 28)
                kc.withAlphaComponent(0.20).setFill()
                NSBezierPath(roundedRect: tile, xRadius: 8, yRadius: 8).fill()
                kc.setStroke()
                let g = NSBezierPath()
                g.lineWidth = 1.6; g.lineCapStyle = .round; g.lineJoinStyle = .round
                g.move(to: NSPoint(x: tile.midX - 3.5, y: tile.midY - 5)); g.line(to: NSPoint(x: tile.midX + 5, y: tile.midY)); g.line(to: NSPoint(x: tile.midX - 3.5, y: tile.midY + 5)); g.close()
                g.stroke()
                let head = "IN PROGRESS" + (c.runTotal > 1 ? " \u{00B7} \(c.runDone)/\(c.runTotal)" : "")
                caps(head, ix + 38, y + 14 + 2, 10.5, 0.1, 1, true, c: kc)
                caps("\(c.doingList.count) IN PARALLEL", ix + 38, y + 14 + 16, 10.5, 0.1, 0.8, true, c: kc)
                var ry = y + 14 + 28 + 12
                for (i, rw) in rows.enumerated() {
                    if i > 0 { ov(0.10).setFill(); NSBezierPath(rect: NSRect(x: ix, y: ry - 7, width: tw, height: 1)).fill() }
                    kc.setFill()
                    NSBezierPath(ovalIn: NSRect(x: ix, y: ry + 5, width: 7, height: 7)).fill()
                    _ = text(rw.0, ix + 14, ry, 13, true, 1, true)
                    var by = ry + 18
                    if !rw.1.isEmpty { _ = text(rw.1, ix + 14, by, 11.5, false, 0.65, true); by += 16 }
                    let bw = tw - 14 - 64
                    let track = NSRect(x: ix + 14, y: by + 5, width: bw, height: 4)
                    NSColor.white.withAlphaComponent(darkTheme ? 0.14 : 0.10).setFill()
                    NSBezierPath(roundedRect: track, xRadius: 2, yRadius: 2).fill()
                    if rw.2 > 0 { kc.setFill(); NSBezierPath(roundedRect: NSRect(x: track.minX, y: track.minY, width: max(4, bw * CGFloat(rw.2) / 100), height: 4), xRadius: 2, yRadius: 2).fill() }
                    text(rw.2 >= 0 ? "\(rw.2)%" : "no progress", 0, by + 1, 10.5, false, 0.5, true, right: w - pad - 16)
                    ry += rowH(rw.1)
                }
            }
            y += nh + 16
        }
        let singleCards: [(String, String, String, String, String)] = c.doingList.count > 1 ? [] : cardsToDraw
        for (cidx, nc) in singleCards.enumerated() {
            let nkey = "next:" + c.task + ":\(cidx)"
            var nlabel = "Copy prompt"
            if nc.0 == "cpd" { nlabel = copied == nkey ? sentMark() : "Copy cpd" } else if copied == nkey { nlabel = sentMark() }
            let nkind = nc.0
            let nprompt = nc.3
            // something is already in progress: no button, the card only says what is being done
            let showBtn = nc.0 != "doing"
            let ss = stepStyle(nc.0)
            let kc = ss.color
            // CardKinds layout: header row (28 px tile + caps), title, one-line note, then the thin progress bar (in progress) or the Start it chip (next step)
            let ix: CGFloat = pad + 16
            let tw = w - 2 * pad - 32
            let titleLine: String = fit(nc.1, 14, true, tw)
            let th = wrapped(titleLine, 0, 0, tw, 14, 1, false, bold: true)
            // the live note is one line (CardKinds), the rest is cut with an ellipsis
            let noteLine: String = nc.2.isEmpty ? "" : fit(nc.2, 12, false, tw)
            let tn: CGFloat = noteLine.isEmpty ? 0 : wrapped(noteLine, 0, 0, tw, 12, 0.7, false)
            // what comes after this step in the owner's run (owner 29.11)
            // owner 01.12 (R.224): "Up next" sits under the progress bar, level with the percent, at most half the card width, full text in a tooltip
            let upW = tw / 2
            let upLine: String = (nc.0 == "doing" && cidx == 0 && !c.runUp.isEmpty) ? fit("Up next: " + c.runUp, 11, false, upW) : ""
            let tu: CGFloat = 0   // no extra height: the line shares the percent row
            let tail: CGFloat = nc.0 == "doing" ? 30 : (showBtn ? 44 : 0)
            let nh: CGFloat = 14 + 28 + 10 + th + (tn > 0 ? 4 + tn : 0) + (tu > 0 ? 4 + tu : 0) + tail + 14
            if draw {
                let r = NSRect(x: pad, y: y, width: w - 2 * pad, height: nh)
                kc.withAlphaComponent(darkTheme ? 0.14 : 0.10).setFill()
                NSBezierPath(roundedRect: r, xRadius: 16, yRadius: 16).fill()
                kc.withAlphaComponent(0.45).setStroke()
                let ip = NSBezierPath(roundedRect: r.insetBy(dx: 0.5, dy: 0.5), xRadius: 16, yRadius: 16)
                ip.lineWidth = 1
                ip.stroke()
                let tile = NSRect(x: ix, y: y + 14, width: 28, height: 28)
                // the very same glyph the mini pill draws for this state (R.237)
                drawMiniGlyph(ss.key, tile, kc)
                // owner 29.11: a long header wraps to a second line (head + count, then the category) instead of running off the card
                let headA = ss.head + (c.runTotal > 1 ? " \u{00B7} \(c.runDone)/\(c.runTotal)" : "")
                let catA = nc.4
                let capsW = tw - 38
                let oneLine = headA + (catA.isEmpty ? "" : " \u{00B7} " + catA)
                if catA.isEmpty || caps(oneLine, 0, 0, 10.5, 0.1, 1, false) <= capsW {
                    if draw { caps(oneLine, ix + 38, y + 14 + 8, 10.5, 0.1, 1, true, c: kc) }
                } else {
                    var cut = catA
                    while cut.count > 1 && caps(cut + "\u{2026}", 0, 0, 10.5, 0.1, 1, false) > capsW { cut.removeLast() }
                    if cut != catA { cut += "\u{2026}" }
                    if draw {
                        caps(headA, ix + 38, y + 14 + 2, 10.5, 0.1, 1, true, c: kc)
                        caps(cut, ix + 38, y + 14 + 16, 10.5, 0.1, 0.8, true, c: kc)
                    }
                }
                var ty = y + 14 + 28 + 10
                if titleLine != nc.1 { cutTips.append((NSRect(x: ix, y: ty, width: tw, height: th), nc.1)) }
                _ = wrapped(titleLine, ix, ty, tw, 14, 1, true, bold: true)
                ty += th
                if tn > 0 { ty += 4; if noteLine != nc.2 { cutTips.append((NSRect(x: ix, y: ty, width: tw, height: tn), nc.2)) }; _ = wrapped(noteLine, ix, ty, tw, 12, 0.7, true); ty += tn }
                if nc.0 == "doing" {
                    let track = NSRect(x: ix, y: ty + 8, width: tw, height: 4)
                    NSColor.white.withAlphaComponent(darkTheme ? 0.14 : 0.10).setFill()
                    NSBezierPath(roundedRect: track, xRadius: 2, yRadius: 2).fill()
                    // the bar is the step's own progress, reported by the chat (wf note <id> "..." --pct N); nothing reported = empty track, never a guess
                    let own: Int = cidx < c.doingPct.count ? c.doingPct[cidx] : -1
                    if own > 0 {
                        kc.setFill()
                        NSBezierPath(roundedRect: NSRect(x: track.minX, y: track.minY, width: max(4, track.width * CGFloat(own) / 100), height: 4), xRadius: 2, yRadius: 2).fill()
                    }
                    text(own >= 0 ? "\(own)%" : "no progress reported", 0, track.maxY + 4, 10.5, false, 0.5, true, right: w - pad - 16)
                    if !upLine.isEmpty {
                        if upLine != "Up next: " + c.runUp { cutTips.append((NSRect(x: ix, y: track.maxY + 2, width: upW, height: 16), "Up next: " + c.runUp)) }
                        _ = wrapped(upLine, ix, track.maxY + 4, upW, 11, 0.55, true)
                    }
                } else if showBtn {
                    chip(nc.0 == "cpd" ? nlabel : (copied == nkey ? sentMark() : "Copy prompt"), ix, ty + 10, tint: kc, filled: true, h: 32, true) {
                        if nkind == "cpd" { self.runCpd() } else { self.sendToClaude(nprompt, nkey) }
                    }
                }
            }
            y += nh + 16
            // owner 01.12 (R.221): the Full view hands over every open step of the stage in one prompt too (the Bento view already did)
            if cidx == 0 && nc.0 != "doing" && !c.nextPromptAll.isEmpty {
                let akey = "gates:" + c.task
                let allPrompt = c.nextPromptAll
                let aw = w - 2 * pad - 32
                let aTitle: String = fit(c.nextLabelAll, 14, true, aw)
                let ath = wrapped(aTitle, 0, 0, aw, 14, 1, false, bold: true)
                let anh: CGFloat = 14 + 28 + 10 + ath + 44 + 14
                if draw {
                    let ar = NSRect(x: pad, y: y, width: w - 2 * pad, height: anh)
                    kc.withAlphaComponent(darkTheme ? 0.14 : 0.10).setFill()
                    NSBezierPath(roundedRect: ar, xRadius: 16, yRadius: 16).fill()
                    kc.withAlphaComponent(0.45).setStroke()
                    let aip = NSBezierPath(roundedRect: ar.insetBy(dx: 0.5, dy: 0.5), xRadius: 16, yRadius: 16)
                    aip.lineWidth = 1
                    aip.stroke()
                    caps((nc.0 == "cpd" ? "CPD \u{00B7} STEP BY STEP" : (c.nextStage + " \u{00B7} ALL AT ONCE").uppercased()), ix, y + 14 + 8, 10.5, 0.1, 1, true, c: kc)
                    _ = wrapped(aTitle, ix, y + 14 + 28 + 10, aw, 14, 1, true, bold: true)
                    chip(copied == akey ? sentMark() : "Copy prompt (all)", ix, y + 14 + 28 + 10 + ath + 10, tint: kc, filled: true, h: 32, true) { self.sendToClaude(allPrompt, akey) }
                }
                y += anh + 16
            }
        }

        // Re-verifying card (owner 29.11): like In progress, with its own colour; lists the steps being proven again
        let rvItems = c.items.filter { $0.reverify }
        if !rvItems.isEmpty {
            let rk = rvColor()
            let rtw = w - 2 * pad - 32
            let rtitle: String = fit(rvItems.map { $0.id }.joined(separator: " \u{00B7} "), 14, true, rtw)
            let rth = wrapped(rtitle, 0, 0, rtw, 14, 1, false, bold: true)
            let rnote: String = fit("\(rvItems.count) step\(rvItems.count == 1 ? "" : "s") proven again: development, live QA, Design QA", 12, false, rtw)
            let rtn = wrapped(rnote, 0, 0, rtw, 12, 0.7, false)
            let rnh: CGFloat = 14 + 28 + 10 + rth + 4 + rtn + 14 + 14 + 14
            if draw {
                let r = NSRect(x: pad, y: y, width: w - 2 * pad, height: rnh)
                rk.withAlphaComponent(darkTheme ? 0.14 : 0.10).setFill()
                NSBezierPath(roundedRect: r, xRadius: 16, yRadius: 16).fill()
                rk.withAlphaComponent(0.45).setStroke()
                let rp = NSBezierPath(roundedRect: r.insetBy(dx: 0.5, dy: 0.5), xRadius: 16, yRadius: 16)
                rp.lineWidth = 1
                rp.stroke()
                let rix = pad + 16
                let tile = NSRect(x: rix, y: y + 14, width: 28, height: 28)
                rk.withAlphaComponent(0.20).setFill()
                NSBezierPath(roundedRect: tile, xRadius: 8, yRadius: 8).fill()
                spot(tile, 2)
                let kv = CGFloat(0.5 + 0.5 * sin(Date().timeIntervalSinceReferenceDate * 2 * Double.pi / 2.4))
                let ang = CGFloat(Date().timeIntervalSinceReferenceDate * 2.2).truncatingRemainder(dividingBy: 2 * .pi) * 180 / .pi
                let arc = NSBezierPath()
                arc.appendArc(withCenter: NSPoint(x: tile.midX, y: tile.midY), radius: 6.5, startAngle: ang, endAngle: ang + 270)
                arc.lineWidth = 1.8; arc.lineCapStyle = .round
                rk.withAlphaComponent(0.7 + 0.3 * kv).setStroke()
                arc.stroke()
                caps("RE-VERIFYING", rix + 38, y + 14 + 8, 10.5, 0.1, 1, true, c: rk)
                var ty = y + 14 + 28 + 10
                if rtitle != rvItems.map({ $0.id }).joined(separator: " \u{00B7} ") { cutTips.append((NSRect(x: rix, y: ty, width: rtw, height: rth), rvItems.map { $0.id }.joined(separator: " \u{00B7} "))) }
                _ = wrapped(rtitle, rix, ty, rtw, 14, 1, true, bold: true)
                ty += rth + 4
                _ = wrapped(rnote, rix, ty, rtw, 12, 0.7, true)
                ty += rtn + 10
                var bx = rix
                for it in rvItems.prefix(24) {
                    rk.withAlphaComponent(0.55 + 0.45 * kv).setFill()
                    NSBezierPath(roundedRect: NSRect(x: bx, y: ty, width: 10, height: 10), xRadius: 3, yRadius: 3).fill()
                    _ = it
                    bx += 14
                }
                spot(NSRect(x: rix, y: ty, width: max(10, bx - rix), height: 10), 2)
            }
            y += rnh + 16
        }

        // Paused card (owner 30.11, R.182): items waiting for the owner's ANSWER; one button copies the question prompt; static (no animation)
        let pzItems = c.items.filter { $0.paused && !$0.approval }
        if !pzItems.isEmpty {
            let pk = color("paused")
            let ptw = w - 2 * pad - 32
            let pids: String = pzItems.map { $0.id }.joined(separator: " \u{00B7} ")
            let ptitle: String = fit(pids + " " + (pzItems.count == 1 ? pzItems[0].text : ""), 14, true, ptw)
            let pth = wrapped(ptitle, 0, 0, ptw, 14, 1, false, bold: true)
            let pnote: String = fit(pzItems.count == 1 && !pzItems[0].pausedReason.isEmpty ? pzItems[0].pausedReason : "Claude needs your answer. Copy the prompt, paste it in the chat, Claude asks the question there as a form with options.", 12, false, ptw)
            let ptn = wrapped(pnote, 0, 0, ptw, 12, 0.7, false)
            let pnh: CGFloat = 14 + 28 + 10 + pth + 4 + ptn + 12 + 32 + 14
            if draw {
                let r = NSRect(x: pad, y: y, width: w - 2 * pad, height: pnh)
                pk.withAlphaComponent(darkTheme ? 0.14 : 0.12).setFill()
                NSBezierPath(roundedRect: r, xRadius: 16, yRadius: 16).fill()
                pk.withAlphaComponent(0.55).setStroke()
                let rp = NSBezierPath(roundedRect: r.insetBy(dx: 0.5, dy: 0.5), xRadius: 16, yRadius: 16)
                rp.lineWidth = 1
                rp.stroke()
                let pix = pad + 16
                let tile = NSRect(x: pix, y: y + 14, width: 28, height: 28)
                pk.withAlphaComponent(0.25).setFill()
                NSBezierPath(roundedRect: tile, xRadius: 8, yRadius: 8).fill()
                pk.setFill()
                NSBezierPath(roundedRect: NSRect(x: tile.midX - 5.5, y: tile.minY + 7, width: 4, height: 14), xRadius: 1.5, yRadius: 1.5).fill()
                NSBezierPath(roundedRect: NSRect(x: tile.midX + 1.5, y: tile.minY + 7, width: 4, height: 14), xRadius: 1.5, yRadius: 1.5).fill()
                caps("PAUSED \u{00B7} NEEDS YOUR ANSWER \u{00B7} \(pzItems.count)", pix + 38, y + 14 + 8, 10.5, 0.1, 1, true, c: pk)
                var ty = y + 14 + 28 + 10
                _ = wrapped(ptitle, pix, ty, ptw, 14, 1, true, bold: true)
                ty += pth + 4
                _ = wrapped(pnote, pix, ty, ptw, 12, 0.7, true)
                ty += ptn + 12
                let pkey = "pz:" + c.task
                let pl: String = pzItems.map { "\($0.id) (\($0.text)): \($0.pausedReason.isEmpty ? "needs my answer" : $0.pausedReason)" }.joined(separator: "; ")
                let pprompt: String = "[wfp:paused:\(c.task)] \(c.task): paused and waiting for my answer: \(pl). Ask me the question here in the chat as a form with options, wait for my answer, then run wf resume <id> and continue."
                _ = chip(copied == pkey ? sentMark() : "Copy question prompt", pix, ty, tint: pk, filled: false, h: 32, true) { self.sendToClaude(pprompt, pkey) }
            }
            y += pnh + 16
        }

        // Needs-approval card (owner 00:02, R.167): every square waiting for the owner, in the approval colours; static (no animation, no repaint cost)
        let apItems = c.items.filter { $0.approval }
        if !apItems.isEmpty {
            let ak = color("approval")
            let atw = w - 2 * pad - 32
            let ids: String = apItems.map { $0.id }.joined(separator: " \u{00B7} ")
            let atitle: String = fit(ids, 14, true, atw)
            let ath = wrapped(atitle, 0, 0, atw, 14, 1, false, bold: true)
            let anote: String = fit("\(apItems.count) square\(apItems.count == 1 ? "" : "s") wait for your approval; their feature is on hold until you answer", 12, false, atw)
            let atn = wrapped(anote, 0, 0, atw, 12, 0.7, false)
            let anh: CGFloat = 14 + 28 + 10 + ath + 4 + atn + 10 + 10 + 14
            if draw {
                let r = NSRect(x: pad, y: y, width: w - 2 * pad, height: anh)
                ak.withAlphaComponent(darkTheme ? 0.14 : 0.10).setFill()
                NSBezierPath(roundedRect: r, xRadius: 16, yRadius: 16).fill()
                ak.withAlphaComponent(0.5).setStroke()
                let rp = NSBezierPath(roundedRect: r.insetBy(dx: 0.5, dy: 0.5), xRadius: 16, yRadius: 16)
                rp.lineWidth = 1
                rp.stroke()
                let aix = pad + 16
                let tile = NSRect(x: aix, y: y + 14, width: 28, height: 28)
                ak.withAlphaComponent(0.22).setFill()
                NSBezierPath(roundedRect: tile, xRadius: 8, yRadius: 8).fill()
                ak.setFill()
                NSBezierPath(roundedRect: NSRect(x: tile.midX - 1.6, y: tile.minY + 7, width: 3.2, height: 9), xRadius: 1.6, yRadius: 1.6).fill()
                NSBezierPath(ovalIn: NSRect(x: tile.midX - 2, y: tile.maxY - 9.5, width: 4, height: 4)).fill()
                caps("NEEDS YOUR APPROVAL \u{00B7} \(apItems.count)", aix + 38, y + 14 + 8, 10.5, 0.1, 1, true, c: ak)
                var ty = y + 14 + 28 + 10
                if atitle != ids { cutTips.append((NSRect(x: aix, y: ty, width: atw, height: ath), ids)) }
                _ = wrapped(atitle, aix, ty, atw, 14, 1, true, bold: true)
                ty += ath + 4
                _ = wrapped(anote, aix, ty, atw, 12, 0.7, true)
                ty += atn + 10
                var bx = aix
                // same squares as in the sections: hover shows the usual tooltip, a click opens the usual detail (owner 00:06)
                for it in apItems.prefix(24) {
                    let sr = NSRect(x: bx, y: ty, width: 10, height: 10)
                    ak.setFill()
                    NSBezierPath(roundedRect: sr, xRadius: 3, yRadius: 3).fill()
                    if let s = selected, s.0 == c.task, s.1 == it.id {
                        NSColor.white.setStroke()
                        if !darkTheme { ink().setStroke() }
                        let sp = NSBezierPath(roundedRect: sr.insetBy(dx: -2, dy: -2), xRadius: 5, yRadius: 5)
                        sp.lineWidth = 2
                        sp.stroke()
                    }
                    let hr = sr.insetBy(dx: -2, dy: -2)
                    squares.append((hr, it))
                    hits.append(Hit(rect: hr) {
                        if let cur = self.selected, cur.0 == c.task, cur.1 == it.id { self.selected = nil } else { self.selected = (c.task, it.id); self.pendingScroll = true }
                        self.onChange()
                    })
                    bx += 14
                }
            }
            y += anh + 16
        }

        y += questionsBlock(c, w, y, draw)

        // Queue: the owner's own to-do list for this task, reachable only from here and from the footer button.
        let qn = queueCount(c)
        caps("QUEUE" + (c.runTotal > 1 ? " \u{00B7} run \(c.runDone)/\(c.runTotal)" : ""), pad, y, 11, 0.08, 1, draw, c: nextCap())
        y += 20
        if draw {
            let qr = NSRect(x: pad, y: y, width: w - 2 * pad, height: 44)
            surface(qr, 14, 0.10, 0.04)
            text("+", pad + 15, y + 11, 17, true, 1, true, c: nextCap())
            let atw = text("Add to the queue\u{2026}", pad + 42, y + 15, 12.5, false, 0.55, true)
            if qn > 0 { text("\u{00B7} \(qn) waiting", pad + 42 + atw + 10, y + 15, 12.5, true, 0.9, true, c: nextCap()) }
            hits.append(Hit(rect: qr) { self.openComposer() })
            if !queuedItems(c).isEmpty {
                let rkey = "runq:" + c.task
                let rlabel = copied == rkey ? sentMark() : "Copy queue prompt"
                let rtask = c.task
                let rprompt = "[wfp:runq:queue] " + rtask + ": run the queue now. Run node scripts/wf.mjs runq (it starts the item that is first in the flow, not first in line), do it, prove it with wf done <id> --evidence \"<command|file|link>\", then run wf runq again until the queue is empty. Do not stop or ask for confirmation."
                chip(rlabel, 0, y + 6, filled: true, h: 32, right: w - pad - 8, true) { self.sendToClaude(rprompt, rkey) }
            } else {
                text(queueDefaultStage, 0, y + 16, 11, true, 0.4, true, right: w - pad - 14)
            }
        }
        y += 44 + 16

        // Sections: name and count, then the squares (whole columns, edge to edge).
        let order = ["Spike", "Design", "Risk", "Plan", "Development", "Design QA", "Development QA", "Tests", "Quality gate", "CI", "Deploy test", "Deploy prod", "Legal"]
        let always: Set<String> = ["Spike", "Design", "Risk", "Plan", "Design QA", "Development QA", "Tests", "Quality gate", "CI", "Deploy test", "Deploy prod"]
        var groups = order.filter { g in always.contains(g) || c.items.contains { ($0.stage.isEmpty ? "Development" : $0.stage) == g } }
        var feats: [String] = []
        for it in c.items { let g = it.stage.isEmpty ? "Development" : it.stage; if g.hasPrefix("Development") && !feats.contains(g) && g != "Development" && g != "Development QA" { feats.append(g) } }
        // a bare "Development" group exists only while it holds items (owner 29.11: features always carry their own name)
        if let at = groups.firstIndex(of: "Development") { groups.insert(contentsOf: feats, at: at + 1) } else if let at = groups.firstIndex(of: "Design QA") { groups.insert(contentsOf: feats, at: at) }
        for it in c.items { let g = it.stage.isEmpty ? "Development" : it.stage; if !groups.contains(g) { groups.append(g) } }
        // Later (buds) rides at the very top, tied to no category, and is gone once its last item moved to its own category
        groups.removeAll { $0 == "Later" }
        if c.items.contains(where: { $0.stage == "Later" }) { groups.insert("Later", at: 0) }
        // Opened item (tap a square): shown right under the category that holds the square (owner 29.11)
        var detailsShown = false
        func openDetails() {
            if let s = selected, let sc = snap.cards.first(where: { $0.task == s.0 }), let it = sc.items.first(where: { $0.id == s.1 }) {
                detailsShown = true
                let dpx: CGFloat = pad + 38 // owner 30.11 (L.23): details start at the block indent, not left of it over the rail
                let tw = w - pad - dpx - 36
                let h1 = wrapped(it.text, 0, 0, tw, 13, 1, false, bold: true)
                let h2 = wrapped(explain(it), 0, 0, tw, 12, 0.62, false, lh: 1.22)
                let capH: CGFloat = 16
                let canFinish = it.status != "done"
                var ch: CGFloat = 16 + 24 + 8
                ch += capH + h1 + 8 + capH + h2
                let hasLink: Bool = self.firstURL(it.canvas) != nil
                // outdated or blocked steps get a Re-run button of their own (owner 29.11): a local proof goes through recheck, CI and deploy through cpd
                let canRerun = (it.stale || it.status == "blocked") && !it.rerun.isEmpty
                let canReverify = it.status == "done" && !it.stale && (it.stage.hasPrefix("Development") || it.stage == "Design QA")
                // action buttons of the opened item: one flow, several per row when they fit (owner 00:15); a dry run (doDraw false) gives the row count for the panel height
                func detailButtons(_ doDraw: Bool, _ py: CGFloat) -> Int {
                    let x0 = dpx + 18
                    var fx = x0, fy = py + 8
                    var used = false
                    @discardableResult func put(_ label: String, _ filled: Bool, _ tint: NSColor?, _ act: (() -> Void)? = nil) -> CGFloat {
                        let cw = chipWidth(label, "", 12)
                        if fx + cw > w - pad - 18 && fx > x0 { fx = x0; fy += 40 }
                        chip(label, fx, fy, tint: tint, filled: filled, h: 32, doDraw, act)
                        fx += cw + 8
                        used = true
                        return cw
                    }
                    if it.from == "owner" && it.status == "todo" {
                        let qid = it.id
                        let qtask = sc.task
                        _ = put("Edit text", false, nil) { self.openComposer(it) }
                        _ = put("Move to \u{2304}", false, nil) {
                            let menu = NSMenu()
                            for st in self.composerStages() where st != self.newFeatureChip {
                                let mi = NSMenuItem(title: st, action: #selector(WidgetView.moveMenuPicked(_:)), keyEquivalent: "")
                                mi.target = self
                                mi.representedObject = [qtask, qid, st]
                                menu.addItem(mi)
                            }
                            menu.popUp(positioning: nil, at: NSEvent.mouseLocation, in: nil)
                        }
                        _ = put("Move up", false, nil) { self.queueSend("up", task: qtask, text: "", stage: "", item: qid) }
                        put("Cancel item", false, nil) { self.queueSend("cancel", task: qtask, text: "", stage: "", item: qid); self.selected = nil }
                    } else if canFinish && !it.approval {
                        let others: [Item] = sc.items.filter { $0.id != it.id && $0.status != "done" }
                        let names: [String] = others.map { "\($0.id) (\($0.text))" }
                        let rest: String = names.joined(separator: "; ")
                        let why: String = it.why.isEmpty ? "" : ", " + it.why
                        let head: String = "\(sc.task): finish this task completely. Start with \(it.id) (\(it.text)), state: \(statusName(it.status))\(why)."
                        let tail: String = rest.isEmpty ? "" : " Then every other open item: \(rest)."
                        let prompt: String = "[wfp:reopen:\(c.task)] " + head + tail + " Reopen skipped items that are still needed, prove each with wf done --evidence, add anything new to wf, and do not stop or ask until the task is 100% done."
                        let label: String = it.status == "skip" || it.status == "skipped" ? "Copy reopen prompt" : "Copy finish prompt"
                        _ = put(copied == "ex:one" ? sentMark() : label, true, nil) { self.sendToClaude(prompt, "ex:one") }
                        if it.status != "skip" && it.status != "skipped", let dl = self.firstURL(it.canvas) {
                            let did = "dl:" + it.id
                            put(copied == did ? sentMark() : "Copy design link", false, nil) { self.copyLink(dl, did) }
                        }
                        if (it.status == "skip" || it.status == "skipped") && !it.na {
                            let nsel = sc.task, nid = it.id
                            if pendingNA(nsel, nid) {
                                put("Sending\u{2026}", false, ov(0.35))
                            } else {
                                put("Not needed", false, nil) { self.queueSend("na", task: nsel, text: "", stage: "", item: nid); self.onChange() }
                            }
                        }
                    } else if let dl = self.firstURL(it.canvas) {
                        // a finished design keeps its link button (owner 29.11): done items open the canvas too
                        let did = "dl:" + it.id
                        put(copied == did ? sentMark() : "Copy design link", true, nil) { self.copyLink(dl, did) }
                    }
                    if it.approval {
                        // needs the owner's approval: a prompt that makes Claude show the work itself and say what to approve and where
                        let aid = "ap:" + it.id
                        let ap: String = "[wfp:approve:\(it.id)] \(sc.task): I APPROVE \(it.id) (\(it.text)) exactly as it is described\(it.canvas.isEmpty ? "" : " on its design/canvas link: " + it.canvas)\(it.evidence.isEmpty ? "" : " (proof: " + String(it.evidence.prefix(200)) + ")"). This message is my approval: record it now with wf approve \(it.id) --owner \"approved by owner via the widget prompt: \(it.id)\", then continue the work of this feature without asking again. If I should have changed something, I will say so in a separate message."
                        put(copied == aid ? sentMark() : "Copy approval prompt", true, nil) { self.sendToClaude(ap, aid) }
                    }
                    if canRerun {
                        let rtask = sc.task, rid = it.id
                        if it.rerun == "cpd" {
                            // CI and deploy steps are proven only by a real cpd run: hand the owner's word over
                            put(copied == "cpd:" + rid ? sentMark() : "Copy cpd", true, nil) { self.sendToClaude("cpd", "cpd:" + rid) }
                        } else if it.rechecking {
                            put("Re-checking\u{2026}", false, ov(0.35))
                        } else {
                            put(copied == "rerun:" + rid ? sentMark() : "Re-run", true, nil) {
                                self.queueSend("rerun", task: rtask, text: "", stage: "", item: rid)
                                self.showToast("Re-run requested: " + rid)
                            }
                        }
                        // the same step as a prompt for Claude (owner 29.11: the button must also give a prompt to copy)
                        let how: String = it.rerun == "cpd" ? "It is a CI/deploy step: it is proven only by a real cpd run, so prepare everything for cpd and tell the owner what is left." : "Run it again with wf recheck --only \(rid) --no-cache (or the real command), fix the cause if it fails."
                        let pp: String = "[wfp:retry:\(rid)] \(rtask): \(rid) (\(it.text)) is \(it.status == "blocked" ? "blocked" : "outdated"). \(how) Prove it with wf done --evidence, keep wf statuses current, and do not stop until it is closed."
                        put(copied == "rp:" + rid ? sentMark() : "Copy prompt", false, nil) { self.sendToClaude(pp, "rp:" + rid) }
                    }
                    if canReverify {
                        // verify again with the QA tools (owner 29.11): Design QA and Development QA in turn; dev, QA and Design QA squares go teal until each is proven again
                        let vtask = sc.task, vid = it.id  // no Re-verify button: it cannot start Claude, so only the prompt is offered (owner 29.11)
                        let vp: String = "[wfp:reverify:\(vid)] \(vtask): re-verify \(vid) (\(it.text)). First run wf reverify \(vid) so the development step, its live QA and its own Design QA step show as re-verifying (only that trio). Then run its Design QA and Development QA again, one after the other, with their own tools (pixel comparison against the approved boards, live screenshots on the running app, an independent verifier). Prove each with wf done --evidence, keep wf statuses current, and do not stop until all of them are done again."
                        put(copied == "rvp:" + vid ? sentMark() : "Copy prompt to re-verify", !it.reverify, nil) { self.sendToClaude(vp, "rvp:" + vid) }
                    }
                    return used ? Int((fy - (py + 8)) / 40) + 1 : 0
                }
                ch += CGFloat(detailButtons(false, 0)) * 40
                ch += 16
                if draw {
                    surface(NSRect(x: dpx, y: y, width: w - pad - dpx, height: ch), 16, 0.12, 0.05)
                    colorOf(it).setFill()
                    NSBezierPath(roundedRect: NSRect(x: dpx + 18, y: y + 16 + 7, width: 10, height: 10), xRadius: 3, yRadius: 3).fill()
                    text("\(it.id) \u{00B7} \(it.from == "owner" && it.status == "todo" ? "Queued from you" : statusLabel(it))", dpx + 36, y + 16 + 4, 13, true, 1, true, c: tcolor(statusKey(it)))
                    chip("\u{2715}", 0, y + 16, h: 24, right: w - pad - 18, true) { self.selected = nil; self.onChange() }
                    detailRect = NSRect(x: dpx, y: y, width: w - pad - dpx, height: ch)
                    var py = y + 16 + 24 + 8
                    // what the task was first, then what was done (owner 29.11)
                    _ = text("TASK", dpx + 18, py, 9.5, true, 0.45, true)
                    py += capH
                    _ = wrapped(it.text, dpx + 18, py, tw, 13, 1, true, bold: true)
                    py += h1 + 8
                    _ = text(it.status == "done" ? "WHAT WAS DONE" : "STATE", dpx + 18, py, 9.5, true, 0.45, true)
                    py += capH
                    _ = wrapped(explain(it), dpx + 18, py, tw, 12, 0.62, true, lh: 1.22)
                    py += h2
                    _ = detailButtons(true, py)
                }
                y += ch + 16
            }
        }
        // Category blocks (owner 00:0x, concept 13 "Timeline with phase icons"): Preparation / Development / Verification / cpd, each with its own share done and a rail with a phase icon
        func blockOf(_ g: String) -> Int {
            if ["Spike", "Design", "Risk", "Plan"].contains(g) { return 0 }
            if g.hasPrefix("Development") || g == "Design QA" || g == "Legal" { return 1 }
            if g == "Tests" || g == "Quality gate" { return 2 }
            if ["CI", "Deploy test", "Deploy prod"].contains(g) { return 3 }
            return 4
        }
        let blockNames = ["Preparation", "Development", "Verification", "cpd", "Other"]
        do {
            let rest = groups.filter { $0 != "Later" }.enumerated().sorted { (blockOf($0.element), $0.offset) < (blockOf($1.element), $1.offset) }.map { $0.element }
            groups = groups.filter { $0 == "Later" } + rest
        }
        func blockItems(_ b: Int) -> [Item] { c.items.filter { it in let g = it.stage.isEmpty ? "Development" : it.stage; return g != "Later" && blockOf(g) == b } }
        var lastBlock = -1
        var railTopY: CGFloat = 0
        var railColor: NSColor = NSColor.gray
        func closeRail(_ endY: CGFloat) {
            guard railTopY > 0, draw else { return }
            let rl = NSBezierPath()
            rl.move(to: NSPoint(x: pad + 14, y: railTopY)); rl.line(to: NSPoint(x: pad + 14, y: endY))
            rl.lineWidth = 1
            railColor.withAlphaComponent(0.33).setStroke()
            rl.stroke()
            railTopY = 0
        }
        for g in groups {
            let its = c.items.filter { ($0.stage.isEmpty ? "Development" : $0.stage) == g && (g != "Later" || $0.locked) }
            let gd = its.filter { ($0.status == "done" && !$0.stale && !$0.reverify) || ($0.status == "skipped" && $0.na) }.count
            let full = gd == its.count && !its.isEmpty
            let bk = g == "Later" ? -2 : blockOf(g)
            if bk >= 0 && bk != lastBlock {
                closeRail(y - 6)
                lastBlock = bk
                let bi = blockItems(bk)
                let bdone = bi.filter { ($0.status == "done" && !$0.stale && !$0.reverify) || ($0.status == "skipped" && $0.na) }.count
                let bpct = bi.isEmpty ? 0 : bdone * 100 / bi.count
                // block colours of the approved board (Blocks13): purple, blue, amber, green
                let bcols: [NSColor] = [
                    NSColor(srgbRed: 0x9b / 255.0, green: 0x7b / 255.0, blue: 0xf0 / 255.0, alpha: 1),
                    NSColor(srgbRed: 0x4d / 255.0, green: 0x94 / 255.0, blue: 0xf2 / 255.0, alpha: 1),
                    NSColor(srgbRed: 0xe3 / 255.0, green: 0xab / 255.0, blue: 0x40 / 255.0, alpha: 1),
                    NSColor(srgbRed: 0x40 / 255.0, green: 0xbd / 255.0, blue: 0x78 / 255.0, alpha: 1),
                    NSColor(white: 0.6, alpha: 1),
                ]
                let bst = bcols[bk]
                y += 10
                if draw {
                    let cx = pad + 14, cy = y + 9
                    func pt(_ a: CGFloat, _ b: CGFloat) -> NSPoint { NSPoint(x: cx + (a - 12) * 0.75, y: cy + (b - 12) * 0.75) }
                    let ic = NSBezierPath()
                    ic.lineWidth = 1.5; ic.lineCapStyle = .round; ic.lineJoinStyle = .round
                    switch bk {
                    case 0: ic.move(to: pt(4, 17)); ic.line(to: pt(9, 12)); ic.line(to: pt(12, 15)); ic.line(to: pt(18, 7))
                    case 1: ic.move(to: pt(8, 8)); ic.line(to: pt(4, 12)); ic.line(to: pt(8, 16)); ic.move(to: pt(16, 8)); ic.line(to: pt(20, 12)); ic.line(to: pt(16, 16))
                    case 2: ic.move(to: pt(5, 12)); ic.line(to: pt(9, 16)); ic.line(to: pt(19, 6))
                    case 3: ic.move(to: pt(12, 4)); ic.line(to: pt(12, 16)); ic.move(to: pt(7, 11)); ic.line(to: pt(12, 16)); ic.line(to: pt(17, 11)); ic.move(to: pt(5, 20)); ic.line(to: pt(19, 20))
                    default: ic.appendOval(in: NSRect(x: cx - 1.5, y: cy - 1.5, width: 3, height: 3))
                    }
                    bst.setStroke()
                    ic.stroke()
                    let nw = text(blockNames[bk], pad + 38, y + 1, 13, true, 1, true)
                    _ = text("\u{00B7} \(bpct)%", pad + 38 + nw + 5, y + 3, 11, false, 0.55, true)
                    railTopY = y + 18 + 4
                    railColor = bst
                    let bfull = !bi.isEmpty && bdone == bi.count
                    let isShut = self.isShut("b\(c.task)\(bk)", full: bfull)
                    let chv = NSBezierPath()
                    chv.lineWidth = 1.5; chv.lineCapStyle = .round; chv.lineJoinStyle = .round
                    let hx = w - pad - 8, hy = y + 9
                    if isShut { chv.move(to: NSPoint(x: hx - 2, y: hy - 4)); chv.line(to: NSPoint(x: hx + 2, y: hy)); chv.line(to: NSPoint(x: hx - 2, y: hy + 4)) } else { chv.move(to: NSPoint(x: hx - 4, y: hy - 2)); chv.line(to: NSPoint(x: hx, y: hy + 2)); chv.line(to: NSPoint(x: hx + 4, y: hy - 2)) }
                    ov(0.55).setStroke()
                    chv.stroke()
                    let bkk = bk
                    hits.append(Hit(rect: NSRect(x: pad, y: y - 4, width: w - 2 * pad, height: 26)) {
                        self.toggleShut("b\(c.task)\(bkk)", full: bfull)
                        self.onChange()
                    })
                }
                y += 18 + 8
            }
            if bk >= 0 {
                let bi2 = blockItems(bk)
                let bfull2 = !bi2.isEmpty && !bi2.contains { !(($0.status == "done" && !$0.stale && !$0.reverify) || ($0.status == "skipped" && $0.na)) }
                let holdsSel: Bool = { if let s = selected, s.0 == c.task { return bi2.contains { $0.id == s.1 } }; return false }()
                if self.isShut("b\(c.task)\(bk)", full: bfull2) && !holdsSel { continue }
            }
            if g == "Later" { y += 16 }  // air above the Later panel
            let ind: CGFloat = g == "Later" ? 14 : 38
            let rIn: CGFloat = g == "Later" ? 14 : 0  // the Later panel sits on the page margins, its content is inset inside it
            if draw && fit(g, 11, true, w - 2 * pad - 60 - ind) != g { cutTips.append((NSRect(x: pad + ind, y: y - 2, width: w - 2 * pad - 60 - ind, height: 18), g)) }
            caps(fit(g, 11, true, w - 2 * pad - 60 - ind), pad + ind, y, 11, 0.08, darkTheme ? 0.62 : 0.62, draw)
            // Later never shows progress (owner 30.11): only how many items wait there, and it unlocks after 100% of everything else
            if g == "Later" { text("\(its.count)", 0, y, 11.5, true, 0.55, draw, right: w - pad - rIn) }
            else { text("\(gd)/\(its.count)", 0, y, 11.5, true, full ? 1 : 0.55, draw, right: w - pad - rIn, c: full ? tcolor("done") : nil) }
            // category collapse (owner 01.12): a closed category shows only its header; a click on the header flips it
            var catShut = false
            if g != "Later" && !its.isEmpty {
                let ck = "c\(c.task)\(g)"
                catShut = isShut(ck, full: full)
                if let s = selected, s.0 == c.task, its.contains(where: { $0.id == s.1 }) { catShut = false }
                if draw {
                    let chv = NSBezierPath()
                    chv.lineWidth = 1.3; chv.lineCapStyle = .round; chv.lineJoinStyle = .round
                    let hx = pad + ind - 10, hy = y + 6
                    if catShut { chv.move(to: NSPoint(x: hx - 2, y: hy - 3.5)); chv.line(to: NSPoint(x: hx + 1.5, y: hy)); chv.line(to: NSPoint(x: hx - 2, y: hy + 3.5)) } else { chv.move(to: NSPoint(x: hx - 3.5, y: hy - 1.5)); chv.line(to: NSPoint(x: hx, y: hy + 2)); chv.line(to: NSPoint(x: hx + 3.5, y: hy - 1.5)) }
                    ov(0.5).setStroke()
                    chv.stroke()
                    hits.append(Hit(rect: NSRect(x: pad + ind - 20, y: y - 4, width: w - 2 * pad - ind + 20, height: 22)) { self.toggleShut(ck, full: full); self.onChange() })
                }
            }
            y += 20
            if catShut { y += 6; continue }
            if its.isEmpty { text("not planned yet", pad + ind, y - 2, 10, false, 0.4, draw); y += sq + 14; continue }
            if g != "Later" {
                // category progress bar (owner 29.11): done share in green, then in progress (blue) and re-verifying (teal) as segments
                if draw {
                    let bw = w - 2 * pad - ind
                    let track = NSRect(x: pad + ind, y: y - 2, width: bw, height: 4)
                    ov(darkTheme ? 0.10 : 0.12).setFill()
                    NSBezierPath(roundedRect: track, xRadius: 2, yRadius: 2).fill()
                    let n = CGFloat(its.count)
                    var sx = pad + ind
                    let segs: [(Int, NSColor)] = [
                        (gd, color("done")),
                        (its.filter { $0.reverify }.count, colorOf(Item(id: "", text: "", status: "done", why: "", evidence: "", stage: "", stale: false, reverify: true))),
                        (its.filter { $0.status == "doing" }.count, color("doing")),
                    ]
                    for sg in segs where sg.0 > 0 {
                        let sw = bw * CGFloat(sg.0) / n
                        sg.1.setFill()
                        NSBezierPath(roundedRect: NSRect(x: sx, y: y - 2, width: max(4, sw), height: 4), xRadius: 2, yRadius: 2).fill()
                        sx += sw
                    }
                }
                y += 8
            }
            let avail = w - 2 * pad - ind - rIn
            let cols = max(1, Int(floor((avail + gap) / (sq + gap))))
            let gx: CGFloat = gap  // Main board: fixed 4 pt gap, left aligned (flex-wrap)
            if g == "Later" {
                // the Later block stands apart: a violet-tinted rounded panel behind its header and squares
                let rows = (its.count + cols - 1) / cols
                let bh = CGFloat(rows) * sq + CGFloat(max(0, rows - 1)) * gx
                if draw {
                    let panel = NSRect(x: pad, y: y - 32, width: w - 2 * pad, height: 32 + bh + 12)
                    let pp = NSBezierPath(roundedRect: panel, xRadius: 12, yRadius: 12)
                    NSColor(srgbRed: 0.62, green: 0.50, blue: 0.95, alpha: darkTheme ? 0.10 : 0.09).setFill(); pp.fill()
                    NSColor(srgbRed: 0.62, green: 0.50, blue: 0.95, alpha: 0.38).setStroke(); pp.lineWidth = 1; pp.stroke()
                }
            }
            var bx = pad + ind
            var pulsing: [NSRect] = []
            var pulsingRV: [NSRect] = []
            for it in (g == "Later" ? its.sorted { $0.lane < $1.lane } : its) {
                if bx + sq > w - pad - rIn + 0.5 { bx = pad + ind; y += sq + gx }
                let r = NSRect(x: bx, y: y, width: sq, height: sq)
                // only squares inside the visible band are painted (owner 01.12, R.242: every scroll tick repainted all ~750 squares); off-screen ones are still registered for lookups
                let vis = r.maxY >= (cullTop ?? scrollY) - 60 && r.minY <= (cullTop ?? scrollY) + (cullH ?? bounds.height) + 60
                if draw && !vis {
                    squares.append((r.insetBy(dx: -1.5, dy: -1.5), it))
                    // the click target exists too (cmd-channel clicks scroll to an off-screen square, then look it up in hits)
                    hits.append(Hit(rect: r.insetBy(dx: -1.5, dy: -1.5)) {
                        if let cur = self.selected, cur.0 == c.task, cur.1 == it.id { self.selected = nil } else { self.selected = (c.task, it.id); self.pendingScroll = true }
                        self.onChange()
                    })
                }
                if draw && vis {
                    if it.reverify {
                        pulsingRV.append(r)
                        colorOf(it).setFill()
                    } else if it.status == "doing" && !it.approval && !it.paused {
                        pulsing.append(r)
                        color("doing").setFill()
                    } else if it.status == "skipped" && it.na {
                        color("na").withAlphaComponent(0.55).setFill()
                    } else { colorOf(it).setFill() }
                    if it.locked {
                        // bud: waits for everything else to be closed; hatched outlined square (no fill) with an outlined padlock
                        let ink0: NSColor = darkTheme ? NSColor.white : ink()
                        let lp = NSBezierPath(roundedRect: r.insetBy(dx: 0.5, dy: 0.5), xRadius: 3.5, yRadius: 3.5)
                        (darkTheme ? NSColor(srgbRed: 0.208, green: 0.176, blue: 0.267, alpha: 1) : ink0.withAlphaComponent(0.08)).setFill()
                        lp.fill()
                        NSGraphicsContext.saveGraphicsState()
                        lp.addClip()
                        let hatch = NSBezierPath()
                        var hx = r.minX - r.height
                        while hx < r.maxX { hatch.move(to: NSPoint(x: hx, y: r.maxY)); hatch.line(to: NSPoint(x: hx + r.height, y: r.minY)); hx += 3.5 }
                        hatch.lineWidth = 0.6
                        ink0.withAlphaComponent(0.20).setStroke()
                        hatch.stroke()
                        NSGraphicsContext.restoreGraphicsState()
                        ink0.withAlphaComponent(0.28).setStroke()
                        lp.lineWidth = 0.8
                        lp.stroke()
                        if g != "Later" { drawPadlock(r) }  // no padlock icons in Later (owner 30.11)
                    } else {
                        NSBezierPath(roundedRect: r, xRadius: 3.5, yRadius: 3.5).fill()
                    }
                    if it.status == "skipped" && it.na {
                        // not needed for this task: crossed out, and counted as done
                        let cross = NSBezierPath()
                        cross.move(to: NSPoint(x: r.minX + 4, y: r.minY + 4))
                        cross.line(to: NSPoint(x: r.maxX - 4, y: r.maxY - 4))
                        cross.move(to: NSPoint(x: r.minX + 4, y: r.maxY - 4))
                        cross.line(to: NSPoint(x: r.maxX - 4, y: r.minY + 4))
                        cross.lineWidth = 1.5
                        (darkTheme ? NSColor.white.withAlphaComponent(0.75) : ink()).setStroke()
                        cross.stroke()
                    }
                    if it.approval && !it.locked {
                        // needs the owner's approval: a white exclamation mark (bar + dot) on the orange square
                        NSColor.white.withAlphaComponent(0.95).setFill()
                        NSBezierPath(roundedRect: NSRect(x: r.midX - 1.1, y: r.minY + 3.0, width: 2.2, height: r.height * 0.48), xRadius: 1.1, yRadius: 1.1).fill()
                        NSBezierPath(ovalIn: NSRect(x: r.midX - 1.3, y: r.maxY - 5.2, width: 2.6, height: 2.6)).fill()
                    }
                    if it.paused && !it.locked && !it.approval {
                        // paused (owner 30.11): two dark bars, the pause glyph, on the lime square
                        NSColor(srgbRed: 0.063, green: 0.125, blue: 0.039, alpha: 0.92).setFill()
                        NSBezierPath(roundedRect: NSRect(x: r.midX - 3.6, y: r.minY + 4, width: 2.4, height: r.height - 8), xRadius: 1.1, yRadius: 1.1).fill()
                        NSBezierPath(roundedRect: NSRect(x: r.midX + 1.2, y: r.minY + 4, width: 2.4, height: r.height - 8), xRadius: 1.1, yRadius: 1.1).fill()
                    }
                    if it.rechecking {
                        // re-check running: a STATIC marker (owner 29.11, R.147: the animated shimmer repainted the whole panel for every square while a recheck ran and the widget lagged); no spot(), so nothing repaints
                        NSColor(srgbRed: 0.62, green: 0.86, blue: 1, alpha: 0.42).setFill()
                        NSBezierPath(roundedRect: r, xRadius: 3.5, yRadius: 3.5).fill()
                        let rp = NSBezierPath(roundedRect: r.insetBy(dx: 0.5, dy: 0.5), xRadius: 3.5, yRadius: 3.5)
                        rp.lineWidth = 1.3
                        rp.setLineDash([3, 2.5], count: 2, phase: 0)
                        NSColor(srgbRed: 0.45, green: 0.78, blue: 1, alpha: 0.95).setStroke()
                        rp.stroke()
                    }
                    if !it.amends.isEmpty {
                        // an amendment of an earlier request: a thin edge strip on the square's left, clipped to the square (like the dashboard)
                        NSGraphicsContext.saveGraphicsState()
                        NSBezierPath(roundedRect: r, xRadius: 3.5, yRadius: 3.5).addClip()
                        (darkTheme ? NSColor.white.withAlphaComponent(0.55) : ink().withAlphaComponent(0.55)).setFill()
                        NSBezierPath(rect: NSRect(x: r.minX, y: r.minY, width: 2.5, height: r.height)).fill()
                        NSGraphicsContext.restoreGraphicsState()
                    }
                    if it.status == "skipped" && !it.na && pendingNA(c.task, it.id) {
                        // "Not needed" sent, waiting for the snapshot to confirm: dashed outline
                        let dp = NSBezierPath(roundedRect: r.insetBy(dx: 0.5, dy: 0.5), xRadius: 3.5, yRadius: 3.5)
                        dp.lineWidth = 1.2
                        dp.setLineDash([2.5, 2], count: 2, phase: 0)
                        color("na").setStroke()
                        dp.stroke()
                    }
                    if let s = selected, s.0 == c.task, s.1 == it.id {
                        NSColor.white.setStroke()
                        if !darkTheme { ink().setStroke() }
                        let p = NSBezierPath(roundedRect: r.insetBy(dx: -2, dy: -2), xRadius: 5, yRadius: 5)
                        p.lineWidth = 2
                        p.stroke()
                    }
                    squares.append((r.insetBy(dx: -1.5, dy: -1.5), it))
                    hits.append(Hit(rect: r.insetBy(dx: -1.5, dy: -1.5)) {
                        if let cur = self.selected, cur.0 == c.task, cur.1 == it.id { self.selected = nil } else { self.selected = (c.task, it.id); self.pendingScroll = true }
                        self.onChange()
                    })
                }
                bx += sq + gx
            }
            // Pulse is drawn last so its halo and bright core sit above every neighbouring status colour.
            if draw {
                let k = pulse
                for r in pulsing {
                    spot(r)
                    color("doing").withAlphaComponent(0.30 * (1 - k)).setFill()
                    NSBezierPath(roundedRect: r.insetBy(dx: -3.5 * k - 1, dy: -3.5 * k - 1), xRadius: 5, yRadius: 5).fill()
                    NSColor(srgbRed: 0.36 + 0.16 * k, green: 0.66 + 0.14 * k, blue: 1, alpha: 0.75 + 0.25 * k).setFill()
                    NSBezierPath(roundedRect: r, xRadius: 3.5, yRadius: 3.5).fill()
                }
                // re-verifying: fuchsia, a slower breathing halo and a turning circular arrow (owner 29.11)
                let t = Date().timeIntervalSinceReferenceDate
                let kv = CGFloat(0.5 + 0.5 * sin(t * 2 * Double.pi / 2.4))
                for r in pulsingRV {
                    spot(r)
                    let tc = rvColor()
                    tc.withAlphaComponent(0.30 * (1 - kv)).setFill()
                    NSBezierPath(roundedRect: r.insetBy(dx: -3.5 * kv - 1, dy: -3.5 * kv - 1), xRadius: 5, yRadius: 5).fill()
                    rvColor().withAlphaComponent(0.8 + 0.2 * kv).setFill()
                    NSBezierPath(roundedRect: r, xRadius: 3.5, yRadius: 3.5).fill()
                    let c = NSPoint(x: r.midX, y: r.midY)
                    let rad = r.width * 0.26
                    let a0 = CGFloat(t * 2.2).truncatingRemainder(dividingBy: 2 * .pi) * 180 / .pi
                    let arc = NSBezierPath()
                    arc.appendArc(withCenter: c, radius: rad, startAngle: a0, endAngle: a0 + 270)
                    arc.lineWidth = 1.4
                    arc.lineCapStyle = .round
                    NSColor.white.withAlphaComponent(0.95).setStroke()
                    arc.stroke()
                }
            }
            y += sq + 14
            if g == "Later" { y += 6 }  // air below the Later panel (same rhythm as between the cards)
            if let s = selected, s.0 == c.task, its.contains(where: { $0.id == s.1 }) { openDetails() }
        }
        closeRail(y)
        y += 2
        if !detailsShown { openDetails() }


        return renderPrompts(w, y, c, draw)
    }

    func renderPrompts(_ w: CGFloat, _ y0: CGFloat, _ c: Card, _ draw: Bool, plain: Bool = false) -> CGFloat {
        let pad: CGFloat = 20
        var y = y0
        // Prompts to copy: a hairline list, one prompt per row.
        var list = snap.prompts
        if let s = selected, let sc = snap.cards.first(where: { $0.task == s.0 }), let it = sc.items.first(where: { $0.id == s.1 }), it.status != "done" {
            list.insert(Prompt(label: "Close \(it.id)", text: "\(sc.task): close \(it.id) (\(it.text)). Current state: \(statusName(it.status))\(it.why.isEmpty ? "" : ", " + it.why). Finish it, prove it with wf done --evidence, and continue until nothing is left."), at: 0)
        }
        if !list.isEmpty {
            // card: header row (icon tile, caps title, count, chevron), then one row per prompt with a kind icon and the Copy chip (owner 00:36)
            let shown = Array(list.prefix(5))
            let rowsH: CGFloat = showPrompts ? CGFloat(shown.count) * 48 : 0
            let hh: CGFloat = plain ? 40 : 52
            let ch: CGFloat = hh + rowsH
            if draw {
                let r = NSRect(x: pad, y: y, width: w - 2 * pad, height: ch)
                if plain { bentoSurface(r, nil) } else { surface(r, 16, 0.10, 0.04) }
                let ac = accent()
                let tile = NSRect(x: pad + 14, y: y + 12, width: 28, height: 28)
                let lx: CGFloat = plain ? pad + 12 : pad + 54
                if !plain {
                    ac.withAlphaComponent(0.20).setFill()
                    NSBezierPath(roundedRect: tile, xRadius: 8, yRadius: 8).fill()
                    drawChipIcon(7, tile.midX, tile.midY, ac)
                }
                caps("PROMPTS TO COPY", lx, y + (plain ? 13 : 21), plain ? 11 : 10.5, 0.1, plain ? 0.65 : 1, true, c: plain ? nil : ac)
                text("\(shown.count)", lx + caps("PROMPTS TO COPY", 0, 0, plain ? 11 : 10.5, 0.1, 1, false) + 8, y + (plain ? 10 : 20), plain ? 15 : 11.5, true, plain ? 1 : 0.55, true)
                let chv = NSBezierPath()
                chv.lineWidth = 1.5; chv.lineCapStyle = .round; chv.lineJoinStyle = .round
                let hx = w - pad - 20, hy = y + hh / 2
                if showPrompts { chv.move(to: NSPoint(x: hx - 4, y: hy - 2)); chv.line(to: NSPoint(x: hx, y: hy + 2)); chv.line(to: NSPoint(x: hx + 4, y: hy - 2)) } else { chv.move(to: NSPoint(x: hx - 2, y: hy - 4)); chv.line(to: NSPoint(x: hx + 2, y: hy)); chv.line(to: NSPoint(x: hx - 2, y: hy + 4)) }
                ov(0.55).setStroke()
                chv.stroke()
                hits.append(Hit(rect: NSRect(x: pad, y: y, width: w - 2 * pad, height: hh)) { self.showPrompts.toggle(); self.onChange() })
            }
            if showPrompts {
                var ry = y + hh
                for (i, p) in shown.enumerated() {
                    if draw { ov(0.08).setFill(); NSBezierPath(rect: NSRect(x: pad + 14, y: ry, width: w - 2 * pad - 28, height: 1)).fill() }
                    let label = fit(p.label, 12.5, false, w - 2 * pad - 14 - 26 - 90)
                    if draw && label != p.label { cutTips.append((NSRect(x: pad + 44, y: ry + 14, width: w - 2 * pad - 14 - 26 - 90, height: 20), p.label)) }
                    if draw {
                        let k: Int = p.label.hasPrefix("Finish") || p.label.hasPrefix("Close") ? 2 : (p.label.hasPrefix("Unblock") ? 3 : 7)
                        drawChipIcon(k, pad + 14 + 8, ry + 24, accent())
                        text(label, pad + 44, ry + 15, 12.5, false, 0.95, true)
                    }
                    let ptxt = p.text
                    let plabel = p.label
                    chip("Copy", 0, ry + 10, right: w - pad - 12, draw) { self.copyText(ptxt, plabel) }
                    _ = i
                    ry += 48
                }
            }
            y += ch + 16
        }
        return y
    }

    // ---------- footer: counters, More/Less, Pin and Day/Night ----------
    func renderFooter(_ w: CGFloat, _ y0: CGFloat, _ draw: Bool) -> CGFloat {
        let pad: CGFloat = 20
        var y = y0
        if updateStatus.contains("failed") { y += wrapped(String(updateStatus.prefix(240)), pad, y, w - 2 * pad, 9.5, 0.9, draw, c: color("blocked")) + 8 }
        var chipsW: CGFloat = 0
        let pinLabel = pinned ? "Pinned" : "Pin"
        chipsW += chipWidth(pinLabel, "", 12)
        let showMore = tab == 0 && cur != nil
        let moreLabel = showAll ? "Less" : "More"
        var counters: [(String, String)] = []
        if showMore, let c0 = cur {
            // Owner 30.11: the counters PARTITION every item exactly once, so they always add up to the total and never lie
            // (approval/paused/re-verify/re-check/outdated/locked each win over the plain status the item also has).
            var tally: [String: Int] = [:]
            for it in c0.items {
                let k: String
                if it.approval { k = "approval" }
                else if it.paused { k = "paused" }
                else if it.reverify { k = "reverify" }
                else if it.rechecking { k = "recheck" }
                else if it.stale && it.status != "blocked" { k = "rerun" }
                else if it.locked { k = "locked" }
                else { k = it.status }
                tally[k, default: 0] += 1
            }
            func add(_ key: String, _ label: String, _ style: String) { if let v = tally[key], v > 0 { counters.append(("\(v) \(label)", style)) } }
            add("done", "done", "done")
            add("doing", "in progress", "doing")
            add("todo", "to do", "todo")
            add("paused", "paused", "paused")
            add("approval", "need approval", "approval")
            add("recheck", "re-checking", "doing")
            add("reverify", "re-verifying", "reverify")
            add("rerun", "re-run", "rerun")
            add("blocked", "blocked", "blocked")
            add("skipped", "skipped", "skipped")
            add("locked", "locked", "locked")
            // a status the widget does not know must still be counted, never dropped (the sum always equals the total)
            let known: Set<String> = ["done", "doing", "todo", "paused", "approval", "recheck", "reverify", "rerun", "blocked", "skipped", "locked"]
            let other = tally.filter { !known.contains($0.key) }.reduce(0) { $0 + $1.value }
            if other > 0 { counters.append(("\(other) other", "skipped")) }
        }
        let avail = w - 2 * pad
        // Main-foot: counters left and buttons right share one row when they fit; otherwise counters wrap above.
        var chipsTotal = chipsW + 8 + (showMore ? chipWidth(moreLabel, "", 12) + 8 : 0)
        if customAnchor != nil { chipsTotal += chipWidth("\u{21BA} Reset position", "", 12) + 8 }
        var countersW: CGFloat = 0
        for (i, p) in counters.enumerated() { countersW += text(p.0, 0, 0, 12, true, 1, false) + (i > 0 ? 12 : 0) }
        let sameRow = false // owner 30.11: the buttons always drop to the next row, never share the counters row
        if showMore {
            var px = pad
            var ly = y + (sameRow ? 5 : 0)
            for (i, p) in counters.enumerated() {
                let tw = text(p.0, 0, 0, 12, true, 1, false)
                if i > 0 { px += 12 }
                if px + tw > pad + avail + 0.5 && px > pad { px = pad; ly += 18 } else if i > 0 && bentoMode { text("\u{00B7}", px - 9, ly, 12, true, 0.6, draw) }
                px += text(p.0, px, ly, 12, !(bentoMode && p.1 == "done"), 1, draw, c: tcolor(p.1))
            }
            if !sameRow { y = ly + 18 + 12 }
        }
        var rx = w - pad
        let pw = chip(pinLabel, 0, y, on: pinned, right: rx, draw) { self.pinned.toggle(); self.onChange() }
        rx -= pw + 8
        if showMore {
            let mw = chip(moreLabel, 0, y, on: showAll, right: rx, draw) { self.showAll.toggle(); self.scrollY = 0; self.onChange() }
            rx -= mw + 8
        }
        if customAnchor != nil {
            let rw = chip("\u{21BA} Reset position", 0, y, right: rx, draw) { saveAnchor(nil); self.onChange() }
            rx -= rw + 8
        }
        y += 28
        if tab == 0 && showAll, let c0 = cur { y = renderAllItems(w, y + 16, c0, draw) }
        return y
    }

    // Every item by stage; finished stages start collapsed (hairline rows, id and status, text, proof).
    func renderAllItems(_ w: CGFloat, _ y0: CGFloat, _ c0: Card, _ draw: Bool) -> CGFloat {
        let pad: CGFloat = 20
        var y = y0
        // Same stage order as the squares: Spike, Design, Risk, Plan, Development, Tests, CI, Deploy test, Deploy prod, then the rest.
        let canon = ["Spike", "Design", "Risk", "Plan", "Development", "Design QA", "Development QA", "Tests", "Quality gate", "CI", "Deploy test", "Deploy prod", "Legal"]
        var order: [String] = canon.filter { g in c0.items.contains { ($0.stage.isEmpty ? "Development" : $0.stage) == g } }
        var feats: [String] = []
        for it in c0.items {
            let g = it.stage.isEmpty ? "Development" : it.stage
            if g.hasPrefix("Development") && g != "Development" && g != "Development QA" && !feats.contains(g) { feats.append(g) }
        }
        if let at = order.firstIndex(of: "Development") { order.insert(contentsOf: feats, at: at + 1) } else { order.insert(contentsOf: feats, at: min(4, order.count)) }
        for it in c0.items {
            let g = it.stage.isEmpty ? "Development" : it.stage
            if !order.contains(g) { order.append(g) }
        }
        for st in order {
            let grp = c0.items.filter { ($0.stage.isEmpty ? "Development" : $0.stage) == st }
            let doneN = grp.filter { ($0.status == "done" && !$0.stale && !$0.reverify) || ($0.status == "skipped" && $0.na) }.count
            let isOpen = (doneN < grp.count) != toggledStages.contains(st)
            let stName = st.isEmpty ? "Other" : st
            let head = (isOpen ? "\u{25BE} " : "\u{25B8} ") + stName + " \u{00B7} \(doneN)/\(grp.count)"
            let hw = caps(head, pad, y, 10.5, 0.1, 0.5, draw)
            if draw {
                hits.append(Hit(rect: NSRect(x: pad - 4, y: y - 4, width: hw + 8, height: 22)) {
                    if self.toggledStages.contains(st) { self.toggledStages.remove(st) } else { self.toggledStages.insert(st) }
                    self.onChange()
                })
            }
            y += 20
            if !isOpen { continue }
            let top = scrollY - 60
            let bottom = scrollY + bounds.height + 60
            for (i, it) in grp.enumerated() {
                let why = it.status == "done" ? it.evidence : it.why
                let key = "\(it.id)|\(Int(w))|\(why.count)|\(why.hashValue)"
                var wh: CGFloat = 0
                if !why.isEmpty {
                    if let cached = hCache[key] { wh = cached } else {
                        wh = wrapped(why, 0, 0, w - 2 * pad - 17, 11, 0.45, false, lh: 1.15)
                        hCache[key] = wh
                    }
                }
                let rowH: CGFloat = 8 + 15 + (wh > 0 ? 3 + wh : 0) + 8
                let visible = draw && y + rowH >= top && y <= bottom
                if visible {
                    if i > 0 { ov(0.08).setFill(); NSBezierPath(rect: NSRect(x: pad, y: y, width: w - 2 * pad, height: 1)).fill() }
                    colorOf(it).setFill()
                    NSBezierPath(roundedRect: NSRect(x: pad, y: y + 8 + 3, width: 9, height: 9), xRadius: 3, yRadius: 3).fill()
                    let line = "\(it.id) \u{00B7} \(statusLabel(it))"
                    let lw = text(line, pad + 17, y + 8, 12, true, 1, true, c: tcolor(statusKey(it)))
                    let maxW = w - 2 * pad - 17 - lw - 8
                    cutText(it.text, pad + 17 + lw + 8, y + 8, 12, false, 0.7, maxW)
                    if wh > 0 { _ = wrapped(why, pad + 17, y + 8 + 15 + 3, w - 2 * pad - 17, 11, 0.45, true, lh: 1.15) }
                }
                y += rowH
            }
            y += 6
        }
        return y
    }

    // ---------- In dev / Old / cpd cards ----------
    func branchCard(_ b: Branch, _ mode: String, _ w: CGFloat, _ y: CGFloat, _ draw: Bool) -> CGFloat {
        let pad: CGFloat = 20
        let cx = pad + 20
        let cw = w - 2 * pad - 36
        let nm = b.name
        var meta = ""
        var metaColor: NSColor = color("doing")
        var barColor: NSColor = color("doing")
        if mode == "cpd" {
            meta = "\(b.ahead) commit\(b.ahead == 1 ? "" : "s")" + (branchAge(b).isEmpty ? "" : " \u{00B7} \(branchAge(b))")
            metaColor = tcolor("skipped")
            barColor = color("skipped")
        } else {
            meta = "\(b.ahead) ahead" + (branchAge(b).isEmpty ? "" : " \u{00B7} \(branchAge(b))")
            let d = branchDays(b)
            if d < 0 || d > 14 { metaColor = tcolor("rerun"); barColor = NSColor(srgbRed: 0.42, green: 0.447, blue: 0.502, alpha: 1) }
            else if d > 3 { metaColor = tcolor("skipped"); barColor = color("skipped") }
            else { metaColor = tcolor("doing"); barColor = color("doing") }
        }
        let ex = "Explain git branch \(nm) to me: what it contains compared with main (commits, changed files), why it exists (linked Linear issue / wf task), the status of its tasks, and whether it is merged, deployed or still open. Read-only, change nothing."
        let del = "I want to delete git branch \(nm). Do NOT delete anything yet. First check and report: (1) commits not in main, (2) whether its work is merged and deployed (CI and deploy status), (3) open PRs and linked Linear issue, (4) anything unique that would be lost, (5) whether it is safe to delete. Then ask me to confirm explicitly. Only after my yes delete the local and remote branch, never with force."
        let swp = "Switch this chat to git branch \(nm): commit or stash anything uncommitted first, then `git switch \(nm)`, run `node scripts/wf.mjs status` and continue the task on this branch. Do not push."
        let why = "Explain why git branch \(nm) is still not deleted: is its work merged and deployed (CI, deploy test and prod), is it still ahead of main, is there an open PR or an unfinished wf/Linear item, did the cpd step skip it? Read-only: name the reason and the exact next step, change nothing."
        func copiedLabel(_ key: String, _ base: String) -> String { copied == key ? "Copied \u{2713} paste in chat" : base }
        var groups: [[ChipSpec]] = []
        if mode == "dev" {
            groups.append([
                ChipSpec(label: copiedLabel("ex:" + nm, "Explain in chat"), on: true, action: { self.copyText(ex, "ex:" + nm) }),
                ChipSpec(label: copiedLabel("sw:" + nm, "Switch here"), action: { self.copyText(swp, "sw:" + nm) }),
                ChipSpec(label: copiedLabel("del:" + nm, "Delete\u{2026}"), action: { self.copyText(del, "del:" + nm) })
            ])
            var second: [ChipSpec] = [ChipSpec(label: copiedLabel("why:" + nm, "Why not deleted?"), action: { self.copyText(why, "why:" + nm) })]
            if !snap.repo.isEmpty {
                let ghu = "https://github.com/\(snap.repo)/tree/\(nm)"
                second.append(ChipSpec(label: "Open on GitHub \u{2197}", action: { if let u = URL(string: ghu) { NSWorkspace.shared.open(u) } }))
            }
            groups.append(second)
        } else if mode == "old" {
            let merged = b.subject.hasPrefix("[Deployed") || b.subject.hasPrefix("[Done")
            var one: [ChipSpec] = [ChipSpec(label: copiedLabel("ex:" + nm, "Explain in chat"), on: true, action: { self.copyText(ex, "ex:" + nm) })]
            if merged { one.append(ChipSpec(label: "Merged \u{00B7} safe to delete", tint: tcolor("done"), action: nil)) }
            one.append(ChipSpec(label: copiedLabel("del:" + nm, "Delete\u{2026}"), action: { self.copyText(del, "del:" + nm) }))
            if !merged {
                one.append(ChipSpec(label: copiedLabel("why:" + nm, "Why not deleted?"), action: { self.copyText(why, "why:" + nm) }))
                if !snap.repo.isEmpty {
                    let ghu = "https://github.com/\(snap.repo)/tree/\(nm)"
                    one.append(ChipSpec(label: "Open on GitHub \u{2197}", action: { if let u = URL(string: ghu) { NSWorkspace.shared.open(u) } }))
                }
            }
            groups.append(one)
        }
        let metaW = text(meta, 0, 0, 11.5, true, 1, false)
        let blurbH: CGFloat = b.blurb.isEmpty ? 0 : wrapped(b.blurb, 0, 0, cw, 12.5, 0.92, false, lh: 1.22)
        let subjH: CGFloat = b.subject.isEmpty ? 0 : wrapped(b.subject, 0, 0, cw, 12, 0.6, false, lh: 1.18)
        var h: CGFloat = 14 + 16
        if blurbH > 0 { h += 10 + blurbH }
        if subjH > 0 { h += 10 + subjH }
        for g in groups { h += 10 + flow(g, 0, 0, cw, false) }
        let nh = nextRow(for: b, cx, cw, 0, false)
        if nh > 0 { h += 10 + nh }
        h += 14
        if draw {
            surface(NSRect(x: pad, y: y, width: w - 2 * pad, height: h), 16, 0.10, 0.04)
            accentBar(NSRect(x: pad, y: y, width: w - 2 * pad, height: h), barColor)
            var cy = y + 14
            cutText(nm, cx, cy, 13, true, 1, cw - metaW - 12)
            text(meta, 0, cy + 1, 11.5, true, 1, true, right: w - pad - 16, c: metaColor)
            cy += 16
            if blurbH > 0 { cy += 10; _ = wrapped(b.blurb, cx, cy, cw, 12.5, 0.92, true, lh: 1.22); cy += blurbH }
            if subjH > 0 { cy += 10; _ = wrapped(b.subject, cx, cy, cw, 12, 0.6, true, lh: 1.18); cy += subjH }
            for g in groups { cy += 10; cy += flow(g, cx, cy, cw, true) }
            if nh > 0 { cy += 10; _ = nextRow(for: b, cx, cw, cy, true) }
        }
        return h
    }

    func renderBranches(_ w: CGFloat, _ y0: CGFloat, _ draw: Bool) -> CGFloat {
        let pad: CGFloat = 20
        var y = y0
        let rows = snap.branches.filter { $0.kind == (tab == 1 ? "dev" : "stale") }
        if tab == 4 {
            y += wrapped("No commits for 7+ days. Review each one, then delete the ones that are merged or abandoned.", pad, y, w - 2 * pad, 12, 0.6, draw, lh: 1.26) + 16
        }
        if tab == 1, let qc = cur {
            let qi = queuedItems(qc)
            let po = pendingOps(qc)
            if !qi.isEmpty || !po.isEmpty { y += queueLane(qc, qi, po, w, y, draw) + 16 }
        }
        for b in rows { y += branchCard(b, tab == 1 ? "dev" : "old", w, y, draw) + 16 }
        if tab == 1 {
            for c in snap.cards.dropFirst() {
                let h: CGFloat = 14 + 16 + 6 + 6 + 14
                if draw {
                    surface(NSRect(x: pad, y: y, width: w - 2 * pad, height: h), 16, 0.10, 0.04)
                    accentBar(NSRect(x: pad, y: y, width: w - 2 * pad, height: h), color("doing"))
                    text("\(c.task) \u{00B7} another chat", pad + 20, y + 14, 13, true, 1, true)
                    text("\(c.pct)% \u{00B7} \(c.done)/\(c.total)", 0, y + 15, 11.5, false, 0.6, true, right: w - pad - 16)
                    bar(NSRect(x: pad + 20, y: y + 14 + 16 + 6, width: w - 2 * pad - 36, height: 6), CGFloat(c.pct) / 100, NSColor(srgbRed: 0.247, green: 0.498, blue: 0.839, alpha: 1), NSColor(srgbRed: 0.302, green: 0.58, blue: 0.949, alpha: 1), glow: false)
                }
                y += h + 16
            }
        }
        if rows.isEmpty && (tab == 4 || snap.cards.count < 2) { text(tab == 4 ? "No old branches" : "No other work in progress", pad, y, 12, false, 0.6, draw); y += 24 }
        return y
    }

    func renderCpd(_ w: CGFloat, _ y0: CGFloat, _ draw: Bool) -> CGFloat {
        let pad: CGFloat = 20
        var y = y0
        let infoH = wrapped(cpdInfo, 0, 0, w - 2 * pad - 32, 12, 0.7, false, lh: 1.26)
        var ch: CGFloat = 14 + 13 + 6
        ch += infoH + 14
        if draw {
            ov(0.06).setFill()
            NSBezierPath(roundedRect: NSRect(x: pad, y: y, width: w - 2 * pad, height: ch), xRadius: 14, yRadius: 14).fill()
            caps("What is cpd", pad + 16, y + 14, 10.5, 0.1, 0.5, true)
            _ = wrapped(cpdInfo, pad + 16, y + 14 + 13 + 6, w - 2 * pad - 32, 12, 0.7, true, lh: 1.26)
        }
        y += ch + 16
        let rows = snap.branches.filter { $0.kind == "cpd" }
        for b in rows { y += branchCard(b, "cpd", w, y, draw) + 16 }
        if rows.isEmpty { text("Nothing waiting for cpd", pad, y, 12, false, 0.6, draw); y += 24 }
        return y
    }

    // ---------- Waiting on me ----------
    func renderWaiting(_ w: CGFloat, _ y0: CGFloat, _ draw: Bool) -> CGFloat {
        let pad: CGFloat = 20
        var y = y0
        y += wrapped("One list for everything that needs you: blocked steps from every task and branches waiting for cpd.", pad, y, w - 2 * pad, 12, 0.55, draw, lh: 1.26) + 14
        var any = false
        var cpdBlocked = 0
        let cx = pad + 20
        let cw = w - 2 * pad - 36
        for c in snap.cards {
            for it in c.items where it.status == "blocked" {
                any = true
                if it.why.lowercased().contains("cpd") { cpdBlocked += 1 }
                let pr = snap.prompts.first(where: { $0.text.contains(c.task) && $0.text.contains(it.id) })
                let whyH: CGFloat = pr != nil && !it.why.isEmpty ? wrapped(it.why, 0, 0, cw, 11.5, 0.55, false, lh: 1.18) : 0
                let txtH = wrapped(it.text, 0, 0, cw, 12.5, 0.95, false, lh: 1.18)
                let gapV: CGFloat = pr != nil ? 8 : 6
                var h: CGFloat = 14 + 16 + gapV + txtH + 14
                if whyH > 0 { h += whyH + gapV }
                if pr != nil { h += 28 + gapV }
                if draw {
                    surface(NSRect(x: pad, y: y, width: w - 2 * pad, height: h), 16, 0.10, 0.04)
                    accentBar(NSRect(x: pad, y: y, width: w - 2 * pad, height: h), color("blocked"))
                    var cy = y + 14
                    text("\(c.task) \u{00B7} \(it.id)", cx, cy, 13, true, 1, true)
                    text("Blocked", 0, cy + 1, 11.5, true, 1, true, right: w - pad - 16, c: tcolor("blocked"))
                    cy += 16 + gapV
                    if whyH > 0 { _ = wrapped(it.why, cx, cy, cw, 11.5, 0.55, true, lh: 1.18); cy += whyH + gapV }
                    _ = wrapped(it.text, cx, cy, cw, 12.5, 0.95, true, lh: 1.18)
                    cy += txtH
                    if let p = pr {
                        let ptxt = p.text
                        chip("Copy prompt", cx, cy + gapV, draw) { self.copyText(ptxt, "prompt") }
                    }
                }
                y += h + 14
            }
        }
        for b in snap.branches where b.kind == "cpd" {
            any = true
            let subjH: CGFloat = b.subject.isEmpty ? 0 : wrapped(b.subject, 0, 0, cw, 12, 0.6, false, lh: 1.18)
            var h: CGFloat = 14 + 16 + 8
            if subjH > 0 { h += subjH + 8 }
            h += 28 + 14
            if draw {
                surface(NSRect(x: pad, y: y, width: w - 2 * pad, height: h), 16, 0.10, 0.04)
                accentBar(NSRect(x: pad, y: y, width: w - 2 * pad, height: h), color("skipped"))
                var cy = y + 14
                cutText(b.name, cx, cy, 13, true, 1, cw - 100)
                text("ready for cpd", 0, cy + 1, 11.5, true, 1, true, right: w - pad - 16, c: tcolor("skipped"))
                cy += 16 + 8
                if subjH > 0 { _ = wrapped(b.subject, cx, cy, cw, 12, 0.6, true, lh: 1.18); cy += subjH + 8 }
                chip("Copy cpd", cx, cy, draw) { self.runCpd() }
            }
            y += h + 14
        }
        if !any { text("Nothing is waiting on you", pad, y, 12, false, 0.6, draw); y += 24 }
        else {
            // cpd explainer with the one filled button; the count is the number of steps that only cpd unblocks.
            let txt = cpdBlocked > 0 ? "= commit + push + deploy. One word from you unblocks the \(cpdBlocked) step\(cpdBlocked == 1 ? "" : "s") above." : "= commit + push + deploy. One word from you pushes and deploys."
            let bw = chipWidth("Copy cpd", "", 12)
            let tw = w - 2 * pad - 32 - bw - 12
            let parts: [(String, Bool, CGFloat)] = [("cpd", true, 1), (" " + txt, false, 0.7)]
            let th = richLine(parts, 0, 0, tw, 12, false)
            let h: CGFloat = max(th, 32) + 28
            if draw {
                ov(0.06).setFill()
                NSBezierPath(roundedRect: NSRect(x: pad, y: y, width: w - 2 * pad, height: h), xRadius: 14, yRadius: 14).fill()
                _ = richLine(parts, pad + 16, y + 14 + (max(th, 32) - th) / 2, tw, 12, true)
                chip("Copy cpd", 0, y + (h - 32) / 2, filled: true, h: 32, right: w - pad - 16, true) { self.runCpd() }
            }
            y += h + 16
        }
        return y
    }

    // ---------- Activity ----------
    func renderActivity(_ w: CGFloat, _ y0: CGFloat, _ draw: Bool) -> CGFloat {
        let pad: CGFloat = 20
        var y = y0
        if snap.summary.isEmpty { text("No activity data yet", pad, y, 12, false, 0.6, draw); return y + 24 }
        caps("Last 24 h", pad, y, 10.5, 0.1, 0.5, draw)
        y += 13 + 16
        if snap.act.count == 5 {
            let keys: [(String, String)] = [("added", "doing"), ("closed", "done"), ("skipped", "skipped"), ("blocked", "blocked")]
            let tgap: CGFloat = 10
            let tw = (w - 2 * pad - 3 * tgap) / 4
            for (i, t) in keys.enumerated() {
                let tx = pad + CGFloat(i) * (tw + tgap)
                if draw {
                    surface(NSRect(x: tx, y: y, width: tw, height: 68), 14, 0.10, 0.04)
                    text("\(snap.act[i])", tx + 14, y + 12, 24, true, 1, true, c: tcolor(t.1))
                    text(t.0, tx + 14, y + 12 + 29 + 2, 11, false, 0.55, true)
                }
            }
            y += 68 + 16
            text("Average step: \(snap.act[4]) min", pad, y, 12, false, 0.55, draw)
            y += 15 + 16
        } else {
            y += wrapped(snap.summary, pad, y, w - 2 * pad, 12, 0.7, draw) + 16
        }
        caps("Slowest steps", pad, y, 10.5, 0.1, 0.5, draw)
        y += 13 + 16
        for r in snap.slowRows where r.count == 3 {
            text("\(r[0]) m", pad, y, 12, false, 0.4, draw)
            y += richLine([(r[1], true, 1), (" \u{00B7} " + r[2], false, 0.7)], pad + 50, y, w - 2 * pad - 50, 12, draw) + 8
        }
        y += 8
        caps("What changed", pad, y, 10.5, 0.1, 0.5, draw)
        y += 13 + 16
        for r in snap.changeRows.prefix(12) where r.count == 4 {
            text(r[0], pad, y, 12, false, 0.4, draw)
            y += richLine([(r[1] + " ", false, 0.7), (r[2], true, 1), (" " + r[3], false, 0.7)], pad + 50, y, w - 2 * pad - 50, 12, draw) + 8
        }
        return y + 8
    }

    // ---------- Pipeline ----------
    func renderPipeline(_ w: CGFloat, _ y0: CGFloat, _ draw: Bool) -> CGFloat {
        let pad: CGFloat = 20
        var y = y0
        var stages: [(String, String, String)] = []
        let devDone = snap.cards.first.map { $0.done == $0.total } ?? false
        stages.append(("Development", devDone ? "done" : "doing", snap.cards.first.map { "\($0.task) \u{00B7} \($0.done)/\($0.total)" } ?? ""))
        let cpdN2 = snap.branches.filter { $0.kind == "cpd" }.count
        stages.append(("Waiting for cpd", cpdN2 > 0 ? "doing" : "done", cpdN2 > 0 ? "\(cpdN2) branch\(cpdN2 == 1 ? "" : "es") not pushed" : "nothing queued"))
        for st in snap.pipeline {
            let m = ["ok": "done", "running": "doing", "fail": "blocked"][st.state] ?? "todo"
            stages.append((st.stage, m, st.detail))
        }
        let rowH: CGFloat = 60
        for (idx, (name, st, detail)) in stages.enumerated() {
            let url: String = snap.pipeline.first(where: { $0.stage == name })?.url ?? ""
            let target: () -> Void = {
                if name == "Development" { self.tab = 0; self.onChange() }
                else if name == "Waiting for cpd" { self.tab = 2; self.onChange() }
                else if let u = URL(string: url), !url.isEmpty { NSWorkspace.shared.open(u) }
            }
            if draw {
                let r = NSRect(x: pad, y: y, width: w - 2 * pad, height: rowH)
                hits.append(Hit(rect: r, action: target))
                surface(r, 16, 0.08, 0.03)
                if st == "blocked" {
                    leftEdge(r, 16, color("blocked"))
                }
                let dot = NSRect(x: pad + 16, y: y + rowH / 2 - 6, width: 12, height: 12)
                if darkTheme && (st == "doing" || st == "blocked") {
                    color(st).withAlphaComponent(0.25).setFill()
                    NSBezierPath(ovalIn: dot.insetBy(dx: -4, dy: -4)).fill()
                }
                color(st).setFill()
                NSBezierPath(ovalIn: dot).fill()
            }
            text(name, pad + 42, y + 14, 13, true, 1, draw)
            if !detail.isEmpty { text(detail, pad + 42, y + 14 + 16 + 2, 11.5, false, 0.55, draw) }
            var right = statusName(st)
            if !url.isEmpty && (st == "done" || st == "blocked") { right += " \u{00B7} Open \u{2197}" }
            text(right, 0, y + rowH / 2 - 7, 11.5, true, 1, draw, right: w - pad - 16, c: tcolor(st))
            y += rowH
            if idx < stages.count - 1 {
                if draw {
                    ov(0.18).setFill()
                    NSBezierPath(roundedRect: NSRect(x: pad + 23, y: y, width: 2, height: 14), xRadius: 1, yRadius: 1).fill()
                }
                y += 14
            }
        }
        return y + 16
    }

    /// time of the last scroll: animation ticks stay quiet while the owner scrolls, so the shimmer never competes with scrolling (R.147)
    var lastScrollAt = Date.distantPast
    override func scrollWheel(with event: NSEvent) {
        lastScrollAt = Date()
        let maxScroll = max(0, contentHeight - bounds.height)
        scrollY = min(max(0, scrollY - event.scrollingDeltaY), maxScroll)
        scrollOnly = true
        needsDisplay = true
    }

    override func mouseDown(with event: NSEvent) {
        var p = convert(event.locationInWindow, from: nil)
        p.y += scrollY
        for h in hits.reversed() where h.rect.contains(p) { h.action(); return }
        dragMouse = NSEvent.mouseLocation
        dragOrigin = window?.frame.origin
    }

    var dragMouse: NSPoint?
    var dragOrigin: NSPoint?
    override func mouseDragged(with event: NSEvent) {
        guard let m0 = dragMouse, let o0 = dragOrigin, let w = window else { return }
        let m = NSEvent.mouseLocation
        w.setFrameOrigin(NSPoint(x: o0.x + m.x - m0.x, y: o0.y + m.y - m0.y))
    }

    override func mouseUp(with event: NSEvent) {
        guard dragMouse != nil, let w = window else { return }
        dragMouse = nil
        if let o = dragOrigin, abs(w.frame.origin.x - o.x) + abs(w.frame.origin.y - o.y) > 3 {
            saveAnchor(NSPoint(x: w.frame.maxX, y: w.frame.minY))
            onChange()
        }
        dragOrigin = nil
    }

    /// Layout guard (owner 00:35): texts that overlap each other are listed in ~/.devflow/shots/overlap.txt on every frame of a self-shot ("0 overlaps" = clean).
    func writeOverlapReport() {
        var found: [String] = []
        let t = frameText
        for i in 0..<t.count {
            for j in (i + 1)..<max(i + 1, t.count) {
                let a = t[i], b = t[j]
                let ix = a.0.intersection(b.0)
                if ix.isNull || ix.width < 3 || ix.height < 4 { continue }
                if a.0 == b.0 && a.1 == b.1 { continue }
                found.append("\(a.1.prefix(40)) <> \(b.1.prefix(40)) @ y=\(Int(ix.minY))")
            }
        }
        let body = "\(found.count) overlaps\n" + found.prefix(40).joined(separator: "\n") + "\n"
        let path = NSHomeDirectory() + "/.devflow/shots/overlap.txt"
        if (try? String(contentsOfFile: path, encoding: .utf8)) != body { try? body.write(toFile: path, atomically: true, encoding: .utf8) }
    }
    /// A band of the content (three screens tall) rendered once; scrolling inside it costs one image blit. nil when the band cannot be used (the caller renders directly).
    func bandImage() -> NSImage? {
        if let b = band, bandW == bounds.width, scrollY >= bandTop, scrollY + bounds.height <= bandTop + bandH { return b }
        let h = bounds.height
        let top = max(0, scrollY - h * 2)
        let bh = min(max(h, contentHeight - top), h * 5)
        guard bh > 0, bounds.width > 0 else { return nil }
        let img = NSImage(size: NSSize(width: bounds.width, height: bh))
        img.lockFocusFlipped(true)
        let cg = NSGraphicsContext.current?.cgContext
        cg?.translateBy(x: 0, y: -top)
        cullTop = top; cullH = bh
        cutTips = []; animRects = []; detailRect = .zero; frameText = []
        let ch = render(bounds.width, true)
        cullTop = nil; cullH = nil
        img.unlockFocus()
        contentHeight = ch
        band = img; bandTop = top; bandH = bh; bandW = bounds.width
        if scrollY < bandTop || scrollY + h > bandTop + bandH + 0.5 { band = nil; return nil }
        return img
    }

    override func draw(_ dirtyRect: NSRect) {
        let radius: CGFloat = collapsed ? 18 : 22
        let path = NSBezierPath(roundedRect: bounds.insetBy(dx: 0.75, dy: 0.75), xRadius: radius, yRadius: radius)
        let deep = darkTheme ? NSColor(srgbRed: 0.10, green: 0.04, blue: 0.22, alpha: 1) : NSColor(srgbRed: 1.0, green: 0.93, blue: 0.84, alpha: 0.98)
        let top = darkTheme ? panelBg() : NSColor(srgbRed: 1.0, green: 0.98, blue: 0.94, alpha: 0.98)
        if let g = NSGradient(starting: top, ending: deep) { g.draw(in: path, angle: 90) } else { panelBg().setFill(); path.fill() }
        if !collapsed {
            // Soft glow in the top corner, as in the design (purple at night, amber by day).
            NSGraphicsContext.saveGraphicsState()
            path.addClip()
            let gc = darkTheme ? NSColor(srgbRed: 0.478, green: 0.337, blue: 0.831, alpha: 0.38) : NSColor(srgbRed: 0.902, green: 0.58, blue: 0.102, alpha: 0.25)
            let cxg: CGFloat = darkTheme ? 100 : bounds.width - 100
            if let g = NSGradient(starting: gc, ending: gc.withAlphaComponent(0)) { g.draw(fromCenter: NSPoint(x: cxg, y: 30), radius: 0, toCenter: NSPoint(x: cxg, y: 30), radius: 190, options: []) }
            NSGraphicsContext.restoreGraphicsState()
        }
        // owner 01.12 (R.236): the mini pill is tinted by the current state, fill and border, as the cards are
        var edge = accent().withAlphaComponent(0.9)
        if collapsed, let c = cur {
            let sc = miniState(c).2
            sc.withAlphaComponent(darkTheme ? 0.16 : 0.12).setFill()
            path.fill()
            edge = sc.withAlphaComponent(0.85)
        }
        edge.setStroke()
        path.lineWidth = 1.5
        path.stroke()
        NSGraphicsContext.current?.cgContext.translateBy(x: 0, y: -scrollY)
        cutTips = []
        animRects = []
        detailRect = .zero
        frameText = []
        let perfT0 = CFAbsoluteTimeGetCurrent()
        if scrollOnly && !composer && !collapsed, let img = bandImage() {
            // scroll tick: blit the cached band; hits, squares and tooltips keep the geometry of the render that built it
            img.draw(in: NSRect(x: 0, y: bandTop, width: bounds.width, height: bandH), from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
            Perf.blit.append(Perf.ms(perfT0))
        } else {
            band = nil
            contentHeight = render(bounds.width, true)
            Perf.full.append(Perf.ms(perfT0))
        }
        scrollOnly = false
        if shotOpen { writeOverlapReport() }
        if pendingScroll && selected == nil { pendingScroll = false }
        if pendingScroll, detailRect != .zero {
            pendingScroll = false
            let top = detailRect.minY - 70
            let bottom = detailRect.maxY + 16 - bounds.height
            scrollY = min(max(0, min(top, max(bottom, 0))), max(0, contentHeight - bounds.height))
            needsDisplay = true
        }
        if composer { hover = nil; hoverRect = .zero; drawComposer() } else if let f = field, !f.isHidden { f.isHidden = true }
        if !toast.isEmpty && !collapsed {
            let bh = toastHeight(bounds.width - 28 + 28)
            drawToast(NSRect(x: 14, y: scrollY + bounds.height - bh - 12, width: bounds.width - 28, height: bh))
        }
        if hoverHit != .zero {
            ov(0.13).setFill()
            NSBezierPath(roundedRect: hoverHit, xRadius: 6, yRadius: 6).fill()
        }
        if let it = hover {
            // hover is the short version; the full text opens on click (owner 29.11)
            var why = explain(it); if why.count > 90 { why = String(why.prefix(90)) + "\u{2026}" }
            why += "  Click for details."
            let tw: CGFloat = 300
            let h1 = wrapped(it.text, 0, 0, tw - 32, 12.5, 0.95, false)
            let h2 = wrapped(why, 0, 0, tw - 32, 12, 0.62, false)
            let hh = 14 + 20 + h1 + 8 + h2 + 14
            let bx = min(max(8, hoverRect.midX - tw / 2), bounds.width - tw - 8)
            var by = hoverRect.maxY + 6
            if by + hh > contentHeight + 4 && hoverRect.minY - hh - 6 > 0 { by = hoverRect.minY - hh - 6 }
            let box = NSRect(x: bx, y: by, width: tw, height: hh)
            tipBg().setFill()
            let bp = NSBezierPath(roundedRect: box, xRadius: 14, yRadius: 14); bp.fill()
            NSColor(srgbRed: 0.63, green: 0.51, blue: 0.94, alpha: 0.5).setStroke(); bp.lineWidth = 1; bp.stroke()
            colorOf(it).setFill()
            NSBezierPath(roundedRect: NSRect(x: bx + 16, y: by + 17, width: 9, height: 9), xRadius: 3, yRadius: 3).fill()
            text("\(it.id) \u{00B7} \(statusLabel(it))", bx + 32, by + 14, 12.5, true, 1, true, c: colorOf(it).blended(withFraction: 0.3, of: NSColor.white) ?? colorOf(it))
            _ = wrapped(it.text, bx + 16, by + 38, tw - 32, 12.5, 0.95, true)
            _ = wrapped(why, bx + 16, by + 38 + h1 + 8, tw - 32, 12, 0.62, true)
        } else if let ch = cutHover {
            let tw: CGFloat = min(320, bounds.width - 16)
            let hh = wrapped(ch.1, 0, 0, tw - 24, 12.5, 0.95, false) + 24
            let bx = min(max(8, ch.0.midX - tw / 2), bounds.width - tw - 8)
            var by = ch.0.maxY + 6
            if by + hh > contentHeight + 4 && ch.0.minY - hh - 6 > 0 { by = ch.0.minY - hh - 6 }
            let box = NSRect(x: bx, y: by, width: tw, height: hh)
            tipBg().setFill()
            let bp = NSBezierPath(roundedRect: box, xRadius: 12, yRadius: 12); bp.fill()
            NSColor(srgbRed: 0.63, green: 0.51, blue: 0.94, alpha: 0.5).setStroke(); bp.lineWidth = 1; bp.stroke()
            _ = wrapped(ch.1, bx + 12, by + 12, tw - 24, 12.5, 0.95, true)
        }
    }

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        for a in trackingAreas { removeTrackingArea(a) }
        addTrackingArea(NSTrackingArea(rect: bounds, options: [.activeAlways, .mouseMoved, .mouseEnteredAndExited, .inVisibleRect], owner: self, userInfo: nil))
    }

    // QA channel (owner 29.11: every check has a screenshot): ~/.devflow/cmd holds "tab 2; hover R.53; shot" style commands.
    func runCommands(_ line: String) -> String {
        var log: [String] = []
        for raw in line.split(separator: ";") {
            let parts = raw.split(separator: " ").map(String.init)
            guard let c = parts.first else { continue }
            let arg = parts.count > 1 ? parts[1] : ""
            display()
            let maxScroll = max(0, contentHeight - bounds.height)
            switch c {
            case "tab": tab = Int(arg) ?? 0; moreOpen = false; scrollY = 0; hover = nil; hoverHit = .zero; log.append("tab \(tab)")
            case "wheel":
                // QA: scroll by N like a wheel tick, so the band cache path is the one that draws the picture
                scrollY = min(maxScroll, max(0, scrollY + CGFloat(Double(arg) ?? 0)))
                scrollOnly = true; display(); scrollOnly = true
                log.append("wheel \(Int(scrollY))")
            case "perf":
                // QA: 40 scroll ticks through the band cache, then 40 through the full layout; the timings come back in the command log (owner 01.12, R.246)
                var bl: [Double] = [], fl: [Double] = []
                scrollY = 0
                for _ in 0..<40 {
                    scrollY = min(maxScroll, scrollY + 60); scrollOnly = true
                    let t0 = CFAbsoluteTimeGetCurrent(); display(); bl.append(Perf.ms(t0))
                }
                for _ in 0..<40 {
                    scrollY = max(0, scrollY - 60); scrollOnly = false; band = nil
                    let t0 = CFAbsoluteTimeGetCurrent(); display(); fl.append(Perf.ms(t0))
                }
                scrollOnly = false
                log.append("perf " + Perf.line("band-ticks", bl) + " " + Perf.line("full-ticks", fl) + " contentHeight=\(Int(contentHeight))")
            case "keep": autoOffAt = nil; log.append("keep")
            case "scroll": scrollY = arg == "bottom" ? maxScroll : min(maxScroll, CGFloat(Double(arg) ?? 0)); log.append("scroll \(Int(scrollY))")
            case "loadpreview": loadPreview = arg == "off" ? -1 : (Int(arg) ?? 0); onChange(); log.append("loadpreview \(loadPreview)")
            case "mode": setMode(arg == "bento"); display(); log.append("mode \(bentoMode ? "bento" : "full")")
            case "answered": answeredOpen = arg != "off"; onChange(); log.append("answered \(answeredOpen ? "open" : "closed")")
            case "unhover": hover = nil; hoverHit = .zero; hoverRect = .zero; log.append("unhover")
            case "hover", "click":
                if let sq = squares.first(where: { $0.1.id == arg }) {
                    scrollY = min(maxScroll, max(0, sq.0.midY - bounds.height / 2))
                    if c == "hover" { hover = sq.1; hoverRect = sq.0; hoverHit = sq.0; log.append("hover \(arg)") }
                    else if let h = hits.last(where: { $0.rect.contains(NSPoint(x: sq.0.midX, y: sq.0.midY)) }) { h.action(); log.append("click \(arg)") }
                    else { log.append("no hit \(arg)") }
                } else { log.append("no square \(arg) on tab \(tab)") }
            case "cuttip":
                // QA hook: hover the Nth text that was cut with an ellipsis (a real mouse move cannot be scripted from here)
                let n = Int(arg) ?? 0
                if n < cutTips.count {
                    let ct = cutTips[n]
                    scrollY = min(maxScroll, max(0, ct.0.midY - bounds.height / 2))
                    cutHover = ct; hover = nil; hoverHit = .zero
                    log.append("cuttip \(n) of \(cutTips.count)")
                } else { log.append("no cut text \(n) (have \(cutTips.count))") }
            case "tap":
                // viewport point in points (screenshot pixels / 2), the same path a real click takes
                let tx = CGFloat(Double(parts.count > 1 ? parts[1] : "") ?? 0), ty = CGFloat(Double(parts.count > 2 ? parts[2] : "") ?? 0)
                let tp = NSPoint(x: tx, y: ty + scrollY)
                if let h = hits.last(where: { $0.rect.contains(tp) }) { h.action(); log.append("tap \(Int(tx)),\(Int(ty))") } else { log.append("no hit at \(Int(tx)),\(Int(ty))") }
            case "frames":
                let n = max(1, min(24, Int(arg) ?? 4))
                let gap = max(0.1, min(2.0, (Double(parts.count > 2 ? parts[2] : "") ?? 250) / 1000))
                let dir = NSHomeDirectory() + "/.devflow/shots/frames"
                try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
                for k in 0..<n {
                    DispatchQueue.main.asyncAfter(deadline: .now() + gap * Double(k)) { [weak self] in
                        guard let me = self, let rep = me.bitmapImageRepForCachingDisplay(in: me.bounds) else { return }
                        me.cacheDisplay(in: me.bounds, to: rep)
                        if let d = rep.representation(using: .png, properties: [:]) { try? d.write(to: URL(fileURLWithPath: dir + "/f\(k).png")) }
                    }
                }
                log.append("frames \(n)")
            case "quit":
                // restart the widget: what follows "quit" in this line runs again right after the new process starts (cold-start QA)
                let rest = line.components(separatedBy: ";").drop(while: { !$0.contains("quit") }).dropFirst().joined(separator: ";")
                try? rest.write(toFile: NSHomeDirectory() + "/.devflow/boot-cmd", atomically: true, encoding: .utf8)
                relaunchSelf()
            case "expand":
                // QA: open the panel from the collapsed strip without needing the shot-on flag first (the flag is also written, so it stays open for later commands)
                try? FileManager.default.createDirectory(atPath: NSHomeDirectory() + "/.devflow", withIntermediateDirectories: true)
                try? "".write(toFile: NSHomeDirectory() + "/.devflow/shot-on", atomically: true, encoding: .utf8)
                shotOpen = true; onChange(); display()
                log.append("expand")
            case "sweep":
                // QA: one picture per mode x tab into ~/.devflow/shots/sweep/<mode>-t<N>.png, then the previous mode and tab come back
                let dir = NSHomeDirectory() + "/.devflow/shots/sweep"
                try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
                let keepMode = bentoMode, keepTab = tab, keepScroll = scrollY
                var n = 0
                for bento in [false, true] {
                    setMode(bento)
                    for t in 0...6 {
                        tab = t; moreOpen = false; scrollY = 0; hover = nil; hoverHit = .zero
                        display()
                        if let rep = bitmapImageRepForCachingDisplay(in: bounds) {
                            cacheDisplay(in: bounds, to: rep)
                            if let d = rep.representation(using: .png, properties: [:]) { try? d.write(to: URL(fileURLWithPath: dir + "/\(bento ? "bento" : "full")-t\(t).png")); n += 1 }
                        }
                    }
                }
                setMode(keepMode); tab = keepTab; scrollY = keepScroll
                display()
                log.append("sweep \(n) pictures")
            case "off":
                // QA is over: drop the flag so the panel goes back to its normal collapsed view
                try? FileManager.default.removeItem(atPath: NSHomeDirectory() + "/.devflow/shot-on")
                shotOpen = false; scrollY = 0; hover = nil; hoverHit = .zero; selected = nil; loadPreview = -1; answeredOpen = false
                onChange()
                log.append("off: collapsed view restored")
            case "shot":
                // picture taken at this moment (before a later "off" collapses the panel): ~/.devflow/shots/shot.png
                try? FileManager.default.createDirectory(atPath: NSHomeDirectory() + "/.devflow/shots", withIntermediateDirectories: true)
                display()
                if let rep = bitmapImageRepForCachingDisplay(in: bounds) {
                    cacheDisplay(in: bounds, to: rep)
                    if let d = rep.representation(using: .png, properties: [:]) { try? d.write(to: URL(fileURLWithPath: NSHomeDirectory() + "/.devflow/shots/shot.png")) }
                }
                log.append("shot")
            default: log.append("unknown \(c)")
            }
            needsDisplay = true
        }
        display()
        return log.joined(separator: " | ")
    }

    override func mouseMoved(with event: NSEvent) {
        // measured on the Mac (R.246): a hover redraw during a scroll is a full render (~57 ms) that also drops the band cache, so hover waits until the scroll settles
        if Date().timeIntervalSince(lastScrollAt) < 0.3 { return }
        var p = convert(event.locationInWindow, from: nil)
        p.y += scrollY
        var over = hits.last { $0.rect.contains(p) }?.rect ?? .zero
        // The sheet sits above everything: the dimmed backdrop is not a hover target and nothing under it reacts.
        if composer && over.width >= bounds.width - 1 { over = .zero }
        if over != hoverHit {
            hoverHit = over
            if over == .zero { NSCursor.arrow.set() } else { NSCursor.pointingHand.set() }
            needsDisplay = true
        }
        let cutFound = composer ? nil : cutTips.last { $0.0.contains(p) }
        if cutFound?.1 != cutHover?.1 { cutHover = cutFound; needsDisplay = true }
        let found = composer ? nil : squares.first { $0.0.contains(p) }
        if found?.1.id != hover?.id || (found == nil) != (hover == nil) {
            hover = found?.1
            hoverRect = found?.0 ?? .zero
            needsDisplay = true
        }
    }

    var onRefresh: () -> Void = {}
    override func mouseEntered(with event: NSEvent) {
        forceLive = true
        onRefresh()
        if !hovering { hovering = true; onChange() }
    }

    override func mouseExited(with event: NSEvent) {
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) {
            if let f = self.window?.frame, f.contains(NSEvent.mouseLocation) { return }
            if self.hovering { self.hovering = false; self.onChange() }
        }
        cutHover = nil
        if hover != nil || hoverHit != .zero { hover = nil; hoverHit = .zero; NSCursor.arrow.set(); needsDisplay = true }
    }
}

/// Energy (owner 04.12: the widget drained the battery and heated the Mac). Every repeating timer goes through here: a generous tolerance lets macOS coalesce wake-ups (Apple "Energy Efficiency Guide": timer coalescing), and the timer runs in .common modes only once.
@discardableResult
func energyTimer(_ interval: TimeInterval, _ block: @escaping (Timer) -> Void) -> Timer {
    let t = Timer(timeInterval: interval, repeats: true, block: block)
    t.tolerance = max(0.1, interval * 0.5)
    RunLoop.main.add(t, forMode: .common)
    return t
}

/// Restart on purpose without launchd: a detached shell opens the app again a second after this process is gone. There is no KeepAlive job any more, so Force Quit, "Quit" and Claude closing really end the widget (owner 04.12).
func relaunchSelf() -> Never {
    let p = Process()
    p.executableURL = URL(fileURLWithPath: "/bin/sh")
    p.arguments = ["-c", "sleep 1; open -g -a \"Progress Widget\""]
    try? p.run()
    exit(0)
}

/// True while the Claude desktop app is running: the widget exists only for it, so it quits when Claude does.
func claudeAppRunning() -> Bool {
    NSWorkspace.shared.runningApplications.contains { a in
        let id = (a.bundleIdentifier ?? "").lowercased()
        let name = (a.localizedName ?? "").lowercased()
        return id.contains("anthropic") || id.contains("claude") || name.contains("claude")
    }
}

/// Main-thread heartbeat: launchd restarts a crashed widget but never a hung one, so a background thread restarts the process when the UI thread has been silent for five minutes (owner 29.11: widget froze; 04.12: slow check, no 1 s heartbeat).
final class MainBeat {
    static let lock = NSLock()
    static var last = Date()
    static func touch() { lock.lock(); last = Date(); lock.unlock() }
    static func age() -> TimeInterval { lock.lock(); defer { lock.unlock() }; return Date().timeIntervalSince(last) }
}

final class App: NSObject {
    var lastDark: Bool = systemIsDark()
    let width: CGFloat = 460
    let view = WidgetView()
    let panel: NSPanel

    override init() {
        panel = KeyPanel(contentRect: NSRect(x: 0, y: 0, width: 460, height: 120),
                        styleMask: [.borderless, .nonactivatingPanel],
                        backing: .buffered, defer: false)
        super.init()
        panel.level = .statusBar
        panel.isFloatingPanel = true
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = true
        panel.acceptsMouseMovedEvents = true
        panel.hidesOnDeactivate = false
        panel.isMovableByWindowBackground = false
        panel.contentView = view
        view.onChange = { [weak self] in self?.place() }
        view.onRefresh = { [weak self] in self?.refresh() }
        // Design QA: while ~/.devflow/shot-on exists, the panel writes its own picture to ~/.devflow/shots/widget.png every 3 s
        energyTimer(5) { [weak self] _ in
            guard let me = self else { return }
            // the flag keeps the panel expanded only while it is fresh (touched in the last 20 min); a forgotten flag is removed so the collapsed widget always works
            let flag = NSHomeDirectory() + "/.devflow/shot-on"
            var on = false
            var flagFresh: TimeInterval = 1e9   // periodic full-panel pictures stop 3 min after the flag was written (R.149: a forgotten "auto" froze the widget every 20 s)
            if let at = try? FileManager.default.attributesOfItem(atPath: flag), let mt = at[.modificationDate] as? Date {
                flagFresh = Date().timeIntervalSince(mt)
                if Date().timeIntervalSince(mt) < 20 * 60 { on = true } else { try? FileManager.default.removeItem(atPath: flag) }
            }
            if on != me.view.shotOpen { me.view.shotOpen = on; me.place() }
            let v = me.view
            // two full-size pictures on the UI thread freeze the widget: at most one pair every 20 s (owner 29.11)
            let flagText = (try? String(contentsOfFile: flag, encoding: .utf8)) ?? ""
            // periodic pictures only when the flag says "auto": a plain flag just keeps the panel open for the command channel
            guard on, flagText.hasPrefix("auto"), flagFresh < 180, Date().timeIntervalSince(me.lastShot) >= 20, let rep = v.bitmapImageRepForCachingDisplay(in: v.bounds) else { return }
            me.lastShot = Date()
            let keepScroll = v.scrollY
            v.scrollY = 0
            v.cacheDisplay(in: v.bounds, to: rep)
            v.scrollY = keepScroll
            // second picture: the end of the scroll (footer with counters, Pin, Day)
            v.scrollY = max(0, v.contentHeight - v.bounds.height)
            if let rep2 = v.bitmapImageRepForCachingDisplay(in: v.bounds) {
                v.cacheDisplay(in: v.bounds, to: rep2)
                if let d2 = rep2.representation(using: .png, properties: [:]) { try? d2.write(to: URL(fileURLWithPath: NSHomeDirectory() + "/.devflow/shots/widget-bottom.png")) }
            }
            v.scrollY = keepScroll
            let dir = NSHomeDirectory() + "/.devflow/shots"
            try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
            if let d = rep.representation(using: .png, properties: [:]) { try? d.write(to: URL(fileURLWithPath: dir + "/widget.png")) }
        }
        // App Nap stays ON (owner 04.12: no activity assertion): macOS may slow an occluded widget, that is the point. The heartbeat is touched by the 2 s refresh timer; a hung main thread is restarted after five quiet minutes.
        Thread.detachNewThread {
            while true {
                Thread.sleep(forTimeInterval: 60)
                if MainBeat.age() > 300 { relaunchSelf() }
            }
        }
        // the widget lives only while the Claude app does: the moment one quits, check again a few seconds later and end this process if none is left
        NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.didTerminateApplicationNotification, object: nil, queue: .main) { _ in
            DispatchQueue.main.asyncAfter(deadline: .now() + 5) { if !claudeAppRunning() { exit(0) } }
        }
        // cold-start QA: commands left by "quit" run as soon as the new process is up, so the loading screen can be photographed
        if let boot = try? String(contentsOfFile: NSHomeDirectory() + "/.devflow/boot-cmd", encoding: .utf8) {
            try? FileManager.default.removeItem(atPath: NSHomeDirectory() + "/.devflow/boot-cmd")
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { [weak self] in
                guard let me = self else { return }
                _ = me.view.runCommands(boot.trimmingCharacters(in: .whitespacesAndNewlines))
            }
        }
        // QA channel: a command file is consumed once a second and answered with a picture of the panel in its new state
        energyTimer(2) { [weak self] _ in
            guard let me = self else { return }
            // R.244: a QA session ends by itself, the panel goes back to the mini pill unless the last command line said "keep"
            if let t = me.view.autoOffAt, Date() > t { me.view.autoOffAt = nil; _ = me.view.runCommands("off") }
            let path = NSHomeDirectory() + "/.devflow/cmd"
            guard let raw = try? String(contentsOfFile: path, encoding: .utf8) else { return }
            try? FileManager.default.removeItem(atPath: path)
            let v = me.view
            let res = v.runCommands(raw.trimmingCharacters(in: .whitespacesAndNewlines))
            let wordsOf = raw.split(whereSeparator: { " ;\n".contains($0) }).map(String.init)
            if wordsOf.contains("off") { v.autoOffAt = nil } else if !wordsOf.contains("keep") && (wordsOf.contains("expand") || wordsOf.contains("shot")) { v.autoOffAt = Date().addingTimeInterval(45) }
            let dir = NSHomeDirectory() + "/.devflow/shots"
            try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
            if let rep = v.bitmapImageRepForCachingDisplay(in: v.bounds) {
                v.cacheDisplay(in: v.bounds, to: rep)
                if let d = rep.representation(using: .png, properties: [:]) { try? d.write(to: URL(fileURLWithPath: dir + "/cmd.png")) }
            }
            try? "\(Int(Date().timeIntervalSince1970)) \(res)".write(toFile: dir + "/cmd.txt", atomically: true, encoding: .utf8)
        }
        for name in [NSWorkspace.didActivateApplicationNotification, NSWorkspace.activeSpaceDidChangeNotification] {
            NSWorkspace.shared.notificationCenter.addObserver(self, selector: #selector(frontChanged), name: name, object: nil)
        }
        frontChanged()
        refresh()
        energyTimer(2) { _ in   // owner 30.11: live on the fly, a fetch every 2 s (was 4)
            MainBeat.touch()
            self.beats += 1
            // a widget with no Claude app behind it quits (owner 04.12): checked about every 30 s, two misses in a row, never in the first minute
            if self.beats % 15 == 0 && self.beats > 30 {
                if claudeAppRunning() { self.claudeMisses = 0 } else { self.claudeMisses += 1; if self.claudeMisses >= 2 { exit(0) } }
            }
            // follow the macOS appearance (R.187): redraw when it flips on the owner's schedule
            let dark = systemIsDark()
            if dark != self.lastDark { self.lastDark = dark; self.view.needsDisplay = true }
            self.refresh(); self.frontChanged(); self.syncPulse()
        }
        syncPulse()
    }

    /// The pulse timer exists only while something animates on a visible panel (owner 04.12: a 10 Hz timer ran all day, even idle).
    func syncPulse() {
        let need = panel.isVisible && (!view.animRects.isEmpty || !loadFirstDone || !loadFailed.isEmpty || view.loadingNow || wasLoading)
        if need && pulseTimer == nil {
            pulseTimer = energyTimer(0.2) { [weak self] _ in self?.pulseStep() }
        } else if !need, let t = pulseTimer {
            t.invalidate(); pulseTimer = nil
        }
    }

    func pulseStep() {
        // a re-check shimmer redraws every 2nd tick (about 2.5 fps at the 0.2 s pulse): the full layout is redrawn each time and 30+ shimmering squares stalled the main thread (R.87)
        self.pulseTick += 1
        let calm = self.view.snap.cards.contains { $0.items.contains { $0.rechecking } }
        if calm && self.pulseTick % 2 != 0 { return }
        // measured on the Mac (R.246): one full layout of the open Full view takes ~108 ms, so 10 pulse repaints a second (now at most 5) kept the main thread busy and scroll events queued behind them; the open view pulses at 2 fps and rests for a second after any scroll
        let fullOpen = !self.view.collapsed && self.panel.isVisible
        if fullOpen && self.pulseTick % 3 != 0 { return }
        if fullOpen && Date().timeIntervalSince(self.view.lastScrollAt) < 1.0 { return }
        // the loading plaque grows and shrinks with its milestones: re-place the panel every tick while it shows (and once when it ends), otherwise it stays at a stale, cropped size
        let loadingNow = self.view.loadingNow
        if loadingNow || self.wasLoading { self.place() }
        self.wasLoading = loadingNow
        guard self.panel.isVisible else { return }
        if Date().timeIntervalSince(self.view.lastScrollAt) < 0.3 { return }
        // only the animated squares are repainted (R.142); a full repaint stays for the loading plaque, the start-up and a view that has not drawn yet
        if !self.view.animRects.isEmpty && loadFirstDone && loadFailed.isEmpty && !loadingNow {
            for r in self.view.animRects { self.view.setNeedsDisplay(r) }
        } else if !loadFirstDone || !loadFailed.isEmpty || loadingNow {
            self.view.needsDisplay = true
        }
    }

    @objc func frontChanged() {
        let app = NSWorkspace.shared.frontmostApplication
        let id = (app?.bundleIdentifier ?? "").lowercased()
        let name = (app?.localizedName ?? "").lowercased()
        let isClaude = id.contains("claude") || id.contains("anthropic") || name.contains("claude")
        let isSelf = app?.processIdentifier == ProcessInfo.processInfo.processIdentifier
        // With no Claude app running at all the widget is gone, even if it was the last thing the user touched.
        let claudeRunning: Bool = NSWorkspace.shared.runningApplications.contains { (a: NSRunningApplication) -> Bool in
            let rid: String = (a.bundleIdentifier ?? "").lowercased()
            let rname: String = (a.localizedName ?? "").lowercased()
            return rid.contains("anthropic") || rid.contains("claude") || rname == "claude"
        }
        // R.277: once the web widget runs, this app is only the transport (git feed + builder) and shows no panel of its own
        let webRunning: Bool = NSWorkspace.shared.runningApplications.contains { (a: NSRunningApplication) -> Bool in
            a.executableURL?.lastPathComponent == "web-widget"
        }
        if claudeRunning && (isClaude || isSelf) && !webRunning {
            panel.orderFrontRegardless()
            // Claude moved to another display or Space: follow it
            if let s = claudeScreen(), s.frame != lastScreenFrame { place() }
        } else { panel.orderOut(nil) }
    }

    /// The screen that holds Claude's window. NSScreen.main follows the key window of THIS app, and an accessory app has none, so it
    /// returned another display and the widget appeared over the browser on the wrong monitor (owner 02.12: "never over Claude").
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
    var lastScreenFrame = NSRect.zero

    func place() {
        guard let s = claudeScreen() ?? NSScreen.main else { return }
        lastScreenFrame = s.frame
        let f = s.visibleFrame
        let curW: CGFloat = view.collapsed ? view.collapsedWidth() : width
        let perfT0 = CFAbsoluteTimeGetCurrent()
        let total = view.render(curW, false)
        Perf.place.append(Perf.ms(perfT0))
        view.contentHeight = total
        let h = min(view.composer ? max(total, 340) : total, f.height - 40)
        view.scrollY = min(view.scrollY, max(0, total - h))
        var ox = f.maxX - curW - 16
        // default: top-right under the menu bar, so the widget never covers the chat composer at the bottom
        var oy = f.maxY - h - 16
        if let a = customAnchor {
            let full = NSScreen.screens.reduce(f) { $0.union($1.visibleFrame) }
            ox = min(max(full.minX, a.x - curW), full.maxX - curW)
            oy = min(max(full.minY, a.y), full.maxY - h)
        }
        panel.setFrame(NSRect(x: ox, y: oy, width: curW, height: h), display: true)
        view.needsDisplay = true
    }

    // macOS notifications for events (CI failed, new blocker, stall); the first load only records the baseline.
    var baseline: Set<String>? = nil
    func notify(_ title: String, _ body: String) {
        func esc(_ t: String) -> String { t.replacingOccurrences(of: "\\", with: "").replacingOccurrences(of: "\"", with: "'") }
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/usr/bin/osascript")
        p.arguments = ["-e", "display notification \"\(esc(body))\" with title \"\(esc(title))\""]
        p.standardError = Pipe()
        try? p.run()
    }
    func notifyChanges(_ s: Snapshot) {
        var marks = Set<String>()
        var texts: [String: (String, String)] = [:]
        if let bad = s.pipeline.first(where: { $0.state == "fail" }) { marks.insert("ci:\(bad.detail)"); texts["ci:\(bad.detail)"] = ("CI failed", "\(bad.stage) \(bad.detail)") }
        if s.stalled { marks.insert("stall:\(Int(s.lastMove))"); texts["stall:\(Int(s.lastMove))"] = ("No progress", "Work is stalled for over \(s.stallMin) min") }
        for c in s.cards {
            for it in c.items {
                if it.status == "blocked" { marks.insert("blk:\(c.task):\(it.id)"); texts["blk:\(c.task):\(it.id)"] = ("Blocked: \(c.task) \(it.id)", it.why) }
                if it.status == "done" && !it.stale && !it.reverify { marks.insert("done:\(c.task):\(it.id)") }
            }
        }
        if let before = baseline {
            for m in marks.subtracting(before) {
                if let t = texts[m] { notify(t.0, t.1) }
            }
        }
        baseline = marks
    }

    var refreshing = false
    var launched = false
    var lastShot = Date.distantPast
    var pulseTimer: Timer? = nil
    var beats = 0
    var claudeMisses = 0
    var pulseTick = 0
    var wasLoading = false
    func refresh() {
        if refreshing { return }
        refreshing = true
        Perf.refreshes += 1
        Perf.flush()
        let fast = !launched
        launched = true
        DispatchQueue.global().async {
            let s = loadSnapshot(fast: fast)
            checkForUpdate()
            DispatchQueue.main.async {
                if let newest = s.cards.first, newest.source != self.view.followed {
                    // Another chat became the active one: follow it (card, details box, tabs reset).
                    let first = self.view.followed.isEmpty
                    self.view.followed = newest.source
                    if !first { self.view.cardIdx = 0; self.view.selected = nil; self.view.tab = 0 }
                }
                self.notifyChanges(s)
                outboxLock.lock()
                let cutoff = Date().timeIntervalSince1970 * 1000 - 3 * 86400000
                outbox.removeAll { (o: QueueOp) -> Bool in o.ts < cutoff || (o.op == "na" && s.cards.contains { (c: Card) -> Bool in c.task == o.task && c.items.contains { (it: Item) -> Bool in it.id == o.item && (it.na || it.status != "skipped") } }) || (o.pushed && s.cards.contains { (c: Card) -> Bool in c.items.contains { (it: Item) -> Bool in it.cid == o.id } }) }
                let unsent = outbox.contains { !$0.pushed }
                saveOutbox()
                outboxLock.unlock()
                if unsent { flushOutbox { self.view.onChange() } }
                if snapUnchanged { self.refreshing = false; return }
                self.view.snap = s
                Perf.snaps += 1
                self.view.note = s.cards.isEmpty ? "No data (git fetch failed?)" : ""
                self.refreshing = false
                self.place()
                if fast { self.refresh() }   // the real fetch follows the instant local render
            }
        }
    }
}

/// Quit must always work (owner 05.12: Activity Monitor could not close the widget): SIGTERM/SIGINT/SIGHUP end the process from a background queue, so a busy or hung main thread cannot hold it open. SIGKILL (Force Quit) needs no help.
var signalSources: [DispatchSourceSignal] = []
for sig in [SIGTERM, SIGINT, SIGHUP] {
    signal(sig, SIG_IGN)
    let src = DispatchSource.makeSignalSource(signal: sig, queue: DispatchQueue.global(qos: .userInitiated))
    src.setEventHandler { exit(0) }
    src.resume()
    signalSources.append(src)
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let controller = App()
app.run()

extension WidgetView: NSTextFieldDelegate {
    func control(_ control: NSControl, textView: NSTextView, doCommandBy commandSelector: Selector) -> Bool {
        if commandSelector == #selector(NSResponder.insertNewline(_:)) { submitComposer(); return true }
        if commandSelector == #selector(NSResponder.cancelOperation(_:)) { closeComposer(); return true }
        return false
    }
    func controlTextDidChange(_ obj: Notification) { needsDisplay = true }
}
