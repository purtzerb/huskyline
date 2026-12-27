-- "Releases": one line of time, from what goes out next down to what went out weeks ago. An entry is one release, whatever
-- parts of a project went with it, and folds open in its place with all there is to know of it.

local ui = tern.ui
local rows = require("./rows")
local words = require("./words")

local MINUTE = 60_000
local HOUR = 60 * MINUTE
--- The server reads again after a minute, so older than this means that it cannot.
local OLD_S = 420
--- So much more than usual is worth a word.
local LONGER = 1.25
--- After it went out, a release stands under "Now" for so long.
local WATCHED = HOUR
local JUST = 2 * HOUR
local DAY = 24 * HOUR
--- What wrong a release did stays on top for a day.
local WRONG = DAY
--- The colour of a project's name, by its place in the list. Yellow and red are for what is wrong.
local TONES = { "accent", "info", "muted", "success" }

local STATES = {
	live = { "Out", "" }, store = { "Waiting for the store", "info" }, refused = { "Refused by the store", "error" }, back = { "Pulled back", "warning" }, failed = { "Did not go out", "warning" }, going = { "Going out", "accent" }, unknown = { "Not known whether it is live", "" }, merged = { "Live after the next restart", "" },
}

local releases = { id = "releases", label = "Releases", title = "Releases", slow = true }

function releases.new(saved)
	return { open = saved and saved.open, project = saved and saved.project or "", tests = saved and saved.tests or false, detail = {}, busy = {} }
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

--- What went out. `now`: it still stands on top, watched or in trouble.
local function past(vs, h, data, e, time: string, now: boolean?): (any, any?)
	local state = STATES[e.state]
	local bad = e.watch and e.watch.state == "bad" and now
	local fresh = os.time() * 1000 - e.at < JUST
	local small = about(vs, data, e.project, { { if names(e) == e.project then nil else names(e) }, { if e.state == "live" and now then nil else standing(e), state[2] }, { if (e.more or 0) > 0 then `{e.more} more` else nil } }, if fresh then `{time}, {words.ago(e.at)}` else time)
	local nodes = {}
	if now then
		local w = e.watch
		if bad then
			nodes = { words.plain(w.text, "error"), ui.node("row", { key = "do", gap = "sm", wrap = true }, words.nodes(ui.button("Lead chat", { key = "lead", size = "sm", variant = "primary", icon = "sparkle", busy = vs.busy.lead, actions = { click = h.tap("lead") } }), rows.link(w.url, "Look at it"))) }
		elseif w and w.state == "watching" then
			nodes = { words.plain("Being watched, no trouble so far.", "info") }
		elseif w then
			nodes = { words.muted(w.text) }
		end
	end
	return place(vs, h, e, e.title, small, { nodes = nodes, tone = if bad then "error" elseif now then "info" elseif e.state == "live" then "neutral" else state[2], icon = if bad or e.state == "refused" or e.state == "failed" then "warn" elseif e.state == "store" then "clock" elseif e.state == "back" then "undo" elseif e.state == "going" then "rocket" elseif e.state == "unknown" then "help" elseif e.state == "merged" then "clock" else "check" })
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

--- Among all projects the huskyline itself takes one line for each day, so that it pushes nobody down.
local function own_line(vs, day: string, data, list, time): any
	if #list == 0 then
		return nil
	end
	local things, first = 0, nil
	for _, e in list do
		if not e.quiet then
			things += (e.more or 0) + 1
			first = first or e.title
		end
	end
	if not first then
		return nil
	end
	return spot(`own-{day}`, nil, "wrench", { ui.node("col", { key = "head", gap = "xs", actions = { click = `project={data.own}` } }, { about(vs, data, data.own, { { `{words.count(things, "thing")}, for example: {first}` } }, time(list[1].at)) }) })
end

--- Midnight of the day, so many days before it.
local function midnight(days: number): number
	local d = os.date("*t")
	return os.time({ year = d.year, month = d.month, day = d.day - days, hour = 0 }) * 1000
end

--- The groups of the past, each with its first moment and how a time is written in it. Weeks begin on Monday.
local function spans_of(now: number): { any }
	local weekday = (os.date("*t").wday + 5) % 7
	local day = function(ms)
		return `{os.date("%a", ms // 1000)} {words.clock(ms)}`
	end
	local date = function(ms)
		return `{os.date("%b", ms // 1000)} {os.date("*t", ms // 1000).day}`
	end
	local dated = function(ms)
		return `{date(ms)} {words.clock(ms)}`
	end
	local list = { { id = "just", title = "Just went out", from = now - JUST, time = words.clock }, { id = "today", title = "Today", from = midnight(0), time = words.clock }, { id = "yesterday", title = "Yesterday", from = midnight(1), time = words.clock } }
	if weekday > 1 then
		table.insert(list, { id = "week", title = "Earlier this week", from = midnight(weekday), time = day })
	end
	for i = 1, 6 do
		local from = midnight(weekday + 7 * i)
		table.insert(list, { id = `w{i}`, title = if i == 1 then "Last week" else `Week of {date(from)}`, from = from, time = dated, closed = true })
	end
	return list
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
	local nodes = { h.head("Releases"), ui.node("row", { key = "filter", gap = "xs", wrap = true }, filter) }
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

	local soon = {}
	for _, c in data.coming do
		if mine(c) then
			draw(soon, coming, vs, h, data, c)
		end
	end
	if #soon > 0 then
		table.insert(nodes, group("coming", "Coming up", soon))
	end

	local top, rest = {}, {}
	for i, r in data.running do
		if (vs.project == "" or not r.project or r.project == vs.project) and (vs.tests or r.where == "production") then
			draw(top, going, vs, data, r, i)
		end
	end
	for _, e in data.entries do
		if mine(e) then
			-- It is watched from when the last part of it was out.
			local out = e.at
			for _, p in e.parts do
				out = math.max(out, p.at or 0)
			end
			local age = now - out
			local bad = e.watch and e.watch.state == "bad"
			if not e.quiet and not e.test and (e.state == "going" or (e.watch and ((age < WATCHED and e.watch.state ~= "unseen") or (bad and age < WRONG)))) then
				draw(top, past, vs, h, data, e, words.clock(e.at), true)
			elseif not e.test or vs.tests then
				table.insert(rest, e)
			end
		end
	end
	if #top > 0 then
		table.insert(nodes, group("now", "Now", top))
	end

	local at = 1
	local any = false
	local own = {}
	for _, span in spans_of(now) do
		local list, small = {}, {}
		local folded = span.closed
		for i = at, #rest do
			if rest[i].at < span.from then
				break
			end
			folded = folded and rest[i].id ~= vs.open
		end
		while rest[at] and rest[at].at >= span.from do
			local e = rest[at]
			if vs.project == "" and e.project == data.own and e.id ~= vs.open then
				table.insert(own, e)
			elseif e.quiet or e.test then
				table.insert(small, e)
			else
				draw(list, past, vs, h, data, e, span.time(e.at))
			end
			at += 1
		end
		local n = #list
		-- What just went out of it stands with its day.
		if span.id ~= "just" then
			local of_day, later = {}, {}
			for _, e in own do
				table.insert(if e.at >= span.from then of_day else later, e)
			end
			own = later
			draw(list, own_line, vs, span.id, data, of_day, span.time)
		end
		draw(list, quiet, h, span.id, small)
		if #list > 0 then
			any = true
			table.insert(nodes, if folded then h.fold(`span-{span.id}`, `{span.title} · {words.count(n, "release")}`, { ui.node("col", { key = span.id, gap = "sm" }, list) }) else group(span.id, span.title, list))
		end
	end
	if not any and #top == 0 then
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

--- For Today: the first few that come, and the last ones that went out. Nil when there is none.
function releases.lines(data, h): (any, any)
	local soon, went = {}, {}
	for _, c in data.coming do
		-- Only what has a day or stands in line: what waits for him is in Needs: a next version without a day is always coming.
		if #soon < 2 and not c.need and (c.when or string.find(c.id, "^queue:") or string.find(c.id, "^[^:]+:%a+:")) then
			table.insert(soon, rows.row(`c{#soon}`, c.title, "", words.dots({ c.project, c.when, c.waits }, 3), { ui.button("Show", { key = "show", size = "sm", variant = "quiet", actions = { click = `go=releases:{c.id}` } }) }))
		end
	end
	for _, e in data.entries do
		if #went < 3 and not e.test and not e.quiet and os.time() * 1000 - e.at < DAY and (e.state == "live" or e.state == "store") and e.project ~= data.own then
			table.insert(went, rows.row(`w{#went}`, e.title, "", words.dots({ words.when(e.at), e.project, names(e) }, 3), { ui.button("Show", { key = "show", size = "sm", variant = "quiet", actions = { click = `go=releases:{e.id}` } }) }))
		end
	end
	return rows.group(h, "coming", "Coming up next", soon), rows.group(h, "live", "Went out", went)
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
	-- An older week stays open while what he looks at is in it.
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
