--!strict
-- Native Tern blocks for Huskyline.
-- The lead chat's launcher, and the one pane with all else. Its views are files in `panes`; see `panes/guide.md`.

local ui = tern.ui
local panes = require("./panes/shell")

--- The lead chat is a chat, no view: this block asks the window half to bring it up, and goes.
local function open_lead(cx)
	cx:open("tern-huskyline://lead")
end
tern.block.define("lead", {
	font = "sans",
	init = function(cx, _args, saved)
		-- A block that is restored after a restart waits to be asked, so nothing opens by itself.
		if not saved then
			open_lead(cx)
		end
		return true
	end,
	title = function()
		return "Lead chat"
	end,
	view = function()
		return {
			main = ui.col({
				ui.text({ ui.span("The lead chat opens here in Tern on your Mac.", "muted") }),
				ui.button("Open", { actions = { click = "open" } }),
			}),
		}
	end,
	event = function(_state, ev, cx)
		if ev.act == "open" then
			open_lead(cx)
		end
	end,
	save = function()
		return { asked = true }
	end,
})

type VisibilityReport = {
	visible: { [number]: boolean },
	hidden: { [number]: boolean },
}

local reports_by_reporter: { [string]: VisibilityReport } = {}

local function pane_running(pane: number): boolean
	for _, p in tern.pane.list() do
		if p.pane == pane then
			return true
		end
	end
	return false
end

--- Fail towards fresh: a pane is considered hidden only when at least one window explicitly
--- reports it as hidden AND no window reports it as visible. Unknown always counts as visible.
local function is_visible(pane: number): boolean
	if not pane_running(pane) then
		return false
	end
	local seen_hidden = false
	for _, rep in reports_by_reporter do
		if rep.visible[pane] then
			return true
		end
		if rep.hidden[pane] then
			seen_hidden = true
		end
	end
	return not seen_hidden
end

local function to_num_set(list: any): { [number]: boolean }
	local set: { [number]: boolean } = {}
	if type(list) == "table" then
		for _, id in list do
			if type(id) == "number" then
				set[id] = true
			end
		end
	end
	return set
end

tern.on("message", function(ev, _cx)
	if type(ev.data) == "table" and ev.data.op == "dropped" and type(ev.data.pane) == "number" and type(ev.data.paths) == "table" then
		panes.dropped(ev.data.pane, ev.data.paths)
		return { ok = true }
	end
	if type(ev.data) ~= "table" or ev.data.op ~= "agents_visible" then
		return nil
	end
	local reporter = if type(ev.data.reporter) == "string" and ev.data.reporter ~= ""
		then ev.data.reporter
		else tostring(ev.window or "default")
	if ev.data.closing then
		reports_by_reporter[reporter] = nil
	else
		reports_by_reporter[reporter] = {
			visible = to_num_set(ev.data.visible or ev.data.panes),
			hidden = to_num_set(ev.data.hidden),
		}
	end
	panes.windows_changed()
	return { ok = true }
end)

panes.define(is_visible)
