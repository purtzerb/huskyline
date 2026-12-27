-- "Requests": what the owner asked for, by project and in their order, and how far each is. A tap opens one in its place, with their
-- words, what was done, what came of it, and all they can do with it.

local ui = tern.ui
local look = require("./look")
local needs = require("./needs")
local pictures = require("./pictures")
local rows = require("./rows")
local words = require("./words")

local FIRST = 8
--- What needs them stands first, then what they can look at, what is under way, and what waits.
local GROUPS = { needs = 1, look = 2, done = 2, ["not"] = 2, built = 3, checked = 3, waiting = 4 }
local TITLES = { "Needs you", "Ready to look at", "Being worked on", "Waiting" }
local TONES = { needs = "warning", look = "success", done = "success" }

local requests = { id = "requests", label = "Requests", title = "Requests", holds = "needs" }

function requests.new(saved)
	saved = saved or {}
	return { project = saved.project or "", open = saved.open, busy = {}, pictures = {} }
end

function requests.save(vs)
	return { project = vs.project, open = vs.open }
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
		said[i] = ui.node("col", { key = `w{i}`, gap = "none" }, { words.plain(w.text), words.muted(words.when(w.at)) })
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
		table.insert(nodes, h.write(name, { key = "back", verb = "back", arg = r.id, placeholder = "Not what you meant? Say what is missing", title = "Not what I meant", off = busy }))
	end
	return nodes
end

local function card(vs, h, r): any
	local open = vs.open == r.id
	-- Opening one that is new to them says that they have seen it, which only their own tap may.
	local act = if r.unseen and not open then h.tap("look", r.id) else `open={r.id}`
	local marks = words.nodes(
		if r.urgent then ui.badge("Urgent", "error") else nil,
		if r.later then ui.badge("Later", "muted") else nil,
		if r.unseen then ui.badge("New", "success") else nil,
		if r.need and not open then ui.button("Answer", { key = "answer", size = "sm", variant = "primary", actions = { click = `need={r.need}` } }) else nil
	)
	local about = if r.state == "waiting" and r.place then `Waiting, number {r.place}` else r.label
	local far = r.way and r.way.line ~= "" and r.state ~= "waiting" and (r.live or r.state ~= "built") and r.state ~= "needs"
	local text = ui.node("col", { key = "text", gap = "xs", grow = 1, basis = 0, actions = if open then { click = act } else nil }, words.nodes(
		words.plain(r.title, if open then "strong" else nil),
		ui.text({ ui.span(about, if r.way and r.label == r.way.label then words.way_tone(r.way) else TONES[r.state] or "muted"), ui.span(if far then ` · {r.way.line}` else "", "muted") }),
		if far and r.label ~= r.way.label and r.state ~= "built" then words.muted(r.way.label) else nil,
		if r.line ~= "" then words.muted(r.line) else nil,
		if open then words.muted(`Asked {words.when(r.at)}`) else nil
	))
	return ui.node("card", { key = r.id, selected = open, min = { w = 1 }, actions = if open then nil else { click = act } }, { ui.node("col", { key = "in", gap = "md" }, {
		ui.node("row", { key = "top", gap = "sm", align = "start" }, { text, table.unpack(marks) }),
		table.unpack(if open then detail(vs, h, r) else {}),
	}) })
end

--- Those of one project: what needs them first, then by how far they are, each part in their order.
local function sorted(list): { any }
	local out = {}
	for group = 1, 4 do
		for _, r in list do
			if (GROUPS[r.state] or 3) == group then
				table.insert(out, r)
			end
		end
	end
	return out
end

local function cards(vs, h, key: string, title: string, list: { any }, about: any?): any?
	if #list == 0 then
		return nil
	end
	local nodes, more = words.nodes(ui.rule(`{title} · {#list}`), about), {}
	for i, r in list do
		table.insert(if i <= FIRST or r.id == vs.open or r.state == "needs" then nodes else more, card(vs, h, r))
	end
	if #more > 0 then
		table.insert(nodes, h.fold(`requests-{key}`, `{#more} more`, { ui.node("col", { key = "list", gap = "sm" }, more) }))
	end
	return ui.node("col", { key = key, gap = "sm" }, nodes)
end

function requests.view(vs, h): { any }
	local data = vs.data
	local by, total = {}, 0
	for _, r in data.open do
		by[r.project] = by[r.project] or {}
		table.insert(by[r.project], r)
		total += 1
	end
	local done = {}
	for _, r in data.done do
		if r.id == vs.open and vs.looking == r.id then
			-- They are reading it right now, so it stays where they tapped it.
			by[r.project] = by[r.project] or {}
			table.insert(by[r.project], r)
		elseif vs.project == "" or vs.project == r.project then
			table.insert(done, r)
		end
	end
	local chips = { ui.button(if total > 0 then `All {total}` else "All", { key = "all", size = "sm", on = vs.project == "", actions = { click = "project=" } }) }
	for i, p in data.projects do
		if p.open == 0 and vs.project ~= p.name then
			continue
		end
		table.insert(chips, ui.button(if p.open > 0 then `{p.name} {p.open}` else p.name, { key = `p{i}`, size = "sm", on = vs.project == p.name, actions = { click = `project={p.name}` } }))
	end
	local nodes = words.nodes(
		h.head("Requests", if total > 0 then `{total} open` else nil),
		ui.node("row", { key = "projects", gap = "xs", wrap = true }, chips),
		h.write("request-new", { key = "new", verb = "add", placeholder = if vs.project == "" then "Ask for something" else `Ask for something in {vs.project}`, title = "Ask" })
	)
	-- What they answered, wherever it was asked: all of it stands here.
	table.insert(nodes, needs.doing(h.state("needs"), h, nil, vs.project))
	local fresh = {}
	for _, r in data.open do
		if r.unseen and (vs.project == "" or vs.project == r.project) then
			table.insert(fresh, r.id)
		end
	end
	if #fresh > 2 then
		vs.fresh = fresh
		table.insert(nodes, ui.node("row", { key = "fresh", gap = "sm", align = "center" }, {
			ui.node("col", { key = "text", grow = 1, basis = 0 }, { words.muted(`{#fresh} are finished and new to you.`) }),
			ui.button("Mark all seen", { key = "seen", size = "sm", icon = "check", actions = { click = h.tap("seen") } }),
		}))
	end
	if vs.project == "" then
		for i, p in data.projects do
			table.insert(nodes, cards(vs, h, `g{i}`, p.name, sorted(by[p.name] or {})))
		end
	else
		for group, title in TITLES do
			local list = {}
			for _, r in by[vs.project] or {} do
				if (GROUPS[r.state] or 3) == group then
					table.insert(list, r)
				end
			end
			table.insert(nodes, cards(vs, h, `g{group}`, title, list))
		end
	end
	if total == 0 then
		table.insert(nodes, words.muted("Nothing is open. What you ask for in the lead chat shows up here by itself."))
	end
	if #done > 0 then
		local list = {}
		for i, r in done do
			list[i] = card(vs, h, r)
		end
		if (data.more or 0) > 0 and vs.project == "" then
			table.insert(list, words.muted(`and {data.more} older`))
		end
		table.insert(nodes, h.fold("requests-done", `Done · {#done}`, { ui.node("col", { key = "list", gap = "sm" }, list) }))
	end
	table.insert(nodes, h.links({ { "jobs", "All that is running, and done today" } }))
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
		vs.open, vs.looking = arg, arg
		h.as_owner("/requests/seen", { id = arg }, function()
			h.reload("requests", true)
		end)
	elseif verb == "seen" and vs.fresh then
		local ids = vs.fresh
		send(vs, h, "seen", { id = ids }, function()
			h.offer_undo("Moved to Done", function()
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
	elseif act == "idea" then
		h.go("ideas", value)
	elseif act == "project" then
		vs.project = value
	elseif act == "open" then
		vs.open = if vs.open == value then nil else value
		vs.looking = nil
	else
		needs.act(h.state("needs"), h, act, value)
	end
end

function requests.known(vs, id: string)
	local r = find(vs, id)
	return r and { title = r.title, line = words.dots({ r.label, if r.way and r.way.line ~= "" then r.way.line else r.line }, 2), new = r.unseen, tone = if r.way and r.label == r.way.label then words.way_tone(r.way) else TONES[r.state] }
end

function requests.pick(vs, _h, id: string)
	vs.project, vs.open, vs.looking = "", id, id
end

return requests
