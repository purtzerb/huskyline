#!/bin/sh
# Builds "Huskyline Mail" on this Mac, from the one page beside this. macOS ties its permission to exactly this build: a changed or
# rebuilt one has to be allowed again.
set -e
here=$(cd "$(dirname "$0")" && pwd)
app="$HOME/Applications/Huskyline Mail.app"
if [ -e "$app" ]; then
  echo "It is there already: $app"
  exit
fi
if ! xcrun --find swiftc > /dev/null 2>&1; then
  echo "This needs Apple's command line tools. Run: xcode-select --install"
  exit 1
fi
# Made elsewhere and moved at the end, so that a build that failed leaves nothing that looks like the helper.
work=$(mktemp -d)
trap 'rm -r -f "$work"' EXIT
new="$work/new.app"
mkdir -p "$new/Contents/MacOS"
cat > "$new/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>huskyline.mail</string>
<key>CFBundleName</key><string>Huskyline Mail</string>
<key>CFBundleExecutable</key><string>mail</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
<key>CFBundleShortVersionString</key><string>1</string>
<key>CFBundleVersion</key><string>1</string>
<key>LSMinimumSystemVersion</key><string>13.0</string>
<key>LSUIElement</key><true/>
</dict></plist>
PLIST
xcrun swiftc -O "$here/main.swift" -o "$new/Contents/MacOS/mail"
# "runtime" keeps other programs from putting code of theirs into it.
codesign --sign - --options runtime --force "$new" 2> /dev/null
codesign --verify --strict "$new"
mkdir -p "$HOME/Applications"
mv "$new" "$app"
echo "Built: $app"
