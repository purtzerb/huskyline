-- "Done": the requests that are finished, those that are new to the owner first. They are drawn by requests.luau. What went out has a page of
-- its own (releases.luau), and what they answered lies on Decide, under "Earlier".

local ui = tern.ui
local requests = require("./requests")
local words = require("./words")

--- So many of what is new, and of what they have seen, before the rest is folded.
local NEW, BEFORE = 8, 12

local done = { id = "done", label = "Done", title = "Done", holds = "needs" }

function done.new()
	return {}
end

--- They went to another tab: what they opened takes its place among the finished at the next visit.
function done.leave(vs)
	if vs.own then
		vs.own.kept = {}
	end
end

function done.load(vs, h, finish)
	local own = h.state("requests")
	vs.own = own
	requests.load(own, h, function(problem)
		vs.data = own.data
		finish(problem)
	end)
end

function done.view(_vs, h): { any }
	local own = h.state("requests")
	local fresh, new, before = requests.fresh(own), {}, {}
	local unseen = 0
	for _, r in fresh do
		new[r.id] = true
		unseen += if r.unseen then 1 else 0
	end
	for _, r in own.data.done do
		if not new[r.id] then
			table.insert(before, r)
		end
	end
	local nodes = { h.head("Done") }
	if #fresh > 0 then
		table.insert(nodes, ui.node("col", { key = "new", gap = "sm" }, words.nodes(
			ui.rule(`New to you · {#fresh}`),
			if unseen > 1 then ui.node("row", { key = "seen-row" }, { ui.button("Mark all seen", { key = "seen", size = "sm", icon = "check", actions = { click = h.tap("seen") } }) }) else nil,
			table.unpack(requests.list(own, h, "new", fresh, NEW))
		)))
	end
	if #before > 0 then
		local list = requests.list(own, h, "before", before, BEFORE)
		if (own.data.more or 0) > 0 then
			table.insert(list, words.muted(`and {own.data.more} older`))
		end
		table.insert(nodes, ui.node("col", { key = "before", gap = "sm" }, { ui.rule("Finished"), table.unpack(list) }))
	end
	if #fresh + #before == 0 then
		table.insert(nodes, words.muted("Nothing is finished yet."))
	end
	return { ui.node("col", { key = "page", gap = "lg", max = { w = "110ch" } }, nodes) }
end

function done.tap(_vs, h, verb: string, arg: string)
	requests.tap(h.state("requests"), h, verb, arg)
end

function done.act(_vs, h, act: string, value: string)
	requests.act(h.state("requests"), h, act, value)
end

return done
