-- "Already ready": what the owner needs next, prepared before they ask. The next meeting with what is open between them, a new crash
-- with its cause and its fix, a question with what was made ready for it. Nothing prepared, nothing shown.

local ui = tern.ui
local rows = require("./rows")
local words = require("./words")

local MISSING = { call = "the calendar and memory", crash = "Sentry", question = "the Needs list" }

local ready = { id = "ready" }

function ready.new()
	return { seen = {}, private = {} }
end

function ready.load(vs, h, render)
	h.as_owner("/ready/list", {}, function(data)
		if type(data) == "table" and type(data.items) == "table" and type(data.less) == "table" and type(data.notChecked) == "table" then
			-- Questions stand on Needs already, the first of them right above.
			for _, name in { "items", "less" } do
				local kept = {}
				for _, item in data[name] do
					if item.kind ~= "question" then
						table.insert(kept, item)
					end
				end
				data[name] = kept
			end
			vs.data = data
			-- What is private goes with the thing it was opened for.
			if not vs.open then
				vs.private = {}
			end
		end
		render()
		if not vs.data or not h.visible() then
			return
		end
		local keys = {}
		for _, list in { vs.data.items, vs.data.less } do
			for _, item in list do
				if not vs.seen[item.key] then
					vs.seen[item.key] = true
					table.insert(keys, item.key)
				end
			end
		end
		if #keys > 0 then
			h.as_owner("/ready/seen", { keys = keys }, function() end)
		end
	end, 60_000)
end

--- "in 9 min", "since 10:00"
local function soon(at: number): string
	local minutes = math.ceil((at // 1000 - os.time()) / 60)
	return if minutes > 0 then `in {minutes} min` else `since {words.clock(at)}`
end

local function said(key: string, title: string, list): any
	if #list == 0 then
		return nil
	end
	local nodes = { ui.text({ ui.span(title, "muted strong") }) }
	for i, f in list do
		table.insert(nodes, rows.row(`f{i}`, f.text, "", words.when(f.at), words.nodes(rows.link(f.url))))
	end
	return ui.node("col", { key = key, gap = "xs" }, nodes)
end

local function by_owner(f): boolean
	return f.mine == true
end

--- The one line that is worth most before the meeting.
local function first(item): string
	for _, p in item.people do
		for _, f in p.promised do
			if by_owner(f) then
				return `You promised: {f.text}`
			end
		end
	end
	for _, p in item.people do
		local f = p.promised[1] or p.asked[1]
		if f then
			return `Open: {f.text}`
		end
	end
	local p = item.people[1]
	return if p.last then `Last: {p.last.text}` else p.who
end

local function call(vs, h, item): { any }
	local nodes = {}
	local hidden = 0
	for i, p in item.people do
		hidden += p.private
		local own, theirs = {}, {}
		for _, f in p.promised do
			table.insert(if by_owner(f) then own else theirs, f)
		end
		table.insert(nodes, ui.node("col", { key = `who{i}`, gap = "md" }, words.nodes(
			ui.node("col", { key = "name", gap = "xs" }, words.nodes(words.plain(p.name, "strong"), if p.who ~= "" then words.muted(p.who) else nil)),
			said("own", "You promised", own),
			said("theirs", "Promised by others", theirs),
			said("asked", "Asked and not answered", p.asked),
			if p.last then said("last", "Last heard", { p.last }) else nil
		)))
	end
	local shown = vs.private[item.key]
	if shown then
		local list = {}
		for i, f in shown do
			list[i] = rows.row(`s{i}`, f.text, "", words.dots({ f.name, words.when(f.at) }, 2))
		end
		table.insert(nodes, ui.node("col", { key = "private", gap = "xs" }, { ui.text({ ui.span("Private", "muted strong") }), table.unpack(list) }))
	elseif hidden > 0 then
		table.insert(nodes, ui.button("Show what is private too", { key = "more", size = "sm", variant = "quiet", icon = "lock", busy = vs.asking, actions = { click = h.tap("private", item.key) } }))
	end
	return nodes
end

local function crash(item): { any }
	local others = {}
	for i, o in item.others or {} do
		others[i] = rows.row(`o{i}`, o.title, "", nil, words.nodes(rows.link(o.url)))
	end
	return words.nodes(
		if item.cause then rows.row("cause", item.cause, "", "The cause") else nil,
		if item.work then rows.row("work", item.work, "", words.dots({ item.fix, item.why }, 2)) else nil,
		if #others > 0 then ui.node("col", { key = "others", gap = "xs" }, { ui.text({ ui.span("Along with it", "muted strong") }), table.unpack(others) }) else nil,
		ui.node("row", { key = "do", gap = "sm" }, words.nodes(rows.link(item.url, "Look at it")))
	)
end

local function line(item): (string, string, string)
	if item.kind == "call" then
		return "clock", `{item.title}, {soon(item.at)}`, first(item)
	elseif item.kind == "crash" then
		return "bug", item.title, words.dots({ item.fix or "The lead has been told", if item.others then `{words.count(#item.others, "more crash", "more crashes")} with the same fix` else nil }, 2)
	end
	return "help", item.title, words.dots({ if item.recommended then `Recommended: {item.recommended}` else nil, item.tested }, 2)
end

local function entry(vs, h, item, i: number): any
	local open = vs.open == item.key
	local icon, title, about = line(item)
	local act = { click = h.act(if item.kind == "question" then "answer" else "open", tostring(item.key)) }
	local detail = if not open then {} elseif item.kind == "call" then call(vs, h, item) else crash(item)
	return ui.node("card", { key = `r{i}`, selected = open, min = { w = 1 }, actions = if open then nil else act }, { ui.node("col", { key = "in", gap = "md" }, {
		ui.node("row", { key = "top", gap = "sm", align = "start" }, words.nodes(
			ui.node("icon", { name = icon, tone = "muted" }),
			ui.node("col", { key = "text", gap = "xs", grow = 1, basis = 0, actions = if open then act else nil }, words.nodes(words.plain(title, "strong"), if about ~= "" and not (open and item.kind == "call") then words.muted(about) else nil)),
			if item.join then ui.button("Join", { key = "join", size = "sm", variant = "primary", actions = { click = h.act("join", item.key) } }) else nil
		)),
		table.unpack(detail),
	}) })
end

function ready.card(vs, h): any
	if not vs.data then
		return nil
	end
	local missing = {}
	for i, one in vs.data.notChecked do
		missing[i] = MISSING[one.kind] or one.kind
	end
	if #vs.data.items + #vs.data.less + #missing == 0 then
		return nil
	end
	local nodes, less = {}, {}
	for i, item in vs.data.items do
		nodes[i] = entry(vs, h, item, i)
	end
	for i, item in vs.data.less do
		less[i] = entry(vs, h, item, i)
	end
	if #nodes > 0 then
		table.insert(nodes, 1, ui.rule("Already ready"))
	end
	if #less > 0 then
		-- They never opened one of these, so they take one line until they do.
		table.insert(nodes, h.fold("ready-less", `{words.count(#less, "more thing is", "more things are")} ready`, { ui.node("col", { key = "less", gap = "sm" }, less) }))
	end
	if #missing > 0 then
		table.insert(nodes, words.muted(`Not all of it could be read: {table.concat(missing, ", ")}.`))
	end
	return ui.node("col", { key = "ready", gap = "sm" }, nodes)
end

local function find(vs, key: string)
	for _, list in { vs.data.items, vs.data.less } do
		for _, item in list do
			if item.key == key then
				return item
			end
		end
	end
	return nil
end

function ready.tap(vs, h, verb: string, key: string)
	if verb ~= "private" or vs.asking then
		return
	end
	vs.asking = true
	h.as_owner("/ready/private", { key = key }, function(result, problem)
		vs.asking = false
		if result then
			-- They may have closed it meanwhile.
			vs.private = if vs.open == key then { [key] = result.facts } else {}
		else
			h.toast("error", problem)
		end
		h.render()
	end)
end

function ready.act(vs, h, verb: string, arg: string)
	local item = vs.data and find(vs, arg)
	if not item then
		return
	end
	if vs.open ~= arg then
		h.as_owner("/ready/opened", { key = arg }, function() end)
	end
	if verb == "join" then
		h.open(item.join)
	elseif verb == "answer" then
		h.go("needs", item.need)
	elseif verb == "open" then
		vs.open = if vs.open == arg then nil else arg
		vs.private = {}
	end
end

return ready
