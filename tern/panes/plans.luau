-- "AI plans": whether what is paid for is enough, what would be lost, and who is using it. One button: put to use what would
-- be lost.

local ui = tern.ui
local words = require("./words")

local NAMED = 2

local plans = { id = "plans", label = "AI plans", title = "AI plans" }

function plans.new()
	return { busy = false }
end

function plans.load(vs, h, done)
	h.ask("plansView", {}, function(data, problem)
		vs.data = data or vs.data
		done(problem)
	end)
end

local function account(a, key: string): any
	local head = words.dots({ a.who, `{a.left}% left`, a.startsOver and `starts over {a.startsOver}` }, 3)
	-- The bar shows what the words say: what is left.
	return ui.node("col", { key = key, gap = "xs" }, words.nodes(
		words.plain(head),
		ui.meter(math.clamp(a.left / 100, 0, 1), ""),
		if a.tone ~= "good" then words.plain(a.state) else nil,
		if a.short then words.muted(a.short) else nil,
		if a.resets then words.muted(a.resets) else nil
	))
end

local function maker(h, m): any
	local list = { words.plain(m.name, "strong") }
	for i, a in m.accounts do
		table.insert(list, account(a, `a{i}`))
	end
	local using = m.using
	if #using > 0 then
		local first = table.move(using, 1, math.min(NAMED, #using), 1, {})
		table.insert(list, words.muted(`Working now: {table.concat(first, " · ")}`))
		if #using > NAMED then
			local rest = {}
			for i = NAMED + 1, #using do
				table.insert(rest, words.plain(using[i]))
			end
			table.insert(list, h.fold(`using-{m.name}`, `and {#using - NAMED} more`, rest))
		end
	end
	return ui.node("col", { key = m.name, gap = "sm" }, list)
end

function plans.view(vs, h): { any }
	local data = vs.data
	local nodes = { h.head("AI plans", nil, { h.refresh() }) }
	table.insert(nodes, words.plain(data.verdict.text, "strong"))
	if data.using then
		table.insert(nodes, words.plain(data.using))
	elseif data.useUp then
		table.insert(nodes, ui.node("row", { key = "do" }, { ui.button(data.useUp.label, { key = "useup", variant = "primary", busy = vs.busy, actions = { click = h.tap("useup") } }) }))
	end
	local list = {}
	for i, m in data.makers do
		list[i] = maker(h, m)
	end
	table.insert(nodes, ui.node("col", { key = "makers", gap = "lg", max = { w = "70ch" } }, list))
	if data.unused then
		table.insert(nodes, words.muted(data.unused))
	end
	return nodes
end

function plans.tap(vs, h)
	local use = vs.data.useUp
	if vs.busy or not use then
		return
	end
	vs.busy = true
	h.as_owner("/night/useup", { maker = use.maker, ["until"] = use["until"] }, function(_, problem)
		vs.busy = false
		if problem then
			h.toast("error", problem)
		else
			h.toast("success", "The lead is picking jobs from your lists. They'll show up in Today.")
		end
		h.render()
	end)
end
function plans.act() end

return plans
