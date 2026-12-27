#!/bin/sh
# Puts Huskyline on this Mac: ./install.sh
# Takes it off again:         ./install.sh uninstall          (add --data for settings, data and sign-ins too)
set -eu
[ "$(uname)" = Darwin ] || { echo "Huskyline runs only on macOS so far. omp and Tern run on Windows and Linux too."; exit 1; }
here=$(cd "$(dirname "$0")" && pwd)
# A new Mac has a `git` that only offers to install the real one, so it is run and not looked for.
git --version >/dev/null 2>&1 || { echo "Huskyline needs git. Run this, click Install in the window, and try again when it is done: xcode-select --install"; exit 1; }
node=
for path in "$(command -v node || true)" /opt/homebrew/bin/node /usr/local/bin/node; do
  [ -z "$node" ] && [ -x "$path" ] && "$path" -e 'const [a, b] = process.versions.node.split("."); process.exit(a > 22 || (a == 22 && b >= 13) ? 0 : 1)' 2>/dev/null && node=$path
done
[ -n "$node" ] || { echo "Huskyline needs Node 22.13 or newer. With Homebrew (https://brew.sh): brew install node"; exit 1; }
exec "$node" "$here/src/setup.mjs" "$@"
