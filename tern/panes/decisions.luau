-- "Decisions": what the owner decided, newest first. One that was replaced says so.

local ui = tern.ui
local rows = require("./rows")
local naming = require("./name")
local words = require("./words")

local decisions = { id = "decisions", behind = "system", label = "Decisions", title = "Decisions", under = "Memory", every = 300_000 }

function decisions.new()
	return { data = nil }
end

function decisions.load(vs, h, done)
	h.as_owner("/owner/decisions", {}, function(answer, problem)
		if type(answer) == "table" and type(answer.decisions) == "table" then
			vs.data = answer.decisions
		end
		done(problem)
	end)
end

function decisions.view(vs, h): { any }
	local find = string.lower(h.typed("find-decision"))
	local cards, old = {}, {}
	for i, d in vs.data do
		if find == "" or naming.finds(`{d.title} {d.what} {d.why} {d.project}`, find) then
			local open = vs.open == d.id
			local card = ui.node("card", { key = `d{i}`, selected = open, min = { w = 1 }, actions = { click = `open={d.id}` } }, { ui.node("col", { gap = "xs" }, words.nodes(
				words.plain(d.title, "strong"),
				words.muted(words.dots({ words.day(d.date), d.project, if d.replacedBy then "no longer holds" else nil }, 3)),
				if open then words.plain(d.what) else nil,
				if open and d.why and d.why ~= "" then words.muted(`Why: {d.why}`) else nil
			)) })
			table.insert(if d.replacedBy then old else cards, card)
		end
	end
	local nodes = { h.head("Decisions"), h.field("find-decision", { one = true, icon = "search", placeholder = "Find a decision" }), rows.group(h, "holds", "Still in effect", cards, "None found.") }
	if #old > 0 then
		table.insert(nodes, h.fold("decisions-old", `Replaced · {#old}`, { ui.node("col", { key = "list", gap = "sm" }, old) }))
	end
	return { ui.node("col", { key = "page", gap = "lg", max = { w = "100ch" } }, nodes) }
end

function decisions.tap() end

function decisions.act(vs, _h, verb: string, arg: string)
	if verb == "open" then
		vs.open = if vs.open == arg then nil else arg
	end
end

return decisions
