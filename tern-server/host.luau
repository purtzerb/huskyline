--!strict
-- Runs in Tern's session daemon, which starts at login, needs no window, and may read Documents, which a launchd job of
-- our own may not. Every half minute it lets `service.mjs` decide whether the server has to be started. All the rules,
-- such as how long to wait after repeated crashes, are there.

local SERVICE = `{tern.plugin.dir}/../src/service.mjs`
-- Tern's installer takes the home folder's Applications where the Mac's own cannot be written.
local APP = "/Applications/Tern.app/Contents"
local TERN = `{if pcall(tern.fs.read, `{APP}/Info.plist`, 1024 * 1024) then "" else tern.getenv("HOME") or ""}{APP}/MacOS/tern`

-- A daemon with no tab and nothing attached stops after a minute, and this watch with it. Listening to its events counts
-- as being attached. `hold.sh` ends the listener when its stdin closes, which Tern does when this plugin goes.
local holding = false

-- A phone gets a changed style sheet only while it is connected. When it comes back, Tern 1.0.1 throws away the one that
-- comes with the welcome, so it would draw what a pane has now with the styles from before. Asking for a plugin that does
-- not exist restarts none and sends every window all styles again.
local NONE = "send-styles-again"

local function came(line: string)
	local ok, event = pcall(tern.json.decode, line)
	if ok and type(event) == "table" and event.event == "client_connected" and event.kind == "remote" then
		tern.process.run({ TERN, "plugin", "reload", NONE }, { timeout_ms = 20_000 }, function() end)
	end
end

local function hold()
	if not holding then
		tern.process.spawn({ "/bin/sh", "hold.sh", TERN }, {
			stdout = came,
			exit = function()
				holding = false
			end,
		})
		holding = true
	end
end

local function keep()
	-- The next look is booked first, and nothing missing at this moment, such as node during an update, ends the watch.
	tern.timer(30_000, keep)
	pcall(hold)
	pcall(tern.process.run, { "node", SERVICE, "ensure" }, { timeout_ms = 20_000 }, function() end)
end

keep()
