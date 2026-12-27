#!/bin/sh
# What every test has in place of Tern. Looking gives nothing; anything else is written down, and the test file fails for it.
case "$1" in
  ls) echo '{"sessions":[]}' ;;
  --version) echo 'tern 0.0.0' ;;
  *) echo "$*" >> "$HUSKYLINE_TERN_ASKED"; echo 'A test asked the real Tern for something' >&2; exit 99 ;;
esac
