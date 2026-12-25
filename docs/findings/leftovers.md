# Watchman and Gradle hold memory after the work is over

**Where:** Watchman from Homebrew, Gradle and Kotlin daemons of Android builds, December 2026. **State:** proven; cleaned up here when you turn it on.

## Watchman

It keeps every folder it was ever asked to follow, including copies of the code that are finished. Dropping a folder (`watchman watch-del`) gives **no memory back**; only ending
Watchman does. It starts again when a program asks for it.

`features.watchman` drops folders under `~/.cache` and `/private/tmp` that are gone, or that nothing has used for two hours. Over 4 GB it shuts Watchman down, when no release,
test run or Metro needs it. It uses `watchman debug-get-subscriptions` to ask whether anybody is still listening. The code is `src/watchman.mjs`.

## Gradle and Kotlin

A build leaves a daemon behind for the next one. We found one that kept 13.4 GB for an hour after its build had ended.

`features.daemons` ends those that an agent's build left behind, once they have done nothing for a while. They are known by the chat's id in their environment, so Android Studio's
and your own are left alone. The code is `src/daemons.mjs`.

By hand: `./gradlew --stop`.
