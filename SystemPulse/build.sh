#!/bin/zsh
# Builds SystemPulse.app next to this script. Pass --install to copy it to ~/Applications and launch it.
set -euo pipefail
cd "$(dirname "$0")"
APP=SystemPulse.app
rm -rf $APP
mkdir -p $APP/Contents/MacOS
swiftc -O -target arm64-apple-macos14.0 -o $APP/Contents/MacOS/SystemPulse main.swift
cat > $APP/Contents/Info.plist <<'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>SystemPulse</string>
  <key>CFBundleIdentifier</key><string>local.systempulse</string>
  <key>CFBundleExecutable</key><string>SystemPulse</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>1.0</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>LSMinimumSystemVersion</key><string>14.0</string>
  <key>LSUIElement</key><true/>
</dict></plist>
EOF
codesign --force --deep -s - $APP
echo "Built $(pwd)/$APP"
if [[ "${1:-}" == "--install" ]]; then
  pkill -x SystemPulse 2>/dev/null || true
  mkdir -p ~/Applications
  rm -rf ~/Applications/$APP
  cp -R $APP ~/Applications/
  open ~/Applications/$APP
  echo "Installed and launched ~/Applications/$APP"
fi
