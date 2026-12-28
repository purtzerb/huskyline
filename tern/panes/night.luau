-- The night shift, on Decide in the evening: may these jobs run tonight? What came out of them is the lead's to say.

local ui = tern.ui
local words = require("./words")

local night = { id = "night" }

function night.new()
	return { off = {}, busy = {} }
end

function night.load(vs, h, done)
	h.ask("nightView", {}, function(data, problem)
		if data then
			-- The keys are the same in every proposal.
			local shape = tostring(data.tonight and data.tonight.proposed)
			if vs.shape and vs.shape ~= shape then
				h.moved()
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
	table.insert(list, words.muted("Without your tap the lead decides. Nothing goes live, and nothing is sent or spent."))
	return ui.node("card", { key = "tonight", icon = "sparkle", head = t.title or `May {if #t.jobs == 1 then "this" else "these"} run tonight?` }, list)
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
		h.reload()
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
	end
end

function night.act(vs, h, verb: string, arg: string)
	if verb == "switch" then
		vs.off[arg] = not vs.off[arg] or nil
	end
end

function night.card(vs, h): any
	return if vs.data and vs.data.tonight then tonight(vs, h, vs.data.tonight) else nil
end

return night
