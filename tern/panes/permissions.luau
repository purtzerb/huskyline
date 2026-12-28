-- "Permissions": what each project may do without asking, in one sentence each, and how they want to be told things.

local ui = tern.ui
local rows = require("./rows")
local words = require("./words")

local permissions = { id = "permissions", behind = "system", label = "Permissions", title = "Permissions", every = 30_000 }

local SHEET_MS = 100_000
local LEVELS = { { "prepare", "Only prepare" }, { "ask", "Ask me" }, { "trust", "By yourself" } }

function permissions.new()
	return { busy = {} }
end

function permissions.load(vs, h, done)
	h.ask("trustView", {}, function(data, problem)
		vs.data = data or vs.data
		done(problem)
	end)
end

function permissions.view(vs, h): { any }
	local nodes = { h.head("Permissions") }
	for i, p in vs.data.projects do
		local buttons = {}
		for n, level in LEVELS do
			buttons[n] = ui.button(level[2], { key = level[1], size = "sm", on = p.level == level[1], busy = vs.busy[p.project], actions = { click = h.tap("level", `{level[1]}:{p.project}`) } })
		end
		table.insert(nodes, ui.node("col", { key = `p{i}`, gap = "sm" }, { words.plain(p.says), ui.node("row", { key = "levels", gap = "xs", wrap = true }, buttons) }))
	end
	table.insert(nodes, words.muted(vs.data.always))
	if #vs.data.preferences > 0 then
		table.insert(nodes, ui.rule("How you want to be told things"))
	end
	for i, one in vs.data.preferences do
		table.insert(nodes, rows.row(`w{i}`, one.text, "", nil, { ui.button("Undo", { key = "undo", size = "sm", variant = "quiet", busy = vs.busy[one.id], actions = { click = h.tap("forget", one.id) } }) }))
	end
	if #vs.data.alone > 0 then
		local list = {}
		for i, one in vs.data.alone do
			list[i] = rows.row(`a{i}`, one.text, "", words.dots({ one.project, words.ago(one.at) }, 2))
		end
		table.insert(nodes, h.fold("alone", `Started by itself in the last 7 days · {#list}`, { ui.node("col", { key = "list", gap = "md" }, list) }))
	end
	return { ui.node("col", { key = "page", gap = "lg", max = { w = "90ch" } }, nodes) }
end

--- One change on the server. A second tap before the answer does nothing.
local function send(vs, h, name: string, path: string, body, after)
	-- On the Mac more freedom waits for their finger.
	body.client = h.hand()
	if vs.busy[name] then
		return
	end
	vs.busy[name] = true
	h.as_owner(path, body, function(result, problem)
		vs.busy[name] = nil
		if problem then
			h.toast("error", problem)
		elseif after then
			after(result)
		end
		h.reload("permissions", true)
		h.render()
	end, SHEET_MS)
end

function permissions.tap(vs, h, verb: string, arg: string)
	if verb == "level" then
		local level, project = string.match(arg, "^(%a+):(.+)$")
		for _, p in vs.data.projects do
			if p.project ~= project or p.level == level then
				continue
			end
			local function set()
				send(vs, h, project, "/trust/set", { project = project, level = level }, function(now)
					h.offer_undo(now.says, function()
						send(vs, h, project, "/trust/undo", { project = project, at = now.at })
					end)
				end)
			end
			if level == "trust" then
				-- The only one that lets something reach people without them.
				h.confirm(`Let {project} go live without asking you?`, `The lead then releases by itself and tells you afterwards. {vs.data.always}`, "Yes, by yourself", set)
			else
				set()
			end
		end
	elseif verb == "forget" then
		send(vs, h, arg, "/trust/preference-undo", { id = arg }, function(result)
			h.toast("success", if result.back then `As before: {result.back}` else "Taken back")
		end)
	end
end

function permissions.act() end

return permissions
