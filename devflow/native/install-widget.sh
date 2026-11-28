#!/bin/bash
# Builds the native Progress Widget, installs it as an app and starts it at login.
# Usage: install-widget.sh [swift-source] [owner/repo]   (idempotent)
set -e
HERE="$(cd "$(dirname "$0")" && pwd)"
SRC="${1:-$HERE/ProgressWidget.swift}"
REPO="${2:-$(sed -n 's/.*"repo": *"\([^"]*\)".*/\1/p' "$HERE/../devflow.config.json" | head -1)}"
APP="$HOME/Applications/Progress Widget.app"
STATE="$HOME/.devflow/wf-state"
PDIRFILE="$HOME/.devflow/project-dir"
# A second project: the first one keeps ~/.devflow/wf-state, every other repo gets its own clone under ~/.devflow/projects/ (the widget lists them all).
ORIGIN="$(git -C "$STATE" remote get-url origin 2>/dev/null || true)"
if [ -d "$STATE/.git" ] && [ -n "$ORIGIN" ] && [ "${ORIGIN##*github.com/}" != "$REPO" ] && [ "${ORIGIN##*github.com:}" != "$REPO" ]; then
  NAME="${REPO##*/}"
  mkdir -p "$HOME/.devflow/projects"
  STATE="$HOME/.devflow/projects/$NAME"
  PDIRFILE="$HOME/.devflow/projects/$NAME.dir"
fi
# First-run checklist: fail early with the fix, not halfway through.
if ! xcrun --find swiftc >/dev/null 2>&1; then
  echo "x Xcode command line tools are missing (the widget is compiled on your Mac). Run: xcode-select --install" >&2
  exit 1
fi
command -v git >/dev/null 2>&1 || { echo "x git is missing" >&2; exit 1; }
if [ -n "${CLAUDE_PROJECT_DIR:-}" ]; then
  # Touching the folder now makes macOS ask for Files access here, while you are watching, not later in the background.
  ls "$CLAUDE_PROJECT_DIR" >/dev/null 2>&1 || echo "! macOS blocked access to $CLAUDE_PROJECT_DIR. Allow it in System Settings > Privacy & Security > Files and Folders, or local branches stay invisible." >&2
else
  echo "! CLAUDE_PROJECT_DIR is not set: run this from the project so the widget can find your local branches." >&2
fi
mkdir -p "$APP/Contents/MacOS" "$HOME/.devflow"
if [ ! -d "$STATE/.git" ]; then
  git clone --quiet --depth 1 --single-branch --branch wf-state "https://github.com/$REPO" "$STATE" || echo "warning: clone of wf-state failed (no GitHub access yet?)"
fi
swiftc -O "$SRC" -o "$APP/Contents/MacOS/ProgressWidget"
# One stable code identity: every rebuild is signed with the same certificate, so macOS keeps the folder permission you gave once.
IDENT="Devflow Widget"
KC="$HOME/Library/Keychains/login.keychain-db"
if ! security find-certificate -c "$IDENT" >/dev/null 2>&1; then
  T="$(mktemp -d)"
  printf '[req]\ndistinguished_name=dn\nx509_extensions=ext\nprompt=no\n[dn]\nCN=%s\n[ext]\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=critical,codeSigning\nbasicConstraints=critical,CA:false\n' "$IDENT" > "$T/o.cnf"
  if openssl req -x509 -newkey rsa:2048 -nodes -keyout "$T/k.pem" -out "$T/c.pem" -days 3650 -config "$T/o.cnf" >/dev/null 2>&1 \
    && openssl pkcs12 -export -inkey "$T/k.pem" -in "$T/c.pem" -out "$T/i.p12" -passout pass:devflow >/dev/null 2>&1 \
    && security import "$T/i.p12" -k "$KC" -P devflow -A >/dev/null 2>&1; then echo "Created signing identity '$IDENT'."
  else echo "! Could not create the signing identity; falling back to ad-hoc (macOS may ask for folder access again after updates)." >&2; fi
  rm -rf "$T"
fi
if security find-certificate -c "$IDENT" >/dev/null 2>&1; then SIGN="$IDENT"; else SIGN="-"; fi
if [ -n "${CLAUDE_PROJECT_DIR:-}" ]; then echo "$CLAUDE_PROJECT_DIR" > "$PDIRFILE"; fi
mkdir -p "$HOME/.devflow/widget"
shasum -a 256 "$SRC" | cut -d' ' -f1 > "$HOME/.devflow/widget/installed-version"
cat > "$APP/Contents/Info.plist" <<'PL'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleName</key><string>Progress Widget</string>
<key>CFBundleIdentifier</key><string>dev.devflow.progresswidget</string>
<key>CFBundleExecutable</key><string>ProgressWidget</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>LSUIElement</key><true/>
</dict></plist>
PL
codesign -f -s "$SIGN" -i dev.devflow.progresswidget "$APP" || echo "! codesign failed" >&2
LA="$HOME/Library/LaunchAgents/dev.devflow.progresswidget.plist"
cat > "$LA" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>dev.devflow.progresswidget</string>
<key>ProgramArguments</key><array><string>$APP/Contents/MacOS/ProgressWidget</string></array>
<key>RunAtLoad</key><true/>
<key>KeepAlive</key><true/>
</dict></plist>
PL
launchctl unload "$LA" 2>/dev/null || true
launchctl load "$LA"
echo "Progress Widget installed and running."
echo "Done. Check everything with: node devflow/bin/devflow.mjs doctor"
