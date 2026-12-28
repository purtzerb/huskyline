-- "Now": what the owner asked for and what is under way, each matter once: how far it is, how many agents are on it, and what of it waits for
-- them in Decide. What has not begun stands below, by project and in their order. A tap opens one in its place, with their words, what was
-- done, what came of it, and all they can do with it. What is finished stands on "Done" (done.luau). Its id is "requests", as links lead there.

local ui = tern.ui
local look = require("./look")
local needs = require("./needs")
local pictures = require("./pictures")
local rows = require("./rows")
local talk = require("./talk")
local words = require("./words")

local FIRST = 8
--- Out, whether or not anybody has it yet.
local OUT = { off = true, out = true, some = true }
local TONES = { needs = "warning", look = "success", done = "success" }
--- How far one is, in four: somebody works on it, it is built, it is out, everybody has it.
local STAGES = 4

local requests = { id = "requests", label = "Now", title = "Now", holds = "needs" }

function requests.new(saved)
	saved = saved or {}
	-- `kept` holds those they opened while new: they stay where they stand until they leave the page.
	return { project = saved.project or "", open = saved.open, busy = {}, pictures = {}, kept = {} }
end

function requests.save(vs)
	return { project = vs.project, open = vs.open }
end

--- They went to another tab.
function requests.leave(vs)
	vs.kept = {}
end

local function find(vs, id: string?): any?
	for _, list in if vs.data and id then { vs.data.open, vs.data.done } else {} do
		for _, r in list do
			if r.id == id then
				return r
			end
		end
	end
	return nil
end

function requests.load(vs, h, done)
	look.load(h.look(), h, h.render)
	h.ask("requests", {}, function(data, problem)
		if data then
			local ids = {}
			for i, r in data.open do
				ids[i] = `{r.id}{r.state}`
			end
			local shape = table.concat(ids, " ")
			if vs.shape and vs.shape ~= shape then
				h.moved("requests")
			end
			vs.data, vs.shape = data, shape
		end
		done(problem)
	end)
end

--- One of their taps: sends it and says what it does.
local function send(vs, h, name: string, body, after: ((any) -> ())?)
	local key = if type(body.id) == "string" then body.id else name
	if vs.busy[key] then
		return
	end
	vs.busy[key] = name
	h.as_owner(`/requests/{name}`, body, function(result, problem)
		vs.busy[key] = nil
		if problem then
			h.toast("error", problem)
		else
			if result.note then
				h.toast("success", result.note)
			end
			if after then
				after(result)
			end
			h.reload("requests", true)
		end
		h.render()
	end)
end

--- The open one: their words, what was done, what came of it, and their buttons.
local function detail(vs, h, r): { any }
	local said = {}
	for i, w in r.words do
		said[i] = ui.node("col", { key = `w{i}`, gap = "none" }, { h.mine(w.text), words.muted(words.when(w.at)) })
	end
	local nodes = words.nodes(
		if r.way and #r.way.steps > 0 then ui.node("col", { key = "far", gap = "sm" }, { ui.text({ ui.span("How far it is", "muted strong") }), words.way(r.way.steps) }) else nil,
		ui.node("col", { key = "said", gap = "sm" }, { ui.text({ ui.span("You asked", "muted strong") }), table.unpack(said) })
	)
	table.insert(nodes, look.of(h.look(), h, r.id))
	if r.result then
		table.insert(nodes, ui.node("col", { key = "result", gap = "sm" }, words.nodes(
			ui.text({ ui.span("What came of it", "muted strong") }),
			h.said(r.result.text, true),
			if r.result.picture then pictures.show(vs.pictures, h, r.result.picture) else nil,
			rows.link(r.result.link, "Open it")
		)))
	end
	if #r.steps > 0 then
		local list = {}
		for i, step in r.steps do
			list[i] = rows.row(`s{i}`, step.text, "", if step.state == "done" then `Finished {words.when(step.at)}` else step.state)
		end
		table.insert(nodes, h.fold(`steps-{r.id}`, `What was done · {#list}`, { ui.node("col", { key = "steps", gap = "md" }, list) }))
	end
	local busy = vs.busy[r.id] ~= nil
	table.insert(nodes, ui.node("row", { key = "from", gap = "sm", wrap = true }, words.nodes(
		h.talk_button(`request:{r.id}`),
		if r.idea then ui.button("The idea behind it", { key = "idea", size = "sm", icon = "sparkle", actions = { click = `idea={r.idea}` } }) else nil
	)))
	if not r.over then
		table.insert(nodes, ui.node("row", { key = "order", gap = "sm", wrap = true }, {
			ui.button("Move to top", { key = "top", size = "sm", icon = "arrow-up", busy = vs.busy[r.id] == "top", disabled = busy or (r.place == 1 and not r.later), actions = { click = h.tap("top", r.id) } }),
			ui.button("Up", { key = "up", size = "sm", disabled = busy or r.place == 1 or r.later, actions = { click = h.tap("up", r.id) } }),
			ui.button("Down", { key = "down", size = "sm", disabled = busy or r.later, actions = { click = h.tap("down", r.id) } }),
			ui.button("Later", { key = "later", size = "sm", on = r.later, disabled = busy, actions = { click = h.tap(if r.later then "wanted" else "later", r.id) } }),
			ui.button("Urgent", { key = "urgent", size = "sm", on = r.urgent, disabled = busy, title = "Ahead of everything in every project", actions = { click = h.tap(if r.urgent then "calm" else "urgent", r.id) } }),
		}))
	end
	local chips = {}
	for i, p in vs.data.projects do
		chips[i] = ui.button(p.name, { key = `p{i}`, size = "sm", on = p.name == r.project, disabled = busy, actions = { click = h.tap("project", `{r.id}|{p.name}`) } })
	end
	table.insert(nodes, h.fold(`project-{r.id}`, "Belongs to another project", { ui.node("row", { key = "projects", gap = "xs", wrap = true }, chips) }))
	if r.over or r.state == "checked" then
		local name = `back-{r.id}`
		table.insert(nodes, h.write(name, { key = "back", verb = "back", arg = r.id, along = true, placeholder = "Not what you meant? Say what is missing", title = "Not what I meant", off = busy }))
	end
	return nodes
end

local function stage(r): number
	if r.way and r.way.key == "everyone" then
		return 4
	elseif r.live or (r.way and OUT[r.way.key]) then
		return 3
	elseif r.state == "checked" then
		return 2
	end
	return if #r.steps > 0 then 1 else 0
end

--- One request, as it stands on Now and on Done.
function requests.card(vs, h, r): any
	local open = vs.open == r.id
	-- Opening one that is new to them says that they have seen it, which only their own tap may.
	local act = if r.unseen and not open then h.tap("look", r.id) else `open={r.id}`
	local marks = words.nodes(
		if r.urgent then ui.badge("Urgent", "error") else nil,
		if r.later then ui.badge("Later", "muted") else nil,
		if r.unseen then ui.badge("New", "success") else nil
	)
	local about = if r.state == "waiting" and r.place then `Waiting, number {r.place}` else r.label
	local far = r.way and r.way.line ~= "" and r.state ~= "waiting" and (r.live or r.state ~= "built") and r.state ~= "needs"
	local under_way = not r.over and r.state ~= "waiting"
	local bar = {}
	for i = 1, if under_way then STAGES else 0 do
		bar[i] = ui.el("i", { key = `s{i}`, role = if i <= stage(r) then "huskyline.far.on" else "huskyline.far.off" })
	end
	local agents = r.agents or 0
	local text = ui.node("col", { key = "text", gap = "xs", grow = 1, basis = 0, actions = if open then { click = act } else nil }, words.nodes(
		words.plain(r.title, "strong"),
		words.muted(words.dots({ r.project, if agents > 0 then `{words.count(agents, "agent")} on it` else nil, if open then `asked {words.when(r.at)}` else nil }, 3)),
		if #bar > 0 then ui.node("row", { key = "far", role = "huskyline.far", gap = "xs", title = about }, bar) else nil,
		ui.text({ ui.span(about, if r.way and r.label == r.way.label then words.way_tone(r.way) else TONES[r.state] or "muted"), ui.span(if far then ` · {r.way.line}` else "", "muted") }),
		if far and r.label ~= r.way.label and r.state ~= "built" then words.muted(r.way.label) else nil,
		if r.line ~= "" then words.muted(r.line) else nil
	))
	local waits = {}
	if r.need then
		waits[1] = ui.button("Waits for you in Decide", { key = "answer", size = "sm", icon = "help", actions = { click = `need={r.need}` } })
	end
	for _, one in if r.over then {} else look.waits(h.look(), r) do
		table.insert(waits, ui.button(one.line, { key = `w-{one.id}`, size = "sm", icon = "help", actions = { click = `need={one.id}` } }))
	end
	return ui.node("card", { key = r.id, selected = open, min = { w = 1 }, actions = if open then nil else { click = act } }, { ui.node("col", { key = "in", gap = "md" }, words.nodes(
		ui.node("row", { key = "top", gap = "sm", align = "start" }, { text, table.unpack(marks) }),
		if #waits > 0 then ui.node("row", { key = "waits", gap = "xs", wrap = true }, waits) else nil,
		table.unpack(if open then detail(vs, h, r) else {})
	)) })
end

--- The first few in sight, the rest folded. The one they opened is always in sight.
function requests.list(vs, h, key: string, list: { any }, first: number?): { any }
	local nodes, more = {}, {}
	for i, r in list do
		table.insert(if i <= (first or FIRST) or r.id == vs.open then nodes else more, r)
	end
	for i, r in nodes do
		nodes[i] = requests.card(vs, h, r)
	end
	if #more > 0 then
		table.insert(nodes, h.fold(`requests-{key}`, `{#more} more`, function()
			for i, r in more do
				more[i] = requests.card(vs, h, r)
			end
			return { ui.node("col", { key = "list", gap = "sm" }, more) }
		end))
	end
	return nodes
end

--- What is new to them of what is finished. What they opened stays among it, and at its place: nothing moves by being opened.
function requests.fresh(vs): { any }
	local list = {}
	for _, from in { vs.data.open, vs.data.done } do
		for _, r in from do
			if r.over and (r.unseen or vs.kept[r.id]) then
				table.insert(list, r)
			end
		end
	end
	table.sort(list, function(a, b)
		if a.since ~= b.since then
			return a.since > b.since
		end
		return a.id < b.id
	end)
	return list
end

function requests.view(vs, h): { any }
	local data = vs.data
	-- What waits for them, then what somebody works on, then what is built and on its way out. Each in their order.
	local parts, next_, open, yours, fresh = { {}, {}, {} }, {}, {}, 0, 0
	for _, r in data.open do
		if r.over then
			fresh += if r.unseen then 1 else 0
			continue
		end
		open[r.project] = (open[r.project] or 0) + 1
		if vs.project ~= "" and vs.project ~= r.project then
			continue
		end
		local waits = r.need ~= nil or r.state == "needs" or #look.waits(h.look(), r) > 0
		yours += if waits then 1 else 0
		if r.state == "waiting" and not waits and (r.agents or 0) == 0 then
			next_[r.project] = next_[r.project] or {}
			table.insert(next_[r.project], r)
		else
			table.insert(parts[if waits then 1 elseif (r.agents or 0) > 0 or r.state == "built" then 2 else 3], r)
		end
	end
	local now = parts[1]
	for i = 2, 3 do
		table.move(parts[i], 1, #parts[i], #now + 1, now)
	end
	local total, chips = 0, {}
	for i, p in data.projects do
		local n = open[p.name] or 0
		total += n
		if n > 0 or vs.project == p.name then
			table.insert(chips, ui.button(if n > 0 then `{p.name} {n}` else p.name, { key = `p{i}`, size = "sm", on = vs.project == p.name, actions = { click = `project={p.name}` } }))
		end
	end
	table.insert(chips, 1, ui.button(if total > 0 then `All {total}` else "All", { key = "all", size = "sm", on = vs.project == "", actions = { click = "project=" } }))
	local nodes = {
		h.head(if #now == 0 then "Nothing is in work" else words.dots({ `{#now} in work` .. (if yours > 0 then `, {yours} {if yours == 1 then "waits" else "wait"} for you` else "") }, 1)),
		ui.node("row", { key = "projects", gap = "xs", wrap = true }, chips),
		h.write("request-new", { key = "new", verb = "add", along = true, placeholder = if vs.project == "" then "Ask for something" else `Ask for something in {vs.project}`, title = "Ask" }),
	}
	-- A link may lead to one that is finished.
	local picked = vs.picked and vs.open == vs.picked and find(vs, vs.picked)
	if picked and picked.over then
		table.insert(nodes, requests.card(vs, h, picked))
	end
	if fresh > 0 then
		table.insert(nodes, ui.node("row", { key = "fresh" }, { ui.button(`{fresh} finished and new to you`, { key = "see", size = "sm", icon = "check", actions = { click = "done=" } }) }))
	end
	-- What they answered, wherever it was asked: all of it stands here.
	table.insert(nodes, needs.doing(h.state("needs"), h, nil, vs.project))
	if #now > 0 then
		table.insert(nodes, ui.node("col", { key = "now", gap = "sm" }, requests.list(vs, h, "now", now)))
	end
	local waiting, holds = 0, false
	for _, list in next_ do
		waiting += #list
		for _, r in list do
			holds = holds or r.id == vs.open
		end
	end
	if waiting > 0 then
		local function groups(): { any }
			local list = {}
			for i, p in data.projects do
				if next_[p.name] then
					table.insert(list, ui.node("col", { key = `g{i}`, gap = "sm" }, { ui.rule(`{p.name} · {#next_[p.name]}`), table.unpack(requests.list(vs, h, `g{i}`, next_[p.name])) }))
				end
			end
			return { ui.node("col", { key = "list", gap = "lg" }, list) }
		end
		-- With nothing in work, and around the one they opened, it is what they came for.
		table.insert(nodes, if #now == 0 or holds or vs.project ~= "" then ui.node("col", { key = "next", gap = "sm" }, { ui.text({ ui.span(`Next · {waiting}`, "muted strong") }), table.unpack(groups()) }) else h.fold("requests-next", `Next · {waiting}`, groups))
	end
	if total == 0 then
		table.insert(nodes, words.muted("Nothing is open. What you ask for in the lead chat shows up here by itself."))
	end
	-- Where they talked with the lead in the last days: an answer they read is found again here.
	table.insert(nodes, talk.lately(h.talks(), h))
	table.insert(nodes, h.links({ { "jobs", "All that is running, and done today" }, { "agents", "Agents" }, { "chats", "Chats" } }))
	return { ui.node("col", { key = "page", gap = "lg", max = { w = "110ch" } }, nodes) }
end

function requests.tap(vs, h, verb: string, arg: string)
	if verb == "add" then
		local project = if vs.project ~= "" then vs.project else nil
		h.post("request-new", "/requests/add", function(text)
			return { text = text, project = project }
		end, function(made)
			h.reload("requests", true)
			h.toast("success", if made.told then "The lead has it." else "Saved. The lead gets it as soon as its chat is open.")
		end)
	elseif verb == "look" then
		vs.open, vs.kept[arg] = arg, true
		h.as_owner("/requests/seen", { id = arg }, function()
			h.reload("requests", true)
		end)
	elseif verb == "seen" then
		local ids = {}
		for _, r in requests.fresh(vs) do
			if r.unseen then
				table.insert(ids, r.id)
			end
		end
		send(vs, h, "seen", { id = ids }, function()
			-- Their own button moves them at once.
			vs.kept = {}
			h.offer_undo("Marked as seen", function()
				send(vs, h, "unseen", { id = ids })
			end)
		end)
	elseif verb == "back" then
		local name = `back-{arg}`
		h.post(name, "/requests/back", function(text)
			return { id = arg, text = text }
		end, function(result)
			if result.note then
				h.toast("success", result.note)
			end
			h.reload("requests", true)
		end)
	elseif verb == "project" then
		local id, name = string.match(arg, "^(r%-%x+)|(.+)$")
		local r = find(vs, id)
		if r and r.project ~= name then
			local before = r.project
			send(vs, h, "project", { id = id, project = name }, function()
				h.offer_undo(`Moved to {name}`, function()
					send(vs, h, "project", { id = id, project = before })
				end)
			end)
		end
	elseif verb == "wanted" then
		send(vs, h, "later", { id = arg, on = false })
	elseif verb == "calm" then
		send(vs, h, "urgent", { id = arg, on = false })
	elseif verb == "top" or verb == "later" or verb == "urgent" then
		send(vs, h, verb, { id = arg }, function(result)
			h.offer_undo(if verb == "top" then "Moved to the top" elseif verb == "later" then "Put off until later" else "Marked urgent", function()
				send(vs, h, "restore", { id = arg, before = result.before })
			end)
		end)
	elseif verb == "up" or verb == "down" then
		send(vs, h, verb, { id = arg })
	else
		needs.tap(h.state("needs"), h, verb, arg)
	end
end

function requests.act(vs, h, act: string, value: string)
	if act == "need" then
		h.go("needs", value)
	elseif act == "done" then
		h.go("done")
	elseif act == "idea" then
		h.go("ideas", value)
	elseif act == "project" then
		vs.project = value
	elseif act == "open" then
		vs.open = if vs.open == value then nil else value
		vs.picked = nil
	else
		needs.act(h.state("needs"), h, act, value)
	end
end

function requests.known(vs, id: string)
	local r = find(vs, id)
	return r and { title = r.title, line = words.dots({ r.label, if r.way and r.way.line ~= "" then r.way.line else r.line }, 2), new = r.unseen, tone = if r.way and r.label == r.way.label then words.way_tone(r.way) else TONES[r.state] }
end

function requests.pick(vs, _h, id: string)
	vs.project, vs.open, vs.picked = "", id, id
end

return requests
