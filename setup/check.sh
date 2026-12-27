#!/bin/sh
# What of the setup is there already. It only looks: no password, no question, nothing changed.
#   sh setup/check.sh                 what is there and what is missing, then the notes
#   sh setup/check.sh note "<words>"  adds a line to the notes, so that another chat can go on
# Works on a Mac that has nothing yet, so it is plain sh.
root=$(cd "$(dirname "$0")/.." && pwd)
settings=${HUSKYLINE_HOME:-$HOME/.config/huskyline}
notes=${XDG_STATE_HOME:-$HOME/.local/state}/huskyline-setup/notes.txt
PATH=$PATH:/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin

if [ "$1" = note ]; then
  [ -n "$2" ] || { echo 'Say what to note' >&2; exit 1; }
  mkdir -p "$(dirname "$notes")" && chmod 700 "$(dirname "$notes")"
  printf '%s  %s\n' "$(date '+%Y-%m-%d %H:%M')" "$2" >> "$notes"
  exit
fi

there() { printf 'there    %-12s %s\n' "$1" "$2"; }
missing() { printf 'missing  %-12s %s\n' "$1" "$2"; }
look() { # name, program, the words that print its version
  if command -v "$2" > /dev/null 2>&1; then there "$1" "$("$2" $3 2> /dev/null | head -1)"; else missing "$1" "$4"; fi
}

[ "$(uname)" = Darwin ] || { echo 'This is not a Mac. Huskyline runs only there so far; omp and Tern run on Windows and Linux too.' >&2; exit 1; }
there mac "macOS $(sw_vers -productVersion), $(uname -m), $(($(/usr/sbin/sysctl -n hw.memsize) / 1073741824)) GB memory, $(df -g "$HOME" | awk 'NR==2 {print $4}') GB free"
if xcode-select -p > /dev/null 2>&1; then there tools "git and Apple's command line tools"; else missing tools "Apple's command line tools (git)"; fi
look homebrew brew --version 'installs the rest'
if command -v node > /dev/null 2>&1; then
  if node -e 'const [a, b] = process.versions.node.split("."); process.exit(a > 22 || (a == 22 && b >= 13) ? 0 : 1)'; then there node "$(node --version)"; else missing node "22.13 or newer; this is $(node --version)"; fi
else missing node '22.13 or newer'; fi
if [ -d /Applications/Tern.app ] || [ -d "$HOME/Applications/Tern.app" ]; then
  if command -v tern > /dev/null 2>&1; then there tern 'the app and its command'; else missing tern 'its command: open Tern once'; fi
else missing tern 'the terminal the panes live in'; fi
look omp omp --version 'the agent the lead chat runs in'
if command -v omp > /dev/null 2>&1; then
  if omp models 2> /dev/null | grep -q '^No models'; then missing omp-sign-in 'no plan or key yet'; else there omp-sign-in 'omp has models to use'; fi
  if [ "$(omp config get hideThinkingBlock 2> /dev/null)" = true ]; then there view 'calm: thinking hidden'; else missing view 'the calm view'; fi
  if omp config get bash.patterns 2> /dev/null | grep -q 'rm -r\*'; then there guards 'omp asks before dangerous commands'; else missing guards 'omp runs everything without asking'; fi
fi
look claude claude --version 'only if you want it too'
if command -v gh > /dev/null 2>&1; then
  if gh auth status > /dev/null 2>&1; then there github "signed in"; else missing github 'sign-in'; fi
else missing github 'the gh command'; fi
if command -v op > /dev/null 2>&1; then
  # Asks whether the entry is there, not for what is in it.
  if security find-generic-password -s huskyline-op-agents > /dev/null 2>&1; then there 1password 'the command, and a token for agents in the Keychain'; else missing 1password 'a token for agents'; fi
else missing 1password 'the op command'; fi
if [ -f "$settings/config.json" ]; then there huskyline "settings in $settings"; else missing huskyline "sh $root/install.sh"; fi
if [ -d "$settings/.git" ] && git -C "$settings" remote get-url origin > /dev/null 2>&1; then there copy 'the settings have a copy on GitHub; check that it is private'; else missing copy 'a private copy of the settings on GitHub, only if you want one'; fi
if [ -f "$settings/lead/rules.md" ] && grep -q '^## How to talk' "$settings/lead/rules.md"; then there talk 'rules from the first talk'; else missing talk 'the first talk with the lead'; fi

echo
if [ -s "$notes" ]; then echo "Notes ($notes):"; cat "$notes"; else echo 'No notes yet: nobody has begun here.'; fi
