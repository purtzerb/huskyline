-- "Routines": what Huskyline does by the clock, what came of it, and your reminders.

local ui = tern.ui
local words = require("./words")

local WAKES = { always = "Always", changes = "Only when something changed", never = "Never, it only records" }
--- So many lines of a day before the rest is folded.
local FIRST = 6

local routines = { id = "routines", label = "Routines", title = "Routines", page = "/routines" }

function routines.new()
	return { busy = {} }
end

function routines.load(vs, h, done)
	h.ask("routines", if vs.day then { day = vs.day } else {}, function(data, problem)
		if not data then
			done(problem)
			return
		end
		local ids = {}
		for i, r in data.reminders do
			ids[i] = r.id
		end
		local shape = table.concat(ids, " ")
		if vs.shape and vs.shape ~= shape then
			h.moved("routines")
		end
		vs.shape = shape
		h.ask("mapStatus", {}, function(map)
			vs.map = map or vs.map
			vs.data = data
			done(nil)
		end)
	end)
end

local function schedule(r): string
	local days = if type(r.days) == "table" then table.concat(r.days, " ") else r.days
	return `{if r.every then `Every {r.every} min` else table.concat(r.at, ", ")}, {days}`
end

local function routine(vs, h, r)
	local last = r.lastRun
	return ui.node("card", { key = `r-{r.name}`, head = r.name, meta = schedule(r), min = { w = 1 } }, { ui.node("col", { key = "in", gap = "sm" }, {
		words.muted(if r.on then `Next {words.when(r.next)}` else "Turned off"),
		words.plain(if last then `Last {words.when(last.at)}: {last.result}` else "Has not run yet.", if last and not last.ok then "error" else ""),
		ui.node("row", { key = "do", gap = "sm" }, {
			ui.button(if r.on then "On" else "Off", { key = "on", size = "sm", on = r.on, icon = "power", busy = vs.busy[r.name], title = if r.on then `Turn {r.name} off` else `Turn {r.name} on`, actions = { click = h.tap("set", `{if r.on then "off" else "on"}:{r.name}`) } }),
			ui.button("Run now", { key = "run", size = "sm", icon = "play", busy = vs.busy[r.name], actions = { click = h.tap("run", r.name) } }),
		}),
		h.fold(`def-{r.name}`, "What it does", { ui.kv({
			{ "Checks", if #r.check > 0 then table.concat(r.check, ", ") else "nothing" },
			{ "Wakes the lead", WAKES[r.wake] or r.wake },
			{ "Asks it to", if r.task and r.task ~= "" then r.task else "nothing in particular" },
		}) }),
	}) })
end

local function entry(key: string, at: number, lines: { any })
	return ui.node("row", { key = key, gap = "md", align = "start" }, {
		ui.node("text", { spans = { ui.span(words.clock(at), "muted mono") }, min = { w = "6ch" } }),
		ui.node("col", { gap = "xs", grow = 1, basis = 0 }, lines),
	})
end

local function happened(h, e, key: string)
	if e.type == "sent" then
		local reasons = {}
		for i, reason in e.reasons do
			reasons[i] = words.muted(reason)
		end
		local lines = { words.plain(`{e.routine}: {e.text}`, if e.ok == false then "error" else ""), h.fold(`why-{e.wake}`, "Why", reasons) }
		if e.did then
			table.insert(lines, words.plain(`Lead: {e.did.text}`))
			if e.did.calls then
				table.insert(lines, words.muted(`{words.count(e.did.calls, "model call")}, ${string.format("%.2f", e.did.dollars)} at list price`))
			end
		else
			table.insert(lines, words.muted(if e.read then "The lead is working on it." else "Waiting for the lead to read it."))
		end
		return entry(key, e.at, lines)
	end
	local skipped = e.type == "skipped"
	return entry(key, e.at, {
		words.plain(`{e.routine or ""}{if skipped then `: skipped ({e.why})` else ""}`, if skipped then "warning" else "muted"),
		words.plain(e.text or "", if e.ok == false then "error" elseif e.late then "warning" else ""),
	})
end

--- A check that found nothing new, again and again, is one line.
local function quiet(e): boolean
	return e.type == "run" and not e.found and not e.manual and not e.late
end

local function timeline(h, entries): { any }
	local rows = {}
	local i = 1
	while i <= #entries do
		local e = entries[i]
		local last = i
		while quiet(e) and entries[last + 1] and quiet(entries[last + 1]) and entries[last + 1].routine == e.routine and entries[last + 1].text == e.text do
			last += 1
		end
		local key = `e{math.floor(e.at)}-{#rows}`
		table.insert(rows, if last > i then entry(key, e.at, {
			words.muted(`{e.routine}: {last - i + 1} times since {words.clock(entries[last].at)}`),
			words.plain(e.text or "", if e.ok == false then "error" else ""),
		}) else happened(h, e, key))
		i = last + 1
	end
	if #rows <= FIRST + 2 then
		return if #rows > 0 then rows else { words.muted("Nothing ran on this day.") }
	end
	local first = table.move(rows, 1, FIRST, 1, {})
	table.insert(first, h.fold("earlier", `{#rows - FIRST} earlier`, table.move(rows, FIRST + 1, #rows, 1, {})))
	return first
end

local function list(texts, style: string): { any }
	local nodes = {}
	for i, text in texts do
		nodes[i] = words.plain(text, style)
	end
	return nodes
end

--- The nightly sync of the project map.
local function map_card(h, map)
	local nodes = {
		words.muted(`{if map.checkedAt then `Checked {words.when(map.checkedAt)}` else "Not checked yet"} · next {words.when(map.next)}{if map.running then " · running now" else ""}`),
		words.plain(map.result or "", if map.failed then "error" else ""),
	}
	for _, f in map.forLead do
		table.insert(nodes, words.plain(f.text, "warning"))
	end
	if #map.unpushed > 0 then
		table.insert(nodes, words.plain(`Not on origin: {table.concat(map.unpushed, ", ")}`, "error"))
	end
	if #map.overdue > 0 then
		table.insert(nodes, h.fold("map-overdue", `{words.count(#map.overdue, "fact")} not confirmed for two months`, list(map.overdue, "muted")))
	end
	if #map.withheld > 0 then
		table.insert(nodes, h.fold("map-withheld", `{#map.withheld} held back as looking like they hold a secret`, list(map.withheld, "muted")))
	end
	if #map.waiting > 0 then
		local notes = {}
		for i, n in map.waiting do
			notes[i] = `{n.project}: {n.fact} ({n.source})`
		end
		table.insert(nodes, h.fold("map-waiting", `{words.count(#map.waiting, "note waits", "notes wait")}`, list(notes, "muted")))
	end
	if #map.nights > 0 then
		local nights = {}
		for i, n in map.nights do
			nights[i] = words.dots({
				`{words.when(n.at)}: {n.result}`,
				n.changed and #n.changed > 0 and `Changed {table.concat(n.changed, ", ")}{if n.commit then ` ({n.commit})` else ""}`,
				n.cost and `${string.format("%.2f", n.cost)} at list price`,
				n.rejected and `Rejected: {table.concat(n.rejected, "; ")}`,
			}, 4)
		end
		table.insert(nodes, h.fold("map-nights", "Earlier checks", list(nights, "muted")))
	end
	return ui.node("card", { key = "map", icon = "compass", head = "Project map", min = { w = 1 } }, { ui.node("col", { key = "in", gap = "sm" }, nodes) })
end

function routines.view(vs, h): { any }
	local data = vs.data
	local bad = #data.problems > 0
	local nodes = { h.head(
		if bad then words.count(#data.problems, "problem") .. " with routines" else "Routines are running",
		words.dots({ `{data.wakesToday} of {data.settings.limit} lead wakes used today`, data.settings.quiet and `quiet {data.settings.quiet.from}–{data.settings.quiet.to}{if data.quietNow then " (now)" else ""}` }, 2),
		{ h.refresh() },
		if bad then "error" else nil
	) }
	local now = list(data.problems, "error")
	if data.waiting then
		table.insert(now, words.plain(`Waiting to reach the lead ({table.concat(data.waiting.routines, ", ")}): {data.waiting.why}.`, "warning"))
	end
	if data.onItsWay then
		table.insert(now, words.plain(`Sent to the lead, not read yet ({table.concat(data.onItsWay.routines, ", ")}).`, "warning"))
	end
	if #data.heldChanges > 0 then
		table.insert(now, h.fold("held", `{#data.heldChanges} held for later`, list(data.heldChanges, "muted")))
	end
	if #now > 0 then
		table.insert(nodes, ui.node("col", { key = "now", gap = "sm" }, now))
	end
	if #data.reminders > 0 then
		local rows = { ui.rule("Reminders") }
		for _, r in data.reminders do
			table.insert(rows, ui.node("row", { key = r.id, gap = "sm", align = "start" }, {
				ui.node("col", { gap = "xs", grow = 1, basis = 0 }, { words.plain(r.text), words.muted(words.dots({ words.when(r.at), r.by and `set by the chat “{r.by}”` }, 2)) }),
				ui.button("Cancel", { size = "sm", busy = vs.busy[r.id], actions = { click = h.tap("cancel", r.id) } }),
			}))
		end
		table.insert(nodes, ui.node("col", { key = "reminders", gap = "md" }, rows))
	end
	local cards = {}
	for _, r in data.routines do
		table.insert(cards, routine(vs, h, r))
	end
	if vs.map then
		table.insert(cards, map_card(h, vs.map))
	end
	if h.wide then
		local left, right = {}, {}
		for i, card in cards do
			table.insert(if i % 2 == 1 then left else right, card)
		end
		table.insert(nodes, ui.node("row", { key = "cards", gap = "lg", align = "start" }, {
			ui.node("col", { key = "l", gap = "md", grow = 1, basis = 0 }, left),
			ui.node("col", { key = "r", gap = "md", grow = 1, basis = 0 }, right),
		}))
	else
		table.insert(nodes, ui.node("col", { key = "cards", gap = "md" }, cards))
	end
	-- The newest day comes first.
	local at = table.find(data.days, data.day) or 1
	table.insert(nodes, ui.node("col", { key = "timeline", gap = "md", max = { w = "110ch" } }, {
		ui.node("row", { key = "day", gap = "sm", align = "center" }, {
			ui.button("", { icon = "arrow-left", title = "The day before", disabled = data.days[at + 1] == nil, actions = { click = `day={data.days[at + 1] or ""}` } }),
			words.plain(if at == 1 then "Today" else words.day(data.day), "strong"),
			ui.button("", { icon = "arrow-right", title = "The day after", disabled = at == 1, actions = { click = `day={if at == 2 then "" else data.days[at - 1] or ""}` } }),
		}),
		table.unpack(timeline(h, data.timeline)),
	}))
	return nodes
end

local function change(vs, h, name: string, path: string, body, said)
	if vs.busy[name] then
		return
	end
	vs.busy[name] = true
	h.as_owner(path, body, function(result, problem)
		vs.busy[name] = nil
		h.toast(if problem then "error" else "success", problem or said(result))
		h.reload("routines")
		h.render()
	end, 180_000)
end

function routines.tap(vs, h, verb: string, arg: string)
	if verb == "set" then
		local on, name = string.match(arg, "^(%a+):(.+)$")
		change(vs, h, name, "/routines/set", { name = name, on = on == "on" }, function()
			return `{name} is {on}`
		end)
	elseif verb == "run" then
		change(vs, h, arg, "/routines/run", { name = arg }, function(result)
			return if type(result) == "table" and result.result then result.result else `{arg} ran`
		end)
	elseif verb == "cancel" then
		change(vs, h, arg, "/routines/cancel", { id = arg }, function()
			return "Reminder canceled"
		end)
	end
end

function routines.act(vs, h, verb: string, arg: string)
	if verb == "day" then
		vs.day = if arg ~= "" then arg else nil
		h.reload("routines")
	end
end

return routines
