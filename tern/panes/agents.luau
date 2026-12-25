-- "Agents": who works for the owner right now, on what, and their last words. An opened piece of work shows the same card.

local ui = tern.ui
local words = require("./words")
local rows = require("./rows")

--- So much of what an agent said and did is kept, and so much of it shown.
local KEPT = 200
local STEPS = 4
local RECENT_FAILED_MS = 4 * 3_600_000

local agents = { id = "agents", label = "Agents", title = "Agents", every = 4_000 }

--- Only what needs the owner has a color: the rest the lead sees to.
local STATES = {
	waiting = { "Needs you", "warning" }, working = { "Working", "accent" }, reviewing = { "Being checked", "accent" }, asked = { "Asked the lead", "muted" },
	finished = { "Done", "muted" }, failed = { "Stopped", "muted" },
}

local function state_of(a): (string, string)
	if a.stuck and a.state ~= "waiting" then
		return "Quiet for a while", "muted"
	end
	local known = STATES[a.state] or { "Idle", "muted" }
	return known[1], known[2]
end

--- Agents write Markdown. A picture in it would be fetched from wherever it says.
local function safe(text: string): any
	local s = string.gsub(text, "!%[", "!\\[")
	return ui.md((string.gsub(s, "<([Ii][Mm][Gg]%f[%s/>])", "&lt;%1")), { run = false })
end

local function one_line(text: string, most: number): string
	local clean = words.trim((string.gsub(text, "%s+", " ")))
	return if (utf8.len(clean) or #clean) <= most then clean else string.sub(clean, 1, (utf8.offset(clean, most) or most + 1) - 1) .. "…"
end

--- Reads on in what an agent says and does. `talk` is what is known of it so far, and changes.
function agents.listen(h, talk)
	if talk.reading or talk.plain then
		return
	end
	talk.reading = true
	h.ask("agentView", { id = talk.id, since = talk.total or 0, generation = talk.generation }, function(now, problem)
		talk.reading = false
		talk.problem = problem
		if now then
			if now.generation ~= talk.generation or not talk.items then
				talk.items = {}
			end
			for _, item in now.items do
				table.insert(talk.items, item)
			end
			if #talk.items > KEPT then
				talk.items = table.move(talk.items, #talk.items - KEPT + 1, #talk.items, 1, {})
			end
			talk.generation, talk.total, talk.report = now.generation, now.total, now.report
		end
		h.render()
	end)
end

--- What an agent does right now and its last words.
function agents.last_words(talk): { any }
	if not talk.items then
		return { if talk.problem then words.muted(talk.problem) else ui.node("shimmer", { key = "words", text = "Reading its latest words…" }) }
	end
	if talk.report and talk.report ~= "" then
		return { ui.text({ ui.span("Its report", "muted strong") }), safe(talk.report) }
	end
	local said, steps
	for i = #talk.items, 1, -1 do
		local item = talk.items[i]
		if item.text and item.text ~= "" and item.kind ~= "did" then
			said = item
			break
		elseif item.text and item.text ~= "" then
			steps = steps or {}
			if #steps < STEPS then
				table.insert(steps, 1, words.muted(`· {one_line(item.text, 100)}`))
			end
		end
	end
	local nodes = {}
	if said then
		table.insert(nodes, ui.text({ ui.span(if said.kind == "told" then "Told the lead" elseif said.kind == "asked" then "Asked" elseif said.kind == "heard" then "Was told" else "Latest words", "muted strong") }))
		table.insert(nodes, safe(said.text))
	end
	if steps then
		table.insert(nodes, ui.text({ ui.span("Latest steps", "muted strong") }))
		table.insert(nodes, ui.node("col", { key = "steps", gap = "xs" }, steps))
	end
	return if #nodes > 0 then nodes else { words.muted("It has not said anything yet.") }
end

--- Facts about an agent in one line.
function agents.about(a): string
	local minutes = (a.workedMs or 0) // 60_000
	return words.dots({
		a.model, if minutes >= 90 then `{(minutes + 30) // 60} hours of work` elseif minutes > 0 then `{minutes} min of work` else nil, if a.lastAt then `last seen {words.ago(a.lastAt)}` else nil,
	}, 3)
end

function agents.new(saved)
	return { open = saved and saved.open, busy = {} }
end

function agents.save(vs)
	return { open = vs.open }
end

local function open(vs, h)
	if not vs.open then
		vs.talk = nil
		return
	end
	if not vs.talk or vs.talk.id ~= vs.open then
		vs.talk = { id = vs.open }
		for _, a in if vs.data then vs.data.agents else {} do
			if a.id == vs.open then
				vs.talk.plain = a.plain
			end
		end
	end
	agents.listen(h, vs.talk)
end

function agents.load(vs, h, done)
	h.ask("agents", {}, function(data, problem)
		if data then
			vs.data = data
			open(vs, h)
		end
		done(problem)
	end)
end

function agents.pick(vs, h, id: string)
	vs.open = id
	open(vs, h)
end

local function card(vs, h, a): any
	local label, tone = state_of(a)
	local top = ui.node("row", { key = "top", gap = "sm", align = "start", actions = { click = `open={a.id}` } }, {
		ui.node("text", { key = "name", spans = { ui.span(a.name, "strong") }, grow = 1, basis = 0 }),
		ui.badge(label, tone),
	})
	local goal, doing = a.goal or "", a.question or a.doing or ""
	if a.id ~= vs.open then
		return ui.node("card", { key = `a-{a.id}`, min = { w = 1 }, actions = { click = `open={a.id}` } }, { ui.node("col", { key = "in", gap = "xs" }, words.nodes(
			top,
			-- What it is for comes first; its name alone tells them little.
			if goal ~= "" then ui.node("text", { spans = { ui.span(one_line(goal, 200), "") }, lines = 2 }) else nil,
			if doing ~= "" and doing ~= goal then ui.node("text", { spans = { ui.span(`Now: {one_line(doing, 200)}`, "muted") }, lines = 1 }) else nil,
			words.muted(agents.about(a))
		)) })
	end
	local nodes = { top }
	if a.goal and a.goal ~= "" then
		table.insert(nodes, words.plain(a.goal))
	end
	if doing ~= a.goal and doing ~= "" then
		table.insert(nodes, words.plain(`Now: {one_line(doing, 400)}`))
	end
	table.insert(nodes, words.muted(agents.about(a)))
	if not a.plain and vs.talk then
		table.move(agents.last_words(vs.talk), 1, 20, #nodes + 1, nodes)
		table.insert(nodes, ui.node("row", { key = "do", gap = "sm" }, { ui.button("Show in omp", { key = "show", icon = "open", busy = vs.busy[a.id], actions = { click = h.tap("show", a.id) } }) }))
	end
	return ui.node("card", { key = `a-{a.id}`, selected = true, min = { w = 1 } }, { ui.node("col", { key = "in", gap = "md" }, nodes) })
end

function agents.view(vs, h): { any }
	local now = vs.data.now or os.time() * 1000
	local groups, order, ended, yours = {}, {}, {}, {}
	local running = 0
	for _, a in vs.data.agents do
		if a.kind == "lead" and a.state == "idle" then
			continue
		end
		if a.state == "waiting" then
			table.insert(yours, card(vs, h, a))
		elseif a.state == "finished" or (a.state == "failed" and now - (a.lastAt or 0) > RECENT_FAILED_MS) then
			table.insert(ended, card(vs, h, a))
		else
			local name = if a.project and a.project ~= "" then a.project else "Other"
			if not groups[name] then
				groups[name] = {}
				table.insert(order, name)
			end
			running += if a.state == "failed" then 0 else 1
			table.insert(groups[name], card(vs, h, a))
		end
	end
	table.sort(order)
	local nodes = { h.head("Agents", if running > 0 then `{running} at work` else "Nobody is at work", { h.refresh() }) }
	if #yours > 0 then
		table.insert(nodes, ui.node("col", { key = "yours", gap = "sm" }, { ui.rule("Needs you"), table.unpack(yours) }))
	end
	for i, name in order do
		table.insert(nodes, ui.node("col", { key = `g{i}`, gap = "sm" }, words.nodes(ui.rule(`{name} · {#groups[name]}`), h.about(name), table.unpack(groups[name]))))
	end
	if #ended > 0 then
		table.insert(nodes, h.fold("agents-ended", `Ended today · {#ended}`, { ui.node("col", { key = "list", gap = "sm" }, ended) }))
	end
	return { ui.node("col", { key = "page", gap = "lg", max = { w = "110ch" } }, nodes) }
end

function agents.tap(vs, h, verb: string, arg: string)
	if verb == "show" then
		rows.run(vs, h, arg, "agentShow", { id = arg }, function(result)
			h.toast("success", result.opened or "Opened in omp")
		end)
	end
end

function agents.act(vs, h, verb: string, arg: string)
	if verb == "open" then
		vs.open = if vs.open == arg then nil else arg
		open(vs, h)
	end
end

return agents
