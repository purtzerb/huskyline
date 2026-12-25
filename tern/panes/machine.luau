-- "Machine": how the Mac is doing, who uses what, and what waits for its turn. It only shows.

local ui = tern.ui
local words = require("./words")

local GB = 1024 ^ 3
local FIRST = 6
--- A chart of the last day needs no more points than this.
local POINTS = 96

local machine = { id = "machine", label = "Machine", title = "Machine", page = "/machine" }

function machine.new()
	return {}
end

function machine.load(vs, h, done)
	h.ask("machine", {}, function(data, problem)
		if not data then
			done(problem)
			return
		end
		h.ask("room", {}, function(room)
			data.room = room or (vs.data and vs.data.room)
			vs.data = data
			done(nil)
		end)
	end)
end

local function uses_table(uses, from: number, to: number)
	local rows = {}
	for i = from, math.min(to, #uses) do
		local u = uses[i]
		table.insert(rows, { id = `u{i}`, title = u.owner, cells = {
			{ ui.span(u.name) },
			{ ui.span(if u.count > 1 then `{u.owner} · {u.count} processes` else u.owner, "muted") },
			{ ui.span(words.size(u.memory)) },
			{ ui.span(`{u.cpu}%`, "muted") },
		} })
	end
	return ui.table({
		{ id = "name", head = "What", grow = 1, priority = 9, truncate = "middle" },
		{ id = "owner", head = "Whose", priority = 2, truncate = "end" },
		{ id = "memory", head = "Memory", align = "end", mono = true, priority = 8 },
		{ id = "cpu", head = "CPU", align = "end", mono = true, priority = 7 },
	}, rows)
end

local function limit(l): any
	local text = `{l.name}: {math.floor(l.used + 0.5)}% used`
	if l.perHour then
		text ..= `, {l.perHour} points an hour`
	end
	if l.runsOutAt then
		text ..= `; full about {words.when(l.runsOutAt)}, before it starts over {words.when(l.resetsAt)}`
	elseif l.resetsAt then
		text ..= `; starts over {words.when(l.resetsAt)}`
	end
	return ui.node("col", { gap = "xs" }, {
		words.plain(text, if l.runsOutAt then "warning" else ""),
		ui.meter(math.clamp(l.used / 100, 0, 1), ""),
	})
end

local function chart(key: string, label: string, history, value, unit: string)
	local step = math.max(1, #history // POINTS)
	local series, labels = {}, {}
	for i = #history, 1, -step do
		table.insert(series, 1, value(history[i]))
		table.insert(labels, 1, words.clock(history[i].at))
	end
	return ui.node("col", { key = key, gap = "xs", grow = 1, basis = 0 }, {
		words.muted(label),
		ui.node("chart", { kind = "line", size = "sm", series = series, labels = labels, unit = unit, min = 0, max = if unit == "%" then 100 else nil, aria = `{label} over the last day` }),
	})
end

local function queued(q): string
	local text = `{if q.running then "Running" else "Waiting"}: {q.what} ({q.kind})`
	if q.takes then
		text ..= `, {q.takes.memory} GB and {q.takes.cores} cores now`
	elseif q.need then
		text ..= `, needs about {q.need.memory} GB and {q.need.cores} cores`
	end
	return if q.why then `{text}. {q.why}` else text
end

function machine.view(vs, h): { any }
	local data = vs.data
	local bad = data.stale or not data.healthy
	local nodes = { h.head(
		if data.stale then "Not being measured" elseif data.healthy then "The Mac is fine" else `{words.count(#data.findings, "problem")} on the Mac`,
		if data.at and data.at > 0 then `measured {words.clock(data.at)}` else "not measured yet",
		{ h.refresh() },
		if data.stale then "error" elseif bad then "warning" else nil
	) }
	local now = data.now
	if now then
		table.insert(nodes, ui.node("stats", { key = "stats", items = {
			{ label = "CPU idle", value = `{now.cpuIdle}%`, tone = if now.cpuIdle < 10 then "warning" else nil, sub = `load {math.floor(now.load + 0.5)}` },
			{ label = "Memory free", value = `{now.available}%`, tone = if now.pressure >= 2 then "error" else nil, sub = `swap {words.size(now.swapUsed)}` },
			{ label = "Disk free", value = words.size(now.diskFree), tone = if now.diskFree < 25 * GB then "error" else nil, sub = `writing {words.size(now.writeRate)}/s` },
		} }))
	end
	for i, f in data.findings do
		table.insert(nodes, ui.node("card", { key = `f{i}`, icon = "warn", tone = if f.urgent then "error" else "warning", head = if f.urgent then "Urgent" else "Look at this", min = { w = 1 } }, {
			words.plain(f.text),
			words.muted(f.action),
		}))
	end
	local room = data.room
	if room then
		local rows = { ui.rule("Room for more now"), words.plain(`{room.fits.heavy} heavy · {room.fits.light} light · {room.fits.simulator} simulator`, "strong") }
		for _, q in room.queue do
			table.insert(rows, words.plain(queued(q), if q.running then "" else "warning"))
		end
		if #room.queue == 0 then
			table.insert(rows, words.muted("Nothing is queued."))
		end
		local why = {}
		for i, text in room.why do
			why[i] = words.muted(text)
		end
		table.insert(rows, h.fold("why", "Why", why))
		table.insert(nodes, ui.node("col", { key = "room", gap = "sm" }, rows))
	end
	if #data.uses > 0 then
		table.insert(nodes, ui.node("col", { key = "uses", gap = "sm" }, {
			ui.rule("Who uses what"),
			uses_table(data.uses, 1, FIRST),
			if #data.uses > FIRST then h.fold("uses", `{#data.uses - FIRST} more`, { uses_table(data.uses, FIRST + 1, #data.uses) }) else nil,
		}))
	end
	if #data.limits > 0 then
		local rows = { ui.rule("Model limits") }
		for _, l in data.limits do
			table.insert(rows, limit(l))
		end
		table.insert(nodes, ui.node("col", { key = "limits", gap = "md", max = { w = "90ch" } }, rows))
	end
	if #data.history > 1 then
		table.insert(nodes, ui.node("col", { key = "history", gap = "md" }, { ui.rule("The last day"), ui.node(if h.wide then "row" else "col", { key = "charts", gap = "lg" }, {
			chart("cpu", "CPU busy", data.history, function(s)
				return 100 - s.cpuIdle
			end, "%"),
			chart("memory", "Memory used", data.history, function(s)
				return 100 - s.available
			end, "%"),
			chart("swap", "Swap", data.history, function(s)
				return math.floor(s.swapUsed / GB * 10 + 0.5) / 10
			end, "GB"),
		}) }))
	end
	local files = data.fsevents[#data.fsevents]
	if files then
		local counts = {}
		for sort, n in files.count do
			table.insert(counts, `{n} {sort}`)
		end
		table.sort(counts)
		local stopped = #files.suspended > 0
		table.insert(nodes, ui.node("col", { key = "files", gap = "sm" }, {
			ui.rule("File events (fseventsd)"),
			words.plain(`{words.size(files.memory)}, {files.ports or "unknown"} ports`),
			words.plain(if stopped then `Suspended, so reading nothing: {table.concat(files.suspended, ", ")}` else table.concat(counts, " · "), if stopped then "warning" else "muted"),
		}))
	end
	if #data.lately > 0 then
		local rows = {}
		for i, f in data.lately do
			rows[i] = words.muted(`{words.when(f.at)}: {f.text}`)
		end
		table.insert(nodes, h.fold("lately", `Found lately · {#rows}`, rows))
	end
	return nodes
end

function machine.tap() end
function machine.act() end

return machine
