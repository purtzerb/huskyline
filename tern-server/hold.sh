#!/bin/sh
# Keeps a listener on Tern's daemon (`$1 events`) for exactly as long as the plugin that started this holds its stdin
# open. A daemon that upgrades itself drops the plugin without telling it, so stopping the listener cannot be left to it.
exec 3<&0
"$1" events >/dev/null 2>&1 &
listener=$!
(read -r _ <&3; kill "$listener") >/dev/null 2>&1 &
reader=$!
wait "$listener"
kill "$reader" 2>/dev/null
