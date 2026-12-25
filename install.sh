#!/bin/sh
# Puts Huskyline on this Mac: ./install.sh
# Takes it off again:         ./install.sh uninstall          (add --data for settings, data and sign-ins too)
set -eu
here=$(cd "$(dirname "$0")" && pwd)
command -v git >/dev/null || { echo "Huskyline needs git: xcode-select --install"; exit 1; }
node=$(command -v node || true)
for path in /opt/homebrew/bin/node /usr/local/bin/node; do [ -n "$node" ] || { [ -x "$path" ] && node=$path; }; done
[ -n "$node" ] || { echo "Huskyline needs Node 22.13 or newer: brew install node"; exit 1; }
exec "$node" "$here/src/setup.mjs" "$@"
