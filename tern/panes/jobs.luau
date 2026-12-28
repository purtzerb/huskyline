-- "Running" and "Done today": all there is to do in plain sentences. What needs the owner stands on top and opens in the Needs tab;
-- any other piece of work opens in its place, with who is on it, what that agent does right now, and its last words.

local ui = tern.ui
local agents = require("./agents")
local rows = require("./rows")
local words = require("./words")

local FIRST = 8
--- What waits is not their to look after, so only the next ones are in sight.
local FIRST_WAITING = 3

local jobs = { id = "jobs", behind = "requests", label = "Running", title = "Running" }

function jobs.new(saved)
	return { part = saved and saved.part or "", open = saved and saved.open }
end

function jobs.save(vs)
	return { part = vs.part, open = vs.open }
end

function jobs.parts()
	return { { id = "", label = "Running" }, { id = "done", label = "Done today" } }
end

--- Reads what is known about the opened piece of work, and listens to its agent.
local function read(vs, h)
	local id = vs.open
	if not id or string.match(id, "^%a+:") then
		vs.more = nil
		return
	end
	if not vs.more or vs.more.id ~= id then
		vs.more = { id = id }
	end
	local more = vs.more
	h.ask("workOne", { id = id, known = true }, function(one, problem)
		more.one, more.problem = one or more.one, problem
		h.render()
		if not one or not one.agent then
			return
		end
		h.ask("agents", {}, function(all)
			for _, a in all and all.agents or {} do
				if a.ref == one.agent then
					more.agent = a
					more.talk = more.talk or { id = a.id, plain = a.plain }
					agents.listen(h, more.talk)
				end
			end
			h.render()
		end)
	end)
end

function jobs.load(vs, h, done)
	h.ask("workView", {}, function(data, problem)
		if data then
			vs.data = data
			read(vs, h)
		end
		done(problem)
	end)
end

--- All that is known about one piece of work.
local function detail(vs, h, row): { any }
	local more = if vs.more and vs.more.id == row.id then vs.more else nil
	if not more then
		return {}
	end
	if not more.one then
		return { if more.problem then words.muted(more.problem) else ui.node("shimmer", { key = "more", text = "Reading about it…" }) }
	end
	local one, a = more.one, more.agent
	local nodes = {}
	local facts = {}
	if one.branch and one.branch ~= "none" then
		table.insert(facts, { "Branch", ui.span(one.branch, "mono") })
	end
	if #one.done.commits > 0 then
		table.insert(facts, { "Commits", tostring(#one.done.commits) })
	end
	if one.done.notCommitted then
		table.insert(facts, { "Not committed", one.done.notCommitted })
	end
	if #facts > 0 then
		table.insert(nodes, ui.kv(facts))
	end
	if #one.done.commits > 0 then
		local list = {}
		for i, commit in one.done.commits do
			list[i] = words.muted(commit)
		end
		table.insert(nodes, h.fold(`commits-{row.id}`, "What is done", list))
	end
	if a then
		table.insert(nodes, ui.rule(`On it: {a.name}`))
		if a.doing and a.doing ~= "" and a.state ~= "finished" then
			table.insert(nodes, words.plain(`Now: {a.doing}`))
		end
		table.insert(nodes, words.muted(agents.about(a)))
		table.move(agents.last_words(more.talk), 1, 20, #nodes + 1, nodes)
		table.insert(nodes, ui.node("row", { key = "do", gap = "sm" }, { ui.button("Show the agent", { key = "agent", icon = "arrow-right", actions = { click = `agent={a.id}` } }) }))
	elseif one.done.lastWords then
		table.insert(nodes, ui.text({ ui.span("Last message", "muted strong") }))
		table.insert(nodes, words.plain(one.done.lastWords))
	elseif not one.agent then
		table.insert(nodes, words.muted("No agent is on it yet."))
	end
	return nodes
end

local function card(vs, h, key: string, row): any
	local open = vs.open == row.id
	-- Why it waits in a few words; the numbers behind it are there when it opens.
	local state = if open then row.state else string.match(row.state, "^[^:]+") or ""
	local about = words.dots({ row.project, (string.gsub(state, "%.$", "")), if row.since > 0 then words.when(row.since) else nil }, 3)
	local act = `open={row.id}`
	local text = ui.node("col", { key = "text", gap = "xs", grow = 1, basis = 0, actions = if open then { click = act } else nil }, { words.plain(row.text, if open then "strong" else ""), words.muted(about) })
	return ui.node("card", { key = key, selected = open, min = { w = 1 }, actions = if open then nil else { click = act } }, { ui.node("col", { key = "in", gap = "md" }, {
		ui.node("row", { key = "top", gap = "sm", align = "start" }, { text }),
		table.unpack(if open then detail(vs, h, row) else {}),
	}) })
end

--- A heading with its cards: the first few, and the rest folded away.
local function part(vs, h, key: string, title: string, list, none: string?, first: number?): any
	if #list == 0 and not none then
		return nil
	end
	local nodes, more = { ui.rule(if #list > 0 then `{title} · {#list}` else title) }, {}
	for i, row in list do
		table.insert(if i <= (first or FIRST) or row.id == vs.open then nodes else more, card(vs, h, `r-{string.gsub(row.id, "%W", "-")}`, row))
	end
	if #list == 0 then
		table.insert(nodes, words.muted(none :: string))
	elseif #more > 0 then
		table.insert(nodes, h.fold(`jobs-{key}`, `{#more} more`, { ui.node("col", { key = "list", gap = "sm" }, more) }))
	end
	return ui.node("col", { key = key, gap = "sm" }, nodes)
end

--- What the lead does without a request is only counted: its names are written for agents.
local function small(n: number?): any
	return if n and n > 0 then words.muted(`and {words.count(n, "smaller thing", "smaller things")} the lead sees to`) else nil
end

function jobs.view(vs, h): { any }
	local data = vs.data
	local nodes
	if vs.part == "done" then
		local rest = data.more.done
		nodes = words.nodes(
			h.head("Done today"),
			part(vs, h, "done", "Done", data.done, "Nothing yet."),
			if rest > 0 then words.muted(`and {words.count(rest, "smaller thing", "smaller things")}`) else nil
		)
	else
		-- The questions themselves are on Needs.
		local asked, yours = {}, {}
		for _, row in data.needsYou do
			table.insert(if row.need then asked else yours, row)
		end
		nodes = words.nodes(
			h.head("Running", `{#data.now} running{if #data.waiting > 0 then `, {#data.waiting} waiting` else ""}`),
			if #asked > 0 then ui.node("card", { key = "needs", tone = "warning", icon = "bell", head = `{words.count(#asked, "question waits", "questions wait")} for you`, min = { w = 1 }, actions = { click = "need=" } }, { ui.button("Answer", { key = "answer", size = "sm", variant = "primary", actions = { click = "need=" } }) }) else nil,
			part(vs, h, "you", "Needs you", yours),
			part(vs, h, "now", "Now", data.now, if (data.more.now or 0) == 0 then "Nobody is working on anything." else nil),
			small(data.more.now),
			part(vs, h, "waiting", "Waiting", data.waiting, nil, FIRST_WAITING),
			small(data.more.waiting)
		)
	end
	return { ui.node("col", { key = "page", gap = "lg", max = { w = "110ch" } }, nodes) }
end

function jobs.known(vs, id: string)
	for _, list in { vs.data.now, vs.data.waiting, vs.data.done } do
		for _, one in list do
			if one.id == id then
				return { title = one.text, line = words.dots({ one.project, one.state }, 2) }
			end
		end
	end
	return nil
end

function jobs.pick(vs, h, id: string)
	vs.part, vs.open = "", id
	for _, row in if vs.data then vs.data.done else {} do
		if row.id == id then
			vs.part = "done"
		end
	end
	read(vs, h)
end

function jobs.tap() end

function jobs.act(vs, h, act: string, value: string)
	if act == "need" then
		h.go("needs", if value ~= "" then value else nil)
	elseif act == "agent" then
		h.go("agents", value)
	elseif act == "open" then
		vs.open = if vs.open == value then nil else value
		read(vs, h)
	end
end

return jobs
