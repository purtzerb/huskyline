#!/bin/sh
# Says of each client that comes to Tern's daemon a line of JSON (`$1 events`), and keeps that listener for exactly as long
# as the plugin that started this holds its stdin open. A daemon that upgrades itself drops the plugin without telling it,
# so stopping the listener cannot be left to it.
exec 3<&0
"$1" events --filter client_connected 2>/dev/null &
listener=$!
(read -r _ <&3; kill "$listener") >/dev/null 2>&1 &
reader=$!
wait "$listener"
kill "$reader" 2>/dev/null
