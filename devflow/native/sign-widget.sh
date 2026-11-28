#!/bin/bash
# Signs the widget app with one stable certificate kept in its OWN keychain (~/.devflow/sign.keychain-db, throwaway password),
# so macOS never asks for your login keychain password. Usage: sign-widget.sh <app bundle>
APP="$1"
IDENT="Devflow Widget"
SK="$HOME/.devflow/sign.keychain-db"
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
  echo "! Could not set up the signing identity; signing ad-hoc (macOS may ask for folder access again after updates)." >&2
  codesign -f -s - -i dev.devflow.progresswidget "$APP"
fi
