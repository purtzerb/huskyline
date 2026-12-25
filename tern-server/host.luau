--!strict
-- Runs in Tern's session daemon, which starts at login, needs no window, and may read Documents, which a launchd job of
-- our own may not. Every half minute it lets `service.mjs` decide whether the server has to be started. All the rules,
-- such as how long to wait after repeated crashes, are there.

local SERVICE = `{tern.plugin.dir}/../src/service.mjs`
local TERN = "/Applications/Tern.app/Contents/MacOS/tern"

-- A daemon with no tab and nothing attached stops after a minute, and this watch with it. Listening to its events counts
-- as being attached. `hold.sh` ends the listener when its stdin closes, which Tern does when this plugin goes.
local holding = false

local function hold()
	if not holding then
		tern.process.spawn({ "/bin/sh", "hold.sh", TERN }, {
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
