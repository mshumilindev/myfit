import Cocoa

// devflow-widget-rev: 71
// Monotonic build number. Publishers and the self-updater never move to a lower one (stops another checkout rolling the widget back).
let widgetRev = 61
func revOf(_ src: String) -> Int {
    guard let r = src.range(of: "devflow-widget-rev: ") else { return 0 }
    return Int(src[r.upperBound...].prefix(while: { $0.isNumber })) ?? 0
}

struct Item { let id: String; let text: String; let status: String; let why: String; let evidence: String; let stage: String; let stale: Bool; var about = "" }
struct Card { let task: String; let pct: Int; let done: Int; let total: Int; let eta: String; let now: String; let items: [Item]; let at: Double; let source: String; let branch: String; var title = ""; var blurb = ""; var nextKind = ""; var nextLabel = ""; var nextPrompt = "" }
struct Branch { let name: String; let kind: String; let ahead: Int; let subject: String; let date: String; var blurb = "" }
struct Stage { let stage: String; let state: String; let detail: String; let url: String }
struct Prompt { let label: String; let text: String }
struct Snapshot { var cards: [Card] = []; var branches: [Branch] = []; var prompts: [Prompt] = []; var pipeline: [Stage] = []; var dashboard = ""; var repo = ""; var changes: [String] = []; var slowest: [String] = []; var summary = ""; var act: [Int] = []; var stalled = false; var stallMin = 15; var lastMove = 0.0; var project = ""; var logo = ""; var logoLight = "" }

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
    do { try p.run() } catch { return "" }
    let d = out.fileHandleForReading.readDataToEndOfFile()
    p.waitUntilExit()
    return String(data: d, encoding: .utf8) ?? ""
}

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
func loadSnapshot() -> Snapshot {
    _ = git(["fetch", "-q", "origin", "+refs/heads/wf-state:refs/remotes/origin/wf-state"])
    let names = git(["ls-tree", "--name-only", "refs/remotes/origin/wf-state", "wf/"]).split(separator: "\n")
    var snap = Snapshot()
    var newest = 0.0
    for n in names {
        let txt = git(["show", "refs/remotes/origin/wf-state:" + String(n)])
        guard let data = txt.data(using: .utf8),
              let o = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { continue }
        let at = (o["updatedAt"] as? NSNumber)?.doubleValue ?? 0
        let src = str(o["source"])
        for t in (o["tasks"] as? [[String: Any]]) ?? [] {
            let items = ((t["blocks"] as? [[String: Any]]) ?? []).map {
                Item(id: str($0["id"]), text: str($0["text"]), status: str($0["status"]), why: str($0["why"]), evidence: str($0["evidence"]), stage: str($0["stage"]), stale: ($0["stale"] as? Bool) ?? false, about: str($0["about"]))
            }
            snap.cards.append(Card(task: str(t["task"]), pct: num(t["pct"]), done: num(t["done"]), total: num(t["total"]),
                                   eta: str(t["eta"]), now: str(t["now"]), items: items, at: at, source: src, branch: str(t["branch"]), title: str(t["title"]), blurb: str(t["summary"]),
                                   nextKind: str((t["next"] as? [String: Any])?["kind"]), nextLabel: str((t["next"] as? [String: Any])?["label"]), nextPrompt: str((t["next"] as? [String: Any])?["prompt"])))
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
                snap.stallMin = num(ins["stallMinutes"])
                snap.lastMove = (ins["lastMoveAt"] as? NSNumber)?.doubleValue ?? 0
                if let se = ins["session"] as? [String: Any] {
                    snap.act = [num(se["added"]), num(se["done"]), num(se["skipped"]), num(se["blocked"]), num(se["avgMin"])]
                    snap.summary = "added \(num(se["added"])) \u{00B7} closed \(num(se["done"])) \u{00B7} skipped \(num(se["skipped"])) \u{00B7} blocked \(num(se["blocked"])) \u{00B7} avg \(num(se["avgMin"])) min"
                    snap.slowest = ((se["slowest"] as? [[String: Any]]) ?? []).map { "\(str($0["item"])) \u{00B7} \(num($0["min"])) min \u{00B7} \(str($0["text"]))" }
                }
                let fmt = DateFormatter(); fmt.dateFormat = "HH:mm"
                snap.changes = ((ins["changes"] as? [[String: Any]]) ?? []).map { c in
                    let d = Date(timeIntervalSince1970: ((c["ts"] as? NSNumber)?.doubleValue ?? 0) / 1000)
                    return "\(fmt.string(from: d)) \u{00B7} \(str(c["type"])) \(str(c["item"])) \(str(c["text"]))"
                }
            }
        }
    }
    snap.cards.sort { $0.at > $1.at }
    if !snap.project.isEmpty { projectNames[repo] = snap.project }
    // Two wordmarks when the project has them: white for the dark panel, dark ink for the day panel.
    let logoPath = (!darkTheme && !snap.logoLight.isEmpty) ? snap.logoLight : snap.logo
    if logoPath.isEmpty { currentLogo = nil }
    else {
        let data = gitData(["show", "refs/remotes/origin/wf-state:" + logoPath])
        currentLogo = data.isEmpty ? nil : NSImage(data: data)
    }
    if let live = liveBranches(force: forceLive) {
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
    // Same rule for rows that came from the snapshot or GitHub.
    snap.branches = snap.branches.map { (b: Branch) -> Branch in
        if b.kind == "stale" && (b.name.hasPrefix("work/") || b.name.hasPrefix("ready-for-cpd/")) {
            return Branch(name: b.name, kind: b.name.hasPrefix("work/") ? "dev" : "cpd", ahead: b.ahead, subject: b.subject, date: b.date, blurb: b.blurb)
        }
        return b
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

func checkForUpdate() {
    if Date().timeIntervalSince(lastUpdateCheck) < 120 { return }
    lastUpdateCheck = Date()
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
    exit(0) // launchd (KeepAlive) starts the new build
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
var darkTheme: Bool = (UserDefaults.standard.object(forKey: "devflow.dark") as? Bool) ?? true
func ink() -> NSColor { darkTheme ? NSColor.white : NSColor(calibratedRed: 0.15, green: 0.12, blue: 0.22, alpha: 1) }
func ov(_ a: CGFloat) -> NSColor { ink().withAlphaComponent(a) }
func panelBg() -> NSColor { darkTheme ? NSColor(calibratedRed: 0.04, green: 0.0, blue: 0.09, alpha: 1) : NSColor(calibratedRed: 1.0, green: 0.98, blue: 0.94, alpha: 0.98) }
func accent() -> NSColor { darkTheme ? NSColor(calibratedRed: 0.46, green: 0.30, blue: 0.78, alpha: 1) : NSColor(calibratedRed: 0.90, green: 0.58, blue: 0.10, alpha: 1) }
func tipBg() -> NSColor { darkTheme ? NSColor(calibratedRed: 0.10, green: 0.02, blue: 0.20, alpha: 1) : NSColor.white }

func color(_ s: String) -> NSColor {
    switch s {
    case "done": return NSColor(calibratedRed: 0.25, green: 0.74, blue: 0.47, alpha: 1)
    case "doing": return NSColor(calibratedRed: 0.30, green: 0.58, blue: 0.95, alpha: 1)
    case "blocked": return NSColor(calibratedRed: 0.90, green: 0.33, blue: 0.30, alpha: 1)
    case "skipped": return NSColor(calibratedRed: 0.89, green: 0.67, blue: 0.25, alpha: 1)
    default: return NSColor(calibratedWhite: 0.38, alpha: 1)
    }
}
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
    return t.split(separator: "\n").last.map { String($0.prefix(70)) } ?? ""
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
        app.activate(options: [])
    }
}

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
    let d = branchDays(b)
    return d < 0 ? "" : (d == 0 ? "today" : "\(d)d ago")
}

func statusName(_ s: String) -> String {
    switch s {
    case "done": return "Done"
    case "doing": return "In progress"
    case "blocked": return "Blocked"
    case "skipped": return "Skipped"
    default: return "To do"
    }
}
func colorOf(_ i: Item) -> NSColor { i.stale ? NSColor(calibratedRed: 0.50, green: 0.64, blue: 0.56, alpha: 0.75) : color(i.status) }
func statusLabel(_ i: Item) -> String { i.stale ? "Done \u{00B7} outdated" : statusName(i.status) }

func explain(_ i: Item) -> String {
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

final class WidgetView: NSView {
    var snap = Snapshot()
    var note = ""
    var tab = 0
    var moreOpen = false
    var cardIdx = 0
    var followed = ""
    var hovering = false
    var pinned = false
    var collapsed: Bool { !(hovering || pinned) }
    var cur: Card? { snap.cards.isEmpty ? nil : snap.cards[min(cardIdx, snap.cards.count - 1)] }
    var selected: (String, String)? = nil   // task id, item id
    /// 0...1, a slow breathing cycle: the item in progress pulses so "something is running" is visible at a glance.
    var pulse: CGFloat { CGFloat(0.5 + 0.5 * sin(Date().timeIntervalSinceReferenceDate * 2 * Double.pi / 1.6)) }
    var hasDoing: Bool { snap.cards.contains { $0.items.contains { $0.status == "doing" } } }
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
    var hoverRect = NSRect.zero
    var hoverHit = NSRect.zero
    var onChange: () -> Void = {}
    override var isFlipped: Bool { true }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    func font(_ size: CGFloat, _ bold: Bool = false) -> NSFont { NSFont.systemFont(ofSize: size, weight: bold ? .semibold : .regular) }
    func attrs(_ size: CGFloat, _ bold: Bool, _ alpha: CGFloat, _ c: NSColor? = nil) -> [NSAttributedString.Key: Any] {
        [.font: font(size, bold), .foregroundColor: (c ?? ink()).withAlphaComponent(alpha)]
    }
    @discardableResult
    func text(_ s: String, _ x: CGFloat, _ y: CGFloat, _ size: CGFloat, _ bold: Bool, _ alpha: CGFloat, _ draw: Bool, right: CGFloat? = nil, c: NSColor? = nil) -> CGFloat {
        let a = attrs(size, bold, alpha, c)
        let ns = NSString(string: s)
        let w = ns.size(withAttributes: a).width
        if draw { ns.draw(at: NSPoint(x: right != nil ? right! - w : x, y: y), withAttributes: a) }
        return w
    }
    func wrapped(_ s: String, _ x: CGFloat, _ y: CGFloat, _ w: CGFloat, _ size: CGFloat, _ alpha: CGFloat, _ draw: Bool, c: NSColor? = nil) -> CGFloat {
        let a = attrs(size, false, alpha, c)
        let ns = NSString(string: s)
        let r = ns.boundingRect(with: NSSize(width: w, height: 400), options: [.usesLineFragmentOrigin], attributes: a)
        if draw { ns.draw(with: NSRect(x: x, y: y, width: w, height: ceil(r.height)), options: [.usesLineFragmentOrigin], attributes: a) }
        return ceil(r.height)
    }
    @discardableResult
    func pillWidth(_ label: String) -> CGFloat { text(label, 0, 0, 11, true, 1, false) + 22 }
    func pill(_ label: String, _ x: CGFloat, _ y: CGFloat, active: Bool, right: CGFloat? = nil, _ draw: Bool, _ action: @escaping () -> Void) -> CGFloat {
        let w = text(label, 0, 0, 11, active, 1, false) + 22
        let px = right != nil ? right! - w : x
        let r = NSRect(x: px, y: y, width: w, height: 28)
        if draw {
            (active ? ov(0.18) : ov(0.08)).setFill()
            NSBezierPath(roundedRect: r, xRadius: 14, yRadius: 14).fill()
            text(label, px + 11, y + 7, 11, active, active ? 1 : 0.75, true)
            hits.append(Hit(rect: r, action: action))
        }
        return w
    }
    /// Alert strip per the design: 40px, tinted fill, 3px accent on the left, a dot and one bold line. Returns the height used.
    func alertRow(_ msg: String, _ tint: NSColor, _ y: CGFloat, _ w: CGFloat, _ draw: Bool, _ action: (() -> Void)?) -> CGFloat {
        let pad: CGFloat = 20
        let rect = NSRect(x: pad - 4, y: y, width: w - 2 * pad + 8, height: 40)
        if draw {
            tint.withAlphaComponent(0.14).setFill()
            NSBezierPath(roundedRect: rect, xRadius: 12, yRadius: 12).fill()
            tint.setFill()
            NSBezierPath(roundedRect: NSRect(x: rect.minX, y: y + 8, width: 3, height: 24), xRadius: 1.5, yRadius: 1.5).fill()
            NSBezierPath(ovalIn: NSRect(x: rect.minX + 14, y: y + 16, width: 8, height: 8)).fill()
            if let a = action { hits.append(Hit(rect: rect, action: a)) }
        }
        text(msg, rect.minX + 30, y + 12, 12.5, true, 1, draw, c: tint.blended(withFraction: 0.35, of: NSColor.white) ?? tint)
        return 48
    }
    /// The one filled call-to-action chip of the design (accent fill, white text, 32px).
    func primaryPill(_ label: String, _ x: CGFloat, _ y: CGFloat, _ draw: Bool, _ action: @escaping () -> Void) -> CGFloat {
        let w = text(label, 0, 0, 11.5, true, 1, false) + 28
        let r = NSRect(x: x, y: y, width: w, height: 32)
        if draw {
            accent().setFill()
            NSBezierPath(roundedRect: r, xRadius: 16, yRadius: 16).fill()
            text(label, x + 14, y + 9, 11.5, true, 1, true, c: NSColor.white)
            hits.append(Hit(rect: r, action: action))
        }
        return w
    }
    func showProgress(_ m: String, _ p: CGFloat) {
        toast = m
        progress = p
        onChange()
        if p >= 1 {
            DispatchQueue.main.asyncAfter(deadline: .now() + 1.2) { if self.progress >= 1 { self.toast = ""; self.progress = -1; self.onChange() } }
        }
    }

    func showToast(_ m: String) {
        progress = -1
        toast = m
        onChange()
        if !m.isEmpty {
            DispatchQueue.main.asyncAfter(deadline: .now() + 4) { if self.toast == m { self.toast = ""; self.onChange() } }
        }
    }

    /// Next step of the task a branch belongs to, with the button that copies its prompt (or the cpd word). Returns the height used.
    func nextRow(for b: Branch, _ w: CGFloat, _ y: CGFloat, _ draw: Bool) -> CGFloat {
        let pad: CGFloat = 20
        guard let c = snap.cards.first(where: { !$0.nextLabel.isEmpty && b.name.lowercased().contains($0.task.lowercased()) }) else { return 0 }
        let h = wrapped("Next \u{00B7} " + c.nextLabel, pad, y, w - 2 * pad, 10.5, 0.8, draw)
        let key = "next:" + b.name
        let isCopied = copied == key
        var label = "Copy next-step prompt"
        if c.nextKind == "cpd" { label = "Run cpd" } else if isCopied { label = "Copied \u{2713}" }
        let kind = c.nextKind
        let prompt = c.nextPrompt
        pill(label, pad, y + h, active: isCopied, draw) {
            if kind == "cpd" { self.runCpd() } else { self.copyText(prompt, key) }
        }
        return h + 34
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

    // "Run cpd": the word cannot be typed for you, so it is copied and the Claude app is brought forward: paste (\u{2318}V) and send.
    func runCpd() {
        copyText("cpd", "cpd")
        toast = "cpd copied \u{2014} paste it in the Claude chat and send"
        _ = runTool("/usr/bin/open", ["-a", "Claude"])
    }
    func copyText(_ s: String, _ label: String) {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(s, forType: .string)
        copied = label
        toast = "Copied to clipboard \u{2014} paste into Claude with \u{2318}V"
        onChange()
        DispatchQueue.main.asyncAfter(deadline: .now() + 3) { self.toast = ""; self.copied = ""; self.onChange() }
    }

    func render(_ w: CGFloat, _ draw: Bool) -> CGFloat {
        if draw { hits = []; squares = [] }
        let pad: CGFloat = 20, sq: CGFloat = 12, gap: CGFloat = 4
        var y: CGFloat = 12
        if collapsed {
            if let c = cur {
                let blocked = c.items.filter { $0.status == "blocked" }.count
                let tw0 = text(c.task, pad, 12, 14, true, 1, draw)
                text("\(c.pct)%", pad + tw0 + 6, 12, 14, false, 0.75, draw)
                text(blocked > 0 ? "\(c.done)/\(c.total) \u{00B7} \(blocked) blocked" : "\(c.done)/\(c.total)", 0, 14, 11.5, true, blocked > 0 ? 1 : 0.8, draw, right: w - pad, c: blocked > 0 ? NSColor(calibratedRed: 1, green: 0.48, blue: 0.45, alpha: 1) : nil)
                if draw {
                    let bar = NSRect(x: pad, y: 38, width: w - 2 * pad, height: 6)
                    ov(0.14).setFill()
                    NSBezierPath(roundedRect: bar, xRadius: 3, yRadius: 3).fill()
                    let fw = max(6, (w - 2 * pad) * CGFloat(c.pct) / 100)
                    let fill = NSBezierPath(roundedRect: NSRect(x: pad, y: 38, width: fw, height: 6), xRadius: 3, yRadius: 3)
                    if let g = NSGradient(starting: NSColor(calibratedRed: 0.18, green: 0.66, blue: 0.41, alpha: 1), ending: NSColor(calibratedRed: 0.35, green: 0.84, blue: 0.55, alpha: 1)) { g.draw(in: fill, angle: 0) }
                }
            } else if draw { text("No task yet", pad, 14, 12, false, 0.7, true) }
            return 58
        }
        let devN = snap.branches.filter { $0.kind == "dev" }.count + max(0, snap.cards.count - 1)
        let cpdN = snap.branches.filter { $0.kind == "cpd" }.count
        let oldN = snap.branches.filter { $0.kind == "stale" }.count
        let clones = projectClones()
        let pname = snap.project.isEmpty ? projectLabel(repo) : snap.project
        if let img = currentLogo {
            let ih: CGFloat = 30
            let iw = min(w * 0.5, img.size.width * ih / max(1, img.size.height))
            if draw { img.draw(in: NSRect(x: pad, y: y, width: iw, height: ih), from: NSRect.zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil) }
        } else {
            text(pname, pad, y + 1, 16, true, 1, draw)
        }
        // Dashboard button shares the header row with the logo (approved design).
        let dash = snap.dashboard
        pill("Dashboard \u{2197}", 0, 13, active: false, right: w - pad, draw) {
            if let u = URL(string: dash), !dash.isEmpty {
                openDashboard(u, { msg in self.showToast(msg) }, { msg, p in self.showProgress(msg, p) })
            }
        }
        y += 38
        if clones.count > 1 {
            // Segmented control: the current project shows its logo (or name), the others their names.
            let segH: CGFloat = 44, segPad: CGFloat = 4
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
            y += segH + 2 * segPad + 10
        }
        let waitN = snap.cards.reduce(0) { $0 + $1.items.filter { $0.status == "blocked" }.count } + cpdN
        // Primary tabs with counts; Pipeline and Old live under "More" so the row stays one line.
        let primary: [(String, Int)] = [("Tasks", 0), ("In dev \(devN)", 1), ("cpd \(cpdN)", 2), ("Waiting \(waitN)", 5), ("Activity", 6)]
        var x = pad
        for (label, id) in primary {
            let pw = pillWidth(label)
            if x + pw > w - pad && x > pad { x = pad; y += 34 }
            x += pill(label, x, y, active: tab == id, draw) { self.tab = id; self.moreOpen = false; self.onChange() } + 8
        }
        let moreOn = moreOpen || tab == 3 || tab == 4
        let mw = pillWidth("More \u{2304}")
        if x + mw > w - pad && x > pad { x = pad; y += 34 }
        _ = pill("More \u{2304}", x, y, active: moreOn, draw) { self.moreOpen.toggle(); self.onChange() }
        y += 34
        if moreOn {
            var mx = pad
            mx += pill("Pipeline", mx, y, active: tab == 3, draw) { self.tab = 3; self.onChange() } + 8
            _ = pill("Old \(oldN)", mx, y, active: tab == 4, draw) { self.tab = 4; self.onChange() }
            y += 34
        }

        if snap.stalled && snap.lastMove > 0 {
            let mins = Int((Date().timeIntervalSince1970 * 1000 - snap.lastMove) / 60000)
            y += alertRow("Stalled: no progress for \(mins) min (limit \(snap.stallMin))", color("skipped"), y, w, draw, nil)
        }

        if let bad = snap.pipeline.first(where: { $0.state == "fail" }) {
            y += alertRow("\(bad.stage) failed \u{00B7} \(bad.detail)", color("blocked"), y, w, draw) {
                if let u = URL(string: bad.url), !bad.url.isEmpty { NSWorkspace.shared.open(u) } else { self.tab = 3; self.onChange() }
            }
        }

        if tab == 0 {
            if snap.cards.isEmpty {
                if draw { text(note.isEmpty ? "No task yet" : note, pad, y, 12, false, 0.7, true) }
                y += 24
            }
            if snap.cards.count > 1 {
                var cx = pad
                for (i, cd) in snap.cards.enumerated() {
                    let lbl = "\(cd.task) \(cd.pct)%"
                    let pw = pillWidth(lbl)
                    if cx + pw > w - pad && cx > pad { cx = pad; y += 32 }
                    cx += pill(lbl, cx, y, active: i == min(cardIdx, snap.cards.count - 1), draw) { self.cardIdx = i; self.selected = nil; self.onChange() } + 6
                }
                y += 32
            }
            for c in (cur.map { [$0] } ?? []) {
                // Big percent, then "done/total · task" and the ETA on the same baseline (approved design).
                let bigW = text("\(c.pct)", pad, y - 4, 36, true, 1, draw)
                text("%", pad + bigW + 1, y + 10, 18, false, 0.7, draw)
                text("\(c.done)/\(c.total) \u{00B7} \(c.task)", pad + bigW + 28, y + 18, 12.5, false, 0.6, draw)
                if c.total > 0 && c.done == c.total { text("Finished \u{2713}", 0, y + 18, 12, true, 1, draw, right: w - pad, c: color("done")) }
                else if !c.eta.isEmpty { text(c.eta, 0, y + 18, 11, false, 0.6, draw, right: w - pad) }
                y += 50
                let sub = [c.branch, c.title].filter { !$0.isEmpty }.joined(separator: " \u{00B7} ")
                if !sub.isEmpty { y += wrapped(sub, pad, y, w - 2 * pad, 11, 0.6, draw) + 6 }
                // The short description written for the widget (a separate Linear block), right under the title.
                if !c.blurb.isEmpty { y += wrapped(c.blurb, pad, y, w - 2 * pad, 12, 0.9, draw) + 8 }
                if !c.nextLabel.isEmpty {
                    text("NEXT STEP", pad, y, 10.5, true, 0.6, draw); y += 16
                    y += wrapped(c.nextLabel, pad, y, w - 2 * pad, 12, 0.95, draw) + 4
                    let nkey = "next:" + c.task
                    let nCopied = copied == nkey
                    var nlabel = "Copy next-step prompt"
                    if c.nextKind == "cpd" { nlabel = "Run cpd" } else if nCopied { nlabel = "Copied \u{2713} paste in chat" }
                    let nkind = c.nextKind
                    let nprompt = c.nextPrompt
                    pill(nlabel, pad, y, active: nCopied, draw) {
                        if nkind == "cpd" { self.runCpd() } else { self.copyText(nprompt, nkey) }
                    }
                    y += 38
                }
                let order = ["Spike", "Design", "Risk", "Plan", "Development", "Tests", "CI", "Deploy test", "Deploy prod", "Legal"]
                let always: Set<String> = ["Spike", "Design", "Risk", "Plan", "Development", "Tests", "CI", "Deploy test", "Deploy prod"]
                var groups = order.filter { g in always.contains(g) || c.items.contains { ($0.stage.isEmpty ? "Development" : $0.stage) == g } }
                for it in c.items { let g = it.stage.isEmpty ? "Development" : it.stage; if !groups.contains(g) { groups.append(g) } }
                for g in groups {
                    let its = c.items.filter { ($0.stage.isEmpty ? "Development" : $0.stage) == g }
                    let gd = its.filter { $0.status == "done" && !$0.stale }.count
                    text(g, pad, y, 10.5, true, 0.6, draw)
                    text("\(gd)/\(its.count)", 0, y, 10.5, gd == its.count && !its.isEmpty, gd == its.count && !its.isEmpty ? 1 : 0.5, draw, right: w - pad, c: gd == its.count && !its.isEmpty ? color("done") : nil)
                    y += 16
                    if its.isEmpty { text("not planned yet", pad, y, 10, false, 0.4, draw); y += sq + gap + 6; continue }
                    // Whole columns only, spread so the first and last square sit exactly on the block's edges.
                    let avail = w - 2 * pad
                    let cols = max(1, Int(floor((avail + gap) / (sq + gap))))
                    let gx = cols > 1 ? max(gap, (avail - CGFloat(cols) * sq) / CGFloat(cols - 1)) : gap
                    var bx = pad
                    var pulsing: [NSRect] = []
                    for it in its {
                        if bx + sq > w - pad + 0.5 { bx = pad; y += sq + gx }
                        let r = NSRect(x: bx, y: y, width: sq, height: sq)
                        if draw {
                            if it.status == "doing" {
                                pulsing.append(r)
                                color("doing").setFill()
                            } else { colorOf(it).setFill() }
                            NSBezierPath(roundedRect: r, xRadius: 3, yRadius: 3).fill()
                            if let s = selected, s.0 == c.task, s.1 == it.id {
                                ink().setStroke()
                                let p = NSBezierPath(roundedRect: r.insetBy(dx: -1.5, dy: -1.5), xRadius: 3, yRadius: 3)
                                p.lineWidth = 1.5; p.stroke()
                            }
                            squares.append((r.insetBy(dx: -1.5, dy: -1.5), it))
                            hits.append(Hit(rect: r.insetBy(dx: -1.5, dy: -1.5)) {
                                if let cur = self.selected, cur.0 == c.task, cur.1 == it.id { self.selected = nil } else { self.selected = (c.task, it.id) }
                                self.onChange()
                            })
                        }
                        bx += sq + gx
                    }
                    // Pulse is drawn last so its halo and bright core sit above every neighbouring status colour.
                    if draw {
                        let k = pulse
                        for r in pulsing {
                            color("doing").withAlphaComponent(0.30 * (1 - k)).setFill()
                            NSBezierPath(roundedRect: r.insetBy(dx: -3.5 * k - 1, dy: -3.5 * k - 1), xRadius: 5, yRadius: 5).fill()
                            NSColor(calibratedRed: 0.36 + 0.16 * k, green: 0.66 + 0.14 * k, blue: 1, alpha: 0.75 + 0.25 * k).setFill()
                            NSBezierPath(roundedRect: r, xRadius: 3, yRadius: 3).fill()
                        }
                    }
                    y += sq + gx + 6
                }
                y += 2
            }
            if let s = selected, let c = snap.cards.first(where: { $0.task == s.0 }), let it = c.items.first(where: { $0.id == s.1 }) {
                let box = y
                let tw = w - 2 * pad - 20
                let h1 = wrapped(it.text, 0, 0, tw, 11.5, 0.95, false)
                let h2 = wrapped(explain(it), 0, 0, tw, 11, 0.7, false)
                let canFinish = it.status != "done"
                let inner = box + 30 + h1 + 6 + h2 + 12 + (canFinish ? 38 : 0)
                if draw {
                    ov(0.07).setFill()
                    NSBezierPath(roundedRect: NSRect(x: pad - 4, y: box, width: w - 2 * pad + 8, height: inner - box), xRadius: 16, yRadius: 16).fill()
                    colorOf(it).setFill()
                    NSBezierPath(ovalIn: NSRect(x: pad + 10, y: box + 13, width: 8, height: 8)).fill()
                    text("\(it.id) \u{00B7} \(statusLabel(it))", pad + 24, box + 10, 12, true, 1, true, c: colorOf(it))
                    pill("\u{2715}", 0, box + 6, active: false, right: w - pad - 6, true) { self.selected = nil; self.onChange() }
                    _ = wrapped(it.text, pad + 10, box + 30, tw, 11.5, 0.95, true)
                    _ = wrapped(explain(it), pad + 10, box + 30 + h1 + 6, tw, 11, 0.7, true)
                    if canFinish {
                        let py = box + 30 + h1 + 6 + h2 + 8
                        let others: [Item] = c.items.filter { $0.id != it.id && $0.status != "done" }
                        let names: [String] = others.map { "\($0.id) (\($0.text))" }
                        let rest: String = names.joined(separator: "; ")
                        let why: String = it.why.isEmpty ? "" : ", " + it.why
                        let head: String = "\(c.task): finish this task completely. Start with \(it.id) (\(it.text)), state: \(statusName(it.status))\(why)."
                        let tail: String = rest.isEmpty ? "" : " Then every other open item: \(rest)."
                        let prompt: String = head + tail + " Reopen skipped items that are still needed, prove each with wf done --evidence, add anything new to wf, and do not stop or ask until the task is 100% done."
                        let label: String = it.status == "skip" || it.status == "skipped" ? "Reopen and finish \u{2192} Claude" : "Finish \u{2192} Claude"
                        _ = primaryPill(copied == "ex:one" ? "Copied \u{2713} paste in chat" : label, pad + 10, py, true) { self.copyText(prompt, "ex:one"); activateClaude() }
                    }
                }
                y = inner + 10
            }
            let ps = snap.prompts
            if !ps.isEmpty || selected != nil {
                var list = ps
                if let s = selected, let c = snap.cards.first(where: { $0.task == s.0 }), let it = c.items.first(where: { $0.id == s.1 }), it.status != "done" {
                    list.insert(Prompt(label: "Close \(it.id)", text: "\(c.task): close \(it.id) (\(it.text)). Current state: \(statusName(it.status))\(it.why.isEmpty ? "" : ", " + it.why). Finish it, prove it with wf done --evidence, and continue until nothing is left."), at: 0)
                }
                let head = (showPrompts ? "\u{25BE} " : "\u{25B8} ") + "Prompts to copy (\(min(list.count, 5)))"
                let hw = text(head, pad, y, 11, true, 0.7, draw)
                if draw { hits.append(Hit(rect: NSRect(x: pad - 4, y: y - 4, width: hw + 8, height: 22)) { self.showPrompts.toggle(); self.onChange() }) }
                y += 22
                if showPrompts {
                    for p in list.prefix(5) {
                        let label = p.label.count > 38 ? String(p.label.prefix(37)) + "\u{2026}" : p.label
                        text(label, pad, y + 3, 11.5, false, 0.9, draw)
                        pill("Copy", 0, y, active: false, right: w - pad, draw) { self.copyText(p.text, p.label) }
                        y += 28
                    }
                }
            }
            if let c0 = cur {
                y += 4
                let n = { (k: String) in c0.items.filter { $0.status == k && !(k == "done" && $0.stale) }.count }
                let rerunN = c0.items.filter { $0.status == "done" && $0.stale }.count
                var parts: [(String, NSColor?)] = [("\(n("done")) done", color("done"))]
                if rerunN > 0 { parts.append(("\(rerunN) re-run", NSColor(calibratedWhite: 0.62, alpha: 1))) }
                if n("doing") > 0 { parts.append(("\(n("doing")) in progress", color("doing"))) }
                if n("blocked") > 0 { parts.append(("\(n("blocked")) blocked", NSColor(calibratedRed: 1, green: 0.48, blue: 0.45, alpha: 1))) }
                if n("skipped") > 0 { parts.append(("\(n("skipped")) skipped", color("skipped"))) }
                if n("todo") > 0 { parts.append(("\(n("todo")) to do", nil)) }
                var px = pad
                for (i, part) in parts.enumerated() {
                    if i > 0 { px += text(" \u{00B7} ", px, y + 6, 12, true, 0.5, draw) }
                    px += text(part.0, px, y + 6, 12, true, 1, draw, c: part.1)
                }
                pill(showAll ? "Less" : "More", 0, y, active: showAll, right: w - pad, draw) { self.showAll.toggle(); self.scrollY = 0; self.onChange() }
                y += 30
                if showAll {
                    var order: [String] = []
                    for it in c0.items where !order.contains(it.stage) { order.append(it.stage) }
                    for st in order {
                        let grp = c0.items.filter { $0.stage == st }
                        let doneN = grp.filter { $0.status == "done" && !$0.stale }.count
                        let isOpen = (doneN < grp.count) != toggledStages.contains(st)
                        let arrow = isOpen ? "\u{25BE}" : "\u{25B8}"
                        let stName = st.isEmpty ? "Other" : st
                        pill("\(arrow) \(stName)  \(doneN)/\(grp.count)", pad, y, active: isOpen, draw) {
                            if self.toggledStages.contains(st) { self.toggledStages.remove(st) } else { self.toggledStages.insert(st) }
                            self.onChange()
                        }
                        y += 30
                        if !isOpen { continue }
                    for it in grp {
                        if draw {
                            colorOf(it).setFill()
                            NSBezierPath(roundedRect: NSRect(x: pad, y: y + 3, width: 8, height: 8), xRadius: 2, yRadius: 2).fill()
                        }
                        let line = "\(it.id) \u{00B7} \(statusLabel(it))"
                        text(line, pad + 16, y, 11, true, 0.95, draw, c: colorOf(it))
                        let tw = text(line, 0, 0, 11, true, 1, false)
                        let maxW = w - 2 * pad - 16 - tw - 10
                        var t = it.text
                        while t.count > 4 && text(t, 0, 0, 11, false, 1, false) > maxW { t = String(t.dropLast(2)) }
                        if t != it.text { t += "\u{2026}" }
                        text(t, pad + 16 + tw + 8, y, 11, false, 0.7, draw)
                        y += 16
                        let why = it.status == "done" ? it.evidence : it.why
                        if !why.isEmpty { y += wrapped(why, pad + 16, y, w - 2 * pad - 16, 10.5, 0.55, draw) + 2 }
                        y += 6
                    }
                    }
                }
            }
        } else if tab == 1 || tab == 4 {
            let rows = snap.branches.filter { $0.kind == (tab == 1 ? "dev" : "stale") }
            if tab == 4 {
                y += wrapped("No commits for 7+ days. Review each one, then delete the ones that are merged or abandoned.", pad, y, w - 2 * pad, 11, 0.6, draw) + 8
            }
            for b in rows {
                let nm = b.name
                let ex = "Explain git branch \(nm) to me: what it contains compared with main (commits, changed files), why it exists (linked Linear issue / wf task), the status of its tasks, and whether it is merged, deployed or still open. Read-only, change nothing."
                let del = "I want to delete git branch \(nm). Do NOT delete anything yet. First check and report: (1) commits not in main, (2) whether its work is merged and deployed (CI and deploy status), (3) open PRs and linked Linear issue, (4) anything unique that would be lost, (5) whether it is safe to delete. Then ask me to confirm explicitly. Only after my yes delete the local and remote branch, never with force."
                let sh = b.subject.isEmpty ? 0 : wrapped(b.subject, 0, 0, w - 2 * pad - 24, 11, 0.6, false)
                let bh = b.blurb.isEmpty ? 0 : wrapped(b.blurb, 0, 0, w - 2 * pad - 24, 12, 0.9, false) + 4
                let ghRow: CGFloat = 28
                let nh = nextRow(for: b, w, 0, false)
                let cardH = 10 + 18 + bh + sh + 6 + 26 + ghRow + 8 + nh
                let bc = branchColor(b)
                if draw {
                    ov(0.07).setFill()
                    NSBezierPath(roundedRect: NSRect(x: pad - 4, y: y, width: w - 2 * pad + 8, height: cardH), xRadius: 16, yRadius: 16).fill()
                    bc.setFill()
                    NSBezierPath(roundedRect: NSRect(x: pad - 4, y: y + 8, width: 3, height: cardH - 16), xRadius: 1.5, yRadius: 1.5).fill()
                }
                var cy = y + 10
                text(b.name, pad + 8, cy, 12, true, 0.95, draw)
                text("\(b.ahead) ahead \u{00B7} \(branchAge(b))", 0, cy + 1, 11, true, 0.9, draw, right: w - pad - 4, c: bc)
                cy += 18
                if !b.blurb.isEmpty { _ = wrapped(b.blurb, pad + 8, cy, w - 2 * pad - 24, 12, 0.9, draw); cy += bh }
                if !b.subject.isEmpty { _ = wrapped(b.subject, pad + 8, cy, w - 2 * pad - 24, 11, 0.6, draw); cy += sh }
                cy += 6
                let bw = pill(copied == "ex:" + nm ? "Copied \u{2713} paste in chat" : "Explain in chat", pad + 8, cy, active: copied == "ex:" + nm, draw) { self.copyText(ex, "ex:" + nm) }
                let swp = "Switch this chat to git branch \(nm): commit or stash anything uncommitted first, then `git switch \(nm)`, run `node scripts/wf.mjs status` and continue the task on this branch. Do not push."
                let sw = pill(copied == "sw:" + nm ? "Copied \u{2713} paste in chat" : "Switch here", pad + 8 + bw + 6, cy, active: copied == "sw:" + nm, draw) { self.copyText(swp, "sw:" + nm) }
                pill(copied == "del:" + nm ? "Copied \u{2713} paste in chat" : "Delete\u{2026}", pad + 8 + bw + sw + 12, cy, active: copied == "del:" + nm, draw) { self.copyText(del, "del:" + nm) }
                let why = "Explain why git branch \(nm) is still not deleted: is its work merged and deployed (CI, deploy test and prod), is it still ahead of main, is there an open PR or an unfinished wf/Linear item, did the cpd step skip it? Read-only: name the reason and the exact next step, change nothing."
                let wp = pill(copied == "why:" + nm ? "Copied \u{2713} paste in chat" : "Why not deleted?", pad + 8, cy + 28, active: copied == "why:" + nm, draw) { self.copyText(why, "why:" + nm) }
                if !snap.repo.isEmpty {
                    let ghu = "https://github.com/\(snap.repo)/tree/\(nm)"
                    pill("Open on GitHub \u{2197}", pad + 8 + wp + 6, cy + 28, active: false, draw) { if let u = URL(string: ghu) { NSWorkspace.shared.open(u) } }
                }
                // Linear says the task is deployed: the branch is merged work, safe to delete (green label, as designed).
                if tab == 4 && (b.subject.hasPrefix("[Deployed") || b.subject.hasPrefix("[Done")) {
                    let mw = pillWidth("Merged \u{00B7} safe to delete")
                    if draw {
                        color("done").withAlphaComponent(0.16).setFill()
                        NSBezierPath(roundedRect: NSRect(x: w - pad - 4 - mw, y: cy + 28, width: mw, height: 28), xRadius: 14, yRadius: 14).fill()
                    }
                    text("Merged \u{00B7} safe to delete", w - pad - 4 - mw + 11, cy + 35, 11, true, 1, draw, c: color("done"))
                }
                _ = nextRow(for: b, w, cy + 58, draw)
                y += cardH + 10
            }
            for c in (tab == 1 ? Array(snap.cards.dropFirst()) : []) {
                text("\(c.task) \u{00B7} \(c.source)", pad, y, 12, true, 0.95, draw)
                text("\(c.pct)%  \(c.done)/\(c.total)", 0, y + 1, 11, false, 0.6, draw, right: w - pad)
                y += 26
            }
            if rows.isEmpty && (tab == 4 || snap.cards.count < 2) { text(tab == 4 ? "No old branches" : "No other work in progress", pad, y, 12, false, 0.6, draw); y += 24 }
        } else if tab == 5 {
            var any = false
            for c in snap.cards {
                for it in c.items where it.status == "blocked" {
                    any = true
                    // Card with a red accent bar (approved design); height measured first, then drawn.
                    let inner = w - 2 * pad - 20
                    let whyH = wrapped(it.why, 0, 0, inner, 10.5, 0.6, false)
                    let txtH = wrapped(it.text, 0, 0, inner, 11, 0.8, false)
                    let pr = snap.prompts.first(where: { $0.text.contains(c.task) && $0.text.contains(it.id) })
                    let cardH = 12 + 18 + whyH + txtH + (pr != nil ? 34 : 0) + 10
                    if draw {
                        ov(0.07).setFill()
                        NSBezierPath(roundedRect: NSRect(x: pad - 4, y: y, width: w - 2 * pad + 8, height: cardH), xRadius: 16, yRadius: 16).fill()
                        color("blocked").setFill()
                        NSBezierPath(roundedRect: NSRect(x: pad - 4, y: y + 10, width: 3, height: cardH - 20), xRadius: 1.5, yRadius: 1.5).fill()
                    }
                    var cy = y + 12
                    text("\(c.task) \u{00B7} \(it.id)", pad + 8, cy, 12, true, 0.95, draw)
                    text("Blocked", 0, cy + 1, 11, true, 0.95, draw, right: w - pad - 4, c: color("blocked"))
                    cy += 18
                    _ = wrapped(it.why, pad + 8, cy, inner, 10.5, 0.6, draw); cy += whyH
                    _ = wrapped(it.text, pad + 8, cy, inner, 11, 0.8, draw); cy += txtH
                    if let pr = pr { pill("Copy prompt", pad + 8, cy + 4, active: false, draw) { self.copyText(pr.text, "prompt") } }
                    y += cardH + 10
                }
            }
            if snap.branches.contains(where: { $0.kind == "cpd" }) { y += wrapped(cpdInfo, pad, y, w - 2 * pad, 10.5, 0.6, draw) + 8 }
            for b in snap.branches where b.kind == "cpd" {
                any = true
                text(b.name, pad, y, 12, true, 0.95, draw)
                text("ready for cpd", 0, y + 1, 11, true, 0.9, draw, right: w - pad, c: color("doing"))
                y += 18
                if !b.blurb.isEmpty { y += wrapped(b.blurb, pad, y, w - 2 * pad, 12, 0.9, draw) + 4 }
                if !b.subject.isEmpty { y += wrapped(b.subject, pad, y, w - 2 * pad, 11, 0.6, draw) }
                pill("Run cpd", pad, y, active: false, draw) { self.runCpd() }
                y += 38
            }
            if !any { text("Nothing is waiting on you", pad, y, 12, false, 0.6, draw); y += 24 }
        } else if tab == 6 {
            if snap.summary.isEmpty { text("No activity data yet", pad, y, 12, false, 0.6, draw); y += 24 }
            else {
                text("LAST 24 H", pad, y, 10.5, true, 0.5, draw); y += 18
                if snap.act.count == 5 {
                    // Four stat tiles (added / closed / skipped / blocked) and the average step, per the approved design.
                    let tiles: [(String, String, NSColor)] = [("added", "doing", color("doing")), ("closed", "done", color("done")), ("skipped", "skipped", color("skipped")), ("blocked", "blocked", color("blocked"))]
                    let gapT: CGFloat = 8
                    let tw = (w - 2 * pad - 3 * gapT) / 4
                    for (i, t) in tiles.enumerated() {
                        let tx = pad + CGFloat(i) * (tw + gapT)
                        if draw {
                            ov(0.08).setFill()
                            NSBezierPath(roundedRect: NSRect(x: tx, y: y, width: tw, height: 52), xRadius: 12, yRadius: 12).fill()
                        }
                        text("\(snap.act[i])", tx + 10, y + 7, 22, true, 1, draw, c: t.2)
                        text(t.0, tx + 10, y + 34, 10.5, false, 0.55, draw)
                    }
                    y += 62
                    text("Average step: \(snap.act[4]) min", pad, y, 11.5, false, 0.55, draw); y += 22
                } else {
                    y += wrapped(snap.summary, pad, y, w - 2 * pad, 11, 0.7, draw)
                    y += 8
                }
                text("SLOWEST STEPS", pad, y, 10.5, true, 0.5, draw); y += 18
                for l in snap.slowest { y += wrapped(l, pad, y, w - 2 * pad, 10.5, 0.6, draw) }
                y += 8
                text("WHAT CHANGED", pad, y, 10.5, true, 0.5, draw); y += 18
                for l in snap.changes.prefix(12) { y += wrapped(l, pad, y, w - 2 * pad, 10.5, 0.6, draw) }
            }
        } else if tab == 3 {
            var stages: [(String, String, String)] = []
            let devDone = snap.cards.first.map { $0.done == $0.total } ?? false
            stages.append(("Development", devDone ? "done" : "doing", snap.cards.first.map { "\($0.task) \u{00B7} \($0.done)/\($0.total)" } ?? ""))
            let cpdN2 = snap.branches.filter { $0.kind == "cpd" }.count
            stages.append(("Waiting for cpd", cpdN2 > 0 ? "doing" : "done", cpdN2 > 0 ? "\(cpdN2) branch(es) not pushed" : "nothing queued"))
            for st in snap.pipeline {
                let m = ["ok": "done", "running": "doing", "fail": "blocked"][st.state] ?? "todo"
                stages.append((st.stage, m, st.detail))
            }
            for (idx, (name, st, detail)) in stages.enumerated() {
                let rowTop = y
                let rowH: CGFloat = 54
                let target: () -> Void = {
                    if name == "Development" { self.tab = 0; self.onChange() }
                    else if name == "Waiting for cpd" { self.tab = 2; self.onChange() }
                    else if let u = self.snap.pipeline.first(where: { $0.stage == name })?.url, let url = URL(string: u), !u.isEmpty { NSWorkspace.shared.open(url) }
                }
                if draw {
                    hits.append(Hit(rect: NSRect(x: pad - 4, y: rowTop, width: w - 2 * pad + 8, height: rowH), action: target))
                    ov(0.07).setFill()
                    NSBezierPath(roundedRect: NSRect(x: pad - 4, y: rowTop, width: w - 2 * pad + 8, height: rowH), xRadius: 16, yRadius: 16).fill()
                    if st == "blocked" {
                        color(st).setFill()
                        NSBezierPath(roundedRect: NSRect(x: pad - 4, y: rowTop + 10, width: 3, height: rowH - 20), xRadius: 1.5, yRadius: 1.5).fill()
                    }
                    color(st).setFill()
                    NSBezierPath(ovalIn: NSRect(x: pad + 8, y: rowTop + rowH / 2 - 6, width: 12, height: 12)).fill()
                }
                text(name, pad + 32, rowTop + 10, 13, true, 0.95, draw)
                if !detail.isEmpty { text(detail, pad + 32, rowTop + 29, 11.5, false, 0.55, draw) }
                text(statusName(st), 0, rowTop + rowH / 2 - 7, 11.5, true, 0.95, draw, right: w - pad - 6, c: color(st))
                y += rowH
                if idx < stages.count - 1 {
                    if draw {
                        ov(0.18).setFill()
                        NSBezierPath(roundedRect: NSRect(x: pad + 13, y: y, width: 2, height: 14), xRadius: 1, yRadius: 1).fill()
                    }
                    y += 14
                }
            }
            y += 8
        } else {
            let rows = snap.branches.filter { $0.kind == "cpd" }
            y += wrapped(cpdInfo, pad, y, w - 2 * pad, 10.5, 0.6, draw) + 8
            for b in rows {
                text(b.name, pad, y, 12, true, 0.95, draw)
                text("\(b.ahead) commit\(b.ahead == 1 ? "" : "s") \u{00B7} \(branchAge(b))", 0, y + 1, 11, true, 0.9, draw, right: w - pad, c: branchColor(b))
                y += 18
                if !b.blurb.isEmpty { y += wrapped(b.blurb, pad, y, w - 2 * pad, 12, 0.9, draw) + 4 }
                if !b.subject.isEmpty { y += wrapped(b.subject, pad, y, w - 2 * pad, 11, 0.6, draw) }
                y += nextRow(for: b, w, y, draw)
                y += 10
            }
            if rows.isEmpty { text("Nothing waiting for cpd", pad, y, 12, false, 0.6, draw); y += 24 }
            else {
                pill("Run cpd", pad, y, active: false, draw) { self.runCpd() }
                y += 30
            }
        }
        if updateStatus.contains("failed") { y += wrapped(String(updateStatus.prefix(240)), pad, y + 4, w - 2 * pad, 9.5, 0.9, draw, c: color("blocked")) + 4 }
        let dw = pill(darkTheme ? "\u{2600} Day" : "\u{263E} Night", 0, y, active: false, right: w - pad, draw) {
            darkTheme.toggle()
            UserDefaults.standard.set(darkTheme, forKey: "devflow.dark")
            self.onChange()
        }
        let pw = pill(pinned ? "Unpin" : "Pin open", 0, y, active: pinned, right: w - pad - dw - 6, draw) { self.pinned.toggle(); self.onChange() }
        if customAnchor != nil {
            pill("\u{21BA} Reset position", 0, y, active: false, right: w - pad - dw - pw - 12, draw) { saveAnchor(nil); self.onChange() }
        }
        y += 26
        return y + 8
    }

    override func scrollWheel(with event: NSEvent) {
        let maxScroll = max(0, contentHeight - bounds.height)
        scrollY = min(max(0, scrollY - event.scrollingDeltaY), maxScroll)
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

    override func draw(_ dirtyRect: NSRect) {
        let path = NSBezierPath(roundedRect: bounds.insetBy(dx: 0.75, dy: 0.75), xRadius: 22, yRadius: 22)
        let deep = darkTheme ? NSColor(calibratedRed: 0.10, green: 0.04, blue: 0.22, alpha: 1) : NSColor(calibratedRed: 1.0, green: 0.94, blue: 0.84, alpha: 0.98)
        if let g = NSGradient(starting: panelBg(), ending: deep) { g.draw(in: path, angle: 90) } else { panelBg().setFill(); path.fill() }
        accent().withAlphaComponent(0.9).setStroke()
        path.lineWidth = 1.5
        path.stroke()
        NSGraphicsContext.current?.cgContext.translateBy(x: 0, y: -scrollY)
        contentHeight = render(bounds.width, true)
        if !toast.isEmpty {
            let bh: CGFloat = progress >= 0 ? 44 : 30
            let r = NSRect(x: 14, y: scrollY + bounds.height - bh - 12, width: bounds.width - 28, height: bh)
            accent().setFill()
            NSBezierPath(roundedRect: r, xRadius: 14, yRadius: 14).fill()
            text(toast, 28, r.minY + 8, 12.5, true, 1, true, c: NSColor.white)
            if progress >= 0 {
                let track = NSRect(x: 24, y: r.maxY - 14, width: r.width - 20, height: 5)
                NSColor(calibratedWhite: 1, alpha: 0.28).setFill()
                NSBezierPath(roundedRect: track, xRadius: 2.5, yRadius: 2.5).fill()
                NSColor.white.setFill()
                NSBezierPath(roundedRect: NSRect(x: track.minX, y: track.minY, width: max(5, track.width * min(progress, 1)), height: 5), xRadius: 2.5, yRadius: 2.5).fill()
            }
        }
        if hoverHit != .zero {
            ov(0.13).setFill()
            NSBezierPath(roundedRect: hoverHit, xRadius: 6, yRadius: 6).fill()
        }
        if let it = hover {
            var why = explain(it); if why.count > 240 { why = String(why.prefix(240)) + "\u{2026}" }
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
            NSColor(calibratedRed: 0.63, green: 0.51, blue: 0.94, alpha: 0.5).setStroke(); bp.lineWidth = 1; bp.stroke()
            colorOf(it).setFill()
            NSBezierPath(roundedRect: NSRect(x: bx + 16, y: by + 17, width: 9, height: 9), xRadius: 3, yRadius: 3).fill()
            text("\(it.id) \u{00B7} \(statusLabel(it))", bx + 32, by + 14, 12.5, true, 1, true, c: colorOf(it).blended(withFraction: 0.3, of: NSColor.white) ?? colorOf(it))
            _ = wrapped(it.text, bx + 16, by + 38, tw - 32, 12.5, 0.95, true)
            _ = wrapped(why, bx + 16, by + 38 + h1 + 8, tw - 32, 12, 0.62, true)
        }
    }

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        for a in trackingAreas { removeTrackingArea(a) }
        addTrackingArea(NSTrackingArea(rect: bounds, options: [.activeAlways, .mouseMoved, .mouseEnteredAndExited, .inVisibleRect], owner: self, userInfo: nil))
    }

    override func mouseMoved(with event: NSEvent) {
        var p = convert(event.locationInWindow, from: nil)
        p.y += scrollY
        let over = hits.last { $0.rect.contains(p) }?.rect ?? .zero
        if over != hoverHit {
            hoverHit = over
            if over == .zero { NSCursor.arrow.set() } else { NSCursor.pointingHand.set() }
            needsDisplay = true
        }
        let found = squares.first { $0.0.contains(p) }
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
        if hover != nil || hoverHit != .zero { hover = nil; hoverHit = .zero; NSCursor.arrow.set(); needsDisplay = true }
    }
}

final class App: NSObject {
    let width: CGFloat = 470
    let view = WidgetView()
    let panel: NSPanel

    override init() {
        panel = NSPanel(contentRect: NSRect(x: 0, y: 0, width: 470, height: 120),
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
        for name in [NSWorkspace.didActivateApplicationNotification, NSWorkspace.activeSpaceDidChangeNotification] {
            NSWorkspace.shared.notificationCenter.addObserver(self, selector: #selector(frontChanged), name: name, object: nil)
        }
        frontChanged()
        refresh()
        Timer.scheduledTimer(withTimeInterval: 4, repeats: true) { _ in self.refresh(); self.frontChanged() }
        // Pulse frame rate: only while something is in progress and the panel is on screen.
        Timer.scheduledTimer(withTimeInterval: 0.1, repeats: true) { _ in
            if self.view.hasDoing && self.panel.isVisible { self.view.needsDisplay = true }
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
        if claudeRunning && (isClaude || isSelf) { panel.orderFrontRegardless() } else { panel.orderOut(nil) }
    }

    func place() {
        guard let s = NSScreen.main else { return }
        let f = s.visibleFrame
        let curW: CGFloat = view.collapsed ? 250 : width
        let total = view.render(curW, false)
        view.contentHeight = total
        let h = min(total, f.height - 40)
        view.scrollY = min(view.scrollY, max(0, total - h))
        var ox = f.maxX - curW - 16
        var oy = f.minY + 16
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
                if it.status == "done" && !it.stale { marks.insert("done:\(c.task):\(it.id)") }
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
    func refresh() {
        if refreshing { return }
        refreshing = true
        DispatchQueue.global().async {
            let s = loadSnapshot()
            checkForUpdate()
            DispatchQueue.main.async {
                if let newest = s.cards.first, newest.source != self.view.followed {
                    // Another chat became the active one: follow it (card, details box, tabs reset).
                    let first = self.view.followed.isEmpty
                    self.view.followed = newest.source
                    if !first { self.view.cardIdx = 0; self.view.selected = nil; self.view.tab = 0 }
                }
                self.notifyChanges(s)
                self.view.snap = s
                self.view.note = s.cards.isEmpty ? "No data (git fetch failed?)" : ""
                self.refreshing = false
                self.place()
            }
        }
    }
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let controller = App()
app.run()
