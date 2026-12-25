--!strict
-- Opens the simulators for the app in the focused pane's folder, or brings them forward if already open.

local function folder(cx, id: number): string
	for _, pane in cx.session:panes() do
		if pane.pane == id then
			return pane.cwd or ""
		end
	end
	return ""
end

local function open(cx, owner: number, url: string)
	cx.browser:call({ op = "blocks" }):next(function(result, err, cx)
		local found = result and result.ok
		local blocks = found and (found.blocks or found) or {}
		for _, block in blocks do
			if block.url == url then
				cx.layout:focus(block.block)
				return
			end
		end
		cx.browser
			:call({ op = "open", owner = owner, url = url, how = "beside", profile = tern.json.null })
			:next(function(opened, failure, cx)
				local problem = failure or (opened and opened.error and opened.error.message)
				if problem then
					cx:toast("error", "Simdeck could not open", tostring(problem))
				end
			end)
	end)
end

tern.command({
	id = "open",
	title = "Open simulators side by side",
	icon = "play",
	run = function(cx)
		local owner = cx.session:focused()
		if not owner then
			cx:toast("info", "Open a tab first", "Simulators open beside the block you are in")
			return
		end
		-- A login shell finds node wherever Homebrew or a version manager put it.
		tern.process.run(
			{ "/bin/zsh", "-lc", 'cli="$PWD/../src/cli.mjs"; cd "${1:-$HOME}" && exec node "$cli" up', "simdeck", folder(cx, owner) },
			{ timeout_ms = 15000 },
			function(result, cx)
				if result.status ~= 0 then
					cx:toast("error", "Simdeck could not start", result.stderr)
					return
				end
				open(cx, owner, (string.gsub(result.stdout, "%s+$", "")))
			end
		)
	end,
})
