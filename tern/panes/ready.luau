-- The meetings of the day, on Today. One that is near opens: who is there, and what is open between them. No meetings, nothing shown.

local ui = tern.ui
local rows = require("./rows")
local words = require("./words")

local ready = { id = "ready" }

function ready.new()
	return { seen = {}, private = {} }
end

function ready.load(vs, h, render)
	h.as_owner("/ready/list", {}, function(data)
		if type(data) == "table" and type(data.items) == "table" and type(data.less) == "table" and type(data.notChecked) == "table" then
			-- Questions stand on Decide, and a crash is the lead's to mend.
			for _, name in { "items", "less" } do
				local kept = {}
				for _, item in data[name] do
					if item.kind == "call" then
						table.insert(kept, item)
					end
				end
				data[name] = kept
			end
			data.day = if type(data.day) == "table" then data.day else {}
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

--- One that is near, with what was made ready for it behind a tap.
local function entry(vs, h, item, i: number): any
	local open = vs.open == item.key
	local act = { click = h.act("open", tostring(item.key)) }
	return ui.node("card", { key = `r{i}`, selected = open, min = { w = 1 }, actions = if open then nil else act }, { ui.node("col", { key = "in", gap = "md" }, {
		ui.node("row", { key = "top", gap = "sm", align = "start" }, words.nodes(
			ui.node("icon", { name = "clock", tone = "muted" }),
			ui.node("col", { key = "text", gap = "xs", grow = 1, basis = 0, actions = if open then act else nil }, words.nodes(words.plain(`{item.title}, {soon(item.at)}`, "strong"), if open then nil else words.muted(first(item)))),
			if item.join then ui.button("Join", { key = "join", size = "sm", variant = "primary", actions = { click = h.act("join", item.key) } }) else nil
		)),
		table.unpack(if open then call(vs, h, item) else {}),
	}) })
end

function ready.card(vs, h): any
	if not vs.data then
		return nil
	end
	local nodes, shown = {}, {}
	for _, list in { vs.data.items, vs.data.less } do
		for _, item in list do
			shown[item.key] = true
			table.insert(nodes, entry(vs, h, item, #nodes + 1))
		end
	end
	for i, one in vs.data.day do
		if not shown[one.key] then
			table.insert(nodes, ui.node("row", { key = `d{i}`, gap = "sm", align = "center" }, words.nodes(
				ui.text({ ui.span(words.clock(one.at), "mono") }),
				ui.node("col", { key = "text", grow = 1, basis = 0 }, { words.plain(one.title) }),
				if one.join then ui.button("Join", { key = "join", size = "sm", actions = { click = h.act("join", one.key) } }) else nil
			)))
		end
	end
	if #nodes == 0 then
		return nil
	end
	table.insert(nodes, 1, ui.rule("Meetings today"))
	return ui.node("col", { key = "ready", gap = "sm" }, nodes)
end

local function find(vs, key: string)
	for _, list in { vs.data.items, vs.data.less, vs.data.day } do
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
	if vs.open ~= arg and item.kind then
		h.as_owner("/ready/opened", { key = arg }, function() end)
	end
	if verb == "join" then
		h.open(item.join)
	elseif verb == "open" then
		vs.open = if vs.open == arg then nil else arg
		vs.private = {}
	end
end

return ready
