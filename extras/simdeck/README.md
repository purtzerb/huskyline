# Simdeck

The iOS simulator and the Android emulator side by side in a [Tern](https://stencil.so/tern) pane, live, for you and your coding agent at once.
You see what the agent taps. You draw on the screen, and the agent gets the picture with the elements and source files under your marks. It
is told about crashes, freezes, new errors and jumps in CPU or memory without asking.

It finds the React Native app from the folder you are in, starts its dev server (or uses the one that runs), picks devices, and builds the app
when it is not installed. Written for Expo and plain React Native;
so far it has run with Expo apps.

## What you need

| | Without it |
|---|---|
| macOS with Apple silicon, Node 22 or newer | It does not run. |
| Xcode with a simulator, CocoaPods | Android only |
| Android Studio with an emulator, and `brew install scrcpy` | iOS only |
| Tern | Open the printed address in any browser |
| omp or Claude Code | You still have the page. Drawings and warnings arrive by themselves only in omp. |

## Install

In this folder:

```sh
npm ci
tern plugin link "$PWD/tern"        # adds the command "Open simulators side by side"
```

`tern` is `/Applications/Tern.app/Contents/MacOS/tern` when your shell does not know it.

**omp.** Add this under `mcpServers` in `~/.omp/agent/mcp.json`, with your own path:

```json
"simdeck": {"type": "stdio", "command": "node", "args": ["/path/to/simdeck/src/mcp.mjs"]}
```

and one file, so that warnings and drawings reach the chat:

```sh
echo "export { default } from \"$PWD/omp/simdeck.ts\";" > ~/.omp/agent/extensions/simdeck.ts
```

**Claude Code.** `claude mcp add --scope user simdeck -- node "$PWD/src/mcp.mjs"`

Then go to an app and run `node /path/to/simdeck/src/cli.mjs up`, or use the Tern command. Chats opened from now on have the tools.
[AGENTS.md](AGENTS.md) says how an agent uses them.

## A backend

An app that needs a database or an API names them in its `package.json`. They start in this order, before the app:

```json
"simdeck": {"services": [
  {"name": "Database", "run": "docker compose up -d --wait", "cwd": "../.."},
  {"name": "API", "run": "npm run dev", "cwd": "../api", "ready": "http://localhost:3000/api/health"}
]}
```

`worktreeFiles` lists files git ignores, such as `.env.local`, that a new worktree gets from the main checkout.

## What it may do

- The server listens on `127.0.0.1:4717` only and refuses web pages from elsewhere. It has no password: any program on this Mac can use it, also
  one of another user account.
- It runs the commands in `package.json` of the app you open, as `npm start` would. Open only apps you trust.
- It starts simulators, emulators, dev servers and builds. `stop` closes what it started itself; containers stay up.
- Builds, logs and drawings lie in `~/.local/state/simdeck`. It sends nothing anywhere. A build may load packages, as it always does.

## Honest limits

- It has run on one Mac, and with Expo apps only.
- One app has one iPhone and one Android device. Agents in the same folder share them. Several apps, and worktrees, each get their own.
- A device somebody else uses is never taken. When none is free, the agent has to ask which one.
- Emulators take a lot of memory. Nothing here limits how many are open.

## Take it off

```sh
node src/cli.mjs stop                       # in each app that is open
pkill -f simdeck/src/server.mjs
tern plugin unlink simdeck
rm ~/.omp/agent/extensions/simdeck.ts       # and its part in mcp.json, or: claude mcp remove simdeck
```

Then delete `~/.local/state/simdeck` and this folder.

## Licence

[MIT](LICENSE). `npm ci` loads [`@expo/serve-sim`](https://github.com/expo/expo-device-hub) (Apache 2.0, first made by Evan Bacon), which captures
the iOS simulator, and `ws`, `zod` and the MCP SDK (MIT). `scrcpy` (Apache 2.0) comes from Homebrew. None of them is copied into this repository.
