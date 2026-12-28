-- "Out": what went out, newest first and day by day. A card is one release, whatever parts of a project went with it: what people notice in the
-- lead's words, who gets it, whether the owner has it on their phone, and what went wrong. All there is to know of it folds open in its place.
-- What comes next lies above, folded. Its id is "releases", as links and talks lead there by that.

local ui = tern.ui
local look = require("./look")
local naming = require("./name")
local rows = require("./rows")
local words = require("./words")

local MINUTE = 60_000
local HOUR = 60 * MINUTE
--- The server reads again after a minute, so older than this means that it cannot.
local OLD_S = 420
--- So much more than usual is worth a word.
local LONGER = 1.25
local DAY = 24 * HOUR
--- Days of so many days back stand open, the ones before them lie in a fold. The newest one is open however old.
local DAYS = 4
--- So many changes of the huskyline itself are named for one day.
local TITLES = 4
--- The colour of a project's name, by its place in the list. Yellow and red are for what is wrong.
local TONES = { "accent", "info", "muted", "success" }

local STATES = {
	live = { "Out", "" }, store = { "Waiting for the store", "info" }, refused = { "Refused by the store", "error" }, back = { "Pulled back", "warning" }, failed = { "Did not go out", "warning" }, going = { "Going out", "accent" }, unknown = { "Not known whether it is live", "" }, merged = { "Live after the next restart", "" },
}

local releases = { id = "releases", label = "Out", title = "Out", slow = true }

function releases.new(saved)
	return { open = saved and saved.open, project = saved and saved.project or "", tests = saved and saved.tests or false, detail = {}, busy = {} }
end

--- What was new is no longer so when they come back.
function releases.leave(vs)
	vs.since = nil
end

--- Whether something went out that they have not seen, for the word on top of the tab.
function releases.news(vs, asked: any): boolean
	return asked ~= nil and (asked.out or 0) > 0 and not vs.told
end

function releases.save(vs)
	return { open = vs.open, project = vs.project, tests = vs.tests }
end

--- What is null in an answer is simply not there.
local function without_null(value: any): any
	if type(value) ~= "table" then
		return value
	end
	local list = {}
	for k, v in value do
		if v ~= tern.json.null then
			list[k] = without_null(v)
		end
	end
	return list
end

--- The answer as the page can rely on it: what has no name or no time is left out, and a state it does not know is unknown.
function releases.sound(data: any): any
	data = without_null(data)
	if not data then
		return nil
	end
	local coming, entries = {}, {}
	for _, c in data.coming do
		if type(c.id) == "string" then
			table.insert(coming, c)
		end
	end
	for _, e in data.entries do
		if type(e.id) == "string" and type(e.at) == "number" then
			e.parts = e.parts or {}
			e.state = if STATES[e.state or ""] then e.state else "unknown"
			table.insert(entries, e)
		end
	end
	data.coming, data.entries = coming, entries
	return data
end

local function read(vs, h, id: string?)
	if not id then
		return
	end
	h.ask("releaseOne", { id = id }, function(one, problem)
		if vs.open == id then
			vs.detail = { id = id, one = without_null(one) or (vs.detail.id == id and vs.detail.one or nil), problem = problem }
			h.render()
		end
	end, 60_000)
end

function releases.load(vs, h, done)
	h.ask("train", {}, function(data, problem)
		data = releases.sound(data)
		vs.data = data or vs.data
		if data and vs.open and vs.detail.id ~= vs.open then
			read(vs, h, vs.open)
		end
		done(problem)
	end)
end

local function key(id: string): string
	return (string.gsub(id, "%W", "-"))
end

-- ── What an open entry says ──

local function part(name: string, title: string, list: { any }): any
	return ui.node("col", { key = name, gap = "xs" }, { ui.text({ ui.span(title, "muted strong") }), table.unpack(list) })
end

--- What changed, new before better before fixed. What nobody notices is counted, and opens by itself.
local function changes(h, id: string, groups): { any }
	local nodes = {}
	for i, g in groups do
		local list = {}
		for n, text in g.list do
			list[n] = words.plain(`· {text}`, if g.inner then "muted" else nil)
		end
		if (g.more or 0) > 0 then
			table.insert(list, words.muted(`and {g.more} more`))
		end
		local all = #g.list + (g.more or 0)
		if g.inner then
			table.insert(nodes, h.fold(`small{i}-{key(id)}`, `and {words.count(all, "smaller change")} behind the scenes`, { ui.node("col", { key = "small", gap = "xs" }, list) }))
		else
			table.insert(nodes, part(`g{i}`, g.title, list))
		end
	end
	return nodes
end

local function lines(name: string, title: string, list: { string }): any
	if #list == 0 then
		return nil
	end
	local nodes = {}
	for i, text in list do
		nodes[i] = words.plain(text)
	end
	return part(name, title, nodes)
end

local function opened(vs, h, entry): { any }
	local detail = vs.detail
	if detail.id ~= entry.id or not detail.one then
		return { if detail.id == entry.id and detail.problem then words.muted(detail.problem) else ui.node("shimmer", { key = "reading", text = "Reading all about it…" }) }
	end
	local one = detail.one
	local nodes = changes(h, entry.id, one.changed or one.inside or {})
	table.insert(nodes, ui.node("row", { key = "talk" }, { h.talk_button(`release:{entry.id}`) }))
	local function add(node)
		if node then
			table.insert(nodes, node)
		end
	end
	if one.parts then
		local where = {}
		for i, p in one.parts do
			local said = STATES[p.state][1]
			where[i] = `{p.name}{if p.version then ` {p.version}` else ""}: {if p.state == "live" then words.when(p.at) else string.lower(said) .. (if p.state == "store" then `, sent {words.when(p.at)}` else `, {words.when(p.at)}`)}`
		end
		add(lines("parts", "What went where", where))
	end
	if one.tests and #one.tests > 0 then
		local list = {}
		for i, t in one.tests do
			list[i] = if t.ok == nil then words.plain(`The lead wrote: {t.text}`) else ui.node("row", { key = `t{i}`, gap = "sm", align = "start" }, { ui.node("icon", { name = if t.ok then "check" else "minus", tone = if t.ok then "success" else "warning" }), ui.node("col", { key = "text", grow = 1, basis = 0 }, { words.plain(if t.part then `{t.part}: {t.text}` else t.text) }) })
		end
		add(part("tests", "How it was tested", list))
	elseif one.tested then
		add(lines("tests", "How it was tested", { `The lead wrote: {one.tested}` }))
	end
	if one.watch and one.watch.state ~= "unseen" then
		add(part("since", "Since then", words.nodes(words.plain(one.watch.text, if one.watch.state == "bad" then "error" else nil), if one.watch.state == "bad" then rows.link(one.watch.url, "Look at it") else nil)))
	end
	if one.requests and #one.requests > 0 then
		local list = {}
		for i, r in one.requests do
			list[i] = ui.node("row", { key = `q{i}`, gap = "sm", align = "center" }, { ui.node("col", { key = "text", grow = 1, basis = 0 }, { words.plain(r.title) }), ui.button("Show", { key = "show", size = "sm", actions = { click = `request={r.id}` } }) })
		end
		add(part("why", "You asked for it", list))
	end
	add(lines("old", "Older versions", if one.old then { one.old } else {}))
	if one.back and #one.back > 0 then
		local list = {}
		for i, b in one.back do
			list[i] = if #one.back > 1 then `{b.part}: {b.text}` else b.text
		end
		if one.ask then
			table.insert(list, one.ask)
		end
		add(lines("back", "How to go back", list))
	end
	add(lines("minimum", "Do older versions have to go?", one.minimum or {}))
	add(lines("holds", "What could hold it up", one.holds or {}))
	if one.links and #one.links > 0 then
		local buttons = {}
		for i, l in one.links do
			buttons[i] = ui.button(l.text, { key = `l{i}`, size = "sm", icon = "open", actions = { click = `link={l.url}` } })
		end
		add(ui.node("row", { key = "links", gap = "sm", wrap = true }, buttons))
	end
	if one.refs and #one.refs > 0 then
		add(words.muted(table.concat(one.refs, " · ")))
	end
	return nodes
end

-- ── The line of time ──

--- One place on the line: a dot, and beside it what stands there, which takes the rest of the width and wraps on every screen.
local function spot(name: string, tone: string?, icon: string?, nodes: { any }): any
	return ui.node("row", { key = name, gap = "sm", align = "stretch" }, {
		ui.node("rule", { key = "dot", variant = "pin", icon = icon, tone = tone or "neutral" }),
		ui.node("col", { key = "is", gap = "sm", grow = 1, basis = 0 }, nodes),
	})
end

local function names(entry): string
	local list = {}
	for i, p in entry.parts do
		list[i] = p.name
	end
	return table.concat(list, ", ")
end

--- The small line below a title: when it went out, whose it is, what went out, and how it stands.
local function about(vs, data, project: string?, texts: { any }, time: string?): any
	local spans = {}
	if time then
		table.insert(spans, ui.span(time, "mono"))
	end
	if vs.project == "" and project then
		if #spans > 0 then
			table.insert(spans, ui.span(" · ", "muted"))
		end
		table.insert(spans, ui.span(project, `{TONES[(table.find(data.names, project) or 1)] or "info"} strong`))
	end
	for _, one in texts do
		if one[1] and one[1] ~= "" then
			if #spans > 0 then
				table.insert(spans, ui.span(" · ", "muted"))
			end
			table.insert(spans, ui.span(one[1], if one[2] and one[2] ~= "" then one[2] else "muted"))
		end
	end
	return ui.text(spans)
end

--- An entry, and what folds open under it.
local function place(vs, h, entry, title: string, small: any, more: { tone: string?, icon: string?, nodes: { any }? }?): (any, any?)
	local open = vs.open == entry.id
	local act = { click = `open={entry.id}` }
	local head = ui.node("col", { key = "head", gap = "xs", actions = act }, { words.plain(title, "strong"), small })
	local nodes = { head }
	for _, node in if more and more.nodes then more.nodes else {} do
		table.insert(nodes, node)
	end
	local dot = spot(`e-{key(entry.id)}`, more and more.tone, more and more.icon, nodes)
	if not open then
		return dot
	end
	-- What one entry says wrong costs only its own details, never the page.
	local fine, inside = pcall(opened, vs, h, entry)
	if not fine then
		inside = { words.muted("The details could not be read.") }
	end
	-- Over the whole width, so that it can be read on a phone.
	return dot, ui.node("card", { key = `all-{key(entry.id)}`, selected = true, min = { w = 1 } }, { ui.node("col", { key = "in", gap = "md" }, inside) })
end

local function coming(vs, h, data, c): (any, any?)
	local small = about(vs, data, c.project, { { c.when }, { c.waits, if c.need then "warning" elseif c.bad then "error" else nil }, { if c.late then "planned for earlier, and not out yet" else nil, "warning" } })
	return place(vs, h, c, c.title, small, {
		tone = if c.need then "warning" elseif c.bad then "error" else "neutral", icon = "clock",
		nodes = if c.need then { ui.node("row", { key = "do", gap = "sm" }, { ui.button("Answer", { key = "answer", size = "sm", variant = "primary", actions = { click = `need={c.need}` } }) }) } else nil,
	})
end

local WHERE = { production = "is going out", staging = "is going to the test server", testers = "is going to the testers" }

local function going(vs, data, r, i: number): any
	local took = if r.usual then `{r.minutes} of about {r.usual} min{if r.minutes > r.usual * LONGER then ", longer than usual" else ""}` else `{r.minutes} min so far`
	return spot(`now{i}`, "accent", "rocket", words.nodes(
		ui.node("col", { key = "head", gap = "xs" }, { words.plain(if r.brings then r.brings else `{r.what} {WHERE[r.where]}`, "strong"), about(vs, data, r.project, { { if r.brings then `{r.what} {WHERE[r.where]}` else nil }, { r.step }, { if r.usual then nil else took } }) }),
		if r.usual then ui.progress(math.min(1, r.minutes / math.max(1, r.usual)), took) else nil
	))
end

--- How it stands. When only some of its parts stand so, they are named.
local function standing(e): string
	local list = {}
	for _, p in e.parts do
		if p.state == e.state then
			table.insert(list, p.name)
		end
	end
	local said = STATES[e.state][1]
	return if #list > 0 and #list < #e.parts then `{table.concat(list, ", ")}: {string.lower(string.sub(said, 1, 1))}{string.sub(said, 2)}` else said
end

--- Which day it was, in words.
local function day_of(ms: number): string
	local at, now = os.date("*t", ms // 1000), os.date("*t")
	if at.yday == now.yday and at.year == now.year then
		return "Today"
	end
	local before = os.date("*t", os.time({ year = now.year, month = now.month, day = now.day - 1, hour = 12 }))
	return if at.yday == before.yday and at.year == before.year then "Yesterday" else `{os.date("%A, %b", ms // 1000)} {at.day}`
end

--- What the lead showed of it, with its still picture.
local function shown(h, id: string?): any?
	for _, show in if id then h.look().shows else {} do
		if show.id == id then
			return look.small(h.look(), h, show)
		end
	end
	return nil
end

--- What went out, as people meet it. `e.titles`: several of Huskyline itself on one day, in one card.
local function past(vs, h, data, e): any
	local open = vs.open == e.id
	local act = { click = `open={e.id}` }
	local state = STATES[e.state]
	local bad = e.watch and e.watch.state == "bad"
	local own = e.project == data.own
	local head = { ui.span(if own then naming.app else e.project, `{TONES[(table.find(data.names, e.project) or 1)] or "info"} strong`) }
	local about_it = words.dots({ if own or names(e) == e.project then nil else names(e), if e.titles then nil else words.clock(e.at) }, 2)
	if about_it ~= "" then
		table.insert(head, ui.span(` · {about_it}`, "muted"))
	end
	local told = {}
	for i, line in e.notice or {} do
		told[i] = ui.node("text", { key = `n{i}`, spans = { ui.span(line, if i == 1 then "strong" else "") } })
	end
	if #told == 0 then
		for i, title in e.titles or { e.title } do
			told[i] = ui.node("text", { key = `n{i}`, spans = { ui.span(if e.titles then `· {title}` else title, if e.titles then "" else "strong") } })
		end
		table.insert(told, words.muted("Your lead has not said yet what people notice."))
	end
	local more = {}
	if open then
		-- What one says wrong costs only its own details, never the page.
		local fine, inside = pcall(opened, vs, h, e)
		more = if fine then inside else { words.muted("The details could not be read.") }
	end
	return ui.node("card", { key = `e-{key(e.id)}`, selected = open, min = { w = 1 }, tone = if bad or e.wrong or e.state == "failed" or e.state == "refused" then "warning" else nil }, { ui.node("col", { key = "in", gap = "sm" }, words.nodes(
		ui.node("row", { key = "top", gap = "sm", align = "center", justify = "between" }, words.nodes(
			ui.text(head),
			if vs.since and e.at > vs.since then ui.node("text", { key = "new", spans = { ui.span("● New", "accent") }, aria = "New" }) else nil
		)),
		ui.node("col", { key = "told", gap = "xs" }, told),
		if e["for"] then words.muted(e["for"]) else nil,
		if e.state ~= "live" then ui.text({ ui.span(standing(e), if state[2] ~= "" then state[2] else "muted") }) else nil,
		if e.wrong then words.plain(`What went wrong: {e.wrong}`, "warning") else nil,
		if bad then words.plain(e.watch.text, "error") else nil,
		if e.yours then words.plain(e.yours) else nil,
		shown(h, e.show),
		ui.node("row", { key = "do", gap = "sm", wrap = true }, words.nodes(
			if bad then ui.button("Lead chat", { key = "lead", size = "sm", variant = "primary", icon = "sparkle", busy = vs.busy.lead, actions = { click = h.tap("lead") } }) else nil,
			if e.titles then nil else ui.button(if open then "Less" else "More, and the technical part", { key = "more", size = "sm", variant = "quiet", icon = if open then "arrow-up" else "arrow-down", actions = act })
		)),
		table.unpack(more)
	)) })
end

--- What changes nothing for anybody: small and gray, all of a group in one line.
local function quiet(h, name: string, list): any
	if #list == 0 then
		return nil
	end
	local nodes, tests = {}, 0
	for i, e in list do
		tests += if e.test then 1 else 0
		nodes[i] = words.muted(`{words.when(e.at)} · {e.project}, {names(e)}{if e.test then ": a test version" else ": only changes behind the scenes"}`)
	end
	local said = words.dots({ if tests > 0 then words.count(tests, "test version") else nil, if #list > tests then words.count(#list - tests, "release") .. " behind the scenes" else nil }, 2)
	return h.fold(`quiet-{name}`, said, { ui.node("col", { key = "list", gap = "xs" }, nodes) })
end

local function group(name: string, title: string, nodes: { any }): any
	return ui.node("col", { key = name, gap = "sm" }, { ui.text({ ui.span(title, "strong") }), table.unpack(nodes) })
end

--- What each part runs right now, for who wants to know it.
local function live_now(vs, h, data): any
	local nodes = {}
	for i, p in data.projects do
		if vs.project == "" or vs.project == p.name then
			local list = {}
			for _, one in p.parts do
				table.insert(list, `{one.name}: {if one.problem then "could not be read" elseif one.live then `since {words.when(one.live.at)}` else "never released"}`)
			end
			for _, s in p.stores do
				table.insert(list, `{s.name}: {if s.problem then "could not be read" elseif s.version then `version {s.version}` else "nothing yet"}`)
			end
			if p.path and p.path.reach then
				table.insert(list, p.path.reach)
			end
			table.insert(nodes, lines(`p{i}`, p.name, list))
			if p.path then
				if #p.path.stores > 0 then
					table.insert(nodes, words.way(p.path.stores))
				end
				local oldest = {}
				for n, m in p.path.minimum or {} do
					oldest[n] = if m.is == "not known" then `{m.phone}: not known. {m.says}.` else `{m.phone}: {m.is}. {m.says}.`
				end
				table.insert(nodes, lines(`oldest{i}`, "Oldest version the server lets in", oldest))
			end
		end
	end
	return if #nodes > 0 then h.fold("live-now", "What is out right now, part by part", { ui.node("col", { key = "parts", gap = "md" }, nodes) }) else nil
end

--- Draws one entry into the list. One that cannot be drawn is said in a line, and hides none of the others.
local function draw(list: { any }, work, ...)
	local drawn = table.pack(pcall(work, ...))
	if drawn[1] then
		for i = 2, drawn.n do
			if drawn[i] then
				table.insert(list, drawn[i])
			end
		end
	else
		table.insert(list, words.muted("One release could not be shown."))
	end
end

function releases.view(vs, h): { any }
	local data = vs.data
	local now = os.time() * 1000
	local function mine(one): boolean
		return vs.project == "" or one.project == vs.project
	end
	local filter = { ui.button("All", { key = "all", size = "sm", on = vs.project == "", actions = { click = "project=" } }) }
	for i, name in data.names do
		table.insert(filter, ui.button(name, { key = `f{i}`, size = "sm", on = vs.project == name, actions = { click = `project={name}` } }))
	end
	local nodes = { h.head("Out"), ui.node("row", { key = "filter", gap = "xs", wrap = true }, filter) }
	if now - (data.readAt or now) > OLD_S * 1000 then
		table.insert(nodes, words.muted(`Read at {words.clock(data.readAt)}, and not again since then.`))
	end
	if #data.missing > 0 then
		local list = {}
		for i, one in data.missing do
			list[i] = one.name
		end
		table.insert(nodes, words.muted(`Could not be read just now: {table.concat(list, ", ")}.`))
	end

	local top = {}
	for i, r in data.running do
		if (vs.project == "" or not r.project or r.project == vs.project) and (vs.tests or r.where == "production") then
			draw(top, going, vs, data, r, i)
		end
	end
	if #top > 0 then
		table.insert(nodes, group("now", "Going out now", top))
	end
	local soon, asks = {}, false
	for _, c in data.coming do
		if mine(c) then
			asks = asks or c.need ~= nil or c.id == vs.open
			draw(soon, coming, vs, h, data, c)
		end
	end
	if #soon > 0 then
		table.insert(nodes, if asks then group("coming", "Coming up", soon) else h.fold("coming", `Coming up · {#soon}`, { ui.node("col", { key = "list", gap = "sm" }, soon) }))
	end

	-- What was new when they came stays marked until they leave, on every pane it is seen from then on.
	local newest = 0
	for _, e in data.entries do
		newest = math.max(newest, if e.test or e.quiet then 0 else e.at)
	end
	vs.since = vs.since or (if (data.seenAt or 0) > 0 then data.seenAt else newest)
	if newest > math.max(data.seenAt or 0, vs.told or 0) and h.visible() then
		vs.told = newest
		h.as_owner("/owner/out-seen", { at = newest }, function() end)
	end

	local days, by = {}, {}
	for _, e in data.entries do
		if mine(e) and (not e.test or vs.tests) then
			local name = os.date("%Y-%m-%d", e.at // 1000) :: string
			if not by[name] then
				by[name] = { name = name, at = e.at, list = {}, small = {}, own = {} }
				table.insert(days, by[name])
			end
			table.insert(if e.quiet or e.test then by[name].small elseif e.project == data.own and e.id ~= vs.open and vs.project ~= data.own then by[name].own else by[name].list, e)
		end
	end
	local older, holds = {}, false
	for i, day in days do
		-- What changed in the huskyline itself is one card for each day.
		local first = day.own[1]
		if first then
			local note = (data.days or {})[day.name] or {}
			local titles = {}
			for n = 1, math.min(#day.own, TITLES) do
				titles[n] = day.own[n].title
			end
			if #day.own > TITLES then
				table.insert(titles, `and {#day.own - TITLES} more`)
			end
			local at = 1
			while day.list[at] and day.list[at].at > first.at do
				at += 1
			end
			table.insert(day.list, at, { id = `{data.own}:{day.name}`, project = data.own, at = first.at, titles = titles, parts = {}, state = first.state, yours = if first.state == "live" then "It runs already. Nothing to do." else nil, notice = note.notice, ["for"] = note["for"], wrong = note.wrong, show = note.show })
		end
		local long_ago = i > 1 and day.at < (os.time() * 1000) - DAYS * DAY
		local list = {}
		for _, e in day.list do
			draw(list, past, vs, h, data, e)
		end
		draw(list, quiet, h, day.name, day.small)
		for _, e in day.list do
			holds = holds or (long_ago and e.id == vs.open)
		end
		if #list > 0 then
			table.insert(if long_ago then older else nodes, group(`day-{day.name}`, day_of(day.at), list))
		end
	end
	if #older > 0 then
		-- It stays open while what they look at is in it.
		local all = ui.node("col", { key = "earlier", gap = "lg" }, older)
		table.insert(nodes, if holds then all else h.fold("older", `Earlier · {words.count(#older, "day")}`, { all }))
	end
	if #days == 0 and #top == 0 then
		table.insert(nodes, words.muted("Nothing went out in the last few weeks."))
	end
	table.insert(nodes, ui.node("row", { key = "tests", gap = "sm", align = "center" }, { ui.button("Show test versions", { key = "switch", size = "sm", variant = "quiet", on = vs.tests, icon = if vs.tests then "check" else "plus", actions = { click = "tests=" } }) }))
	local live = live_now(vs, h, data)
	if live then
		table.insert(nodes, live)
	end
	table.insert(nodes, h.links({}))
	return { ui.node("col", { key = "page", gap = "lg", max = { w = "110ch" } }, nodes) }
end

function releases.known(vs, id: string)
	for _, one in vs.data.entries do
		if one.id == id and one.title then
			return { title = one.title, line = words.dots({ one.project, words.when(one.at), if one.state ~= "live" then STATES[one.state][1] else nil }, 3), tone = if one.state ~= "live" and STATES[one.state][2] ~= "" then STATES[one.state][2] else nil }
		end
	end
	for _, one in vs.data.coming do
		if one.id == id then
			return { title = one.title, line = words.dots({ one.project, one.waits }, 2) }
		end
	end
	return nil
end

function releases.pick(vs, h, id: string)
	vs.open, vs.project = id, ""
	read(vs, h, id)
end

function releases.tap(vs, h, verb: string)
	if verb == "lead" then
		rows.run(vs, h, "lead", "leadOpen", {}, function(result)
			h.toast("success", result.opened)
		end)
	end
end

function releases.act(vs, h, verb: string, arg: string)
	if verb == "open" and string.match(arg, "^https://") or verb == "link" then
		h.open(arg)
	elseif verb == "open" then
		vs.open = if vs.open == arg then nil else arg
		vs.detail = if vs.detail.id == vs.open then vs.detail else {}
		read(vs, h, vs.open)
	elseif verb == "project" then
		vs.project = arg
	elseif verb == "tests" then
		vs.tests = not vs.tests
	elseif verb == "need" then
		h.go("needs", arg)
	elseif verb == "request" then
		h.go("requests", arg)
	end
end

return releases
