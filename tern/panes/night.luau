-- The night shift in Today: in the evening the jobs to switch on, in the morning what came out, to keep or drop.

local ui = tern.ui
local pictures = require("./pictures")
local words = require("./words")

local night = { id = "night", label = "Night shift", title = "Night shift" }

function night.new()
	return { off = {}, open = {}, pictures = {}, busy = {} }
end

function night.load(vs, h, done)
	h.ask("nightView", {}, function(data, problem)
		if data then
			-- The keys are the same in every proposal, and a result that went moves the others under their finger.
			local shape = tostring(data.tonight and data.tonight.proposed)
			for _, r in data.results do
				shape ..= ` {r.id}`
			end
			if vs.shape and vs.shape ~= shape then
				h.moved("today")
			end
			if vs.data and vs.data.tonight and data.tonight and vs.data.tonight.proposed ~= data.tonight.proposed then
				vs.off = {}
			end
			vs.data, vs.shape = data, shape
		end
		done(problem)
	end)
end

local function tonight(vs, h, t): any
	local list = {}
	local on = 0
	for _, job in t.jobs do
		local off = vs.off[job.key]
		on += if off then 0 else 1
		local share = if job.share then `about {job.share}% of {job.plan}` else `uses {job.plan}`
		table.insert(list, ui.node("row", { key = job.key, gap = "sm", align = "start" }, {
			ui.node("col", { key = "text", gap = "xs", grow = 1, basis = 0 }, {
				words.plain(job.text, if off then "muted" else nil),
				words.muted(words.dots({ job.project, share, `{job.mac} on the Mac` }, 3)),
			}),
			ui.button(if off then "Off" else "On", { key = "switch", size = "sm", on = not off, actions = { click = h.act("switch", job.key) } }),
		}))
	end
	table.insert(list, ui.node("row", { key = "do", gap = "sm" }, {
		ui.button(if on == 0 then "All switched off" else `Start {words.count(on, "job")}`, { key = "start", variant = "primary", disabled = on == 0, busy = vs.busy.start, actions = { click = h.tap("start") } }),
	}))
	return ui.node("card", { key = "tonight", icon = "sparkle", head = t.title or "Tonight, if you like" }, list)
end

local function result(vs, h, r): any
	local open = vs.open[r.id]
	local buttons = {
		ui.button("Keep", { key = "keep", size = "sm", busy = vs.busy[r.id], actions = { click = h.tap("keep", r.id) } }),
		if r.landed then nil else ui.button("Drop", { key = "drop", size = "sm", variant = "quiet", busy = vs.busy[r.id], actions = { click = h.tap("drop", r.id) } }),
	}
	if r.link then
		table.insert(buttons, ui.button("Open", { key = "link", size = "sm", icon = "open", actions = { click = h.act("open", r.link) } }))
	end
	table.insert(buttons, ui.button(if open then "Less" else "Tell me more", { key = "more", size = "sm", variant = "quiet", actions = { click = h.act("more", r.id) } }))
	return ui.node("col", { key = r.id, gap = "xs" }, words.nodes(
		words.plain(r.came),
		words.muted(words.dots({ r.project, r.what, r.landed }, 3)),
		if r.picture then pictures.show(vs.pictures, h, r.picture) else nil,
		if open then words.plain(r.details) else nil,
		if open and r.branch then words.muted(`Branch {r.branch}`) else nil,
		ui.node("row", { key = "do", gap = "sm", wrap = true }, words.nodes(table.unpack(buttons, 1, table.maxn(buttons))))
	))
end

local function morning(vs, h, results, running: number): any
	local list = {}
	for i, r in results do
		list[i] = result(vs, h, r)
	end
	if (running or 0) > 0 then
		table.insert(list, words.muted(`{words.count(running, "job is", "jobs are")} still being worked on.`))
	end
	return ui.node("card", { key = "results", icon = "check", head = `Night shift: {words.count(#results, "result")}`, gap = "lg" }, list)
end

function night.card(vs, h): any?
	local data = vs.data
	if not data then
		return nil
	end
	local t = data.tonight
	local nodes = words.nodes(
		if #data.results > 0 then morning(vs, h, data.results, data.running) else nil,
		if t then tonight(vs, h, t) else nil
	)
	return if #nodes == 0 then nil else ui.node("col", { key = "night", gap = "lg" }, nodes)
end

--- A tap that only the owner may make, with their key.
local function decide(vs, h, name: string, path: string, body, after)
	if vs.busy[name] then
		return
	end
	vs.busy[name] = true
	h.as_owner(path, body, function(value, problem)
		vs.busy[name] = nil
		if problem then
			h.toast("error", problem)
		else
			after(value)
		end
		h.reload("today")
		h.render()
	end, 60_000)
end

function night.tap(vs, h, verb: string, arg: string)
	if verb == "start" and vs.data.tonight then
		local keys = {}
		for _, job in vs.data.tonight.jobs do
			if not vs.off[job.key] then
				table.insert(keys, job.key)
			end
		end
		decide(vs, h, "start", "/night/start", { night = vs.data.tonight.night, proposed = vs.data.tonight.proposed, keys = keys }, function(done)
			vs.data.tonight = nil
			h.toast("success", `Started {words.count(done.started, "job")}. Good night.`)
		end)
	elseif verb == "keep" or verb == "drop" then
		for i, r in vs.data.results do
			if r.id == arg then
				decide(vs, h, arg, `/night/{verb}`, { id = arg }, function(done)
					table.remove(vs.data.results, i)
					h.moved("today")
					h.offer_undo(if verb == "keep" then "Kept" elseif done.drawer then `Dropped; kept in {done.drawer}` else "Dropped", function()
						decide(vs, h, arg, "/night/back", { id = arg }, function() end)
					end)
				end)
				break
			end
		end
	end
end

function night.act(vs, h, verb: string, arg: string)
	if verb == "switch" then
		vs.off[arg] = not vs.off[arg] or nil
	elseif verb == "more" then
		vs.open[arg] = not vs.open[arg] or nil
	elseif verb == "open" then
		h.open(arg)
	end
end

return night
