-- Who works for them, beside the talk with the lead: one short word on top of a phone's page, a narrow column on the Mac. A tap on one
-- says what it does.

local ui = tern.ui
local agents = require("./agents")
local words = require("./words")

local beside = {}

--- Those at work, who needs them first. The lead is the one they talk to, so it is not among them.
local function at_work(vs): { any }
	local found = {}
	for _, state in { "waiting", "working", "reviewing", "asked" } do
		for _, a in if vs.data then vs.data.agents else {} do
			if a.kind ~= "lead" and a.state == state then
				table.insert(found, a)
			end
		end
	end
	return found
end

local function said(all): (string, string?)
	local waits = 0
	for _, a in all do
		waits += if a.state == "waiting" then 1 else 0
	end
	if waits > 0 then
		return `{waits} {if waits == 1 then "needs" else "need"} you`, "warning"
	end
	return `{#all} working`, nil
end

--- `hidden` while the column says it; on a phone it is there all the same (`pane.css`).
function beside.word(vs, hidden: boolean): any?
	local all = at_work(vs)
	if #all == 0 then
		return nil
	end
	local text, tone = said(all)
	return ui.node("col", { key = "atwork", role = "huskyline.atwork", hidden = hidden }, { ui.button(text, { key = "open", size = "sm", variant = "quiet", icon = "bot", tone = tone, actions = { click = "pop=working" } }) })
end

local function list(vs, all): { any }
	local nodes = {}
	for _, a in all do
		local open = vs.open == a.id
		local label, tone = agents.state_of(a)
		table.insert(nodes, ui.node("col", { key = `w-{a.id}`, gap = "xs" }, words.nodes(
			ui.node("col", { key = "top", gap = "none", actions = { click = `worker={a.id}` } }, words.nodes(
				ui.node("text", { key = "name", spans = { ui.span(a.name, "strong"), ui.span(if a.state == "working" and not a.stuck then "" else `  {label}`, tone) } }),
				if a.question or a.goal then ui.node("text", { key = "goal", spans = { ui.span(a.question or a.goal, "muted") }, lines = if open then nil else 2 }) else nil
			)),
			if open and a.doing and a.doing ~= "" then words.plain(`Now: {a.doing}`) else nil,
			if open and not a.plain and vs.talk then ui.node("col", { key = "words", gap = "xs" }, agents.last_words(vs.talk)) else nil
		)))
	end
	return nodes
end

--- The column. Nil when nobody works, so the talk has the whole width.
function beside.column(vs): any?
	local all = at_work(vs)
	if #all == 0 then
		return nil
	end
	return ui.node("col", { key = "beside", role = "huskyline.beside" }, { ui.node("scroll", { key = "list", role = "huskyline.beside.list", gap = "md" }, { words.muted((said(all))), table.unpack(list(vs, all)) }) })
end

function beside.pop(vs, h): any
	local all = at_work(vs)
	return h.pop("working", "At work", if #all > 0 then list(vs, all) else { words.muted("Nobody is at work now.") })
end

return beside
