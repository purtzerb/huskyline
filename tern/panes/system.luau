-- "System", behind the gear: the pages the owner seldom needs, each with what it is for, and a mark where something waits for them.

local ui = tern.ui
local about = require("./about")
local words = require("./words")

local ICONS = { machine = "cpu", routines = "clock", plans = "gauge", permissions = "shield", first = "plug", memory = "brain" }

--- What has parts with words of their own.
local LINES = { memory = "People, goals, topics and decisions, with their story." }

local system = { id = "system", label = "System", title = "System" }

function system.new()
	return { data = {} }
end

function system.load(_vs, _h, done)
	done(nil)
end

function system.view(_vs, h): { any }
	local cards, there = { h.head("System") }, {}
	for _, view in h.behind() do
		local name = view.under or view.label
		if there[name] then
			continue
		end
		there[name] = true
		local n = h.count(view.id)
		local line = LINES[view.id] or about.of(view.id).line
		table.insert(cards, ui.node("card", { key = `to-{view.id}`, min = { w = 1 }, actions = { click = `sub={view.id}` } }, { ui.node("row", { key = "in", gap = "md", align = "center" }, words.nodes(
			ui.node("icon", { name = ICONS[view.id] or "gear", tone = "muted" }),
			ui.node("col", { key = "text", gap = "none", grow = 1, basis = 0 }, { words.plain(name, "strong"), words.muted(line) }),
			if n > 0 then ui.badge(`{n} for you`, "warning") else nil,
			ui.node("icon", { key = "to", name = "arrow-right", tone = "muted" })
		)) }))
	end
	return { ui.node("col", { key = "page", gap = "sm", max = { w = "80ch" } }, cards) }
end

function system.tap() end

function system.act() end

return system
