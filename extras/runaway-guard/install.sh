#!/bin/bash
# Puts the guard on this Mac: ./install.sh [--dry], with MAX_GB, MAX_CHILDREN, SWAP_WARN_GB and KEEP as you want them.
# Takes it off again:         ./install.sh uninstall
set -eu
here=$(cd "$(dirname "$0")" && pwd)
label=local.runaway-guard
script="$HOME/.local/bin/runaway-guard.sh"
plist="$HOME/Library/LaunchAgents/$label.plist"
me="gui/$(id -u)"

if [ -f "$script" ] && [ ! -f "$plist" ]; then
  echo "$script is there already and is not from here, so nothing was changed."
  exit 1
fi
launchctl bootout "$me/$label" 2>/dev/null || true
if [ "${1:-}" = uninstall ]; then
  rm -f "$plist" "$script"
  echo "The guard is off. Its log is still in ~/Library/Logs/runaway-guard.log."
  exit 0
fi
[ "${1:-}" = --dry ] && DRY=1
mkdir -p "$HOME/.local/bin" "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"
install -m 755 "$here/runaway-guard.sh" "$script"
rm -f "$plist"
set_to() { /usr/bin/plutil -insert "$@" "$plist"; }
/usr/bin/plutil -create xml1 "$plist"
set_to Label -string "$label"
set_to ProgramArguments -array
set_to ProgramArguments.0 -string "$script"
set_to RunAtLoad -bool true
set_to StartInterval -integer 10
set_to EnvironmentVariables -dictionary
for name in MAX_GB MAX_CHILDREN SWAP_WARN_GB KEEP DRY; do
  [ -z "${!name:-}" ] || set_to "EnvironmentVariables.$name" -string "${!name}"
done
launchctl bootstrap "$me" "$plist"
echo "The guard looks every ten seconds$([ "${DRY:-0}" = 1 ] && echo ' and only says what it would stop'). Log: ~/Library/Logs/runaway-guard.log"
