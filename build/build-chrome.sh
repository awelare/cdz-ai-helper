#!/usr/bin/env bash
set -e
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TMP="$ROOT/.tmp-firefox"
OUT="$ROOT/dist/cdz-ai-helper-firefox.zip"
rm -rf "$TMP"
mkdir -p "$TMP" "$ROOT/dist"
cp manifest.json "$TMP/manifest.json"
cp background.js content.js options.html options.js "$TMP/"
cp -r icons "$TMP/"
cd "$TMP"
zip -r "$OUT" . -x "*.DS_Store" >/dev/null
cd "$ROOT"
rm -rf "$TMP"
echo "Firefox: $OUT"