# Finds the repo's own hooks: `$own` is the folder git would have used without `core.hooksPath` from guard.mjs. That may itself
# have come from the environment.
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
own=
i=0
while [ "$i" -lt "${GIT_CONFIG_COUNT:-0}" ]; do
  eval "key=\${GIT_CONFIG_KEY_$i} value=\${GIT_CONFIG_VALUE_$i}"
  [ "$key" = core.hooksPath ] && [ ! "$value" -ef "$here" ] && own=$value
  i=$((i + 1))
done
[ -n "$own" ] || own=$(GIT_CONFIG_COUNT=0 git config --type=path core.hooksPath)
[ -n "$own" ] || own=$(git rev-parse --git-common-dir)/hooks
