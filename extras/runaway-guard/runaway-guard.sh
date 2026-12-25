#!/bin/bash
# Kills runaway process trees before they take the Mac down.
#  - any process with more than MAX_CHILDREN live children: kill children + parent
#  - any single process using more than MAX_GB of memory (incl. compressed): kill it
#  - swap above SWAP_WARN_GB: notify only
# KEEP names more programs that are never stopped, like KEEP='ollama|Xcode'.
# A process owned by root is never touched. One that cannot be stopped is logged once an hour, and Huskyline reads that.
MAX_CHILDREN=${MAX_CHILDREN:-300}
# An iPhone simulator is one process with all of iOS below it: 277 to 302 with the app and a test open (Dec 25).
MAX_SIMULATOR=${MAX_SIMULATOR:-600}
MAX_GB=${MAX_GB:-40}
SWAP_WARN_GB=${SWAP_WARN_GB:-60}
# DRY=1 only says what it would stop.
DRY=${DRY:-0}
# The tools and the log can be swapped for others, for the tests.
LOG=${GUARD_LOG:-$HOME/Library/Logs/runaway-guard.log}
PS=${GUARD_PS:-/bin/ps}
TOP=${GUARD_TOP:-/usr/bin/top}
NOTIFY=${GUARD_NOTIFY:-/usr/bin/osascript}
STAMPS=$(dirname "$LOG")
PROTECT='(^|/)(kernel_task|launchd|WindowServer|loginwindow|Finder|Dock|com\.apple\.Virtualization[^/]*)$'
# Virtual machines are meant to be large: Docker, Lima and Colima, Android's emulator, Parallels, VMware. Their size is no reason.
MACHINES='(^|/)(qemu-system-[^/]*|com\.docker\.(virtualization|krun|hyperkit)|limactl|vfkit|krunkit|prl_vm_app|vmware-vmx)$'
KEEP=${KEEP:-}
# Commands can hold a password, so only you may read what is noted.
umask 077
[ ! -f "$LOG" ] || chmod 600 "$LOG"

note() {
  echo "$(date '+%F %T') $1" >>"$LOG"
  # Handed over as a value: in the script itself, the command of some program could be run.
  "$NOTIFY" -e 'on run said' -e 'display notification (item 1 of said) with title "Runaway guard"' -e 'end run' "$1" >/dev/null 2>&1
}

# protected pid command: macOS itself, by its program, and what KEEP names, anywhere in the command
protected() {
  local program
  program=$("$PS" -o comm= -p "$1")
  printf '%s\n' "$program" | /usr/bin/grep -Eq "$PROTECT" && return 0
  [ -n "$KEEP" ] && printf '%s\n%s\n' "$program" "$2" | /usr/bin/grep -Eq "$KEEP"
}

# Belongs to root, so this script cannot stop it, and should not.
system() {
  [ "$("$PS" -o uid= -p "$1" | tr -d ' ')" = 0 ]
}

# No longer running; what is left of one that ended (a zombie) holds nothing. A very big one takes a while to go.
gone() {
  local state try
  for try in 1 2 3 4 5 6 7 8 9 10; do
    state=$("$PS" -o stat= -p "$1" | tr -d ' ')
    { [ -z "$state" ] || [ "${state#Z}" != "$state" ]; } && return 0
    [ "$try" = 10 ] || sleep 1
  done
  return 1
}

# once_an_hour pid text
once_an_hour() {
  local stamp="$STAMPS/.runaway-guard-stuck-$1"
  [ -f "$stamp" ] && [ $(($(date +%s) - $(stat -f %m "$stamp"))) -le 3600 ] && return
  touch "$stamp"
  note "$2"
}
# could_not pid what command
could_not() { once_an_hour "$1" "Could not stop $1 $2: $3"; }
/usr/bin/find "$STAMPS" -maxdepth 1 -name '.runaway-guard-stuck-*' -mtime +1 -delete

kill_tree() {
  local pid=$1
  local kids
  kids=$("$PS" -axo pid=,ppid= | /usr/bin/awk -v p="$pid" '$2==p{print $1}')
  kill -STOP "$pid" 2>/dev/null
  for k in $kids; do kill_tree "$k"; done
  kill -9 "$pid" 2>/dev/null
}

# 1. Fork storms
"$PS" -axo ppid=,stat= | /usr/bin/awk '$2 !~ /Z/ {c[$1]++} END {for (p in c) if (p>1) print p, c[p]}' |
while read -r ppid count; do
  if [ "$count" -gt "$MAX_CHILDREN" ]; then
    cmd=$("$PS" -o command= -p "$ppid" | cut -c1-120)
    case "$cmd" in launchd_sim\ *|*/launchd_sim\ *) [ "$count" -gt "$MAX_SIMULATOR" ] || continue ;; esac
    protected "$ppid" "$cmd" && continue
    what="with $count child processes"
    if system "$ppid"; then
      could_not "$ppid" "$what" "$cmd"
      continue
    fi
    [ "$DRY" = 1 ] && { once_an_hour "$ppid" "Would stop $ppid $what: $cmd"; continue; }
    kill_tree "$ppid"
    if gone "$ppid"; then note "Killed $ppid $what: $cmd"; else could_not "$ppid" "$what" "$cmd"; fi
  fi
done

# 2. Single huge process (top MEM includes compressed memory)
"$TOP" -l 1 -o mem -n 5 -stats pid,mem,command 2>/dev/null | /usr/bin/awk 'NR>1 && $1 ~ /^[0-9]+$/ {print $1, $2}' |
while read -r pid mem; do
  gb=0
  case "$mem" in
    *T) gb=$(( ${mem%T} * 1024 )) ;;
    *G) gb=${mem%G}; gb=${gb%%[!0-9]*} ;;
  esac
  if [ "${gb:-0}" -ge "$MAX_GB" ]; then
    full=$("$PS" -o command= -p "$pid" | cut -c1-120)
    protected "$pid" "$full" && continue
    "$PS" -o comm= -p "$pid" | /usr/bin/grep -Eq "$MACHINES" && continue
    if system "$pid"; then
      could_not "$pid" "using $mem" "$full"
      continue
    fi
    [ "$DRY" = 1 ] && { once_an_hour "$pid" "Would stop $pid using $mem: $full"; continue; }
    kill -TERM "$pid" 2>/dev/null; sleep 3; kill -9 "$pid" 2>/dev/null
    if gone "$pid"; then note "Killed $pid using ${mem}: $full"; else could_not "$pid" "using $mem" "$full"; fi
  fi
done

# 3. Swap warning (at most once an hour)
used_mb=$(/usr/sbin/sysctl -n vm.swapusage | /usr/bin/awk '{for(i=1;i<=NF;i++) if($i=="used") {v=$(i+2); sub("M","",v); print int(v)}}')
stamp="$HOME/Library/Logs/.runaway-guard-swapwarn"
if [ "${used_mb:-0}" -gt $(( SWAP_WARN_GB * 1024 )) ]; then
  if [ ! -f "$stamp" ] || [ $(( $(date +%s) - $(stat -f %m "$stamp") )) -gt 3600 ]; then
    touch "$stamp"
    note "Swap at $(( used_mb / 1024 )) GB. Check Activity Monitor (Memory tab)."
  fi
fi
