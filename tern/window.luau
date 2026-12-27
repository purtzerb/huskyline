--!strict
-- Huskyline inside Tern: a palette command for each view, and a widget saying how much waits on you.
-- The views are blocks of the host half; opening one again goes to the block already open.

local naming = require("./panes/name")

local PORT = tern.getenv("HUSKYLINE_PORT") or "4737"
local BASE = `http://127.0.0.1:{PORT}`
local HERE = tern.plugin.dir
local EVERY_MS = 20_000

-- `at` is where the pane goes, as in `panes/views.luau`. The lead chat is a chat and has no view; "Huskyline" itself opens
-- where the owner was last.
type View = { title: string, icon: string, at: string?, chat: boolean? }

local ORDER = { "lead", "pane", "today", "needs", "ideas", "requests", "jobs", "agents", "releases", "chats", "todos", "memory", "decisions", "machine", "routines", "plans", "permissions", "connections", "new-project" }
local VIEWS: { [string]: View } = {
	lead = { title = "Lead chat", icon = "sparkle", chat = true },
	pane = { title = naming.app, icon = "husky" },
	today = { title = "Today", icon = "globe", at = "today" },
	needs = { title = "Needs you", icon = "bell", at = "needs" },
	ideas = { title = "Ideas", icon = "sparkle", at = "ideas" },
	requests = { title = "Requests", icon = "check", at = "requests" },
	jobs = { title = "Work", icon = "check", at = "jobs" },
	agents = { title = "Agents", icon = "list", at = "agents" },
	releases = { title = "Releases", icon = "globe", at = "releases" },
	chats = { title = "Chats", icon = "list", at = "chats" },
	todos = { title = "Todos", icon = "check", at = "todos" },
	memory = { title = "Memory", icon = "list", at = "memory" },
	decisions = { title = "Decisions", icon = "check", at = "decisions" },
	machine = { title = "Machine", icon = "cpu", at = "machine" },
	routines = { title = "Routines", icon = "clock", at = "routines" },
	plans = { title = "AI plans", icon = "clock", at = "plans" },
	connections = { title = "Connections", icon = "plug", at = "first" },
	permissions = { title = "Permissions", icon = "shield", at = "permissions" },
	["new-project"] = { title = "New project", icon = "folder", at = "project" },
}

--- The Huskyline panes open in any tab or session.
local function shown(cx): { number }
	local found = {}
	for _, pane in cx.session:panes() do
		if pane.kind == "plugin" and string.sub(pane.block or "", 1, 10) == "huskyline." and pane.block ~= "huskyline.lead" then
			table.insert(found, pane.pane)
		end
	end
	return found
end

local function failed(cx, title: string, why: any)
	cx:toast("error", `{title} could not open`, naming.shown(tostring(why)))
end

--- `launcher` is the block that asked for the lead chat, which goes once the chat is there.
local function show(cx, view: View, launcher: number?)
	if view.chat then
		tern.fetch(`{BASE}/api/leadOpen`, { method = "POST", headers = { ["content-type"] = "application/json" }, body = "{}", timeout_ms = 20000 }, function(result, cx)
			if not cx then
				return
			end
			if result.status ~= 200 then
				failed(cx, view.title, result.error or result.body)
			elseif launcher then
				cx.layout:close(launcher)
			end
		end)
		return
	end
	local function new(cx)
		if cx:new_block("huskyline.pane", if view.at then { view.at } else nil, if cx.session:focused() then "beside" else "tab") == nil then
			failed(cx, view.title, "Could not open the block")
		end
	end
	local open = shown(cx)
	if #open == 0 then
		new(cx)
		return
	end
	cx.hosts:send(nil, { op = "show", at = view.at, panes = tern.json.array(open) }):next(function(answer, err, cx)
		if not cx then
			return
		end
		if err or type(answer) ~= "table" or type(answer.pane) ~= "number" then
			new(cx)
		else
			cx.layout:focus(answer.pane)
		end
	end)
end

--- Starts the server first when it is not running.
local function open(cx, view: View, launcher: number?)
	tern.process.run({ "node", `{HERE}/../src/cli.mjs`, "up" }, { timeout_ms = 15000 }, function(result, cx)
		if not cx then
			return
		end
		if result.status ~= 0 then
			failed(cx, view.title, result.stderr)
			return
		end
		show(cx, view, launcher)
	end)
end

for _, name in ORDER do
	local view = VIEWS[name]
	tern.command({
		id = name,
		title = view.title,
		icon = view.icon,
		group = naming.app,
		run = function(cx)
			open(cx, view, nil)
		end,
	})
end

-- The Lead chat block asking for the chat.
tern.route.link(function(link, cx)
	if link.url ~= "tern-huskyline://lead" then
		return nil
	end
	-- Any program can print such a link, under any words. Only the block that asks is acted on, and known by its kind,
	-- which unlike a title no program can choose.
	local asked = link.pane and cx.session:pane(link.pane)
	if asked and asked.kind == "plugin" and asked.block == "huskyline.lead" then
		open(cx, VIEWS.lead, link.pane)
	end
	return { handled = true }
end)

-- Tell the host half which native blocks are visible vs hidden in this window,
-- so background blocks slow down without ever freezing. Each window VM uses its own reporter id.
local REPORTER_ID = `{math.floor(tern.now() * 1000)}-{math.random(1, 1_000_000_000)}`
local last_report_key: string? = nil

local function join_nums(nums: { number }): string
	local parts: { string } = {}
	for i, id in nums do
		parts[i] = tostring(id)
	end
	return table.concat(parts, ",")
end

local function report_visible(cx, closing: boolean?)
	local visible: { number } = {}
	local hidden: { number } = {}
	if not closing then
		local focused_id = cx.session:focused()
		local focused = focused_id and cx.session:pane(focused_id)
		local active_tab = focused and focused.tab
		for _, pane in cx.session:panes() do
			if pane.kind == "plugin" and string.sub(pane.block or "", 1, 10) == "huskyline." then
				if pane.parked then
					table.insert(hidden, pane.pane)
				elseif pane.floating or active_tab == nil or pane.tab == active_tab then
					-- Unknown active_tab counts as visible so a transitional focus state never pauses polling.
					table.insert(visible, pane.pane)
				else
					table.insert(hidden, pane.pane)
				end
			end
		end
		table.sort(visible)
		table.sort(hidden)
	end
	local key = `{if closing then "!" else ""}{join_nums(visible)}|{join_nums(hidden)}`
	if key == last_report_key then
		return
	end
	last_report_key = key
	cx.hosts
		:send(nil, {
			op = "agents_visible",
			reporter = REPORTER_ID,
			visible = tern.json.array(visible),
			hidden = tern.json.array(hidden),
			closing = closing == true,
		})
		:next(function(_ans, err)
			if err then
				-- Allow the next event to retry if the host half was mid-reload.
				last_report_key = nil
			end
		end)
end

-- `window_start` does not re-fire on plugin reload, so report once after load too.
tern.timer(0, function(cx)
	if cx then
		report_visible(cx, false)
	end
end)

tern.on("window_start", function(cx)
	report_visible(cx, false)
end)
tern.on("focus", function(_ev, cx)
	report_visible(cx, false)
end)
tern.on("pane_created", function(_ev, cx)
	report_visible(cx, false)
end)
tern.on("pane_closed", function(_ev, cx)
	report_visible(cx, false)
end)
tern.on("tab_created", function(_ev, cx)
	report_visible(cx, false)
end)
tern.on("tab_closed", function(_ev, cx)
	report_visible(cx, false)
end)
tern.on("session_ended", function(_ev, cx)
	report_visible(cx, false)
end)
tern.on("unload", function(cx)
	report_visible(cx, true)
end)

-- How many things wait on the owner: nil while the server is not running, which the widget then leaves out.
local waiting: number? = nil

--- What the server called the list last. While it has not changed, it is not sent again.
local seen: string? = nil

--- How many items of the Needs you list are open.
local function count(then_: (number?) -> ())
	tern.fetch(`{BASE}/api/needs`, { method = "POST", headers = { ["content-type"] = "application/json", ["x-pane"] = "look", ["x-have"] = if waiting then seen else nil }, body = "{}", timeout_ms = 10000 }, function(result)
		if result.status == 304 then
			then_(waiting)
			return
		end
		seen = result.headers["x-rev"]
		local ok, answer = pcall(tern.json.decode, result.body or "")
		then_(if result.status == 200 and ok and answer.open then #answer.open else nil)
	end)
end

local function poll()
	count(function(found)
		if found ~= waiting then
			waiting = found
			tern.chrome.refresh()
		end
		tern.timer(EVERY_MS, poll)
	end)
end
poll()

tern.chrome.widget("waiting", {
	name = "Waiting on you",
	description = `How many {naming.app} items need your answer`,
	icon = "bell",
	render = function()
		if waiting == nil then
			return nil
		end
		return {
			text = if waiting == 0 then "Nothing waiting" else `{waiting} waiting on you`,
			tone = if waiting == 0 then "muted" else "warn",
			command = "plugin.huskyline.needs",
		}
	end,
})
