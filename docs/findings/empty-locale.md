# Dates come out as "M11 23, Mon"

**Versions:** omp 19.8.11, Node 25.2.1, macOS. **State:** proven, workaround, not reported as of Dec 24, 2026.

## What you see

Date tests fail when an agent runs them and pass in your own terminal. Node writes `M11 23, Mon` in place of `Mon, Nov 23`.

## Reproduce

In a command that an agent runs in omp on macOS:

```sh
echo "LC_ALL=[${LC_ALL-unset}] LANG=[$LANG] LC_CTYPE=[$LC_CTYPE]"
# LC_ALL=[] LANG=[C] LC_CTYPE=[en_US.UTF-8]

DATE='console.log(new Date(2026,10,23).toLocaleDateString(undefined,{weekday:"short",month:"short",day:"numeric"}))'
node -e "$DATE"                      # M11 23, Mon
env -u LC_ALL node -e "$DATE"        # Mon, Nov 23
LC_ALL=en_US.UTF-8 node -e "$DATE"   # Mon, Nov 23
```

## Cause

`LC_ALL` is set to an **empty** string. Node then uses the locale `und` (undetermined), as `Intl.DateTimeFormat().resolvedOptions().locale` shows. With
`LC_ALL` unset the output is right, so the empty value alone does it. The fix for [oh-my-pi#18540](https://github.com/can1357/oh-my-pi/issues/18540) set it on
purpose, in place of `C.UTF-8`, which macOS does not have. We did not trace why Node reads an empty value as `und`.

## Workaround

Put the locale before the command: `LC_ALL=en_US.UTF-8 npm test`.
