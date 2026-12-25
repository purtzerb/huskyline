--!strict
-- Huskyline inside Tern: a palette command for each view, and a widget saying how much waits on you.
-- The views are blocks of the host half; opening one again goes to the block already open.

local PORT = tern.getenv("HUSKYLINE_PORT") or "4727"
local BASE = `http://127.0.0.1:{PORT}`
local HERE = tern.plugin.dir
local EVERY_MS = 20_000

-- `block` is the kind of block that shows the view. The lead chat is a chat and has none.
type View = { title: string, icon: string, block: string? }

local ORDER = { "lead", "needs", "jobs", "agents", "routines", "machine", "status", "todos", "inbox", "new-project" }
local VIEWS: { [string]: View } = {
	lead = { title = "Lead chat", icon = "sparkle" },
	needs = { title = "Needs you", icon = "bell", block = "needs" },
	jobs = { title = "Work", icon = "check", block = "jobs" },
	agents = { title = "Agents", icon = "list", block = "agents" },
	routines = { title = "Routines", icon = "clock", block = "routines" },
	machine = { title = "Machine", icon = "cpu", block = "machine" },
	status = { title = "Start page", icon = "globe", block = "status" },
	todos = { title = "Todos", icon = "check", block = "todos" },
	inbox = { title = "Inbox", icon = "inbox", block = "status" },
	["new-project"] = { title = "New project", icon = "folder", block = "new-project" },
}

--- The block of this kind already open in any tab or session.
local function shown(cx, kind: string): number?
	for _, pane in cx.session:panes() do
		if pane.kind == "plugin" and pane.block == kind then
			return pane.pane
		end
	end
	return nil
end

local function failed(cx, title: string, why: any)
	cx:toast("error", `{title} could not open`, tostring(why))
end

--- `launcher` is the block that asked for the lead chat, which goes once the chat is there.
local function show(cx, view: View, launcher: number?)
	if not view.block then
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
	local kind = `huskyline.{view.block}`
	local open = shown(cx, kind)
	if open then
		cx.layout:focus(open)
		-- It may show another tab by now.
		cx.hosts:send(nil, { op = "show", pane = open }):next(function() end)
	elseif cx:new_block(kind, nil, if cx.session:focused() then "beside" else "tab") == nil then
		failed(cx, view.title, "Could not open the block")
	end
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
		group = "Huskyline",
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

--- How many items of the Needs you list are open.
local function count(then_: (number?) -> ())
	tern.fetch(`{BASE}/api/needs`, { method = "POST", headers = { ["content-type"] = "application/json" }, body = "{}", timeout_ms = 10000 }, function(result)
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
	description = "How many Huskyline items need your answer",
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
